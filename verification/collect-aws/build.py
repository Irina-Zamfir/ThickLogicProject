"""Builds the AWS version of Memory Pairs.

    python collect-aws/build.py https://<your-function-url>.lambda-url.<region>.on.aws/

Writes collect-aws/dist/site.zip (upload to Amplify Hosting) and
collect-aws/dist/lambda.zip (upload to the Lambda function).
"""
import json, shutil, subprocess, sys, zipfile
from pathlib import Path

HERE = Path(__file__).parent
DIST = HERE / "dist"
DIST.mkdir(exist_ok=True)

# Bundle the TypeScript scorer (../src) into one plain-JS file for Node and Lambda.
npx = shutil.which("npx") or shutil.which("npx.cmd")
subprocess.run([npx, "rolldown", "collect-aws/verify-entry.ts", "--format", "esm", "--platform", "node",
                "--file", "collect-aws/lambda/verification.mjs", "--no-code-splitting"],
               cwd=HERE.parent, check=True, capture_output=True)

api = sys.argv[1] if len(sys.argv) > 1 else ""
if api and not api.startswith("https://"):
    sys.exit("The Function URL must start with https://")

bank = json.loads((HERE.parent / "question-bank.json").read_text(encoding="utf-8"))
bank = {k: v for k, v in bank.items() if not k.startswith("_")}

html = (HERE / "template.html").read_text(encoding="utf-8")
assert html.count("/*API*/") == 1
if api:
    html = html.replace("/*API*/", api)
(DIST / "index.html").write_text(html, encoding="utf-8")

with zipfile.ZipFile(DIST / "lambda.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for f in ("index.mjs", "handler.mjs", "defense.mjs", "verification.mjs"):
        z.write(HERE / "lambda" / f, f)
    z.writestr("bank.json", json.dumps(bank, ensure_ascii=False))

with zipfile.ZipFile(DIST / "site.zip", "w", zipfile.ZIP_DEFLATED) as z:
    z.write(DIST / "index.html", "index.html")

print(f"wrote {DIST / 'index.html'} and site.zip" + ("" if api else "  (no API url yet: the page will say it isn't connected)"))
print(f"wrote {DIST / 'lambda.zip'}")
