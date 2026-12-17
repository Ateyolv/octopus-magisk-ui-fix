#!/usr/bin/env python3
"""Create a new Magisk ZIP while preserving Unix payload permissions."""
from pathlib import Path
import stat
import sys
import zipfile


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: create_magisk_zip.py STAGING_DIRECTORY OUTPUT_ZIP")
    root, output = Path(sys.argv[1]), Path(sys.argv[2])
    if not root.is_dir():
        raise SystemExit(f"staging directory does not exist: {root}")
    if output.exists():
        raise SystemExit(f"refusing to overwrite existing ZIP: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    files = sorted(path for path in root.rglob("*") if path.is_file())
    if not files:
        raise SystemExit("staging directory is empty")
    with zipfile.ZipFile(output, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in files:
            name = path.relative_to(root).as_posix()
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | stat.S_IMODE(path.stat().st_mode)) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, path.read_bytes())
    print(f"Created new ZIP with {len(files)} files: {output}")


if __name__ == "__main__":
    main()
