"""Optional ISPStudio source kernels, adapted to the owned platform contract.

No GUI, camera ownership or Arm FW_API_LUT export. The dependency is installed
separately at a trusted server path. Every result pins all package Python bytes.
Existing multi-frame/provenance checks execute before these kernels are called.
"""
import hashlib
import importlib
import json
import os
from pathlib import Path
import sys

ADAPTER = "rdk.ispstudio-kernels.v1"


def _load():
    root = Path(os.environ.get("RDK_VISION_ISPSTUDIO_ROOT", ""))
    if not root.is_absolute() or not (root / "ispstudio/__init__.py").is_file():
        raise ValueError("engine_unavailable")
    package = (root / "ispstudio").resolve()
    rows = []
    for path in sorted(package.rglob("*.py")):
        if not path.resolve().is_relative_to(package):
            raise ValueError("engine_source_invalid")
        rows.append([path.relative_to(package).as_posix(), hashlib.sha256(path.read_bytes()).hexdigest()])
    rows.append(["@rdk-adapter", hashlib.sha256(Path(__file__).read_bytes()).hexdigest()])
    source = hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()
    sys.path.insert(0, str(root))
    modules = {name: importlib.import_module("ispstudio." + name) for name in
               ("source_port.black_level", "source_port.shading_mesh", "ccm_exact", "source_port.awb", "source_port.gamma")}
    if any(not Path(module.__file__).resolve().is_relative_to(package) for module in modules.values()):
        raise ValueError("engine_source_invalid")
    return modules, source


def availability():
    try:
        _, source = _load()
        return {"id": "ispstudio", "available": True, "sourceSha256": source,
                "adapter": ADAPTER, "operations": ["blc", "lsc", "ccm", "awb", "gamma"],
                "scope": "adapted source kernels; noise profile and CA dot pipeline stay clean-room numpy in this adapter"}
    except (ImportError, OSError, ValueError):
        return {"id": "ispstudio", "available": False, "error": "calibration_ispstudio_unavailable"}


def execute(operation, records, options, screened, expected_source, fail):
    try:
        modules, source = _load()
    except (ImportError, OSError, ValueError):
        fail("ispstudio_unavailable")
    if expected_source != source:
        fail("ispstudio_source_changed")
    import numpy as np
    result = dict(screened)
    channels = ("R", "Gr", "Gb", "B")
    positions = {"RGGB": ((0, 0), (0, 1), (1, 0), (1, 1)),
                 "BGGR": ((1, 1), (1, 0), (0, 1), (0, 0)),
                 "GRBG": ((0, 1), (0, 0), (1, 1), (1, 0)),
                 "GBRG": ((1, 0), (1, 1), (0, 0), (0, 1))}
    result["screeningMethod"] = screened["method"]
    if "statistics" in screened:
        result["screeningStatistics"] = screened["statistics"]
    try:
        if operation == "blc":
            kernel = modules["source_port.black_level"].calc_black_level_full_frame_mean
            levels = np.stack([kernel(row["pixels"], {"bayer_type": row["metadata"]["bayer"].lower()}) for row in records])
            values = np.median(levels, axis=0)
            if np.any(np.ptp(levels, axis=0) > options.get("maxFrameDriftCodes", 8)) or np.any(values > options.get("maxDarkFraction", .15) * records[0]["metadata"]["whiteLevel"]):
                fail("dark_sample_light_leak_saturation_or_drift")
            result.update(method="ispstudio_full_frame_mean_then_multiframe_median", values=dict(zip(channels, values.tolist())),
                          sourceFrameMeansCodes=levels.tolist(),
                          statistics={channel: {"blackLevelCodes": float(values[i]), "frameMeansCodes": levels[:, i].tolist(),
                                                "frameMeanSpreadCodes": float(np.ptp(levels[:, i]))} for i, channel in enumerate(channels)})
            entry = "source_port.black_level.calc_black_level_full_frame_mean"
        elif operation == "lsc":
            grid = options["grid"]; rows, cols = grid["rows"], grid["cols"]
            if min(rows, cols) < 6:
                fail("ispstudio_mesh_minimum_six_nodes")
            kernel = modules["source_port.shading_mesh"].calc_mesh_gainmap
            values = {}
            for channel, (y, x) in zip(channels, positions[records[0]["metadata"]["bayer"]]):
                maps = [kernel(row["pixels"][y::2, x::2].astype(np.float64) - options["blackLevels"][channel], (rows, cols)) for row in records]
                gain = np.median(np.stack(maps), axis=0)
                if not np.all(np.isfinite(gain)) or np.any(gain < 1) or np.any(gain > options.get("maxGain", 8)):
                    fail("flat_field_gain_limit")
                if np.any(np.ptp(np.stack(maps), axis=0) / gain > options.get("maxFrameRelativeSpread", .08)):
                    fail("flat_field_temporally_unstable")
                values[channel] = gain.tolist()
            result.update(method="ispstudio_mesh_kernel_per_bayer_plane_multiframe_median", values=values,
                          grid={"rows": rows, "cols": cols,
                                "xCentersNormalized": np.linspace(0, 1, cols).tolist(),
                                "yCentersNormalized": np.linspace(0, 1, rows).tolist(),
                                "geometry": "source edge-extrapolated nodes over plane extent; not cell centers"})
            result["screeningCellSignalCodes"] = result.pop("cellSignalCodes")
            result["constraints"] = ["Four Bayer planes use the source floating mesh kernel independently; this is an adapted variant of the original demosaiced three-channel workflow.",
                                     "Grid positions denote edge-extrapolated nodes, not the NumPy cell-center grid; map and quantize only with matched SDK geometry."] + screened["constraints"][:1] + screened["constraints"][2:]
            entry = "source_port.shading_mesh.calc_mesh_gainmap"
        elif operation == "awb":
            # Use real gray-card ROI pixels. Source's CC24 table/WB solver assumes
            # fixed patch indices and must not receive fabricated chart rows.
            kernel = modules["source_port.awb"].grey_patch_stats
            values = []
            for light in screened["values"]:
                gains = []
                for row in records:
                    if row["capture"]["illuminantId"] != light["illuminantId"]:
                        continue
                    roi = row["capture"]["roi"]
                    raw = row["pixels"][roi["y"]:roi["y"] + roi["height"], roi["x"]:roi["x"] + roi["width"]]
                    planes = [raw[y::2, x::2].astype(np.float64) - options["blackLevels"][channel] for channel, (y, x) in zip(channels, positions[row["metadata"]["bayer"]])]
                    rgb = np.stack((planes[0], (planes[1] + planes[2]) / 2, planes[3]), axis=-1)
                    stats = kernel(rgb, (1, rgb.shape[0]), (1, rgb.shape[1]))
                    gains.append([1 / stats.RRG, 1., 1 / stats.RBG])
                gains = np.asarray(gains); median = np.median(gains, axis=0)
                if np.any(median < .125) or np.any(median > options.get("maxGain", 8)) or np.any(np.ptp(gains, axis=0) > .08 * median):
                    fail("awb_gains_invalid_or_unstable")
                values.append({**light, "redGain": float(median[0]), "blueGain": float(median[2]),
                               "gainMad": np.median(np.abs(gains - median), axis=0).tolist()})
            result.update(method="ispstudio_gray_patch_means_inverse_ratios_multiframe", values=values)
            result["constraints"] = ["Uses measured gray-card ROI means; does not claim reconstruction of the full Arm AWB mesh, light classifier or CCT interpolation."] + screened["constraints"]
            entry = "source_port.awb.grey_patch_stats"
        elif operation == "gamma":
            reference = options.get("reference", "srgb")
            kind = {"srgb": "sRGB", "rec709": "Rec. 709", "custom": "custom"}.get(reference)
            if kind is None:
                fail("ispstudio_gamma_reference_unsupported")
            kwargs = {"bit_depth": options.get("bitDepth", 12), "nodes": options.get("lutNodes", 129),
                      "points": [tuple(pair) for pair in options.get("tonePoints", [])]}
            if kind == "custom":
                kwargs["custom"] = options.get("customCurve")
            fit = modules["source_port.gamma"].calibrate(kind, **kwargs)
            lut = [int(value) for value in fit.gamma_curve_lut.tolist()]
            result.update(method="ispstudio_gamma_reference_pchip_tone_curve_lut",
                          values={"lut": lut, "bitDepth": int(fit.gamma_bit_depth), "lutNodes": int(fit.lut_size),
                                  "reference": reference, "tonePoints": [[float(pair[0]), float(pair[1])] for pair in kwargs["points"]]},
                          statistics={"lutLength": len(lut), "lutMin": min(lut), "lutMax": max(lut),
                                      "fullScale": int(2 ** int(fit.gamma_bit_depth) - 1),
                                      "nodeStepNormalized": 1.0 / (int(fit.lut_size) - 1),
                                      "monotonicNonDecreasing": bool(all(b >= a for a, b in zip(lut, lut[1:]))),
                                      "referenceCurveSamples": int(fit.reference_gamma_curve.size),
                                      "toneAnchorCount": int(kwargs["points"].__len__()) + 2})
            result["constraints"] = [
                "Uses the upstream 4096-point reference curve, PCHIP tone curve, MATLAB half-away rounding and 65/129/257-node stride sampling.",
                "Gamma is a tone/encoding choice, not a physically unique calibration; applying it to X5 GC or another ISP requires a matched SDK binding and independent readback."]
            entry = "source_port.gamma.calibrate"
        elif operation == "ccm":
            owner = modules["ccm_exact"]
            dataset = records[0]
            train = [p for p in dataset["patches"] if p["split"] == "train"]
            if len(train) < 18:
                fail("ispstudio_ccm_eighteen_training_patches_required")
            rgb = np.asarray([p["measuredLinearRgb"] for p in train])
            reference = np.asarray([p["referenceRgb"] for p in train])
            if dataset["referenceEncoding"] == "srgb":
                reference = owner.srgb2rgb(reference)
            lab = owner.rgb2lab(reference)
            if np.any(np.hypot(lab[:18, 1], lab[:18, 2]) < 1e-4):
                fail("ispstudio_ccm_chromatic_training_order_required")
            fit = owner.calibrate_ccm(rgb, lab_ref=lab, reference_lab=lab, is_sg=False,
                                      wb_gain=np.ones(3), exposure_gain=1., weights_flat=np.ones(len(train)), max_cycles=3, seed=0)
            if not fit.converged:
                fail("ispstudio_ccm_not_converged")
            matrix = np.asarray(fit.ccm)
            # Source matrix is adapted to the platform's fixed preprocessing
            # stage; WB/exposure are locked, held-out patches never enter fitting.
            errors = {}
            for split in ("train", "heldout"):
                patches = [p for p in dataset["patches"] if p["split"] == split]
                a = np.asarray([p["measuredLinearRgb"] for p in patches]); b = np.asarray([p["referenceRgb"] for p in patches])
                if dataset["referenceEncoding"] == "srgb":
                    b = owner.srgb2rgb(b)
                errors[split + "RmseLinear"] = float(np.sqrt(np.mean((a @ matrix.T - b) ** 2)))
            if not np.all(np.isfinite(matrix)) or any(v > options.get("maxRmse", .05) for v in errors.values()):
                fail("ccm_training_or_heldout_residual_exceeded")
            result.update(method="ispstudio_ccm_source_solver_fixed_wb_exposure_heldout", values=matrix.tolist(),
                          statistics={**screened["statistics"], **errors, "sourceCycles": fit.cycles_used})
            result["constraints"] = ["Source CCM solver uses explicit measured references, fixed unit WB/exposure, train-only fitting and independent held-out RMSE; original default chart workflow equivalence is not claimed."] + screened["constraints"]
            entry = "ccm_exact.calibrate_ccm"
        # Catch a dependency change during computation as well as before it.
        if _load()[1] != source:
            fail("ispstudio_source_changed")
    except (ValueError, TypeError, KeyError, IndexError, FloatingPointError) as error:
        if str(error).startswith("calibration_"):
            raise
        fail("ispstudio_computation_failed")
    return result, {"id": "ispstudio", "adapter": ADAPTER, "sourceSha256": source,
                    "entrypoint": entry, "runtime": "python-numpy-source-port",
                    "scope": "adapted numerical kernels; original whole-application and hardware equivalence unverified"}
