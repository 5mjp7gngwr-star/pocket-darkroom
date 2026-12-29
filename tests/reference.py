"""Render the test scenes with the Python reference (spektrafilm 0.3.4).

    python reference.py OUT_DIR [linear_prophoto_photo.tif]

Writes raw float32 inputs / outputs plus cases.json for compare.mjs.
"""
import json, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import numpy as np

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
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
    film, lin, um, grain, spatial, ae, exact = a
    if exact:
        # spektrafilm evaluates blurs of 3 px and more with a fast recursive
        # approximation. This variant swaps in true Gaussians, which separates
        # porting errors from that approximation.
        import scipy.ndimage
        import spektrafilm.utils.fast_gaussian_filter as fgf
        fgf._gaussian_filter_2d_large = lambda im, s: scipy.ndimage.gaussian_filter(im, s, mode="nearest", truncate=6)
    p = init_params(film, "kodak_portra_endura")
    p.io.input_color_space, p.io.input_cctf_decoding = "ProPhoto RGB", False
    p.camera.auto_exposure = ae
    p.camera.film_format_mm = um * max(lin.shape[:2]) / 1000
    p.film_render.grain.active = grain
    p.print_render.glare.active = False
    if not spatial:  # isolate the grain itself
        p.film_render.halation.active = False
        p.scanner.unsharp_mask = (0., 0.)
        p.film_render.dir_couplers.diffusion_size_um = 0
    p = digest_params(p)
    return np.asarray(SimulationPipeline(p).process(lin.astype(np.float64)), np.float32)


if __name__ == "__main__":
    images = {"scene": scene()}
    if len(sys.argv) > 2:
        import tifffile
        im = tifffile.imread(sys.argv[2])[..., :3].astype(np.float32)
        images["photo"] = im[im.shape[0] // 2 - 300:im.shape[0] // 2 + 300, im.shape[1] // 2 - 450:im.shape[1] // 2 + 450]
    n = 256
    flat = np.concatenate([np.full((n, n, 3), l, np.float32) for l in LEVELS], 1)
    images["flat"] = flat
    for k, v in images.items():
        np.ascontiguousarray(v).tofile(out / f"{k}.f32")
    jobs = []
    for film in FILMS:
        for um in (4.34, 8.68):
            jobs += [(film, k, um, False, True, False) for k in images if k != "flat"]
            jobs.append((film, "flat", um, True, False, False))
    jobs.append((FILMS[0], "scene", 8.68, False, True, True))
    args = [(f, images[k], *r) for f, k, *r in jobs]
    with ProcessPoolExecutor(4) as ex:
        res = list(ex.map(render, [(*a, False) for a in args]))
    with ProcessPoolExecutor(4) as ex:  # fresh processes: the patch is global
        for i, r in enumerate(ex.map(render, [(*a, True) for a in args if not a[3]])):
            r.tofile(out / f"exact{[j for j, a in enumerate(args) if not a[3]][i]}.f32")
    cases = []
    for i, ((film, k, um, grain, spatial, ae), r) in enumerate(zip(jobs, res)):
        r.tofile(out / f"ref{i}.f32")
        h, w = images[k].shape[:2]
        cases.append(dict(id=i, film=film, image=k, w=w, h=h, um=um, grain=grain, spatial=spatial, ae=ae))
    (out / "cases.json").write_text(json.dumps(cases))
    print(len(cases), "cases")
