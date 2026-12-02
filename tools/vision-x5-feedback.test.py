#!/usr/bin/env python3
"""Isolated FFI/provenance tests. No SDK or hardware qualification is claimed."""
import ctypes
import hashlib
import importlib.util
import math
from pathlib import Path
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('camera_feedback_test', Path(__file__).with_name('vision-x5-camera.py'))
camera = importlib.util.module_from_spec(spec)
spec.loader.exec_module(camera)


class NativeCall:
    def __init__(self):
        self.calls = 0
        self.path = None
        self.error = 0
        self.mapping_change = {}

    def __call__(self, ctx, source, n, width, height, depth, bayer, stride, filename, mask, output, cap, info, mapping):
        self.calls += 1
        self.path = Path(filename.decode())
        assert self.path.read_bytes() == b'{"fixture":true}'
        assert self.path.stat().st_mode & 0o777 == 0o600
        assert mask == 11 and width == height == 2 and n == 8 and stride == 4 and depth == 10
        if self.error:
            return self.error
        output[:6] = b'\x40\x40\x40\x40\x80\x80'
        for key, value in dict(width=2, height=2, stride_y=2, stride_uv=2, size_y=4, size_uv=2, packing=3,
                               timestamp_ns=123000, frame_id=0x80000003).items():
            setattr(info._obj, key, value)
        values = dict(version=1, module_mask=11, capture_metadata_fields=1, capture_metadata_modules=0,
                      capture_exposure_us=30000.0, virtual_exposure_us=10000.0)
        values.update(self.mapping_change)
        for key, value in values.items():
            setattr(mapping._obj, key, value)
        return 0


class Tests(unittest.TestCase):
    def backend(self):
        backend = camera.NativeBackend.__new__(camera.NativeBackend)
        backend.abi = 2
        backend.ctx = ctypes.c_void_p(1)
        backend.config = {'rawReplayProfile': {'kind': 'explicit-ffi-fixture-no-hardware'}}
        backend.isp = mock.Mock()
        blob = b'{"fixture":true}'
        backend.isp.replay_materials.return_value = {'library': blob, 'librarySha256': hashlib.sha256(blob).hexdigest(),
                                                    'moduleMask': 11, 'captureExposureUs': 30000.0, 'captureAnalogGain': 1.5}
        backend.lib = mock.Mock(x5w_replay_offline=NativeCall())
        return backend

    def replay(self, backend):
        return backend.replay(b'\x40\0' * 4, {'width': 2, 'height': 2, 'bitDepth': 10, 'bayer': 'GBRG', 'stride': 4, 'exposureUs': 30000.0, 'gain': 1.5})

    def test_capture_metadata_is_required_and_cannot_change_physical_exposure_of_an_archived_raw(self):
        for metadata, code in (({}, 'capture_metadata_required'), ({'exposureUs': 30001, 'gain': 1.5}, 'capture_settings_mismatch'),
                               ({'exposureUs': 30000, 'gain': 2}, 'capture_settings_mismatch')):
            backend = self.backend()
            with self.subTest(metadata=metadata), self.assertRaisesRegex(camera.NativeError, code):
                backend.replay(b'\x40\0' * 4, metadata)
            self.assertEqual(backend.lib.x5w_replay_offline.calls, 0)

    def test_bound_library_is_private_temporary_and_capture_exposure_is_separate_from_virtual_metadata(self):
        backend = self.backend()
        data, info = self.replay(backend)
        self.assertEqual(len(data), 6)
        self.assertFalse(backend.lib.x5w_replay_offline.path.exists())
        self.assertEqual(info['offlineMapping']['captureExposureUs'], 30000.0)
        self.assertEqual(info['offlineMapping']['virtualExposureUs'], 10000.0)
        self.assertFalse(info['offlineMapping']['captureExposureAppliedToRaw'])
        self.assertEqual(info['offlineMapping']['warmupFrames'], 2)
        self.assertEqual(info['offlineMapping']['sourceModuleMask'], 11)

    def test_sdk_error_removes_temporary_file_without_claiming_a_successful_mapping(self):
        backend = self.backend()
        backend.lib.x5w_replay_offline.error = -5
        with self.assertRaisesRegex(camera.NativeError, 'raw_replay_failed'):
            self.replay(backend)
        self.assertFalse(backend.lib.x5w_replay_offline.path.exists())

    def test_mapping_must_match_source_exposure_scope_and_actual_finite_virtual_readback(self):
        for key, value in (('version', 2), ('module_mask', 15), ('capture_exposure_us', 123),
                           ('capture_metadata_modules', 1), ('capture_metadata_fields', 0),
                           ('virtual_exposure_us', math.nan), ('virtual_exposure_us', 0)):
            with self.subTest(key=key, value=value):
                backend = self.backend()
                backend.lib.x5w_replay_offline.mapping_change = {key: value}
                with self.assertRaisesRegex(camera.NativeError, 'mapping_readback_invalid'):
                    self.replay(backend)
                self.assertFalse(backend.lib.x5w_replay_offline.path.exists())

    def test_no_profile_or_native_extension_never_falls_back_to_legacy_rebinding(self):
        backend = self.backend()
        backend.config = {}
        with self.assertRaisesRegex(camera.NativeError, 'profile_required'):
            self.replay(backend)
        self.assertEqual(backend.lib.x5w_replay_offline.calls, 0)
        backend.isp.replay_materials.assert_not_called()

    def test_mapping_abi_matches_fixed_width_native_layout(self):
        self.assertEqual(ctypes.sizeof(camera.ReplayMapping), 32)
        self.assertEqual(camera.ReplayMapping.capture_exposure_us.offset, 16)


if __name__ == '__main__':
    unittest.main(verbosity=2)
