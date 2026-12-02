"""Authenticate to Auto Ontology, compile, and verify a production-audit question."""

from datetime import datetime, timezone
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener

ROOT = Path(__file__).resolve().parent
ORIGIN = "http://localhost:18640"
opener = build_opener(HTTPCookieProcessor(CookieJar()))


def read_env():
    return {line.split("=", 1)[0]: json.loads(line.split("=", 1)[1])
            for line in (ROOT / "stack.env").read_text().splitlines()}


def call(path, method="GET", data=None, timeout=15):
    body = json.dumps(data).encode() if data is not None else None
    request = Request(ORIGIN + path, body, {"Content-Type": "application/json", "Origin": ORIGIN}, method=method)
    return opener.open(request, timeout=timeout)


def get(path):
    with call(path) as result:
        return json.load(result)


def login():
    env = read_env()
    with call("/api/auth/sign-in/email", "POST", {"email": env["AUTO_ONTOLOGY_ADMIN_EMAIL"],
                                                   "password": env["AUTO_ONTOLOGY_ADMIN_PASSWORD"]}) as response:
        result = json.load(response)
    assert result.get("user", {}).get("id"), "Auto Ontology admin sign-in did not return an identity"


def compile_catalog(reset=False):
    before = get("/api/semantic-compilation/status")
    if reset:
        with call("/api/semantic-compilation/reset?database_name=gateway_semantics", "POST", {}) as response:
            assert 200 <= response.status < 300
    else:
        with call("/api/configurations/semantic-compilation", "PUT", {"enabled": True}) as response:
            assert json.load(response) == {"enabled": True}
    deadline = time.monotonic() + 360
    while time.monotonic() < deadline:
        item = get("/api/semantic-compilation/status")
        if item.get("last_failure_at") and item["last_failure_at"] != before.get("last_failure_at"):
            raise RuntimeError("semantic compilation reports a new failure")
        if item.get("calculated") and not item.get("running") and item.get("last_success_at") != before.get("last_success_at"):
            print("official semantic compilation completed at", item["last_success_at"], flush=True)
            return
        time.sleep(5)
    raise TimeoutError("semantic compilation did not complete within 6 minutes")


def expected_counts():
    sql = """select json_build_object('start', w.window_start, 'end', w.window_end,
              'executed', sum(m.fallback_executed_count), 'successful', sum(m.fallback_success_count))
              from audit_windows w join gateway_route_metrics m using (window_kind)
              where w.window_kind='last_quality_alert' group by w.window_kind;"""
    result = subprocess.check_output([
        "docker","compose","--project-directory",str(ROOT),"--env-file",str(ROOT/"stack.env"),
        "exec","-T","postgres","psql","-U","ontology","-d","gateway_semantics","-At","-c",sql,
    ], text=True)
    return json.loads(result)


def query_counts():
    source = expected_counts()
    question = ("For the last_quality_alert audit window, across all gateway routes, what are the total "
                "fallback executed and fallback successful request counts? Use the gateway_route_metrics "
                "data and report both exact sums.")
    choices = []
    with call("/api/chat/completions","POST",{"question":question},timeout=105) as stream:
        deadline = time.monotonic() + 240
        for raw in stream:
            if time.monotonic() > deadline:
                raise TimeoutError("ontology query exceeded 4 minutes")
            if not raw.startswith(b"data:"):
                continue
            payload = raw[5:].strip()
            if payload == b"[DONE]":
                break
            event = json.loads(payload)
            if event.get("type") == "error":
                raise RuntimeError("official agent returned an error")
            if event.get("type") == "result":
                choices.append(event["answer"])
    assert len(choices) == 1
    answer = choices[0]
    sql = answer.get("sql_code") or ""
    assert "gateway_route_metrics" in sql.lower() and "last_quality_alert" in sql.lower()
    rows = answer.get("sql_response_from_db")
    for _ in range(3):
        if isinstance(rows, str):
            rows = json.loads(rows)
        elif isinstance(rows, list) and len(rows) == 1 and isinstance(rows[0], str):
            rows = json.loads(rows[0])
        else:
            break
    assert isinstance(rows,list) and len(rows)==1, "agent did not return one aggregate result row"
    row = rows[0]
    values = list(row.values()) if isinstance(row,dict) else row
    assert source == expected_counts(), "gateway snapshot changed during validation; retry against one version"
    assert sorted(map(int,values)) == sorted([source["executed"], source["successful"]]), "agent returned different counts from direct SQL"
    print(json.dumps({"sql": sql, "answer": answer.get("response"), "rows": rows},ensure_ascii=False),flush=True)
    return {**source, "sql": sql}


def publish(items, proof):
    status = get("/api/semantic-compilation/status")
    assert status.get("calculated") and status.get("last_success_at")
    now = datetime.now(timezone.utc).isoformat()
    receipt = {"engineVersion":"1.3.0","compiledAt":status["last_success_at"],"verifiedAt":now,
               "termCount":len(items),"proof":proof}
    temp = ROOT / (".verified-catalog." + str(os.getpid()))
    with open(temp, "x", opener=lambda path, flags: os.open(path, flags, 0o600)) as stream:
        json.dump(receipt, stream, ensure_ascii=False)
        stream.write("\n")
    os.replace(temp, ROOT / "verified-catalog.json")


def main():
    try:
        get("/api/terms")
        raise RuntimeError("anonymous ontology catalog read was allowed")
    except HTTPError as error:
        if error.code not in {401,403}:
            raise
    login()
    if "--compile" in sys.argv or "--recompile" in sys.argv:
        compile_catalog("--recompile" in sys.argv)
    terms = get("/api/terms")
    items = terms if isinstance(terms,list) else terms.get("terms",terms.get("items",[]))
    print("authenticated ontology catalog:",len(items),"terms",flush=True)
    if not items:
        print("term response object keys:",sorted(terms) if isinstance(terms,dict) else [],flush=True)
        raise RuntimeError("empty compiled ontology")
    if "--query" in sys.argv or "--publish" in sys.argv:
        proof = query_counts()
        if "--publish" in sys.argv:
            publish(items, proof)


if __name__ == "__main__":
    main()
