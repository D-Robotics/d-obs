#!/usr/bin/python3 -IB
"""Guard the installed rollout command without changing its arguments or JSON output."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys

ROOT = Path(__file__).resolve().parent


def dispatch(directory, args, snapshot):
    before = snapshot()
    if args == ['storage-status']:
        print(json.dumps(before, sort_keys=True))
        return 0
    backend = directory / 'rollout-base'
    if (backend.is_symlink() or not backend.is_file() or
            hashlib.sha256(backend.read_bytes()).hexdigest() !=
            (directory / 'rollout-base.sha256').read_text().strip()):
        raise RuntimeError('rollout backend changed')
    try:
        return subprocess.run([str(backend), *args], check=False).returncode
    finally:
        if before != snapshot():
            raise RuntimeError('Nginx storage changed during rollout. Inspect state before continuing.')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        read_storage = runpy.run_path(str(ROOT / 'check-nginx-storage.py'))['snapshot']
        sys.exit(dispatch(ROOT, sys.argv[1:], read_storage))
    except (RuntimeError, OSError, KeyError, ValueError) as exc:
        sys.exit('Rollout stopped: ' + str(exc))
