"""Read-only production pre/post check for the RDK Studio Nginx host.

Run before any nginx -t/-T. Neither starts nginx nor creates files.
"""
import json
import pwd
import stat
import sys
from pathlib import Path


def inspect(root, worker_uid):
    result = {}
    for name in ('body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'):
        path = root / name
        info = path.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != worker_uid or
                stat.S_IMODE(info.st_mode) != 0o700):
            raise ValueError('unexpected directory, owner or permissions at ' + str(path))
        result[name] = dict(inode=info.st_ino, uid=info.st_uid, gid=info.st_gid,
                            mode=oct(stat.S_IMODE(info.st_mode)))
    return result


def snapshot():
    root = Path('/var/lib/nginx')
    if root.resolve(strict=True) != root:
        raise ValueError('unexpected Nginx storage root')
    uid = pwd.getpwnam('www-data').pw_uid
    if uid == 0:
        raise ValueError('unexpected worker account')
    return inspect(root, uid)


if __name__ == '__main__':
    try:
        print(json.dumps(snapshot(), sort_keys=True))
    except (OSError, KeyError, ValueError) as exc:
        sys.exit('Stop rollout. Nginx storage check failed: ' + str(exc))
