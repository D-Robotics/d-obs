#!/usr/bin/env python3
"""Exclusive SDK transport/quantization qualification, never optical calibration.

Run as the normal daemon's account, with that daemon stopped. Uses the installed, hash-qualified
backend and compiler descriptors. Each temporary module change has a persisted
original and a finally restore, normalized getter comparison and a new frame.
No server configuration or sensor/effect-library file is modified.
"""
import argparse
import array
import base64
import ctypes
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import signal
import struct
import sys


def save(path, value):
    data = json.dumps(value, allow_nan=False, sort_keys=True).encode()
    tmp = path.with_suffix('.pending')
    fd = os.open(tmp, os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'wb') as out:
        out.write(data); out.flush(); os.fsync(out.fileno())
    os.replace(tmp, path)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--camera-script', required=True)
    p.add_argument('--config', required=True)
    p.add_argument('--output', required=True)
    p.add_argument('--raw-regression', action='store_true')
    args = p.parse_args()
    spec = importlib.util.spec_from_file_location('qualified_camera_owner', args.camera_script)
    owner = importlib.util.module_from_spec(spec); spec.loader.exec_module(owner)
    config = owner.validate_config(owner.read_private_json(args.config))
    environment = owner.gpio_permission_environment(config)
    if environment is not None:
        os.execve(sys.executable, [sys.executable, str(Path(__file__).resolve()), *sys.argv[1:]], environment)
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit() or int(entry.name) == os.getpid():
            continue
        try:
            command = (entry / 'cmdline').read_bytes().split(b'\0')
        except OSError:
            continue
        # Match the actual Python daemon, not this qualification process's
        # --camera-script argument or its runuser parent.
        if len(command) > 1 and Path(command[0].decode(errors='replace')).name.startswith('python') and Path(command[1].decode(errors='replace')).name == 'vision-x5-camera.py':
            raise RuntimeError('normal_camera_daemon_must_be_stopped')
    output = Path(args.output)
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    config = dict(config, stateDir=str(output / 'state'))
    Path(config['stateDir']).mkdir(mode=0o700)
    backend = owner.NativeBackend(config)
    report = {'schema': 'x5-calibration-sdk-functional-qualification.v1',
              'scope': 'module transport and quantization only; no calibrated material, no IQ result',
              'nativeSha256': hashlib.sha256(Path(config['nativeLibrary']).read_bytes()).hexdigest(),
              'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
              'profile': {k: config[k] for k in ('sensorConfig', 'csiPort', 'sdkVersion', 'cameraMode')},
              'trials': [], 'fullRestoration': False, 'hardwareCalibration': 'unverified', 'qualityVerification': 'unverified'}
    results = output / 'report.json'
    originals = {}
    last_timestamp = 0
    interrupted = False

    def stop(_signum, _frame):
        nonlocal interrupted
        if not interrupted:
            interrupted = True
            raise KeyboardInterrupt()
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    def frame(phase):
        nonlocal last_timestamp
        for _ in range(max(5, config['discardFrames'])):
            pixels, info = backend.frame(False)
            if info['timestamp_ns'] <= last_timestamp or not pixels:
                raise RuntimeError('sdk_new_frame_required')
            last_timestamp = info['timestamp_ns']
        return {'phase': phase, 'timestampNs': info['timestamp_ns'], 'frameId': info['frame_id'],
                'sha256': hashlib.sha256(pixels).hexdigest(), 'bytes': len(pixels)}

    def normalized_digest(isp, mapping):
        return owner.digest({k: base64.b64encode(isp.normalized(isp.modules[k], v)).decode() for k, v in mapping.items()})

    def put(isp, module, raw):
        data = ctypes.create_string_buffer(bytes(raw), len(raw))
        return backend.lib.x5w_module_set(backend.ctx, module['id'], data, len(raw))

    try:
        backend.open(); backend.start()
        isp = backend.isp
        report['initialFrame'] = frame('initial')
        if args.raw_regression:
            report['rawFrameRegression'] = []
            raw_timestamp = 0
            for index in range(8):
                raw, info = backend.frame(True)
                if (info['width'], info['height'], info['bit_depth'], info['packing'], info['alignment'], len(raw)) != (3840, 2160, 10, 0, 0, 16588800):
                    raise RuntimeError('actual_raw_layout_regression')
                values = array.array('H', raw)
                if sys.byteorder != 'little': values.byteswap()
                low, high = min(values), max(values)
                if high > 1023 or info['timestamp_ns'] <= raw_timestamp:
                    raise RuntimeError('actual_raw_range_or_freshness_regression')
                raw_timestamp = info['timestamp_ns']
                report['rawFrameRegression'].append({'index':index,'bytes':len(raw),'minimum':low,'maximum':high,
                    'sdkTimestampNs':raw_timestamp,'sha256':hashlib.sha256(raw).hexdigest()})
        originals = {k: isp.get(isp.modules[k]) for k in isp.configuration_modules}
        save(output / 'originals.json', {'modules': {k: base64.b64encode(v).decode() for k, v in originals.items()}})
        report['originalNormalizedSha256'] = normalized_digest(isp, originals)
        save(results, report)

        def trial(name, changes, exact=True):
            module = isp.modules[name]
            original = originals[name]
            fields = {r['name']: r for r in module['fields']}
            wanted = bytearray(original)
            for key, value in changes.items():
                field = fields[key]
                values = value if isinstance(value, list) else [value]
                if len(values) != field['count'] or not all(type(v) in (float, int) and math.isfinite(v) for v in values):
                    raise RuntimeError('descriptor_value_shape_invalid')
                struct.pack_into('=' + owner.sibling('vision-x5-isp').TYPES[field['type']] * len(values), wanted, field['offset'], *values)
            row = {'module': name, 'requested': {k: (v if not isinstance(v, list) or len(v) < 16 else {'count': len(v), 'first': v[:4], 'last': v[-4:]}) for k, v in changes.items()},
                   'status': 'pending', 'restored': False}
            report['trials'].append(row); save(results, report)
            try:
                set_code = put(isp, module, wanted); row['setCode'] = set_code
                # An explicitly non-exact quantization probe may observe the
                # wrapper's -EIO exact-comparison rejection. It remains a
                # rejected write in this report, never promoted to success.
                if set_code and (exact or set_code != -5):
                    raise RuntimeError('sdk_set_failed')
                before = isp.get(module)
                row['frame'] = frame(name + '-changed')
                a = ctypes.create_string_buffer(b'\xa5' * module['size'], module['size'])
                b = ctypes.create_string_buffer(b'\x5a' * module['size'], module['size'])
                codes = [backend.lib.x5w_module_get(backend.ctx, module['id'], value, module['size']) for value in (a, b)]
                if any(codes):
                    raise RuntimeError('sdk_independent_get_failed')
                actual, other = isp.normalized(module, a.raw), isp.normalized(module, b.raw)
                if actual != other or actual != isp.normalized(module, before):
                    raise RuntimeError('sdk_unstable_or_unfilled_getter')
                expected = isp.normalized(module, bytes(wanted))
                row['normalizedExactRequestMatch'] = actual == expected
                values = isp.values(module, a.raw)
                row['actual'] = {k: (values[k] if not isinstance(values[k], list) or len(values[k]) < 16 else {'count': len(values[k]), 'first': values[k][:4], 'last': values[k][-4:]}) for k in changes}
                if exact and actual != expected:
                    raise RuntimeError('sdk_exact_readback_mismatch')
                if 'mode' in changes and values['mode'] != changes['mode']:
                    raise RuntimeError('sdk_mode_readback_mismatch')
                row['status'] = 'observed_wrapper_rejected' if set_code else 'observed'
            finally:
                row['restoreCode'] = put(isp, module, original)
                restored = isp.get(module)
                row['restored'] = row['restoreCode'] == 0 and isp.normalized(module, restored) == isp.normalized(module, original)
                row['restoreFrame'] = frame(name + '-restored')
                save(results, report)
                if not row['restored']:
                    raise RuntimeError('sdk_module_restoration_unconfirmed')
            return row['actual']

        # All requests are narrow transport probes, not calculated calibrations.
        awb = isp.values(isp.modules['awb'], originals['awb'])
        report['awbOriginalMode'] = awb['mode']
        for delta in (.25, .75, 1., 1.25, 1.75, 2.25, 3.75, 4.25, 8.25):
            actual_awb = trial('awb', {'mode': 1, 'manual_attr.gain.rgain': 1.5 + delta / 1024,
                          'manual_attr.gain.grgain': 1.125 + delta / 1024,
                          'manual_attr.gain.gbgain': 1.125 + delta / 1024,
                          'manual_attr.gain.bgain': 2.0 + delta / 1024}, exact=False)
        trial('awb', actual_awb)

        lsc = isp.values(isp.modules['lsc'], originals['lsc'])
        matrix = lsc['manual_attr.matrix']
        if len(matrix) != 4 * 33 * 33 or len(lsc['manual_attr.x_size']) != 32 or len(lsc['manual_attr.y_size']) != 16:
            raise RuntimeError('matched_lsc_geometry_required')
        report['lscOriginalGeometry'] = {k: lsc[k] for k in ('mode', 'manual_attr.x_size', 'manual_attr.y_size')}
        changed = [max(1024, min(16383, value)) for value in matrix]
        for index, step in ((0, 16), (1089, 32), (2178, 48), (4355, 64)):
            changed[index] = min(changed[index] + step, 16383)
        trial('lsc', {'mode': 1, 'manual_attr.matrix': changed})

        ccm = isp.values(isp.modules['ccm'], originals['ccm'])
        report['ccmOriginal'] = ccm
        changed = ccm['manual_attr.cc_matrix'][:]
        changed[0] = ctypes.c_float(changed[0] + 1 / 64).value
        trial('ccm', {'configMode': ccm['configMode'], 'manual_attr.cc_matrix': changed})
        report['status'] = 'functional_trials_complete'
    except BaseException as error:
        report['status'] = 'failed'
        report['error'] = type(error).__name__ + ':' + str(error)
    finally:
        try:
            if originals and backend.isp:
                isp = backend.isp
                report['fullRestoreCodes'] = {}
                for name, raw in originals.items():
                    module = isp.modules[name]
                    if isp.normalized(module, isp.get(module)) != isp.normalized(module, raw):
                        code = put(isp, module, raw)
                        report['fullRestoreCodes'][name] = code
                        if code:
                            raise RuntimeError('full_restore_module_failed')
                report['fullRestoreFrame'] = frame('full-restored')
                # Compare all configuration, including untouched modules.
                actual = {k: isp.get(isp.modules[k]) for k in originals}
                report['fullRestoreDifferences'] = [k for k in originals if isp.normalized(isp.modules[k], originals[k]) != isp.normalized(isp.modules[k], actual[k])]
                report['finalNormalizedSha256'] = normalized_digest(isp, actual)
                report['fullRestoration'] = report['finalNormalizedSha256'] == report['originalNormalizedSha256']
                report['finalFrame'] = frame('final')
        except BaseException as error:
            report['fullRestoration'] = False
            report['restorationCheckError'] = type(error).__name__
        try:
            backend.stop(); backend.close()
            report['pipelineClosed'] = True
        except BaseException as error:
            report['pipelineClosed'] = False
            report['cleanupError'] = type(error).__name__
        save(results, report)
    print(json.dumps({'status': report.get('status'), 'fullRestoration': report['fullRestoration'], 'trials': len(report['trials']), 'pipelineClosed': report.get('pipelineClosed')}))
    return 0 if report.get('status') == 'functional_trials_complete' and report['fullRestoration'] and report.get('pipelineClosed') else 1


if __name__ == '__main__':
    raise SystemExit(main())
