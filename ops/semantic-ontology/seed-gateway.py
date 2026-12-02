"""Copy only authorized, sanitized gateway aggregates into the isolated SQL source."""

from datetime import datetime, timezone
import fcntl
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
from uuid import uuid4

ROOT = Path(__file__).resolve().parent
STATE = Path('/var/lib/dobs-auto-ontology')
KEY = "/api/ops/observability"
CTL = ["docker", "compose", "--project-directory", str(ROOT), "--env-file", str(ROOT / "stack.env")]
ALLOWED = {
    "/v1/chat/completions", "/strict/v1/chat/completions", "/v1/responses",
    "/v1/messages", "/v1/embeddings", "/v1/audio/transcriptions", "其他路由",
}
COUNTS = {
    "total": "request_count", "failed": "failure_count", "timeout": "timeout_count",
    "fallbackObserved": "fallback_observed_count", "fallbackRequests": "fallback_executed_count",
    "fallbackSuccessful": "fallback_success_count",
}


def auth_token():
    pid = int(subprocess.check_output(["systemctl", "show", "d-obs.service", "-p", "MainPID", "--value"]))
    env = dict(item.split(b"=", 1) for item in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0") if b"=" in item)
    return env[b"RDK_CREDITS_ADMIN_TOKEN"].decode()


def get(path, token):
    client = http.client.HTTPConnection("127.0.0.1", 18093, timeout=12)
    try:
        client.request("GET", KEY + path, headers={"x-admin-token": token, "x-rdk-ops-read-only": "1"})
        response = client.getresponse()
        if response.status != 200:
            raise RuntimeError(f"gateway source returned {response.status}")
        value = json.load(response)
        if value.get("ok") is not True:
            raise RuntimeError("gateway source did not return success")
        return value
    finally:
        client.close()


def sql_literal(value):
    if value is None:
        return "NULL"
    if type(value) is int and 0 <= value <= 9_007_199_254_740_991:
        return str(value)
    if isinstance(value, str):
        return "'" + value.replace("'", "''") + "'"
    raise ValueError("unsupported SQL scalar")


def instant(raw):
    return datetime.fromisoformat(raw.replace("Z", "+00:00")).isoformat(timespec="milliseconds")


def generate():
    token = auth_token()
    live = get("/gateway/traffic", token)
    alert = get("/alerts/gateway-request-quality/evidence?view=gateway-traffic", token)
    if live.get("stale") is not False:
        raise RuntimeError("gateway audit collector is stale")
    windows = [
        ("live_window", live, live["traffic"], None),
        ("last_quality_alert", alert["evidence"], alert["gatewayTraffic"], alert["occurredAt"]),
    ]
    inserts = []
    source_windows = []
    for kind, window, traffic, occurred in windows:
        window_values = [kind, instant(window["windowStart"]), instant(window["windowEnd"]), instant(occurred) if occurred else None]
        source_windows.append(dict(zip(['kind','start','end','occurredAt'], window_values)))
        inserts.append("INSERT INTO audit_windows VALUES (" + ",".join(map(sql_literal,window_values)) + ");")
        for row in traffic["routes"]:
            if row["route"] not in ALLOWED:
                raise ValueError("unknown endpoint")
            data = [row.get(key) for key in COUNTS]
            if any(value is not None and (type(value) is not int or value < 0) for value in data):
                raise ValueError("invalid gateway metric")
            if not 0 <= data[2] <= data[1] <= data[0]:
                raise ValueError("inconsistent gateway totals")
            if data[3] is not None and not 0 <= data[5] <= data[4] <= data[3] <= data[0]:
                raise ValueError("inconsistent fallback totals")
            values = [kind, row["route"], *data]
            inserts.append("INSERT INTO gateway_route_metrics VALUES (" + ",".join(map(sql_literal,values)) + ");")
    return inserts, source_windows


def publish_snapshot(value):
    temp = STATE / ('.gateway-projection-' + uuid4().hex)
    try:
        with open(temp, 'x', opener=lambda path, flags: os.open(path, flags, 0o600)) as f:
            json.dump(value, f)
            f.write('\n')
        os.replace(temp, STATE / 'gateway-projection.json')
    finally:
        temp.unlink(missing_ok=True)


def main():
    inserts, windows = generate()
    sql = """
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
CREATE TABLE IF NOT EXISTS audit_windows (
  window_kind TEXT PRIMARY KEY, window_start TIMESTAMPTZ NOT NULL,
  window_end TIMESTAMPTZ NOT NULL, alert_occurred_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS gateway_route_metrics (
  window_kind TEXT NOT NULL REFERENCES audit_windows(window_kind),
  route TEXT NOT NULL,
  request_count BIGINT NOT NULL,
  failure_count BIGINT NOT NULL,
  timeout_count BIGINT NOT NULL,
  fallback_observed_count BIGINT,
  fallback_executed_count BIGINT,
  fallback_success_count BIGINT,
  PRIMARY KEY (window_kind, route)
);
COMMENT ON TABLE audit_windows IS 'Authorized gateway audit windows. live_window: last captured production window; last_quality_alert: latest gateway request quality alert evidence snapshot.';
COMMENT ON TABLE gateway_route_metrics IS 'Production gateway overview by audited HTTP endpoint and window. Counts belong to closed requests only. No request logs, identities, content or trace IDs.';
COMMENT ON COLUMN gateway_route_metrics.fallback_observed_count IS 'Requests with known fallback hop status. NULL means unavailable. Unknown status count is request_count minus fallback_observed_count when available.';
COMMENT ON COLUMN gateway_route_metrics.fallback_executed_count IS 'Requests with positive fallback hop count observed in gateway end event. NULL means unavailable.';
COMMENT ON COLUMN gateway_route_metrics.fallback_success_count IS 'Requests with confirmed fallback execution and successful final request outcome. Numerator for fallback recovery rate; denominator is fallback_executed_count.';
DELETE FROM gateway_route_metrics;
DELETE FROM audit_windows;
""" + "\n".join(inserts) + """
GRANT USAGE ON SCHEMA public TO gateway_reader;
GRANT SELECT ON audit_windows,gateway_route_metrics TO gateway_reader;
COMMIT;
"""
    with (STATE / 'gateway-projection.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        publish_snapshot({'state':'refreshing'})
        subprocess.run(CTL + ["exec", "-T", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-U", "ontology", "-d", "gateway_semantics"],
                       input=sql, text=True, check=True, stdout=subprocess.DEVNULL)
        publish_snapshot({'state':'ready','snapshotId':uuid4().hex,
                          'publishedAt':datetime.now(timezone.utc).isoformat(),'windows':windows})
    print(f"seeded 2 authorized audit windows and {len(inserts)-2} aggregate route rows")


if __name__ == "__main__":
    main()
