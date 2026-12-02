#!/usr/bin/env python3
"""Bounded YOLO preview using the camera daemon's sole NV12 consumer.

Imported by an owned camera session, never opens another sensor pipeline.
Images are display/inference previews; they are not Bayer RAW or quality metrics.
The official X5 model, preprocessing and postprocessing remain in use.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import time


def atomic(file, blob):
    temp = file.with_suffix('.tmp')
    with temp.open('wb') as handle:
        handle.write(blob)
        handle.flush()
        os.fsync(handle.fileno())
    temp.replace(file)


MODEL_SHA256 = '1cbe63d90aecaf094349b8ec3199a000c7041ed7a62b5aee163673d3047024c4'
SAMPLE_ROOT = Path('/app/pydev_demo/02_detection_sample/02_ultralytics_yolo11')
MODEL_FILE = 'yolo11n_detect_bayese_640x640_nv12.bin'


def verify_assets():
    """Check the pinned installation without opening the BPU or the sensor."""
    try:
        if not all((SAMPLE_ROOT / name).is_file() for name in ('ultralytics_yolo11.py', 'coco_classes.names')):
            raise ValueError('bpu_preview_assets_missing')
        checksum = hashlib.sha256((SAMPLE_ROOT / MODEL_FILE).read_bytes()).hexdigest()
    except OSError as exc:
        raise ValueError('bpu_preview_assets_missing') from exc
    if checksum != MODEL_SHA256:
        raise ValueError('preview_model_binding_mismatch')
    if any(importlib.util.find_spec(name) is None for name in ('numpy', 'cv2', 'hbm_runtime')):
        raise ValueError('bpu_preview_runtime_missing')
    return checksum


class BpuPreview:
    """One lazy model per owned camera; capture never opens a second pipeline."""
    def __init__(self, camera):
        import numpy as np
        checksum = verify_assets()
        root = SAMPLE_ROOT
        model_file = root / MODEL_FILE
        old_cwd = os.getcwd()
        for path in (str(root), '/app/pydev_demo'):
            if path not in sys.path: sys.path.insert(0, path)
        os.chdir(root)
        try:
            spec = importlib.util.spec_from_file_location('workshop_official_yolo_preview', root / 'ultralytics_yolo11.py')
            official = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(official)
            model = official.YoloV11(argparse.Namespace(model_path=str(model_file), score_thres=.25))
            model.set_scheduling_params(priority=0, bpu_cores=[0])
            labels = official.common.load_class_names(str(root / 'coco_classes.names'))
        finally:
            os.chdir(old_cwd)
        self.official, self.model, self.labels, self.checksum = official, model, labels, checksum
        self.tables = [np.asarray(x, dtype=np.int32) for x in camera.frame_tools._nv12_tables(
            camera.config['colorMatrix'], camera.config['colorRange'])]

    def capture(self, camera):
        import cv2
        import numpy as np
        before = time.monotonic()
        with camera.lock:
            if camera.closing or camera.unconfirmed or camera.cleanup_required or not camera.running:
                raise ValueError('preview_camera_state_unconfirmed')
            expected = camera.configuration(camera.controls())
            isp = camera.full_isp()
            if isp is None:
                raise ValueError('preview_native_isp_required')
            tuning_hash = isp.digest(expected)
            # REST/UI reads may be seconds apart. Do not display the retained
            # oldest buffer just because its timestamp exceeds the last read.
            for _ in range(camera.config['discardFrames']):
                camera.take_frame(False)
            blob, info = camera.take_frame(False)
            if camera.configuration(camera.controls()) != expected:
                raise ValueError('preview_tuning_changed_during_capture')
        height, width = info['height'], info['width']
        raw = np.frombuffer(blob, np.uint8)
        y = raw[:info['size_y']].reshape(height, info['stride_y'])[:, :width]
        uv = raw[info['size_y']:].reshape(height // 2, info['stride_uv'])[:, :width].reshape(height // 2, width // 2, 2)
        # Resize the separate Y and interleaved Cb/Cr planes before RGB
        # conversion; no full-resolution PNG encode/decode in this loop.
        y = cv2.resize(y, (960, 540), interpolation=cv2.INTER_AREA)
        uv = cv2.resize(uv, (480, 270), interpolation=cv2.INTER_AREA)
        u = np.repeat(np.repeat(uv[:, :, 0], 2, axis=0), 2, axis=1)
        v = np.repeat(np.repeat(uv[:, :, 1], 2, axis=0), 2, axis=1)
        luminance = self.tables[0][y]
        bgr = np.stack(((luminance + self.tables[2][u] + 32768) >> 16,
            (luminance + self.tables[3][u] + self.tables[4][v] + 32768) >> 16,
            (luminance + self.tables[1][v] + 32768) >> 16), axis=2)
        bgr = np.clip(bgr, 0, 255).astype(np.uint8)
        x = self.model.pre_process(bgr)
        forward_start = time.monotonic()
        prediction = self.model.forward(x)
        forward_ms = 1000 * (time.monotonic() - forward_start)
        boxes, ids, scores = self.model.post_process(prediction, 960, 540)
        rendered = self.official.draw.draw_boxes(bgr, boxes, ids, scores, self.labels, self.official.common.rdk_colors)
        ok, jpg = cv2.imencode('.jpg', rendered, [cv2.IMWRITE_JPEG_QUALITY, 80])
        if not ok:
            raise ValueError('preview_encode_failed')
        image = jpg.tobytes()
        return image, {'sha256': hashlib.sha256(image).hexdigest(),
            'frameEvidence': camera.frame_evidence(info), 'tuningHash': tuning_hash,
            'modelSha256': self.checksum, 'detections': len(ids),
            'forwardMs': forward_ms, 'frameWorkMs': 1000 * (time.monotonic() - before),
            'previewSize': [960, 540], 'sourceSize': [width, height],
            'discardedPreviewFrames': camera.config['discardFrames'],
            'mode': 'bpu-detection', 'model': 'official-yolo11n-x5', 'device': 'BPU core 0'}


def preview(camera, directory, seconds=30):
    if type(seconds) is not int or not 1 <= seconds <= 120:
        raise ValueError('bounded_preview_duration_required')
    processor = BpuPreview(camera)
    directory = Path(directory)
    directory.mkdir(mode=0o700, exist_ok=True)
    rows = []
    with camera.lock:
        expected = camera.configuration(camera.controls())
    start = time.monotonic()
    while time.monotonic() - start < seconds:
        with camera.lock:
            if camera.configuration(camera.controls()) != expected:
                raise ValueError('preview_tuning_changed')
            image, row = processor.capture(camera)
        index = len(rows)
        filename = 'frame-%06d.jpg' % index
        atomic(directory / filename, image)
        row.update(index=index, file=filename)
        rows.append(row)
        atomic(directory / 'latest.json', json.dumps(row).encode())
        if index >= 4:
            (directory / ('frame-%06d.jpg' % (index - 4))).unlink(missing_ok=True)
    elapsed = time.monotonic() - start
    result = {'schema': 'workshop2-bounded-bpu-preview-v1', 'status': 'completed', 'frames': rows,
        'seconds': elapsed, 'processingFps': len(rows) / elapsed,
        'scope': 'capture_resize_official_BPU_draw_JPEG_atomic_write', 'browserFpsVerified': False}
    atomic(directory / 'receipt.json', json.dumps(result).encode())
    return result
