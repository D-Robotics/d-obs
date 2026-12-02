#!/usr/bin/env python3
"""Stateful SDK protocol fixtures. No X5 camera/hardware acceptance is claimed."""
import base64
import copy
import ctypes
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest import mock

sys.dont_write_bytecode = True
MODULE = Path(__file__).with_name("vision-x5-camera.py")
spec = importlib.util.spec_from_file_location("vision_x5_camera", MODULE)
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


class StatefulSdkFixture:
    source = "sdk-protocol-fixture"

    def __init__(self):
        self.values = {"autoExposure": False, "exposureUs": 1000, "gain": 2,
                       "autoWhiteBalance": False, "redGain": 1.2, "blueGain": 1.4,
                       "brightness": 64, "contrast": 64, "saturation": 64, "hue": 0}
        self.initial = copy.deepcopy(self.values)
        self.events = []
        self.running = False
        self.frame_number = 0
        self.frame_calls = 0
        self.last_timestamp = 0
        self.stale = None
        self.ignore_writes = False
        self.fail_write_after_change = False
        self.fail_read_after_write = False
        self.fail_discard_after_write = False
        self.raw_alignment = 0
        self.raw_values = [0, 100, 500, 1023]
        self.mutate_on_frame = None

    def controls(self):
        self.events.append(("get",))
        if self.fail_read_after_write and any(event[0] == "set" for event in self.events):
            raise native.NativeError("fixture_read_failed", -5)
        output = {}
        for key, value in self.values.items():
            row = {"value": value, "writable": True, "active": True, "nativeName": key}
            if type(value) is not bool:
                low, high, step = (100, 20_000, 100) if key == "exposureUs" else (1, 8, .25) if key == "gain" else (.5, 4, .1) if key in ("redGain", "blueGain") else (-180, 180, 1) if key == "hue" else (0, 255, 1)
                row.update(min=low, max=high, step=step)
                if key in ("exposureUs", "gain"):
                    row["active"] = not self.values["autoExposure"]
                if key in ("redGain", "blueGain"):
                    row["active"] = not self.values["autoWhiteBalance"]
                if key in ("brightness", "contrast", "saturation", "hue") and "autoColorProcessing" in self.values:
                    row["active"] = not self.values["autoColorProcessing"]
            output[key] = row
        return copy.deepcopy(output)

    def set_control(self, name, value):
        self.events.append(("set", name, value))
        if not self.ignore_writes:
            self.values[name] = value
        if self.fail_write_after_change:
            raise native.NativeError("fixture_write_failed", -5)

    def start(self):
        self.events.append(("start",))
        self.running = True

    def stop(self):
        self.events.append(("stop",))
        self.running = False

    def close(self):
        self.events.append(("close",))

    def frame(self, raw=False):
        self.events.append(("frame", raw))
        self.frame_calls += 1
        if self.fail_discard_after_write and any(event[0] == "set" for event in self.events):
            raise native.NativeError("fixture_frame_failed", -5)
        if self.mutate_on_frame == self.frame_calls:
            self.values["brightness"] += 1
        if self.stale != "frame_id":
            self.frame_number += 1
        if self.stale != "timestamp":
            self.last_timestamp += 1_000_000
        info = dict(width=2, height=2, frame_id=self.frame_number, timestamp_ns=self.last_timestamp,
                    stride_y=4, stride_uv=4, size_y=8, size_uv=4, bit_depth=8, bayer=0, packing=3, alignment=0)
        if raw:
            info.update(stride_y=6, stride_uv=0, size_y=12, size_uv=0, bit_depth=10, packing=0, alignment=self.raw_alignment)
            words = [value << 6 if self.raw_alignment else value for value in self.raw_values]
            data = struct.pack("<2H", *words[:2]) + b"xx" + struct.pack("<2H", *words[2:]) + b"zz"
        else:
            luminance = 16 + self.frame_number % 200
            data = bytes([luminance, luminance, 247, 249] * 2) + bytes([128, 128, 251, 253])
        return data, info


class CameraTests(unittest.TestCase):
    def test_probe_reports_binding_declarations_without_starting_or_writing(self):
        self.assertEqual(self.camera.execute('probe', {})['facts']['calibrationBindings'], [])
        declared = native.Camera({**self.config, 'calibrationBindings': {'awb': {'evidenceRef': 'fixture/declaration-only'}}}, backend=self.backend, preflight=self.preflight)
        facts = declared.execute('probe', {})['facts']
        self.assertEqual(facts['calibrationBindings'], ['awb'])
        self.assertFalse(facts['hardwareVerified'])
        self.assertFalse(any(event[0] in ('start', 'set') for event in self.backend.events))

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="x5-sdk-protocol-fixture-")
        self.root = Path(self.temporary.name)
        self.backend = StatefulSdkFixture()
        self.preflight_calls = []
        self.config = {"token": "sdk-protocol-fixture-private-token-0123456789", "board": "RDK X5", "sensorModel": "IMX415",
                       "sensorVendor": "Sony", "sdkVersion": "fixture-sdk-not-hardware", "cameraInterface": "MIPI CSI-2",
                       "cameraMode": "fixture-2x2-not-hardware", "nativeLibrary": str(self.root / "fixture-never-loaded.so"),
                       "sensorConfig": "imx415-30fps-2lane", "csiPort": 0, "port": 3217, "stateDir": str(self.root / "state"),
                       "colorMatrix": "bt601", "colorRange": "limited", "blackLevel": 0, "whiteLevel": 1023, "discardFrames": 1}
        self.camera = native.Camera(self.config, backend=self.backend, preflight=self.preflight)

    def tearDown(self):
        self.temporary.cleanup()

    def test_receiver_policy_is_explicit_profile_bound_and_does_not_accept_paths(self):
        config = {**self.config, 'sensorConfig': 'imx415-30fps-4lane', 'csiPort': 2}
        policy = {'kind': 'imx415-host2-stop-check-v1', **{key: config[key] for key in ('sdkVersion', 'cameraMode', 'sensorConfig', 'csiPort')}, 'driverSha256': 'a' * 64, 'evidenceRef': 'explicit-fixture/no-hardware-qualification'}
        config['receiverCompatibility'] = policy
        native.validate_config(config)
        for change in ({'kind': 'arbitrary-registers'}, {'csiPort': 0}, {'sdkVersion': 'other'}, {'driverSha256': 'bad'}, {'evidenceRef': ''}, {'driverPath': '/untrusted.so'}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'receiver_compatibility_policy'):
                native.validate_config({**config, 'receiverCompatibility': {**policy, **change}})

    def raw_profile_config(self):
        config = {**self.config, 'sensorConfig': 'imx415-30fps-4lane', 'csiPort': 2}
        identity = {key: config[key] for key in ('sdkVersion', 'cameraMode', 'sensorConfig', 'csiPort')}
        config['nv12FrameIdentityEvidence'] = {key: config[key] for key in ('sdkVersion', 'cameraMode', 'sensorConfig')}
        config['nv12FrameIdentityEvidence']['evidenceRef'] = 'fixture/no-hardware'
        config['receiverCompatibility'] = {'kind': 'imx415-host2-stop-check-v1', **identity, 'driverSha256': 'a' * 64, 'evidenceRef': 'fixture/no-hardware'}
        config['rawCaptureProfile'] = {'kind': 'imx415-host2-raw10-timestamp-gbrg-v1', **identity,
            'driverSha256': 'a' * 64, 'nativeSha256': 'b' * 64, 'bayer': 'GBRG',
            'bayerEvidenceRef': 'fixture/driver-declaration-not-physical-CFA', 'identityEvidenceRef': 'fixture/SDK-timestamp-not-hardware'}
        return config

    def test_bpu_can_be_disabled_before_opening_camera(self):
        self.backend.abi = 2
        self.camera.config['bpuPreviewProfile'] = False
        self.assertEqual(self.camera.capabilities()['previewModes'], ['camera'])
        with self.assertRaisesRegex(native.NativeError, 'bpu_preview_disabled'):
            self.camera.execute('preview_start', {'mode': 'bpu-detection'})
        self.assertFalse(self.backend.running)

    def test_missing_bpu_assets_keep_plain_camera_preview_available(self):
        self.backend.abi = 2
        module = mock.Mock()
        module.verify_assets.side_effect = ValueError('bpu_preview_assets_missing')
        with mock.patch.object(native, 'sibling', return_value=module):
            self.assertEqual(self.camera.capabilities()['previewModes'], ['camera'])
            with self.assertRaisesRegex(native.NativeError, 'bpu_preview_assets_missing'):
                self.camera.execute('preview_start', {'mode': 'bpu-detection'})
            self.assertFalse(self.backend.running)
        self.assertEqual(self.camera.execute('preview_start', {})['mode'], 'camera')

    def test_offline_replay_profile_binds_sdk_identity_and_every_dependency_without_request_paths(self):
        config = {**self.config, 'sensorConfig': 'imx415-30fps-4lane', 'csiPort': 2}
        profile = {'kind': 'imx415-host2-offline-isp-gbrg-v1', **{key: config[key] for key in ('sdkVersion','cameraMode','sensorConfig','csiPort')},
                   **{key: 'a' * 64 for key in ('nativeSha256','driverSha256','libvpfSha256','dummyDriverSha256','kernelDriverSha256')},
                   'evidenceRef': 'explicit-fixture-not-hardware'}
        camera_config = {**config, 'rawReplayProfile': profile}
        native.validate_config(camera_config)
        for change in ({'kind': 'arbitrary'}, {'csiPort': 0}, {'sdkVersion': 'other'}, {'nativeSha256': 'bad'},
                       {'dummyDriverSha256': 'bad'}, {'evidenceRef': ''}, {'libraryPath': '/untrusted.json'}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'raw_replay_profile'):
                native.validate_config({**camera_config, 'rawReplayProfile': {**profile, **change}})
        with mock.patch.object(native.Path, 'is_file', return_value=False), mock.patch.object(native.ctypes, 'CDLL') as load:
            with self.assertRaisesRegex(native.NativeError, 'binary_binding_mismatch'):
                native.NativeBackend(camera_config)
            load.assert_not_called()

    def test_preview_mode_rejects_invalid_values_before_opening_camera(self):
        for mode in ('shell', '', None, {}, 1):
            with self.subTest(mode=mode), self.assertRaisesRegex(ValueError, 'preview_mode_invalid'):
                self.camera.execute('preview_start', {'mode': mode})
        self.assertFalse(self.backend.running)

    def test_bpu_profile_cannot_select_arbitrary_model_paths_or_hashes(self):
        profile = {'kind': 'official-yolo11n-x5-v1', 'modelSha256': '1cbe63d90aecaf094349b8ec3199a000c7041ed7a62b5aee163673d3047024c4'}
        native.validate_config({**self.config, 'bpuPreviewProfile': profile})
        for change in ({'path': '/tmp/model.bin'}, {'modelSha256': 'a' * 64}, {'kind': 'custom'}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'bpu_preview_profile_invalid'):
                native.validate_config({**self.config, 'bpuPreviewProfile': {**profile, **change}})

    def test_preview_cursor_requires_a_new_sdk_timestamp_and_rejects_invalid_inputs(self):
        first = self.camera.execute('preview_frame', {})
        cursor = first['evidence']['sdkTimestampNs']
        second = self.camera.execute('preview_frame', {'afterSdkTimestampNs': cursor})
        self.assertGreater(int(second['evidence']['sdkTimestampNs']), int(cursor))
        with self.assertRaisesRegex(native.NativeError, 'camera_preview_cursor_not_advanced'):
            self.camera.execute('preview_frame', {'afterSdkTimestampNs': '18446744073709551615'})
        calls = self.backend.frame_calls
        for value in ('0', '-1', '1.0', '', '18446744073709551616', 1, True):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'preview_cursor_invalid'):
                self.camera.execute('preview_frame', {'afterSdkTimestampNs': value})
        self.assertEqual(self.backend.frame_calls, calls)

    def queue_drain_config(self):
        config = {**self.config, 'sensorConfig': 'imx415-30fps-4lane', 'csiPort': 2}
        config['nv12FrameIdentityEvidence'] = {**{key: config[key] for key in ('sdkVersion', 'cameraMode', 'sensorConfig')}, 'evidenceRef': 'fixture/timestamp-only-not-hardware'}
        config['previewQueueDrainProfile'] = {
            'kind': 'imx415-host2-nv12-six-buffer-discard-v1', 'discardFrames': 5,
            **{key: config[key] for key in ('sdkVersion', 'cameraMode', 'sensorConfig', 'csiPort')},
            **{key: hashlib.sha256(b'fixture-reviewed-binary').hexdigest() for key in ('nativeSha256', 'libvpfSha256', 'driverSha256')},
            'evidenceRef': 'fixture/paused-client-queue-not-hardware'}
        return config

    def test_preview_queue_profile_cannot_change_depth_identity_or_select_paths(self):
        config = self.queue_drain_config(); native.validate_config(config)
        for change in ({'discardFrames': 1}, {'discardFrames': True}, {'kind': 'latest-unqualified'}, {'sensorConfig': 'other'}, {'sdkVersion': 'other'}, {'nativeSha256': 'bad'}, {'driverPath': '/tmp/other.so'}, {'evidenceRef': 'bad\nref'}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'preview_queue_drain_profile'):
                native.validate_config({**config, 'previewQueueDrainProfile': {**config['previewQueueDrainProfile'], **change}})
        with self.assertRaisesRegex(ValueError, 'preview_queue_drain_profile'):
            native.validate_config({**config, 'nv12FrameIdentityEvidence': None})

    def test_preview_queue_checks_frozen_binaries_before_loading_sdk(self):
        config = self.queue_drain_config()
        with mock.patch.object(native.Path, 'is_file', return_value=False), mock.patch.object(native.ctypes, 'CDLL') as load:
            with self.assertRaisesRegex(native.NativeError, 'preview_queue_binary_binding_mismatch'):
                native.NativeBackend(config)
            load.assert_not_called()
        with mock.patch.object(native.Path, 'is_file', return_value=True), mock.patch.object(native.Path, 'stat', return_value=mock.Mock(st_size=23)), mock.patch.object(native.Path, 'read_bytes', return_value=b'fixture-reviewed-binary'):
            native.NativeBackend.verify_preview_queue_bindings(config, config['previewQueueDrainProfile'])
            with self.assertRaisesRegex(native.NativeError, 'preview_queue_binary_binding_mismatch'):
                native.NativeBackend.verify_preview_queue_bindings(config, {**config['previewQueueDrainProfile'], 'driverSha256': 'a' * 64})

    def test_every_qualified_preview_drains_backlog_and_returns_the_next_sdk_frame(self):
        self.camera = native.Camera(self.queue_drain_config(), backend=self.backend, preflight=self.preflight)
        self.camera.start()
        for operation in ('preview_frame', 'capture_frame'):
            before = self.backend.frame_number
            result = self.camera.execute(operation, {})
            # start() also verifies one real frame when the flow is already up.
            self.assertEqual(int(result['evidence']['frameId']), before + 7)
            self.assertEqual(result['evidence']['queueDrain']['discardedFrames'], 5)
            self.assertEqual(result['evidence']['queueDrain']['profileSha256'], native.digest(self.camera.config['previewQueueDrainProfile']))
            self.assertFalse(any(event[0] == 'set' for event in self.backend.events))

    def test_queue_drain_preserves_control_change_and_stale_frame_rejection(self):
        self.camera = native.Camera(self.queue_drain_config(), backend=self.backend, preflight=self.preflight)
        self.camera.start();self.backend.mutate_on_frame = self.backend.frame_calls + 3
        with mock.patch.object(self.camera.frame_tools, 'nv12_to_png') as encode:
            with self.assertRaisesRegex(native.NativeError, 'isp_controls_changed_during_capture'):
                self.camera.image()
            encode.assert_not_called()
        self.backend.stale = 'timestamp'
        with mock.patch.object(self.camera.frame_tools, 'nv12_to_png') as encode:
            with self.assertRaisesRegex(native.NativeError, 'camera_frame_stale'):
                self.camera.image()
            encode.assert_not_called()

    def test_unqualified_preview_keeps_existing_behavior_and_does_not_claim_queue_drain(self):
        self.camera.start();before = self.backend.frame_calls
        result = self.camera.image()
        self.assertEqual(self.backend.frame_calls, before + 2)
        self.assertNotIn('queueDrain', result['evidence'])

    def test_full_isp_configuration_change_during_capture_rejects_image_binding(self):
        self.camera.start()
        self.backend.isp = mock.Mock()
        self.backend.isp.read.side_effect = lambda: {'kind': 'fixture-full-isp', 'brightness': self.backend.values['brightness']}
        # start() observes one frame; the image's following SDK frame changes
        # the full ISP state, as a separate SDK actor/automatic mode could do.
        self.backend.mutate_on_frame = self.backend.frame_calls + 2
        with mock.patch.object(self.camera.frame_tools, 'nv12_to_png', wraps=self.camera.frame_tools.nv12_to_png) as encode:
            with self.assertRaisesRegex(native.NativeError, 'isp_controls_changed_during_capture'):
                self.camera.image()
            encode.assert_not_called()

    def test_image_hash_binds_capture_configuration_before_png_work(self):
        self.camera.start()
        initial = self.backend.values['brightness']
        captured = {'kind': 'fixture-full-isp', 'brightness': initial}
        self.backend.isp = mock.Mock()
        self.backend.isp.read.side_effect = lambda: {'kind': 'fixture-full-isp', 'brightness': self.backend.values['brightness']}
        encode = self.camera.frame_tools.nv12_to_png
        def encode_then_change(*args, **kwargs):
            png = encode(*args, **kwargs)
            self.backend.values['brightness'] += 1
            return png
        with mock.patch.object(self.camera.frame_tools, 'nv12_to_png', side_effect=encode_then_change):
            result = self.camera.image()
        self.assertEqual(result['tuningHash'], native.digest(captured))
        self.assertEqual(self.backend.isp.read.call_count, 2)
        self.assertEqual(self.backend.values['brightness'], initial + 1)

    def test_preview_and_archive_keep_dimensions_with_explicit_lossless_encoding(self):
        preview = self.camera.execute('preview_frame', {})
        archived = self.camera.execute('capture_frame', {})
        self.assertEqual((preview['width'], preview['height']), (archived['width'], archived['height']))
        self.assertEqual(preview['evidence']['encoding'], {'format': 'png-rgb8', 'compressionLevel': 1, 'sameFrameSizeFallback': False})
        self.assertEqual(archived['evidence']['encoding'], {'format': 'png-rgb8', 'compressionLevel': 6, 'sameFrameSizeFallback': False})

    def test_oversize_fast_encoding_reuses_same_sdk_frame_for_bounded_fallback(self):
        self.camera.start();before = self.backend.frame_calls
        encode = self.camera.frame_tools.nv12_to_png;calls = []
        def oversized_then_normal(*args, **kwargs):
            calls.append((args, kwargs))
            return b'x' * (16 * 1024 * 1024 + 1) if kwargs['compression_level'] == 1 else encode(*args, **kwargs)
        with mock.patch.object(self.camera.frame_tools, 'nv12_to_png', side_effect=oversized_then_normal):
            result = self.camera.execute('preview_frame', {})
        self.assertEqual(self.backend.frame_calls, before + 2)
        self.assertEqual([kw['compression_level'] for _, kw in calls], [1, 6])
        self.assertEqual(calls[0][0], calls[1][0])
        self.assertEqual(result['evidence']['encoding'], {'format': 'png-rgb8', 'compressionLevel': 6, 'sameFrameSizeFallback': True})
        self.assertEqual(result['sha256'], hashlib.sha256(base64.b64decode(result['contentBase64'])).hexdigest())

    def test_both_encoding_levels_over_limit_fail_without_reacquiring_image(self):
        self.camera.start();before = self.backend.frame_calls
        with mock.patch.object(self.camera.frame_tools, 'nv12_to_png', return_value=b'x' * (16 * 1024 * 1024 + 1)) as encode:
            with self.assertRaisesRegex(native.NativeError, 'camera_image_output_limit'):
                self.camera.execute('preview_frame', {})
            self.assertEqual(encode.call_count, 2)
        self.assertEqual(self.backend.frame_calls, before + 2)

    def test_bpu_preview_uses_owned_model_and_stop_fences_new_capture(self):
        self.backend.abi = 2
        self.assertNotIn('bpuPreviewProfile', self.camera.config)
        processor = mock.Mock(checksum=native.BPU_PREVIEW_PROFILE['modelSha256'])
        processor.capture.return_value = (b'fixture-jpeg-not-hardware', {'sha256': 'a' * 64, 'tuningHash': 'b' * 64,
            'frameEvidence': {'source': 'fixture'}, 'detections': 2, 'mode': 'bpu-detection'})
        module = mock.Mock(BpuPreview=mock.Mock(return_value=processor))
        with mock.patch.object(native, 'sibling', return_value=module) as loader:
            self.assertEqual(self.camera.capabilities()['previewModes'], ['camera', 'bpu-detection'])
            module.BpuPreview.assert_not_called()
            self.assertFalse(self.backend.running)
            self.camera.execute('preview_start', {'mode': 'bpu-detection'})
            value = self.camera.execute('preview_frame', {})
            self.assertEqual(value['inference']['detections'], 2)
            self.assertEqual(value['mimeType'], 'image/jpeg')
            self.camera.execute('preview_stop', {})
            self.assertEqual(self.camera.preview_mode, 'camera')
            self.camera.execute('preview_start', {'mode': 'bpu-detection'})
            loader.assert_called_once_with('vision-x5-bpu-preview')
            module.verify_assets.assert_called_once_with()
            processor.capture.assert_called_once_with(self.camera)

    def test_raw_profile_is_bound_and_cannot_supply_arbitrary_bayer_or_disable_identity_checks(self):
        config = self.raw_profile_config()
        native.validate_config(config)
        for change in ({'bayer': 'RGGB'}, {'kind': 'anything'}, {'csiPort': 0}, {'driverSha256': 'c' * 64},
                       {'nativeSha256': 'bad'}, {'identityEvidenceRef': ''}, {'extra': True}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'raw_capture_profile'):
                native.validate_config({**config, 'rawCaptureProfile': {**config['rawCaptureProfile'], **change}})

    def test_uninjected_raw_keeps_zero_id_and_requires_fresh_sdk_timestamp(self):
        config = self.raw_profile_config()
        camera = native.Camera(config, backend=self.backend, preflight=self.preflight)
        original_frame = self.backend.frame
        def zero_id(raw=False):
            blob, info = original_frame(raw)
            info['frame_id'] = 0
            if raw: info['bayer'] = 3
            return blob, info
        self.backend.frame = zero_id
        camera.execute('bringup', {})
        first = camera.execute('capture_raw', {'scene': 'fixture'})
        second = camera.execute('capture_raw', {'scene': 'fixture'})
        self.assertEqual(first['metadata']['bayer'], 'GBRG')
        self.assertEqual(first['metadata']['exposureUs'], 1000)
        self.assertEqual(first['metadata']['gain'], 2)
        self.assertEqual(first['evidence']['captureSettingsReadback'], 'manual_sdk_settings_before_and_after_capture')
        self.assertEqual(second['evidence']['frameId'], '0')
        self.assertFalse(second['evidence']['frameIdInjection'])
        self.assertEqual(second['evidence']['bayerSource'], 'hash_bound_sensor_driver_declaration')
        self.assertEqual(second['evidence']['physicalCfaCalibration'], 'unverified')
        self.assertGreater(int(second['evidence']['sdkTimestampNs']), int(first['evidence']['sdkTimestampNs']))
        self.backend.stale = 'timestamp'
        with self.assertRaisesRegex(native.NativeError, 'camera_frame_stale'):
            camera.execute('capture_raw', {'scene': 'fixture'})

    def test_raw_profile_native_hash_is_checked_before_loading_library(self):
        with mock.patch.object(native.ctypes, 'CDLL') as load:
            with self.assertRaisesRegex(native.NativeError, 'raw_profile_native_binding_mismatch'):
                native.NativeBackend(self.raw_profile_config())
            load.assert_not_called()

    def test_functional_raw_profile_requires_all_binary_bindings_and_explicit_provenance(self):
        config = self.raw_profile_config()
        raw = {**config['rawCaptureProfile'], 'kind': 'imx415-host2-raw10-functional-gbrg-v2',
               'libvpfSha256': 'c' * 64, 'kernelDriverSha256': 'd' * 64,
               'functionalEvidenceRef': 'fixture/on-off-on-not-hardware'}
        config['rawCaptureProfile'] = raw
        native.validate_config(config)
        for key in ('kernelDriverSha256', 'libvpfSha256', 'functionalEvidenceRef'):
            invalid = dict(raw); invalid.pop(key)
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'raw_capture_profile'):
                native.validate_config({**config, 'rawCaptureProfile': invalid})
        with mock.patch.object(native.Path, 'is_file', return_value=False), mock.patch.object(native.ctypes, 'CDLL') as load:
            with self.assertRaisesRegex(native.NativeError, 'raw_capture_binary_binding_mismatch'):
                native.NativeBackend(config)
            load.assert_not_called()
        camera = native.Camera(config, self.backend)
        evidence = camera.frame_evidence({'packing': 0, 'frame_id': 0, 'timestamp_ns': 123000})
        self.assertEqual(evidence['vinConfigurationReadback'], 'unavailable_qualified_stub')
        self.assertEqual(evidence['functionalEvidenceRef'], raw['functionalEvidenceRef'])
        self.assertEqual(evidence['rawQualification'], 'hash_bound_on_off_on_capture_and_per_frame_invariants')

    def test_receiver_driver_hash_is_checked_before_optional_native_open(self):
        backend = native.NativeBackend.__new__(native.NativeBackend)
        backend.config = {**self.config, 'receiverCompatibility': {'driverSha256': 'a' * 64}}
        backend.ctx = native.ctypes.c_void_p(); backend.open_failed = False
        backend.lib = mock.Mock()
        with mock.patch.object(native.Path, 'is_file', return_value=False):
            with self.assertRaisesRegex(native.NativeError, 'receiver_profile_driver_binding_mismatch'): backend.open()
        backend.lib.x5w_open.assert_not_called(); backend.lib.x5w_open_with_receiver_policy.assert_not_called()

    def test_missing_receiver_extension_does_not_fall_back_to_default_open(self):
        class Library:
            def __init__(self, abi):
                self.x5w_abi_version = mock.Mock(return_value=abi)
                self.x5w_config_supported = mock.Mock(return_value=0)
                self.x5w_open = mock.Mock()
            def __getattr__(self, name):
                if name == 'x5w_open_with_receiver_policy': raise AttributeError(name)
                value = mock.Mock(); setattr(self, name, value); return value
        for abi in (1, 2):
            lib = Library(abi)
            with mock.patch.object(native.ctypes, 'CDLL', return_value=lib):
                native.NativeBackend(self.config)  # Default ABI behavior stays available.
                with self.assertRaises(native.NativeError):
                    native.NativeBackend({**self.config, 'receiverCompatibility': {'driverSha256': 'a' * 64}})
            lib.x5w_open.assert_not_called()

    def test_bound_receiver_policy_selects_optional_native_function_only(self):
        backend = native.NativeBackend.__new__(native.NativeBackend)
        backend.config = {**self.config, 'receiverCompatibility': {'driverSha256': hashlib.sha256(b'reviewed-fixture-driver').hexdigest()}}
        backend.ctx = native.ctypes.c_void_p(); backend.open_failed = False; backend.abi = 1
        backend.lib = mock.Mock()
        def opened(_name, _port, policy, out):
            self.assertEqual(policy, 1); native.ctypes.cast(out, native.ctypes.POINTER(native.ctypes.c_void_p))[0] = native.ctypes.c_void_p(123); return 0
        backend.lib.x5w_open_with_receiver_policy.side_effect = opened
        with mock.patch.object(native.Path, 'is_file', return_value=True), mock.patch.object(native.Path, 'stat', return_value=mock.Mock(st_size=23)), mock.patch.object(native.Path, 'read_bytes', return_value=b'reviewed-fixture-driver'), mock.patch.object(native.Path, 'read_text', autospec=True, side_effect=lambda file: '3000' if file.name == 'wait_ms' else '0'):
            backend.open()
        backend.lib.x5w_open.assert_not_called(); backend.lib.x5w_open_with_receiver_policy.assert_called_once()

    def test_receiver_profile_rejects_disabled_HS_checks_before_native_open(self):
        backend = native.NativeBackend.__new__(native.NativeBackend)
        backend.config = {**self.config, 'receiverCompatibility': {'driverSha256': hashlib.sha256(b'fixture').hexdigest()}}
        backend.ctx = native.ctypes.c_void_p(); backend.open_failed = False; backend.lib = mock.Mock()
        for changed in ({'nocheck': '1'}, {'notimeout': '1'}, {'wait_ms': '0'}):
            values = {'nocheck': '0', 'notimeout': '0', 'wait_ms': '3000', **changed}
            with mock.patch.object(native.Path, 'is_file', return_value=True), mock.patch.object(native.Path, 'stat', return_value=mock.Mock(st_size=7)), mock.patch.object(native.Path, 'read_bytes', return_value=b'fixture'), mock.patch.object(native.Path, 'read_text', autospec=True, side_effect=lambda file: values[file.name]):
                with self.assertRaisesRegex(native.NativeError, 'receiver_profile_safety_binding_mismatch'): backend.open()
        backend.lib.x5w_open_with_receiver_policy.assert_not_called()

    def preflight(self):
        self.preflight_calls.append("fixture")
        return {"source": "sdk-protocol-fixture", "ready": False, "hardwareVerified": False}

    def tuning(self, **changes):
        values = copy.deepcopy(self.backend.values)
        values.update(changes)
        return {"kind": native.KIND, "controls": values}

    def apply(self, tuning, operation="apply_tuning"):
        return self.camera.execute(operation, {"tuning": tuning, "tuningHash": native.digest(tuning)})

    def journal(self):
        return json.loads(self.camera.journal_file.read_text())

    def test_missing_sdk_probe_and_pipeline_report_actual_not_ready(self):
        config = {**self.config, "stateDir": str(self.root / "missing-sdk-state")}
        with mock.patch.object(native, "NativeBackend", side_effect=native.NativeError("native_sdk_unavailable")) as load:
            camera = native.Camera(config, preflight=self.preflight)
        self.assertEqual(load.call_count, 1)
        result = camera.execute("probe", {})
        self.assertFalse(result["facts"]["nativeSdkAvailable"])
        self.assertFalse(result["facts"]["hardwareVerified"])
        self.assertEqual(result["facts"]["nativeSdkReason"], "native_sdk_unavailable")
        self.assertFalse(camera.execute("pipeline_validate", {})["passed"])
        self.assertEqual(camera.capabilities()["operations"], ["probe", "pipeline_validate"])
        with self.assertRaisesRegex(native.NativeError, "native_sdk_unavailable"):
            camera.execute("bringup", {})

    def test_fixture_capabilities_never_promote_protocol_success_to_hardware_verified(self):
        capabilities = self.camera.capabilities()
        self.assertFalse(capabilities["hardwareVerified"])
        self.assertFalse(capabilities["rawReplay"])
        self.assertNotIn("process_raw", capabilities["operations"])
        self.camera.execute("bringup", {})
        self.assertFalse(self.camera.execute("probe", {})["facts"]["hardwareVerified"])
        self.assertEqual(self.preflight_calls, ["fixture"])

    def test_bringup_observes_new_monotonic_frames_and_preserves_fixture_source(self):
        first = self.camera.execute("bringup", {})
        second = self.camera.execute("bringup", {})
        self.assertTrue(first["passed"])
        first_evidence = first["evidence"]["evidence"]
        second_evidence = second["evidence"]["evidence"]
        self.assertGreater(int(second_evidence["frameId"]), int(first_evidence["frameId"]))
        self.assertGreater(int(second_evidence["sdkTimestampNs"]), int(first_evidence["sdkTimestampNs"]))
        self.assertEqual(second_evidence["timestampSource"], "hbn_frame_info.tv_timeval")
        self.assertEqual(second_evidence["source"], "sdk-protocol-fixture")
        self.assertEqual(second_evidence["hardwareAcceptance"], "unverified")
        self.assertTrue(self.camera.execute("pipeline_validate", {})["passed"])

    def optional_nv12_ids(self, value=0):
        self.config['nv12FrameIdentityEvidence'] = {key: self.config[key] for key in ('sdkVersion', 'cameraMode', 'sensorConfig')}
        self.config['nv12FrameIdentityEvidence']['evidenceRef'] = 'software-fixture/zero-ID-new-timestamps'
        self.camera.config['nv12FrameIdentityEvidence'] = self.config['nv12FrameIdentityEvidence']
        original = self.backend.frame
        def frame(raw=False):
            data, info = original(raw)
            info = dict(info, frame_id=value)
            return data, info
        self.backend.frame = frame

    def test_nv12_optional_zero_id_retains_actual_id_and_requires_new_time(self):
        self.optional_nv12_ids()
        self.camera.execute('bringup', {})
        result = self.camera.execute('capture_frame', {})
        self.assertEqual(result['evidence']['frameId'], '0')
        self.assertEqual(result['evidence']['frameIdQualification'], 'not_qualified')
        self.backend.stale = 'timestamp'
        with self.assertRaisesRegex(native.NativeError, 'camera_frame_stale'):
            self.camera.execute('capture_frame', {})

    def test_nv12_optional_policy_does_not_admit_repeated_positive_id(self):
        self.optional_nv12_ids(7)
        with self.assertRaisesRegex(native.NativeError, 'camera_frame_stale'):
            self.camera.execute('bringup', {})

    def test_nv12_optional_policy_does_not_relax_raw_counter(self):
        self.optional_nv12_ids()
        self.camera.take_frame(True)
        with self.assertRaisesRegex(native.NativeError, 'camera_frame_stale'):
            self.camera.take_frame(True)

    def test_nv12_optional_policy_must_match_current_private_profile(self):
        self.optional_nv12_ids()
        native.validate_config(self.config)
        self.config['nv12FrameIdentityEvidence']['sdkVersion'] = 'another-sdk'
        with self.assertRaisesRegex(ValueError, 'frame_identity_evidence'):
            native.validate_config(self.config)

    def stream_settle_policy(self):
        policy = {key: self.config[key] for key in ('sdkVersion', 'cameraMode', 'sensorConfig')}
        policy.update(minimumSeconds=.5, maximumSeconds=3, sampleIntervalSeconds=.1, stableSamples=3, relativeTolerance=.02, evidenceRef='explicit-software-fixture')
        self.camera.config['initialStreamSettlePolicy'] = policy
        return policy

    def test_stream_settle_observes_stable_getters_while_draining_real_fixture_frames(self):
        import itertools
        self.stream_settle_policy()
        class Observer:
            calls = 0
            def auto_output_observation(inner):
                inner.calls += 1
                return {'modes': {'exposure': 0, 'awb': 0}, 'values': {'sdkGetter': 1 if inner.calls >= 5 else inner.calls}}
        observer = Observer(); self.camera.full_isp = lambda: observer
        with mock.patch.object(native.time, 'monotonic', side_effect=itertools.count(0, .1)):
            evidence = self.camera.settle_initial_stream()
        self.assertEqual(evidence['status'], 'observed_stable')
        self.assertGreaterEqual(evidence['elapsedSeconds'], .5)
        self.assertGreaterEqual(observer.calls, 7)
        self.assertGreaterEqual(evidence['framesDrained'], 7)
        self.assertLessEqual(evidence['maximumRelativeSpread'], .02)

    def test_stream_settle_timeout_does_not_claim_stability(self):
        import itertools
        policy = self.stream_settle_policy(); policy['maximumSeconds'] = 1
        class Observer:
            calls = 0
            def auto_output_observation(inner):
                inner.calls += 1
                return {'modes': {'exposure': 0, 'awb': 0}, 'values': {'sdkGetter': 1 + inner.calls % 2}}
        self.camera.full_isp = lambda: ObserverInstance
        ObserverInstance = Observer()
        with mock.patch.object(native.time, 'monotonic', side_effect=itertools.count(0, .1)):
            with self.assertRaisesRegex(native.NativeError, 'auto_settle_unconfirmed'):
                self.camera.settle_initial_stream()

    def test_stream_settle_policy_is_profile_bound_and_cannot_be_unbounded(self):
        policy = self.stream_settle_policy()
        native.validate_config(self.camera.config)
        for key, value in [('sdkVersion', 'other-sdk'), ('maximumSeconds', 31), ('stableSamples', True), ('relativeTolerance', 0), ('sampleIntervalSeconds', .001)]:
            changed = copy.deepcopy(self.camera.config); changed['initialStreamSettlePolicy'][key] = value
            with self.assertRaisesRegex(ValueError, 'initial_stream_settle_policy'):
                native.validate_config(changed)

    def test_repeated_frame_id_or_sensor_timestamp_is_rejected(self):
        self.camera.execute("bringup", {})
        for stale in ("frame_id", "timestamp"):
            self.backend.stale = stale
            with self.assertRaisesRegex(native.NativeError, "camera_frame_stale"):
                self.camera.execute("capture_frame", {})
            self.backend.stale = None

    def test_nv12_capture_returns_real_png_hash_and_control_snapshot(self):
        result = self.camera.execute("capture_frame", {"scene": "fixture scene"})
        png = base64.b64decode(result["contentBase64"], validate=True)
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(struct.unpack(">II", png[16:24]), (2, 2))
        self.assertEqual(hashlib.sha256(png).hexdigest(), result["sha256"])
        self.assertEqual(result["tuningHash"], native.digest(self.camera.configuration(self.backend.controls())))
        self.assertEqual(result["evidence"]["inputKind"], "x5-isp-nv12")
        self.assertEqual(result["evidence"]["source"], "sdk-protocol-fixture")

    def test_raw_capture_preserves_samples_hash_and_declared_layout(self):
        for alignment in (0, 1):
            self.backend.raw_alignment = alignment
            result = self.camera.execute("capture_raw", {"scene": "fixture raw"})
            data = base64.b64decode(result["contentBase64"], validate=True)
            self.assertEqual(data, struct.pack("<4H", *self.backend.raw_values))
            self.assertEqual(result["sha256"], hashlib.sha256(data).hexdigest())
            self.assertEqual(result["metadata"]["packing"], "unpacked16le")
            self.assertEqual(result["metadata"]["stride"], 4)
            self.assertEqual(result["metadata"]["bitDepth"], 10)
            self.assertEqual(result["evidence"]["hardwareAcceptance"], "unverified")

    def test_cproc_explicit_mode_switch_unlocks_controls_and_restores_auto(self):
        self.backend.values['autoColorProcessing'] = True
        self.camera.execute('bringup', {})
        original = self.camera.configuration(self.camera.controls())
        with self.assertRaisesRegex(ValueError, 'manual_isp_control_inactive'):
            self.camera.execute('controls_set', {'values': {'brightness': 80}})
        self.camera.execute('controls_set', {'values': {'autoColorProcessing': False}})
        self.camera.execute('controls_set', {'values': {'brightness': 80}})
        self.assertEqual(self.backend.values['brightness'], 80)
        self.assertIn(('set', 'autoColorProcessing', False), self.backend.events)
        self.apply(original, 'restore_tuning')
        self.assertTrue(self.backend.values['autoColorProcessing'])
        self.assertEqual(self.camera.configuration(self.camera.controls()), original)

    def test_sdk_line_period_requires_the_actual_float_line_product(self):
        period = ctypes.c_float(1 / 40500).value * 1e6
        actual = ctypes.c_float(ctypes.c_float(1 / 40500).value * 810).value * 1e6
        controls = {'exposureUs': {'value': actual, 'min': 100, 'max': 31000, 'writable': True,
                    'active': True, 'nativePrecision': 'seconds-float32-us', 'nativeLinePeriodUs': period}}
        self.camera.validate_values({'exposureUs': actual}, controls)
        with self.assertRaisesRegex(ValueError, 'isp_control_float32_required'):
            self.camera.validate_values({'exposureUs': ctypes.c_float(.02).value * 1e6}, controls)

    def test_fixed_scale_awb_and_log2_gain_quantization_require_canonical_values(self):
        snapped_gain = ctypes.c_float(2.0 ** (51 / 32.0)).value
        snapped_awb = ctypes.c_float(1638 / 1024.0).value
        controls = {
            'gain': {'value': 1.0, 'min': 1.0, 'max': 250.6, 'writable': True, 'active': True, 'nativePrecision': 'float32', 'nativeLog2GainSteps': 32},
            'blueGain': {'value': 2.5, 'min': 1.0, 'max': 3.996, 'writable': True, 'active': True, 'nativePrecision': 'float32', 'nativeFixedScale': 1024},
        }
        self.camera.validate_values({'gain': snapped_gain, 'blueGain': snapped_awb}, controls)
        with self.assertRaisesRegex(ValueError, 'isp_control_float32_required'):
            self.camera.validate_values({'gain': 3.0}, controls)
        with self.assertRaisesRegex(ValueError, 'isp_control_float32_required'):
            self.camera.validate_values({'blueGain': ctypes.c_float(1.6).value}, controls)
        native.validate_config({**self.config, 'awbGainLimits': {'min': 1, 'max': 3.996, 'fixedScale': 1024, 'evidenceRef': 'q10'},
                                'analogGainQuantization': {'log2Steps': 32, 'evidenceRef': 'q5'}})
        with self.assertRaisesRegex(ValueError, 'invalid_awb_operator_policy'):
            native.validate_config({**self.config, 'awbGainLimits': {'min': 1, 'max': 3.996, 'fixedScale': 0, 'evidenceRef': 'q10'}})
        with self.assertRaisesRegex(ValueError, 'invalid_gain_quantization_policy'):
            native.validate_config({**self.config, 'analogGainQuantization': {'log2Steps': 0, 'evidenceRef': 'q5'}})

    def test_auto_locked_controls_unlock_atomically_when_matching_auto_switch_disabled(self):
        snapped_gain = ctypes.c_float(2.0 ** (51 / 32.0)).value
        snapped_awb = ctypes.c_float(1638 / 1024.0).value
        controls = {
            'autoExposure': {'value': True, 'writable': True, 'active': True},
            'gain': {'value': 1.0, 'min': 1.0, 'max': 250.6, 'writable': False, 'active': False, 'nativePrecision': 'float32', 'nativeLog2GainSteps': 32},
            'autoWhiteBalance': {'value': True, 'writable': True, 'active': True},
            'blueGain': {'value': 2.5, 'min': 1.0, 'max': 3.996, 'writable': False, 'active': False, 'nativePrecision': 'float32', 'nativeFixedScale': 1024},
            'autoColorProcessing': {'value': True, 'writable': True, 'active': True},
            'brightness': {'value': 0.0, 'min': -127.0, 'max': 127.0, 'writable': False, 'active': False, 'nativeName': 'hbn_isp_cproc_attr_t.manual_attr.bright'},
        }
        # Without disabling the auto switch -> manual_isp_control_inactive
        with self.assertRaisesRegex(ValueError, 'manual_isp_control_inactive'):
            self.camera.validate_values({'gain': snapped_gain}, controls)
        with self.assertRaisesRegex(ValueError, 'manual_isp_control_inactive'):
            self.camera.validate_values({'brightness': 15.0}, controls)
        # Disabling the auto switch in the same request succeeds
        self.camera.validate_values({
            'autoExposure': False, 'gain': snapped_gain,
            'autoWhiteBalance': False, 'blueGain': snapped_awb,
            'autoColorProcessing': False, 'brightness': 15.0,
        }, controls)
        # Unqualified controls still fail closed with unsupported_isp_control
        unqualified = {**controls, 'gain': {**controls['gain'], 'qualificationRequired': 'exposure_mode_readback_unavailable_in_public_sdk_docs'}}
        with self.assertRaisesRegex(ValueError, 'unsupported_isp_control'):
            self.camera.validate_values({'autoExposure': False, 'gain': snapped_gain}, unqualified)

    def test_restoration_state_uses_settings_and_private_library_identity_across_snapshot_anchors(self):
        class Snapshots:
            def load_snapshot(inner, key):
                return {'librarySha256': 'b' * 64 if key == 'different-library' else 'a' * 64}
        self.camera.full_isp = lambda: Snapshots()
        original = {'kind': 'x5-hbn-isp-v2', 'snapshotId': 'old', 'layoutHash': 'layout', 'modules': {'cproc': {'mode': 0}}}
        current = {**original, 'snapshotId': 'fresh'}
        self.assertTrue(self.camera.same_configuration(current, original))
        self.assertFalse(self.camera.same_configuration({**current, 'snapshotId': 'different-library'}, original))
        self.assertFalse(self.camera.same_configuration({**current, 'modules': {'cproc': {'mode': 1}}}, original))
        self.assertFalse(self.camera.same_configuration({**current, 'layoutHash': 'other'}, original))

    def test_control_set_uses_independent_get_after_real_state_change(self):
        result = self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.assertEqual(self.backend.values["brightness"], 80)
        self.assertEqual(result["controls"]["brightness"]["value"], 80)
        self.assertEqual([event[0] for event in self.backend.events], ["get", "set", "get"])
        self.assertEqual(self.journal()["outcome"], "confirmed")
        self.assertEqual(self.journal()["original"]["controls"], self.backend.initial)

    def test_ignored_write_cannot_claim_independent_readback_hash(self):
        self.backend.ignore_writes = True
        with self.assertRaisesRegex(native.NativeError, "isp_readback_mismatch"):
            self.apply(self.tuning(brightness=80))
        self.assertEqual(self.backend.values, self.backend.initial)
        self.assertTrue(self.camera.unconfirmed)
        self.assertEqual(self.journal()["outcome"], "unconfirmed")

    def test_partial_write_failure_stays_unconfirmed_and_cannot_replay(self):
        self.backend.fail_write_after_change = True
        with self.assertRaisesRegex(native.NativeError, "fixture_write_failed"):
            self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.assertEqual(self.backend.values["brightness"], 80)
        self.assertTrue(self.camera.unconfirmed)
        self.assertEqual(self.journal()["outcome"], "unconfirmed")
        calls = copy.deepcopy(self.backend.events)
        self.backend.fail_write_after_change = False
        with self.assertRaisesRegex(ValueError, "isp_write_unconfirmed_restore_required"):
            self.camera.execute("controls_set", {"values": {"brightness": 90}})
        self.assertEqual(self.backend.events, calls)
        facts = self.camera.execute("probe", {})["facts"]
        self.assertEqual(facts["writeOutcome"], "unconfirmed")
        self.assertEqual(facts["recoveryOriginalHash"], native.digest(self.camera.original))
        self.assertNotIn("original", facts)
        self.assertNotIn("stateDir", facts)

    def test_failed_independent_read_after_set_blocks_further_writes(self):
        self.backend.fail_read_after_write = True
        with self.assertRaisesRegex(native.NativeError, "fixture_read_failed"):
            self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.assertTrue(self.camera.unconfirmed)
        with self.assertRaisesRegex(ValueError, "isp_write_unconfirmed_restore_required"):
            self.camera.execute("controls_set", {"values": {"brightness": 90}})

    def test_failed_discard_after_write_keeps_memory_and_journal_unconfirmed(self):
        self.camera.execute("bringup", {})
        self.backend.fail_discard_after_write = True
        with self.assertRaisesRegex(native.NativeError, "fixture_frame_failed"):
            self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.assertEqual(self.journal()["outcome"], "unconfirmed")
        self.assertTrue(self.camera.unconfirmed)
        self.backend.fail_discard_after_write = False
        self.assertTrue(self.camera.cleanup_required)
        self.assertTrue(self.journal()["cleanupRequired"])
        with self.assertRaisesRegex(ValueError, "camera_stream_cleanup_required"):
            self.camera.execute("controls_set", {"values": {"brightness": 90}})

    def test_restore_from_stopped_stream_requires_a_fresh_valid_frame(self):
        original = self.tuning()
        self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.assertFalse(self.camera.running)
        before = self.backend.frame_calls
        self.apply(original, "restore_tuning")
        self.assertGreater(self.backend.frame_calls, before)
        self.assertEqual(self.journal()["outcome"], "restored")

    def test_failed_recovery_frame_keeps_write_and_cleanup_fence_across_restart(self):
        original = self.tuning()
        self.camera.execute("controls_set", {"values": {"brightness": 80}})
        frame = self.backend.frame
        self.backend.frame = mock.Mock(side_effect=native.NativeError("fixture_frame_failed", -36))
        with self.assertRaisesRegex(native.NativeError, "fixture_frame_failed"):
            self.apply(original, "restore_tuning")
        self.assertEqual(self.backend.values, self.backend.initial)
        self.assertEqual(self.journal()["outcome"], "unconfirmed")
        restarted = native.Camera(self.config, backend=self.backend, preflight=self.preflight)
        self.assertTrue(restarted.cleanup_required)
        writes = sum(event[0] == "set" for event in self.backend.events)
        with self.assertRaisesRegex(native.NativeError, "camera_stream_cleanup_required"):
            restarted.execute("restore_tuning", {"tuning": original, "tuningHash": native.digest(original)})
        self.assertEqual(sum(event[0] == "set" for event in self.backend.events), writes)
        self.backend.frame = frame
        restarted.execute("preview_stop", {})
        self.assertFalse(self.journal()["cleanupRequired"])
        restarted.execute("restore_tuning", {"tuning": original, "tuningHash": native.digest(original)})
        self.assertEqual(self.journal()["outcome"], "restored")

    def test_restore_requires_complete_snapshot_and_hashes_actual_readback(self):
        original = self.tuning()
        self.apply(self.tuning(brightness=80, contrast=90))
        incomplete = {"kind": native.KIND, "controls": {"brightness": 64}}
        calls = len(self.backend.events)
        with self.assertRaisesRegex(ValueError, "complete_isp_snapshot_required"):
            self.apply(incomplete, "restore_tuning")
        self.assertEqual(len([event for event in self.backend.events[calls:] if event[0] == "set"]), 0)
        result = self.apply(original, "restore_tuning")
        self.assertEqual(self.backend.values, self.backend.initial)
        self.assertEqual(result["appliedHash"], native.digest(original))
        self.assertEqual(result["readbackHash"], native.digest(original))
        self.assertEqual(result["evidence"]["config"], original)
        self.assertFalse(result["evidence"]["fullEffectLibrary"])
        self.assertEqual(self.journal()["outcome"], "restored")

    def test_close_restores_actual_original_then_stops_and_fences_new_requests(self):
        self.camera.execute("bringup", {})
        self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.camera.close()
        self.assertEqual(self.backend.values, self.backend.initial)
        self.assertEqual(self.backend.events[-2:], [("stop",), ("close",)])
        self.assertFalse(self.camera.running)
        self.assertEqual(self.journal()["outcome"], "restored")
        calls = len(self.backend.events)
        with self.assertRaisesRegex(ValueError, "camera_adapter_closing"):
            self.camera.execute("preview_start", {})
        self.assertEqual(len(self.backend.events), calls)

    def test_close_failed_restore_still_stops_and_does_not_claim_recovery(self):
        self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.backend.ignore_writes = True
        with self.assertRaisesRegex(native.NativeError, "isp_readback_mismatch"):
            self.camera.close()
        self.assertEqual(self.backend.values["brightness"], 80)
        self.assertEqual(self.backend.events[-2:], [("stop",), ("close",)])
        self.assertTrue(self.camera.unconfirmed)
        self.assertEqual(self.journal()["outcome"], "unconfirmed")

    def test_restart_pending_journal_blocks_writes_until_complete_recovery(self):
        original = self.tuning()
        self.camera.original = original
        self.camera.retain_recovery_scope("modules")
        self.camera.journal("pending", self.tuning(brightness=80))
        self.backend.values["brightness"] = 80
        restarted = native.Camera(self.config, backend=self.backend, preflight=self.preflight)
        self.assertTrue(restarted.unconfirmed)
        self.assertEqual(restarted.original, original)
        calls = len(self.backend.events)
        with self.assertRaisesRegex(ValueError, "isp_write_unconfirmed_restore_required"):
            restarted.execute("controls_set", {"values": {"brightness": 90}})
        self.assertEqual(len(self.backend.events), calls)
        result = restarted.execute("restore_tuning", {"tuning": original, "tuningHash": native.digest(original)})
        self.assertEqual(result["readbackHash"], native.digest(original))
        self.assertFalse(restarted.unconfirmed)
        self.assertEqual(self.backend.values, self.backend.initial)

    def test_legacy_journal_without_intent_cannot_be_cleared_by_controls_only(self):
        self.apply(self.tuning(brightness=80))
        row=self.journal();row.pop("recoveryScope")
        self.camera.journal_file.write_text(json.dumps(row))
        restarted=native.Camera(self.config,backend=self.backend,preflight=self.preflight)
        self.assertEqual(restarted.recovery_scope,"library")
        calls=len(self.backend.events)
        with self.assertRaisesRegex(native.NativeError,"isp_full_library_restore_required"):
            restarted.execute("restore_tuning",{"tuning":self.tuning(),"tuningHash":native.digest(self.tuning())})
        self.assertEqual(len(self.backend.events),calls)
        self.assertTrue(restarted.unconfirmed)

    def test_invalid_identity_paths_and_request_keys_do_not_execute_sdk(self):
        for changes in ({"board": "RDK S100"}, {"sensorModel": "IMX999"}, {"cameraInterface": "USB UVC"},
                        {"sdkVersion": ""}, {"cameraMode": ""}, {"nativeLibrary": "relative.so"},
                        {"stateDir": "relative-state"}, {"sensorConfig": "imx415_mode;unsafe"}, {"csiPort": True}):
            with self.assertRaises(ValueError):
                native.Camera({**self.config, **changes}, backend=self.backend, preflight=self.preflight)
        for operation, inputs in (("probe", {"command": "unsafe"}), ("bringup", {"path": "/private/anywhere"}),
                                  ("controls_set", {"values": {"brightness": 80}, "url": "https://external.invalid"}),
                                  ("process_raw", {}), ("capture_raw", {"scene": ""})):
            with self.assertRaises(ValueError):
                self.camera.execute(operation, inputs)
        self.assertEqual(self.backend.events, [])

    def test_invalid_tuning_hash_out_of_range_and_inactive_control_never_write(self):
        with self.assertRaisesRegex(ValueError, "tuning_hash_mismatch"):
            self.camera.execute("apply_tuning", {"tuning": self.tuning(brightness=80), "tuningHash": "0" * 64})
        for values in ({"brightness": 256}, {"brightness": float("nan")}, {"invented": 1}, {"brightness": "80"}):
            with self.assertRaises(ValueError):
                self.camera.execute("controls_set", {"values": values})
        self.backend.values["autoExposure"] = True
        with self.assertRaisesRegex(ValueError, "manual_isp_control_inactive"):
            self.camera.execute("controls_set", {"values": {"exposureUs": 1200}})
        self.assertFalse(any(event[0] == "set" for event in self.backend.events))
        result = self.camera.execute("controls_set", {"values": {"autoExposure": False, "exposureUs": 1200}})
        self.assertFalse(result["controls"]["autoExposure"]["value"])
        self.assertEqual(result["controls"]["exposureUs"]["value"], 1200)

    def test_controls_change_during_frame_capture_rejects_configuration_label(self):
        self.camera.execute("bringup", {})
        self.backend.mutate_on_frame = self.backend.frame_calls + 2
        with self.assertRaisesRegex(native.NativeError, "isp_controls_changed_during_capture"):
            self.camera.execute("capture_frame", {})

    def test_pipeline_validation_requires_another_fresh_sdk_frame(self):
        self.camera.execute("bringup", {})
        calls = self.backend.frame_calls
        self.assertTrue(self.camera.execute("pipeline_validate", {})["passed"])
        self.assertGreater(self.backend.frame_calls, calls)
        self.backend.stale = "frame_id"
        result = self.camera.execute("pipeline_validate", {})
        self.assertFalse(result["passed"])
        self.assertEqual(result["evidence"]["failureCode"], "camera_frame_stale")

    def test_successful_failed_start_cleanup_allows_a_new_frame_epoch(self):
        self.camera.execute("bringup", {})
        self.camera.execute("preview_stop", {})
        self.backend.stale = "frame_id"
        with self.assertRaisesRegex(native.NativeError, "camera_frame_stale"):
            self.camera.execute("preview_start", {})
        self.assertFalse(self.camera.running)
        self.assertFalse(self.camera.cleanup_required)
        self.assertEqual(self.camera.last_frame, {})
        self.backend.stale = None
        self.backend.frame_number = 0
        self.backend.last_timestamp = 0
        self.assertTrue(self.camera.execute("preview_start", {})["running"])

    def test_preview_start_only_drains_a_new_stream_once(self):
        start = self.camera.execute('preview_start', {})
        expected = 1 + self.config['discardFrames']
        self.assertEqual(self.backend.frame_calls, expected)
        reopened = self.camera.execute('preview_start', {})
        self.assertEqual(self.backend.frame_calls, expected * 2)
        self.assertGreater(int(reopened['evidence']['sdkTimestampNs']), int(start['evidence']['sdkTimestampNs']))

    def test_native_failed_start_cleanup_closes_the_sdk_object_and_retains_failed_close_ownership(self):
        backend=native.NativeBackend.__new__(native.NativeBackend)
        backend.ctx=ctypes.c_void_p(1);backend.open_failed=False;backend.pipeline_session_id='old';backend.isp=object()
        backend.lib=mock.Mock();backend.lib.x5w_stop.return_value=0;backend.lib.x5w_close.return_value=-5
        with self.assertRaisesRegex(native.NativeError,'camera_pipeline_close_failed'):backend.abort_start()
        self.assertEqual(backend.ctx.value,1)
        backend.lib.x5w_close.return_value=0;backend.abort_start()
        self.assertIsNone(backend.ctx.value);self.assertIsNone(backend.isp);self.assertIsNone(backend.pipeline_session_id)

    def test_discarded_failed_start_retains_confirmed_write_as_unconfirmed_until_explicit_restore(self):
        self.camera.execute('bringup',{})
        self.camera.execute('controls_set',{'values':{'brightness':65}})
        original=copy.deepcopy(self.camera.original)
        self.camera.execute('preview_stop',{})
        self.backend.abort_start=mock.Mock(side_effect=lambda:(self.backend.stop(),self.backend.close()))
        self.backend.stale='timestamp'
        with self.assertRaisesRegex(native.NativeError,'camera_frame_stale'):self.camera.execute('preview_start',{})
        self.backend.abort_start.assert_called_once()
        self.assertTrue(self.camera.unconfirmed);self.assertTrue(self.camera.recovery_restarted)
        self.assertEqual(self.camera.original,original)
        with self.assertRaisesRegex(ValueError,'write_unconfirmed'):self.camera.execute('controls_set',{'values':{'brightness':66}})

    def test_gpio_permission_wait_policy_is_fixed_to_qualified_sdk_pin_and_deadline(self):
        config=self.raw_profile_config()
        policy={'kind':'imx415-host2-gpio351-3000ms-v1',**{key:config[key] for key in ('sdkVersion','cameraMode','sensorConfig','csiPort')},
                'libcamSha256':'a'*64,'shimSha256':'b'*64,'evidenceRef':'explicit-fixture-no-hardware'}
        native.validate_config({**config,'gpioPermissionWait':policy})
        for change in ({'kind':'arbitrary'},{'gpio':352},{'timeoutMs':999999},{'libraryPath':'/anything'},{'libcamSha256':'bad'},{'sdkVersion':'other'}):
            with self.subTest(change=change),self.assertRaisesRegex(ValueError,'invalid_gpio_permission_wait_policy'):
                native.validate_config({**config,'gpioPermissionWait':{**policy,**change}})

    def test_cproc_non_float32_tuning_rejects_before_sdk_write(self):
        original = self.backend.controls
        def controls():
            result = original()
            result["contrast"].update(value=1.0, min=0, max=1.9991, nativeName="hbn_isp_cproc_attr_t.manual_attr.contrast")
            result["contrast"].pop("step")
            return result
        self.backend.controls = controls
        with self.assertRaisesRegex(ValueError, "isp_control_float32_required"):
            self.camera.execute("controls_set", {"values": {"contrast": 1.1}})
        self.assertFalse(any(event[0] == "set" for event in self.backend.events))
        self.assertFalse(self.camera.journal_file.exists())

    def test_crash_after_confirmed_write_preserves_original_for_recovery(self):
        self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.assertEqual(self.journal()["outcome"], "confirmed")
        restarted = native.Camera(self.config, backend=self.backend, preflight=self.preflight)
        self.assertTrue(restarted.unconfirmed)
        self.assertEqual(restarted.original["controls"]["brightness"], 64)
        with self.assertRaisesRegex(ValueError, "isp_write_unconfirmed_restore_required"):
            restarted.execute("controls_set", {"values": {"brightness": 82}})
        restarted.close()
        self.assertEqual(self.backend.values["brightness"], 64)

    def test_restore_to_another_saved_version_keeps_original_outstanding_after_restart(self):
        self.camera.execute("controls_set", {"values": {"brightness": 80}})
        self.apply(self.tuning(brightness=76), "restore_tuning")
        self.assertEqual(self.journal()["outcome"], "confirmed")
        restarted = native.Camera(self.config, backend=self.backend, preflight=self.preflight)
        self.assertEqual(restarted.original["controls"]["brightness"], 64)
        restarted.close()
        self.assertEqual(self.backend.values["brightness"], 64)
        self.assertEqual(self.journal()["outcome"], "restored")

    def test_failed_stop_after_stream_fault_requires_cleanup_before_new_start_or_write(self):
        stop = self.backend.stop
        self.backend.frame = mock.Mock(side_effect=native.NativeError("fixture_frame_failed", -5))
        self.backend.stop = mock.Mock(side_effect=native.NativeError("fixture_stop_failed", -5))
        with self.assertRaisesRegex(native.NativeError, "fixture_stop_failed"):
            self.camera.execute("bringup", {})
        self.assertTrue(self.camera.cleanup_required)
        self.assertIsNone(self.camera.execute("probe", {})["facts"]["streaming"])
        self.assertFalse(self.camera.execute("pipeline_validate", {})["passed"])
        for operation, inputs in (("preview_start", {}), ("controls_set", {"values": {"brightness": 80}})):
            with self.assertRaisesRegex(native.NativeError, "camera_stream_cleanup_required"):
                self.camera.execute(operation, inputs)
        self.assertFalse(any(event[0] == "set" for event in self.backend.events))
        self.backend.stop = stop
        self.assertFalse(self.camera.execute("preview_stop", {})["running"])
        self.assertFalse(self.camera.cleanup_required)


if __name__ == "__main__":
    unittest.main(verbosity=2)
