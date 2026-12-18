#!/usr/bin/python3
import json, os, subprocess, sys, tempfile
from pathlib import Path
root = Path(__file__).resolve().parents[1]
compiler = str(root / 'packaging/android-cc.sh') if os.environ.get('OCTOPUS_CC_KIND') == 'android' else '/usr/lib/llvm-18/bin/clang'
with tempfile.TemporaryDirectory(prefix='octopus-cc-') as tmp:
    args = []
    changed = False
    for i, arg in enumerate(sys.argv[1:]):
        if arg == '/dev/null' or arg == '-o/dev/null':
            target = str(Path(tmp) / ('null-' + str(i)))
            Path(target).touch()
            args.append('-o' + target if arg.startswith('-o') else target)
            changed = True
        else:
            args.append(arg)
    if changed:
        with (root / 'validation/cc-null-probes.jsonl').open('a') as report:
            report.write(json.dumps({'kind':os.environ.get('OCTOPUS_CC_KIND','linux'),'null_operand_replaced':True}) + '\n')
    raise SystemExit(subprocess.call([compiler] + args))
