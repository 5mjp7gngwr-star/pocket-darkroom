#!/usr/bin/env python3
"""Collect licence texts of the crates linked into the WASM module."""
import json, subprocess
from pathlib import Path
root = Path(__file__).resolve().parent.parent
tree = subprocess.run(["cargo", "tree", "-p", "pd-engine", "-e", "normal", "--target", "wasm32-unknown-unknown", "--prefix", "none", "-f", "{p}"],
                      cwd=root / "engine", capture_output=True, text=True, check=True).stdout
used = {tuple(l.split()[:2]) for l in tree.splitlines() if l and "(/" not in l}
meta = json.loads(subprocess.run(["cargo", "metadata", "--format-version", "1"], cwd=root / "engine", capture_output=True, text=True, check=True).stdout)
out = []
for p in sorted(meta["packages"], key=lambda p: p["name"]):
    if (p["name"], "v" + p["version"]) not in used: continue
    d = Path(p["manifest_path"]).parent
    files = sorted(f for f in d.iterdir() if f.is_file() and f.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "UNLICENSE")))
    if not files:  # alloc-stdlib ships without one; this copy is from its repository
        files = [root / f"tools/{p['name']}.LICENSE"]
    mit = [f for f in files if "MIT" in f.name.upper()] or files
    out.append(f"{'=' * 78}\n{p['name']} {p['version']}  ({p['license']})\n{p['repository'] or ''}\n\n" + "\n".join(f.read_text(errors="replace") for f in mit[:1]))
(root / "web/THIRD_PARTY.txt").write_text("\n".join(out))
print(len(out), "crates")
