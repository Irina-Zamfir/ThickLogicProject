"""Builds collect/index.html (the answer-collection page) from template.html and question-bank.json.

    python collect/build.py      (run from /verification)
"""
import json
from pathlib import Path

HERE = Path(__file__).parent
bank = json.loads((HERE.parent / "question-bank.json").read_text(encoding="utf-8"))
bank = {k: v for k, v in bank.items() if not k.startswith("_")}
data = json.dumps(bank, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
html = (HERE / "template.html").read_text(encoding="utf-8")
assert html.count("/*BANK*/") == 1
(HERE / "index.html").write_text(html.replace("/*BANK*/", data), encoding="utf-8")
print(f"wrote {HERE / 'index.html'}")
