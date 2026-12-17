#!/usr/bin/env python3
"""Run focused tests on an extracted module ZIP with a fake Magisk installer."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: test_magisk_zip.py MODULE_ZIP")
    archive = Path(sys.argv[1]).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="octopus-magisk-zip-test-") as temporary:
        root = Path(temporary)
        module = root / "module"
        module.mkdir()
        with zipfile.ZipFile(archive) as zf:
            zf.extractall(module)
        (module / "bin/octopus").chmod(0o755)
        for name in ("customize.sh", "service.sh", "action.sh", "uninstall.sh", "scripts/control.sh", "scripts/runtime.sh", "scripts/supervisor.sh"):
            path = module / name
            path.chmod(0o755)
            subprocess.run(["sh", "-n", str(path)], check=True)
        subprocess.run(["sh", "packaging/magisk/scripts/test-installer.sh"], check=True)
        env = {
            "PATH": "/usr/bin:/bin",
            "RUNNER_TEMP": str(root),
        }
        subprocess.run(["sh", "packaging/test_module_payload.sh", str(module)], check=True, env=env)
        print("PASS: extracted ZIP scripts parse and final module installer checks pass")


if __name__ == "__main__":
    main()
