#!/usr/bin/env python3
"""Write the lists of files kept for offline use into web/sw.js and web/original/sw.js.

Run it after any change in web/; `--check` only verifies the list.
"""
import hashlib, json, re, sys
from pathlib import Path
web = Path(__file__).resolve().parent.parent / "web"
SKIP = ("sw.js", "original/", "data/profiles/", "data/luts/", "data/filters/")  # source data for the baker and the speed test
files = {}
for f in sorted(p for p in web.rglob("*") if p.is_file()):
    n = f.relative_to(web).as_posix()
    if not n.startswith(SKIP):
        files[n] = hashlib.sha256(f.read_bytes()).hexdigest()[:16]
first = "data/film/kodak_portra_400.bin"
rest = {k: v for k, v in files.items() if (k.startswith("data/film/") and k != first) or k.endswith(".txt") or k == "LICENSE" or k.startswith("test")}
app = {k: v for k, v in files.items() if k not in rest}
original = {f.relative_to(web).as_posix(): hashlib.sha256(f.read_bytes()).hexdigest()[:16]
            for f in sorted((web / "original").rglob("*")) if f.is_file() and f.name != "sw.js" and "__pycache__" not in f.parts}
original |= {n: files[n] for n in ("lab.js", "output.js", "private.js", "pkg/pd_engine.js", "pkg/pd_engine_bg.wasm", "NOTICE.txt", "LICENSE", "data/SPEKTRAFILM_LICENSE.txt")}

size = lambda d: sum((web / k).stat().st_size for k in d) / 1e6
stale = False
for sw, lists in ((web / "sw.js", {"app": app, "rest": rest}), (web / "original/sw.js", {"app": original})):
    old = sw.read_text()
    new = re.sub(r"/\*FILES\*/.*?/\*END\*/", lambda _: f"/*FILES*/const FILES = {json.dumps(lists)};/*END*/", old, flags=re.S)
    stale |= new != old
    if "--check" not in sys.argv:
        sw.write_text(new)
        print(sw.relative_to(web), ", ".join(f"{k} {len(d)} files {size(d):.1f} MB" for k, d in lists.items()))
if "--check" in sys.argv:
    print("FAIL run tools/precache.py" if stale else "ok   offline file lists are current")
    sys.exit(stale)
