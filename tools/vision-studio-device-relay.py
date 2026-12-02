#!/usr/bin/env python3
"""One bounded camera HTTP request on the board, invoked by Studio's SSH API.

Install this file inside an operator-owned 0700 directory. No credentials or
camera commands are accepted on argv; only an opaque request identifier is.
"""
import base64
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request

MAX_BYTES = 96 * 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        raise ValueError('camera_redirect_refused')


def private_json(file):
    info = file.lstat()
    if not file.is_file() or file.is_symlink() or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise ValueError('private_file_required')
    return json.loads(file.read_text())


def main():
    os.umask(0o077)
    preview = len(sys.argv) == 3 and sys.argv[1] == '--preview'
    if not preview and (len(sys.argv) != 2 or not re.fullmatch('[a-f0-9]{32}', sys.argv[1])):
        raise ValueError('request_id_invalid')
    root = Path(__file__).resolve().parent
    config = private_json(root / 'relay.json')
    port = config['port']
    if type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError('port_invalid')
    if preview:
        if len(sys.argv[2]) > 3072:
            raise ValueError('preview_request_limit')
        body = base64.b64decode(sys.argv[2], validate=True)
        if base64.b64encode(body).decode() != sys.argv[2]:
            raise ValueError('preview_request_invalid')
        value = json.loads(body)
        if not isinstance(value, dict) or set(value) != {'contract', 'context', 'operation', 'inputs'} or value['contract'] != 'rdk.vision-device-runner.v1' or value['operation'] != 'preview_frame' or not isinstance(value['context'], dict) or not isinstance(value['inputs'], dict) or set(value['inputs']) - {'afterSdkTimestampNs'}:
            raise ValueError('preview_read_only_request_required')
    else:
        request_file = root / (sys.argv[1] + '.request.json')
        body = request_file.read_bytes()
        if request_file.is_symlink() or len(body) > 24 * 1024 * 1024:
            raise ValueError('request_invalid')
    # The daemon validates the full identity, operation and parameter contract.
    request = urllib.request.Request('http://127.0.0.1:%d/execute' % port, data=body,
        headers={'Authorization': 'Bearer ' + config['token'], 'Content-Type': 'application/json'})
    try:
        response = urllib.request.build_opener(NoRedirect).open(request, timeout=50)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        payload = response.read(MAX_BYTES + 1)
        if len(payload) > MAX_BYTES:
            raise ValueError('response_too_large')
        result = {'status': response.code, 'contentBase64': base64.b64encode(payload).decode()}
    if preview:
        if len(payload) > 24 * 1024 * 1024:
            raise ValueError('preview_response_limit')
        print(json.dumps(result, separators=(',', ':')))
        return
    target = root / (sys.argv[1] + '.response.json')
    temporary = target.with_suffix('.tmp')
    with temporary.open('x') as file:
        json.dump(result, file)
    temporary.replace(target)
    request_file.unlink()


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Do not print SDK payloads, tokens, URLs or exception reprs.
        print('studio_camera_relay_failed', file=sys.stderr)
        raise SystemExit(1)
