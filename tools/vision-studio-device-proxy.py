#!/usr/bin/env python3
"""Loopback camera transport using an existing authenticated Studio device.

Uses Studio's file/exec APIs, without reading SSH passwords or changing the
device configuration. A timed-out write is never retried. This is a local
operator compatibility transport, not a multi-user or production account bridge.
"""
import base64
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shlex
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid

MAX_REQUEST = 96 * 1024 * 1024
MAX_RESPONSE = 140 * 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        raise ValueError('studio_redirect_refused')


def private_json(file):
    info = file.lstat()
    if file.is_symlink() or not file.is_file() or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise ValueError('private_file_required')
    return json.loads(file.read_text())


class Studio:
    def __init__(self, config):
        self.config = config

    def request(self, route, body=None):
        root = Path(self.config['studioDataDir'])
        store = private_json(root / 'data/sso-sessions.json')
        live = [(key, row) for key, row in store['sessions'].items() if row.get('expiresAt', 0) > time.time() * 1000
                and row.get('user', {}).get('id') == self.config['studioUserId']]
        if not live:
            raise ValueError('studio_session_unavailable')
        session, _ = max(live, key=lambda row: row[1]['expiresAt'])
        port = json.loads((root / 'embedded-api-port.json').read_text())['port']
        if type(port) is not int or not 1024 <= port <= 65535:
            raise ValueError('studio_port_invalid')
        request = urllib.request.Request('http://127.0.0.1:%d%s' % (port, route),
            data=json.dumps(body).encode() if body is not None else None,
            headers={'x-rdk-sso-session': session, 'Content-Type': 'application/json'})
        with urllib.request.build_opener(NoRedirect).open(request, timeout=65) as response:
            raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ValueError('studio_response_too_large')
        return json.loads(raw)

    def execute(self, body):
        if body.get('operation') == 'preview_frame' and self.config.get('previewReadTransport') == 'exec-json-v1':
            # Only preview reads use argv transport. The SDK credential remains
            # in the board's private relay config, never in the command.
            encoded = base64.b64encode(json.dumps(body, separators=(',', ':')).encode()).decode()
            if len(encoded) > 3072:
                raise ValueError('studio_preview_request_limit')
            command = 'python3 ' + shlex.quote(self.config['remoteDir'] + '/vision-studio-device-relay.py') + ' --preview ' + shlex.quote(encoded)
            result = self.request('/api/devices/' + self.config['deviceId'] + '/exec', {'command': command})
            if not result.get('ok'):
                raise ValueError('studio_execution_unconfirmed')
            envelope = json.loads(result.get('output', ''))
            payload = base64.b64decode(envelope['contentBase64'], validate=True)
            if type(envelope['status']) is not int or not 100 <= envelope['status'] <= 599 or len(payload) > 24 * 1024 * 1024:
                raise ValueError('studio_camera_response_invalid')
            return envelope['status'], payload
        key = uuid.uuid4().hex
        root = self.config['remoteDir']
        prefix = '/api/devices/' + self.config['deviceId']
        result = self.request(prefix + '/files/write', {'path': root + '/' + key + '.request.json', 'content': json.dumps(body)})
        if not result.get('ok'):
            raise ValueError('studio_request_stage_failed')
        command = 'python3 ' + shlex.quote(root + '/vision-studio-device-relay.py') + ' ' + key
        result = self.request(prefix + '/exec', {'command': command})
        if not result.get('ok') or result.get('output', '').strip():
            raise ValueError('studio_execution_unconfirmed')
        filename = root + '/' + key + '.response.json'
        result = self.request(prefix + '/files/download?path=' + urllib.parse.quote(filename, safe=''))
        if not result.get('ok'):
            raise ValueError('studio_camera_response_invalid')
        envelope = json.loads(base64.b64decode(result['contentBase64'], validate=True))
        payload = base64.b64decode(envelope['contentBase64'], validate=True)
        if type(envelope.get('status')) is not int or not 100 <= envelope['status'] <= 599 or len(payload) > 96 * 1024 * 1024:
            raise ValueError('studio_camera_response_invalid')
        # Only successfully fetched per-request files are removed. Cleanup failure
        # must never discard an already confirmed device receipt.
        try:
            self.request(prefix + '/exec', {'command': 'rm -- ' + shlex.quote(filename)})
        except Exception:
            pass
        return envelope['status'], payload


def create_server(config, studio=None):
    if 'previewReadTransport' in config and config['previewReadTransport'] != 'exec-json-v1':
        raise ValueError('studio_preview_transport_invalid')
    if not re.fullmatch('[A-Za-z0-9_-]{1,100}', config['deviceId']) or not re.fullmatch('/[A-Za-z0-9_./-]+', config['remoteDir']) or '..' in config['remoteDir'].split('/'):
        raise ValueError('studio_camera_config_invalid')
    if not isinstance(config['token'], str) or not 24 <= len(config['token']) <= 4096:
        raise ValueError('studio_camera_token_invalid')
    lock = threading.Lock()
    transport = studio or Studio(config)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def send_json(self, status, value):
            payload = json.dumps(value).encode()
            self.send_payload(status, payload)

        def send_payload(self, status, payload):
            self.connection.settimeout(60)
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self):
            if not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + config['token']):
                return self.send_json(401, {'ok': False, 'error': 'unauthorized'})
            if self.path != '/execute':
                return self.send_json(404, {'ok': False, 'error': 'not_found'})
            if self.headers.get('Transfer-Encoding') or self.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                return self.send_json(400, {'ok': False, 'error': 'request_invalid'})
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if not 0 < size <= MAX_REQUEST:
                    raise ValueError()
                self.connection.settimeout(15)
                body = json.loads(self.rfile.read(size))
                if not isinstance(body, dict) or set(body) != {'contract', 'context', 'operation', 'inputs'} or body['contract'] != 'rdk.vision-device-runner.v1':
                    raise ValueError()
                if body['operation'] not in config['operations'] or not isinstance(body['inputs'], dict) or not isinstance(body['context'], dict):
                    raise ValueError()
                context = body['context']
                if set(context) != set(config['identity']) | {'jobId', 'experimentId'} or any(context[k] != v for k, v in config['identity'].items()):
                    raise ValueError()
                if any(not isinstance(context[k], str) or not re.fullmatch('[A-Za-z0-9_-]{1,128}', context[k]) for k in ('jobId', 'experimentId')):
                    raise ValueError()
            except (ValueError, TypeError, KeyError):
                return self.send_json(422, {'ok': False, 'error': 'request_invalid'})
            if not lock.acquire(blocking=False):
                return self.send_json(429, {'ok': False, 'error': 'camera_busy'})
            try:
                status, payload = transport.execute(body)
                self.send_payload(status, payload)
            except Exception:
                self.send_json(502, {'ok': False, 'error': 'studio_camera_execution_unconfirmed'})
            finally:
                lock.release()

    return ThreadingHTTPServer(('127.0.0.1', config['port']), Handler)


if __name__ == '__main__':
    os.umask(0o077)
    server = create_server(private_json(Path(sys.argv[1])))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
