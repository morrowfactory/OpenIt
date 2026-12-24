"""国际站历史失败发布。只接受已复核的盘点摘要，不接受路径或发布编号。"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile

WEB = Path('/www/wwwroot/openit.cc')
RELEASE = Path('/www/deploy/openit/releases')
BACKUP = Path('/www/backup/openit/releases')
SITE = '092e758540bf0bddc6696d7094c2e616da2762ca'
STATIC = '734b7f3570a9e92f3fde6e50b38e890f0d669a45'
# 八月部署按提交号命名，后两次已使用运行编号和尝试次数。
LEGACY = '2f1e3d2a3bd15e1a9e5fd9a1e577d8cc41d2126e'
PATCH = '975f7423d710f5a1d340e6b476c3d867184a3db6-35720394399-1'
RESTORE = '898cbc6359899b6929e036ef6ca0ee5fe901d8c8-51227463914-1'
UNITS = set('dist scripts cargo patches package.json pnpm-lock.yaml pnpm-workspace.yaml ecosystem.config.cjs README.md LICENSE DEPLOYMENT.md'.split())
META = set('cargo-release-check.mjs release-hashes.json expected-patches.list previous-sha code.sha256 backup.tar.gz backup.tar.gz.sha256 backup.tar.gz.entries backup.tar.gz.types exchanges.log rollback-order.log restore-hashes.log install-started installed-hashes.json restored'.split())


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def active():
    for root in (WEB, BACKUP, RELEASE, Path('/tmp')):
        require(root.is_dir() and root.resolve() == root, '目录异常')
    require((WEB / '.deploy-sha').read_text().strip() == SITE and
            (WEB / 'dist/public/frontend-release.txt').read_text().strip() == STATIC and
            json.loads((WEB / 'cargo/release.json').read_text())['releaseSha'] == STATIC,
            '在役版本变化')
    accepted = {}
    for p in BACKUP.iterdir():
        if not re.fullmatch('[a-f0-9]{40}-[0-9]+-[0-9]+', p.name):
            continue
        require(p.is_dir() and not p.is_symlink(), '备份目录异常')
        if not (p / 'accepted').exists():
            continue
        kind = 'frontend' if (p / 'frontend-only').exists() else 'cargo' if (p / 'cargo-only').exists() else 'site'
        require(p.name.startswith((SITE if kind == 'site' else STATIC) + '-') and kind not in accepted, '验收版本不匹配')
        if kind != 'site':
            require((p / 'previous-sha').read_text().strip() == SITE, '在役基线不匹配')
        stage = RELEASE / p.name
        require(stage.is_dir() and not stage.is_symlink(), '缺少在役暂存目录')
        require(digest(p / 'backup.tar.gz') == (p / 'backup.tar.gz.sha256').read_text().split()[0], '恢复包损坏')
        accepted[kind] = p.name
    require(set(accepted) == {'site', 'frontend', 'cargo'}, '缺少验收记录')
    return accepted


def code(name):
    p = Path(name)
    require(not p.is_absolute() and '..' not in p.parts and (not p.parts or p.parts[0] in UNITS), '非发布路径')
    require(not any(x.lower() in ('uploads', 'data', 'logs', 'node_modules', 'sessions') or
                    (x.startswith('.') and x != '.gitkeep') for x in p.parts), '包含非代码目录')
    require(not p.name.lower().endswith(('.db', '.sql', '.sqlite', '.sqlite3', '.pem', '.key', '.log', '.bak', '.gz', '.zip')), '包含非代码文件')


def scan(path, metadata=False):
    h = hashlib.sha256()
    size = 0
    device = path.lstat().st_dev

    def visit(p):
        nonlocal size
        st = p.lstat()
        require(st.st_dev == device and not p.is_symlink() and not os.path.ismount(str(p)), '链接或挂载点')
        size += getattr(st, 'st_blocks', 0) * 512
        # 旧安装器在两次交换后留下两个固定探针，只接受原始单字节内容。
        relative = p.relative_to(path).as_posix()
        probe = re.fullmatch(r'\.exchange-probe-([ab])(/value)?', relative) if path == RELEASE / RESTORE else None
        if probe:
            if probe.group(2):
                require(p.is_file() and st.st_nlink == 1 and st.st_size == 1 and
                        p.read_bytes() == probe.group(1).encode(), '交换探针内容异常')
            else:
                require(p.is_dir() and list(p.iterdir()) == [p / 'value'], '交换探针目录异常')
        elif p != path:
            if metadata:
                require(p.name in META and p.is_file(), '非预期诊断记录')
            else:
                code(str(p.relative_to(path)))
        h.update(str(p.relative_to(path)).encode() + b'\0')
        if p.is_dir():
            for child in sorted(p.iterdir()):
                visit(child)
        else:
            require(p.is_file() and st.st_nlink == 1, '文件类型异常')
            if p.name.endswith('.tar.gz'):
                with tarfile.open(str(p), 'r:gz') as archive:
                    for member in archive:
                        require(member.isdir() or member.isfile(), '归档含特殊文件')
                        code(member.name)
            if path != p and not metadata and not probe:
                require(p.name in UNITS or p.name == '.gitkeep' or p.suffix in
                        '.js .ts .conf .mjs .css .html .patch .json .sh .txt .xml .woff .wasm .svg .png .ico .woff2 .map'.split(), '非预期文件扩展名')
            h.update(bytes.fromhex(digest(p)))
    visit(path)
    return h.hexdigest(), size


def inspect(run):
    stage = RELEASE / run
    backup = BACKUP / ('openit-' + run + '-before.tar.gz' if run == LEGACY else run)
    package = Path('/tmp/openit-' + run + '.tar.gz')
    paths = [stage, backup] + [Path(str(package) + ext) for ext in ('', '.sha256', '.entries', '.types')]
    existing = [p for p in paths if os.path.lexists(str(p))]
    if not existing:
        return {}
    records = {}
    for path in existing:
        directory = path == stage or (path == backup and run != LEGACY)
        require(path.is_dir() if directory else path.is_file(), '包类型异常')
        records[str(path)] = scan(path, path == backup)
    require(stage.is_dir() and (stage / 'dist/index.js').is_file() and (stage / 'package.json').is_file(), '构建不完整')
    if run != LEGACY:
        require(json.loads((stage / 'cargo/release.json').read_text())['releaseSha'] == run[:40], '暂存版本不匹配')
        require(backup.is_dir() and not (backup / 'accepted').exists(), '非失败记录')
    if run == PATCH:
        require(not (backup / 'install-started').exists(), '发现未核实的交换记录')
    if run == RESTORE:
        require((backup / 'previous-sha').read_text().strip() == SITE, '恢复基线不一致')
        require(digest(backup / 'backup.tar.gz') == (backup / 'backup.tar.gz.sha256').read_text().split()[0], '恢复包摘要不符')
        lines = (backup / 'restore-hashes.log').read_text().splitlines()
        names = [line[66:] for line in (backup / 'code.sha256').read_text().splitlines()]
        require(names and lines == [name + ': OK' for name in names], '原代码恢复未核实')
    if package.exists():
        require(digest(package) == Path(str(package) + '.sha256').read_text().split()[0], '上传摘要不符')
    return records


def main(confirm):
    before = active()
    print('在役记录', json.dumps(before, sort_keys=True))
    for base in (RELEASE, BACKUP):
        print('备份' if base == BACKUP else '暂存', len(list(base.iterdir())))
        for p in sorted(base.iterdir()):
            if re.fullmatch(r'(?:openit-)?[a-f0-9]{40}(?:-[0-9]+-[0-9]+|-before\.tar\.gz)?', p.name):
                print('记录', p.name)
    targets = {}
    for run in (LEGACY, PATCH, RESTORE):
        try:
            records = inspect(run)
        except (ValueError, OSError, KeyError, IndexError, tarfile.TarError) as exc:
            print('保留待核查', run, str(exc) if type(exc) is ValueError else type(exc).__name__)
            continue
        print('核查', run, '项数', len(records))
        for path, (sha, size) in records.items():
            print('备份' if Path(path).parent == BACKUP else '文件', Path(path).name, sha, size)
        targets.update(records)
    plan = hashlib.sha256(json.dumps([before, targets], sort_keys=True).encode()).hexdigest()
    print('plan=' + plan, '合计字节', sum(r[1] for r in targets.values()))
    if not confirm:
        return
    require(confirm == plan and targets and active() == before, '盘点变化或没有可清理项')
    require(shutil.rmtree.avoids_symlink_attacks, '缺少安全删除支持')
    for name, record in targets.items():
        path = Path(name)
        require(scan(path, path.parent == BACKUP) == record, '清理前摘要发生变化')
        if path.is_dir():
            shutil.rmtree(str(path))
        else:
            path.unlink()
        require(not os.path.lexists(name), '清理未完成')
        print('已清理', path.name, record[1])
    require(active() == before, '在役记录变化')
    print('核实完成，已清理字节', sum(r[1] for r in targets.values()))


if __name__ == '__main__':
    main(sys.argv[1])
