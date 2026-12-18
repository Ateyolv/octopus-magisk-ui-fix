#!/usr/bin/env python3
"""Build reproducible Magisk/source ZIPs and verify their final contents."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import sys
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "packaging/magisk"
VERSION = "v0.13.17.1-magisk.5"

def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for data in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(data)
    return result.hexdigest()

def write_new(path, data):
    with path.open("x", encoding="utf-8") as stream:
        stream.write(data)

def add_file(archive, path, name, executable=False):
    parts = PurePosixPath(name)
    assert not parts.is_absolute() and ".." not in parts.parts, name
    assert path.is_file() and not path.is_symlink(), path
    info = zipfile.ZipInfo(str(parts), (2026, 12, 14, 14, 4, 48))
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
    info.compress_type = zipfile.ZIP_DEFLATED
    archive.writestr(info, path.read_bytes(), compresslevel=9)

def main():
    output = Path(sys.argv[1]).resolve()
    assert output.parent.is_dir(), f"Output parent must already exist: {output.parent}"
    assert not output.exists(), f"Refusing to overwrite: {output}"
    binary = MODULE / "bin/octopus"
    assert binary.is_file() and not binary.is_symlink(), binary
    binary_hash = digest(binary)
    elf = subprocess.check_output(['readelf', '-h', '-l', '-d', str(binary)], text=True)
    assert 'AArch64' in elf and '/system/bin/linker64' in elf and 'libc.so' in elf, elf
    acceptance = ROOT / 'validation/acceptance.json'
    report = json.loads(acceptance.read_text(encoding='utf-8'))
    assert report['checks'] and all(c['status'] == 'pass' for c in report['checks']), 'A validation check is not passing'
    output.mkdir(mode=0o755)
    stage = output / 'payload'
    stage.mkdir()
    for path in sorted(MODULE.rglob('*')):
        if path.is_file():
            assert not path.is_symlink(), path
            if 'test-results' in path.parts or path.name.startswith('test-') or path.name in ('SHA256SUMS', 'octopus.sha256'):
                continue
            dest = stage / path.relative_to(MODULE)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, dest)
    shutil.copyfile(ROOT / 'LICENSE', stage / 'LICENSE')
    notices = ROOT / 'validation/THIRD_PARTY_LICENSES.csv'
    assert notices.is_file(), notices
    shutil.copyfile(notices, stage / 'THIRD_PARTY_LICENSES.csv')
    shutil.copyfile(ROOT / 'validation/frontend-licenses.json', stage / 'FRONTEND-LICENSES.json')
    shutil.copytree(ROOT / 'validation/licenses', stage / 'licenses')
    write_new(stage / 'bin/octopus.sha256', f'{binary_hash}  bin/octopus\n')
    runtime_payload_files = sorted(p for p in stage.rglob('*') if p.is_file() and not p.relative_to(stage).as_posix().startswith('META-INF/'))
    write_new(stage / 'SHA256SUMS', ''.join(f'{digest(p)}  {p.relative_to(stage).as_posix()}\n' for p in runtime_payload_files))
    payload_files = sorted(p for p in stage.rglob('*') if p.is_file())
    module_zip = output / f'Octopus-Magisk-{VERSION}-arm64.zip'
    with zipfile.ZipFile(module_zip, 'x') as archive:
        for path in payload_files:
            name = path.relative_to(stage).as_posix()
            add_file(archive, path, name, name.endswith('.sh') or name in ('bin/octopus', 'META-INF/com/google/android/update-binary'))
    tracked = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().split('\0')
    sources = set()
    for name in tracked:
        if not name:
            continue
        parts = Path(name).parts
        if (
            any(part.startswith('results-full-') or part in ('test-results', '__pycache__') for part in parts)
            or any(part.startswith('ksu-install-repro') for part in parts)
            or '/bin/' in name
            or name.endswith(('.pyc', '.zip', '.log'))
        ):
            continue
        sources.add(name)
    for folder in ('packaging', 'static/out'):
        for path in (ROOT / folder).rglob('*'):
            if path.is_file() and not path.is_symlink():
                name = path.relative_to(ROOT).as_posix()
                if any(part.startswith('results-full-') for part in Path(name).parts) or 'test-results' in Path(name).parts or '__pycache__' in Path(name).parts:
                    continue
                if '/bin/' not in name and not name.endswith(('.zip', '.pyc')):
                    sources.add(name)
    for folder in ('cmd', 'internal', 'static'):
        sources.update(p.relative_to(ROOT).as_posix() for p in (ROOT / folder).rglob('*.go') if p.is_file())
    sources.add('validation/acceptance.json')
    sources.add('validation/frontend-licenses.json')
    sources.add('validation/cc-safe.py')
    sources.add('validation/static-summary.json')
    sources.add('validation/THIRD_PARTY_LICENSES.csv')
    sources.update(p.relative_to(ROOT).as_posix() for p in (ROOT / 'validation/licenses').rglob('*') if p.is_file())
    source_zip = output / f'Octopus-Magisk-{VERSION}-source.zip'
    with zipfile.ZipFile(source_zip, 'x') as archive:
        for name in sorted(sources):
            path = ROOT / name
            if path.is_file():
                add_file(archive, path, 'octopus/' + name, name.endswith('.sh'))
    with zipfile.ZipFile(module_zip) as archive:
        assert archive.testzip() is None
        entries = archive.infolist()
        names = [entry.filename for entry in entries]
        assert len(names) == len(set(names)), 'Duplicate module ZIP entries'
        required = {'module.prop', 'skip_mount', 'customize.sh', 'service.sh', 'action.sh', 'uninstall.sh', 'config.json', 'README.md', 'bin/octopus', 'bin/octopus.sha256', 'SHA256SUMS', 'META-INF/com/google/android/update-binary', 'META-INF/com/google/android/updater-script'}
        assert required.issubset(names), 'Required module payload is missing'
        for entry in entries:
            entry_path = PurePosixPath(entry.filename)
            assert not entry_path.is_absolute() and '..' not in entry_path.parts
            assert stat.S_ISREG(entry.external_attr >> 16)
            if entry.filename.endswith('.sh') or entry.filename in ('bin/octopus', 'META-INF/com/google/android/update-binary'):
                assert entry.external_attr >> 16 & 0o111, f'Executable permission missing: {entry.filename}'
        listed = {}
        for line in archive.read('SHA256SUMS').decode().splitlines():
            expected, name = line.split('  ', 1)
            assert name not in listed, f'Duplicate checksum entry: {name}'
            listed[name] = expected
            assert hashlib.sha256(archive.read(name)).hexdigest() == expected, name
        runtime_names = {name for name in names if not name.startswith('META-INF/') and name != 'SHA256SUMS'}
        assert set(listed) == runtime_names, 'SHA256SUMS must cover every installed module file and exclude installer metadata'
        assert hashlib.sha256(archive.read('bin/octopus')).hexdigest() == binary_hash
        dedicated_hash = archive.read('bin/octopus.sha256').decode().split()[0]
        assert dedicated_hash == binary_hash, 'Dedicated binary checksum mismatch'
        assert archive.read('config.json').decode().find('127.0.0.1') >= 0
    with zipfile.ZipFile(source_zip) as archive:
        assert archive.testzip() is None
        source_names = archive.namelist()
        assert 'octopus/internal/op/user.go' in source_names
        assert 'octopus/packaging/tests/e2e.py' in source_names
        assert not any(
            'results-full-' in name or '/test-results/' in name or '/__pycache__/' in name
            or '/bin/' in name or 'ksu-install-repro' in name or name.endswith(('.pyc', '.log'))
            for name in source_names
        )
    if stage != output / 'payload':
        raise RuntimeError('Unexpected payload staging path')
    shutil.rmtree(stage)
    e2e_report = json.loads((ROOT / 'validation/e2e-report.json').read_text(encoding='utf-8'))
    assert e2e_report['result'] == 'pass' and e2e_report['counts'] == {'pass': 48, 'fail': 0, 'blocked': 0}
    e2e_copy = output / 'E2E测试报告.json'
    shutil.copyfile(ROOT / 'validation/e2e-report.json', e2e_copy)
    manifest = {
        'version': VERSION, 'upstream_commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
        'platform': 'android/arm64', 'android_min_api': 28, 'cgo': True,
        'binary_sha256': binary_hash, 'binary_bytes': binary.stat().st_size,
        'native_validation': report.get('native_validation'),
        'files': [{ 'name': p.name, 'bytes': p.stat().st_size, 'sha256': digest(p) } for p in (module_zip, source_zip, e2e_copy)],
        'zip_integrity': 'passed', 'payload_manifest_verified': True,
    }
    write_new(output / 'build-manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    rows = ['# Octopus Magisk 验证报告', '', '该包为 Android ARM64 / API 28 及以上的本地定制版。', '']
    for check in report['checks']:
        rows.append(f"- {check['name']}：{check['status']}。{check.get('detail', '')}")
    rows += ['', '## 打包检查', '', f"- 模块 ZIP：通过，共 {len(payload_files)} 个载荷文件；ZIP CRC、路径、执行权限、全部 SHA256 与独立二进制摘要均已核对。",
             '- 源码 ZIP：通过 CRC，并确认包含本地密码安全补丁和 E2E 测试脚本；排除了运行时测试输出。',
             '- 真机 Magisk 安装和原生启动：未执行，具体原因见“尚未完成的原生验证”。',
             '', '## 尚未完成的原生验证', '', report.get('native_validation', {}).get('reason', '见 acceptance.json'), '',
             '源码、测试脚本和第三方许可随 source.zip 提供。模块内与独立 SHA256SUMS 只证明字节完整性，不代替可信发布签名。',
             '刷入前应阅读模块 README；持久数据目录 /data/adb/octopus，模块升级和卸载保留数据。', '']
    write_new(output / '验证报告.md', '\n'.join(rows))
    public_files = [module_zip, source_zip, e2e_copy, output / 'build-manifest.json', output / '验证报告.md']
    write_new(output / 'SHA256SUMS.txt', ''.join(f'{digest(p)}  {p.name}\n' for p in public_files))
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    print('OUTPUT_DIRECTORY=' + str(output))

if __name__ == '__main__':
    main()
