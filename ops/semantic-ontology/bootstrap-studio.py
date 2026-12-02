"""Initialize credentials for this isolated service. Run as root on the Studio host."""

import json
import os
from pathlib import Path
import secrets
import subprocess
from urllib.parse import urlsplit

ROOT = Path("/opt/dobs-auto-ontology")
NETWORK = "dobs-ontology-private"


def cmd(*args):
    return subprocess.check_output(args, text=True).strip()


def write_env(name, values):
    path = ROOT / name
    with open(path, "x", opener=lambda path, flags: os.open(path, flags, 0o600)) as stream:
        for key, value in values.items():
            if any(char in value for char in "\r\n\0"):
                raise ValueError("invalid environment value")
            stream.write(f"{key}={json.dumps(value)}\n")


def main():
    for fn in ("models.env", "stack.env", "source-role.sql"):
        if (ROOT / fn).exists():
            raise RuntimeError(f"configuration already exists: {fn}")
    pid = int(cmd("systemctl", "show", "d-obs.service", "-p", "MainPID", "--value"))
    env = dict(item.split(b"=", 1) for item in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0") if b"=" in item)
    endpoint, key, model = [env[name].decode() for name in (
        b"RDK_PLATFORM_ASSISTANT_BASE_URL", b"RDK_PLATFORM_ASSISTANT_API_KEY", b"RDK_PLATFORM_ASSISTANT_MODEL",
    )]
    if urlsplit(endpoint).hostname not in {"127.0.0.1", "localhost", "::1"} or not key or not model:
        raise RuntimeError("in-scope Studio reasoning endpoint unavailable")
    bind = cmd("docker", "network", "inspect", "-f", "{{(index .IPAM.Config 0).Gateway}}", NETWORK)
    shared = secrets.token_urlsafe(32)
    writer = secrets.token_urlsafe(32)
    reader = secrets.token_urlsafe(32)
    origin = f"http://{bind}:18642"
    images = {
        "ONTOLOGY_BACKEND_IMAGE": "nvcr.io/nvidia/auto-ontology:1.3.0",
        "ONTOLOGY_FRONTEND_IMAGE": "nvcr.io/nvidia/auto-ontology-frontend:1.3.0",
        "ONTOLOGY_POSTGRES_IMAGE": "pgvector/pgvector:pg17",
    }
    images = {key: cmd("docker", "image", "inspect", "-f", "{{index .RepoDigests 0}}", tag)
              for key, tag in images.items()}
    write_env("stack.env", {
        **images,
        "POSTGRES_HOST": "postgres", "POSTGRES_PORT": "5432", "POSTGRES_USER": "ontology",
        "POSTGRES_PASSWORD": writer, "POSTGRES_DB": "auto_ontology", "POSTGRES_DATABASE": "auto_ontology",
        "INGESTION_SERVICE_URL": "http://ingestion:3002", "PYTHON_API_URL": "http://backend:3001",
        "APP_URL": "http://localhost:18640",
        "AUTH_SECRET": secrets.token_urlsafe(48),
        "AUTO_ONTOLOGY_ADMIN_EMAIL": "ontology-admin@d-robotics.cc",
        "AUTO_ONTOLOGY_ADMIN_PASSWORD": secrets.token_urlsafe(36),
        "CONNECTION_STRINGS": f"postgresql://gateway_reader:{reader}@postgres:5432/gateway_semantics",
        "REASONING_ENDPOINT": f"{origin}/v1", "REASONING_MODEL": "openai/studio-ontology-reasoning", "REASONING_API_KEY": shared,
        "NON_REASONING_ENDPOINT": f"{origin}/v1", "NON_REASONING_MODEL": "openai/studio-ontology-reasoning", "NON_REASONING_API_KEY": shared,
        "EMBED_ENDPOINT": f"{origin}/v1", "EMBED_MODEL": "multilingual-e5-small", "EMBED_API_KEY": shared,
        "RERANK_ENDPOINT": f"{origin}/v1/rerank", "RERANK_MODEL": "ms-marco-MiniLM-L-6-v2", "RERANK_API_KEY": shared,
    })
    write_env("models.env", {
        "ONTOLOGY_MODEL_BIND": bind, "ONTOLOGY_MODEL_TOKEN": shared,
        "STUDIO_REASONING_ENDPOINT": endpoint, "STUDIO_REASONING_KEY": key, "STUDIO_REASONING_MODEL": model,
    })
    fd = os.open(ROOT / "source-role.sql", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as stream:
        stream.write(f"""CREATE ROLE gateway_reader LOGIN PASSWORD '{reader}';
ALTER ROLE gateway_reader SET default_transaction_read_only = on;
CREATE DATABASE gateway_semantics OWNER ontology;
REVOKE CONNECT ON DATABASE auto_ontology FROM PUBLIC;
REVOKE CONNECT ON DATABASE gateway_semantics FROM PUBLIC;
GRANT CONNECT ON DATABASE gateway_semantics TO gateway_reader;
""")
    print("created isolated database credentials and local model service identity")


if __name__ == "__main__":
    main()
