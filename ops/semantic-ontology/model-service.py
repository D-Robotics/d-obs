"""Private model adapter for the pinned NVIDIA Auto Ontology services."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import hmac
import json
import os
import threading
from urllib import request
from urllib.error import HTTPError, URLError

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

ROOT = Path(__file__).resolve().parent / "models"
EMBED_MODEL = "multilingual-e5-small"
RANK_MODEL = "ms-marco-MiniLM-L-6-v2"
AUTH = os.environ["ONTOLOGY_MODEL_TOKEN"]
UPSTREAM = os.environ["STUDIO_REASONING_ENDPOINT"].rstrip("/") + "/chat/completions"
UPSTREAM_KEY = os.environ["STUDIO_REASONING_KEY"]
UPSTREAM_MODEL = os.environ["STUDIO_REASONING_MODEL"]
MAX_BODY = 2_500_000
SLOTS = threading.BoundedSemaphore(4)


class Encoder:
    def __init__(self, path):
        self.tokenizer = Tokenizer.from_file(str(path / "tokenizer.json"))
        self.tokenizer.enable_padding()
        self.tokenizer.enable_truncation(max_length=384)
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(path / "model.onnx"), options, providers=["CPUExecutionProvider"])

    def infer(self, batch):
        items = self.tokenizer.encode_batch(batch)
        mask = np.asarray([item.attention_mask for item in items], dtype=np.int64)
        tensors = {
            "input_ids": np.asarray([item.ids for item in items], dtype=np.int64),
            "attention_mask": mask,
            "token_type_ids": np.asarray([item.type_ids for item in items], dtype=np.int64),
        }
        output = self.session.run(None, {item.name: tensors[item.name] for item in self.session.get_inputs()})
        return output[0], mask


def bounded_texts(items, limit=64):
    if not isinstance(items, list) or not 1 <= len(items) <= limit:
        raise ValueError("invalid text batch")
    if not all(isinstance(item, str) and len(item) <= 40_000 for item in items):
        raise ValueError("invalid text")
    return items


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send_json(self, status, data):
        self.send_bytes(status, json.dumps(data, ensure_ascii=False).encode(), "application/json")

    def send_bytes(self, status, body, media):
        self.send_response(status)
        self.send_header("Content-Type", media)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"embedding": EMBED_MODEL, "relevance": RANK_MODEL, "dimension": 2048})
        else:
            self.send_json(404, {"error": "not_found"})

    def do_POST(self):
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), ("Bearer " + AUTH).encode()):
            self.send_json(401, {"error": "authentication_required"})
            return
        if not SLOTS.acquire(blocking=False):
            self.send_json(429, {"error": "model_busy"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_BODY:
                self.send_json(413, {"error": "invalid_body_size"})
                return
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("invalid payload")
            if self.path == "/v1/embeddings":
                self.embed(data)
            elif self.path == "/v1/rerank":
                self.rerank(data)
            elif self.path == "/v1/chat/completions":
                self.chat(data)
            else:
                self.send_json(404, {"error": "not_found"})
        except (ValueError, TypeError, KeyError):
            self.send_json(400, {"error": "invalid_request"})
        except (URLError, TimeoutError):
            self.send_json(502, {"error": "reasoning_unavailable"})
        finally:
            SLOTS.release()

    def embed(self, data):
        if data.get("model") != EMBED_MODEL:
            raise ValueError("unknown model")
        texts = data["input"] if isinstance(data["input"], list) else [data["input"]]
        kind = "query" if data.get("input_type") == "query" else "passage"
        values, mask = EMBED.infer([kind + ": " + text for text in bounded_texts(texts)])
        weights = mask[:, :, None]
        pooled = (values * weights).sum(axis=1) / np.maximum(weights.sum(axis=1), 1)
        normalized = pooled / np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-12)
        # pgvector in Auto Ontology 1.3.0 stores 2048 values. Zero-padding keeps cosine unchanged.
        vectors = np.pad(normalized, ((0, 0), (0, 2048 - normalized.shape[1])))
        self.send_json(200, {"object": "list", "model": EMBED_MODEL, "data": [
            {"object": "embedding", "index": index, "embedding": vector.tolist()}
            for index, vector in enumerate(vectors)
        ], "usage": {"prompt_tokens": int(mask.sum()), "total_tokens": int(mask.sum())}})

    def rerank(self, data):
        if data.get("model") != RANK_MODEL:
            raise ValueError("unknown model")
        query = bounded_texts([data["query"]], limit=1)[0]
        docs = bounded_texts(data["documents"])
        scores, _ = RANK.infer([(query, passage) for passage in docs])
        ranked = sorted(enumerate(scores.reshape(-1).tolist()), key=lambda item: -item[1])
        limit = min(len(ranked), max(0, int(data.get("top_n", len(ranked)))))
        self.send_json(200, {"results": [
            {"index": index, "relevance_score": score} for index, score in ranked[:limit]
        ]})

    def chat(self, data):
        if not isinstance(data.get("messages"), list) or data.get("stream"):
            raise ValueError("invalid chat request")
        response_format = data.get("response_format")
        if isinstance(response_format, dict) and response_format.get("type") == "json_schema":
            definition = response_format.get("json_schema") or {}
            schema = definition.get("schema") if isinstance(definition, dict) else None
            if isinstance(schema, dict):
                data["messages"].append({
                    "role": "user",
                    "content": "Return one JSON object and nothing else. Follow this response schema exactly. "
                               "Use JSON property names and values, without Markdown or a list of explanations.\n"
                               + json.dumps(schema, ensure_ascii=False),
                })
        data["model"] = UPSTREAM_MODEL
        outbound = request.Request(
            UPSTREAM, json.dumps(data).encode(),
            {"Authorization": "Bearer " + UPSTREAM_KEY, "Content-Type": "application/json"},
        )
        try:
            with request.urlopen(outbound, timeout=85) as response:
                self.send_bytes(response.status, response.read(MAX_BODY), "application/json")
        except HTTPError as error:
            self.send_json(error.code, {"error": {"message": "Studio reasoning gateway declined request", "type": "upstream_error"}})


if __name__ == "__main__":
    EMBED = Encoder(ROOT / "e5")
    RANK = Encoder(ROOT / "rerank")
    ThreadingHTTPServer((os.environ["ONTOLOGY_MODEL_BIND"], 18642), Handler).serve_forever()
