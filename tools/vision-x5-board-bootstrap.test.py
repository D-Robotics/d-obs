#!/usr/bin/env python3
"""Unit tests for vision-x5-board-bootstrap.py and x5-station-bridge.py extensions."""
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

TOOLS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TOOLS_DIR.parent


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def fake_aarch64_elf(payload=b"fixture"):
    # Minimal 64-bit little-endian AArch64 (machine=183) ELF header
    header = bytearray(64)
    header[0:4] = b"\x7fELF"
    header[4] = 2  # 64-bit
    header[5] = 1  # little-endian
    struct.pack_into("<H", header, 18, 183)  # EM_AARCH64
    return bytes(header) + payload


def create_sysroot_fixture(base: Path, *, compatible_sdk=True, with_imx415=True):
    (base / "etc").mkdir(parents=True, exist_ok=True)
    (base / "etc" / "os-release").write_text('PRETTY_NAME="Ubuntu 22.04.5 LTS"\nVERSION_ID="22.04"\n', encoding="utf-8")
    (base / "etc" / "hobot-release").write_text("RDK X5 3.5.0\n", encoding="utf-8")

    dpkg_dir = base / "var" / "lib" / "dpkg"
    dpkg_dir.mkdir(parents=True, exist_ok=True)
    mm_ver = "3.0.5-20250401" if compatible_sdk else "3.0.2-20250110"
    dev_ver = "3.0.4-20250401" if compatible_sdk else "3.0.2-20250110"
    (dpkg_dir / "status").write_text(
        f"Package: hobot-multimedia\nStatus: install ok installed\nArchitecture: arm64\nVersion: {mm_ver}\n\n"
        f"Package: hobot-multimedia-dev\nStatus: install ok installed\nArchitecture: arm64\nVersion: {dev_ver}\n\n",
        encoding="utf-8",
    )

    inc = base / "usr" / "include"
    inc.mkdir(parents=True, exist_ok=True)
    if compatible_sdk:
        apis = "\n".join(
            f"int hbn_isp_{action}_{family}_attr(int a, void *b);"
            for family in ("cproc", "ee", "2dnr", "3dnr")
            for action in ("get", "set")
        )
    else:
        apis = "int hbn_isp_get_exposure_attr(int a, void *b);\n"
    (inc / "hbn_isp_api.h").write_text(apis + "\n", encoding="utf-8")

    hobot_lib = base / "usr" / "hobot" / "lib"
    sensor_dir = hobot_lib / "sensor"
    sensor_dir.mkdir(parents=True, exist_ok=True)
    (hobot_lib / "libvpf.so.1").write_bytes(fake_aarch64_elf(b"libvpf"))
    (hobot_lib / "libcam.so.1").write_bytes(fake_aarch64_elf(b"libcam"))
    (hobot_lib / "libhbmem.so.1").write_bytes(fake_aarch64_elf(b"libhbmem"))
    (sensor_dir / "libimx415.so.1.0.0").write_bytes(fake_aarch64_elf(b"imx415"))
    (sensor_dir / "imx415_tuning.json").write_text('{"sensor":"imx415"}\n', encoding="utf-8")

    if with_imx415:
        dev = base / "sys" / "bus" / "i2c" / "devices" / "4-001a"
        (dev / "driver").mkdir(parents=True, exist_ok=True)
        (dev / "of_node").mkdir(parents=True, exist_ok=True)
        (dev / "name").write_text("imx415\n", encoding="utf-8")
        (dev / "of_node" / "compatible").write_bytes(b"sony,imx415\x00")


class BoardBootstrapTests(unittest.TestCase):
    def setUp(self):
        self.bootstrap = load_module("vision_x5_board_bootstrap", TOOLS_DIR / "vision-x5-board-bootstrap.py")
        self.camera = load_module("vision_x5_camera", TOOLS_DIR / "vision-x5-camera.py")

    def test_plan_only_on_official_rdkos_3_5_0_fixture_produces_valid_camera_and_detection_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sysroot"
            install = Path(tmp) / "install"
            install.mkdir(parents=True)
            create_sysroot_fixture(root, compatible_sdk=True, with_imx415=True)

            # Stage precompiled aarch64 native libraries and preset course model
            (install / "libvision_x5_native.so").write_bytes(fake_aarch64_elf(b"native"))
            (install / "libvision_x5_gpio_permission_wait.so").write_bytes(fake_aarch64_elf(b"shim"))
            (install / "vision-x5-camera.py").write_text("# stub\n", encoding="utf-8")
            (install / "x5-course-detect.py").write_text("# stub\n", encoding="utf-8")
            (install / "x5-station-bridge.py").write_text("# stub\n", encoding="utf-8")
            course = install / "course"
            (course / "model-zoo").mkdir(parents=True)
            model_bytes = b"fake-x5-int8-bin"
            (course / "preset-model.bin").write_bytes(model_bytes)
            model_sha = hashlib.sha256(model_bytes).hexdigest()
            (course / "model-profile.json").write_text(json.dumps({"sha256": model_sha}), encoding="utf-8")
            (course / "course-static.jpg").write_bytes(b"\xff\xd8\xff\xd9")
            (course / "model-zoo" / "ultralytics_yolo_det.py").write_text("# stub\n", encoding="utf-8")

            secret_token = "fixture-secret-token-0123456789abcdef"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(TOOLS_DIR / "vision-x5-board-bootstrap.py"),
                    "--install-dir", str(install),
                    "--root", str(root),
                    "--lanes", "4",
                    "--csi-port", "2",
                    "--camera-user", "sunrise",
                    "--ssh-user", "sunrise",
                    "--service-mode", "systemd",
                    "--token-stdin",
                    "--plan-only",
                ],
                input=json.dumps({"token": secret_token}),
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            self.assertNotIn(secret_token, proc.stdout)
            receipt = json.loads(proc.stdout)
            self.assertTrue(receipt["ok"])
            self.assertEqual(receipt["stage"], "plan_only")
            self.assertIn("3.0.5", receipt["sdkVersion"])
            self.assertEqual(receipt["native"]["source"], "precompiled")
            self.assertTrue(receipt["detection"]["ready"])
            self.assertEqual(receipt["detection"]["presetModelSha256"], model_sha)
            self.assertTrue(receipt["detection"]["useSudo"])

            # Verify camera config passes strict vision-x5-camera.validate_config
            config = dict(receipt["cameraConfig"])
            config["token"] = secret_token
            self.camera.validate_config(config)
            self.assertEqual(config["sensorConfig"], "imx415-30fps-4lane")
            self.assertEqual(config["csiPort"], 2)
            self.assertEqual(config["effectLibrary"], "/usr/hobot/lib/sensor/imx415_tuning.json")
            self.assertIn("gpioPermissionWait", config)
            self.assertIn("receiverCompatibility", config)
            self.assertIn("gammaBandTransform", config)

    def test_rejects_old_rdkos_3_1_1_sdk(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sysroot"
            install = Path(tmp) / "install"
            install.mkdir(parents=True)
            create_sysroot_fixture(root, compatible_sdk=False, with_imx415=True)
            proc = subprocess.run(
                [
                    sys.executable,
                    str(TOOLS_DIR / "vision-x5-board-bootstrap.py"),
                    "--install-dir", str(install),
                    "--root", str(root),
                    "--plan-only",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 2)
            receipt = json.loads(proc.stdout)
            self.assertFalse(receipt["ok"])
            codes = [item["code"] for item in receipt["errors"]]
            self.assertIn("unsupported_sdk_upgrade_to_rdkos_3_5_0", codes)

    def test_unconnected_camera_blocked_unless_explicitly_allowed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sysroot"
            install = Path(tmp) / "install"
            install.mkdir(parents=True)
            create_sysroot_fixture(root, compatible_sdk=True, with_imx415=False)
            blocked = subprocess.run(
                [sys.executable, str(TOOLS_DIR / "vision-x5-board-bootstrap.py"), "--install-dir", str(install), "--root", str(root), "--plan-only"],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(blocked.returncode, 2)
            self.assertIn("imx415_not_detected", [e["code"] for e in json.loads(blocked.stdout)["errors"]])

            allowed = subprocess.run(
                [sys.executable, str(TOOLS_DIR / "vision-x5-board-bootstrap.py"), "--install-dir", str(install), "--root", str(root), "--allow-unconnected-camera", "--plan-only"],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(allowed.returncode, 0, allowed.stdout + allowed.stderr)
            receipt = json.loads(allowed.stdout)
            self.assertTrue(receipt["ok"])
            self.assertIn("imx415_not_detected", [w["code"] for w in receipt["warnings"]])

    def test_station_bridge_uses_configured_ssh_port_and_sudo(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_ssh = Path(tmp) / "fake_ssh.py"
            argv_out = Path(tmp) / "argv.json"
            fake_ssh.write_text(
                f"#!/usr/bin/env python3\nimport json, sys\nopen({str(argv_out)!r}, 'w').write(json.dumps(sys.argv[1:]))\n",
                encoding="utf-8",
            )
            fake_ssh.chmod(0o755)
            cfg = Path(tmp) / "client.json"
            cfg.write_text(json.dumps({
                "sshHost": "rdk-x5-workshop",
                "sshExecutable": str(fake_ssh),
                "sshPort": 2222,
                "useSudo": True,
                "boardBridge": "/home/sunrise/.rdk-vision-workshop/x5-station-bridge.py",
                "boardConfig": "/home/sunrise/.rdk-vision-workshop/private/board-preset-config.json",
            }), encoding="utf-8")
            env = {
                **dict(__import__("os").environ),
                "RDK_COURSE_RUN_ID": "2dd7c9bf-bcf9-48f0-89bf-14c0b1c747a4",
                "RDK_COURSE_MODEL_SHA256": "a" * 64,
                "RDK_COURSE_RUN_ARCHIVE": tmp,
            }
            proc = subprocess.run(
                [sys.executable, str(ROOT_DIR / "plugins" / "rdk-vision-workshop" / "device" / "x5-station-bridge.py"), "client", "--config", str(cfg)],
                env=env, capture_output=True, text=True, check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            recorded = json.loads(argv_out.read_text(encoding="utf-8"))
            self.assertIn("-p", recorded)
            self.assertIn("2222", recorded)
            self.assertTrue(recorded[-1].startswith("sudo -n /usr/bin/python3 "))

    def test_auto_detects_csi0_2lane_and_csi2_4lane_topology(self):
        preflight_csi0 = {
            "facts": {
                "i2c": {"clients": [{"bus": 0, "address": "0x1a", "imx415": True, "driver": "imx415"}]},
                "deviceTree": {
                    "csi": [{"path": "/soc/vcon@0", "connectorProperties": {"bus": [0], "rxPhy": [0]}, "endpoints": [{"dataLanes": [1, 2]}]}],
                    "sensors": [{"path": "/soc/i2c@0/imx415@1a", "status": "okay", "endpoints": [{"dataLanes": [1, 2]}]}],
                },
            }
        }
        topo0 = self.bootstrap.detect_imx415_topology(preflight_csi0, "auto", "auto")
        self.assertEqual(topo0["csiPort"], 0)
        self.assertEqual(topo0["lanes"], 2)
        self.assertEqual(topo0["source"], "auto-detected")

        preflight_csi2 = {
            "facts": {
                "i2c": {"clients": [{"bus": 4, "address": "0x1a", "imx415": True, "driver": "imx415"}]},
                "deviceTree": {
                    "csi": [{"path": "/soc/vcon@2", "connectorProperties": {"bus": [4], "rxPhy": [2]}, "endpoints": [{"dataLanes": [1, 2, 3, 4]}]}],
                    "sensors": [],
                },
            }
        }
        topo2 = self.bootstrap.detect_imx415_topology(preflight_csi2, "auto", "auto")
        self.assertEqual(topo2["csiPort"], 2)
        self.assertEqual(topo2["lanes"], 4)
        self.assertEqual(topo2["source"], "auto-detected")

        override = self.bootstrap.detect_imx415_topology(preflight_csi0, "2", "4")
        self.assertEqual((override["csiPort"], override["lanes"], override["source"]), (2, 4, "explicit"))


if __name__ == "__main__":
    unittest.main()
