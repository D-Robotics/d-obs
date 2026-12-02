"""Provision a dedicated Auto Ontology viewer for the platform query bridge."""

from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import re
import secrets
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener

ROOT = Path(__file__).resolve().parent
ORIGIN = "http://localhost:18640"
DESTINATION = ROOT / "query-api-token"
EMAIL = "ontology-query@d-robotics.cc"


def request(path, method="GET", data=None, *, session=None, token=None):
    headers = {"Origin": ORIGIN, "Content-Type": "application/json"}
    if token:
        headers["x-api-key"] = token
    req = Request(ORIGIN + path, json.dumps(data).encode() if data is not None else None, headers, method=method)
    with (session or build_opener()).open(req, timeout=12) as response:
        return json.load(response)


def login(email, password):
    session = build_opener(HTTPCookieProcessor(CookieJar()))
    result = request("/api/auth/sign-in/email", "POST", {"email":email,"password":password}, session=session)
    assert result["user"]["email"].lower() == email.lower()
    return session


def verify(token):
    assert re.fullmatch(r"auto_ontology_[A-Za-z0-9_-]{16,240}",token)
    request("/api/terms", token=token)
    try:
        request("/api/configurations/semantic-compilation", token=token)
    except HTTPError as error:
        if error.code == 403:
            return
        raise
    raise RuntimeError("query identity unexpectedly has access to admin settings")


def main():
    if DESTINATION.exists():
        verify(DESTINATION.read_text().strip())
        print("existing private viewer credential verified")
        return
    settings = dict(line.split("=",1) for line in (ROOT/"stack.env").read_text().splitlines())
    admin = login(json.loads(settings["AUTO_ONTOLOGY_ADMIN_EMAIL"]),json.loads(settings["AUTO_ONTOLOGY_ADMIN_PASSWORD"]))
    invite = request("/api/invitations","POST",{"name":"d-obs 网关查询","email":EMAIL,"role":"viewer"},session=admin)
    invite_path = urlsplit(invite["url"]).path
    if not re.fullmatch(r"/invite/[A-Za-z0-9_-]+", invite_path):
        raise RuntimeError("unexpected invitation path")
    password = secrets.token_urlsafe(40)
    accepted = request("/api/invitations/"+invite_path.rsplit("/",1)[1]+"/accept","POST",{"password":password})
    assert accepted["email"] == EMAIL
    viewer = login(EMAIL,password)
    result = request("/api/api-tokens","POST",{"name":"d-obs semantic investigation"},session=viewer)
    token = result["token"]
    try:
        verify(token)
    except Exception:
        if re.fullmatch(r"[A-Za-z0-9_-]+",str(result.get("id",""))):
            try:
                req=Request(ORIGIN+"/api/api-tokens/"+result["id"],headers={"Origin":ORIGIN},method="DELETE")
                with viewer.open(req,timeout=10):
                    pass
            except HTTPError:
                pass
        raise
    with open(DESTINATION,"x",opener=lambda p,f: os.open(p,f,0o600)) as stream:
        stream.write(token+"\n")
    print("provisioned private viewer credential; admin settings denied")


if __name__ == "__main__":
    main()
