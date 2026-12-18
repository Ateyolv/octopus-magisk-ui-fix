#!/usr/bin/python3
"""Keep compiler probes from deleting a proot /dev/null placeholder."""
import os, subprocess, sys, tempfile
from pathlib import Path
compiler = os.environ.get('OCTOPUS_REAL_CC')
if not compiler:
    raise SystemExit('OCTOPUS_REAL_CC must point to the real compiler')
with tempfile.TemporaryDirectory(prefix='octopus-cc-') as directory:
    args = []
    for i, arg in enumerate(sys.argv[1:]):
        if arg in ('/dev/null', '-o/dev/null'):
            target = Path(directory) / ('discard-' + str(i))
            target.touch()
            args.append(('-o' if arg.startswith('-o') else '') + str(target))
        else:
            args.append(arg)
    raise SystemExit(subprocess.call([compiler] + args))
