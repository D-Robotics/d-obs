#!/usr/bin/env python3
"""Supervisor rendering tests. Actual SDK/restart acceptance is separate."""
import importlib.util
from pathlib import Path
import subprocess
import sys
import unittest

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).with_name('vision-camera-systemd.py')
spec = importlib.util.spec_from_file_location('vision_camera_systemd', SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class UnitTest(unittest.TestCase):
    def test_root_and_directive_injection_are_rejected(self):
        for user in ['root', '0', '1000', 'sunrise\nUser=root', 'sunrise service', '-sunrise']:
            with self.subTest(user=user), self.assertRaisesRegex(ValueError, 'non_root'):
                module.render_unit(user, '/opt/camera.py', '/private/camera.json')
        for path in ['camera.py', '/opt/../root/camera.py', '/opt/camera.py\nUser=root', '/opt/camera.py\x00', '/', '/opt/cam /camera.py']:
            for field in ['camera_script', 'config', 'python']:
                args = dict(user='sunrise', camera_script='/opt/camera.py', config='/private/camera.json', python='/usr/bin/python3')
                args[field] = path
                with self.subTest(path=path, field=field), self.assertRaises(ValueError):
                    module.render_unit(**args)

    def test_paths_cannot_expand_environment_specifiers_or_escape_quotes(self):
        unit = module.render_unit('sunrise', '/opt/cam $USER %u/"camera".py', '/private/$TOKEN%h\\config.json')
        command = next(line for line in unit.splitlines() if line.startswith('ExecStart='))
        self.assertEqual(command, 'ExecStart="/usr/bin/python3" "/opt/cam $$USER %%u/\\"camera\\".py" "--config" "/private/$$TOKEN%%h\\\\config.json"')
        self.assertIn('WorkingDirectory=/opt/cam $USER %%u', unit)

    def test_cli_only_renders_and_does_not_read_private_config(self):
        # The deliberately missing path must never be opened, copied, or created.
        args = [sys.executable, str(SCRIPT), '--user', 'sunrise', '--camera-script', '/opt/camera.py', '--config', '/not-present/private.json']
        result = subprocess.run(args, capture_output=True, text=True, check=True)
        self.assertEqual(result.stdout, module.render_unit('sunrise', '/opt/camera.py', '/not-present/private.json'))
        self.assertEqual(result.stderr, '')


if __name__ == '__main__':
    unittest.main()
