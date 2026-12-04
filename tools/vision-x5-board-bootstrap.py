#!/usr/bin/env python3
"""Bootstrap an official RDKOS 3.5.0+ RDK X5 board for the Vision Pipeline Workshop.

Designed to run directly on a stock official RDKOS 3.5.0 X5 board (offline, no apt
install required), either invoked over SSH by vision-workshop-quickstart.mjs or
manually on the board. Never modifies system SDK packages or vendor drivers.
"""
import argparse
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import pwd
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request


SCHEMA = "rdk.vision-x5-board-bootstrap.v1"
DEFAULT_VP_SENSOR_DIRS = (
    "/app/multimedia_samples/vp_sensors",
    "/app/platform_samples/vp_sensors",
)
DEFAULT_TUNING_CANDIDATES = (
    "/usr/hobot/lib/sensor/imx415_tuning.json",
    "/usr/hobot/bin/imx415_tuning.json",
)
DEFAULT_LIBVPF = "/usr/hobot/lib/libvpf.so.1"
DEFAULT_LIBCAM = "/usr/hobot/lib/libcam.so.1"
DEFAULT_IMX415_DRIVER = "/usr/hobot/lib/sensor/libimx415.so.1.0.0"
DEFAULT_SERVICE_NAME = "rdk-camera-workshop.service"


def load_sibling(name):
    path = Path(__file__).resolve().with_name(name + ".py")
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"sibling_module_missing:{name}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def sha256_file(path):
    file = Path(path)
    if not file.is_file():
        return None
    digest = hashlib.sha256()
    with file.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_aarch64_elf(path):
    file = Path(path)
    if not file.is_file():
        return False
    try:
        header = file.read_bytes()[:20]
    except OSError:
        return False
    if len(header) < 20 or header[:4] != b"\x7fELF" or header[4] != 2 or header[5] not in (1, 2):
        return False
    order = "little" if header[5] == 1 else "big"
    return int.from_bytes(header[18:20], order) == 183


def detect_sdk_version(preflight):
    facts = preflight.get("facts", {})
    sdk = facts.get("sdk", preflight.get("sdk", {}))
    os_version = (
        facts.get("vendorRosPrerequisites", {}).get("rdkosVersion")
        or (sdk.get("releaseFiles") or [{}])[0].get("versionTokens", [None])[0]
        or facts.get("system", {}).get("VERSION_ID")
    )
    packages = {row["name"]: row.get("version") for row in sdk.get("packages", [])}
    mm = packages.get("hobot-multimedia")
    mm_dev = packages.get("hobot-multimedia-dev")
    parts = []
    if os_version:
        parts.append(f"RDKOS {os_version}")
    if mm:
        parts.append(f"multimedia {mm.split('-')[0]}")
    if mm_dev:
        parts.append(f"dev {mm_dev.split('-')[0]}")
    if parts:
        return " / ".join(parts)[:120]
    return "RDKOS 3.5.0-unverified"


def detect_imx415_topology(preflight, explicit_csi="auto", explicit_lanes="auto"):
    """Auto-detect CSI port (0 or 2) and MIPI lane count (2 or 4) from sysfs/DT facts."""
    facts = preflight.get("facts", {})
    dt = facts.get("deviceTree", {})
    i2c = facts.get("i2c", {})
    bound_clients = [c for c in i2c.get("clients", []) if c.get("imx415") and c.get("driver")]
    bound_buses = {c.get("bus") for c in bound_clients if isinstance(c.get("bus"), int)}

    detected_csi = None
    detected_lanes = None
    evidence = []

    # 1. Check vcon connector nodes matching the bound IMX415 I2C bus.
    for node in dt.get("csi", []):
        props = node.get("connectorProperties") or {}
        node_path = (node.get("path") or "").lower()
        bus_vals = props.get("bus") or []
        rx_vals = props.get("rxPhy") or []
        if bound_buses and any(b in bound_buses for b in bus_vals):
            for rx in rx_vals:
                if rx in (0, 2):
                    detected_csi = rx
                    evidence.append(f"vcon_bus_match:{node_path}->csi{rx}")
                    break
            if detected_csi is None:
                m = re.search(r"vcon[@_]?([02])\b", node_path)
                if m:
                    detected_csi = int(m.group(1))
                    evidence.append(f"vcon_path_match:{node_path}->csi{detected_csi}")
        for ep in node.get("endpoints", []):
            dl = ep.get("dataLanes") or []
            if len(dl) in (2, 4) and detected_lanes is None and (detected_csi is not None or f"csi{detected_csi}" in node_path):
                detected_lanes = len(dl)
                evidence.append(f"csi_endpoint_lanes:{len(dl)}")

    # 2. Check IMX415 sensor DT nodes for explicit data-lanes and csi/vcon hints.
    for sensor in dt.get("sensors", []):
        status = (sensor.get("status") or "okay").lower()
        if status == "disabled":
            continue
        spath = (sensor.get("path") or "").lower()
        for ep in sensor.get("endpoints", []):
            dl = ep.get("dataLanes") or []
            if len(dl) in (2, 4):
                detected_lanes = len(dl)
                evidence.append(f"sensor_endpoint_lanes:{len(dl)}")
                break
        if detected_csi is None:
            m = re.search(r"(?:csi|mipi|vcon)[@_ -]?([02])\b", spath)
            if m:
                detected_csi = int(m.group(1))
                evidence.append(f"sensor_path_hint:{spath}->csi{detected_csi}")

    # 3. Fallback heuristic from RDK X5 standard I2C-to-CSI mapping if DT lacked vcon properties.
    if detected_csi is None and len(bound_buses) == 1:
        bus = next(iter(bound_buses))
        if bus == 0:
            detected_csi = 0
            evidence.append("i2c_bus0_hint->csi0")
        elif bus in (2, 4):
            detected_csi = 2
            evidence.append(f"i2c_bus{bus}_hint->csi2")

    csi_port = int(explicit_csi) if str(explicit_csi) in ("0", "2") else (detected_csi if detected_csi in (0, 2) else 2)
    lanes = int(explicit_lanes) if str(explicit_lanes) in ("2", "4") else (detected_lanes if detected_lanes in (2, 4) else 4)
    source = (
        "explicit"
        if str(explicit_csi) != "auto" and str(explicit_lanes) != "auto"
        else ("auto-detected" if evidence else "default-fallback")
    )
    return {
        "csiPort": csi_port,
        "lanes": lanes,
        "source": source,
        "evidence": evidence,
    }


def check_preflight_compatibility(preflight, allow_unconnected=False):
    errors = []
    warnings = []
    sdk = preflight.get("facts", {}).get("sdk", preflight.get("sdk", {}))
    checks = {row["name"]: row for row in preflight.get("checks", [])}
    compat = sdk.get("nativeAdapterCompatibility", {})
    if compat.get("status") == "incompatible":
        errors.append({
            "code": "unsupported_sdk_upgrade_to_rdkos_3_5_0",
            "message": "当前板端 SDK 头文件缺少新版 CPROC/EE/2DNR/3DNR 接口（常见于 RDKOS 3.1.1），请升级烧录官方 RDKOS 3.5.0 镜像。",
        })
    if not checks.get("native_sdk_files", {}).get("passed"):
        errors.append({
            "code": "native_sdk_libraries_missing",
            "message": "板端未检测到 AArch64 多媒体 SDK 动态库（libvpf/libcam/libhbmem），请确认烧录的是官方 RDKOS 3.5.0 X5 镜像。",
        })
    if not checks.get("imx415_driver_registered", {}).get("passed"):
        entry = {
            "code": "imx415_not_detected",
            "message": "未在内核 I2C 设备中发现已绑定驱动的 IMX415，请断电检查 MIPI 排线朝向与 CSI 接口连接。",
        }
        if allow_unconnected:
            warnings.append(entry)
        else:
            errors.append(entry)
    elif not checks.get("imx415_expected_i2c_address", {}).get("passed"):
        warnings.append({
            "code": "imx415_unexpected_i2c_address",
            "message": "已发现 IMX415 但 I2C 地址不是默认的 0x1a，请核对模组与设备树。",
        })
    return errors, warnings


def check_bpu_python_runtime():
    modules = {}
    for name in ("cv2", "numpy", "hbm_runtime"):
        modules[name] = importlib.util.find_spec(name) is not None
    return {"ready": all(modules.values()), "modules": modules}


def resolve_vp_sensor_dir(explicit=None, root="/"):
    candidates = [explicit] if explicit else list(DEFAULT_VP_SENSOR_DIRS)
    root_path = Path(root)
    for item in candidates:
        if not item:
            continue
        physical = root_path / item.lstrip("/") if root != "/" else Path(item)
        if (physical / "vp_sensors.h").is_file() and (physical / "imx415" / "linear_3840x2160_raw10_30fps_4lane.c").is_file():
            return str(Path(item))
    return None


def probe_native_library_abi(library_path):
    try:
        lib = ctypes.CDLL(str(library_path))
        lib.x5w_abi_version.restype = ctypes.c_uint32
        abi = int(lib.x5w_abi_version())
        has_receiver_policy = hasattr(lib, "x5w_open_with_receiver_policy")
        return abi == 2, abi, has_receiver_policy, None
    except (OSError, AttributeError) as exc:
        return False, None, False, str(exc)


def ensure_native_libraries(install_dir, rebuild=False, vp_sensor_dir=None, dry_run=False):
    install_path = Path(install_dir)
    native_so = install_path / "libvision_x5_native.so"
    gpio_shim = install_path / "libvision_x5_gpio_permission_wait.so"
    native_src = install_path / "vision-x5-native"

    if not rebuild and is_aarch64_elf(native_so):
        if dry_run:
            return {
                "source": "precompiled",
                "nativeLibrary": str(native_so),
                "gpioShim": str(gpio_shim) if is_aarch64_elf(gpio_shim) else None,
                "hasReceiverPolicy": True,
            }
        ok, abi, has_receiver_policy, error = probe_native_library_abi(native_so)
        if ok:
            return {
                "source": "precompiled",
                "abi": abi,
                "nativeLibrary": str(native_so),
                "gpioShim": str(gpio_shim) if is_aarch64_elf(gpio_shim) else None,
                "hasReceiverPolicy": has_receiver_policy,
            }
        # Precompiled binary failed to load against this image; fall back to local build.
        rebuild_reason = f"precompiled_load_failed:{error}"
    else:
        rebuild_reason = "rebuild_requested" if rebuild else "precompiled_missing"

    if dry_run:
        return {
            "source": "build_required",
            "reason": rebuild_reason,
            "nativeLibrary": str(native_so),
            "gpioShim": str(gpio_shim),
            "vpSensorDir": resolve_vp_sensor_dir(vp_sensor_dir),
            "hasReceiverPolicy": True,
        }

    if not (native_src / "Makefile").is_file():
        raise RuntimeError(f"native_source_missing_for_build:{rebuild_reason}")
    vp_dir = resolve_vp_sensor_dir(vp_sensor_dir)
    if not vp_dir:
        raise RuntimeError("vp_sensor_dir_not_found")
    if shutil.which("make") is None or (shutil.which("cc") is None and shutil.which("gcc") is None):
        raise RuntimeError("native_build_toolchain_missing")

    command = [
        "make", "-C", str(native_src), "all",
        f"VP_SENSOR_DIR={vp_dir}",
        "SDK_INCLUDE=/usr/include",
        "SDK_LIBDIR=/usr/hobot/lib",
    ]
    completed = subprocess.run(command, capture_output=True, text=True, timeout=180)
    if completed.returncode != 0:
        tail = (completed.stderr or completed.stdout or "")[-600:]
        raise RuntimeError(f"native_build_failed:{tail}")

    built_native = native_src / "build" / "libvision_x5_native.so"
    built_shim = native_src / "build" / "libvision_x5_gpio_permission_wait.so"
    if not built_native.is_file():
        raise RuntimeError("native_build_artifact_missing")
    shutil.copy2(built_native, native_so)
    os.chmod(native_so, 0o755)
    copied_shim = None
    if built_shim.is_file():
        shutil.copy2(built_shim, gpio_shim)
        os.chmod(gpio_shim, 0o755)
        copied_shim = str(gpio_shim)
    ok, abi, has_receiver_policy, error = probe_native_library_abi(native_so)
    if not ok:
        raise RuntimeError(f"built_native_abi_invalid:{error}")
    return {
        "source": "compiled",
        "reason": rebuild_reason,
        "abi": abi,
        "vpSensorDir": vp_dir,
        "nativeLibrary": str(native_so),
        "gpioShim": copied_shim,
        "hasReceiverPolicy": has_receiver_policy,
    }


def build_camera_config(
    *,
    token,
    sdk_version,
    lanes,
    csi_port,
    port,
    native_library,
    state_dir,
    root="/",
    gpio_shim=None,
    enable_gpio_wait=True,
    has_receiver_policy=True,
    camera_mode=None,
):
    if lanes not in (2, 4):
        raise ValueError("invalid_lanes")
    if csi_port not in (0, 2):
        raise ValueError("invalid_csi_port")
    sensor_config = f"imx415-30fps-{lanes}lane"
    resolved_mode = camera_mode or f"3840x2160-linear-RAW10-30fps-{lanes}lane"
    root_path = Path(root)

    def path_in_root(logical):
        return root_path / logical.lstrip("/") if root != "/" else Path(logical)

    config = {
        "token": token,
        "board": "RDK X5",
        "sensorModel": "IMX415",
        "sensorVendor": "Sony",
        "sdkVersion": sdk_version,
        "cameraInterface": "MIPI CSI-2",
        "cameraMode": resolved_mode,
        "sensorConfig": sensor_config,
        "csiPort": csi_port,
        "nativeLibrary": str(native_library),
        "port": port,
        "stateDir": str(state_dir),
        "colorMatrix": "bt709",
        "colorRange": "limited",
        "blackLevel": 0,
        "whiteLevel": 1023,
        "discardFrames": 5,
        "ispFieldPolicies": {
            "gamma.auto_attr.curve": {
                "min": 0,
                "max": 1023,
                "evidenceRef": "X5 IMX415 classroom Gamma AUTO table policy (bootstrap)",
            },
            "gamma.manual_attr.curve": {
                "min": 0,
                "max": 1023,
                "evidenceRef": "X5 IMX415 classroom Gamma MANUAL table policy (bootstrap)",
            },
        },
        "gammaBandTransform": {
            "lower": 160,
            "upper": 552,
            "maxStrength": 0.9,
            "step": 0.05,
            "evidenceRef": "X5 IMX415 classroom bounded Gamma transform policy (bootstrap)",
        },
    }

    for candidate in DEFAULT_TUNING_CANDIDATES:
        if path_in_root(candidate).is_file():
            config["effectLibrary"] = candidate
            break

    # Enable host-2 4-lane GPIO351 udev race protection automatically when all
    # hash-bound binaries are present on this official RDKOS 3.5.0 image.
    if enable_gpio_wait and has_receiver_policy and lanes == 4 and csi_port == 2 and gpio_shim:
        driver_sha = sha256_file(path_in_root(DEFAULT_IMX415_DRIVER))
        libcam_sha = sha256_file(path_in_root(DEFAULT_LIBCAM))
        shim_sha = sha256_file(gpio_shim)
        if driver_sha and libcam_sha and shim_sha:
            config["receiverCompatibility"] = {
                "kind": "imx415-host2-stop-check-v1",
                "sdkVersion": sdk_version,
                "cameraMode": resolved_mode,
                "sensorConfig": sensor_config,
                "csiPort": csi_port,
                "driverSha256": driver_sha,
                "evidenceRef": "Official RDKOS 3.5.0 X5 IMX415 host-2 4-lane receiver compatibility (bootstrap)",
            }
            config["gpioPermissionWait"] = {
                "kind": "imx415-host2-gpio351-3000ms-v1",
                "sdkVersion": sdk_version,
                "cameraMode": resolved_mode,
                "sensorConfig": sensor_config,
                "csiPort": csi_port,
                "libcamSha256": libcam_sha,
                "shimSha256": shim_sha,
                "evidenceRef": "Official RDKOS 3.5.0 non-root GPIO351 permission wait (bootstrap)",
            }

    return config


def write_private_json(path, payload, uid=None, gid=None):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(target.suffix + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        if uid is not None and gid is not None and os.geteuid() == 0:
            os.chown(temporary, uid, gid)
        os.chmod(temporary, 0o600)
        temporary.replace(target)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def fetch_capabilities(port, token, timeout_sec=12.0):
    deadline = time.monotonic() + timeout_sec
    last_error = "capabilities_unreachable"
    url = f"http://127.0.0.1:{port}/capabilities"
    while time.monotonic() < deadline:
        request = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                data = json.loads(response.read().decode("utf-8"))
                if response.status == 200 and data.get("ok") is True:
                    return data
                last_error = f"unexpected_capabilities_status:{response.status}"
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
            last_error = str(exc)
        time.sleep(0.25)
    raise RuntimeError(f"camera_daemon_capabilities_failed:{last_error}")


def check_pending_recovery(state_dir, reset_state=False):
    journal = Path(state_dir) / "isp-write.json"
    if not journal.is_file():
        return
    try:
        state = json.loads(journal.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        if reset_state:
            journal.unlink(missing_ok=True)
            return
        raise RuntimeError("existing_isp_journal_unreadable")
    if state.get("cleanupRequired") or state.get("outcome") in ("pending", "unconfirmed", "confirmed"):
        if not reset_state:
            raise RuntimeError("previous_camera_recovery_required")
        journal.unlink(missing_ok=True)


def run_privileged(command):
    if os.geteuid() == 0:
        return subprocess.run(command, capture_output=True, text=True, check=False)
    return subprocess.run(["sudo", "-n", *command], capture_output=True, text=True, check=False)


def can_use_systemd():
    if shutil.which("systemctl") is None or not Path("/run/systemd/system").is_dir():
        return False
    probe = run_privileged(["systemctl", "show-environment"])
    return probe.returncode == 0


def start_camera_daemon(*, install_dir, config_path, state_dir, camera_user, service_mode, service_name, port, token):
    camera_script = str(Path(install_dir) / "vision-x5-camera.py")
    if service_mode == "auto":
        service_mode = "systemd" if can_use_systemd() else "user-process"

    if service_mode == "systemd":
        systemd_tool = load_sibling("vision-camera-systemd")
        unit_text = systemd_tool.render_unit(camera_user, camera_script, str(config_path), "/usr/bin/python3")
        unit_file = Path("/etc/systemd/system") / service_name
        tmp_unit = Path(state_dir) / (service_name + ".tmp")
        tmp_unit.write_text(unit_text, encoding="utf-8")
        try:
            install = run_privileged(["install", "-m", "0644", "-o", "root", "-g", "root", str(tmp_unit), str(unit_file)])
            if install.returncode != 0:
                raise RuntimeError(f"systemd_unit_install_failed:{install.stderr.strip()}")
        finally:
            tmp_unit.unlink(missing_ok=True)
        for op in (["systemctl", "daemon-reload"], ["systemctl", "enable", service_name], ["systemctl", "restart", service_name]):
            res = run_privileged(op)
            if res.returncode != 0:
                raise RuntimeError(f"systemd_{op[1]}_failed:{res.stderr.strip()}")
        active = run_privileged(["systemctl", "is-active", service_name])
        if active.returncode != 0:
            raise RuntimeError(f"systemd_service_inactive:{active.stdout.strip() or active.stderr.strip()}")
        capabilities = fetch_capabilities(port, token)
        return {"mode": "systemd", "serviceName": service_name, "capabilities": capabilities}

    # Lightweight user-process mode (no root/systemd required).
    pid_file = Path(state_dir) / "daemon.pid"
    if pid_file.is_file():
        try:
            old_pid = int(pid_file.read_text(encoding="utf-8").strip())
            os.kill(old_pid, 15)
            time.sleep(0.6)
        except (ValueError, ProcessLookupError, PermissionError):
            pass
    log_path = Path(state_dir) / "daemon.log"
    with log_path.open("ab") as log_handle:
        proc = subprocess.Popen(
            [sys.executable, camera_script, "--config", str(config_path)],
            stdin=subprocess.DEVNULL,
            stdout=log_handle,
            stderr=log_handle,
            start_new_session=True,
        )
    pid_file.write_text(str(proc.pid) + "\n", encoding="utf-8")
    os.chmod(pid_file, 0o600)
    try:
        capabilities = fetch_capabilities(port, token)
    except Exception:
        if proc.poll() is None:
            proc.terminate()
        raise
    return {"mode": "user-process", "pid": proc.pid, "logFile": str(log_path), "capabilities": capabilities}


def configure_course_detection(*, install_dir, camera_config_path, camera_user, ssh_user, service_name, service_mode, dry_run=False):
    install_path = Path(install_dir)
    course_dir = install_path / "course"
    model_path = course_dir / "preset-model.bin"
    profile_path = course_dir / "model-profile.json"
    static_image = course_dir / "course-static.jpg"
    model_zoo = course_dir / "model-zoo"
    runner = install_path / "x5-course-detect.py"
    bridge = install_path / "x5-station-bridge.py"
    camera_module = install_path / "vision-x5-camera.py"

    required = [model_path, profile_path, static_image, model_zoo / "ultralytics_yolo_det.py", runner, bridge, camera_module]
    missing = [str(item.relative_to(install_path)) for item in required if not item.exists()]
    if missing:
        return {"ready": False, "reason": "course_assets_incomplete", "missing": missing}

    model_sha = sha256_file(model_path)
    profile = json.loads(profile_path.read_text(encoding="utf-8"))
    if profile.get("sha256") != model_sha:
        return {"ready": False, "reason": "preset_model_sha256_mismatch", "expected": profile.get("sha256"), "actual": model_sha}

    run_root = install_path / "private" / "course-runs"
    board_config_path = install_path / "private" / "board-preset-config.json"
    board_config = {
        "model": str(model_path),
        "profile": str(profile_path),
        "staticImage": str(static_image),
        "modelZoo": str(model_zoo),
        "cameraModule": str(camera_module),
        "cameraConfig": str(camera_config_path),
        "runner": str(runner),
        "runRoot": str(run_root),
        "cameraService": service_name,
        "cameraUser": camera_user,
        "seconds": 25,
    }

    if not dry_run:
        if service_mode != "systemd":
            return {"ready": False, "reason": "bpu_detection_requires_systemd"}
        if ssh_user != "root":
            current_account = pwd.getpwuid(os.geteuid()).pw_name
            if current_account != ssh_user or shutil.which("sudo") is None:
                return {"ready": False, "reason": "bpu_detection_sudo_unavailable"}
            check = subprocess.run(
                ["sudo", "-n", "-l", "--", "/usr/bin/python3", str(bridge), "board",
                 "--config", str(board_config_path), "--run-id", "00000000-0000-0000-0000-000000000000",
                 "--model-hash", model_sha, "--comparison"],
                capture_output=True, check=False,
            )
            if check.returncode != 0:
                return {"ready": False, "reason": "bpu_detection_sudo_unavailable"}
        run_root.mkdir(parents=True, exist_ok=True)
        os.chmod(run_root, 0o700)
        try:
            pw = pwd.getpwnam(camera_user)
            if os.geteuid() == 0:
                os.chown(run_root, pw.pw_uid, pw.pw_gid)
            write_private_json(board_config_path, board_config, pw.pw_uid, pw.pw_gid)
        except KeyError:
            write_private_json(board_config_path, board_config)

    return {
        "ready": True,
        "presetModelSha256": model_sha,
        "boardBridge": str(bridge),
        "boardConfig": str(board_config_path),
        "runRoot": str(run_root),
        "useSudo": service_mode == "systemd" and ssh_user != "root",
    }


def read_token_from_stdin():
    if sys.stdin.isatty():
        return None
    raw = sys.stdin.read(65536).strip()
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict) and isinstance(parsed.get("token"), str):
            return parsed["token"].strip()
    except json.JSONDecodeError:
        pass
    return raw


def run_bootstrap(args):
    install_dir = Path(args.install_dir).resolve()
    private_dir = install_dir / "private"
    state_dir = private_dir / "camera-state"
    config_path = private_dir / "x5-camera.json"

    preflight_mod = load_sibling("vision-x5-preflight")
    preflight = preflight_mod.collect_preflight(args.root)
    errors, warnings = check_preflight_compatibility(preflight, allow_unconnected=args.allow_unconnected_camera)
    bpu_runtime = check_bpu_python_runtime()
    if not bpu_runtime["ready"]:
        warnings.append({
            "code": "bpu_python_runtime_incomplete",
            "message": "板端 Python 缺少部分 BPU 推理依赖（cv2/numpy/hbm_runtime），拍照与 ISP 调参不受影响，但 BPU 检测需补齐依赖。",
            "modules": bpu_runtime["modules"],
        })

    if not args.plan_only and args.root == "/" and platform.machine() != "aarch64":
        errors.append({
            "code": "x5_aarch64_runtime_required",
            "message": f"当前机器架构为 {platform.machine()}，必须在 RDK X5 (aarch64) 板端运行。",
        })

    if errors:
        return 2, {
            "schema": SCHEMA,
            "ok": False,
            "stage": "preflight",
            "errors": errors,
            "warnings": warnings,
            "sdkVersion": detect_sdk_version(preflight),
            "bpuRuntime": bpu_runtime,
        }

    sdk_version = args.sdk_version or detect_sdk_version(preflight)
    topology = detect_imx415_topology(preflight, explicit_csi=args.csi_port, explicit_lanes=args.lanes)
    resolved_csi = topology["csiPort"]
    resolved_lanes = topology["lanes"]
    token = read_token_from_stdin() if args.token_stdin else None
    if not token and config_path.is_file() and not args.rotate_token:
        try:
            existing = json.loads(config_path.read_text(encoding="utf-8"))
            if isinstance(existing.get("token"), str) and len(existing["token"]) >= 24:
                token = existing["token"]
        except (OSError, json.JSONDecodeError):
            pass
    if not token:
        token = secrets.token_hex(24)

    native_info = ensure_native_libraries(
        install_dir,
        rebuild=args.rebuild_native,
        vp_sensor_dir=args.vp_sensor_dir,
        dry_run=args.plan_only,
    )

    camera_config = build_camera_config(
        token=token,
        sdk_version=sdk_version,
        lanes=resolved_lanes,
        csi_port=resolved_csi,
        port=args.port,
        native_library=native_info["nativeLibrary"],
        state_dir=state_dir,
        root=args.root,
        gpio_shim=native_info.get("gpioShim"),
        enable_gpio_wait=not args.no_gpio_wait,
        has_receiver_policy=native_info.get("hasReceiverPolicy", False),
        camera_mode=args.camera_mode,
    )

    camera_mod = load_sibling("vision-x5-camera")
    camera_mod.validate_config(camera_config)

    if args.plan_only:
        detection = configure_course_detection(
            install_dir=install_dir,
            camera_config_path=config_path,
            camera_user=args.camera_user,
            ssh_user=args.ssh_user,
            service_name=args.service_name,
            service_mode=args.service_mode,
            dry_run=True,
        )
        redacted_config = {k: ("<redacted>" if k == "token" else v) for k, v in camera_config.items()}
        return 0, {
            "schema": SCHEMA,
            "ok": True,
            "stage": "plan_only",
            "sdkVersion": sdk_version,
            "topology": topology,
            "warnings": warnings,
            "bpuRuntime": bpu_runtime,
            "native": native_info,
            "cameraConfig": redacted_config,
            "detection": detection,
        }

    private_dir.mkdir(parents=True, exist_ok=True)
    state_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(private_dir, 0o700)
    os.chmod(state_dir, 0o700)
    check_pending_recovery(state_dir, reset_state=args.reset_state)

    uid = gid = None
    try:
        pw = pwd.getpwnam(args.camera_user)
        uid, gid = pw.pw_uid, pw.pw_gid
        if os.geteuid() == 0:
            os.chown(private_dir, uid, gid)
            os.chown(state_dir, uid, gid)
    except KeyError:
        pass

    write_private_json(config_path, camera_config, uid, gid)
    daemon = start_camera_daemon(
        install_dir=install_dir,
        config_path=config_path,
        state_dir=state_dir,
        camera_user=args.camera_user,
        service_mode=args.service_mode,
        service_name=args.service_name,
        port=args.port,
        token=token,
    )
    detection = configure_course_detection(
        install_dir=install_dir,
        camera_config_path=config_path,
        camera_user=args.camera_user,
        ssh_user=args.ssh_user,
        service_name=args.service_name,
        service_mode=daemon["mode"],
        dry_run=False,
    )
    return 0, {
        "schema": SCHEMA,
        "ok": True,
        "stage": "ready",
        "installDir": str(install_dir),
        "configPath": str(config_path),
        "stateDir": str(state_dir),
        "port": args.port,
        "sdkVersion": sdk_version,
        "cameraMode": camera_config["cameraMode"],
        "sensorConfig": camera_config["sensorConfig"],
        "csiPort": camera_config["csiPort"],
        "topology": topology,
        "native": native_info,
        "daemon": {k: v for k, v in daemon.items() if k != "capabilities"},
        "capabilities": daemon["capabilities"],
        "bpuRuntime": bpu_runtime,
        "detection": detection,
        "warnings": warnings,
    }


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install-dir", default=str(Path(__file__).resolve().parent))
    parser.add_argument("--root", default="/", help="Inspect a sysroot fixture instead of / (for --plan-only testing).")
    parser.add_argument("--lanes", choices=("auto", "2", "4"), default="auto")
    parser.add_argument("--csi-port", choices=("auto", "0", "2"), default="auto")
    parser.add_argument("--port", type=int, default=3217)
    parser.add_argument("--sdk-version", default=None)
    parser.add_argument("--camera-mode", default=None)
    parser.add_argument("--camera-user", default=os.environ.get("SUDO_USER") or os.environ.get("USER") or "sunrise")
    parser.add_argument("--ssh-user", default=os.environ.get("SUDO_USER") or os.environ.get("USER") or "sunrise")
    parser.add_argument("--service-mode", choices=("auto", "systemd", "user-process"), default="auto")
    parser.add_argument("--service-name", default=DEFAULT_SERVICE_NAME)
    parser.add_argument("--vp-sensor-dir", default=None)
    parser.add_argument("--rebuild-native", action="store_true")
    parser.add_argument("--no-gpio-wait", action="store_true")
    parser.add_argument("--token-stdin", action="store_true", help="Read private loopback token from stdin.")
    parser.add_argument("--rotate-token", action="store_true")
    parser.add_argument("--reset-state", action="store_true")
    parser.add_argument("--allow-unconnected-camera", action="store_true")
    parser.add_argument("--plan-only", action="store_true")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    try:
        code, receipt = run_bootstrap(args)
    except Exception as exc:
        code = 1
        receipt = {"schema": SCHEMA, "ok": False, "stage": "error", "error": str(exc)}
    sys.stdout.write(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
