#!/usr/bin/env python3
import json
import runpy
import shutil
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile


builder = runpy.run_path(str(Path(__file__).with_name('package-vision-workshop.py')))
package = builder['package']
name = builder['PLUGIN']


class VisionWorkshopPackageTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        self.source = root / name
        shutil.copytree(builder['ROOT'], self.source)
        self.output = root / 'release'

    def test_builds_from_current_source_and_preserves_the_working_manifest(self):
        inventory = self.source / 'SOURCE-MANIFEST.json'
        before = b'{"version":"previous"}\n'
        inventory.write_bytes(before)
        result = package(self.source, self.output)
        self.assertEqual(before, inventory.read_bytes())
        with ZipFile(result['archive']) as archive:
            self.assertIsNone(archive.testzip())
            manifest = json.loads(archive.read(f'{name}/SOURCE-MANIFEST.json'))
            files = {entry['path']: entry for entry in manifest['files']}
            self.assertEqual(set(archive.namelist()), {
                f'{name}/{path}' for path in [*files, 'SOURCE-MANIFEST.json']
            })
            for path, entry in files.items():
                data = archive.read(f'{name}/{path}')
                self.assertNotIn('.test.', path)
                self.assertEqual(entry['bytes'], len(data))
                self.assertEqual(entry['sha256'], builder['sha256'](data))
            self.assertTrue(archive.read(f'{name}/web/calibration-demo/preview.png').startswith(b'\x89PNG'))
        self.assertEqual(result['sha256'], package(self.source, self.output)['sha256'])

    def test_missing_runtime_asset_cannot_replace_a_valid_archive(self):
        result = package(self.source, self.output)
        (self.source / 'web/style.css').unlink()
        with self.assertRaisesRegex(ValueError, 'MCP failed to start'):
            package(self.source, self.output)
        self.assertEqual(result['sha256'], builder['sha256'](Path(result['archive']).read_bytes()))

    def test_tool_policy_mismatch_cannot_publish(self):
        manifest = self.source / '.mcp.json'
        config = json.loads(manifest.read_bytes())
        config['mcpServers'][name]['permissions']['tools']['vision_course_isp'] = 'readonly'
        manifest.write_text(json.dumps(config), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'tool permissions differ'):
            package(self.source, self.output)
        self.assertEqual(list(self.output.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
