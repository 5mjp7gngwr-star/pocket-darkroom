#!/usr/bin/env python3
"""Write the list of files kept for offline use into web/sw.js.

Run it after any change in web/; `--check` only verifies the list.
"""
import hashlib, json, re, sys
from pathlib import Path
web = Path(__file__).resolve().parent.parent / "web"
SKIP = ("sw.js", "data/profiles/", "data/luts/", "data/filters/")  # source data for the baker and the speed test
files = {}
for f in sorted(p for p in web.rglob("*") if p.is_file()):
    n = f.relative_to(web).as_posix()
    if not n.startswith(SKIP):
        files[n] = hashlib.sha256(f.read_bytes()).hexdigest()[:16]
first = "data/film/kodak_portra_400.bin"
rest = {k: v for k, v in files.items() if (k.startswith("data/film/") and k != first) or k.endswith(".txt") or k == "LICENSE" or k.startswith("test")}
app = {k: v for k, v in files.items() if k not in rest}
sw = web / "sw.js"
old = sw.read_text()
new = re.sub(r"/\*FILES\*/.*?/\*END\*/", lambda _: f"/*FILES*/const FILES = {json.dumps({'app': app, 'rest': rest})};/*END*/", old, flags=re.S)
if "--check" in sys.argv:
    print("ok   offline file list is current" if new == old else "FAIL run tools/precache.py")
    sys.exit(new != old)
sw.write_text(new)
size = lambda d: sum((web / k).stat().st_size for k in d) / 1e6
print(f"app {len(app)} files {size(app):.1f} MB, rest {len(rest)} files {size(rest):.1f} MB")
