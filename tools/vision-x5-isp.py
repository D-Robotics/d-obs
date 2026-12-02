#!/usr/bin/env python3
"""Compiler-described HBN ISP snapshots. Raw SDK structs stay in private storage.

Only fields described by the compiled SDK bridge (or a named private operator
policy) can be edited. Every write is compared to an independent normalized
getter, including fields that are not exposed as editable JSON.
"""
import base64
import binascii
import ctypes
import copy
import hashlib
import json
import math
import os
import re
import stat
import struct
import sys
import tempfile
import uuid
from pathlib import Path

KIND = 'x5-hbn-isp-v2'
TYPES = ('i', 'I', 'f', 'H', 'h', 'B', 'b', 'd')
MAX_LIBRARY = 16 * 1024 * 1024
EXPORT_BINDING = 'x5-effect-library-export-binding-v1'
EXPORT_PROFILE = ('sdkVersion', 'sensorConfig', 'cameraMode', 'csiPort')
CALIBRATION_RAW_FIELDS = {'width', 'height', 'bitDepth', 'bayer', 'packing', 'stride', 'blackLevel', 'whiteLevel'}
DPCC_FACTORY_FIELDS = {
    'auto_attr.auto_level': (None, 5, (1,)), 'auto_attr.gains': ('gains', 2, (20,)),
    'auto_attr.line_mad_fac': ('lineMadFac', 5, (20, 2, 3)), 'auto_attr.line_thresh': ('lineThresh', 5, (20, 2, 3)),
    'auto_attr.methods_set': ('methodsSet', 3, (20, 3)), 'auto_attr.out_mode': ('outMode', 5, (20,)),
    'auto_attr.pg_fac': ('pgFac', 5, (20, 2, 3)), 'auto_attr.rg_fac': ('rgFac', 5, (20, 2, 3)),
    'auto_attr.rnd_offs': ('rndOffs', 5, (20, 2, 3)), 'auto_attr.rnd_thresh': ('rndThresh', 5, (20, 2, 3)),
    'auto_attr.ro_limits': ('roLimits', 5, (20, 2, 3)), 'auto_attr.set_use': ('setUse', 5, (20,)),
}


def factory_dpcc_auto(profile, size, table):
    """Encode archive values using a hash-bound, SDK-compiled pure codec."""
    source = Path(profile['codecLibrary'])
    try:
        info = source.lstat()
        if (not source.is_absolute() or not stat.S_ISREG(info.st_mode) or info.st_mode & 0o022
                or info.st_uid not in (0, os.geteuid()) or not 0 < info.st_size <= MAX_LIBRARY):
            raise ValueError('calibration_pipeline_codec_invalid')
        if hashlib.sha256(source.read_bytes()).hexdigest() != profile['codecSha256']:
            raise ValueError('calibration_pipeline_codec_mismatch')
        lib = ctypes.CDLL(str(source))
        abi = lib.x5w_factory_profiles_abi_version; abi.argtypes = []; abi.restype = ctypes.c_uint32
        length = lib.x5w_factory_dpcc_size; length.argtypes = []; length.restype = ctypes.c_size_t
        count = lib.x5w_factory_dpcc_field_count; count.argtypes = []; count.restype = ctypes.c_size_t
        field = lib.x5w_factory_dpcc_field
        field.argtypes = [ctypes.c_size_t, ctypes.c_char_p, ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_size_t)]; field.restype = ctypes.c_int
        init = lib.x5w_factory_dpcc_init_auto; init.argtypes = [ctypes.c_void_p, ctypes.c_size_t]; init.restype = ctypes.c_int
        if abi() != 1 or length() != size or count() != len(DPCC_FACTORY_FIELDS):
            raise ValueError('calibration_pipeline_codec_layout_mismatch')
        fields = []; used = {0, 1, 2, 3}
        for index in range(count()):
            name = ctypes.create_string_buffer(100); offset = ctypes.c_size_t(); kind = ctypes.c_int(); elements = ctypes.c_size_t()
            if field(index, name, len(name), ctypes.byref(offset), ctypes.byref(kind), ctypes.byref(elements)):
                raise ValueError('calibration_pipeline_codec_layout_mismatch')
            key = name.value.decode('ascii')
            if key not in DPCC_FACTORY_FIELDS: raise ValueError('calibration_pipeline_codec_layout_mismatch')
            _, expected_kind, shape = DPCC_FACTORY_FIELDS[key]
            n = math.prod(shape); scalar = struct.calcsize('=' + TYPES[expected_kind])
            occupied = set(range(offset.value, offset.value + n * scalar))
            if kind.value != expected_kind or elements.value != n or max(occupied) >= size or occupied & used:
                raise ValueError('calibration_pipeline_codec_layout_mismatch')
            used.update(occupied); fields.append({'name': key, 'offset': offset.value, 'type': kind.value, 'count': n})
        layout = {'schema': 'rdk.x5-factory-profile-codec.v1', 'payloadSize': size, 'fields': fields}
        # Codec metadata uses canonical key order. The SDK tuning digest uses
        # JSON.stringify insertion order and must remain unchanged for archives.
        layout_sha = hashlib.sha256(json.dumps(layout, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()
        if {v['name'] for v in fields} != set(DPCC_FACTORY_FIELDS) or layout_sha != profile['codecLayoutSha256']:
            raise ValueError('calibration_pipeline_codec_layout_mismatch')
        result = ctypes.create_string_buffer(size)
        if init(result, size): raise ValueError('calibration_pipeline_codec_layout_mismatch')
    except (OSError, AttributeError, UnicodeError):
        raise ValueError('calibration_pipeline_codec_unavailable') from None
    expected_keys = {source for source, _, _ in DPCC_FACTORY_FIELDS.values() if source}
    if not isinstance(table, dict) or set(table) != expected_keys:
        raise ValueError('calibration_pipeline_factory_table_invalid')
    gains = table.get('gains')
    if not isinstance(gains, list) or len(gains) != 20 or any(type(v) not in (int, float) or not math.isfinite(v) or v < 0 for v in gains):
        raise ValueError('calibration_pipeline_factory_table_invalid')
    levels = sum(v > 0 for v in gains)
    if not levels or any(v <= 0 for v in gains[:levels]) or any(gains[i] >= gains[i+1] for i in range(levels-1)) or any(gains[levels:]):
        raise ValueError('calibration_pipeline_factory_table_invalid')
    def flatten(value, shape):
        if not shape:
            if type(value) not in (int, float) or not math.isfinite(value): raise ValueError('calibration_pipeline_factory_table_invalid')
            return [value]
        if not isinstance(value, list) or len(value) != shape[0]: raise ValueError('calibration_pipeline_factory_table_invalid')
        return [v for item in value for v in flatten(item, shape[1:])]
    raw = bytearray(result.raw)
    for field in fields:
        key, kind, shape = DPCC_FACTORY_FIELDS[field['name']]
        values = [levels] if key is None else flatten(table[key], shape)
        if kind == 2:
            values = [ctypes.c_float(v).value for v in values]
            if any(not math.isfinite(v) for v in values): raise ValueError('calibration_pipeline_factory_table_invalid')
        else:
            limit = 65535 if kind == 3 else 255
            if any(not 0 <= v <= limit or v != int(v) for v in values): raise ValueError('calibration_pipeline_factory_table_invalid')
            values = [int(v) for v in values]
        struct.pack_into('=' + TYPES[kind] * len(values), raw, field['offset'], *values)
    return bytes(raw), layout_sha


def calibration_input_profile(result, expected):
    """Check source units before using a qualified mapper's numeric scale."""
    if isinstance(expected, dict) and expected.get('kind') == 'measurement':
        keys = {'measurementSpace', 'preprocessing', 'referenceEncoding', 'referenceWhitePoint', 'referenceIlluminantId', 'imageWidth', 'imageHeight', 'illuminant'}
        required = {'measurementSpace', 'preprocessing', 'referenceEncoding', 'referenceWhitePoint', 'imageWidth', 'imageHeight'}
        value = expected.get('measurement')
        if (set(expected) != {'kind', 'measurement'} or not isinstance(value, dict) or not required <= set(value) <= keys
                or value['measurementSpace'] != 'camera-linear-rgb' or value['referenceEncoding'] not in ('srgb', 'linear-srgb') or value['referenceWhitePoint'] != 'D65'
                or not isinstance(value['preprocessing'], str) or not 1 <= len(value['preprocessing']) <= 300
                or any(type(value[key]) is not int or not 2 <= value[key] <= 8192 for key in ('imageWidth', 'imageHeight'))):
            raise ValueError('calibration_input_binding_invalid')
        profile = result.get('inputProfile'); artifacts = result.get('inputArtifacts')
        if not isinstance(profile, dict) or set(profile) != {'schema', 'inputs'} or profile['schema'] != 'rdk.calibration-input-profile.v1':
            raise ValueError('calibration_input_profile_required')
        rows = profile['inputs']
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(artifacts, list) or len(artifacts) != 1:
            raise ValueError('calibration_input_profile_mismatch')
        row, artifact = rows[0], artifacts[0]
        if (not isinstance(row, dict) or set(row) != {'artifactId', 'sha256', 'kind', 'measurement'} or not isinstance(artifact, dict)
                or row['kind'] != 'measurement' or row['artifactId'] != artifact.get('artifactId') or row['sha256'] != artifact.get('sha256')
                or not isinstance(row['sha256'], str) or not re.fullmatch('[a-f0-9]{64}', row['sha256'])
                or not isinstance(row['measurement'], dict) or any(row['measurement'].get(key) != item for key, item in value.items())
                or any(type(row['measurement'].get(key)) is not int for key in ('imageWidth', 'imageHeight'))):
            raise ValueError('calibration_input_profile_mismatch')
        return hashlib.sha256(json.dumps(profile, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()
    if (not isinstance(expected, dict) or set(expected) != {'kind', 'metadata', 'capture'} or expected['kind'] != 'raw-sample'
            or not isinstance(expected['metadata'], dict) or set(expected['metadata']) != CALIBRATION_RAW_FIELDS
            or not isinstance(expected['capture'], dict) or not {'source', 'preprocessing', 'sensorMode'} <= set(expected['capture'])
            or set(expected['capture']) - {'source', 'preprocessing', 'sensorMode', 'target', 'exposureUs', 'analogGain', 'lightBlocked', 'illuminantId', 'colorTemperatureK', 'roi'}):
        raise ValueError('calibration_input_binding_invalid')
    meta = expected['metadata']; capture = expected['capture']
    if (any(type(meta[key]) is not int for key in ('width', 'height', 'bitDepth', 'stride', 'blackLevel', 'whiteLevel'))
            or not 2 <= meta['width'] <= 8192 or not 2 <= meta['height'] <= 8192 or meta['width'] % 2 or meta['height'] % 2
            or meta['bitDepth'] not in (8, 10, 12, 14, 16) or meta['bayer'] not in ('RGGB', 'BGGR', 'GRBG', 'GBRG')
            or meta['packing'] not in ('unpacked16le', 'mipi-raw10', 'mipi-raw12')
            or not 0 <= meta['blackLevel'] < meta['whiteLevel'] <= (1 << meta['bitDepth']) - 1
            or capture['source'] not in ('recorded-camera-artifact', 'synthetic-fixture') or capture['preprocessing'] != 'sensor_raw_unprocessed'
            or not isinstance(capture['sensorMode'], str) or not 1 <= len(capture['sensorMode']) <= 128
            or 'target' in capture and capture['target'] not in ('lens_covered_dark', 'neutral_uniform_flat_field', 'neutral_gray_card')
            or any(type(capture[key]) not in (int, float) or not math.isfinite(capture[key]) or capture[key] <= 0 for key in ('exposureUs', 'analogGain') if key in capture)
            or 'lightBlocked' in capture and type(capture['lightBlocked']) is not bool
            or 'illuminantId' in capture and (not isinstance(capture['illuminantId'], str) or not re.fullmatch('[A-Za-z0-9_-]{1,128}', capture['illuminantId']))
            or 'colorTemperatureK' in capture and (type(capture['colorTemperatureK']) not in (int, float) or not math.isfinite(capture['colorTemperatureK']) or not 1000 <= capture['colorTemperatureK'] <= 25000)):
        raise ValueError('calibration_input_binding_invalid')
    if 'roi' in capture:
        roi = capture['roi']
        if (not isinstance(roi, dict) or set(roi) != {'x', 'y', 'width', 'height'} or any(type(v) is not int or v % 2 for v in roi.values())
                or min(roi['x'], roi['y']) < 0 or min(roi['width'], roi['height']) < 2
                or roi['x'] + roi['width'] > meta['width'] or roi['y'] + roi['height'] > meta['height']):
            raise ValueError('calibration_input_binding_invalid')
    def matches_capture(actual):
        if not isinstance(actual, dict): return False
        for key, value in capture.items():
            got = actual.get(key)
            if got != value: return False
            if type(value) is bool:
                if type(got) is not bool: return False
            elif type(got) is bool: return False
            if key == 'roi' and (not isinstance(got, dict) or any(type(v) is not int for v in got.values())): return False
        return True
    row_bytes = meta['width'] * 2
    if meta['packing'] == 'mipi-raw10':
        if meta['bitDepth'] != 10 or meta['width'] % 4: raise ValueError('calibration_input_binding_invalid')
        row_bytes = meta['width'] // 4 * 5
    elif meta['packing'] == 'mipi-raw12':
        if meta['bitDepth'] != 12: raise ValueError('calibration_input_binding_invalid')
        row_bytes = meta['width'] // 2 * 3
    if not row_bytes <= meta['stride'] <= row_bytes + 4096: raise ValueError('calibration_input_binding_invalid')
    actual = result.get('inputProfile'); artifacts = result.get('inputArtifacts')
    if not isinstance(actual, dict) or set(actual) != {'schema', 'inputs'} or actual['schema'] != 'rdk.calibration-input-profile.v1':
        raise ValueError('calibration_input_profile_required')
    rows = actual['inputs']
    if not isinstance(rows, list) or not 1 <= len(rows) <= 32 or not isinstance(artifacts, list) or len(rows) != len(artifacts):
        raise ValueError('calibration_input_profile_mismatch')
    for row, artifact in zip(rows, artifacts):
        if (not isinstance(row, dict) or set(row) != {'artifactId', 'sha256', 'kind', 'metadata', 'capture'} or not isinstance(artifact, dict)
                or row['kind'] != 'raw-sample' or row['artifactId'] != artifact.get('artifactId') or row['sha256'] != artifact.get('sha256')
                or not isinstance(row['sha256'], str) or not re.fullmatch('[a-f0-9]{64}', row['sha256'])
                or type(artifact.get('bytes')) is not int or artifact['bytes'] != meta['stride'] * meta['height']
                or not isinstance(row['metadata'], dict) or set(row['metadata']) != CALIBRATION_RAW_FIELDS or row['metadata'] != meta
                or any(type(row['metadata'][key]) is not int for key in ('width', 'height', 'bitDepth', 'stride', 'blackLevel', 'whiteLevel'))
                or not matches_capture(row['capture'])):
            raise ValueError('calibration_input_profile_mismatch')
    return hashlib.sha256(json.dumps(actual, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def quantize_calibration_awb_gain(value, policy):
    """Explicit qualified SDK encoding; strict native readback stays unchanged."""
    if (not isinstance(policy, dict) or set(policy) != {'kind', 'sdkVersion', 'libvpfSha256', 'evidenceRef'}
            or policy.get('kind') != 'x5-hbn-awb-q10-floor-v1'
            or not isinstance(policy.get('sdkVersion'), str) or not policy['sdkVersion']
            or not isinstance(policy.get('libvpfSha256'), str) or not re.fullmatch('[a-f0-9]{64}', policy['libvpfSha256'])
            or not isinstance(policy.get('evidenceRef'), str) or not policy['evidenceRef'].strip()):
        raise ValueError('calibration_awb_quantization_profile_invalid')
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        raise ValueError('calibration_value_invalid')
    requested = ctypes.c_float(value).value
    if not math.isfinite(requested): raise ValueError('calibration_value_invalid')
    encoded = math.floor(requested * 1024) / 1024
    if encoded <= 0: raise ValueError('calibration_value_invalid')
    return encoded


def normalize_calibration_awb_gains(values, policy):
    """Explicit common brightness scale; preserve the source's colour ratios."""
    if (not isinstance(policy, dict) or set(policy) != {'kind', 'evidenceRef'}
            or policy.get('kind') != 'x5-hbn-awb-minimum-unity-v1'
            or not isinstance(policy.get('evidenceRef'), str) or not policy['evidenceRef'].strip()):
        raise ValueError('calibration_awb_normalization_profile_invalid')
    if (set(values) != {'redGain', 'greenGain', 'blueGain'}
            or any(type(value) not in (int, float) or not math.isfinite(value) or value <= 0 for value in values.values())):
        raise ValueError('calibration_value_invalid')
    scale = max(1., 1. / min(values.values()))
    normalized = {key: value * scale for key, value in values.items()}
    if not math.isfinite(scale) or any(not math.isfinite(value) for value in normalized.values()):
        raise ValueError('calibration_value_invalid')
    return normalized, scale


def quantize_calibration_ccm_coefficient(value):
    """Matched S0507 codec, including the SDK's float32 addition step."""
    if not finite_number(value): raise ValueError('calibration_ccm_coefficient_invalid')
    requested = ctypes.c_float(value).value
    limit = ctypes.c_float(15.992).value
    if not math.isfinite(requested) or abs(requested) > limit:
        raise ValueError('calibration_ccm_coefficient_range_invalid')
    scaled = ctypes.c_float(requested * 128.).value
    magnitude = ctypes.c_float(abs(scaled) + .5).value
    code = math.trunc(magnitude) * (-1 if scaled <= 0 else 1)
    encoded = code / 128.
    # Some nominal-range endpoints round beyond the algorithm's own accepted
    # float input. Do not clamp or submit a request it cannot activate.
    if abs(encoded) > limit: raise ValueError('calibration_ccm_encoded_range_invalid')
    return encoded


def finite_number(value):
    if type(value) not in (int, float): return False
    try: return math.isfinite(value)
    except OverflowError: return False


def pointer_parts(pointer):
    if not isinstance(pointer, str) or not 1 < len(pointer) <= 512 or not pointer.startswith('/') or re.search(r'~(?![01])', pointer):
        raise ValueError('vendor_export_pointer_invalid')
    parts = [part.replace('~1', '/').replace('~0', '~') for part in pointer.split('/')[1:]]
    if any(not part or part in ('__proto__', 'prototype', 'constructor') for part in parts): raise ValueError('vendor_export_pointer_invalid')
    return parts


def validate_export_binding(binding, config):
    """Private operator schema only: no vendor field mapping is inferred."""
    keys = {'schema', *EXPORT_PROFILE, 'layoutHash', 'templateSha256', 'baselineModulesSha256', 'evidenceRef', 'mappings'}
    if not isinstance(binding, dict) or set(binding) != keys or binding.get('schema') != EXPORT_BINDING:
        raise ValueError('vendor_export_binding_invalid')
    if any(binding.get(key) != config.get(key) for key in EXPORT_PROFILE): raise ValueError('vendor_export_profile_mismatch')
    if type(binding['csiPort']) is not int: raise ValueError('vendor_export_profile_mismatch')
    if any(not isinstance(binding.get(key), str) or not re.fullmatch('[a-f0-9]{64}', binding[key]) for key in ('layoutHash', 'templateSha256', 'baselineModulesSha256')):
        raise ValueError('vendor_export_binding_invalid')
    if not isinstance(binding['evidenceRef'], str) or not binding['evidenceRef'].strip() or len(binding['evidenceRef']) > 300 or re.search(r'[\x00-\x1f\x7f]', binding['evidenceRef']):
        raise ValueError('vendor_export_binding_invalid')
    if not isinstance(binding['mappings'], list) or not 0 < len(binding['mappings']) <= 512: raise ValueError('vendor_export_binding_invalid')
    sources, targets = set(), []
    for row in binding['mappings']:
        if not isinstance(row, dict) or set(row) - {'module', 'field', 'jsonPointer', 'encoding', 'min', 'max', 'scale', 'rounding', 'shape', 'order'} or not {'module', 'field', 'jsonPointer', 'encoding', 'min', 'max'} <= set(row):
            raise ValueError('vendor_export_mapping_invalid')
        if any(not isinstance(row[key], str) or not re.fullmatch(r'[A-Za-z0-9_.]{1,200}', row[key]) for key in ('module', 'field')):
            raise ValueError('vendor_export_mapping_invalid')
        source = (row['module'], row['field']); target = pointer_parts(row['jsonPointer'])
        if source in sources or any(target[:len(old)] == old or old[:len(target)] == target for old in targets): raise ValueError('vendor_export_mapping_overlap')
        sources.add(source); targets.append(target)
        if row['encoding'] not in ('integer', 'float32', 'float64') or any(not finite_number(row[key]) for key in ('min', 'max')) or row['min'] > row['max']:
            raise ValueError('vendor_export_mapping_invalid')
        scale = row.get('scale', 1)
        if not finite_number(scale) or scale == 0: raise ValueError('vendor_export_mapping_invalid')
        if (row['encoding'] == 'integer' and row.get('rounding') != 'nearest-even') or (row['encoding'] != 'integer' and 'rounding' in row): raise ValueError('vendor_export_rounding_required')
        if ('shape' in row) != ('order' in row): raise ValueError('vendor_export_array_layout_required')
        if 'shape' in row:
            shape, order = row['shape'], row['order']
            if not isinstance(shape, list) or not 1 <= len(shape) <= 4 or any(type(n) is not int or not 1 <= n <= 65536 for n in shape): raise ValueError('vendor_export_array_layout_invalid')
            count = math.prod(shape)
            if count > 65536 or not isinstance(order, list) or len(order) != count or any(type(n) is not int for n in order) or set(order) != set(range(count)):
                raise ValueError('vendor_export_array_layout_invalid')
    try: size = len(json.dumps(binding, allow_nan=False, separators=(',', ':')))
    except (ValueError, TypeError): raise ValueError('vendor_export_binding_invalid') from None
    if size > 1024 * 1024: raise ValueError('vendor_export_binding_invalid')


def atomic_json(path, value):
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as out:
            json.dump(value, out, allow_nan=False, separators=(',', ':'))
            out.flush(); os.fsync(out.fileno())
        os.replace(name, path)
        directory = os.open(path.parent, os.O_RDONLY)
        try: os.fsync(directory)
        finally: os.close(directory)
    finally:
        Path(name).unlink(missing_ok=True)


def private_json(path):
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    with os.fdopen(fd) as src:
        mode = os.fstat(src.fileno())
        if not stat.S_ISREG(mode.st_mode) or mode.st_uid != os.geteuid() or mode.st_mode & 0o077 or mode.st_size > 32 * 1024 * 1024:
            raise ValueError('private_snapshot_required')
        return json.load(src)


class Isp:
    def __init__(self, backend, config, error, digest):
        self.backend, self.config, self.error, self.digest = backend, config, error, digest
        self.lib = backend.lib
        self.scene_generation = 0
        self.session_id = getattr(backend, 'pipeline_session_id', None) or uuid.uuid4().hex
        self.session_boundary = 'native_sdk_pipeline_open' if backend.source == 'x5-hbn-sdk' and getattr(backend, 'pipeline_session_id', None) else 'unqualified_backend_instance'
        self.vendor_last_load = None
        self.dir = Path(config['stateDir']) / 'sdk-snapshots'
        self.dir.mkdir(mode=0o700, exist_ok=True)
        if self.dir.is_symlink() or self.dir.stat().st_mode & 0o077:
            raise ValueError('private_snapshot_directory_required')
        self.pointer = self.dir / 'current.json'
        self.current = private_json(self.pointer).get('snapshotId') if self.pointer.exists() else None
        self.policies = dict(config.get('ispFieldPolicies', {}))
        if config.get('awbGainLimits'):
            for field in ('rgain','grgain','gbgain','bgain'):
                self.policies.setdefault('awb.manual_attr.gain.'+field, config['awbGainLimits'])
        signatures = {
            'module_size': ([ctypes.c_int], ctypes.c_size_t),
            'module_name': ([ctypes.c_int], ctypes.c_char_p),
            'module_writable': ([ctypes.c_int], ctypes.c_int),
            'module_get': ([ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_size_t], ctypes.c_int),
            'module_set': ([ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_size_t], ctypes.c_int),
            'module_normalize': ([ctypes.c_int, ctypes.c_void_p, ctypes.c_size_t], ctypes.c_int),
            'module_field_count': ([ctypes.c_int], ctypes.c_int),
            'module_field_info': ([ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_int)], ctypes.c_int),
            'tuning_load': ([ctypes.c_void_p, ctypes.c_char_p], ctypes.c_int),
        }
        for name, (args, result) in signatures.items():
            fn = getattr(self.lib, 'x5w_' + name); fn.argtypes = args; fn.restype = result
        self.modules = {}
        for module_id in range(34):
            size = self.lib.x5w_module_size(module_id)
            name = self.lib.x5w_module_name(module_id)
            if not name or not 0 < size <= 1024 * 1024: raise error('isp_invalid_descriptor')
            name = name.decode('ascii'); fields = []
            for index in range(self.lib.x5w_module_field_count(module_id)):
                field = ctypes.create_string_buffer(200)
                offset, count = ctypes.c_size_t(), ctypes.c_size_t()
                kind, editable = ctypes.c_int(), ctypes.c_int()
                low, high = ctypes.c_double(), ctypes.c_double()
                backend.check(self.lib.x5w_module_field_info(module_id, index, field, len(field), ctypes.byref(offset), ctypes.byref(kind), ctypes.byref(count), ctypes.byref(low), ctypes.byref(high), ctypes.byref(editable)), 'isp_invalid_descriptor')
                if kind.value not in range(len(TYPES)) or not 0 < count.value <= 65536 or offset.value + struct.calcsize('=' + TYPES[kind.value]) * count.value > size:
                    raise error('isp_invalid_descriptor')
                key = field.value.decode('ascii'); policy = self.policies.get(name + '.' + key)
                lo, hi = (low.value, high.value) if math.isfinite(low.value) and math.isfinite(high.value) else (None, None)
                writable = bool(editable.value)
                origin = 'sdk-header'
                if name in ('exposure','awb','hdr_exposure') and (key=='mode' or key.startswith('manual_attr.')) and not config.get('modeReadbackEvidence',{}).get(name): writable=False
                if policy:
                    # Explicit operator policy cannot expand a published SDK range.
                    if lo is not None and (policy['min'] < lo or policy['max'] > hi): raise ValueError('isp_policy_expands_sdk_range')
                    lo, hi, writable, origin = policy['min'], policy['max'], True, 'operator-policy'
                if name in ('exposure','awb','hdr_exposure') and (key=='mode' or key.startswith('manual_attr.')) and not config.get('modeReadbackEvidence',{}).get(name): writable=False
                fields.append({'name': key, 'offset': offset.value, 'count': count.value, 'type': kind.value,
                    'min': lo, 'max': hi, 'editable': writable, 'boundsSource': origin,
                    **({'evidenceRef': policy['evidenceRef']} if policy else {})})
            self.modules[name] = {'id': module_id, 'size': size, 'writable': bool(self.lib.x5w_module_writable(module_id)), 'fields': fields}
        self.disabled_modules = config.get('disabledIspModules', {})
        # The legacy color_process API is a dependent view of CPROC. Treating
        # both as independent restorable configuration replays stale alias
        # values after a legitimate CPROC contrast/saturation change.
        alias = self.modules.get('color_process')
        if alias and alias['id'] == 14:
            alias.update(writable=False, observedOnly=True, configurationRole='dependent_cproc_observation')
            for field in alias['fields']: field['editable'] = False
        for name, evidence in self.disabled_modules.items():
            if name not in self.modules or name in ('exposure','awb','cproc'):
                raise ValueError('invalid_disabled_isp_modules')
            module = self.modules[name]
            module.update(writable=False, excluded=evidence)
            for field in module['fields']: field['editable']=False
        # The configured subtraction is part of snapshot identity. Old or
        # broader snapshots cannot be replayed under this narrower capability.
        requested = config.get('ispConfigurationModules')
        self.explicit_configuration_scope = requested is not None
        compiled = {name for name, module in self.modules.items() if module['writable']}
        if requested is not None:
            if (not isinstance(requested, list) or not 3 <= len(requested) <= 27
                    or any(not isinstance(name, str) for name in requested)
                    or len(set(requested)) != len(requested)
                    or not {'exposure', 'awb', 'cproc'} <= set(requested)
                    or not set(requested) <= compiled):
                raise ValueError('invalid_isp_configuration_modules')
            for name, module in self.modules.items():
                if name not in requested:
                    module.update(writable=False, observedOnly=True)
                    for field in module['fields']: field['editable'] = False
        self.configuration_modules = sorted(name for name, module in self.modules.items() if module['writable'])
        self.observed_only_modules = sorted(set(self.modules) - set(self.configuration_modules))
        self.layout = self.layout_hash(self.modules)

    def layout_hash(self, modules):
        layout = self.digest({'modules': modules, 'ispConfigurationModules': self.configuration_modules}) if self.explicit_configuration_scope else self.digest(modules)
        if self.config.get('receiverCompatibility'):
            # Two clock/receiver profiles may expose identical ISP fields.
            # Their restorable snapshots must still remain separate.
            policy = self.config['receiverCompatibility']
            layout = self.digest({'ispLayoutHash': layout, 'receiverCompatibility': {
                'kind': policy['kind'], 'driverSha256': policy['driverSha256']}})
        return layout

    def legacy_gamma_observer_layout(self):
        """Return the one prior descriptor layout that differs only by the
        three read-only AUTO gamma observations added after snapshots existed.

        Raw SDK snapshots are full module structs. Reusing them is safe only
        when removing precisely these descriptors recreates the saved layout;
        all other descriptor and module identity remains part of the hash.
        """
        gamma = self.modules.get('gamma')
        if not gamma: return None
        added = {'auto_attr.auto_level', 'auto_attr.gain', 'auto_attr.curve'}
        fields = gamma.get('fields', [])
        matches = [field for field in fields if field.get('name') in added]
        if len(matches) != len(added) or {field.get('name') for field in matches} != added:
            return None
        if any(field.get('editable') is not False for field in matches): return None
        modules = {name: {**module, 'fields': [dict(field) for field in module['fields']]}
                   for name, module in self.modules.items()}
        modules['gamma']['fields'] = [field for field in modules['gamma']['fields'] if field.get('name') not in added]
        return self.layout_hash(modules)

    def legacy_snapshot_bytes_match(self, saved):
        modules = saved.get('modules')
        if not isinstance(modules, dict) or set(modules) != set(self.configuration_modules): return False
        for name, encoded in modules.items():
            if not isinstance(encoded, str): return False
            try: raw = base64.b64decode(encoded, validate=True)
            except (ValueError, binascii.Error): return False
            if len(raw) != self.modules[name]['size']: return False
        return True

    def readback_scope(self):
        return 'configured_public_modules_partial' if self.disabled_modules or self.explicit_configuration_scope or any(module.get('configurationRole') for module in self.modules.values()) else 'public_sdk_modules'

    def scope_evidence(self):
        return {'configurationModules': list(self.configuration_modules), 'observedOnlyModules': list(self.observed_only_modules), 'explicitConfigurationScope': self.explicit_configuration_scope,
                'dependentObservations': {name: module['configurationRole'] for name, module in self.modules.items() if module.get('configurationRole')}}

    def refresh_ae_limits(self):
        awb_fixed = (self.config.get('awbGainLimits') or {}).get('fixedScale')
        if awb_fixed is not None and type(awb_fixed) is int and 1 <= awb_fixed <= 65536 and 'awb' in self.modules:
            for descriptor in self.modules['awb']['fields']:
                if descriptor['name'].startswith('manual_attr.gain.'):
                    descriptor['nativeFixedScale'] = awb_fixed
        if not self.config.get('modeReadbackEvidence',{}).get('exposure'): return
        for descriptor in self.modules['exposure']['fields']:
            if descriptor.get('boundsSource','').startswith('actual_sdk_exposure_range'):
                policy=self.policies.get('exposure.'+descriptor['name'])
                descriptor.pop('nativeLinePeriodUs',None)
                descriptor.pop('nativeLog2GainSteps',None)
                descriptor.update(min=policy['min'] if policy else None,max=policy['max'] if policy else None,
                    editable=bool(policy),boundsSource='operator-policy' if policy else 'sdk-header')
        controls=self.backend.controls()
        for key,field in (('exposureUs','manual_attr.exp_time'),('gain','manual_attr.again')):
            row=controls.get(key)
            if not row: continue
            divisor=1e6 if key=='exposureUs' else 1
            low=ctypes.c_float(row['min']/divisor).value
            high=ctypes.c_float(row['max']/divisor).value
            policy=self.policies.get('exposure.'+field)
            if policy: low,high=max(low,policy['min']),min(high,policy['max'])
            if low>high: raise ValueError('isp_operator_policy_sdk_range_disjoint')
            for descriptor in self.modules['exposure']['fields']:
                if descriptor['name']==field:
                    descriptor.update(min=low,max=high,editable=bool(policy) or row['writable'] and row.get('active',True),
                        boundsSource='actual_sdk_exposure_range_and_operator_policy' if policy else 'actual_sdk_exposure_range')
                    if key=='exposureUs' and row.get('nativeLinePeriodUs') is not None:
                        period=row['nativeLinePeriodUs']
                        if not finite_number(period) or period<=0 or period>row['max']: raise ValueError('isp_exposure_line_period_invalid')
                        descriptor['nativeLinePeriodUs']=period
                    if key=='gain' and row.get('nativeLog2GainSteps') is not None:
                        steps=row['nativeLog2GainSteps']
                        if type(steps) is not int or not 1 <= steps <= 1024: raise ValueError('isp_gain_quantization_invalid')
                        descriptor['nativeLog2GainSteps']=steps


    def get(self, module):
        buffer = ctypes.create_string_buffer(module['size'])
        self.backend.check(self.lib.x5w_module_get(self.backend.ctx, module['id'], buffer, len(buffer)), 'isp_module_readback_failed')
        return buffer.raw

    def normalized(self, module, raw):
        buffer = ctypes.create_string_buffer(raw, len(raw))
        self.backend.check(self.lib.x5w_module_normalize(module['id'], buffer, len(buffer)), 'isp_module_normalize_failed')
        return buffer.raw

    def values(self, module, raw):
        values = {}
        for field in module['fields']:
            items = list(struct.unpack_from('=' + TYPES[field['type']] * field['count'], raw, field['offset']))
            if not all(math.isfinite(value) for value in items): raise self.error('isp_nonfinite_readback')
            values[field['name']] = items[0] if field['count'] == 1 else items
        return values

    def load_snapshot(self, snapshot_id):
        if not isinstance(snapshot_id, str) or not re.fullmatch(r'[0-9a-f]{32}', snapshot_id): raise ValueError('isp_unknown_snapshot')
        saved = private_json(self.dir / (snapshot_id + '.json'))
        profile_matches = saved.get('sensorConfig') == self.config['sensorConfig'] and saved.get('sdkVersion') == self.config['sdkVersion'] and saved.get('csiPort') == self.config['csiPort'] and saved.get('cameraMode') == self.config['cameraMode']
        layout_matches = saved.get('layoutHash') == self.layout
        if not layout_matches:
            legacy_layout = self.legacy_gamma_observer_layout()
            layout_matches = (legacy_layout is not None and saved.get('layoutHash') == legacy_layout
                              and self.legacy_snapshot_bytes_match(saved))
        if not profile_matches or not layout_matches:
            raise ValueError('isp_snapshot_sdk_mismatch')
        return saved

    def snapshot(self, library=None):
        saved = {'layoutHash': self.layout, 'sensorConfig': self.config['sensorConfig'], 'sdkVersion': self.config['sdkVersion'], 'csiPort':self.config['csiPort'],'cameraMode':self.config['cameraMode'],'modules': {}}
        missing = []
        for name, module in self.modules.items():
            if name in self.disabled_modules:
                missing.append(name)
                continue
            if not module['writable']: continue
            try: raw = self.get(module)
            except self.error as exc:
                if getattr(exc, 'sdk_code', None) in (-95, -38): missing.append(name); continue
                raise
            saved['modules'][name] = base64.b64encode(raw).decode()
        if not {'exposure', 'awb', 'cproc'} <= set(saved['modules']): raise self.error('isp_core_module_readback_required')
        if library is not None:
            saved['library'] = base64.b64encode(library).decode()
            saved['librarySha256'] = hashlib.sha256(library).hexdigest()
        elif self.current:
            previous = self.load_snapshot(self.current)
            for key in ('library', 'librarySha256'):
                if key in previous: saved[key] = previous[key]
        else:
            # The pipeline selects the installed default library. Preserve its
            # bytes; this is declared file provenance, not an SDK filename getter.
            source = Path(self.config.get('effectLibrary', '/usr/hobot/lib/sensor/imx415_tuning.json'))
            try:
                blob = source.read_bytes()
                self.library_bytes(blob)
                saved.update(library=base64.b64encode(blob).decode(), librarySha256=hashlib.sha256(blob).hexdigest())
            except (OSError, ValueError): pass
        snapshot_id = uuid.uuid4().hex
        atomic_json(self.dir / (snapshot_id + '.json'), saved)
        self.current = snapshot_id
        atomic_json(self.pointer, {'snapshotId': snapshot_id})
        # Return the values captured by these getters, tied to this exact
        # snapshot. A second read here can observe a different AE/AWB state
        # while keeping the old snapshotId, making an unchanged candidate look
        # like an attempted write to read-only fields.
        result = {'kind': KIND, 'snapshotId': snapshot_id, 'layoutHash': self.layout,
                  'modules': {name: self.values(self.modules[name], self.normalized(self.modules[name], base64.b64decode(raw, validate=True)))
                              for name, raw in saved['modules'].items()}}
        return result, missing

    def auto_output_observation(self):
        values = {}; modes = {}
        required = {'exposure': ('manual_attr.exp_time', 'manual_attr.again', 'manual_attr.dgain', 'manual_attr.ispgain'),
                    'awb': tuple('manual_attr.gain.' + key for key in ('rgain', 'grgain', 'gbgain', 'bgain'))}
        for name, keys in required.items():
            module = self.modules[name]; actual = self.values(module, self.get(module)); modes[name] = actual.get('mode')
            if modes[name] not in (0, 1) or any(key not in actual or type(actual[key]) not in (int, float) or not math.isfinite(actual[key]) or actual[key] <= 0 for key in keys):
                raise self.error('camera_auto_observation_unavailable')
            for key in keys: values[name + '.' + key] = actual[key]
        return {'modes': modes, 'values': values}

    def gamma_common_auto_curve(self, module, raw):
        """Observed profile, not a generic SDK/ISO interpolation guarantee."""
        fields = {row['name']: row for row in module['fields']}
        expected = {'mode': (0, 0, 1), 'auto_attr.auto_level': (4, 5, 1),
                    'auto_attr.gain': (8, 2, 20), 'auto_attr.curve': (88, 3, 1280),
                    'manual_attr.curve': (2656, 3, 64)}
        if module['id'] != 6 or module['size'] != 3044 or len(raw) != 3044 or any(
                key not in fields or tuple(fields[key][k] for k in ('offset', 'type', 'count')) != value
                for key, value in expected.items()):
            raise ValueError('isp_gamma_observed_layout_required')
        if struct.unpack_from('=i', raw)[0] != 0:
            raise ValueError('isp_gamma_AUTO_source_required')
        count = raw[4]
        if not 1 <= count <= 20: raise ValueError('isp_gamma_active_rows_invalid')
        gains = struct.unpack_from('=' + str(count) + 'f', raw, 8)
        if any(not math.isfinite(v) or v <= 0 for v in gains) or any(b <= a for a, b in zip(gains, gains[1:])):
            raise ValueError('isp_gamma_gain_grid_invalid')
        common = struct.unpack_from('=64H', raw, 88)
        if common[-1] != 1023 or any(v > 1023 for v in common) or any(b < a for a, b in zip(common, common[1:])):
            raise ValueError('isp_gamma_monotone_10bit_endpoint_required')
        if any(struct.unpack_from('=64H', raw, 88 + 128 * i) != common for i in range(count)):
            raise ValueError('isp_gamma_common_active_curve_required')
        return count, common

    def gamma_patch_guard(self, module, original, requested):
        fields = {row['name']: row for row in module['fields']}
        if 'auto_attr.curve' not in fields: return  # Older descriptors open no new field.
        curve = fields['auto_attr.curve']; start = curve['offset']; end = start + 2 * curve['count']
        if struct.unpack_from('=i', requested)[0] != 0: return
        if original[start:end] == requested[start:end]:
            # Existing mode/manual operations may clear the inactive AUTO union.
            if struct.unpack_from('=i', original)[0] == struct.unpack_from('=i', requested)[0] == 0 and original[4:88] != requested[4:88]:
                raise ValueError('isp_gamma_active_grid_readonly')
            return
        count, old = self.gamma_common_auto_curve(module, original)
        new_count, new = self.gamma_common_auto_curve(module, requested)
        if count != new_count or original[:88] != requested[:88] or original[88 + count * 128:2648] != requested[88 + count * 128:2648]:
            raise ValueError('isp_gamma_only_active_curves_may_change')
        if old[0] != new[0] or old[-1] != new[-1]:
            raise ValueError('isp_gamma_endpoints_must_stay_original')

    def gamma_runtime_response(self, expected):
        # Called only after a new SDK frame, never inferred from table readback.
        if 'gamma.auto_attr.curve' not in self.policies or 'gamma' not in expected.get('modules', {}): return None
        _saved, requested = self.prepare(expected, True)
        module = self.modules['gamma']; raw = requested['gamma']
        if struct.unpack_from('=i', raw)[0] == 1:
            manual = struct.unpack_from('=64H', raw, 2656)
            actual = self.get(module)
            if self.normalized(module, actual) != self.normalized(module, raw):
                raise self.error('isp_gamma_table_readback_mismatch')
            current = struct.unpack_from('=64H', actual, 2656)
            if current != manual: raise self.error('isp_gamma_current_curve_response_mismatch')
            return {'status': 'verified', 'mode': 1,
                    'actualCurrentCurveSha256': hashlib.sha256(struct.pack('=64H', *current)).hexdigest(),
                    'scope': 'Independent current getter after a fresh frame; MANUAL gamma curve readback verified.'}
        count, common = self.gamma_common_auto_curve(module, raw)
        actual = self.get(module)
        if self.normalized(module, actual) != self.normalized(module, raw):
            raise self.error('isp_gamma_table_readback_mismatch')
        current = struct.unpack_from('=64H', actual, 2656)
        if current != common: raise self.error('isp_gamma_current_curve_response_mismatch')
        return {'status': 'verified', 'activeIsoRows': count,
                'actualCurrentCurveSha256': hashlib.sha256(struct.pack('=64H', *current)).hexdigest(),
                'scope': 'Independent current getter after a fresh frame; common active AUTO curve only, no ISO interpolation or quality certification.'}

    def lsc_manual_geometry(self, module, original, values):
        """Carry the private SDK mesh unchanged when activating manual LSC.

        AUTO normalization hides this inactive geometry. It is needed by the
        manual setter, but is not a caller-editable calibration parameter.
        """
        fields = {field['name']: field for field in module['fields']}
        if module['id'] != 4 or self.values(module, original).get('mode') != 0 or values.get('mode') != 1:
            return {}
        keys = ('manual_attr.x_size', 'manual_attr.y_size')
        if not any(key in fields for key in keys): return {}
        expected = {'manual_attr.matrix': (3, 4356), keys[0]: (3, 32), keys[1]: (3, 16)}
        if any(key not in fields or (fields[key]['type'], fields[key]['count']) != shape for key, shape in expected.items()) or any(fields[key]['editable'] for key in keys):
            raise ValueError('isp_lsc_geometry_layout_unqualified')
        raw_values = self.values(module, original)
        if any(any(value < minimum for value in raw_values[key]) for key, minimum in zip(keys, (10, 8))):
            raise ValueError('isp_lsc_original_geometry_invalid')
        return {key: raw_values[key] for key in keys}

    def calibration_lsc_geometry(self, binding, result, tuning, module, planned_flags=None):
        """Match declared mesh coordinates to the same private SDK snapshot.

        A matched declaration is not physical lens or hardware interpolation
        qualification. Legacy bindings retain their existing explicit geometry.
        """
        profile = binding['lscGeometryProfile']
        keys = {'schema', 'width', 'height', 'xSize', 'ySize', 'verticalLayout', 'sourceGridGeometry', 'engineSourceSha256', 'inputBlackLevels', 'moduleControl'}
        if (not isinstance(profile, dict) or set(profile) != keys
                or profile.get('schema') != 'rdk.x5-lsc-geometry-profile.v1'
                or profile.get('verticalLayout') != 'mirrored-half'
                or not isinstance(profile.get('sourceGridGeometry'), str) or not profile['sourceGridGeometry']
                or not isinstance(profile.get('engineSourceSha256'), str) or not re.fullmatch('[a-f0-9]{64}', profile['engineSourceSha256'])
                or not isinstance(profile.get('inputBlackLevels'), dict) or set(profile['inputBlackLevels']) != {'R', 'Gr', 'Gb', 'B'}
                or any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v <= 65535 for v in profile['inputBlackLevels'].values())
                or not isinstance(profile.get('moduleControl'), dict) or set(profile['moduleControl']) != {'mask', 'value'}
                or any(type(profile['moduleControl'].get(k)) is not int or not 0 <= profile['moduleControl'][k] <= 16383 for k in ('mask', 'value'))
                or profile['moduleControl']['mask'] == 0 or profile['moduleControl']['value'] & ~profile['moduleControl']['mask']
                or any(type(profile.get(key)) is not int or not 1 <= profile[key] <= 8192 for key in ('width', 'height'))
                or any(not isinstance(profile.get(key), list) or len(profile[key]) != count
                    or any(type(v) is not int or not minimum <= v <= 65535 for v in profile[key])
                    for key, count, minimum in (('xSize', 32, 10), ('ySize', 16, 8)))):
            raise ValueError('calibration_lsc_geometry_profile_invalid')
        if 'sdkProfile' not in binding or 'inputProfile' not in binding:
            raise ValueError('calibration_lsc_geometry_identity_required')
        fields = {field['name']: field for field in module['fields']}
        expected = {'manual_attr.matrix': (3, 4356), 'manual_attr.x_size': (3, 32), 'manual_attr.y_size': (3, 16)}
        if (module['id'] != 4 or binding.get('module') != 'lsc' or binding.get('field') != 'manual_attr.matrix'
                or binding.get('channelOrder') != ['R', 'Gr', 'Gb', 'B'] or type(binding.get('unityCode')) is not int or binding['unityCode'] != 1024
                or binding.get('modeField') != 'mode' or type(binding.get('modeValue')) is not int or binding['modeValue'] != 1
                or any(key not in fields or (fields[key]['type'], fields[key]['count']) != shape for key, shape in expected.items())
                or any(fields[key]['editable'] for key in ('manual_attr.x_size', 'manual_attr.y_size'))):
            raise ValueError('calibration_lsc_geometry_layout_mismatch')
        width, height = profile['width'], profile['height']
        metadata = binding['inputProfile'].get('metadata', {})
        if (metadata.get('width') != width or metadata.get('height') != height
                or sum(profile['xSize']) != width or 2 * sum(profile['ySize']) != height):
            raise ValueError('calibration_lsc_geometry_extent_mismatch')
        black = result['parameters'].get('blackLevels')
        if (not isinstance(black, dict) or black != profile['inputBlackLevels']
                or any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v < metadata['whiteLevel'] for v in black.values())):
            raise ValueError('calibration_lsc_input_offset_mismatch')
        flags = tuning['modules'].get('module_control', {}).get('module.u32Key') if planned_flags is None else planned_flags
        pipeline = profile['moduleControl']
        if type(flags) is not int or flags & pipeline['mask'] != pipeline['value']:
            raise ValueError('calibration_lsc_pipeline_mismatch')
        saved = self.load_snapshot(tuning['snapshotId'])
        actual = self.values(module, base64.b64decode(saved['modules']['lsc'], validate=True))
        if actual['manual_attr.x_size'] != profile['xSize'] or actual['manual_attr.y_size'] != profile['ySize']:
            raise ValueError('calibration_lsc_geometry_snapshot_mismatch')
        def positions(sizes, length):
            output = [0]; total = 0
            for size in sizes:
                total += size; output.append(total / length)
            return output
        xs = positions(profile['xSize'], width)
        ys = positions(profile['ySize'] + list(reversed(profile['ySize'])), height)
        if binding.get('xPositionsNormalized') != xs or binding.get('yPositionsNormalized') != ys:
            raise ValueError('calibration_lsc_geometry_positions_mismatch')
        grid = result['parameters'].get('grid', {})
        if (grid.get('geometry') != profile['sourceGridGeometry']
                or result.get('algorithm', {}).get('sourceSha256') != profile['engineSourceSha256']
                or any(not isinstance(grid.get(key), list) or len(grid[key]) < 2 or grid[key][0] != 0 or grid[key][-1] != 1
                    for key in ('xCentersNormalized', 'yCentersNormalized'))):
            raise ValueError('calibration_lsc_source_geometry_mismatch')
        return {'lscGeometryVerification': 'matched_declared_sdk_snapshot_geometry',
                'lscGeometryProfileSha256': self.digest(profile), 'lscInputBlackLevels': profile['inputBlackLevels'],
                'lscPipelineMask': pipeline['mask'], 'lscPipelineValue': pipeline['value'],
                'hardwareMeshInterpolation': 'unverified'}

    def calibration_pipeline_preparation(self, binding, result, tuning, options):
        expected = options.get('pipelinePreparationSha256')
        if 'pipelinePreparation' not in binding:
            if expected is not None: raise ValueError('calibration_pipeline_profile_changed')
            return None
        profile = binding['pipelinePreparation']
        profile_sha = hashlib.sha256(json.dumps(profile, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()
        if expected is None: raise ValueError('calibration_pipeline_probe_required')
        if expected != profile_sha: raise ValueError('calibration_pipeline_profile_changed')
        keys = {'schema', 'kind', 'codecLibrary', 'codecSha256', 'codecLayoutSha256', 'tableIndex', 'evidenceRef'}
        if (not isinstance(profile, dict) or set(profile) != keys
                or profile.get('schema') != 'rdk.x5-calibration-pipeline-preparation.v1'
                or profile.get('kind') != 'dpcc-auto-factory-then-bypass-ge-dpcc'
                or not isinstance(profile.get('codecLibrary'), str)
                or not isinstance(profile.get('evidenceRef'), str) or not profile['evidenceRef']
                or type(profile.get('tableIndex')) is not int or not 0 <= profile['tableIndex'] < 16
                or any(not isinstance(profile.get(key), str) or not re.fullmatch('[a-f0-9]{64}', profile[key]) for key in ('codecSha256', 'codecLayoutSha256'))):
            raise ValueError('calibration_pipeline_profile_invalid')
        if result.get('operation') != 'lsc' or not {'sdkProfile', 'inputProfile', 'lscGeometryProfile'} <= set(binding):
            raise ValueError('calibration_pipeline_identity_required')
        geometry = binding['lscGeometryProfile']
        if not isinstance(geometry, dict) or geometry.get('moduleControl') != {'mask': 48, 'value': 0}:
            raise ValueError('calibration_pipeline_target_mismatch')
        module = self.modules.get('dpcc'); flags = tuning['modules'].get('module_control', {}).get('module.u32Key')
        mode = tuning['modules'].get('dpcc', {}).get('mode')
        if (not module or module['id'] != 12 or 'dpcc' not in tuning['modules'] or not module['writable']
                or type(mode) is not int or mode not in (0, 1) or type(flags) is not int or not 0 <= flags <= 16383):
            raise ValueError('calibration_pipeline_module_unavailable')
        saved = self.load_snapshot(tuning['snapshotId'])
        archive = self.library_bytes(base64.b64decode(saved.get('library', ''), validate=True))
        if hashlib.sha256(archive).hexdigest() != binding['sdkProfile']['librarySha256']:
            raise ValueError('calibration_pipeline_archive_mismatch')
        try:
            tables = json.loads(archive)['tuning']['ADPCC']['tables']
            table = tables[profile['tableIndex']]
        except (KeyError, IndexError, TypeError):
            raise ValueError('calibration_pipeline_factory_table_invalid') from None
        raw, layout_sha = factory_dpcc_auto(profile, module['size'], table)
        if self.values(module, self.normalized(module, raw)).get('mode') != 0:
            raise ValueError('calibration_pipeline_codec_layout_mismatch')
        return {'kind': profile['kind'], 'profileSha256': profile_sha, 'dpccAuto': raw, 'sourceTuning': copy.deepcopy(tuning),
                'targetFlags': flags & ~48, 'requiresAutoProfile': mode != 0,
                'codecSha256': profile['codecSha256'], 'codecLayoutSha256': layout_sha,
                'archiveSha256': hashlib.sha256(archive).hexdigest(), 'factoryTableSha256': self.digest(table),
                'tableIndex': profile['tableIndex'], 'evidenceRef': profile['evidenceRef']}

    def calibration_processing_profile(self, binding, result, tuning):
        """Verify the recorded numerical stage against actual SDK configuration.

        These conditions do not change a mode or establish physical provenance.
        Array digests retain exact large-field checks without copying meshes.
        """
        if 'processingProfile' not in binding: return {}
        profile = binding['processingProfile']
        if (not isinstance(profile, dict) or set(profile) != {'schema', 'modules'}
                or profile.get('schema') != 'rdk.x5-calibration-processing-profile.v1'
                or not isinstance(profile.get('modules'), dict) or not 1 <= len(profile['modules']) <= 16):
            raise ValueError('calibration_processing_profile_invalid')
        if result.get('operation') not in ('ccm', 'awb') or not {'inputProfile', 'sdkProfile'} <= set(binding):
            raise ValueError('calibration_processing_identity_required')
        for name, conditions in profile['modules'].items():
            module = self.modules.get(name)
            if not module or name not in tuning['modules']:
                raise ValueError('calibration_processing_field_unavailable')
            if not isinstance(conditions, dict) or not 1 <= len(conditions) <= 32:
                raise ValueError('calibration_processing_profile_invalid')
            fields = {field['name']: field for field in module['fields']}
            for key, expected in conditions.items():
                if key not in fields or key not in tuning['modules'][name]:
                    raise ValueError('calibration_processing_field_unavailable')
                count = fields[key]['count']; actual = tuning['modules'][name][key]
                if isinstance(expected, dict):
                    if (set(expected) != {'sha256', 'count'} or type(expected.get('count')) is not int
                            or expected['count'] != count or count <= 1
                            or not isinstance(expected.get('sha256'), str) or not re.fullmatch('[a-f0-9]{64}', expected['sha256'])):
                        raise ValueError('calibration_processing_profile_invalid')
                    actual_sha = hashlib.sha256(json.dumps(actual, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()
                    matched = isinstance(actual, list) and len(actual) == count and actual_sha == expected['sha256']
                else:
                    values = expected if isinstance(expected, list) else [expected]
                    if (not isinstance(expected, list) and count != 1 or len(values) != count
                            or any(type(value) not in (int, float) or not math.isfinite(value) for value in values)):
                        raise ValueError('calibration_processing_profile_invalid')
                    matched = actual == expected
                if not matched: raise ValueError('calibration_processing_state_mismatch')
        return {'processingProfileSha256': hashlib.sha256(json.dumps(profile, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest(),
                'processingProfileVerification': 'matched_declared_sdk_processing_state'}

    def calibration_ccm_mode(self, binding, result):
        """A cached manual matrix in AUTO is not an active CCM application."""
        if 'modeProfile' not in binding: return {}
        profile = binding['modeProfile']
        hashes = {'camDeviceSha256': '/usr/hobot/lib/libcam_device.so', 'camEngineSha256': '/usr/hobot/lib/libcam_engine.so', 'algorithmSha256': '/usr/hobot/lib/libccm.so'}
        if (not isinstance(profile, dict) or set(profile) != {'kind', 'evidenceRef', *hashes}
                or profile.get('kind') != 'x5-hbn-ccm-manual-zero-v1'
                or not isinstance(profile.get('evidenceRef'), str) or not profile['evidenceRef'].strip()
                or any(not isinstance(profile.get(key), str) or not re.fullmatch('[a-f0-9]{64}', profile[key]) for key in hashes)
                or result.get('operation') != 'ccm' or binding.get('module') != 'ccm' or binding.get('field') != 'manual_attr.cc_matrix'
                or binding.get('modeField') != 'configMode' or type(binding.get('modeValue')) is not int or binding['modeValue'] != 0):
            raise ValueError('calibration_ccm_mode_profile_invalid')
        if not {'inputProfile', 'sdkProfile', 'processingProfile'} <= set(binding):
            raise ValueError('calibration_ccm_mode_identity_required')
        try:
            if any(hashlib.sha256(Path(path).read_bytes()).hexdigest() != profile[key] for key, path in hashes.items()):
                raise ValueError('calibration_ccm_mode_profile_mismatch')
        except OSError: raise ValueError('calibration_ccm_mode_profile_unavailable') from None
        return {'ccmModeVerification': 'matched_sdk_manual_zero_profile',
                'ccmModeProfileSha256': hashlib.sha256(json.dumps(profile, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()}

    def calibration_ccm_coefficients(self, binding, values):
        if 'coefficientQuantization' not in binding: return values, {}
        profile = binding['coefficientQuantization']
        if (not isinstance(profile, dict) or set(profile) != {'kind', 'libcommonSha256', 'evidenceRef'}
                or profile.get('kind') not in ('x5-hbn-ccm-s0507-nearest-away-v1', 'x5-hbn-ccm-s0507-row-sum-v1')
                or not isinstance(profile.get('libcommonSha256'), str) or not re.fullmatch('[a-f0-9]{64}', profile['libcommonSha256'])
                or not isinstance(profile.get('evidenceRef'), str) or not profile['evidenceRef'].strip()
                or binding.get('matrixOrder') != 'row-major'):
            raise ValueError('calibration_ccm_quantization_profile_invalid')
        if not {'inputProfile', 'sdkProfile', 'processingProfile', 'modeProfile'} <= set(binding):
            raise ValueError('calibration_ccm_quantization_identity_required')
        try:
            if hashlib.sha256(Path('/usr/hobot/lib/libcommon.so').read_bytes()).hexdigest() != profile['libcommonSha256']:
                raise ValueError('calibration_ccm_quantization_profile_mismatch')
        except OSError: raise ValueError('calibration_ccm_quantization_profile_unavailable') from None
        if not isinstance(values, list) or len(values) != 9:
            raise ValueError('calibration_ccm_coefficient_shape_invalid')
        encoded = [quantize_calibration_ccm_coefficient(value) for value in values]
        requested32 = [ctypes.c_float(value).value for value in values]
        targets = []
        corrections = [0] * 9
        for start in (0, 3, 6):
            scaled_sum = ctypes.c_float(ctypes.c_float(sum(requested32[start:start+3])).value * 128.).value
            target = math.trunc(ctypes.c_float(abs(scaled_sum) + .5).value) * (-1 if scaled_sum <= 0 else 1)
            targets.append(target / 128.)
            if profile['kind'] != 'x5-hbn-ccm-s0507-row-sum-v1': continue
            codes = [int(value * 128) for value in encoded[start:start+3]]
            delta = target - sum(codes)
            if abs(delta) > 3: raise ValueError('calibration_ccm_row_sum_unrepresentable')
            # Separable convex integer error: choose each unit correction with
            # the least added coefficient error, with deterministic index ties.
            for _ in range(abs(delta)):
                step = 1 if delta > 0 else -1
                candidates = [(2 * step * (code - requested32[start+index] * 128.) + 1, index)
                              for index, code in enumerate(codes)
                              if abs((code + step) / 128.) <= ctypes.c_float(15.992).value]
                if not candidates: raise ValueError('calibration_ccm_row_sum_unrepresentable')
                index = min(candidates)[1]
                codes[index] += step
                corrections[start+index] += step
            encoded[start:start+3] = [code / 128. for code in codes]
        if not any(encoded): raise ValueError('calibration_ccm_zero_matrix_inactive')
        return encoded, {'ccmCoefficientEncoding': {'kind':profile['kind'], 'fractionBits':7, 'matrixOrder':'row-major',
            'profileSha256':hashlib.sha256(json.dumps(profile, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest(),
            'requestedMatrix':values, 'encodedMatrix':encoded,
            'maximumAbsoluteError':max(abs(a-b) for a,b in zip(values,encoded)),
            'requestedRowSums':[sum(values[index:index+3]) for index in (0,3,6)],
            'targetRowSums':targets, 'rowSumCorrectionsCodes':corrections,
            'encodedRowSums':[sum(encoded[index:index+3]) for index in (0,3,6)],
            'verification':'matched_declared_sdk_arithmetic_profile', 'qualityVerification':'unverified'}}

    def patched(self, name, original, values, allow_readonly=False):
        module = self.modules[name]
        fields = {field['name']: field for field in module['fields']}
        existing = self.values(module, self.normalized(module, original))
        if not isinstance(values, dict) or set(values) != set(fields): raise ValueError('complete_isp_module_values_required')
        geometry = self.lsc_manual_geometry(module, original, values) if name == 'lsc' and not allow_readonly else {}
        out = bytearray(original)
        for key, value in values.items():
            field = fields[key]
            items = [value] if field['count'] == 1 else value
            if not isinstance(items, list) or len(items) != field['count'] or any(type(item) not in (int, float) or not math.isfinite(item) for item in items): raise ValueError('isp_invalid_module_field')
            changed = value != existing[key]
            preserved_geometry = key in geometry and value == geometry[key]
            if changed and not allow_readonly and not field['editable'] and not preserved_geometry: raise ValueError('isp_readonly_module_field')
            if changed and not allow_readonly and not preserved_geometry and (field['min'] is None or any(not field['min'] <= item <= field['max'] for item in items)): raise ValueError('isp_module_field_out_of_range')
            if key in geometry and not preserved_geometry: raise ValueError('isp_lsc_original_geometry_required')
            try: packed = struct.pack('=' + TYPES[field['type']] * field['count'], *items)
            except (struct.error, OverflowError): raise ValueError('isp_module_field_encoding_invalid')
            if list(struct.unpack('=' + TYPES[field['type']] * field['count'], packed)) != items: raise ValueError('isp_module_field_quantization_required')
            if changed and not allow_readonly and field['type'] == 2 and field['count'] == 1:
                if field.get('nativeFixedScale'):
                    scale = field['nativeFixedScale']
                    if ctypes.c_float(math.floor(items[0] * scale + 0.5) / scale).value != items[0]:
                        raise ValueError('isp_module_field_quantization_required')
                elif field.get('nativeLog2GainSteps'):
                    if items[0] <= 0:
                        raise ValueError('isp_module_field_out_of_range')
                    steps = field['nativeLog2GainSteps']
                    if ctypes.c_float(math.pow(2.0, math.floor(math.log2(items[0]) * steps + 0.5) / steps)).value != items[0]:
                        raise ValueError('isp_module_field_quantization_required')
            out[field['offset']:field['offset'] + len(packed)] = packed
        if name == 'gamma': self.gamma_patch_guard(module, original, bytes(out))
        return bytes(out)

    def prepare(self, tuning, recovering=False):
        self.refresh_ae_limits()
        if not isinstance(tuning, dict) or set(tuning) != {'kind','snapshotId','layoutHash','modules'} or tuning['kind'] != KIND or tuning['layoutHash'] != self.layout:
            raise ValueError('unsupported_isp_tuning_format')
        saved = self.load_snapshot(tuning['snapshotId'])
        if set(tuning['modules']) != set(saved['modules']): raise ValueError('complete_isp_snapshot_required')
        return saved, {name: self.patched(name, base64.b64decode(raw, validate=True), tuning['modules'][name], recovering) for name, raw in saved['modules'].items()}

    def read(self, expected=None):
        if not self.current:
            return self.snapshot()[0]
        anchor = expected or {'snapshotId': self.current}
        saved = self.load_snapshot(anchor['snapshotId']); values = {}; actual = {}
        for name, raw in saved['modules'].items():
            module = self.modules[name]; got = self.get(module); actual[name] = got
            normalized = self.normalized(module, got)
            values[name] = self.values(module, normalized)
            wanted = self.patched(name, base64.b64decode(raw, validate=True), values[name], True)
            wanted_normalized = self.normalized(module, wanted)
            if wanted_normalized != normalized:
                offsets = [index for index, (left, right) in enumerate(zip(wanted_normalized, normalized)) if left != right]
                print('vision-x5-isp: unexposed_configuration_changed module=' + name
                      + ' differingBytes=' + str(len(offsets))
                      + ' firstOffsets=' + ','.join(str(index) for index in offsets[:8]),
                      file=sys.stderr, flush=True)
                raise self.error('isp_unexposed_configuration_changed')
        config = {'kind': KIND, 'snapshotId': anchor['snapshotId'], 'layoutHash': self.layout, 'modules': values}
        if expected:
            _saved, wanted = self.prepare(expected, True)
            for name in wanted:
                if self.normalized(self.modules[name], wanted[name]) != self.normalized(self.modules[name], actual[name]): raise self.error('isp_module_readback_mismatch')
            if self.digest(config) != self.digest(expected): raise self.error('isp_readback_mismatch')
        return config

    def baseline(self, refresh_snapshot=False):
        self.refresh_ae_limits()
        # An explicit tuning_get/probe starts a new edit baseline. First check
        # the existing snapshot so hidden/unexposed SDK changes still fail
        # closed, then bind the new baseline values to one getter snapshot.
        if refresh_snapshot:
            if self.current: self.read()
            config, _missing = self.snapshot()
        else:
            config = self.read()
        rules = []
        for name, fields in config['modules'].items():
            module = self.modules[name]
            for field in module['fields']:
                if field['editable'] and field['name'] not in ('mode','configMode','module.u32Key') and field['count'] == 1 and field['min'] is not None and not (field['name'].startswith('manual_attr.') and fields.get('mode')==0):
                    value = fields[field['name']]
                    if field['min'] <= value <= field['max']:
                        rules.append({'path': '/modules/' + name + '/' + field['name'], 'label': name + '.' + field['name'], 'min': field['min'], 'max': field['max'],
                            **({'precision': 'float32'} if field['type'] == 2 else {'step': 1} if field['type'] in (0,1,3,4,5,6) else {}),
                            **({'nativeLinePeriodUs':field['nativeLinePeriodUs']} if name=='exposure' and field['name']=='manual_attr.exp_time' and 'nativeLinePeriodUs' in field else {}),
                            **({'nativeLog2GainSteps':field['nativeLog2GainSteps']} if name=='exposure' and field['name']=='manual_attr.again' and 'nativeLog2GainSteps' in field else {}),
                            **({'nativeFixedScale':field['nativeFixedScale']} if name=='awb' and field['name'].startswith('manual_attr.gain.') and 'nativeFixedScale' in field else {})})
        if self.config.get('gammaBandTransform'):
            policy = self.config['gammaBandTransform']; module = self.modules.get('gamma')
            if not module or not module['writable'] or not any(f['name'] == 'auto_attr.curve' and f['editable'] for f in module['fields']):
                raise ValueError('isp_gamma_transform_explicit_curve_policy_required')
            saved = self.load_snapshot(config['snapshotId'])
            if 'gamma' not in saved['modules']: raise ValueError('isp_gamma_transform_snapshot_required')
            original = base64.b64decode(saved['modules']['gamma'], validate=True)
            count, curve = self.gamma_common_auto_curve(module, original)
            if not curve[0] <= policy['lower'] < policy['upper'] <= 1023:
                raise ValueError('isp_gamma_transform_preserved_endpoints_required')
            rules = rules[:127] + [{'path': '/modules/gamma/auto_attr.curve',
                'label': 'Gamma band strength (derived common AUTO curve; operator policy)',
                'min': 0, 'max': policy['maxStrength'], 'step': policy['step'],
                'transform': {'kind': 'x5-common-auto-gamma-band-v1', 'lower': policy['lower'], 'upper': policy['upper'],
                    'activeRows': count, 'sourceCurve': list(curve), 'gainGrid': list(struct.unpack_from('=20f', original, 8)),
                    'snapshotId': config['snapshotId'], 'layoutHash': self.layout}}]
        return {'config': config, 'rules': rules[:128]}

    def declared_library_matches(self, tuning):
        saved = self.load_snapshot(tuning['snapshotId'])
        expected = saved.get('librarySha256')
        if not expected: return False
        # A restarted pipeline chooses the installed default. The old archive
        # pointer alone cannot establish that those declared bytes stayed equal.
        source = Path(self.config.get('effectLibrary', '/usr/hobot/lib/sensor/imx415_tuning.json'))
        try: return hashlib.sha256(source.read_bytes()).hexdigest() == expected
        except OSError: return False

    def write_intent(self, tuning, recovering=False, recovery_scope=None, restarted=False):
        saved = self.load_snapshot(tuning['snapshotId'])
        current_saved = self.load_snapshot(self.current) if self.current else {}
        # Only the camera's durable journal supplies recovery_scope. Missing
        # legacy intent must conservatively recover the complete effect library.
        if recovering and recovery_scope not in ('modules', 'library'):
            recovery_scope = 'library'
        different_library = saved.get('librarySha256') != current_saved.get('librarySha256')
        uncertain_restart = recovering and restarted and not self.declared_library_matches(tuning)
        return 'library' if different_library or uncertain_restart or recovering and recovery_scope == 'library' else 'modules'

    def apply(self, tuning, *, intent, recovering=False):
        if intent not in ('modules', 'library'): raise ValueError('isp_invalid_write_intent')
        saved, wanted = self.prepare(tuning, recovering)
        # A module-only caller may not silently switch a library after its
        # pending journal was persisted. Resolve and journal intent before apply.
        if intent == 'modules' and self.write_intent(tuning) != 'modules':
            raise ValueError('isp_library_restore_required')
        if intent == 'library':
            if not saved.get('library'): raise ValueError('isp_original_effect_library_unavailable')
            self.load_library(base64.b64decode(saved['library'], validate=True))
        for name, raw in wanted.items():
            module = self.modules[name]
            if self.normalized(module, self.get(module)) == self.normalized(module, raw): continue
            buffer = ctypes.create_string_buffer(raw, len(raw))
            self.backend.check(self.lib.x5w_module_set(self.backend.ctx, module['id'], buffer, len(buffer)), 'isp_module_write_failed')
            if self.normalized(module, self.get(module)) != self.normalized(module, raw): raise self.error('isp_module_readback_mismatch')
        actual = self.read(tuning)
        self.current = tuning['snapshotId']; atomic_json(self.pointer, {'snapshotId': self.current})
        return actual

    @staticmethod
    def library_bytes(blob):
        if not isinstance(blob, bytes) or not 0 < len(blob) <= MAX_LIBRARY: raise ValueError('isp_effect_library_size_invalid')
        try: parsed = json.loads(blob, parse_constant=lambda _x: (_ for _ in ()).throw(ValueError()))
        except (ValueError, UnicodeError): raise ValueError('isp_effect_library_json_invalid')
        if not isinstance(parsed, dict) or not parsed: raise ValueError('isp_effect_library_json_invalid')
        return blob

    def replay_materials(self):
        """Resolve the current source snapshot; caller cannot provide a path."""
        current = self.read()
        saved = self.load_snapshot(current['snapshotId'])
        try:
            library = base64.b64decode(saved['library'], validate=True)
        except (KeyError, ValueError, binascii.Error) as exc:
            raise ValueError('raw_replay_effect_library_required') from exc
        self.library_bytes(library)
        if hashlib.sha256(library).hexdigest() != saved.get('librarySha256'):
            raise ValueError('raw_replay_effect_library_hash_mismatch')
        if set(current['modules']) != set(saved['modules']):
            raise ValueError('raw_replay_snapshot_scope_mismatch')
        mask = 0
        for name in current['modules']:
            module = self.modules[name]
            if not module['writable'] or not 0 <= module['id'] < 27:
                raise ValueError('raw_replay_snapshot_scope_mismatch')
            mask |= 1 << module['id']
        if mask & 11 != 11 or current['modules']['exposure'].get('mode') != 1 or current['modules']['awb'].get('mode') != 1:
            raise ValueError('raw_replay_manual_modes_required')
        exposure = current['modules']['exposure'].get('manual_attr.exp_time')
        gain = current['modules']['exposure'].get('manual_attr.again')
        if any(type(value) not in (int, float) or not math.isfinite(value) or value <= 0 for value in (exposure, gain)):
            raise ValueError('raw_replay_capture_metadata_required')
        return {'library': library, 'librarySha256': saved['librarySha256'], 'moduleMask': mask,
                'captureExposureUs': exposure * 1000000.0, 'captureAnalogGain': gain}

    def load_library(self, blob, require_candidate=False):
        self.library_bytes(blob)
        self.vendor_last_load = None
        # Generated artifacts have a private, server-created receipt. Legacy
        # library inputs retain their old contract and acquire no export proof.
        candidate = self.validate_vendor_candidate(blob) if require_candidate else None
        # SDK has a short path limit. Only this daemon creates the SDK argument.
        fd, name = tempfile.mkstemp(prefix='x5isp-', suffix='.json', dir='/tmp')
        try:
            with os.fdopen(fd, 'wb') as out: out.write(blob); out.flush(); os.fsync(out.fileno())
            self.backend.check(self.lib.x5w_tuning_load(self.backend.ctx, name.encode()), 'isp_effect_library_load_failed')
            self.scene_generation += 1
            if candidate:
                # A successful scene call is not a readback. Check every
                # normalized public configuration field against the source.
                actual = self.read(candidate['sourceConfig'])
                if self.digest(actual['modules']) != candidate['sourceModulesSha256']: raise self.error('vendor_candidate_readback_mismatch')
                self.vendor_last_load = {'candidateSha256': candidate['sha256'], 'bindingHash': candidate['bindingHash'], 'sourceReadbackHash': candidate['sourceReadbackHash'],
                    'actualReloadReadbackHash': self.digest(actual), 'actualReloadModulesSha256': self.digest(actual['modules']),
                    'validationScope': self.readback_scope() + '_normalized_selected_mode_configuration',
                    'exportSessionId': candidate['exportSessionId'], 'reloadSessionId': self.session_id, 'sessionBoundary': self.session_boundary,
                    'freshSessionObserved': candidate['exportSessionId'] != self.session_id and candidate.get('exportSessionBoundary') == 'native_sdk_pipeline_open' and self.session_boundary == 'native_sdk_pipeline_open',
                    'sdkCall': 'hbn_camera_switch_scence', 'moduleReadback': 'independent_hbn_isp_get_after_library_load',
                    'modeQualifications': {key: 'private_evidence_configured' if self.config.get('modeReadbackEvidence', {}).get(key) else 'qualification_required' for key in ('exposure', 'awb', 'hdr_exposure') if key in candidate['sourceConfig']['modules']},
                    'source': self.backend.source, 'hardwareVerification': 'unverified', 'qualityVerification': 'unverified'}
                return self.vendor_last_load.copy()
        finally: Path(name).unlink(missing_ok=True)

    def vendor_directory(self):
        directory = self.dir / 'vendor-candidates'
        directory.mkdir(mode=0o700, exist_ok=True)
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError('private_vendor_candidate_directory_required')
        return directory

    @staticmethod
    def vendor_document(blob):
        def unique(pairs):
            result = {}
            for key, value in pairs:
                if key in result: raise ValueError('vendor_export_template_invalid')
                result[key] = value
            return result
        try: document = json.loads(blob, object_pairs_hook=unique, parse_constant=lambda _x: (_ for _ in ()).throw(ValueError()))
        except (ValueError, UnicodeError, RecursionError): raise ValueError('vendor_export_template_invalid') from None
        if not isinstance(document, dict) or not document: raise ValueError('vendor_export_template_invalid')
        pending, visited = [(document, 0)], 0
        while pending:
            value, depth = pending.pop(); visited += 1
            if depth > 32 or visited > 1_000_000: raise ValueError('vendor_export_template_invalid')
            if isinstance(value, dict): pending.extend((row, depth + 1) for row in value.values())
            elif isinstance(value, list): pending.extend((row, depth + 1) for row in value)
            elif type(value) in (int, float) and not finite_number(value): raise ValueError('vendor_export_nonfinite')
        return document

    @staticmethod
    def vendor_target(document, parts):
        current = document
        for index, part in enumerate(parts):
            if isinstance(current, list):
                if not re.fullmatch(r'0|[1-9][0-9]*', part) or len(part) > 8 or int(part) >= len(current): raise ValueError('vendor_export_existing_numeric_target_required')
                key = int(part)
            elif isinstance(current, dict) and part in current: key = part
            else: raise ValueError('vendor_export_existing_numeric_target_required')
            if index == len(parts) - 1: return current, key
            current = current[key]
        raise ValueError('vendor_export_existing_numeric_target_required')

    @staticmethod
    def vendor_numeric_shape(value):
        if finite_number(value): return 'number'
        if isinstance(value, list) and value: return [Isp.vendor_numeric_shape(row) for row in value]
        raise ValueError('vendor_export_existing_numeric_target_required')

    def vendor_base(self, actual, binding, base_id=None):
        binding_hash = self.digest(binding)
        if base_id is None:
            anchor = self.vendor_directory() / ('binding-' + binding_hash + '.json')
            base_id = private_json(anchor)['snapshotId'] if anchor.exists() or anchor.is_symlink() else actual['snapshotId']
        saved = self.load_snapshot(base_id)
        if 'library' not in saved: raise ValueError('vendor_export_original_library_required')
        try: template = base64.b64decode(saved['library'], validate=True)
        except (ValueError, TypeError): raise ValueError('vendor_export_template_invalid') from None
        if hashlib.sha256(template).hexdigest() != binding['templateSha256'] or saved.get('librarySha256') != binding['templateSha256']:
            raise ValueError('vendor_export_template_mismatch')
        baseline = {name: self.values(self.modules[name], self.normalized(self.modules[name], base64.b64decode(raw, validate=True))) for name, raw in saved['modules'].items()}
        if self.digest(baseline) != binding['baselineModulesSha256']: raise ValueError('vendor_export_baseline_mismatch')
        return base_id, template, baseline

    def render_vendor_candidate(self, actual, binding, base_id=None):
        validate_export_binding(binding, self.config)
        if binding['layoutHash'] != self.layout or actual['layoutHash'] != self.layout: raise ValueError('vendor_export_layout_mismatch')
        base_id, template, baseline = self.vendor_base(actual, binding, base_id)
        if set(actual['modules']) != set(baseline): raise ValueError('vendor_export_module_scope_mismatch')
        changed = set()
        for name, fields in actual['modules'].items():
            if set(fields) != set(baseline[name]): raise ValueError('vendor_export_module_scope_mismatch')
            changed.update((name, field) for field, value in fields.items() if value != baseline[name][field])
        mapped = {(row['module'], row['field']) for row in binding['mappings']}
        if not changed <= mapped: raise ValueError('vendor_export_unmapped_modified_field')
        document = self.vendor_document(template)
        for row in binding['mappings']:
            name, key = row['module'], row['field']
            if name not in actual['modules'] or key not in actual['modules'][name]: raise ValueError('vendor_export_source_field_unavailable')
            descriptor = next((field for field in self.modules[name]['fields'] if field['name'] == key), None)
            if descriptor is None: raise ValueError('vendor_export_source_field_unavailable')
            value = actual['modules'][name][key]
            source = value if isinstance(value, list) else [value]
            if len(source) != descriptor['count'] or any(not finite_number(item) for item in source): raise ValueError('vendor_export_source_invalid')
            if descriptor['min'] is not None and any(not descriptor['min'] <= item <= descriptor['max'] for item in source): raise ValueError('vendor_export_source_out_of_range')
            if descriptor['count'] > 1 and 'shape' not in row: raise ValueError('vendor_export_array_layout_required')
            if 'shape' in row and math.prod(row['shape']) != descriptor['count']: raise ValueError('vendor_export_array_layout_invalid')
            encoded = []
            for item in source:
                number = item * row.get('scale', 1)
                if not math.isfinite(number): raise ValueError('vendor_export_nonfinite')
                if row['encoding'] == 'integer': number = round(number)
                elif row['encoding'] == 'float32': number = ctypes.c_float(number).value
                if not math.isfinite(number) or not row['min'] <= number <= row['max']: raise ValueError('vendor_export_out_of_range')
                encoded.append(number)
            if 'shape' in row:
                ordered = iter(encoded[index] for index in row['order'])
                def shaped(dimensions):
                    return [next(ordered) for _ in range(dimensions[0])] if len(dimensions) == 1 else [shaped(dimensions[1:]) for _ in range(dimensions[0])]
                output = shaped(row['shape'])
            else: output = encoded[0]
            target, target_key = self.vendor_target(document, pointer_parts(row['jsonPointer']))
            if self.vendor_numeric_shape(target[target_key]) != self.vendor_numeric_shape(output): raise ValueError('vendor_export_target_shape_mismatch')
            target[target_key] = output
        blob = json.dumps(document, allow_nan=False, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
        if len(blob) > MAX_LIBRARY: raise ValueError('vendor_export_output_limit')
        return blob, base_id, sorted(name + '.' + field for name, field in changed)

    def vendor_candidate(self, actual):
        binding = self.config.get('effectLibraryExportBinding')
        required = {'artifactRole': 'vendor_effect_library_candidate', 'hardwareVerification': 'unverified', 'qualityVerification': 'unverified', 'targetValidation': 'sdk_load_independent_readback_and_fresh_frame_required'}
        if not binding: return {**required, 'status': 'blocked', 'reason': 'vendor_export_binding_required'}
        try:
            blob, base_id, changed = self.render_vendor_candidate(actual, binding)
            checksum = hashlib.sha256(blob).hexdigest()
            record = {'schema': 'x5-vendor-candidate-receipt-v1', 'sha256': checksum, 'bytes': len(blob), 'bindingHash': self.digest(binding), 'baseSnapshotId': base_id,
                'profile': {key: self.config[key] for key in EXPORT_PROFILE}, 'layoutHash': self.layout, 'sourceConfig': actual,
                'sourceModulesSha256': self.digest(actual['modules']), 'sourceReadbackHash': self.digest(actual),
                'exportSessionId': self.session_id, 'exportSessionBoundary': self.session_boundary}
            directory = self.vendor_directory()
            atomic_json(directory / ('binding-' + self.digest(binding) + '.json'), {'snapshotId': base_id})
            receipt_file = directory / (checksum + '.json')
            if receipt_file.exists() or receipt_file.is_symlink():
                previous = private_json(receipt_file)
                if all(previous.get(key) == record[key] for key in ('schema', 'sha256', 'bytes', 'bindingHash', 'baseSnapshotId', 'profile', 'layoutHash', 'sourceModulesSha256')):
                    record = previous  # Preserve the original generating pipeline boundary.
            atomic_json(receipt_file, record)
            reloaded = directory / (checksum + '.reload.json')
            validation = private_json(reloaded) if reloaded.exists() or reloaded.is_symlink() else None
            if validation and any(validation.get(key) != record[key] for key in ('bindingHash', 'sourceReadbackHash')): validation = None
            return {**required, 'status': 'generated_requires_target_validation', 'filename': 'imx415-vendor-candidate.json', 'mimeType': 'application/json',
                'contentBase64': base64.b64encode(blob).decode(), 'sha256': checksum, 'bytes': len(blob), 'modifiedFields': changed,
                'bindingHash': self.digest(binding), 'templateSha256': binding['templateSha256'], 'baselineModulesSha256': binding['baselineModulesSha256'],
                'sourceModulesSha256': record['sourceModulesSha256'], 'sourceReadbackHash': record['sourceReadbackHash'],
                'coverageScope': 'all_modified_normalized_sdk_readable_configuration_fields', 'loadValidation': 'private_receipt_binding_regeneration_and_fresh_getters',
                **({'targetValidation': 'target_reload_recorded', 'reloadValidation': validation} if validation else {})}
        except ValueError as exc:
            # Error codes contain no private paths, mappings or raw native data.
            reason = str(exc) if str(exc).startswith('vendor_export_') else 'vendor_export_validation_failed'
            return {**required, 'status': 'blocked', 'reason': reason}

    def validate_vendor_candidate(self, blob, required=True):
        checksum = hashlib.sha256(blob).hexdigest()
        directory = self.dir / 'vendor-candidates'
        receipt = directory / (checksum + '.json')
        if not receipt.exists() and not receipt.is_symlink():
            if required: raise ValueError('vendor_candidate_receipt_required')
            return None
        self.vendor_directory()
        record = private_json(receipt)
        binding = self.config.get('effectLibraryExportBinding')
        expected_keys = {'schema', 'sha256', 'bytes', 'bindingHash', 'baseSnapshotId', 'profile', 'layoutHash', 'sourceConfig', 'sourceModulesSha256', 'sourceReadbackHash', 'exportSessionId', 'exportSessionBoundary'}
        if not isinstance(record, dict) or set(record) != expected_keys or not isinstance(record.get('sourceConfig'), dict) or any(not isinstance(record.get(key), str) or not re.fullmatch('[a-f0-9]{64}', record[key]) for key in ('bindingHash', 'sourceModulesSha256', 'sourceReadbackHash')) or not isinstance(record.get('exportSessionId'), str) or not re.fullmatch('[a-f0-9]{32}', record['exportSessionId']) or record.get('exportSessionBoundary') not in ('native_sdk_pipeline_open', 'unqualified_backend_instance'):
            raise ValueError('vendor_candidate_receipt_invalid')
        if not binding or record.get('schema') != 'x5-vendor-candidate-receipt-v1' or record.get('bindingHash') != self.digest(binding): raise ValueError('vendor_candidate_binding_mismatch')
        if record.get('sha256') != checksum or record.get('bytes') != len(blob) or record.get('layoutHash') != self.layout or record.get('profile') != {key: self.config[key] for key in EXPORT_PROFILE}:
            raise ValueError('vendor_candidate_identity_mismatch')
        actual = self.read()  # Independent current getters must work before a write.
        if actual['layoutHash'] != record['layoutHash'] or set(actual['modules']) != set(record['sourceConfig']['modules']): raise ValueError('vendor_candidate_module_scope_mismatch')
        regenerated, _base_id, _changed = self.render_vendor_candidate(record['sourceConfig'], binding, record['baseSnapshotId'])
        if regenerated != blob or self.digest(record['sourceConfig']['modules']) != record['sourceModulesSha256'] or self.digest(record['sourceConfig']) != record['sourceReadbackHash']:
            raise ValueError('vendor_candidate_content_mismatch')
        self.prepare(record['sourceConfig'], True)
        return record

    def record_vendor_reload(self, blob, receipt, stream):
        """Called only after the wrapper obtained a fresh valid stream frame."""
        if not receipt or receipt != self.vendor_last_load or receipt.get('candidateSha256') != hashlib.sha256(blob).hexdigest() or not isinstance(stream, dict) or stream.get('status') != 'verified':
            raise ValueError('vendor_candidate_fresh_frame_required')
        record = private_json(self.vendor_directory() / (receipt['candidateSha256'] + '.json'))
        if receipt.get('bindingHash') != record['bindingHash'] or receipt.get('sourceReadbackHash') != record['sourceReadbackHash'] or receipt.get('actualReloadModulesSha256') != record['sourceModulesSha256']:
            raise ValueError('vendor_candidate_reload_receipt_mismatch')
        actual = self.read()
        if self.digest(actual['modules']) != record['sourceModulesSha256']: raise self.error('vendor_candidate_readback_mismatch')
        validation = {**receipt, 'actualReloadReadbackHash': self.digest(actual), 'status': 'target_reload_recorded', 'streamVerification': stream,
            'unexposedLibraryFieldsReadback': False, 'qualityVerification': 'unverified'}
        atomic_json(self.vendor_directory() / (receipt['candidateSha256'] + '.reload.json'), validation)
        return validation

    def export(self, config=None):
        actual = config or self.read(); saved = self.load_snapshot(actual['snapshotId'])
        return {'config': actual, 'readbackHash': self.digest(actual), 'format': KIND,
            'artifactRole': 'sdk_configuration_with_archived_declared_library', 'independentlyDeployable': False,
            'archivedLibraryRole': 'previously_declared_input_not_current_module_export',
            'vendorCandidate': self.vendor_candidate(actual), 'configurationScope': self.scope_evidence(),
            'observations': self.observations(),
            'excludedModules': self.disabled_modules,
            'librarySha256': saved.get('librarySha256'),
            **({'contentBase64': saved['library'], 'sha256': saved['librarySha256'], 'filename': 'imx415-effect.json', 'mimeType': 'application/json'} if 'library' in saved else {}),
            'evidence': {'source': self.backend.source, 'moduleReadback': 'independent_hbn_isp_get', 'libraryBytes': 'archived_declared_input', 'hardwareAcceptance': 'unverified',
                         'libraryReadbackScope': 'public_sdk_modules_only', 'moduleReadbackScope': self.readback_scope(),
                         'unexposedLibraryFieldsReadback': False}}

    def observations(self):
        """Actual read-only SDK bytes; volatile diagnostics stay outside config hash."""
        observed = {}
        for name, module in self.modules.items():
            if module['writable']: continue
            evidence = {'source': self.backend.source, 'sizeBytes': module['size'],
                        'interpretation': 'sdk_diagnostic_bytes_not_image_quality_validation'}
            if name in self.disabled_modules:
                evidence.update(excludedFromSnapshot=True, exclusionEvidence=self.disabled_modules[name])
            try:
                raw = self.normalized(module, self.get(module))
                observed[name] = {**evidence, 'status': 'observed',
                    'normalizedSha256': hashlib.sha256(raw).hexdigest(), 'knownValues': self.values(module, raw)}
            except self.error as exc:
                observed[name] = {**evidence, 'status': 'unavailable',
                    **({'sdkCode': exc.sdk_code} if getattr(exc,'sdk_code',None) is not None else {})}
        return observed

    def map_calibration(self, result, options):
        """Map owned CPU results to the configured SDK schema, never infer one."""
        if not isinstance(result, dict) or result.get('schema') != 'rdk.x5-calibration-result.v1' or result.get('status') != 'computed' or not isinstance(options, dict):
            raise ValueError('calibration_result_invalid')
        if not isinstance(result.get('outputSha256'), str) or not re.fullmatch(r'[0-9a-f]{64}', result['outputSha256']):
            raise ValueError('calibration_output_hash_required')
        operation = result.get('operation')
        binding = self.config.get('calibrationBindings', {}).get(operation)
        if not binding or not isinstance(binding.get('evidenceRef'), str): raise ValueError('calibration_sdk_binding_required')
        binding_evidence = {'binding': binding['evidenceRef'], 'operation': operation}
        if 'inputProfile' in binding:
            binding_evidence.update(inputProfileSha256=calibration_input_profile(result, binding['inputProfile']),
                                    inputProfileVerification='matched_declared_input_profile')
        sdk_profile = binding.get('sdkProfile')
        if 'sdkProfile' in binding:
            if 'inputProfile' not in binding: raise ValueError('calibration_input_binding_required')
            keys = {'schema', *EXPORT_PROFILE, 'nativeSha256', 'libvpfSha256', 'librarySha256'}
            if (not isinstance(sdk_profile, dict) or set(sdk_profile) != keys or sdk_profile.get('schema') != 'rdk.x5-calibration-sdk-profile.v1'
                    or type(sdk_profile.get('csiPort')) is not int
                    or any(not isinstance(sdk_profile.get(key), str) or not re.fullmatch('[a-f0-9]{64}', sdk_profile[key]) for key in ('nativeSha256', 'libvpfSha256', 'librarySha256'))):
                raise ValueError('calibration_sdk_profile_invalid')
            if any(sdk_profile[key] != self.config.get(key) for key in EXPORT_PROFILE): raise ValueError('calibration_sdk_profile_mismatch')
            try:
                native_sha = hashlib.sha256(Path(self.config['nativeLibrary']).read_bytes()).hexdigest()
                sdk_sha = hashlib.sha256(Path('/usr/hobot/lib/libvpf.so.1').read_bytes()).hexdigest()
            except OSError: raise ValueError('calibration_sdk_profile_unavailable') from None
            if native_sha != sdk_profile['nativeSha256'] or sdk_sha != sdk_profile['libvpfSha256']:
                raise ValueError('calibration_sdk_profile_mismatch')
        values = result['parameters']['values']
        tuning = self.read()
        if sdk_profile is not None:
            saved = self.load_snapshot(tuning['snapshotId'])
            if saved.get('librarySha256') != sdk_profile['librarySha256'] or hashlib.sha256(base64.b64decode(saved.get('library', ''), validate=True)).hexdigest() != sdk_profile['librarySha256']:
                raise ValueError('calibration_sdk_library_mismatch')
            binding_evidence['sdkProfileVerification'] = 'matched_sdk_native_and_archived_library_identity'
        binding_evidence.update(self.calibration_processing_profile(binding, result, tuning))
        binding_evidence.update(self.calibration_ccm_mode(binding, result))
        pipeline = self.calibration_pipeline_preparation(binding, result, tuning, options)
        if binding.get('target') == 'effect-library':
            saved = self.load_snapshot(tuning['snapshotId'])
            if 'library' not in saved: raise ValueError('isp_original_effect_library_unavailable')
            document = json.loads(base64.b64decode(saved['library'], validate=True))
            mappings = binding.get('mappings', [])
            if not mappings: raise ValueError('calibration_sdk_binding_required')
            for mapping in mappings:
                source = values
                for component in mapping['resultPath']:
                    source = source[component] if isinstance(source, dict) else source[int(component)]
                def convert(value):
                    if isinstance(value, list): return [convert(v) for v in value]
                    if isinstance(value, dict): raise ValueError('calibration_scalar_or_array_required')
                    if type(value) not in (int,float) or not math.isfinite(value): raise ValueError('calibration_value_invalid')
                    encoded = value * mapping.get('scale', 1)
                    if mapping.get('encoding') == 'integer': encoded = round(encoded)
                    elif mapping.get('encoding') == 'float32': encoded = ctypes.c_float(encoded).value
                    if not mapping['min'] <= encoded <= mapping['max']: raise ValueError('calibration_sdk_range_invalid')
                    return encoded
                parts = mapping['jsonPointer'].split('/')[1:]
                if not parts or any(part in ('__proto__','prototype','constructor') for part in parts): raise ValueError('calibration_sdk_binding_invalid')
                target = document
                for part in parts[:-1]:
                    key = part.replace('~1','/').replace('~0','~')
                    target = target[int(key)] if isinstance(target,list) else target[key]
                key = parts[-1].replace('~1','/').replace('~0','~')
                key = int(key) if isinstance(target,list) else key
                if isinstance(target, dict) and key not in target: raise ValueError('calibration_existing_sdk_field_required')
                converted = convert(source)
                existing = target[key]
                def shape(value): return [shape(v) for v in value] if isinstance(value,list) else 'number' if type(value) in (int,float) else 'other'
                if shape(existing) != shape(converted): raise ValueError('calibration_sdk_shape_mismatch')
                target[key] = converted
            return {'library': json.dumps(document,allow_nan=False,separators=(',',':')).encode(), 'evidence': {**binding_evidence, 'fullFieldReadbackAvailable':False}}
        module_name = binding.get('module')
        if module_name not in tuning['modules']: raise ValueError('calibration_sdk_module_unavailable')
        module = self.modules[module_name]; fields = {f['name']:f for f in module['fields']}; destination = tuning['modules'][module_name]
        patch = {}
        if operation == 'ccm':
            if binding.get('matrixOrder') not in ('row-major','column-major'): raise ValueError('calibration_matrix_order_required')
            matrix = values if binding['matrixOrder']=='row-major' else [list(row) for row in zip(*values)]
            patch[binding['field']], encoding_evidence = self.calibration_ccm_coefficients(binding, [v for row in matrix for v in row])
            binding_evidence.update(encoding_evidence)
        elif operation == 'awb':
            if set(options) != {'illuminantId'}: raise ValueError('calibration_illuminant_selection_required')
            rows = [v for v in values if v['illuminantId']==options['illuminantId']]
            if len(rows)!=1: raise ValueError('calibration_illuminant_unknown')
            selected = rows[0]
            requested_gains = {key:selected[key] for key in ('redGain','greenGain','blueGain')}
            quantization = binding.get('gainQuantization')
            if quantization is not None:
                if not isinstance(quantization, dict): raise ValueError('calibration_awb_quantization_profile_invalid')
                if quantization.get('sdkVersion') != self.config.get('sdkVersion'):
                    raise ValueError('calibration_awb_quantization_profile_mismatch')
                # A private label is insufficient: bind the actual SDK bytes.
                try: actual_sdk = hashlib.sha256(Path('/usr/hobot/lib/libvpf.so.1').read_bytes()).hexdigest()
                except OSError: raise ValueError('calibration_awb_quantization_sdk_unavailable') from None
                if actual_sdk != quantization.get('libvpfSha256'):
                    raise ValueError('calibration_awb_quantization_profile_mismatch')
            normalization = binding.get('gainNormalization')
            source_gains = requested_gains
            if normalization is not None:
                if (quantization is None or quantization.get('kind') != 'x5-hbn-awb-q10-floor-v1'
                        or not {'inputProfile', 'sdkProfile', 'processingProfile'} <= set(binding)):
                    raise ValueError('calibration_awb_normalization_identity_required')
                source_gains, scale = normalize_calibration_awb_gains(requested_gains, normalization)
                binding_evidence['gainNormalization'] = {'kind':normalization['kind'], 'commonExposureScale':scale,
                    'normalizedGains':source_gains, 'brightnessVerification':'unverified'}
            for field, channel in binding['gainFields'].items():
                patch[field] = quantize_calibration_awb_gain(source_gains[channel], quantization) if quantization is not None else source_gains[channel]
                if normalization is not None and not 1 <= patch[field] <= 3.996:
                    raise ValueError('calibration_awb_normalized_gain_range_invalid')
        elif operation == 'lsc':
            if 'lscGeometryProfile' in binding:
                binding_evidence.update(self.calibration_lsc_geometry(binding, result, tuning, module, pipeline['targetFlags'] if pipeline else None))
            xs, ys = binding.get('xPositionsNormalized'), binding.get('yPositionsNormalized')
            order = binding.get('channelOrder')
            if not isinstance(xs,list) or not isinstance(ys,list) or sorted(order or []) != sorted(values): raise ValueError('calibration_lsc_geometry_required')
            if any(type(v) not in (int,float) or not 0<=v<=1 for v in xs+ys) or xs!=sorted(set(xs)) or ys!=sorted(set(ys)): raise ValueError('calibration_lsc_geometry_invalid')
            source_x = result['parameters']['grid']['xCentersNormalized']; source_y = result['parameters']['grid']['yCentersNormalized']
            def bracket(grid, x):
                if x<=grid[0]: return 0,0,0
                if x>=grid[-1]: return len(grid)-1,len(grid)-1,0
                for i in range(len(grid)-1):
                    if grid[i]<=x<=grid[i+1]: return i,i+1,(x-grid[i])/(grid[i+1]-grid[i])
                raise ValueError('calibration_lsc_geometry_invalid')
            target=[]
            for channel in order:
                grid=values[channel]
                for y in ys:
                    a,b,t=bracket(source_y,y)
                    for x in xs:
                        c,d,u=bracket(source_x,x)
                        target.append(round(((1-t)*((1-u)*grid[a][c]+u*grid[a][d])+t*((1-u)*grid[b][c]+u*grid[b][d])) * binding['unityCode']))
            patch[binding['field']]=target
        else: raise ValueError('calibration_native_module_binding_unavailable')
        if 'modeField' in binding: patch[binding['modeField']]=binding['modeValue']
        for field, value in patch.items():
            if field not in fields: raise ValueError('calibration_sdk_binding_invalid')
            descriptor=fields[field]
            def quantize(v):
                return ctypes.c_float(v).value if descriptor['type']==2 else v
            destination[field]=[quantize(v) for v in value] if isinstance(value,list) else quantize(value)
        if operation == 'lsc':
            saved = self.load_snapshot(tuning['snapshotId'])
            original = base64.b64decode(saved['modules'][module_name], validate=True)
            destination.update(self.lsc_manual_geometry(module, original, destination))
        self.prepare(tuning)
        return {'tuning':tuning, **({'pipelinePreparation': pipeline} if pipeline else {}), 'evidence':{**binding_evidence,'readback':'independent_sdk_module_get','qualityVerification':'unverified',
            **({'gainQuantization':binding['gainQuantization'], 'requestedGains':requested_gains, 'encodedGainFields':{key:patch[key] for key in binding['gainFields']}} if operation == 'awb' and binding.get('gainQuantization') is not None else {})}}
