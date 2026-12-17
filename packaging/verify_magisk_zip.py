#!/usr/bin/env python3
"""Validate a staged Magisk ZIP, its file modes and runtime checksums."""
import hashlib
from pathlib import Path, PurePosixPath
import stat
import sys
import zipfile


def fail(message):
    raise SystemExit(message)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def main():
    if len(sys.argv) != 3:
        fail("usage: verify_magisk_zip.py ZIP STAGING_DIRECTORY")
    archive_path, stage = Path(sys.argv[1]), Path(sys.argv[2])
    staged = {}
    for path in stage.rglob("*"):
        if path.is_symlink():
            fail(f"staging contains a symlink: {path.relative_to(stage)}")
        if path.is_file():
            name = path.relative_to(stage).as_posix()
            if not name or "\\" in name or "\n" in name:
                fail(f"unsafe staged path: {name!r}")
            staged[name] = path

    required = {
        "module.prop", "skip_mount", "customize.sh", "service.sh", "action.sh",
        "uninstall.sh", "config.json", "README.md", "LICENSE",
        "THIRD_PARTY_LICENSES.csv", "FRONTEND-LICENSES.json", "SHA256SUMS",
        "META-INF/com/google/android/update-binary",
        "META-INF/com/google/android/updater-script",
        "scripts/control.sh", "scripts/supervisor.sh", "scripts/runtime.sh",
        "bin/octopus", "bin/octopus.sha256",
    }
    absent = required - staged.keys()
    if absent:
        fail(f"staging is missing required files: {sorted(absent)}")

    forbidden = {
        "licenses/NDK-NOTICE",
        "licenses/NDK-NOTICE.toolchain",
        "licenses/NDK-toolchains_llvm_prebuilt_linux-x86_64_NOTICE",
    }
    leaked = forbidden & staged.keys()
    if leaked:
        fail(f"build-toolchain notices must not be shipped in the Magisk module: {sorted(leaked)}")

    with zipfile.ZipFile(archive_path) as zf:
        infos = zf.infolist()
        names = [info.filename for info in infos]
        if len(names) != len(set(names)):
            fail("ZIP contains duplicate entry names")
        if set(names) != set(staged):
            fail(f"ZIP/staging file mismatch; missing={sorted(set(staged)-set(names))}, extra={sorted(set(names)-set(staged))}")
        bad = zf.testzip()
        if bad:
            fail(f"ZIP CRC failure: {bad}")

        info_by_name = {info.filename: info for info in infos}
        for name, info in info_by_name.items():
            path = PurePosixPath(name)
            if path.is_absolute() or ".." in path.parts or path.as_posix() != name or "\\" in name:
                fail(f"unsafe ZIP path: {name!r}")
            mode = info.external_attr >> 16
            if not stat.S_ISREG(mode):
                fail(f"ZIP entry is not a regular file: {name}")
            expected_mode = stat.S_IMODE(staged[name].stat().st_mode)
            actual_mode = stat.S_IMODE(mode)
            if actual_mode != expected_mode:
                fail(f"mode mismatch for {name}: {actual_mode:o} != {expected_mode:o}")

        sums = zf.read("SHA256SUMS").decode("ascii").splitlines()
        listed = {}
        for line in sums:
            fields = line.split("  ", 1)
            if len(fields) != 2 or len(fields[0]) != 64 or fields[1] in listed:
                fail(f"invalid or duplicate SHA256SUMS entry: {line!r}")
            try:
                int(fields[0], 16)
            except ValueError:
                fail(f"invalid SHA-256 digest in SHA256SUMS: {line!r}")
            listed[fields[1]] = fields[0].lower()
        runtime_names = {name for name in names if not name.startswith("META-INF/") and name != "SHA256SUMS"}
        if set(listed) != runtime_names:
            fail(f"SHA256SUMS coverage mismatch; missing={sorted(runtime_names-set(listed))}, extra={sorted(set(listed)-runtime_names)}")
        for name, expected in listed.items():
            actual = sha256(zf.read(name))
            if actual != expected:
                fail(f"SHA-256 mismatch: {name}")

        binary_hash = sha256(zf.read("bin/octopus"))
        dedicated = zf.read("bin/octopus.sha256").decode("ascii").split()
        if len(dedicated) < 2 or dedicated[0].lower() != binary_hash:
            fail("dedicated bin/octopus.sha256 does not match the binary")
        if not zf.read("config.json").decode("utf-8").find("127.0.0.1") >= 0:
            fail("module config does not bind to localhost by default")
        print(f"PASS: ZIP CRC, safe paths, exact file list, modes and checksums ({len(names)} files)")


if __name__ == "__main__":
    main()
