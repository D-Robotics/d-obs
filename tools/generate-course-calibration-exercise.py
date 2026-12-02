#!/usr/bin/env python3
"""Regenerate classroom fixtures from the pinned synthetic ISP calibration demo."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


ASSETS = (Path(__file__).resolve().parents[1]
          / 'plugins/rdk-vision-workshop/web/calibration-demo')


def sha256(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def generate(repository):
    record = json.loads((ASSETS / 'result.json').read_text())
    with TemporaryDirectory(prefix='rdk-course-calibration-') as folder:
        source = Path(folder)
        archive = subprocess.check_output([
            'git', '-C', str(repository), 'archive', record['commit'], 'ispcal',
        ])
        subprocess.run(['tar', '-xf', '-', '-C', folder], input=archive, check=True)
        sys.path.insert(0, folder)

        import numpy as np
        from ispcal.bayer import bilinear_demosaic
        from ispcal.modules.common import sensor_black, subtract_black
        from ispcal.modules.shading import corrected_flat
        from ispcal.pipeline import BLACK, CASTS, _flat_raw, _vignette_raw, run_demo
        from ispcal.raster import encode_png_rgb8

        computed = source / 'computed'
        metrics = run_demo(str(computed))
        table = computed / 'static_calibrations.json'
        if metrics != record['metrics'] or sha256(table) != record['sha256']['static-calibrations.json']:
            raise ValueError('Upstream demo differs from the classroom reference')
        project = json.loads((computed / 'project.json').read_text())
        raw = _vignette_raw(CASTS['d65'])
        pattern = project['bayer']
        full_scale = (1 << project['bit_depth']) - 1
        black_subtracted = subtract_black(raw, sensor_black(project), pattern)
        planes = {
            'before': np.clip(black_subtracted / full_scale, 0, 1),
            'after': corrected_flat(project, raw, 'd65'),
        }
        comparison = {}
        for phase, plane in planes.items():
            # Keep the same linear green channel and display curve for both images.
            green = bilinear_demosaic(plane, pattern)[:, :, 1]
            height, width = green.shape
            side = 8
            centre = green[height//2-4:height//2+4, width//2-4:width//2+4].mean()
            corners = [green[y:y+side, x:x+side].mean()
                       for y in (0, height-side) for x in (0, width-side)]
            comparison[phase] = round(float(np.mean(corners) / centre), 6)
            preview = green ** (1 / 2.2)
            image = encode_png_rgb8(np.repeat(preview[:, :, None], 3, axis=2))
            (ASSETS / f'flat-{phase}.png').write_bytes(image)
        patch = _flat_raw(BLACK)[:8, :8].astype(int)
        exercise = {
            'schema': 'rdk.course-calibration-exercise.v1',
            'commit': record['commit'],
            'darkCrop': {'width': 8, 'height': 8, 'bayer': pattern,
                         'bitDepth': project['bit_depth'], 'codes': patch.ravel().tolist()},
            'flatCornerToCentre': comparison,
        }
        (ASSETS / 'exercise.json').write_text(json.dumps(exercise, separators=(',', ':')) + '\n')
        for name in ('exercise.json', 'flat-before.png', 'flat-after.png'):
            record['sha256'][name] = sha256(ASSETS / name)
        (ASSETS / 'result.json').write_text(json.dumps(record, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upstream-repository', type=Path, required=True)
    generate(parser.parse_args().upstream_repository.resolve())
