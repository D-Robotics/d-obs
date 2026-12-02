"""Run the pinned isp-calibration-tool floating LSC mesh on four Bayer planes."""
from contextlib import contextmanager
import hashlib
import importlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile


ENGINE = "ispcal-lsc"
ADAPTER = "rdk.ispcal-lsc.v1"
COMMIT = "889d1a02e8a4eaca16b4df44cc54b24ab7a100f0"
GEOMETRY = "source edge-extrapolated nodes over plane extent; not cell centers"


@contextmanager
def source():
    repository = Path(os.environ.get("RDK_VISION_ISPCAL_REPOSITORY", ""))
    if not repository.is_absolute() or not repository.is_dir():
        raise ValueError("ispcal_lsc_unavailable")
    if any(name == "ispcal" or name.startswith("ispcal.") for name in sys.modules):
        raise ValueError("ispcal_lsc_unavailable")
    snapshot = subprocess.run(
        ["git", "-C", str(repository), "archive", "--format=tar", COMMIT, "ispcal"],
        check=True, capture_output=True, timeout=10).stdout
    digest = hashlib.sha256(COMMIT.encode() + b"\0" + snapshot + b"\0" + Path(__file__).read_bytes()).hexdigest()
    with tempfile.TemporaryDirectory(prefix="rdk-ispcal-lsc-") as directory:
        root = Path(directory)
        with tarfile.open(fileobj=io.BytesIO(snapshot), mode="r:") as archive:
            for member in archive:
                name = Path(member.name)
                if name.is_absolute() or not name.parts or name.parts[0] != "ispcal" or ".." in name.parts:
                    raise ValueError("ispcal_lsc_unavailable")
                dest = root / name
                if member.isdir():
                    dest.mkdir(parents=True, exist_ok=True)
                elif member.isfile():
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with archive.extractfile(member) as data:
                        dest.write_bytes(data.read())
                else:
                    raise ValueError("ispcal_lsc_unavailable")
        sys.path.insert(0, str(root))
        try:
            kernel = importlib.import_module("ispcal.modules.shading")
            if Path(kernel.__file__).resolve() != root.resolve() / "ispcal/modules/shading.py":
                raise ValueError("ispcal_lsc_unavailable")
            yield kernel, digest
        finally:
            sys.path.remove(str(root))
            for name in tuple(sys.modules):
                if name == "ispcal" or name.startswith("ispcal."):
                    del sys.modules[name]


SOURCE_ERRORS = (ImportError, OSError, ValueError, subprocess.SubprocessError, tarfile.TarError)


def availability():
    try:
        with source() as (_, digest):
            return {"id": ENGINE, "available": True, "adapter": ADAPTER, "sourceSha256": digest,
                    "sourceCommit": COMMIT, "operations": ["lsc"]}
    except SOURCE_ERRORS:
        return {"id": ENGINE, "available": False, "error": "calibration_ispcal_lsc_unavailable",
                "operations": ["lsc"]}


def execute(records, options, screened, expected_source, planes, fail):
    import numpy as np

    rows, cols = screened["grid"]["rows"], screened["grid"]["cols"]
    if min(rows, cols) < 6:
        fail("ispcal_lsc_mesh_minimum_six_nodes")
    try:
        with source() as (kernel, digest):
            if digest != expected_source:
                return None, None
            maps = {channel: [] for channel in screened["blackLevels"]}
            for record in records:
                for channel, plane in planes(record).items():
                    signal = np.maximum(plane - screened["blackLevels"][channel], 0.0)
                    means = kernel._block_means(signal, rows, cols)
                    peak = np.nanmax(means)
                    gains = kernel._edge_extrapolate(peak / np.maximum(means, 1e-12))
                    maps[channel].append(np.maximum(gains, 1.0))
    except SOURCE_ERRORS:
        fail("ispcal_lsc_unavailable")
    values = {}
    for channel, frames in maps.items():
        stack = np.stack(frames)
        gain = np.median(stack, axis=0)
        if not np.all(np.isfinite(gain)) or np.any(gain > options.get("maxGain", 8)):
            fail("flat_field_gain_limit")
        if np.any(np.ptp(stack, axis=0) / gain > options.get("maxFrameRelativeSpread", .08)):
            fail("flat_field_temporally_unstable")
        values[channel] = gain.tolist()
    result = dict(screened, method="ispcal_mesh_kernel_per_bayer_plane_multiframe_median", values=values,
                  grid={"rows": rows, "cols": cols,
                        "xCentersNormalized": np.linspace(0, 1, cols).tolist(),
                        "yCentersNormalized": np.linspace(0, 1, rows).tolist(), "geometry": GEOMETRY})
    result["screeningCellSignalCodes"] = result.pop("cellSignalCodes")
    result["constraints"] = [
        "Pinned source block means and edge extrapolation are applied independently to R, Gr, Gb and B.",
        "The SDK-neutral floating node grid requires a matched device geometry and quantization profile.",
        screened["constraints"][-1],
    ]
    return result, {"id": ENGINE, "adapter": ADAPTER, "sourceSha256": digest, "sourceCommit": COMMIT,
                    "entrypoint": "ispcal.modules.shading._block_means+_edge_extrapolate",
                    "runtime": "python-numpy", "scope": "four Bayer planes; single measured illuminant"}
