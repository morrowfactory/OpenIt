#!/usr/bin/python3 -I
"""Fixed SSH entry point. No shell, environment inputs or caller-selected paths."""
import ctypes
import fcntl
import hashlib
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

site = Path('/www/wwwroot/openit.coriton.cn')
live = site / 'dist'
state = Path('/var/lib/openit-cn')
os.chdir(state)
lock = open('lock', 'a')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
os.umask(0o022)
os.environ.clear()
os.environ.update(HOME='/root', PATH='/www/server/nodejs/v22.23.1/bin:/usr/bin:/bin')

def check(ok):
    if not ok:
        raise RuntimeError('国内站发布校验失败')

def swap(other):
    # Linux renameat2(RENAME_EXCHANGE) keeps the old directory intact.
    check(live.is_dir() and not live.is_symlink() and not site.is_symlink())
    libc = ctypes.CDLL(None, use_errno=True)
    check(libc.syscall(316, -100, bytes(live), -100, bytes(other), 2) == 0)

def restart(sha):
    subprocess.run(['/usr/bin/pm2', 'restart', 'cloudparts'], check=True,
                   stdout=subprocess.DEVNULL, timeout=45)
    for _ in range(30):
        try:
            for host in ['http://127.0.0.1:3000']:
                def get(path):
                    with urllib.request.urlopen(host + path, timeout=5) as r:
                        return r.read()
                check(b'"ok":true' in get('/healthz'))
                if sha:
                    check(get('/cn-release.txt?' + sha).strip() == sha.encode())
                    check(b'/cargo/' in get('/cargo/'))
                    check(get('/assets/vendor/v1/occt-import-js/occt-import-js.wasm')[:4].hex() == '0061736d')
            return
        except Exception:
            time.sleep(1)
    raise RuntimeError('国内站验收超时')

request = sys.stdin.buffer
sha, digest = request.readline(120).decode().strip().split()
check(re.fullmatch('[a-f0-9]{40}', sha) and re.fullmatch('[a-f0-9]{64}', digest))
data = request.read(100 * 1024 * 1024)
check(hashlib.sha256(data).hexdigest() == digest)
marker = Path('deployed-sha')
previous = marker.read_text().strip() if marker.exists() else ''
backup = Path('before-' + sha)
check(not backup.exists())
with tempfile.TemporaryDirectory(dir='.') as tmp:
    stage = Path(tmp)
    total = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        for item in archive:
            p = Path(item.name)
            check(not p.is_absolute() and '..' not in p.parts and
                  (str(p) == 'index.js' or p.parts[0] == 'public'))
            if item.isdir():
                continue
            total += item.size
            check(item.isfile() and total < 250000000)
            dest = stage / p
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open('xb') as out:
                out.write(archive.extractfile(item).read())
    for name in ['index.js', 'public/index.html', 'public/cargo/index.html']:
        check((stage / name).stat().st_size > 100)
    check((stage / 'public/cn-release.txt').read_text().strip() == sha)
    stage.chmod(0o755)
    stage.rename(backup)
swap(backup)
try:
    restart(sha)
    Path('pending').write_text(sha)
    os.replace('pending', marker)
except BaseException:
    swap(backup)
    restart(previous)
    raise
print('deployed=' + marker.read_text())
