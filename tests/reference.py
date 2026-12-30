"""Render the test scenes with the Python reference (spektrafilm 0.3.4).

    python reference.py OUT_DIR [linear_prophoto_photo.tif]     four films, in depth
    python reference.py OUT_DIR photo.tif more [i/n]            the rest of the range

    python reference.py OUT_DIR photo.tif slides [i/n]          the four slide films

`more` covers every other film, every paper and the app's sliders; i/n runs a
share of it so several can work side by side in separate folders.

Writes raw float32 inputs / outputs plus cases.json for compare.mjs.
"""
import json, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import numpy as np

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
WORKERS = 4 if "/" not in sys.argv[-1] else 1
LEVELS = [.005, .02, .05, .1, .18, .3, .5, 1., 2.]
FILMS = ["kodak_portra_400", "kodak_gold_200", "kodak_ektar_100", "fujifilm_pro_400h"]


def scene(w=900, h=600):
    """Ramps, saturated patches, hard edges and small bright lamps."""
    y, x = np.mgrid[0:h, 0:w]
    im = (0.004 * 2 ** (9.5 * x / w))[..., None] * np.array([1., 1., 1.])
    rng = np.random.default_rng(3)
    for j in range(5):
        for i in range(12):
            c = rng.dirichlet([.7] * 3) * 3 * .18 * 2 ** rng.uniform(-3, 3)
            im[150 + j * 60:150 + j * 60 + 52, 20 + i * 72:20 + i * 72 + 64] = c
    im[480:, ::] = np.where(((x[480:] // 6 + y[480:] // 6) % 2)[..., None], .6, .02)
    for i in range(6):
        r = np.hypot(x - 100 - 140 * i, y - 75)
        im[r < 2 + 3 * i] = 40.
    return im.astype(np.float32)


def render(a):
    from spektrafilm.runtime.params_builder import digest_params, init_params
    from spektrafilm.runtime.pipeline import SimulationPipeline
    film, lin, um, grain, spatial, ae, x, exact = a
    if exact:
        # spektrafilm evaluates blurs of 3 px and more with a fast recursive
        # approximation. This variant swaps in true Gaussians, which separates
        # porting errors from that approximation.
        import scipy.ndimage
        import spektrafilm.utils.fast_gaussian_filter as fgf
        fgf._gaussian_filter_2d_large = lambda im, s: scipy.ndimage.gaussian_filter(im, s, mode="nearest", truncate=6)
    p = init_params(film, x.get("print", "kodak_portra_endura"))
    p.io.scan_film = p.film.is_positive  # slide film is looked at directly
    p.io.input_color_space, p.io.input_cctf_decoding = "ProPhoto RGB", False
    p.camera.auto_exposure = ae
    p.camera.film_format_mm = um * max(lin.shape[:2]) / 1000
    p.film_render.grain.active = grain
    p.print_render.glare.active = False
    if "ev" in x:  # the app's exposure control: brighter or darker prints
        p.camera.exposure_compensation_ev = x["ev"]
        p.enlarger.print_exposure_compensation = False
    p.film_render.halation.halation_amount = x.get("halation", 1.)
    p.film_render.grain.particle_area_um2 *= x.get("grainAmount", 1.) ** 2
    if not spatial:  # isolate the grain itself
        p.film_render.halation.active = False
        p.scanner.unsharp_mask = (0., 0.)
        p.film_render.dir_couplers.diffusion_size_um = 0
    p = digest_params(p)
    return np.asarray(SimulationPipeline(p).process(lin.astype(np.float64)), np.float32)


if __name__ == "__main__":
    images = {"scene": scene()}
    slides = "slides" in sys.argv
    more = "more" in sys.argv or slides
    if len(sys.argv) > 2:
        import tifffile
        im = tifffile.imread(sys.argv[2])[..., :3].astype(np.float32)
        images["photo"] = im[im.shape[0] // 2 - 300:im.shape[0] // 2 + 300, im.shape[1] // 2 - 450:im.shape[1] // 2 + 450]
    n = 256
    flat = np.concatenate([np.full((n, n, 3), l, np.float32) for l in LEVELS], 1)
    images["flat"] = flat
    for k, v in images.items():
        np.ascontiguousarray(v).tofile(out / f"{k}.f32")
    jobs, extra = [], []
    if slides:
        for f in ["kodak_ektachrome_100", "kodak_kodachrome_64", "fujifilm_velvia_100", "fujifilm_provia_100f"]:
            extra += [(f, "scene", False, {}), (f, "photo", False, {}), (f, "flat", True, {}), (f, "flat", True, dict(grainAmount=2.))]
            extra += [(f, "photo", False, dict(ev=e)) for e in (-3., -1., 1 / 3, 3.)] + [(f, "scene", False, dict(halation=h)) for h in (0., 5.)]
    elif more:
        P4, G2, H4 = FILMS[0], FILMS[1], FILMS[3]
        for f in ["kodak_portra_160", "kodak_portra_800", "kodak_portra_800_push1", "kodak_portra_800_push2", "kodak_ultramax_400",
                  "fujifilm_c200", "fujifilm_xtra_400", "kodak_vision3_50d", "kodak_vision3_250d", "kodak_vision3_200t",
                  "kodak_vision3_500t", "kodak_verita_200d"]:
            t = json.loads((Path(__file__).parent / f"../web/data/profiles/{f}.json").read_text())["info"]["target_print"]
            extra += [(f, "scene", False, dict(print=t)), (f, "photo", False, dict(print=t)), (f, "flat", True, dict(print=t))]
        for t in ["kodak_supra_endura", "kodak_ultra_endura", "kodak_endura_premier", "kodak_ektacolor_edge",
                  "fujifilm_crystal_archive_typeii", "kodak_2383", "kodak_2393"]:
            extra += [(f, "photo", False, dict(print=t)) for f in (P4, H4)] + [(P4, "scene", False, dict(print=t))]
        extra += [(P4, "photo", False, dict(ev=e)) for e in (-3., -1 / 3, 1 / 3, 1., 3.)] + [(G2, "scene", False, dict(ev=-1.))]
        extra += [(f, "scene", False, dict(halation=h)) for f in (P4, G2) for h in (0., .5, 5.)]
        extra += [(P4, "flat", True, dict(grainAmount=g)) for g in (.25, .5, 1.5, 2.)] + [(G2, "flat", True, dict(grainAmount=2.))]
    if more:
        i, n_of = map(int, sys.argv[-1].split("/")) if "/" in sys.argv[-1] else (0, 1)
        jobs = [(f, k, 6., g, not g, False, x) for f, k, g, x in extra[i::n_of]]
    for film in [] if more else FILMS:
        for um in (4.34, 8.68):
            jobs += [(film, k, um, False, True, False, {}) for k in images if k != "flat"]
            jobs.append((film, "flat", um, True, False, False, {}))
    if not more:
        jobs.append((FILMS[0], "scene", 8.68, False, True, True, {}))
    args = [(f, images[k], *r) for f, k, *r in jobs]
    with ProcessPoolExecutor(WORKERS) as ex:
        res = list(ex.map(render, [(*a, False) for a in args]))
    with ProcessPoolExecutor(WORKERS) as ex:  # fresh processes: the patch is global
        for i, r in enumerate(ex.map(render, [(*a, True) for a in args if not a[3]])):
            r.tofile(out / f"exact{[j for j, a in enumerate(args) if not a[3]][i]}.f32")
    cases = []
    for i, ((film, k, um, grain, spatial, ae, x), r) in enumerate(zip(jobs, res)):
        r.tofile(out / f"ref{i}.f32")
        h, w = images[k].shape[:2]
        cases.append(dict(id=i, film=film, image=k, w=w, h=h, um=um, grain=grain, spatial=spatial, ae=ae, **x))
    (out / "cases.json").write_text(json.dumps(cases))
    print(len(cases), "cases")
