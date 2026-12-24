#!/usr/bin/env python3
"""CPU offline Bayer/colour calibration; outputs are SDK-neutral, not ISP writes.

The platform entrypoint accepts artifact IDs and an authorized byte resolver.
Only the local CLI uses a separate ID-to-file map. A source label and plausible
statistics do not prove camera provenance, lighting quality or hardware success.
sRGB decoding: https://www.w3.org/TR/css-color-4/#color-conversion-code
"""
import argparse
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re

try:
    import numpy as np
except ImportError:
    np = None

SCHEMA = "rdk.x5-calibration-task.v1"
RESULT_SCHEMA = "rdk.x5-calibration-result.v1"
OPERATIONS = ("blc", "lsc", "ccm", "awb", "gamma", "noise", "ca")
CAPTURE_TARGETS = ("lens_covered_dark", "neutral_uniform_flat_field", "neutral_gray_card", "neutral_dot_chart")
CHANNELS = ("R", "Gr", "Gb", "B")
LAYOUTS = {"RGGB": ((0, 0), (0, 1), (1, 0), (1, 1)),
           "BGGR": ((1, 1), (1, 0), (0, 1), (0, 0)),
           "GRBG": ((0, 1), (0, 0), (1, 1), (1, 0)),
           "GBRG": ((1, 0), (1, 1), (0, 0), (0, 1))}
MAX_FRAME_BYTES = 64 * 1024 * 1024
MAX_DATASET_BYTES = 256 * 1024 * 1024


class CalibrationError(ValueError):
    pass


def fail(code):
    raise CalibrationError("calibration_" + code)


def require_numpy():
    if np is None:
        fail("dependency_numpy_missing")


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def calibration_input_profile(inputs, records, operation):
    """Hash-covered source units/conditions, not physical acquisition proof."""
    def pick(value, keys):
        return {key: value[key] for key in keys if key in value}
    rows = []
    for item, record in zip(inputs, records):
        row = {"artifactId": item["artifactId"], "sha256": item["sha256"]}
        if operation == "ccm":
            row.update(kind="measurement", measurement=pick(record, ("measurementSpace", "preprocessing", "referenceEncoding", "referenceWhitePoint", "referenceIlluminantId", "imageWidth", "imageHeight", "illuminant")))
        else:
            row.update(kind="raw-sample", metadata=pick(item["metadata"], ("width", "height", "bitDepth", "bayer", "packing", "stride", "blackLevel", "whiteLevel")),
                       capture=pick(item["capture"], ("target", "source", "preprocessing", "sensorMode", "exposureUs", "analogGain", "lightBlocked", "illuminantId", "colorTemperatureK", "roi")))
        rows.append(row)
    return {"schema": "rdk.calibration-input-profile.v1", "inputs": rows}


def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        fail("invalid_integer")
    return value


def number(value, low, high):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        fail("invalid_number")
    return float(value)


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        fail("artifact_or_dataset_id_invalid")
    return value


def decode_raw(data, metadata):
    """Exact single-frame RAW16 or CSI-2 packed RAW10/12, with row padding."""
    require_numpy()
    if not isinstance(metadata, dict):
        fail("raw_metadata_invalid")
    width = integer(metadata.get("width"), 2, 8192)
    height = integer(metadata.get("height"), 2, 8192)
    depth = metadata.get("bitDepth")
    packing = metadata.get("packing")
    if width % 2 or height % 2 or width * height > 32 * 1024 * 1024 or depth not in (8, 10, 12, 14, 16) or type(depth) is not int or metadata.get("bayer") not in LAYOUTS:
        fail("raw_layout_invalid")
    if packing == "unpacked16le":
        row_bytes = width * 2
    elif packing == "mipi-raw10" and depth == 10 and width % 4 == 0:
        row_bytes = width // 4 * 5
    elif packing == "mipi-raw12" and depth == 12:
        row_bytes = width // 2 * 3
    else:
        fail("raw_packing_invalid")
    stride = integer(metadata.get("stride"), row_bytes, row_bytes + 4096)
    if not isinstance(data, bytes) or len(data) != stride * height or len(data) > MAX_FRAME_BYTES:
        fail("raw_exact_byte_count_required")
    white = integer(metadata.get("whiteLevel"), 1, (1 << depth) - 1)
    black = integer(metadata.get("blackLevel"), 0, white - 1)
    rows = np.frombuffer(data, dtype=np.uint8).reshape(height, stride)[:, :row_bytes].copy()
    if packing == "unpacked16le":
        pixels = rows.reshape(height, width, 2).astype(np.uint16)
        output = pixels[:, :, 0] | (pixels[:, :, 1] << 8)
    else:
        count, size, shift = (4, 5, 2) if packing == "mipi-raw10" else (2, 3, 4)
        groups = rows.reshape(height, width // count, size).astype(np.uint16)
        output = np.empty((height, width), dtype=np.uint16)
        for offset in range(count):
            output[:, offset::count] = (groups[:, :, offset] << shift) | ((groups[:, :, count] >> (offset * shift)) & ((1 << shift) - 1))
    if np.any(output > (1 << depth) - 1):
        fail("raw_pixel_exceeds_bit_depth")
    return output


def planes(record, roi=None):
    image = record["pixels"]
    if roi is not None:
        if not isinstance(roi, dict) or set(roi) != {"x", "y", "width", "height"}:
            fail("recorded_roi_required")
        x, y = integer(roi["x"], 0, image.shape[1] - 2), integer(roi["y"], 0, image.shape[0] - 2)
        w, h = integer(roi["width"], 4, image.shape[1]), integer(roi["height"], 4, image.shape[0])
        if any(value % 2 for value in (x, y, w, h)) or x + w > image.shape[1] or y + h > image.shape[0]:
            fail("roi_bounds_or_bayer_alignment_invalid")
        image = image[y:y+h, x:x+w]
    return {channel: image[row::2, column::2].astype(np.float64) for channel, (row, column) in zip(CHANNELS, LAYOUTS[record["metadata"]["bayer"]])}


def capture(record, target):
    row = record.get("capture")
    if not isinstance(row, dict) or row.get("target") != target or row.get("preprocessing") != "sensor_raw_unprocessed" or row.get("source") not in ("recorded-camera-artifact", "synthetic-fixture"):
        fail("recorded_capture_conditions_required")
    identifier(row.get("sensorMode"))
    number(row.get("exposureUs"), 1, 60_000_000)
    number(row.get("analogGain"), .0001, 65_536)
    return row


def consistent(records):
    if not 3 <= len(records) <= 32:
        fail("at_least_three_frames_required")
    signatures = {(row["metadata"]["width"], row["metadata"]["height"], row["metadata"]["bitDepth"], row["metadata"]["bayer"], row["metadata"]["whiteLevel"], row["capture"]["sensorMode"], row["capture"]["exposureUs"], row["capture"]["analogGain"]) for row in records}
    if len(signatures) != 1:
        fail("mixed_capture_modes_or_exposure")


def robust(values):
    median = float(np.median(values))
    mad = float(np.median(np.abs(values - median)))
    return median, mad


def black_levels(values, white):
    if not isinstance(values, dict) or set(values) != set(CHANNELS):
        fail("four_channel_black_levels_required")
    return {key: number(value, 0, white - 1) for key, value in values.items()}


def calibrate_blc(records, options=None):
    require_numpy()
    options = options or {}
    for record in records:
        if capture(record, "lens_covered_dark").get("lightBlocked") is not True:
            fail("blocked_light_dark_capture_required")
    consistent(records)
    white = records[0]["metadata"]["whiteLevel"]
    max_dark = number(options.get("maxDarkFraction", .15), .001, .5) * white
    max_drift = number(options.get("maxFrameDriftCodes", 8), 0, white)
    result = {}
    for channel in CHANNELS:
        arrays = [planes(record)[channel].ravel() for record in records]
        values = np.concatenate(arrays)
        median, mad = robust(values)
        frame_medians = [float(np.median(array)) for array in arrays]
        saturated = float(np.mean(values >= white))
        spread = max(frame_medians) - min(frame_medians)
        if median > max_dark or saturated > .001 or spread > max_drift:
            fail("dark_sample_light_leak_saturation_or_drift")
        result[channel] = {"blackLevelCodes": median, "madCodes": mad, "robustSigmaCodes": 1.4826 * mad,
                           "pixelCount": int(values.size), "frameMedians": frame_medians, "frameMedianSpreadCodes": spread,
                           "outlierRatio": float(np.mean(np.abs(values - median) > max(2, 8 * mad)))}
    return {"method": "multi_dark_frame_per_bayer_channel_median_mad", "values": {key: row["blackLevelCodes"] for key, row in result.items()},
            "statistics": result, "constraints": ["Offsets are sensor code values before BLC; match gain/exposure/temperature and SDK channel order.", "Do not subtract an already applied BLC twice."]}


def calibrate_lsc(records, black, grid, options=None):
    require_numpy()
    options = options or {}
    rows, cols = integer(grid.get("rows"), 2, 33), integer(grid.get("cols"), 2, 33)
    max_lux_spread = number(options.get("maxIlluminationRelativeSpread", .10), .001, .5)
    for record in records:
        cap = capture(record, "neutral_uniform_flat_field")
        illumination = cap.get("illuminationUniformity")
        if not isinstance(illumination, dict) or illumination.get("method") != "independent_meter_grid":
            fail("independent_uniform_illumination_evidence_required")
        lux = np.asarray(illumination.get("luxSamples"), dtype=float)
        if lux.ndim != 1 or not 5 <= lux.size <= 256 or not np.all(np.isfinite(lux)) or np.any(lux <= 0):
            fail("illumination_measurements_invalid")
        if float((lux.max() - lux.min()) / np.median(lux)) > max_lux_spread:
            fail("illumination_nonuniform")
        identifier(cap.get("illuminantId"))
    consistent(records)
    if len({record["capture"]["illuminantId"] for record in records}) != 1:
        fail("mixed_flat_field_illuminants")
    white = records[0]["metadata"]["whiteLevel"]
    black = black_levels(black, white)
    max_gain = number(options.get("maxGain", 8), 1, 32)
    max_texture = number(options.get("maxCellRelativeMad", .08), .001, .5)
    max_instability = number(options.get("maxFrameRelativeSpread", .08), .001, .5)
    means, gains = {}, {}
    for channel in CHANNELS:
        samples = [planes(record)[channel] for record in records]
        h, w = samples[0].shape
        if h // rows < 4 or w // cols < 4:
            fail("flat_field_grid_under_sampled")
        per_frame = []
        for samples_frame in samples:
            if float(np.mean(samples_frame >= white)) > .001:
                fail("flat_field_saturated")
            corrected = samples_frame - black[channel]
            cells = np.empty((rows, cols))
            for y in range(rows):
                for x in range(cols):
                    cell = corrected[y*h//rows:(y+1)*h//rows, x*w//cols:(x+1)*w//cols]
                    median, mad = robust(cell)
                    if median < .03 * (white - black[channel]) or mad / median > max_texture:
                        fail("flat_field_low_signal_or_texture")
                    cells[y, x] = median
            per_frame.append(cells)
        stack = np.stack(per_frame)
        mesh = np.median(stack, axis=0)
        if np.any((np.max(stack, axis=0) - np.min(stack, axis=0)) / mesh > max_instability):
            fail("flat_field_temporally_unstable")
        gain = float(mesh.max()) / mesh
        if np.any(gain > max_gain):
            fail("flat_field_gain_limit")
        means[channel], gains[channel] = mesh.tolist(), gain.tolist()
    return {"method": "black_subtracted_flat_field_cell_medians", "values": gains, "cellSignalCodes": means,
            "grid": {"rows": rows, "cols": cols, "xCentersNormalized": [float((x + .5) / cols) for x in range(cols)], "yCentersNormalized": [float((y + .5) / rows) for y in range(rows)]},
            "blackLevels": black, "constraints": ["This is a cell-center relative gain mesh, not any vendor LSC binary; resample and quantize using the matched SDK schema.", "Reference gain is the brightest cell per channel; it does not correct inter-channel white balance.", "A single flat-field image cannot distinguish lens shading from illumination gradients; independent meter evidence remains a physical precondition, not software-verified provenance."]}


def srgb_to_linear(values):
    require_numpy()
    values = np.asarray(values, dtype=float)
    if not np.all(np.isfinite(values)) or np.any(values < 0) or np.any(values > 1):
        fail("reference_rgb_invalid")
    return np.where(values <= .04045, values / 12.92, ((values + .055) / 1.055) ** 2.4)


def calibrate_ccm(dataset, options=None):
    require_numpy()
    options = options or {}
    if dataset.get("target") != "recorded_color_chart" or dataset.get("measurementSpace") != "camera-linear-rgb" or not isinstance(dataset.get("preprocessing"), str) or not dataset["preprocessing"]:
        fail("ccm_recorded_linear_chart_required")
    illuminant = dataset.get("illuminant", {})
    identifier(illuminant.get("id")); number(illuminant.get("colorTemperatureK"), 1000, 25000)
    if dataset.get("referenceIlluminantId") != illuminant["id"] or dataset.get("referenceWhitePoint") != "D65":
        fail("ccm_explicit_reference_illumination_required")
    if dataset.get("referenceEncoding") not in ("srgb", "linear-srgb"):
        fail("ccm_reference_encoding_required")
    width, height = integer(dataset.get("imageWidth"), 4, 8192), integer(dataset.get("imageHeight"), 4, 8192)
    patches = dataset.get("patches")
    if not isinstance(patches, list) or not 9 <= len(patches) <= 256:
        fail("ccm_training_and_heldout_required")
    measured, reference, train, heldout, seen, regions = [], [], [], [], set(), []
    for index, patch in enumerate(patches):
        patch_id = identifier(patch.get("patchId"))
        if patch_id in seen:
            fail("ccm_duplicate_patch")
        seen.add(patch_id); identifier(patch.get("sourceArtifactId"))
        roi = patch.get("roi", {})
        x, y = integer(roi.get("x"), 0, width - 1), integer(roi.get("y"), 0, height - 1)
        w, h = integer(roi.get("width"), 1, width), integer(roi.get("height"), 1, height)
        if x + w > width or y + h > height:
            fail("ccm_roi_outside_image")
        source_id = patch["sourceArtifactId"]
        if any(source_id == previous[0] and x < previous[1] + previous[3] and previous[1] < x + w and y < previous[2] + previous[4] and previous[2] < y + h for previous in regions):
            fail("ccm_overlapping_patch_rois")
        regions.append((source_id, x, y, w, h))
        a, b = np.asarray(patch.get("measuredLinearRgb"), dtype=float), np.asarray(patch.get("referenceRgb"), dtype=float)
        if a.shape != (3,) or b.shape != (3,) or not np.all(np.isfinite(a)) or not np.all(np.isfinite(b)) or np.any(a < 0) or np.any(a >= .995) or np.any(b < 0) or np.any(b > 1):
            fail("ccm_invalid_or_saturated_rgb")
        measured.append(a); reference.append(b)
        if patch.get("split") == "train":
            train.append(index)
        elif patch.get("split") == "heldout":
            heldout.append(index)
        else:
            fail("ccm_explicit_split_required")
    if len(train) < 6 or len(heldout) < 3:
        fail("ccm_training_and_heldout_required")
    a, b = np.stack(measured), np.stack(reference)
    if dataset["referenceEncoding"] == "srgb":
        b = srgb_to_linear(b)
    condition = float(np.linalg.cond(a[train]))
    if np.linalg.matrix_rank(a[train]) != 3 or not math.isfinite(condition) or condition > number(options.get("maxCondition", 100), 1, 10000):
        fail("ccm_rank_or_condition_invalid")
    coefficients, _residual, rank, _singular = np.linalg.lstsq(a[train], b[train], rcond=None)
    predicted = a @ coefficients
    train_rmse = float(np.sqrt(np.mean((predicted[train] - b[train]) ** 2)))
    heldout_rmse = float(np.sqrt(np.mean((predicted[heldout] - b[heldout]) ** 2)))
    limit = number(options.get("maxRmse", .05), .000001, .5)
    if train_rmse > limit or heldout_rmse > limit:
        fail("ccm_training_or_heldout_residual_exceeded")
    return {"method": "linear_rgb_3x3_least_squares_no_intercept", "values": coefficients.T.tolist(),
            "statistics": {"rank": int(rank), "conditionNumber": condition, "trainRmseLinear": train_rmse, "heldoutRmseLinear": heldout_rmse, "trainCount": len(train), "heldoutCount": len(heldout)},
            "referenceEncoding": dataset["referenceEncoding"], "referenceWhitePoint": "D65", "illuminant": illuminant,
            "constraints": ["reference_column_rgb = matrix3x3 @ camera_column_rgb; no intercept, gamma or tone curve is fitted.", "Apply at the recorded linear measurement stage, with matching BLC/LSC/fixed WB, illuminant and explicit reference colour space.", "Use SDK-specific channel/matrix order, coefficient range, quantization and gamut validation; this is not a vendor tuning binary or a Delta-E/colour-quality certification."]}


def calibrate_awb(records, black, options=None):
    require_numpy()
    options = options or {}
    groups = {}
    for record in records:
        cap = capture(record, "neutral_gray_card")
        light = identifier(cap.get("illuminantId"))
        temperature = number(cap.get("colorTemperatureK"), 1000, 25000)
        if not isinstance(cap.get("roi"), dict):
            fail("awb_explicit_gray_card_roi_required")
        groups.setdefault(light, []).append(record)
    if len(groups) < 2:
        fail("awb_multiple_recorded_illuminants_required")
    samples = []
    for light, frames in groups.items():
        consistent(frames)
        temperatures = {row["capture"]["colorTemperatureK"] for row in frames}
        if len(temperatures) != 1:
            fail("awb_conflicting_temperature_labels")
        white = frames[0]["metadata"]["whiteLevel"]
        offsets = black_levels(black, white)
        rows = []
        for record in frames:
            channel_planes = planes(record, record["capture"]["roi"])
            medians = {}
            for channel, pixels in channel_planes.items():
                if float(np.mean(pixels >= white)) > .001:
                    fail("awb_gray_card_saturated")
                median, mad = robust(pixels - offsets[channel])
                if median <= .03 * (white - offsets[channel]) or mad / median > .08:
                    fail("awb_gray_card_low_signal_or_texture")
                medians[channel] = median
            green = (medians["Gr"] + medians["Gb"]) / 2
            if abs(medians["Gr"] - medians["Gb"]) / green > .15:
                fail("awb_green_channels_inconsistent")
            rows.append([green / medians["R"], 1, green / medians["B"]])
        gains = np.median(np.asarray(rows), axis=0)
        if np.any(gains < .125) or np.any(gains > number(options.get("maxGain", 8), 1, 32)) or np.any(np.ptp(np.asarray(rows), axis=0) > .08 * gains):
            fail("awb_gains_invalid_or_unstable")
        samples.append({"illuminantId": light, "colorTemperatureK": float(next(iter(temperatures))), "redGain": float(gains[0]), "greenGain": 1.0, "blueGain": float(gains[2]), "frameCount": len(frames), "gainMad": np.median(np.abs(np.asarray(rows) - gains), axis=0).tolist()})
    samples.sort(key=lambda row: (row["colorTemperatureK"], row["illuminantId"]))
    return {"method": "black_subtracted_recorded_gray_card_roi_channel_ratios", "values": samples, "blackLevels": black,
            "constraints": ["CCT and light identity are recorded inputs, never estimated from image appearance or a global gray-world assumption.", "G is the mean of the two Bayer green medians; map channel gains, control range, illuminant table and interpolation explicitly to the matched SDK.", "Distinct illuminants can share a CCT; do not silently collapse their spectral/gain differences."]}


def _pchip(x, y, xi):
    """Monotone cubic Hermite (Fritsch-Carlson) interpolation, NumPy only."""
    x = np.asarray(x, dtype=float); y = np.asarray(y, dtype=float); xi = np.asarray(xi, dtype=float)
    h = np.diff(x); delta = np.diff(y) / h; n = x.size
    slope = np.zeros(n)
    if n == 2:
        slope[:] = delta[0]
    else:
        for k in range(1, n - 1):
            if delta[k - 1] * delta[k] > 0:
                w1 = 2 * h[k] + h[k - 1]; w2 = h[k] + 2 * h[k - 1]
                slope[k] = (w1 + w2) / (w1 / delta[k - 1] + w2 / delta[k])
        def edge(h0, h1, d0, d1):
            value = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1)
            if np.sign(value) != np.sign(d0):
                return 0.0
            if np.sign(d0) != np.sign(d1) and abs(value) > 3 * abs(d0):
                return 3 * d0
            return value
        slope[0] = edge(h[0], h[1], delta[0], delta[1])
        slope[-1] = edge(h[-1], h[-2], delta[-1], delta[-2])
    index = np.clip(np.searchsorted(x, xi, side="right") - 1, 0, n - 2)
    t = (xi - x[index]) / h[index]
    return ((1 + 2 * t) * (1 - t) ** 2 * y[index] + t * (1 - t) ** 2 * h[index] * slope[index]
            + t ** 2 * (3 - 2 * t) * y[index + 1] + t ** 2 * (t - 1) * h[index] * slope[index + 1])


def oetf_reference(reference, size=4096):
    """Standard linear-to-encoded transfer curves on [0, 1]; not a vendor LUT."""
    x = np.linspace(0.0, 1.0, size)
    if reference == "srgb":
        return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)
    if reference == "rec709":
        return np.where(x < 0.018, 4.5 * x, 1.099 * np.power(x, 0.45) - 0.099)
    return x


def calibrate_gamma(options=None):
    """Reference OETF + monotone PCHIP tone curve sampled to a quantized LUT."""
    require_numpy()
    options = options or {}
    if not isinstance(options, dict):
        fail("invalid_number")
    reference = options.get("reference", "srgb")
    if reference not in ("srgb", "rec709", "linear", "custom"):
        fail("gamma_reference_unsupported")
    bit_depth = integer(options.get("bitDepth", 12), 8, 16)
    nodes = options.get("lutNodes", 129)
    if type(nodes) is not int or nodes not in (65, 129, 257):
        fail("gamma_lut_nodes_invalid")
    full = (1 << bit_depth) - 1
    size = 4096
    if reference == "custom":
        curve = options.get("customCurve")
        if not isinstance(curve, list) or len(curve) not in (33, 65, 129, 257, 513, 1025, 2049, 4097):
            fail("gamma_custom_curve_invalid")
        values = np.asarray([number(value, 0.0, 1.0) for value in curve], dtype=float)
        if values[-1] <= 0 or np.any(np.diff(values) < -1e-12):
            fail("gamma_custom_curve_invalid")
        positions = np.minimum(np.linspace(0, 4096, values.size), 4095.0)
        curve_values = np.interp(np.arange(size), positions, values / values[-1])
    else:
        curve_values = oetf_reference(reference, size)
    curve_values = np.clip(curve_values, 0.0, 1.0)
    points = options.get("tonePoints", [])
    if not isinstance(points, list) or len(points) > 32:
        fail("gamma_tone_points_invalid")
    parsed = []
    for pair in points:
        if not isinstance(pair, (list, tuple)) or len(pair) != 2:
            fail("gamma_tone_points_invalid")
        parsed.append((number(pair[0], 0.0, 1.0), number(pair[1], 0.0, 1.0)))
    anchors = sorted([(0.0, 0.0), *parsed, (1.0, 1.0)], key=lambda row: row[0])
    xs, ys = [], []
    for x_value, y_value in anchors:
        if xs and x_value == xs[-1]:
            continue
        xs.append(x_value); ys.append(y_value)
    if len(xs) < 2 or any(b <= a for a, b in zip(xs, xs[1:])) or any(b < a - 1e-12 for a, b in zip(ys, ys[1:])):
        fail("gamma_tone_points_invalid")
    tone = np.clip(_pchip(np.asarray(xs), np.asarray(ys), np.linspace(0.0, 1.0, size)), 0.0, 1.0)
    indices = np.clip(np.floor(curve_values * 4095.0 + 0.5).astype(int), 0, size - 1)
    output = tone[indices]
    stride = size // (nodes - 1)
    sampled = output[::stride][:nodes - 1]
    lut = np.floor(np.clip(sampled, 0.0, 1.0) * full + 0.5).astype(int)
    lut = np.append(lut, full)
    return {"method": "reference_oetf_pchip_tone_curve_lut",
            "values": {"lut": lut.tolist(), "bitDepth": bit_depth, "lutNodes": nodes, "reference": reference,
                       "tonePoints": [[x_value, y_value] for x_value, y_value in parsed]},
            "statistics": {"lutLength": int(lut.size), "lutMin": int(lut.min()), "lutMax": int(lut.max()), "fullScale": int(full),
                           "nodeStepNormalized": 1.0 / (nodes - 1), "monotonicNonDecreasing": bool(np.all(np.diff(lut) >= 0)),
                           "referenceCurveSamples": size, "toneAnchorCount": len(xs)},
            "constraints": [
                "LUT nodes sample the composed curve over linear input [0,1]; the final node is forced to (1<<bitDepth)-1.",
                "The reference curve is a standard sRGB/Rec.709/linear OETF definition; tonePoints are an explicit style choice, not a physically unique solution.",
                "Gamma is a tone/encoding choice; the same curve applied to a UVC processed stream is not a sensor-RAW calibration.",
                "Applying the LUT to X5 GC or another ISP needs a matched SDK binding with node count, bit depth, mode fields and independent readback."]}


def calibrate_noise(records, options=None):
    """Temporal noise floor and conversion gain from dark plus two flat levels."""
    require_numpy()
    options = options or {}
    if not isinstance(options, dict):
        fail("invalid_number")
    dark, flats = [], []
    for row in records:
        target = (row.get("capture") or {}).get("target")
        if target == "lens_covered_dark":
            dark.append(row)
        elif target == "neutral_uniform_flat_field":
            flats.append(row)
        else:
            fail("noise_flat_or_dark_capture_required")
    if len(dark) < 3:
        fail("noise_at_least_three_dark_frames_required")
    for row in dark:
        if capture(row, "lens_covered_dark").get("lightBlocked") is not True:
            fail("blocked_light_dark_capture_required")
    consistent(dark)
    geometry = {(row["metadata"]["width"], row["metadata"]["height"], row["metadata"]["bitDepth"],
                 row["metadata"]["bayer"], row["metadata"]["whiteLevel"], row["capture"]["sensorMode"]) for row in records}
    if len(geometry) != 1:
        fail("mixed_capture_modes_or_exposure")
    levels, illuminants = {}, set()
    for row in flats:
        cap = capture(row, "neutral_uniform_flat_field")
        illuminants.add(identifier(cap.get("illuminantId")))
        levels.setdefault((float(cap["exposureUs"]), float(cap["analogGain"])), []).append(row)
    if len(levels) != 2:
        fail("noise_two_flat_field_levels_required")
    if len(illuminants) != 1:
        fail("mixed_flat_field_illuminants")
    for frames in levels.values():
        if len(frames) < 2:
            fail("noise_at_least_two_frames_per_flat_level_required")
    lut_size = integer(options.get("lutSize", 128), 16, 1024)
    fit_fraction = number(options.get("maxFitSignalFraction", .92), .4, .99)
    white = records[0]["metadata"]["whiteLevel"]
    for row in flats:
        if float(np.mean(row["pixels"] >= white)) > .001:
            fail("flat_field_saturated")
    signal_nodes = np.linspace(0.0, 1.0, lut_size)
    values, statistics, luts = {}, {}, {}
    for channel in CHANNELS:
        dark_planes = [planes(row)[channel] for row in dark]
        offset = float(np.median(np.concatenate([plane.ravel() for plane in dark_planes])))
        dark_stds = [float(np.std(plane, ddof=1)) for plane in dark_planes]
        floor = float(np.median(dark_stds))
        signals, variances, means = [], [], []
        for frames in levels.values():
            stack = np.stack([planes(row)[channel] for row in frames]) - offset
            mean_plane = np.mean(stack, axis=0)
            variance_plane = np.var(stack, axis=0, ddof=1)
            means.append(float(np.mean(mean_plane)))
            valid = (mean_plane > 0) & (mean_plane <= fit_fraction * (white - offset))
            signals.append(mean_plane[valid]); variances.append(variance_plane[valid])
        means.sort()
        if means[0] <= 0:
            fail("noise_light_signal_nonpositive")
        if means[1] / means[0] < 1.05:
            fail("noise_flat_levels_not_distinct")
        signal = np.concatenate(signals); variance = np.concatenate(variances)
        if signal.size < 64:
            fail("noise_insufficient_unsaturated_samples")
        design = np.column_stack([np.ones(signal.size), signal])
        intercept, slope = np.linalg.lstsq(design, variance, rcond=None)[0]
        if not math.isfinite(intercept) or not math.isfinite(slope):
            fail("noise_gain_fit_invalid")
        if intercept > floor * floor:
            floor = math.sqrt(max(intercept, 0.0))
            gain = float(slope)
        else:
            denominator = float(np.sum(signal * signal))
            gain = float(np.sum(signal * (variance - floor * floor)) / denominator) if denominator > 0 else 0.0
        gain = abs(gain)
        if not math.isfinite(gain) or gain <= 0 or gain > white:
            fail("noise_gain_fit_invalid")
        predicted = intercept + slope * signal
        residual = variance - (floor * floor + gain * signal)
        variance_mean = float(np.mean(variance))
        r2 = 1.0 - float(np.sum(residual ** 2) / max(float(np.sum((variance - variance_mean) ** 2)), 1e-30))
        sigma_lut = np.sqrt(floor * floor + gain * (signal_nodes * (white - offset)))
        values[channel] = {"noiseFloorDn": floor, "conversionGainDn": gain, "offsetDn": offset}
        statistics[channel] = {**values[channel], "fitInterceptVariance": float(intercept),
                               "fitSlopeVariancePerDn": float(slope), "varianceFitRmse": float(np.sqrt(np.mean((variance - predicted) ** 2))),
                               "varianceFitR2": r2, "sampleCount": int(signal.size),
                               "noiseSigmaAtHalfScaleDn": float(math.sqrt(floor * floor + gain * 0.5 * (white - offset)))}
        luts[channel] = sigma_lut.tolist()
    return {"method": "temporal_variance_two_flat_levels_linear_noise_fit", "values": values, "statistics": statistics,
            "whiteLevel": white, "lut": {"lutSize": lut_size, "signalNormalized": signal_nodes.tolist(), "noiseSigmaDn": luts},
            "constraints": [
                "Variance is estimated per pixel across repeated frames of each flat level in raw DN above the dark offset; model: variance = noiseFloor^2 + conversionGain * signal.",
                "Noise floor and conversion gain are SDK-neutral DN-domain quantities; no fixed-pattern correction, demosaic gain or vendor NP table encoding is implied.",
                "Mapping to an ISP NP/noise-profile table needs a matched SDK binding with channel order, LUT size, fixed-point scaling, gain normalization and readback.",
                "Both flat levels must be linear sensor RAW with recorded exposure/gain; processed UVC frames already contain the camera ISP's noise reduction and cannot be used."]}


def _label_components(mask):
    height, width = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    components = []
    rows, columns = np.nonzero(mask)
    for y0, x0 in zip(rows.tolist(), columns.tolist()):
        if seen[y0, x0]:
            continue
        stack = [(y0, x0)]; seen[y0, x0] = True; points = []
        while stack:
            y, x = stack.pop(); points.append((y, x))
            if y + 1 < height and mask[y + 1, x] and not seen[y + 1, x]:
                seen[y + 1, x] = True; stack.append((y + 1, x))
            if y > 0 and mask[y - 1, x] and not seen[y - 1, x]:
                seen[y - 1, x] = True; stack.append((y - 1, x))
            if x + 1 < width and mask[y, x + 1] and not seen[y, x + 1]:
                seen[y, x + 1] = True; stack.append((y, x + 1))
            if x > 0 and mask[y, x - 1] and not seen[y, x - 1]:
                seen[y, x - 1] = True; stack.append((y, x - 1))
        components.append(points)
    return components


def _plane_centroid(plane, y_expected, x_expected, radius, background, bright):
    height, width = plane.shape
    yc, xc = int(round(y_expected)), int(round(x_expected))
    y0, y1 = yc - radius, yc + radius + 1
    x0, x1 = xc - radius, xc + radius + 1
    if y0 <= 0 or x0 <= 0 or y1 >= height or x1 >= width:
        return None
    window = plane[y0:y1, x0:x1]
    weights = (window - background) if bright else (background - window)
    weights = np.clip(weights, 0.0, None)
    total = float(weights.sum())
    if total <= 1e-6:
        return None
    yy, xx = np.mgrid[y0:y1, x0:x1]
    cy = float((weights * yy).sum() / total); cx = float((weights * xx).sum() / total)
    if not (y0 + 1.0 < cy < y1 - 2.0) or not (x0 + 1.0 < cx < x1 - 2.0):
        return None
    return cy, cx


def calibrate_ca(records, options=None):
    """Lateral chromatic aberration: sub-pixel dot centroids and polynomial shift model."""
    require_numpy()
    options = options or {}
    if not isinstance(options, dict):
        fail("invalid_number")
    polarity = options.get("dotPolarity", "bright")
    if polarity not in ("bright", "dark"):
        fail("ca_dot_polarity_invalid")
    bright = polarity == "bright"
    signatures = set()
    for row in records:
        cap = capture(row, "neutral_dot_chart")
        signatures.add((row["metadata"]["width"], row["metadata"]["height"], row["metadata"]["bitDepth"], row["metadata"]["bayer"],
                        row["metadata"]["whiteLevel"], cap["sensorMode"], cap["exposureUs"], cap["analogGain"]))
    if len(signatures) != 1:
        fail("ca_capture_mismatch")
    averaged = (np.mean(np.stack([row["pixels"].astype(np.float64) for row in records]), axis=0)
                if len(records) > 1 else records[0]["pixels"].astype(np.float64))
    record = {"pixels": averaged, "metadata": records[0]["metadata"], "capture": records[0]["capture"]}
    white = records[0]["metadata"]["whiteLevel"]
    layout = dict(zip(CHANNELS, LAYOUTS[records[0]["metadata"]["bayer"]]))
    planes_map = planes(record)
    green = planes_map["Gr"]
    green_bg = float(np.median(green))
    if bright:
        contrast = float(np.percentile(green, 99.9)) - green_bg
        if contrast < 0.1 * max(white - green_bg, 1):
            fail("ca_dot_contrast_insufficient")
        mask = green > green_bg + 0.5 * contrast
    else:
        contrast = green_bg - float(np.percentile(green, 0.1))
        if contrast < 0.1 * max(green_bg, 1):
            fail("ca_dot_contrast_insufficient")
        mask = green < green_bg - 0.5 * contrast
    components = _label_components(mask)
    min_dots = integer(options.get("minDots", 9), 4, 256)
    max_dots = integer(options.get("maxDots", 256), 9, 1024)
    order = options.get("polynomialOrder", 2)
    if type(order) is not int or order not in (2, 3):
        fail("ca_polynomial_order_invalid")
    max_shift = number(options.get("maxShiftPx", 6.0), 0.05, 64.0)
    max_residual = number(options.get("maxResidualPx", 1.0), 0.001, 16.0)
    min_area = integer(options.get("minDotAreaPlanePx", 2), 1, 4096)
    candidates = []
    for points in components:
        area = len(points)
        if area < min_area or area > 0.05 * green.size:
            continue
        ys = np.asarray([point[0] for point in points], dtype=float)
        xs = np.asarray([point[1] for point in points], dtype=float)
        values = green[ys.astype(int), xs.astype(int)]
        weights = np.clip((values - green_bg) if bright else (green_bg - values), 0.0, None)
        total = float(weights.sum())
        if total <= 1e-6:
            continue
        candidates.append((total, float((weights * ys).sum() / total), float((weights * xs).sum() / total), area))
    if len(candidates) < min_dots:
        fail("ca_insufficient_detected_dots")
    candidates.sort(key=lambda row: -row[0])
    candidates = candidates[:max_dots]
    channel_background = {channel: float(np.median(planes_map[channel])) for channel in CHANNELS}
    dots, rejected = [], 0
    for _weight, gy, gx, area in candidates:
        radius = min(48, max(2, int(math.ceil(math.sqrt(area / math.pi))) + 3))
        green_centroid = _plane_centroid(planes_map["Gr"], gy, gx, radius, channel_background["Gr"], bright)
        if green_centroid is None:
            rejected += 1; continue
        gy_green, gx_green = green_centroid
        green_row, green_col = layout["Gr"]
        gx_full = 2.0 * gx_green + green_col; gy_full = 2.0 * gy_green + green_row
        shifts, valid = {}, True
        for channel in ("R", "B"):
            row_offset, col_offset = layout[channel]
            expected_x = (gx_full - col_offset) / 2.0; expected_y = (gy_full - row_offset) / 2.0
            centroid = _plane_centroid(planes_map[channel], expected_y, expected_x, radius, channel_background[channel], bright)
            if centroid is None:
                valid = False; break
            cy, cx = centroid
            shifts[channel] = (2.0 * cx + col_offset - gx_full, 2.0 * cy + row_offset - gy_full)
        if not valid or any(abs(value) > max_shift for pair in shifts.values() for value in pair):
            rejected += 1; continue
        dots.append({"xPx": gx_full, "yPx": gy_full, "redDxPx": shifts["R"][0], "redDyPx": shifts["R"][1],
                     "blueDxPx": shifts["B"][0], "blueDyPx": shifts["B"][1]})
    basis = ["1", "u", "v", "u^2", "uv", "v^2"] + (["u^3", "u^2v", "uv^2", "v^3"] if order == 3 else [])
    if len(dots) < max(min_dots, len(basis) + 2):
        fail("ca_insufficient_valid_dots")
    width_full = records[0]["metadata"]["width"]; height_full = records[0]["metadata"]["height"]
    center_x = (width_full - 1) / 2.0; center_y = (height_full - 1) / 2.0
    half_width = max(center_x, 1.0); half_height = max(center_y, 1.0)
    rows = []
    for dot in dots:
        u = (dot["xPx"] - center_x) / half_width; v = (dot["yPx"] - center_y) / half_height
        row = [1.0, u, v, u * u, u * v, v * v]
        if order == 3:
            row += [u ** 3, u * u * v, u * v * v, v ** 3]
        rows.append(row)
    matrix = np.asarray(rows, dtype=float)
    values = {"normalization": {"centerXPx": center_x, "centerYPx": center_y, "halfWidthPx": half_width, "halfHeightPx": half_height,
                                "order": order, "basis": basis},
              "dotCount": len(dots), "rejectedDotCount": rejected, "dots": dots}
    for channel, prefix in (("R", "red"), ("B", "blue")):
        dx = np.asarray([dot[prefix + "DxPx"] for dot in dots]); dy = np.asarray([dot[prefix + "DyPx"] for dot in dots])
        coef_x, *_ = np.linalg.lstsq(matrix, dx, rcond=None)
        coef_y, *_ = np.linalg.lstsq(matrix, dy, rcond=None)
        rms_x = float(np.sqrt(np.mean((matrix @ coef_x - dx) ** 2)))
        rms_y = float(np.sqrt(np.mean((matrix @ coef_y - dy) ** 2)))
        if max(rms_x, rms_y) > max_residual:
            fail("ca_polynomial_fit_residual_exceeded")
        values[channel] = {"shiftX": coef_x.tolist(), "shiftY": coef_y.tolist(), "rmsShiftXPx": rms_x, "rmsShiftYPx": rms_y,
                           "maxAbsShiftXPx": float(np.max(np.abs(dx))), "maxAbsShiftYPx": float(np.max(np.abs(dy)))}
    return {"method": "dot_centroid_subpixel_polynomial_shift_fit", "values": values,
            "statistics": {"detectedComponents": len(components), "validDotCount": len(dots), "rejectedDotCount": rejected,
                           "frameCount": len(records), "polynomialOrder": order, "basisSize": len(basis),
                           "redRmsPx": values["R"]["rmsShiftXPx"] + values["R"]["rmsShiftYPx"],
                           "blueRmsPx": values["B"]["rmsShiftXPx"] + values["B"]["rmsShiftYPx"]},
            "constraints": [
                "Shifts are full-resolution sensor pixels of R and B centroids relative to the Gr centroid; positive dx means the channel image is shifted right.",
                "The polynomial is fitted in normalized field coordinates around the image center and is not a lens-design model; residual RMS is reported per channel.",
                "Input must be a recorded dot chart in linear sensor RAW; focus, saturation and stray light affect centroids and are not software-verified.",
                "Packing the shift model into an ISP CA mesh/register LUT requires a matched SDK binding with grid geometry, fixed-point scaling and independent readback.",
                "This is lateral chromatic aberration only; axial (longitudinal) CA and purple fringing are out of scope."]}


def source_adapter(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def ispstudio_adapter():
    return source_adapter("vision_ispstudio_calibration")


def run_calibration(manifest, artifact_loader):
    """Platform-safe entrypoint: resolver receives only reviewed artifact IDs."""
    require_numpy()
    if not isinstance(manifest, dict) or set(manifest) - {"schema", "datasetId", "operation", "inputs", "options", "engine", "engineSourceSha256"} or manifest.get("schema") != SCHEMA:
        fail("task_manifest_invalid")
    engine = manifest.get("engine", "numpy")
    if engine not in ("numpy", "ispstudio", "ispcal-lsc") or engine == "numpy" and "engineSourceSha256" in manifest:
        fail("engine_invalid")
    dataset_id = identifier(manifest.get("datasetId"))
    operation = manifest.get("operation")
    inputs = manifest.get("inputs")
    options = manifest.get("options", {})
    if operation not in OPERATIONS or not isinstance(options, dict) or not isinstance(inputs, list) or len(inputs) > 32:
        fail("task_operation_or_inputs_invalid")
    if (len(inputs) == 0) != (operation == "gamma"):
        fail("task_operation_or_inputs_invalid")
    if engine == "ispcal-lsc" and operation != "lsc":
        fail("ispcal_lsc_operation_unsupported")
    records, evidence, seen, total = [], [], set(), 0
    for item in inputs:
        if not isinstance(item, dict) or set(item) - {"artifactId", "sha256", "metadata", "capture"}:
            fail("artifact_reference_invalid")
        artifact_id = identifier(item.get("artifactId"))
        if artifact_id in seen:
            fail("duplicate_artifact_reference")
        seen.add(artifact_id)
        expected = item.get("sha256")
        if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
            fail("input_hash_required")
        data = artifact_loader(artifact_id)
        if not isinstance(data, bytes):
            fail("artifact_bytes_required")
        total += len(data)
        if len(data) > MAX_FRAME_BYTES or total > MAX_DATASET_BYTES:
            fail("dataset_byte_limit")
        if sha(data) != expected:
            fail("input_hash_mismatch")
        evidence.append({"artifactId": artifact_id, "sha256": expected, "bytes": len(data)})
        if operation in ("ccm",):
            try:
                record = json.loads(data, parse_constant=lambda _value: fail("nonfinite_json"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                fail("measurement_json_invalid")
            records.append(record)
        else:
            pixels = decode_raw(data, item.get("metadata"))
            records.append({"pixels": pixels, "metadata": item["metadata"], "capture": item.get("capture", {})})
    if operation == "blc":
        computation = calibrate_blc(records, options)
    elif operation == "lsc":
        computation = calibrate_lsc(records, options.get("blackLevels"), options.get("grid", {}), options)
    elif operation == "ccm":
        if len(records) != 1 or not isinstance(records[0], dict):
            fail("one_ccm_measurement_artifact_required")
        computation = calibrate_ccm(records[0], options)
    elif operation == "awb":
        computation = calibrate_awb(records, options.get("blackLevels"), options)
    elif operation == "gamma":
        computation = calibrate_gamma(options)
    elif operation == "noise":
        computation = calibrate_noise(records, options)
    else:
        if not 1 <= len(records) <= 8:
            fail("ca_frame_count_invalid")
        computation = calibrate_ca(records, options)
    algorithm = None
    if engine == "ispstudio":
        computation, algorithm = ispstudio_adapter().execute(operation, records, options, computation, manifest.get("engineSourceSha256"), fail)
    elif engine == "ispcal-lsc":
        computation, algorithm = source_adapter("vision_ispcal_lsc").execute(records, options, computation, manifest.get("engineSourceSha256"), planes, fail)
        if algorithm is None:
            fail("ispcal_lsc_source_changed")
    result = {"schema": RESULT_SCHEMA, "datasetId": dataset_id, "operation": operation, "executor": "cpu-offline-" + engine,
              "format": "sdk-neutral-calibration-values-v1", "status": "computed", "hardwareVerification": "unverified", "qualityVerification": "unverified",
              "inputArtifacts": evidence, "inputProfile": calibration_input_profile(inputs, records, operation), "taskManifestSha256": sha(canonical(manifest)), "parameters": computation,
              "provenanceLimitation": "Input hashes verify bytes and recorded conditions, not physical acquisition or calibration quality; this result is not native ISP execution."}
    if algorithm is not None:
        result["algorithm"] = algorithm
    result["outputSha256"] = sha(canonical(result))  # Digest excludes only this self-referential field.
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engines", action="store_true")
    parser.add_argument("--manifest")
    parser.add_argument("--artifact-map", help="Local CLI only: JSON artifact ID -> filesystem path")
    parser.add_argument("--output")
    args = parser.parse_args(argv)
    try:
        if args.engines:
            engines = [{"id": "numpy", "available": np is not None}, ispstudio_adapter().availability()]
            if os.environ.get("RDK_VISION_ISPCAL_REPOSITORY"):
                engines.append(source_adapter("vision_ispcal_lsc").availability())
            print(json.dumps({"ok": True, "engines": engines}))
            return 0
        if not args.manifest or not args.artifact_map or not args.output:
            fail("task_manifest_invalid")
        require_numpy()
        if Path(args.manifest).stat().st_size > 1024 * 1024 or Path(args.artifact_map).stat().st_size > 1024 * 1024:
            fail("task_manifest_limit")
        manifest_bytes = Path(args.manifest).read_bytes()
        manifest = json.loads(manifest_bytes)
        mapping = json.loads(Path(args.artifact_map).read_text())
        if not isinstance(mapping, dict):
            fail("local_artifact_map_invalid")
        def load(artifact_id):
            filename = mapping.get(artifact_id)
            if not isinstance(filename, str):
                fail("local_artifact_missing")
            with open(filename, "rb") as source:
                return source.read(MAX_FRAME_BYTES + 1)
        result = run_calibration(manifest, load)
        descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "wb") as output:
            output.write(canonical(result))
        print(json.dumps({"ok": True, "operation": result["operation"], "submittedManifestSha256": sha(manifest_bytes), "outputSha256": result["outputSha256"], "hardwareVerification": "unverified", "qualityVerification": "unverified"}))
        return 0
    except CalibrationError as error:
        print(json.dumps({"ok": False, "error": str(error)})); return 1
    except (OSError, ValueError, TypeError, KeyError):
        print(json.dumps({"ok": False, "error": "calibration_dataset_or_file_invalid"})); return 1


if __name__ == "__main__":
    raise SystemExit(main())
