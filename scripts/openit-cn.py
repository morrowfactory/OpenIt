#!/usr/bin/python3 -I
"""Fixed SSH entry point. No shell, environment inputs or caller-selected paths."""
import ctypes
import fcntl
import hashlib
import io
import os
from pathlib import Path
import re
import runpy
import shutil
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
header = request.readline(160).decode().strip().split()
if len(header) == 3:
    action, sha, digest = header
    check(re.fullmatch('[a-f0-9]{40}', sha))
    # 固定审核过的程序摘要。发布密钥不能指定路径、替换入口或执行任意代码。
    check(digest == 'bbcb82f28299df7ffc9288933b22238316b93dc054a3b45ca95e0522d68dcbfa')
    policy = state / 'retention.py'
    active = state / 'retention-active'
    if action == 'promote':
        code = request.read(65536)
        check(hashlib.sha256(code).hexdigest() == digest)
        compile(code, str(policy), 'exec')
        Path('policy.tmp').write_bytes(code)
        os.replace('policy.tmp', policy)
        Path('active.tmp').write_text(sha + ' ' + digest)
        os.replace('active.tmp', active)
    check(action in ('promote', 'status', 'plan', 'accept', 'retire-48'))
    check(not policy.is_symlink() and hashlib.sha256(policy.read_bytes()).hexdigest() == digest)
    revision, installed = active.read_text().split()
    check(installed == digest)
    if action == 'retire-48':
        # 只在三版验收记录未变化时，处理已查明原因的 #48 失败构建。
        check(revision == sha)
        current = '0bfecc5ffc1fabd8c5a496d95593a499ff4cf398'
        failed = '11becbccc38c2f02359749ce070517e2babdc363'
        ledger = (state / 'accepted.json').read_bytes()
        check(hashlib.sha256(ledger).hexdigest() == 'f33bc4e4aeb4127be537c7b56c21eae4d8fab0b0bea4c5567dbd3580bdd1d903')
        check(failed.encode() not in ledger)
        retention = runpy.run_path(str(policy))
        retention['retain'](state, live, current, False)
        target = state / ('before-' + failed)
        size = 0
        if os.path.lexists(str(target)):
            actual, size = retention['inspect'](target, failed)
            check(actual == 'bb414f9e2c1cc59aa03f3669f2e1463bb0d016bab61e78cb2e74ad6b3f8d5fcd')
            check(shutil.rmtree.avoids_symlink_attacks)
            shutil.rmtree(str(target))
        check(not os.path.lexists(str(target)))
        print('已核实诊断包不存在，清理字节', size)
        print('retired=' + failed)
        sys.exit(0)
    if action in ('promote', 'status'):
        check(revision == sha)
        print('active=' + revision + ' ' + installed)
    else:
        subprocess.run(['/usr/bin/python3', '-I', str(policy), action, sha], check=True, timeout=90)
        print(action + '=' + sha)
    sys.exit(0)

sha, digest = header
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
