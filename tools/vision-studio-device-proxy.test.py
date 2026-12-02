#!/usr/bin/env python3
"""Transport fixture: no hardware or Studio execution is claimed."""
import importlib.util
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import base64
import shlex
from unittest import mock
from pathlib import Path
import threading
import unittest
import urllib.error
import urllib.request

spec = importlib.util.spec_from_file_location('proxy', Path(__file__).with_name('vision-studio-device-proxy.py'))
proxy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy)
relay_spec = importlib.util.spec_from_file_location('relay', Path(__file__).with_name('vision-studio-device-relay.py'))
relay = importlib.util.module_from_spec(relay_spec)
relay_spec.loader.exec_module(relay)


class Tests(unittest.TestCase):
    def test_preview_argv_relay_rejects_writes_before_any_http_request(self):
        for operation, inputs in [('apply_tuning', {}), ('preview_start', {}), ('preview_frame', {'values': {'brightness': 1}})]:
            body = {'contract': 'rdk.vision-device-runner.v1', 'operation': operation, 'context': {}, 'inputs': inputs}
            argv = ['relay.py', '--preview', base64.b64encode(json.dumps(body).encode()).decode()]
            with self.subTest(operation=operation, inputs=inputs), mock.patch.object(relay.sys, 'argv', argv), mock.patch.object(relay, 'private_json', return_value={'port': 54323, 'token': 'private-fixture'}), mock.patch.object(relay.urllib.request, 'build_opener') as opener:
                with self.assertRaisesRegex(ValueError, 'preview_read_only_request_required'):
                    relay.main()
                opener.assert_not_called()

    def test_preview_fast_transport_executes_one_read_only_command_without_credentials(self):
        transport = proxy.Studio({'deviceId': 'fixture', 'remoteDir': '/private/fixture', 'previewReadTransport': 'exec-json-v1'})
        body = {'contract': 'rdk.vision-device-runner.v1', 'operation': 'preview_frame', 'context': {'jobId': 'job'}, 'inputs': {'afterSdkTimestampNs': '100'}}
        calls = []
        def request(route, payload):
            calls.append((route, payload))
            argv = shlex.split(payload['command'])
            self.assertEqual(argv[:3], ['python3', '/private/fixture/vision-studio-device-relay.py', '--preview'])
            self.assertEqual(json.loads(base64.b64decode(argv[3])), body)
            return {'ok': True, 'output': json.dumps({'status': 200, 'contentBase64': base64.b64encode(b'{"ok":true}').decode()})}
        transport.request = request
        self.assertEqual(transport.execute(body), (200, b'{"ok":true}'))
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], '/api/devices/fixture/exec')

    def setUp(self):
        self.calls = []
        self.fail = False
        outer = self
        class Studio:
            def execute(self, body):
                outer.calls.append(body)
                if outer.fail:
                    raise TimeoutError('private credential must never reach output')
                return 422, b'{"ok":false,"error":"camera_frame_failed","sdkCode":-95}'
        self.config = {'deviceId': 'fixture', 'remoteDir': '/private/fixture', 'port': 0,
            'token': 'fixture-private-camera-token-123456', 'identity': {'board': 'fixture'}, 'operations': ['capture_raw']}
        self.server = proxy.create_server(self.config, Studio())
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = 'http://127.0.0.1:%s/execute' % self.server.server_port
        self.body = {'contract': 'rdk.vision-device-runner.v1', 'operation': 'capture_raw', 'inputs': {},
            'context': {'board': 'fixture', 'jobId': 'job1', 'experimentId': 'experiment1'}}

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, body=None, token=None):
        request = urllib.request.Request(self.url, data=json.dumps(body if body is not None else self.body).encode(),
            headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (token or self.config['token'])})
        try:
            response = urllib.request.urlopen(request)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.code, json.load(response)

    def test_sdk_failure_is_preserved(self):
        status, result = self.request()
        self.assertEqual(status, 422)
        self.assertEqual(result['sdkCode'], -95)
        self.assertEqual(len(self.calls), 1)

    def test_wrong_token_identity_and_operation_never_execute(self):
        self.assertEqual(self.request(token='wrong')[0], 401)
        for body in [{**self.body, 'operation': 'arbitrary_exec'}, {**self.body, 'context': {**self.body['context'], 'board': 'other'}},
                     {**self.body, 'url': 'http://untrusted'}, {**self.body, 'context': {**self.body['context'], 'jobId': ';id'}}]:
            self.assertEqual(self.request(body)[0], 422)
        self.assertEqual(self.calls, [])

    def test_timeout_is_not_retried_or_exposed(self):
        self.fail = True
        self.assertEqual(self.request(), (502, {'ok': False, 'error': 'studio_camera_execution_unconfirmed'}))
        self.assertEqual(len(self.calls), 1)

    def test_busy_camera_does_not_queue_another_write(self):
        entered, released = threading.Event(), threading.Event()
        outer = self
        class BlockingStudio:
            def execute(self, body):
                outer.calls.append(body)
                entered.set()
                released.wait(3)
                return 200, b'{"ok":true}'
        # A separate fixture server owns this intentionally blocked request.
        server = proxy.create_server({**self.config, 'port': 0}, BlockingStudio())
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.url = 'http://127.0.0.1:%s/execute' % server.server_port
        result = []
        first = threading.Thread(target=lambda: result.append(self.request()))
        first.start()
        try:
            self.assertTrue(entered.wait(2))
            self.assertEqual(self.request()[0], 429)
            self.assertEqual(len(self.calls), 1)
        finally:
            released.set();first.join();server.shutdown();server.server_close();thread.join()

    def test_local_redirect_is_rejected_before_sending_credentials_to_another_path(self):
        visited = []
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):pass
            def do_GET(self):
                visited.append(self.path)
                self.send_response(302)
                self.send_header('Location', '/unexpected-destination')
                self.end_headers()
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True);thread.start()
        try:
            request = urllib.request.Request('http://127.0.0.1:%s/source' % server.server_port, headers={'x-rdk-sso-session': 'fixture-private-session'})
            with self.assertRaisesRegex(ValueError, 'studio_redirect_refused'):
                urllib.request.build_opener(proxy.NoRedirect).open(request)
            self.assertEqual(visited, ['/source'])
        finally:
            server.shutdown();server.server_close();thread.join()

    def test_cleanup_rm_failure_preserves_confirmed_receipt(self):
        studio = proxy.Studio({**self.config, 'deviceId': 'dev-1', 'remoteDir': '/tmp/relay'})
        envelope = {'status': 200, 'contentBase64': base64.b64encode(b'{"ok":true,"confirmed":1}').decode()}
        calls = []
        def fake_request(route, body=None):
            calls.append((route, body))
            if route.endswith('/files/write'):
                return {'ok': True}
            if route.endswith('/exec') and body and body.get('command', '').startswith('python3 '):
                return {'ok': True, 'output': ''}
            if '/files/download?' in route:
                return {'ok': True, 'contentBase64': base64.b64encode(json.dumps(envelope).encode()).decode()}
            if route.endswith('/exec') and body and body.get('command', '').startswith('rm -- '):
                raise TimeoutError('cleanup timed out')
            raise AssertionError(f'unexpected route {route}')
        studio.request = fake_request
        status, payload = studio.execute(self.body)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(payload), {'ok': True, 'confirmed': 1})
        self.assertEqual(len(calls), 4)


if __name__ == '__main__':
    unittest.main()
