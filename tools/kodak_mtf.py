#!/usr/bin/env python3
"""Read the MTF chart of Tri-X 400 from Kodak's own data sheet, to check the app's sharpness.

    python3 tools/kodak_mtf.py f4017_trix_320400.pdf      needs pymupdf and numpy

F-4017, October 2021, page 8, https://kodakprofessional.com/sites/default/files/wysiwyg/film/f4017_trix_320400.pdf
The chart is drawn in lines, not pixels, so its points are read as exactly as Kodak drew them.
Both axes are logarithmic. They are calibrated on their own printed numbers.
"""
import hashlib, sys
from pathlib import Path

import numpy as np
import pymupdf

SHA = "1d86b030cf7a8502e6f1414c630fa2cda30b68df53f49bccccce73c9c6562078"  # as recorded by Negs, sources/black-and-white/negs/recipe.json
data = Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(data).hexdigest() == SHA, "not the edition this was written for"
page = pymupdf.open(stream=data)[7]
drawn = [d for d in page.get_drawings() if d["color"]]
frame = next(d["rect"] for d in drawn if d["items"][0][0] == "re" and d["rect"].width > 150 and d["rect"].y1 < 250)
roomy = frame + (-.5, -.5, .5, .5)
inside = [d for d in drawn if roomy.contains(d["rect"].tl) and roomy.contains(d["rect"].br)]


def rules(numbers, across):
    """Where the line of each printed number stands, in points on the page."""
    at = {}
    for x0, y0, x1, y1, word, *_ in page.get_text("words"):
        x, y = (x0 + x1) / 2, (y0 + y1) / 2
        here = frame.y1 < y < frame.y1 + 14 and frame.x0 - 6 < x < frame.x1 + 8 if across else frame.x0 - 18 < x < frame.x0 and frame.y0 - 6 < y < frame.y1 + 6
        if here and word.isdigit():
            at[int(word)] = x if across else y
    assert set(at) == set(numbers), at
    lines = [frame.x0, frame.x1] if across else [frame.y0, frame.y1]
    for d in inside:
        r = d["rect"]
        if len(d["items"]) == 1 and d["items"][0][0] == "l" and (r.width < .1 and r.height > 8 if across else r.height < .1 and r.width > 8):  # the short ticks have no number
            lines.append(r.x0 if across else r.y0)
    rule = {n: min(lines, key=lambda v: abs(v - p)) for n, p in at.items()}
    assert all(abs(rule[n] - at[n]) < 6 for n in at) and len({round(v, 1) for v in rule.values()}) == len(at), (at, rule)
    return rule, at


curve = [d for d in inside if any(i[0] == "c" for i in d["items"])]
assert len(curve) == 1
points = []
for kind, *p in curve[0]["items"]:
    p = np.array(p)
    t = np.linspace(0, 1, 17)[:, None]
    points.append(p[0] + t * (p[1] - p[0]) if kind == "l" else (1 - t) ** 3 * p[0] + 3 * (1 - t) ** 2 * t * p[1] + 3 * (1 - t) * t * t * p[2] + t ** 3 * p[3])
x, y = np.concatenate(points).T
order = np.unique(x, return_index=True)[1]
x, y = x[order], y[order]

axes = rules((1, 2, 3, 4, 5, 10, 20, 50, 100, 200, 600), True), rules((1, 2, 3, 5, 7, 10, 20, 30, 50, 70, 100, 200), False)


def between(v, rule):
    """Against the two nearest lines, as one reads a chart by eye."""
    n, p = np.array(sorted(rule.items(), key=lambda i: i[1])).T
    return 10 ** np.interp(v, p, np.log10(n))


def straight(v, rule):
    """Against the best even scale through all of them."""
    n, p = np.array(list(rule.items())).T
    return 10 ** np.polyval(np.polyfit(p, np.log10(n), 1), v)


ways = {"lines": [between(v, a[0]) for v, a in zip((x, y), axes)], "even": [straight(v, a[0]) for v, a in zip((x, y), axes)],
        "numbers": [straight(v, a[1]) for v, a in zip((x, y), axes)]}
print("cycles/mm   between lines   even scale   centres of the numbers (as FLX)")
for f in (2.6, 4, 8, 16, 24, 36, 50, 60, 70):
    print(f"{f:9}   " + "   ".join(f"{np.exp(np.interp(np.log(f), np.log(a), np.log(b))):10.1f}" for a, b in ways.values()))
print("ends at", *(f"{a[0]:.2f} to {a[-1]:.2f}" for a, b in ways.values()))
out = Path(__file__).resolve().parent.parent / "sources/black-and-white/kodak-f4017/trix400-mtf.csv"
out.parent.mkdir(exist_ok=True)
a, b = ways["lines"]
c, d = ways["even"]
g, h = ways["numbers"]
out.write_text("cycles_per_mm,response_percent,even_scale_cycles_per_mm,even_scale_percent,numbers_cycles_per_mm,numbers_percent\n"
               + "".join(",".join(f"{v:.3f}" for v in r) + "\n" for r in zip(a, b, c, d, g, h)))
print(len(a), "points in", out)
