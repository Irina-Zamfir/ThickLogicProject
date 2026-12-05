"""Bundles the AI scorer for the local site.

    python collect-aws/build.py        (from /verification)

Turns the TypeScript scorer (../src, via verify-entry.ts) into one plain-JS file,
collect-aws/lambda/verification.mjs, which local.mjs loads. Run it again after changing ../src.
"""
import shutil, subprocess
from pathlib import Path

HERE = Path(__file__).parent
npx = shutil.which("npx") or shutil.which("npx.cmd")
subprocess.run([npx, "rolldown", "collect-aws/verify-entry.ts", "--format", "esm", "--platform", "node",
                "--file", "collect-aws/lambda/verification.mjs", "--no-code-splitting"],
               cwd=HERE.parent, check=True, capture_output=True)
print(f"wrote {HERE / 'lambda' / 'verification.mjs'}")
