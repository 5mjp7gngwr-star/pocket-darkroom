"""Original mode against the untouched original on a desktop computer.

    python original.py desktop DIR [i/n]     develop every case with spektrafilm 0.3.4 as installed
    node original-phone.mjs DIR [i/n]        the same in Pyodide, with Original mode's files
    python original.py compare DIR           report
    python original.py preview DIR           the preview read back from a file, for every orientation

Everything random is switched off, except in the cases that say otherwise.
"""
import json, sys, warnings
from pathlib import Path
import numpy as np

warnings.simplefilter("ignore")
root = Path(__file__).resolve().parent.parent
what, out = sys.argv[1], Path(sys.argv[2])
share, of = map(int, (sys.argv[3] if len(sys.argv) > 3 else "0/1").split("/"))
H, W = 300, 452
STILL = {"film_render.grain.active": False, "print_render.glare.active": False}
SMALL = {"camera.film_format_mm": 3.0}  # pixels as fine as those of a 12 MP photo


def cases():
    stocks = json.loads((root / "web/original/engine/stocks.json").read_text())
    p4, end = "kodak_portra_400", "kodak_portra_endura"
    c = [(f"film {f['id']}", f["id"], f["paper"] or end, STILL) for f in stocks["films"]]
    c += [(f"paper {p['id']}", p4, p["id"], STILL) for p in stocks["papers"]]
    c += [(f"printed slide {f['id']}", f["id"], end, {**STILL, "io.scan_film": False}) for f in stocks["films"] if f["slide"]]
    more = {
        "negative scanned": {"io.scan_film": True}, "35 mm frame": {"camera.film_format_mm": 35.0},
        "exposure +1.5, print -": {"camera.exposure_compensation_ev": 1.5, "enlarger.print_exposure": .8, "enlarger.print_exposure_compensation": False},
        "no auto exposure": {"camera.auto_exposure": False}, "filters": {"enlarger.y_filter_shift": 6., "enlarger.m_filter_shift": -4.},
        "own neutral filters": {"settings.neutral_print_filters_from_database": False, "enlarger.c_filter_neutral": 5.},
        "not normalised": {"enlarger.normalize_print_exposure": False}, "preflash": {"enlarger.preflash_exposure": .02, "enlarger.preflash_y_filter_shift": 5.},
        "lens blurs": {"camera.lens_blur_um": 9., "scanner.lens_blur": .7, "scanner.unsharp_mask": [2.5, 1.2]},
        "camera cut filters": {"camera.filter_uv": [1., 410., 8.], "camera.filter_ir": [1., 675., 15.]},
        "no unsharp, black and white": {"scanner.unsharp_mask": [0., 0.], "scanner.white_correction": True, "scanner.black_correction": True},
        "halation strong": {"film_render.halation.halation_amount": 5., "film_render.halation.scatter_amount": .5, "film_render.halation.halation_n_bounces": 4,
                            "film_render.halation.halation_spatial_scale": 1.5, "film_render.halation.halation_renormalize": False},
        "halation off": {"film_render.halation.active": False}, "highlight boost": {"film_render.halation.boost_ev": 3.},
        "couplers off": {"film_render.dir_couplers.active": False}, "couplers sharp": {"film_render.dir_couplers.diffusion_size_um": 0., "film_render.dir_couplers.amount": 1.4},
        "film gamma": {"film_render.density_curve_gamma": 1.2},
        "print chemistry": {"print_render.density_curves_morph.active": True, "print_render.density_curves_morph.gamma_factor": 1.2, "print_render.density_curves_morph.developer_exhaustion": .3},
        "mallett": {"settings.rgb_to_raw_method": "mallett2019"}, "both tables": {"settings.use_enlarger_lut": True, "settings.use_scanner_lut": True},
        "adaptation surface": {"settings.apply_hanatos2025_adaptation_surface": True, "settings.spectral_gaussian_blur": 2.},
        "crop and enlarge": {"io.crop": True, "io.crop_size": [.5, .4], "io.upscale_factor": 1.5},
        "linear out, P3": {"io.output_cctf_encoding": False, "io.output_color_space": "Display P3"}, "sRGB in": {"io.input_color_space": "sRGB", "io.input_cctf_decoding": True},
        "preview mode": {"settings.preview_mode": True}, "tests: table mode": {"debug.lut_mode": True}, "tests: no blurs": {"debug.deactivate_spatial_effects": True},
        "no lightness roll-off": {"io.output_gamut_compress.lightness_compression": None},
    }
    for m in ("matrix", "multi_zone", "partial", "highlight_weighted", "median", "average"):
        more[f"metering {m}"] = {"camera.auto_exposure_method": m}
    for a in ("off", "aces_rgc", "oklch", "oklrab", "jzazbz"):
        more[f"gamut {a}"] = {"io.output_gamut_compress.algorithm": a}
    more["input gamut oklch"] = {"io.input_gamut_compress.algorithm": "oklch"}
    for l in ("TH-KG3-L", "D50"):
        more[f"lamp {l}"] = {"enlarger.illuminant": l}
    for f in ("glimmerglass", "black_pro_mist", "pro_mist", "cinebloom"):
        more[f"mist {f}"] = {f"{k}.diffusion_filter.{n}": v for k in ("camera", "enlarger") for n, v in {"active": True, "filter_family": f, "halo_warmth": .5}.items()}
    c += [(n, p4, end, {**STILL, **s}) for n, s in more.items()]
    g = "film_render.grain."
    grain = {"grain": {}, "grain, whole layers": {g + "sublayers_active": False, g + "n_sub_layers": 2}, "grain coarse": {g + "particle_area_um2": 1., g + "blur": 0., g + "blur_dye_clouds_um": 0.},
             "grain wide blur": {g + "blur": 2.6, g + "blur_dye_clouds_um": 9.}}
    c += [(n, p4, end, {**STILL, g + "active": True, **s}) for n, s in grain.items()]
    bw = "ilford_mgrc_deluxe_grade2"  # not spektrafilm's own: original/bw.py
    c += [("black and white, Tri-X", "kodak_trix400_d76_8min", bw, STILL), ("black and white, HP5, grain", "ilford_hp5_plus", bw, {**STILL, g + "active": True}),
          ("black and white, T-Max", "kodak_t_max_100", bw, STILL), ("black and white, Double-X", "kodak_double_x_5222", bw, STILL),
          ("black and white, APX, grain", "agfa_apx_400", bw, {**STILL, g + "active": True}),
          ("black and white, Acros II", "fujifilm_neopan_100_acros_ii", bw, STILL)]
    c += [("grain on slide", "fujifilm_provia_100f", end, {**STILL, g + "active": True})]
    return [{"id": i, "name": n, "film": f, "paper": p, "changes": {**SMALL, **s}} for i, (n, f, p, s) in enumerate(c)]


def scene():
    y, x = np.mgrid[0:H, 0:W]
    im = np.stack([.18 * 2 ** (9 * x / W - 5) * (1 + .6 * np.sin(y / (9 + k)) * np.cos(x / 7)) for k in range(3)], -1)
    rng = np.random.default_rng(1)
    for j in range(4):
        for i in range(8):
            im[60 + j * 50:100 + j * 50, 20 + i * 52:62 + i * 52] = rng.dirichlet([.6] * 3) * 3 * .18 * 2 ** rng.uniform(-3, 3)
    im[270:276, 200:206] = 40
    im *= 1 + .05 * rng.standard_normal((H, W, 1))
    return np.maximum(im, 0).astype(np.float32)


def helper_inputs():
    """Inputs for each compiled loop, awkward ones included."""
    r = np.random.default_rng(5)
    axis = np.sort(r.random((40, 3)), 0); axis[10:13] = axis[10]
    axis2 = axis.copy(); axis2[20:24, 1] = axis2[23:19:-1, 1]  # not quite in order, as some real curves are
    v = r.uniform(-.2, 1.2, (61, 47, 3))
    v[0, 0], v[0, 1], v[0, 2] = axis[10], axis[0], axis[-1]
    return {"image": r.random((61, 47, 3)) * 4, "axis": axis, "axis2": axis2, "y": r.random((40, 3)), "v": v,
            "lut2": r.random((33, 33, 5)), "xy": r.uniform(-.1, 1.1, (61, 47, 2)), "lut3": np.sort(r.random((17, 17, 17, 3)), 0), "rgb": r.uniform(-.1, 1.1, (61, 47, 3))}


def helpers(i):
    from spektrafilm.utils import fast_gaussian_filter as g, fast_interp_lut as l, numba_boost_hightlights as b
    from spektrafilm.utils.fast_interp import fast_interp
    o = {}
    for s in (.4, .65, 1.3, 2.4, 3.1, 8., 60.):
        o[f"fast_gaussian_filter {s}"] = g.fast_gaussian_filter(i["image"], s)
    o["fast_gaussian_filter per colour"] = g.fast_gaussian_filter(i["image"], (.5, 2., 7.))
    o["fast_exponential_filter"] = g.fast_exponential_filter(i["image"], (.9, 3., 9.))
    o["fast_interp"], o["fast_interp, unordered"] = fast_interp(i["v"], i["axis"], i["y"]), fast_interp(i["v"], i["axis2"], i["y"])
    o["fast_interp, one axis"] = fast_interp(i["v"], i["axis"][:, 0], i["y"])
    o["lut 2D cubic"], o["lut 2D linear"] = l.apply_lut_cubic_2d(i["lut2"], i["xy"]), l._apply_lut_linear_2d(i["lut2"], i["xy"])
    o["lut 3D cubic"] = l.apply_lut_cubic_3d(i["lut3"], i["rgb"])
    o["lut 3D pchip"] = l.apply_lut_pchip_3d(i["lut3"], i["rgb"])
    o["boost_highlights"] = b.boost_highlights(i["image"], 3., .3, 1.)
    return o


def draws():
    """A million numbers of each kind from fast_stats, as a summary."""
    from spektrafilm.utils import fast_stats as f
    n, o = 1_000_000, {}
    for lam in (.03, .7, 4., 11., 31., 90., 900.):
        o[f"poisson {lam}"] = f.fast_poisson(np.full((1000, 1000), lam))
    for k, p in ((1, .3), (7, .02), (12, .97), (40, .5), (300, .01), (300, .6), (5000, .35)):
        o[f"binomial {k} {p}"] = f.fast_binomial(np.full((1000, 1000), k, np.int64), np.full((1000, 1000), p))
    o["lognormal"] = f.fast_lognormal(np.full((1000, 1000), -.2), np.full((1000, 1000), .5))
    o["glare"] = f.fast_lognormal_from_mean_std(np.full((1000, 1000), .03), np.full((1000, 1000), .021))
    q = np.array([.001, .01, .05, .25, .5, .75, .95, .99, .999])
    r = {}
    for name, v in o.items():
        v = np.asarray(v, float).ravel()
        s = np.sort(v)
        m = v.reshape(1000, 1000)
        near = np.corrcoef(m[:, 1:].ravel(), m[:, :-1].ravel())[0, 1]
        r[name] = {"n": n, "mean": v.mean(), "std": v.std(), "skew": float(((v - v.mean()) ** 3).mean() / v.std() ** 3), "neighbour": near, "sorted": s[::200].tolist(), "q": s[(q * n).astype(int)].tolist()}
    return r


if what == "desktop":
    from spektrafilm.runtime.params_builder import digest_params, init_params
    from spektrafilm.runtime.process import simulate
    out.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(root / "web/original"))
    import api
    im = scene()
    if share == 0:
        im.tofile(out / "scene.f32")
        (out / "cases.json").write_text(json.dumps(cases()))
        i = helper_inputs()
        np.savez(out / "helpers-in.npz", **i)
        np.savez(out / "helpers-desktop.npz", **helpers(i))
        (out / "draws-desktop.json").write_text(json.dumps(draws()))
    for c in cases()[share::of]:
        p = api.settings(c["film"], c["paper"], c["changes"], im.shape[:2])
        o = np.asarray(simulate(im, p, digest_params_first=False))
        if api.bw.has(c["film"]):  # the app's own last step, outside spektrafilm
            o = api.bw.grey(np.array(o))
        (np.clip(o, 0, 1) * 255.0).astype(np.uint8).tofile(out / f"{c['id']}.desktop.u8")
        print(c["name"], flush=True)

elif what == "preview":
    import io
    from PIL import Image
    sys.path.insert(0, str(root / "web/original"))
    import api, strips

    class File:  # what the page hands over
        def __init__(self, b): self.b = b
        def to_py(self): return self.b

    y, x = np.mgrid[0:240, 0:330]
    pic = np.stack([x * .7, y, 255 - x * .4 - y * .3], -1).astype(np.uint8)
    turns = [None, None, Image.Transpose.FLIP_LEFT_RIGHT, Image.Transpose.ROTATE_180, Image.Transpose.FLIP_TOP_BOTTOM, Image.Transpose.TRANSPOSE,
             Image.Transpose.ROTATE_270, Image.Transpose.TRANSVERSE, Image.Transpose.ROTATE_90]
    bad = 0
    for kind in ("JPEG", "TIFF"):
        for o in range(1, 9):
            im = Image.fromarray(pic)
            exif = Image.Exif(); exif[274] = o
            f = io.BytesIO(); im.save(f, kind, exif=exif, **({"quality": 95} if kind == "JPEG" else {}))
            want = np.asarray(im if o == 1 else im.transpose(turns[o]))
            def run(source):
                api._samples[:] = [source[a:a + 9][-a % 17::17, ::13] for a in range(0, 240, 9)]
                view, w, h, _, cw, ch, off = api.read_back(File(f.getvalue()), o, 10_000, 100)
                return np.frombuffer(view, np.uint8).reshape(h, w, 4)[..., :3].astype(int), off
            got, off = run(pic)
            wrong = min(run(np.roll(pic, 72, 0))[1], run(pic[..., ::-1])[1])
            good = got.shape == want.shape and np.abs(got - want).mean() < 2 and off < 1 and wrong > 6
            bad += not good
            print("ok  " if good else "FAIL", kind, "orientation", o, f"file off by {off:.2f}; moved or colour-swapped {wrong:.1f}")
    sys.exit(bad > 0)

elif what == "compare":
    failed = False

    def ok(name, good, note):
        global failed
        failed |= not good
        print("ok  " if good else "FAIL", name.ljust(38), note)

    a, b = np.load(out / "helpers-desktop.npz"), np.load(out / "helpers-phone.npz")
    print("Compiled loops against Numba: largest difference, relative to the largest value")
    for k in a:
        d = np.abs(a[k] - b[k]).max() / np.abs(a[k]).max()
        # The recursive blur magnifies rounding with the cube of its width, in Numba as well.
        ok(k, d < (1e-11 if k.endswith(" 60.0") else 1e-12), f"{d:.1e}")
    a, b = (json.loads((out / f"draws-{w}.json").read_text()) for w in ("desktop", "phone"))
    print("Random numbers, a million of each: desktop / phone")
    for k in a:
        x, y = a[k], b[k]
        se = np.hypot(x["std"], y["std"]) / 1000
        grid = np.unique(x["sorted"] + y["sorted"])
        gap = max(np.abs(np.searchsorted(x["sorted"], grid, s) - np.searchsorted(y["sorted"], grid, s)).max() / len(x["sorted"]) for s in ("left", "right"))
        good = abs(x["mean"] - y["mean"]) < 4.5 * se and abs(x["std"] / y["std"] - 1) < .01 and gap < .003 and abs(y["neighbour"]) < .0045
        ok(k, good, f"mean {x['mean']:.5g} / {y['mean']:.5g}  spread {x['std']:.5g} / {y['std']:.5g}  largest gap between the curves {gap:.4f}  neighbours {y['neighbour']:+.4f}")
    print("Finished photos: 8-bit pixels, all three colours identical")
    total = same = worst = 0
    for c in json.loads((out / "cases.json").read_text()):
        x, y = (np.fromfile(out / f"{c['id']}.{w}.u8", np.uint8).astype(int).reshape(-1, 3) for w in ("desktop", "phone"))
        d = np.abs(x - y).max(1)
        total, same, worst = total + d.size, same + (d == 0).sum(), max(worst, d.max())
        ok(c["name"], (d == 0).mean() > .9999 and d.max() <= 1, f"{(d == 0).mean() * 100:.4f}%  worst {d.max()}  brightness {x.mean():.0f}")
    print(f"All {total} pixels: {same / total * 100:.5f}% identical, worst difference {worst} of 255")
    sys.exit(failed)
