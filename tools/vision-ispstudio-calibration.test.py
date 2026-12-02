#!/usr/bin/env python3
"""Actual optional dependency integration with synthetic inputs, never IQ proof."""
import copy
import importlib.util
import os
from pathlib import Path
import unittest
from unittest.mock import patch

HERE = Path(__file__).parent
spec = importlib.util.spec_from_file_location("calibration_fixtures", HERE / "vision-x5-calibration.test.py")
fixtures = importlib.util.module_from_spec(spec); spec.loader.exec_module(fixtures)
cal = fixtures.cal
np = fixtures.np
ROOT = os.environ.get("VISION_ISPSTUDIO_TEST_ROOT")


@unittest.skipUnless(ROOT and np is not None, "Set VISION_ISPSTUDIO_TEST_ROOT to run real ISPStudio source integration")
class ISPStudioIntegration(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {"RDK_VISION_ISPSTUDIO_ROOT": ROOT}); self.env.start()
        self.addCleanup(self.env.stop)
        self.identity = cal.ispstudio_adapter().availability()
        self.assertTrue(self.identity["available"])

    def execute(self, manifest, data):
        manifest.update(engine="ispstudio", engineSourceSha256=self.identity["sourceSha256"])
        result = cal.run_calibration(manifest, data.__getitem__)
        self.assertEqual(result["executor"], "cpu-offline-ispstudio")
        self.assertEqual(result["algorithm"]["sourceSha256"], self.identity["sourceSha256"])
        self.assertEqual(result["qualityVerification"], "unverified")
        digest = result.pop("outputSha256"); self.assertEqual(digest, cal.sha(cal.canonical(result)))
        return result

    def dark(self):
        images = [fixtures.mosaic({k: v + jitter for k, v in fixtures.BLACK.items()}, 64, 64) for jitter in (-1, 0, 1)]
        return fixtures.task("blc", images, [fixtures.conditions("lens_covered_dark", lightBlocked=True)] * 3)

    def test_black_four_channel_units_and_layouts(self):
        for pattern, positions in cal.LAYOUTS.items():
            manifest, data = self.dark()
            image = np.zeros((64, 64), dtype=np.uint16)
            for channel, (y, x) in zip(cal.CHANNELS, positions):
                image[y::2, x::2] = fixtures.BLACK[channel]
            for row in manifest["inputs"]:
                row["metadata"]["bayer"] = pattern
                data[row["artifactId"]] = image.astype("<u2").tobytes()
                row["sha256"] = cal.sha(data[row["artifactId"]])
            result = self.execute(manifest, data)
            self.assertEqual(result["parameters"]["values"], fixtures.BLACK)
            self.assertEqual(result["parameters"]["statistics"]["Gr"]["blackLevelCodes"], fixtures.BLACK["Gr"])

    def test_missing_dependency_and_changed_source_never_fall_back(self):
        manifest, data = self.dark()
        manifest.update(engine="ispstudio", engineSourceSha256="0" * 64)
        with self.assertRaisesRegex(cal.CalibrationError, "ispstudio_source_changed"):
            cal.run_calibration(manifest, data.__getitem__)
        with patch.dict(os.environ, {"RDK_VISION_ISPSTUDIO_ROOT": "/missing/ispstudio"}):
            with self.assertRaisesRegex(cal.CalibrationError, "ispstudio_unavailable"):
                cal.run_calibration(manifest, data.__getitem__)

    def flat(self):
        y, x = np.mgrid[:64, :64]
        signal = 1200 / (1 + .3 * ((x / 63 - .5) ** 2 + (y / 63 - .5) ** 2))
        image = fixtures.mosaic({k: signal + v for k, v in fixtures.BLACK.items()}, 128, 128)
        cap = fixtures.conditions("neutral_uniform_flat_field", illuminantId="fixture-flat", illuminationUniformity={"method": "independent_meter_grid", "luxSamples": [100] * 5})
        return fixtures.task("lsc", [image] * 3, [cap] * 3, {"blackLevels": fixtures.BLACK, "grid": {"rows": 6, "cols": 8}})

    def test_lsc_smooth_vignetting_non_square_geometry_and_range(self):
        manifest, data = self.flat(); result = self.execute(manifest, data)["parameters"]
        self.assertEqual(result["grid"]["xCentersNormalized"][0], 0)
        self.assertEqual(result["grid"]["xCentersNormalized"][-1], 1)
        self.assertNotIn("cellSignalCodes", result)
        self.assertIn("screeningCellSignalCodes", result)
        for mesh in result["values"].values():
            mesh = np.asarray(mesh); self.assertEqual(mesh.shape, (6, 8))
            self.assertGreater(mesh[0, 0], mesh[3, 4]); self.assertGreaterEqual(mesh.min(), 1)
            self.assertLess(mesh.max(), 1.3)

    def test_lsc_rejects_fake_illumination_and_small_source_grid(self):
        manifest, data = self.flat(); manifest["options"]["grid"] = {"rows": 4, "cols": 4}
        with self.assertRaisesRegex(cal.CalibrationError, "mesh_minimum_six_nodes"):
            self.execute(manifest, data)
        manifest, data = self.flat(); manifest["inputs"][0]["capture"]["illuminationUniformity"]["luxSamples"] = [10, 100, 100, 100, 100]
        with self.assertRaisesRegex(cal.CalibrationError, "illumination_nonuniform"):
            self.execute(manifest, data)

    def test_awb_true_roi_four_patterns_and_two_lights(self):
        for pattern, positions in cal.LAYOUTS.items():
            image = np.zeros((64, 64), dtype=np.uint16)
            signals = dict(R=400, Gr=600, Gb=600, B=300)
            for ch, (y, x) in zip(cal.CHANNELS, positions):
                image[y::2, x::2] = signals[ch] + fixtures.BLACK[ch]
            caps = [fixtures.conditions("neutral_gray_card", illuminantId=light, colorTemperatureK=temp, roi={"x": 8, "y": 8, "width": 32, "height": 32}) for light, temp in [("D65", 6500)] * 3 + [("A", 2856)] * 3]
            manifest, data = fixtures.task("awb", [image] * 6, caps, {"blackLevels": fixtures.BLACK})
            for row in manifest["inputs"]: row["metadata"]["bayer"] = pattern
            for light in self.execute(manifest, data)["parameters"]["values"]:
                self.assertAlmostEqual(light["redGain"], 1.5)
                self.assertAlmostEqual(light["blueGain"], 2.)

    def test_ccm_real_source_solver_with_independent_heldout(self):
        camera = np.random.default_rng(47).uniform(.1, .65, (24, 3))
        matrix = np.array([[1.04, -.02, -.02], [-.01, 1.03, -.02], [-.02, -.01, 1.03]])
        reference = camera @ matrix.T
        patches = [{"patchId": "p" + str(i), "sourceArtifactId": "chart", "roi": {"x": i * 4, "y": 0, "width": 2, "height": 2}, "measuredLinearRgb": a.tolist(), "referenceRgb": b.tolist(), "split": "train" if i < 18 else "heldout"} for i, (a, b) in enumerate(zip(camera, reference))]
        dataset = {"target": "recorded_color_chart", "measurementSpace": "camera-linear-rgb", "preprocessing": "fixture-fixed-wb-exposure", "referenceEncoding": "linear-srgb", "referenceWhitePoint": "D65", "referenceIlluminantId": "fixture-D65", "imageWidth": 128, "imageHeight": 32, "illuminant": {"id": "fixture-D65", "colorTemperatureK": 6500}, "patches": patches}
        manifest, data = fixtures.measurement_task(dataset)
        result = self.execute(manifest, data)
        self.assertEqual(result["algorithm"]["entrypoint"], "ccm_exact.calibrate_ccm")
        self.assertLess(result["parameters"]["statistics"]["heldoutRmseLinear"], .02)
        # The fit is determined only by training data; altering held-out values
        # within the screening gate cannot alter the computed matrix.
        changed = copy.deepcopy(dataset)
        changed["patches"][-1]["referenceRgb"][0] += .001
        manifest2, data2 = fixtures.measurement_task(changed)
        self.assertEqual(result["parameters"]["values"], self.execute(manifest2, data2)["parameters"]["values"])


if __name__ == "__main__":
    unittest.main()
