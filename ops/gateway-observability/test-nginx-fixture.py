"""No root, production paths or live Nginx instance needed for these checks."""
import importlib.util
import hashlib
import runpy
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
dispatch = runpy.run_path(str(HERE / 'guarded-rollout.py'))['dispatch']
spec = importlib.util.spec_from_file_location('fixture', HERE / 'nginx-fixture.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
storage_spec = importlib.util.spec_from_file_location('storage', HERE / 'check-nginx-storage.py')
storage = importlib.util.module_from_spec(storage_spec)
storage_spec.loader.exec_module(storage)
CONFIG = """daemon off; master_process off;
pid logs/test.pid; error_log logs/test.log;
events {} http {
    access_log off;
    client_body_temp_path body; proxy_temp_path proxy;
    fastcgi_temp_path fastcgi; scgi_temp_path scgi; uwsgi_temp_path uwsgi;
    server { listen 127.0.0.1:20123; location / { proxy_pass http://127.0.0.1:20124; } }
}
"""


class GuardTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='gw-proxy-', dir='/tmp')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root/'logs').mkdir(mode=0o700)
        self.file = self.root/'test.conf'
        self.file.touch(mode=0o600)
        self.file.write_text(CONFIG)

    def test_no_root_even_via_direct_entry(self):
        for real, effective in [(0, 501), (501, 0), (0, 0)]:
            with patch('os.getuid', return_value=real), patch('os.geteuid', return_value=effective), \
                 self.assertRaisesRegex(ValueError, 'root'):
                fixture.preflight(sys.executable)

    def test_production_markers_block_every_mode(self):
        marker = self.root/'system-marker'
        marker.symlink_to(self.root/'missing')
        with patch.object(fixture, 'HOST_MARKERS', (str(marker),)), \
             patch('os.getuid', return_value=501), patch('os.geteuid', return_value=501), \
             patch.object(sys, 'platform', 'darwin'), patch('os.execve') as run:
            for action in ('preflight', 'check', 'run'):
                with self.assertRaisesRegex(ValueError, 'production'):
                    fixture.main([action, sys.executable, str(self.root), self.file.name])
            run.assert_not_called()

    def test_linux_capabilities_block(self):
        with patch('os.getuid', return_value=501), patch('os.geteuid', return_value=501), \
             patch.object(sys, 'platform', 'linux'), patch.object(Path, 'read_text', return_value='CapEff: 00000001'), \
             self.assertRaisesRegex(ValueError, 'capabilities'):
            fixture.preflight(sys.executable)

    def test_denied_marker_stat_is_not_ignored(self):
        with patch.object(sys, 'platform', 'darwin'), patch('os.getuid', return_value=501), \
             patch('os.geteuid', return_value=501), patch('os.lstat', side_effect=PermissionError), \
             self.assertRaises(PermissionError):
            fixture.preflight(sys.executable)

    def invoke(self, action):
        with patch.object(fixture, 'preflight', return_value=Path(sys.executable)), \
             patch('os.execve') as run, patch('os.chdir'), patch('os.umask'):
            fixture.main([action, sys.executable, str(self.root), self.file.name])
            return run.call_args

    def reject(self, config):
        self.file.write_text(config)
        for action in ('check', 'run'):
            with self.subTest(action=action), self.assertRaises(ValueError):
                self.invoke(action)

    def test_missing_duplicate_or_escaped_paths_fail_before_exec(self):
        for name in ('client_body', 'proxy', 'uwsgi', 'scgi', 'fastcgi'):
            local = 'body' if name == 'client_body' else name
            directive = name+'_temp_path '+local+';'
            for wrong in ('', directive+directive, name+'_temp_path /var/lib/nginx/'+local+';',
                          name+'_temp_path ../'+local+';', '# '+directive+'\n'):
                with self.subTest(name=name, replacement=wrong):
                    self.reject(CONFIG.replace(directive, wrong))

    def test_forbid_shared_files_and_external_network(self):
        for src, dst in [('logs/test.pid', '/run/nginx.pid'), ('logs/test.log', '/var/log/nginx/error.log'),
                         ('access_log off', 'access_log /var/log/nginx/access.log'),
                         ('events {}', 'include /etc/nginx/nginx.conf; events {}'),
                         ('127.0.0.1:20123', '0.0.0.0:8080'), ('127.0.0.1:20124', 'remote.invalid'),
                         ('daemon off;', 'daemon on;')]:
            with self.subTest(dst=dst):
                self.reject(CONFIG.replace(src, dst))

    def test_refuse_symlinks_and_shared_directories(self):
        for name in ('body', 'proxy', 'fastcgi', 'scgi', 'uwsgi', 'logs/test.log'):
            path = self.root/name
            path.symlink_to(self.root/'outside')
            self.reject(CONFIG)
            path.unlink()
        self.root.chmod(0o755)
        self.reject(CONFIG)

    def test_safe_command_and_recheck_at_start(self):
        for action in ('check', 'run'):
            args, env = self.invoke(action).args[1:]
            self.assertEqual(args[1:], ['-p', str(self.root.resolve())+'/', '-c', self.file.name] +
                            (['-t'] if action=='check' else []))
            self.assertEqual(set(env), {'PATH', 'TMPDIR', 'HOME'})
        self.file.write_text(CONFIG.replace('proxy_temp_path proxy;', ''))
        with self.assertRaises(ValueError):
            self.invoke('run')

    def test_production_check_is_read_only_and_detects_owner_or_mode_drift(self):
        for name in ('body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'):
            (self.root/name).mkdir(mode=0o700)
        uid = os.getuid()
        before = storage.inspect(self.root, uid)
        self.assertEqual(len(before), 5)
        with self.assertRaises(ValueError):
            storage.inspect(self.root, uid + 1)
        self.assertEqual(storage.inspect(self.root, uid), before)
        path = self.root/'body'
        path.chmod(0o500)
        with self.assertRaises(ValueError):
            storage.inspect(self.root, uid)
        self.assertEqual(path.stat().st_mode & 0o777, 0o500)
        path.rmdir()
        with self.assertRaises(FileNotFoundError):
            storage.inspect(self.root, uid)
        path.symlink_to(self.root/'proxy')
        with self.assertRaises(ValueError):
            storage.inspect(self.root, uid)

    def test_rollout_rejects_bad_storage_before_running_any_command(self):
        with patch('subprocess.run') as run, self.assertRaises(PermissionError):
            dispatch(self.root, ['status'], Mock(side_effect=PermissionError))
        run.assert_not_called()

    def test_rollout_storage_only_requires_no_backend(self):
        with patch('subprocess.run') as run, patch('builtins.print') as output:
            self.assertEqual(dispatch(self.root, ['storage-status'], lambda: {'healthy': True}), 0)
            output.assert_called_once_with('{"healthy": true}')
            run.assert_not_called()

    def test_rollout_passes_arguments_rechecks_on_failure_and_rejects_drift(self):
        backend = self.root/'rollout-base'
        backend.write_bytes(b'fixture')
        (self.root/'rollout-base.sha256').write_text(hashlib.sha256(b'fixture').hexdigest())
        args = ['check', '--lane', 'a']
        with patch('subprocess.run') as run:
            run.return_value.returncode = 3
            read = Mock(return_value={'body': 123})
            self.assertEqual(dispatch(self.root, args, read), 3)
            run.assert_called_once_with([str(backend), *args], check=False)
            self.assertEqual(read.call_count, 2)
            with self.assertRaisesRegex(RuntimeError, 'storage changed'):
                dispatch(self.root, args, Mock(side_effect=[{'body': 1}, {'body': 2}]))
            backend.write_bytes(b'changed')
            with self.assertRaisesRegex(RuntimeError, 'backend changed'):
                dispatch(self.root, args, read)
            self.assertEqual(run.call_count, 2)

    def test_all_current_nginx_fixtures_go_through_guard(self):
        for name in ('verify-client-close.mjs', 'lease-roll/verify.mjs'):
            source = (HERE/name).read_text()
            self.assertIn('prepareNginx(nginx)', source)
            self.assertIn('startNginx(dir,', source)
            self.assertNotRegex(source, r'\bspawn(Sync)?\(')
        source = (HERE/'verify-gateway-proxy.py').read_text()
        for action in ('preflight', 'check', 'run'):
            self.assertIn("guard+['"+action+"'", source)
        self.assertNotIn('Popen(args', source)


if __name__ == '__main__':
    unittest.main()
