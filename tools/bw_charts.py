#!/usr/bin/env python3
"""Read the makers' own charts of the black and white films, to check the app against.

    python3 tools/bw_charts.py DIR      DIR holds the data sheets; needs pymupdf, numpy, colour-science

Writes sources/black-and-white/charts/*.csv. The sheets are the makers' documents and are
not in this repository. SHEETS says where each one is and which edition this was written for.
Most charts are drawn in lines, so their points are exactly those the maker drew. Four are
pictures and are traced. Every axis is calibrated on the chart's own printed lines.
(The sharpness chart of Tri-X has its own reader, kodak_mtf.py.)
"""
import hashlib, sys
from pathlib import Path

import numpy as np
import pymupdf

SHEETS = {
    "tmax": ("f4016.pdf", "00518d7d1e296d6065f6e41ea3db999e5d8714679fb3d2b76d9a49eb207113be",
             "https://kodakprofessional.com/sites/default/files/wysiwyg/pro/resources/f4016_TMax_100.pdf"),
    "doublex": ("kodak2022.pdf", "5ac74c3084d36170b0eaaa85606df3c7a866406155fbc0c43dd5b3c7b2e0e839",
                "https://www.kodak.com/content/products-brochures/Film/DOUBLEX-Technical-Data-EN.pdf"),
    # The edition of 2003 has the same charts of sensitivity and sharpness, drawn in lines.
    "doublex2003": ("5222-Double-X.pdf", "a024aaaad202b9ee13edc4f160e0a77981ada5c83c94bad6985c719897545d71",
                    "https://juneleung.github.io/filmdoc/Kodak/BW/5222-Double-X.pdf"),
    "acros": ("acros2.pdf", "afb5e24db0d9b7a219b6682b640237a525b7927e8cf1b95ba2299c0be6385cdd",
              "https://asset.fujifilm.com/www/ca/files/2020-07/fb477bd9803b3c27ab592edcf9f3567c/AF3-0258E_PIB-NEOPAN-100-ACROSII-135-3_data-sheet.pdf"),
    "apx": ("apx400.pdf", "dbce281b8618e6ba96897917482cb5e17933d1c4d499e7f9f056233eb2a4143a",
            "https://125px.com/docs/film/agfa/apx400.pdf"),
}


def sheet(name):
    f, sha, url = SHEETS[name]
    data = (Path(sys.argv[1]) / f).read_bytes()
    assert hashlib.sha256(data).hexdigest() == sha, f"{f} is not the edition this was written for: {url}"
    return pymupdf.open(stream=data)


def lines(page, across, frame):
    """Where straight lines stand on the page: x of upright ones, or y of level ones."""
    out = set()
    for d in page.get_drawings():
        for kind, *p in d["items"]:
            if kind == "l":
                ends = [(p[0], p[1])]
            elif kind == "re":
                r = p[0]
                ends = [(r.tl, r.tr), (r.bl, r.br), (r.tl, r.bl), (r.tr, r.br)]
            else:
                continue
            for a, b in ends:
                if not (frame.contains(a) and frame.contains(b)):
                    continue
                if across and abs(a.x - b.x) < .05 < abs(a.y - b.y):
                    out.add(a.x)
                if not across and abs(a.y - b.y) < .05 < abs(a.x - b.x):
                    out.add(a.y)
    out = np.array(sorted(out))
    # A thin filled bar has two edges; its middle counts.
    return np.array([g.mean() for g in np.split(out, np.flatnonzero(np.diff(out) > .5) + 1)])


def scale(page, across, frame, marks, log=False, nearest=False):
    """From place on the page to value. `marks` are (about where, value); each one must
    have a line there. `nearest`: between the two next lines, as one reads by eye, for charts
    whose lines are unevenly drawn; otherwise the best even scale through all of them."""
    have = lines(page, across, pymupdf.Rect(frame) + (-.6, -.6, .6, .6))
    at = np.array([have[np.argmin(abs(have - m))] for m, _ in marks])
    assert all(abs(a - m) < .5 for a, (m, _) in zip(at, marks)), (marks, at)
    v = np.array([v for _, v in marks], float)
    v = np.log10(v) if log else v
    k = np.polyfit(at, v, 1)
    off = abs(np.polyval(k, at) - v).max()
    print(f"    {'log ' if log else ''}scale through {len(at)} lines, at most {off:.4f} off an even one")
    o = np.argsort(at)
    f = (lambda p: np.interp(p, at[o], v[o])) if nearest else (lambda p: np.polyval(k, p))
    return (lambda p: 10 ** f(p)) if log else f


def points(drawing):
    """Along one drawn curve."""
    out = []
    for kind, *p in drawing["items"]:
        if kind == "l":
            out.append(np.array([p[0], p[1]]))
        elif kind == "c":
            t, p = np.linspace(0, 1, 25)[:, None], np.array(p)
            out.append((1 - t) ** 3 * p[0] + 3 * (1 - t) ** 2 * t * p[1] + 3 * (1 - t) * t * t * p[2] + t ** 3 * p[3])
    return np.concatenate(out)


def curve(page, box):
    """The drawing with this outline."""
    d = [d for d in page.get_drawings() if max(abs(a - b) for a, b in zip(d["rect"], box)) < .6]
    assert len(d) == 1, (box, len(d))
    return points(d[0])


def tidy(x, y):
    o = np.unique(np.round(x, 6), return_index=True)[1]
    return x[o], y[o]


out = Path(__file__).resolve().parent.parent / "sources/black-and-white/charts"


def save(name, head, *columns):
    out.mkdir(exist_ok=True)
    (out / f"{name}.csv").write_text(head + "\n" + "".join(",".join(f"{v:.4f}" for v in r) + "\n" for r in zip(*columns)))
    print(f"  {name}: {len(columns[0])} points, {columns[0][0]:.3f} to {columns[0][-1]:.3f}, {columns[1].min():.3f} to {columns[1].max():.3f}")


def drawn(name, head, page, box, x, y):
    p = curve(page, box)
    save(name, head, *tidy(x(p[:, 0]), y(p[:, 1])))


CURVE, SENS, MTF = "log_exposure_lux_seconds,density", "wavelength_nm,log_sensitivity", "cycles_per_mm,response_percent"


def picture(doc, page, size):
    for x in doc[page].get_images():
        pix = pymupdf.Pixmap(doc, x[0])
        if (pix.width, pix.height) == size:
            pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
            ink = 255 - np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)[..., :3].mean(2)
            if x[1]:  # it comes with a mask of what is see-through
                mask = pymupdf.Pixmap(doc, x[1])
                ink = ink * (np.frombuffer(mask.samples, np.uint8).reshape(mask.height, mask.width) / 255)
            return ink
    raise ValueError("no such picture")


def strokes(column, least=60):
    """(centre, thickness, upper edge) of each dark stroke down one column of pixels, by its ink."""
    dark = np.flatnonzero(column > least)
    out = []
    for run in np.split(dark, np.flatnonzero(np.diff(dark) > 1) + 1) if len(dark) else []:
        a = slice(max(run[0] - 1, 0), run[-1] + 2)
        ink = column[a]
        out.append(((np.arange(a.start, a.start + len(ink)) * ink).sum() / ink.sum(), ink.sum() / 255, run[-1] + .5 - (column[run].sum() + column[a.start]) / 255))
    return out


def tmax():
    p = sheet("tmax")[7]
    x = scale(p, True, (355.6, 57, 540.1, 241.5), [(355.6, -4), (392.5, -3), (429.4, -2), (466.3, -1), (503.2, 0), (540.0, 1)])
    y = scale(p, False, (355.6, 57, 540.1, 241.5), [(57.0, 4), (103.1, 3), (149.2, 2), (195.4, 1), (241.5, 0)])
    for t, top in (("6", 159.2), ("7.5", 141.5), ("10", 118.9)):
        drawn(f"tmax100-d76-{t}min", CURVE, p, (387.0, top, 527.1, {"6": 231.9, "7.5": 231.7, "10": 231.2}[t]), x, y)
    x = scale(p, True, (74.6, 498.5, 275.2, 650), [(74.6 + 20.1 * i, 250 + 50 * i) for i in range(10)])  # the frame's right side is not on the grid
    y = scale(p, False, (74.6, 498.5, 275.2, 650), [(498.5, 2), (536.4, 1), (574.2, 0), (612.1, -1), (650.0, -2)])
    drawn("tmax100-sensitivity-d0.3", SENS, p, (134.9, 517.4, 255.5, 640.5), x, y)
    drawn("tmax100-sensitivity-d1.0", SENS, p, (134.9, 555.3, 243.4, 636.7), x, y)
    x = scale(p, True, (71.1, 260.1, 273.7, 413.2), [(71.2, 1), (92.8, 2), (105.5, 3), (114.8, 4), (121.5, 5), (142.9, 10), (165.5, 20), (194.4, 50), (216.1, 100), (237.5, 200), (273.7, 600)], log=True, nearest=True)
    y = scale(p, False, (71.1, 260.1, 273.7, 413.2), [(260.1, 200), (279.4, 100), (289.9, 70), (299.6, 50), (314.3, 30), (326.1, 20), (346.2, 10), (356.5, 7), (366.7, 5), (380.9, 3), (393.5, 2), (413.1, 1)], log=True, nearest=True)
    drawn("tmax100-mtf", MTF, p, (99.0, 275.7, 229.1, 307.1), x, y)


def apx():
    p = sheet("apx")[1]
    x = scale(p, True, (65.5, 93.3, 274.9, 263), [(85.3, 400), (113.6, 450), (141.9, 500), (170.2, 550), (198.4, 600), (226.7, 650), (255.0, 700)])
    y = scale(p, False, (65.5, 93.3, 274.9, 263), [(93.3, 2), (121.6, 1.5), (149.8, 1), (178.1, .5), (206.4, 0), (234.7, -.5), (262.9, -1)])
    drawn("apx400-sensitivity-d1.0", SENS, p, (73.95, 111.4, 235.1, 262.55), x, y)
    x = scale(p, True, (65.5, 321, 274.8, 462.3), [(65.5, 2), (88.9, 3), (114.6, 5), (152.2, 10), (188.3, 20), (210.9, 30), (237.1, 50), (274.8, 100)], log=True, nearest=True)
    y = scale(p, False, (65.5, 321, 274.8, 462.3), [(321.1, 150), (342.4, 100), (378.5, 50), (405.3, 30), (427.7, 20), (462.2, 10)], log=True, nearest=True)
    drawn("apx400-mtf", MTF, p, (66.9, 337.2, 258.5, 420.0), x, y)
    x = scale(p, True, (66, 523.6, 274.5, 629.2), [(66.1, -4), (83.0, -3.5), (100.4, -3), (117.8, -2.5), (135.2, -2), (152.6, -1.5), (170.0, -1), (187.4, -.5), (204.8, 0), (222.2, .5), (239.6, 1), (257.0, 1.5), (274.4, 2)])
    y = scale(p, False, (66, 523.6, 274.5, 629.2), [(523.8, 3), (541.5, 2.5), (559.0, 2), (576.6, 1.5), (594.2, 1), (611.8, .5), (629.1, 0)])
    drawn("apx400-curve", CURVE, p, (66.8, 529.0, 274.2, 624.0), x, y)


def doublex():
    # The curve is a picture. Follow the five curves from the right, where they are apart.
    ink = picture(sheet("doublex"), 2, (734, 751))
    col, row = ink[90:680].mean(0), ink[:, 110:660].mean(1)
    side = [strokes(np.where(np.arange(734) // 60 == k, col, 0), 200)[0][0] for k in (1, 11)]
    ends = [strokes(np.where(np.arange(751) // 60 == k, row, 0), 200)[0][0] for k in (1, 11)]
    x, y = (lambda v: -3 + 4 * (v - side[0]) / (side[1] - side[0])), (lambda v: 4 - 4 * (v - ends[0]) / (ends[1] - ends[0]))
    ticks = [strokes(ink[150:640, round(side[0]) + 5].astype(float))[i][0] + 150 for i in (0, 1, 2)]
    print("    the marks at 3, 2 and 1 read", *(f"{y(t):.4f}" for t in ticks))
    now = [strokes(ink[290:500, 466])[i][0] + 290 for i in range(5)]
    thick = np.median([t for c in range(300, 460) for _, t, _ in strokes(ink[380:660, c])])
    way, merged = [], 0
    for c in range(466, round(side[0]) + 2, -1):
        got = [(m + 100, t, e + 100) for m, t, e in strokes(ink[100:660, c]) if t > 1]
        near = [min(got, key=lambda g: abs(g[0] - n)) for n in now]
        if near[2] == near[1]:
            break  # the longer times run into this curve
        at = near[2][0]
        if near[2] == near[3]:  # it is the upper edge of a stroke shared with the shorter times
            at, merged = near[2][2] + thick / 2, merged + 1
        way.append((x(c), y(at)))
        now = [n[0] for n in near[:2]] + [at] + [n[0] for n in near[3:]]
    print(f"    strokes are {thick:.2f} pixels thick, one pixel is {y(0) - y(1):.4f} of density; {merged} of {len(way)} columns read from an edge")
    a, b = np.array(way[::-1]).T
    save("doublex-d96-6.5min", CURVE, a, b)
    p = sheet("doublex2003")[2]
    x = scale(p, True, (325.6, 169.8, 548.1, 314.6), [(325.9 + 22.19 * i, 250 + 50 * i) for i in range(11)])
    y = scale(p, False, (325.6, 169.8, 548.1, 314.6), [(170.0 + 7.238 * i, 3 - .2 * i) for i in range(0, 21, 5)])
    drawn("doublex-sensitivity-d0.3", SENS, p, (392.55, 197.65, 512.36, 296.45), x, y)
    # Red dashes, traced by their colour: down the columns, and along the rows where it falls steeply.
    clip, z = pymupdf.Rect(400, 244, 509, 305), 30
    pix = p.get_pixmap(matrix=pymupdf.Matrix(z, z), clip=clip)
    rgb = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, 3).astype(float)
    red = np.clip((rgb[..., 0] - rgb[..., 1] - 60) * 2, 0, 255)
    steep = round(((325.9 + 22.19 * (638 - 250) / 50) - pix.x / z) * z)
    way = [(c, r[0][0]) for c in range(steep) if len(r := strokes(red[:, c])) == 1]
    fall = [(r[0][0], c) for c in range(red.shape[0]) if len(r := strokes(red[c, steep:])) == 1]
    way += [(c + steep, r) for c, r in fall if r > way[-1][1] and c > 0]
    a, b = np.array(way).T
    a, b = tidy(x((a + .5 + pix.x) / z), y((b + .5 + pix.y) / z))
    keep = np.arange(0, len(a), 6)
    save("doublex-sensitivity-d1.0", SENS, a[keep], b[keep])
    fine = lambda at, step: [(at + step * np.log10(k) + step * d, k * 10 ** d) for d in range(3) for k in range(1, 10)]
    x = scale(p, True, (53, 416.3, 276.6, 563.1), fine(53.4, 74.27) + [(276.14, 1000)], log=True, nearest=True)
    y = scale(p, False, (53, 416.3, 276.6, 563.1), [(563.0 - 48.83 * d - 48.83 * np.log10(k), k * 10 ** d) for d in range(3) for k in range(1, 10)] + [(416.5, 1000)], log=True, nearest=True)
    drawn("doublex2003-mtf", MTF, p, (82.8, 458.1, 201.7, 507.0), x, y)

    # The sharpness chart of today's edition is a picture, and not quite the one of 2003:
    # up to 6% lower around 8 cycles/mm. It goes with the curve above, so it is the one used.
    ink = picture(sheet("doublex"), 1, (741, 615))
    up = np.array([m for m, *_ in strokes(ink[185:215].mean(0), 150)])
    # These lines are complete only right of the curve; the text covers those at 3% and 2%.
    flat = np.array([m for m, *_ in strokes(ink[:540, 102:158].mean(1), 150)] + [m + 420 for m, *_ in strokes(ink[420:480, 610:700].mean(1), 150)])
    fv, rv = [1, 2, 3, 4, 5, 10, 20, 50, 100, 200, 600], [200, 100, 70, 50, 30, 20, 10, 7, 5, 3, 2, 1]
    flat.sort()
    assert len(up) == len(fv) and len(flat) == len(rv), (up, flat)
    way = [(184, 109.5)]
    for c in range(185, 541):
        near = [m + 70 for m, t, _ in strokes(ink[70:320, c], 90) if t < 9]
        near = [m for m in near if abs(flat - m).min() > 2.5 and abs(up - c).min() > 1.5]
        last = np.array(way[-14:])
        guess = np.polyval(np.polyfit(last[:, 0], last[:, 1], 1), c) if len(way) > 13 else way[-1][1]
        m = min(near, key=lambda v: abs(v - guess), default=guess + 9)
        if abs(m - guess) < 3:
            way.append((c, m))
    c, r = np.array(way[1:]).T
    save("doublex-mtf", MTF, 10 ** np.interp(c, up, np.log10(fv)), 10 ** np.interp(r, flat, np.log10(rv)))


def acros():
    """Both charts are pictures."""
    doc = sheet("acros")
    steps = lambda at, v: (np.polyfit(at, v, 1), abs(np.polyval(np.polyfit(at, v, 1), at) - v).max())
    level = lambda column, away: [s for s in strokes(column, 128) if abs(s[0] - away).min() > 4]

    # The curve for 10 minutes, the third of four from above, from the right, where they are apart.
    ink = picture(doc, 2, (913, 652))
    up = np.array([m for m, *_ in strokes(ink[110:128].mean(0), 100)][-11:])
    flat = np.array([m for m, *_ in strokes(ink[:, 115:178].mean(1), 100)][-7:])  # above them is the title
    (kx, ex), (ky, ey) = steps(up, np.arange(-4, 1.1, .5)), steps(flat, np.arange(3, -.1, -.5))
    print(f"    scales through {len(up)} and {len(flat)} lines, at most {ex:.4f} and {ey:.4f} off even ones")
    paths = [[(804, m)] for m in (185., 247., 298., 408.)]
    for c in range(803, 253, -1):
        # Not where a curve touches a printed line: that would pull it aside.
        got = {m + 105: t for m, t, _ in level(ink[105:552, c], flat - 105)} if abs(up - c).min() > 3 else {}
        for path in paths:  # each goes on as it went, also where printed lines hide it
            last = np.array(path[-12:])
            guess = np.polyval(np.polyfit(last[:, 0], last[:, 1], 1), c) if len(path) > 12 else path[-1][1]
            near = min(got, key=lambda g: abs(g - guess), default=1e9)
            if abs(near - guess) < 4 and got[near] < 8:  # thicker: a letter
                path.append((c, near))
    way = paths[2][1:]
    a, b = np.array(way[::-1]).T
    save("acros2-microfine-10min", CURVE, np.polyval(kx, a), np.maximum.accumulate(np.polyval(ky, b)))

    # Colour: down the columns, and across the rows where the line stands almost upright.
    ink = picture(doc, 2, (808, 769))
    up = np.array([m for m, *_ in strokes(ink[80:200].mean(0), 100) if 120 < m < 780])
    flat = np.array([m for m, *_ in strokes(ink[:, 680:750].mean(1), 100)][1:3])  # one decade apart
    kx, ex = steps(up, [400, 500, 600, 700])
    print(f"    scale through {len(up)} lines, at most {ex:.3f} nm off an even one; one pixel is {kx[0]:.2f} nm or {1 / np.ptp(flat):.4f}")
    way, last = [], 416
    for c in range(135, 660):
        got = [m + 285 for m, t, _ in strokes(ink[285:472, c], 128)] if abs(up - c).min() > 4 else []
        if got and np.polyval(kx, c) < 649.3:
            last = min(got, key=lambda g: abs(g - last))
            way.append((c, last))
    way.insert(0, (up[0], way[0][1]))  # it begins at the line for 400 nm, level
    for r in range(378, 557):
        if abs(r - flat[1]) > 4:
            way.append((strokes(ink[r, 645:700], 128)[0][0] + 645, r))
    a, b = np.array(way).T
    nm, v = tidy(np.polyval(kx, a), (flat[1] - b) / np.ptp(flat))
    save("acros2-spectrogram", SENS, nm, v)
    # Fujifilm calls it a "spectrogram to daylight (5400K)": what the film records is its own
    # sensitivity times that light. Without the light it is the sensitivity.
    import colour
    day = colour.sd_CIE_illuminant_D_series(colour.temperature.CCT_to_xy_CIE_D(5400 * 1.4388 / 1.4380))
    save("acros2-sensitivity", SENS, nm, v - np.log10(np.interp(nm, day.wavelengths, day.values) / 100))


if __name__ == "__main__":
    for f in (tmax, apx, doublex, acros):
        print(f.__name__)
        f()
