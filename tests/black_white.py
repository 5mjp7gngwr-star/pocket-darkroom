"""Black and white film against the manufacturers' published charts, in both engines.

    python black_white.py original DIR [photo.tif]    write the inputs, develop them with spektrafilm 0.3.4
    node black_white.mjs DIR                          the same in the fast engine
    python black_white.py report DIR [hp5.json]       every result; hp5.json is the Android project's
                                                      own reading of Ilford's chart, for checking only
    python black_white.py needed DIR                  what each setting made for spektrafilm is for

Densities are read inside the engines, where film and paper have been developed.
"""
import csv, json, os, sys, warnings
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
for n in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMBA_NUM_THREADS"):  # the work is shared out below
    os.environ.setdefault(n, "1")
import numpy as np

warnings.simplefilter("ignore")
root = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(root / "web/original"), str(root / "tests")]
what, out = sys.argv[1], Path(sys.argv[2])
charts = root / "sources/black-and-white/negs"
TRIX, HP5, PAPER = "kodak_trix400_d76_8min", "ilford_hp5_plus", "ilford_mgrc_deluxe_grade2"
GREY = 0.184  # the grey that spektrafilm exposes for
SIZES = {"12 MP": 35000 / 4032, "48 MP": 35000 / 8064}  # micrometres of film per pixel
FLAT = 1024
# Sharpness: line patterns in cycles per millimetre of film, faint ones as for any MTF.
LINES, FAINT, LONG = (2.4, 3, 4, 5, 6.5, 8, 10, 13, 16, 20, 24, 30, 36, 43, 50, 60, 71), .1, 3000
own = {s: json.loads((root / f"web/data/profiles/{s}.json").read_text())["data"] for s in (TRIX, HP5, PAPER)}


def chart(name):
    with open(charts / name) as f:
        return np.array(list(csv.reader(f))[1:], float)[:, :2].T


def curve(stock):
    d = own[stock]
    y = np.array(d["density_curves"])[:, 0]
    return np.array(d["log_exposure"]), y - y.min()


def images():
    from reference import scene
    ramp = GREY * 10 ** np.linspace(-3, 4, 3501)
    im = {"ramp": np.repeat(ramp[None, :, None], 3, 2).repeat(3, 0), "scene": scene()}
    for s in (TRIX, HP5):
        x, y = curve(s)
        im[f"one {s}"] = np.full((FLAT, FLAT, 3), GREY * 10 ** np.interp(1, y, x))
    for k, um in SIZES.items():
        for f in LINES:
            if f * um / 1000 < .5:  # finer lines than two pixels cannot be in a photo
                wave = GREY * (1 + FAINT * np.sin(2 * np.pi * f * um / 1000 * np.arange(LONG)))
                im[f"lines {f} at {k}"] = np.repeat(wave[None, :, None], 3, 2).repeat(3, 0)
    if len(sys.argv) > 3 and what == "original":
        import tifffile
        t = tifffile.imread(sys.argv[3])[..., :3]
        im["photo"] = t[t.shape[0] // 2 - 300:t.shape[0] // 2 + 300, t.shape[1] // 2 - 450:t.shape[1] // 2 + 450]
    return {k: np.ascontiguousarray(v, np.float32) for k, v in im.items()}


def jobs(names):
    still = dict(grain=0, halation=0, glare=False, ev=0, um=6.)
    j = [dict(still, name=f"film {s}", film=s, image="ramp", tap="film") for s in (TRIX, HP5)]
    j += [dict(still, name=f"paper {k}", film=TRIX, image="ramp", tap="paper", light=k) for k in (-1, 0, 1.2)]
    j += [dict(still, name=f"grain {s} {k}", film=s, image=f"one {s}", tap="film", um=um, grain=1) for s in (TRIX, HP5) for k, um in SIZES.items()]
    j += [dict(still, name=f"sharp {s} {i}", film=s, image=i, tap="film", um=SIZES[i[-5:]], halation=1) for s in (TRIX, HP5) for i in names if i.startswith("lines")]
    for s in (TRIX, HP5):
        for i in ("scene", "photo"):
            if i in names:
                for ev, h in ((0, 1), (1, 1), (-2, 1), (0, 0), (0, 5)):
                    j.append(dict(still, name=f"look {s} {i} {ev:+} EV, halation {h}", film=s, image=i, ev=ev, halation=h, print=True))
                j.append(dict(still, name=f"grey {s} {i}", film=s, image=i, halation=1, grain=1, glare=True, bytes=True))
                j.append(dict(still, name=f"tint {s} {i}", film=s, image=i, halation=1, grain=1, glare=True, tint=True))
                # Again in Python only, with true Gaussians in place of its fast approximation of wide blurs.
                j.append(dict(still, name=f"exact {s} {i} +0 EV, halation 1", film=s, image=i, halation=1, exact=True))
    return [dict(q, id=n) for n, q in enumerate(j)]


def original(j):
    """One job in spektrafilm, with the app's own settings and memory-saving order of work."""
    import api, strips
    from spektrafilm.runtime.stages.printing import PrintingStage as Stage
    im = np.fromfile(out / f"{j['image']}.f32", np.float32).reshape(j["shape"])
    c = {"camera.auto_exposure": False, "camera.film_format_mm": j["um"] * max(im.shape) / 1000, "print_render.glare.active": j["glare"],
         "film_render.grain.active": bool(j["grain"]), "film_render.halation.active": bool(j["halation"] or j.get("print")),
         "film_render.halation.halation_amount": float(j["halation"]), "enlarger.print_exposure": 10 ** j.get("light", 0)}
    if j["ev"]:
        c |= {"camera.exposure_compensation_ev": float(j["ev"]), "enlarger.print_exposure_compensation": False}
    c |= j.get("changes", {})
    photo, rows, seen = api.Photo(*im.shape[:2]), [], {"film": [], "paper": []}
    for y in range(0, len(im), photo.rows):
        strip = im[y:y + photo.rows]
        photo.part[:len(strip)] = strip
        photo.put(y, len(strip))
    # Read the densities on their way through the enlarger and out of the developer.
    light, develop = Stage._film_cmy_to_print_log_raw, Stage.develop
    if j.get("tap"):
        Stage._film_cmy_to_print_log_raw = lambda s, d: (seen["film"].append(d.copy()) if d.shape[:2] != (1, 1) else None, light(s, d))[1]
        Stage.develop = lambda s, x: (lambda d: (seen["paper"].append(d.copy()), d)[1])(develop(s, x))
    blur = strips.blur
    if j.get("exact"):
        from scipy.ndimage import gaussian_filter
        strips.blur = lambda x, sigma, out=None: blur(x, sigma, out) if sigma < 3 else gaussian_filter(x, sigma, output=strips.take_buffer(x.shape) if out is None else out, mode="nearest", truncate=6)
    try:
        if j.get("bytes"):
            api.develop(photo, j["film"], j.get("paper", PAPER), json.dumps(c), lambda *_: None, lambda *_: None, lambda y, d: rows.append(np.array(d)))
            return np.concatenate(rows)
        strips.process(api.settings(j["film"], j.get("paper", PAPER), c, im.shape[:2]), photo.frame, lambda y, s: rows.append(s))
    finally:
        strips.blur = blur
        Stage._film_cmy_to_print_log_raw, Stage.develop = light, develop
    if j.get("tap"):
        d = np.concatenate(seen[j["tap"]]).reshape(im.shape)
        return d.mean(2).astype(np.float32)  # each layer carries a third
    return np.concatenate(rows).astype(np.float32)


def rms(density, um):
    """Kodak's measure: density through a 48 um round opening, and its standard deviation times 1000."""
    r, n = 24 / um, int(np.ceil(24 / um)) + 1
    fine = (np.arange((2 * n + 1) * 16) + .5) / 16 - n - .5
    hole = (np.hypot(*np.meshgrid(fine, fine)) < r).reshape(2 * n + 1, 16, 2 * n + 1, 16).mean((1, 3))
    from scipy.signal import fftconvolve
    d = -np.log10(fftconvolve(10. ** -density, hole / hole.sum(), "valid"))
    return 1000 * d.std(), density.mean()


def response(density, stock, cycles, um):
    """How much of a line pattern is left on the film. As for the published charts, density
    is turned back into exposure with the film's own curve before the comparison."""
    x, y = curve(stock)
    row = density[1].astype(float)[400:-400]  # away from the ends
    k = np.searchsorted(y, 1e-4)
    light = 10 ** np.interp(row, y[k:], x[k:])
    t = 2 * np.pi * cycles * um / 1000 * np.arange(400, 400 + len(row))
    a, b, mean = np.linalg.lstsq(np.stack([np.sin(t), np.cos(t), np.ones_like(t)], 1), light, rcond=None)[0]
    return np.hypot(a, b) / mean / FAINT


failed = 0


def check(ok, text):
    global failed
    failed += not ok
    print("ok  " if ok else "FAIL", text)


def report():
    todo = json.loads((out / "jobs.json").read_text())
    by = {j["name"]: j for j in todo}
    prep = json.loads((charts / "preparation-report.json").read_text())
    base = {s: np.array(own[s]["base_density"])[0, 0] for s in own}
    ramp = np.linspace(-3, 4, 3501)
    by_file = lambda n, e: np.fromfile(out / f"{by[n]['id']}.{e}", np.float32).reshape(3, LONG, -1)[..., 0]

    def get(name, engine):
        j = by[name]
        f = out / f"{j['id']}.{engine}"
        if j.get("bytes"):
            v = np.fromfile(f, np.uint8)
            return v.reshape(*j["shape"][:2], -1)[..., :3].astype(int)
        v = np.fromfile(f, np.float32).astype(float)
        if j.get("tap"):  # the fast engine keeps black and white in its first channel
            return v.reshape(j["shape"])[..., 0] if engine == "fast" else v.reshape(j["shape"][:2])
        return v.reshape(j["shape"])

    for e in ("fast", "original"):
        x, y = chart("trix400-d76-8min.csv")
        film = get(f"film {TRIX}", e)[1]
        d = np.interp(x - prep["film_source_exposure_origin"], ramp, film) + base[TRIX] - y
        check(abs(d).max() < .01 * np.ptp(y), f"1 {e:8} Tri-X curve, {len(x)} points: worst {100 * abs(d).max() / np.ptp(y):.2f}% of the range ({abs(d).max():.4f} D), mean {100 * abs(d).mean() / np.ptp(y):.2f}%")
        x, y = chart("ilford-mgrc-grade2.csv")
        # What reaches the paper is the film's density, turned round about middle grey.
        pts = [(k + np.interp(0, ramp, film) - film, get(f"paper {k}", e)[1]) for k in (-1, 0, 1.2)]
        want, got, reach = x - prep["paper_source_exposure_origin"], np.full(len(x), np.nan), 0
        for a, b in pts:
            o = np.argsort(a)
            inside = (want >= a.min()) & (want <= a.max())
            v = np.interp(want, a[o], b[o])
            both = inside & ~np.isnan(got)
            reach = max(reach, abs(v - got)[both].max(initial=0))
            got[inside] = v[inside]
        d = got + base[PAPER] - y
        check(not np.isnan(d).any() and np.abs(d).max() < .01 * np.ptp(y), f"1 {e:8} Multigrade curve, {len(x)} points: worst {100 * np.abs(d).max() / np.ptp(y):.2f}% of the range ({np.abs(d).max():.4f} D), mean {100 * np.abs(d).mean() / np.ptp(y):.2f}%  (overlapping exposures agree to {reach:.1e} D)")
    wave, s = chart("trix400-sensitivity.csv")
    m = (wave >= 400) & (wave <= 650)
    import bw
    for e, v in (("fast", np.array(own[TRIX]["log_sensitivity"], float)[:, 0]), ("original", bw.profile(TRIX).data.log_sensitivity[:, 0])):
        d = np.interp(wave[m], own[TRIX]["wavelengths"], v) - s[m]
        d -= (d.max() + d.min()) / 2  # the height only sets the speed, which metering does here
        at = np.interp(wave[m], own[TRIX]["wavelengths"], v) - s[m] - prep["film_sensitivity_log_shift"]
        check(abs(at).max() < .03, f"2 {e:8} Tri-X colour sensitivity, {m.sum()} points: worst {abs(at).max():.4f} log units (shape alone {abs(d).max():.4f})")
    # The same from the engine's finished table: light of each chromaticity against the chart itself.
    if len(sys.argv) > 3:
        a = json.loads(Path(sys.argv[3]).read_text())["data"]
        x, y = np.array(a["log_exposure"], float), np.array(a["density_curves"], float)[:, 0]
        y = y - y.min()
        for e in ("fast", "original"):
            film = get(f"film {HP5}", e)[1]
            for text, lo, hi in (("where both were read from the chart", -2.03, 2.03), ("everything, with what both assume beyond the chart", -3, 4)):
                k = (x >= lo) & (x <= hi)
                d, size = np.interp(x[k], ramp, film) - y[k], np.ptp(y[k])
                i = abs(d).argmax()
                # The 1% is for the chart itself. Beyond it neither reading is one: both are assumptions.
                (check if hi < 3 else lambda ok, t: print(f"     for information: {t}"))(abs(d).max() < .01 * size, f"3 {e:8} HP5 curve, {text}: worst {100 * abs(d).max() / size:.2f}% of the range ({d[i]:+.4f} D at log exposure {x[k][i]:+.2f}), mean {100 * abs(d).mean() / size:.2f}%, {100 * (abs(d) < .01 * size).mean():.0f}% of points within 1%")
                if hi < 3:
                    moved = [(abs(np.interp(x[k] + m, ramp, film) - y[k]).max(), m) for m in np.arange(-.05, .051, .001)]
                    print(f"     for information: with one of the two moved by {min(moved)[1]:+.3f} log exposure the worst would be {100 * min(moved)[0] / size:.2f}%")
                    at = [np.interp(.1, c[f:], g[f:]) for c, g in ((film, ramp), (y, x)) for f in [np.searchsorted(c, 1e-3)]]
                    d = np.interp(x[k] - at[1] + at[0], ramp, film) - y[k]
                    print(f"     speed points {at[0]:.3f} and {at[1]:.3f} from mid-grey; lined up there the worst is {100 * abs(d).max() / size:.2f}%")
                    # With grain on, both engines add up the grain layers instead of reading the curve.
                    d = np.interp(x[k], own[HP5]["log_exposure"], np.array(own[HP5]["density_curves_layers"], float)[:, :, 0].sum(1)) - y[k]
                    check(abs(d).max() < .01 * size, f"3 {e:8} HP5 curve, the same with grain on (from the profile's layers): worst {100 * abs(d).max() / size:.2f}%")
    kodak = np.loadtxt(root / "sources/black-and-white/kodak-f4017/trix400-mtf.csv", delimiter=",", skiprows=1).T[:2]
    for s in (TRIX, HP5):
        for k, um in SIZES.items():
            rows = [(f, np.exp(np.interp(np.log(f), *np.log(kodak))), *(100 * response(by_file(f"sharp {s} lines {f} at {k}", e), s, f, um) for e in ("fast", "original")))
                    for f in LINES if f"sharp {s} lines {f} at {k}" in by]
            print(f"     {s}, sharpness at {k}, response in % (Kodak's chart is of Tri-X)\n     cycles/mm  Kodak   fast          original")
            for f, want, *got in rows:
                print(f"     {f:9} {want:6.1f} " + "  ".join(f"{g:6.1f} {100 * (g / want - 1):+5.1f}%" for g in got))
            # 12 MP pixels are too coarse for the finest lines: no blur without negative weights
            # can be within 5% of the chart up to 50 there. That part is shown, never as passed.
            fine = max(r[0] for r in rows) if k == "48 MP" else 1000 / um / 3.2
            for i, e in enumerate(("fast", "original")):
                off = {f: 100 * (got[i] / want - 1) for f, want, *got in rows if f <= fine}
                worst = max(off, key=lambda f: abs(off[f]))
                check(abs(off[worst]) < 5, f"8 {e:8} {s} sharpness at {k}, {min(off)} to {max(off)} cycles/mm: worst {off[worst]:+.1f}% of Kodak's response, at {worst}")
                beyond = [f"{100 * (got[i] / want - 1):+.1f}% at {f}" for f, want, *got in rows if f > fine]
                if beyond:
                    print(f"NOT WITHIN 5%  {e:8} {s} sharpness at {k}, finer than that: {', '.join(beyond)} cycles/mm")
    whole, blurs = [], {}
    for n in by:
        if n.startswith("look "):
            a, b = get(n, "fast")[..., 0], get(n, "original").mean(2)
            d = 255 * abs(np.clip(a, 0, 1) - np.clip(b, 0, 1))
            whole.append((d.mean(), d.max()))
            check(d.mean() < 1, f"4 {n[5:]:62} mean {d.mean():.3f}  99.9% under {np.percentile(d, 99.9):.2f}  worst {d.max():.2f} of 255")
            if "exact" + n[4:] in by:
                blurs[n[5:]] = 255 * abs(np.clip(a, 0, 1) - np.clip(get("exact" + n[4:], "original").mean(2), 0, 1))
    for n, d in blurs.items():
        print(f"     {n[:40]:40} with true Gaussians in Python: mean {d.mean():.4f}, worst {d.max():.2f} of 255")
    if whole:
        print(f"     all together: mean {np.mean([w[0] for w in whole]):.3f}, worst {max(w[1] for w in whole):.2f} of 255")
    for n in by:
        if n.startswith("grey "):
            for e in ("fast", "original"):
                v, t = get(n, e), get("tint" + n[4:], e)
                check(np.ptp(v, 2).max() == 0, f"5 {e:8} {n[5:]}: {(np.ptp(v, 2) > 0).sum()} of {v[..., 0].size} pixels tinted; {len(np.unique(v))} greys; before the last step the colours differed by {255 * np.ptp(np.clip(t, 0, 1), 2).max():.4f} of 255 at most")
    for s in (TRIX, HP5):
        for k, um in SIZES.items():
            r = {e: rms(get(f"grain {s} {k}", e), um) for e in ("fast", "original")}
            for e, (g, mean) in r.items():
                check(abs(g / 17 - 1) < .03 and abs(mean - 1) < .01, f"6 {e:8} {s} grain at {k}: RMS {g:.2f} (Kodak's Tri-X: 17), at net density {mean:.3f}")
    sys.exit(failed > 0)


def needed():
    """Undo one setting at a time and see what happens."""
    import api, bw
    im = json.loads((out / "jobs.json").read_text())
    j = next(q for q in im if q["name"].startswith(f"look {TRIX} scene +0 EV, halation 5"))
    j = dict(j, tint=True)
    good = original(j)
    seen = lambda v: 255 * abs(np.clip(v, 0, 1) - np.clip(good, 0, 1))  # brighter than white looks no different
    say = lambda n, v: print(f"  {n:52} picture changes by up to {seen(v).max():6.2f}, on average {seen(v).mean():.3f} of 255; colours apart by up to {255 * np.ptp(v, 2).max():.3f}")
    print(f"  {'as the app does it':52} colours apart by up to {255 * np.ptp(good, 2).max():.3f} of 255")
    d = "film_render.dir_couplers."
    tries = {
        "dir_couplers.active false, no edge effect": {d + "active": False},
        "couplers as for colour": {d + "gamma_samelayer_rgb": [.336, .319, .273], d + "gamma_interlayer_r_to_gb": [.353, .302], d + "gamma_interlayer_g_to_rb": [.154, .353],
                                   d + "gamma_interlayer_b_to_rg": [.168, .226], d + "diffusion_size_um": 20., d + "diffusion_tail_um": 200., d + "diffusion_tail_weight": .06},
        "apply_hanatos2025_adaptation_window true": {"settings.apply_hanatos2025_adaptation_window": True},
        "neutral_print_filters_from_database true": {"settings.neutral_print_filters_from_database": True},
        "neutral filters 0 / 65 / 55 instead of 0": {"enlarger.m_filter_neutral": 65., "enlarger.y_filter_neutral": 55.},
        "halation strength as for colour": {"film_render.halation.halation_strength": [.015, .005, 0.]},
        "scatter as for colour": {"film_render.halation.scatter_core_um": [2.2, 2., 1.6], "film_render.halation.scatter_tail_um": [9.3, 9.7, 9.1], "film_render.halation.scatter_tail_weight": [.78, .65, .67]},
    }
    for n, c in tries.items():
        try:
            say(n, original(dict(j, changes=c)))
        except Exception as e:
            print(f"  {n:52} fails: {type(e).__name__}: {e}")
    from spektrafilm.profiles.io import _validate_profile
    p = bw.profile(TRIX)
    p.data.midscale_neutral_density = np.empty(0)
    try:
        _validate_profile(p, TRIX)
    except ValueError as e:
        print(f"  {'midscale_neutral_density empty':52} fails: {e}")
    full = bw.profile
    bw.profile = lambda s: (lambda q: (setattr(q.data, "midscale_neutral_density", np.empty(0)), q)[1])(full(s))
    say("the same, without spektrafilm's check", original(j))
    bw.profile = full
    g = next(q for q in im if q["name"] == f"grain {TRIX} 12 MP")
    for n, c in {"grain as the app does it": {}, "particle area as in the fast engine": {"film_render.grain.particle_area_um2": json.loads((root / f"web/data/profiles/{TRIX}.json").read_text())["pocket_darkroom"]["grain_area_um2"]},
                 "grain size per colour (1.6, 1.6, 3.2)": {"film_render.grain.particle_scale": [1.6, 1.6, 3.2]}, "grain uniformity per colour": {"film_render.grain.uniformity": [.97, .99, .97]}}.items():
        print(f"  {n:52} RMS {rms(original(dict(g, changes=c)), g['um'])[0]:.2f}")


if __name__ == "__main__":
    if what == "original":
        out.mkdir(parents=True, exist_ok=True)
        for f in [*out.glob("*.original"), *out.glob("*.fast")]:
            f.unlink()  # or a run that stops half way would leave old results to report
        im = images()
        for k, v in im.items():
            v.tofile(out / f"{k}.f32")
        todo = [dict(j, shape=im[j["image"]].shape) for j in jobs(im)]
        (out / "jobs.json").write_text(json.dumps(todo))
        with ProcessPoolExecutor(4) as ex:
            for j, v in zip(todo, ex.map(original, todo)):
                v.tofile(out / f"{j['id']}.original")
                print(j["name"], flush=True)
        print(len(todo), "cases")
    elif what == "report":
        report()
    elif what == "needed":
        needed()
