"""国内站三版保留。调用方必须持有发布锁，公网验收后才能提交新版本。"""
import hashlib
import json
import os
import re
import shutil
import sys
from pathlib import Path


def check(ok):
    if not ok:
        raise RuntimeError('国内站备份与验收记录不一致，停止清理')


def fingerprint(root):
    h = hashlib.sha256()
    size = 0
    device = root.lstat().st_dev

    def visit(path):
        nonlocal size
        st = path.lstat()
        check(st.st_dev == device and not path.is_symlink() and not os.path.ismount(str(path)))
        size += getattr(st, 'st_blocks', 0) * 512
        h.update(str(path.relative_to(root)).encode() + b'\0')
        if path.is_dir():
            h.update(b'd')
            for child in sorted(path.iterdir()):
                visit(child)
        else:
            check(path.is_file() and st.st_nlink == 1)
            h.update(b'f' + hashlib.sha256(path.read_bytes()).digest())
    visit(root)
    return h.hexdigest(), size


def inspect(root, sha):
    check(root.is_dir() and not root.is_symlink())
    check({p.name for p in root.iterdir()} == {'index.js', 'public'})
    result = fingerprint(root)
    marker = root / 'public/cn-release.txt'
    if sha == 'legacy':
        check(not marker.exists())
    else:
        check(re.fullmatch('[a-f0-9]{40}', sha) and marker.read_text().strip() == sha)
    return result


def retain(state, live, sha, accept):
    check(re.fullmatch('[a-f0-9]{40}', sha))
    check((state / 'deployed-sha').read_text().strip() == sha)
    digest, _ = inspect(live, sha)
    ledger = state / 'accepted.json'
    history = json.loads(ledger.read_text()) if ledger.exists() else INITIAL.copy()
    if history[0][0] != sha:
        check(accept)
        history.insert(0, [sha, digest])
    check(history[0] == [sha, digest])
    check(len({item[0] for item in history}) == len(history) >= 3)

    # before-新版本 内保存上一版，脱离这条链的目录一律不处理。
    expired = []
    for i, (previous, expected) in enumerate(history[1:], 1):
        backup = state / ('before-' + history[i - 1][0])
        actual, size = inspect(backup, previous)
        check(actual == expected)
        if i >= 3:
            expired.append((backup, size))

    if accept:
        check(shutil.rmtree.avoids_symlink_attacks)
        pending = state / 'accepted.tmp'
        def save():
            pending.write_text(json.dumps(history))
            os.replace(str(pending), str(ledger))

        save()
        for backup, size in reversed(expired):
            shutil.rmtree(str(backup))
            history.pop()
            save()
            print('已清理', backup.name, size)
    print('保留版本', *(item[0] for item in history[:3]))
    print('已清理' if accept else '预计清理', len(expired), '占用字节', sum(s for _, s in expired))


# 首次启用前按已验收的发布顺序核对全树摘要，末项为首次切换前的静态包。
INITIAL = [
    ['734b7f3570a9e92f3fde6e50b38e890f0d669a45', '3bd47c048777d20f7460a34445b8694f6f330633643906ed79ccbfda04281d65'],
    ['8d5d3497ff679ef355951931a5291ec8f06826ce', '7e718a1b1b01298fd4eae8256a44fb3b79cc6ce24a0ca39b350171ee7ce5adb6'],
    ['faef8b62a8428cd06040142efec1e40c03938c0b', '79e904a79b36a90dabef3194f52f4f3ad4373b205a70f1141087615259e4b205'],
    ['c854da0eee92befff35c8615d9eb928315b7394c', '60b45200caf4283b44504bb28f46009d6ef8fb298eb6f754798e4520c8018ec1'],
    ['31ea58668b100cd1bc04ad96a3169cffce00f5cb', 'b2f71e9be3fd51281da80ed8ea5c0b743fc569f448e805d7c6f84e60b5c9cf59'],
    ['bcd2f81f252e323369364ed8656599a23e5b3b35', 'd0e716fca0dd5d4bedc5ba9f846d7497020aed131b70c74372e1362ddef296d5'],
    ['2785c59e4c10ee2da4254dc71bb391ad44a29e40', 'd13475342e65c94b791fc8a9ad6ae083d43297fe98c250fcafb6b8773a915c2b'],
    ['legacy', '6dbc0b2a0a01f30725772d796c3af28b3ccfcfb21e95564614b6bc8eb7732521'],
]

if __name__ == '__main__':
    action, sha = sys.argv[1:]
    check(action in ('plan', 'accept'))
    retain(Path('/var/lib/openit-cn'), Path('/www/wwwroot/openit.coriton.cn/dist'),
           sha, action == 'accept')
