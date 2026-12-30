"""Runs spektrafilm's own pipeline in little memory.

The original keeps 81 wavelengths for every pixel and several full copies of
the photo: about 8 GB per array at 12 megapixels. Here

- steps that look at one pixel at a time get the photo in strips,
- blurs, which look at the whole photo, get one colour at a time, in full,
- random grain is drawn in the original's order from the original's seeds.

There are no overlapping tiles, so there is nothing that could differ at a
seam. The functions called are spektrafilm's; where one of them had to be
taken apart to save memory, the comment names it, and its arithmetic is kept.
tests/original.py checks the result against the untouched original.
"""
import gc
import time

import numpy as np
import scipy.stats
from opt_einsum import contract

import bw

import spektrafilm.model.diffusion as diffusion
import spektrafilm.model.glare as glare_module
import spektrafilm.utils.fast_gaussian_filter as gauss
from spektrafilm.model.couplers import compute_density_curves_before_dir_couplers, compute_dir_couplers_matrix
from spektrafilm.model.density_curves import interpolate_exposure_to_density
from spektrafilm.model.develop import develop_simple
from spektrafilm.model.grain import add_micro_structure
from spektrafilm.runtime.pipeline import SimulationPipeline
from spektrafilm.utils.autoexposure import measure_autoexposure_ev
from spektrafilm.utils.fast_interp import fast_interp
from spektrafilm.utils.fast_stats import fast_binomial, fast_lognormal_from_mean_std, fast_poisson
from spektrafilm.utils.numba_boost_hightlights import boost_highlights

REPLACED = {
    "Order of work": "SimulationPipeline.process, apply_halation_um, apply_density_correction_dir_couplers, apply_grain, "
                     "apply_diffusion_filter_um and compute_random_glare_amount hold many full copies of the photo. They are "
                     "driven strip by strip and colour by colour instead, with the same arithmetic.",
}
PIXELS = 24_000  # per strip; 81 wavelengths of this many pixels fit in 16 MB


# ---- blurs: fast_gaussian_filter and fast_exponential_filter on one colour ------

spare = []  # full-size buffers waiting to be used again: freeing them would let small arrays break up the space


BUFFERS = 8  # the most in use at once at default settings, while the couplers diffuse


def reserve(h, w):
    """Claim all the memory a photo needs in one step, before starting on it."""
    if [b.shape for b in spare] != [(h, w)] * BUFFERS:
        spare.clear()
        gc.collect()
        spare.extend(np.empty((h, w)) for _ in range(BUFFERS))


def take_buffer(shape):
    for i, b in enumerate(spare):
        if b.shape == shape:
            return spare.pop(i)
    spare.clear()
    return np.empty(shape)


def pulse():
    """Called between steps; api.py sets it to something that raises when the user cancels."""


def blur(x, sigma, out=None):
    """fast_gaussian_filter of a 2D array. out may be x itself for a wide blur."""
    pulse()
    s = float(sigma)
    if out is None:
        out = take_buffer(x.shape)
    if s < gauss.SMALL_SIGMA_MAX:
        if s <= 0:
            out[:] = x
            return out
        source = x
        if out is x:
            source = take_buffer(x.shape)
            source[:] = x
        gauss._fir_2d_fused(source, out, *gauss._gaussian_kernel_1d(s, 3.0))
        if source is not x:
            spare.append(source)
        return out
    if out is not x:
        out[:] = x
    b = gauss._yvv_coeffs(s)
    gauss._iir_horizontal(out, out, *b)
    gauss._iir_vertical(out, out, *b)
    return out


def mixture(x, weights, sigmas):
    total = None
    for a, s in zip(weights, sigmas):
        y = blur(x, s)
        y *= a
        if total is None:
            total = y
        else:
            total += y
            spare.append(y)
    return total


def exponential(x, decay, width=None):
    fit = gauss._EXPONENTIAL_GAUSSIAN_FITS[3]
    sigmas = fit[:, 1] * decay
    return mixture(x, fit[:, 0], sigmas if width is None else [width(s) for s in sigmas])


# ---- the photo as three separate colours -----------------------------------------

class Frame:
    def __init__(self, h, w):
        self.h, self.w = h, w
        self.c = [take_buffer((h, w)) for _ in range(3)]
        self.n = 3 * max(1, PIXELS // w // 3)

    def rows(self):
        return [slice(y, min(y + self.n, self.h)) for y in range(0, self.h, self.n)]

    @classmethod
    def of(cls, image):
        f = cls(*image.shape[:2])
        f[:] = image
        return f

    def __getitem__(self, s):
        return np.stack([p[s] for p in self.c], -1)

    def __setitem__(self, s, v):
        for i, p in enumerate(self.c):
            p[s] = v[..., i]


def halation(f, h, px, width=None):  # apply_halation_um; `width` is for black and white, see bw.sampled
    if not h.active:
        return
    s, scale, w = float(h.scatter_amount), float(h.scatter_spatial_scale), np.asarray(h.scatter_tail_weight, float)
    core, tail = np.asarray(h.scatter_core_um, float) * scale / px, np.asarray(h.scatter_tail_um, float) * scale / px
    total = np.asarray(h.halation_strength, float) * float(h.halation_amount)
    sigma = np.asarray(h.halation_first_sigma_um, float) * float(h.halation_spatial_scale) / px
    n, rho = int(h.halation_n_bounces), float(h.halation_bounce_decay)
    scatters = s > 0 and (np.any(core > 0) or np.any(tail > 0))
    reflects = n >= 1 and np.any(total > 0) and np.any(sigma > 0)
    for i, x in enumerate(f.c):
        if scatters:
            y = exponential(x, np.maximum(tail, 1e-6)[i], width)
            y *= w[i]
            z = blur(x, np.maximum(core, 1e-6)[i])
            z *= 1.0 - w[i]
            y += z
            spare.append(z)
            y *= s
            x *= 1.0 - s
            x += y
            spare.append(y)
        if reflects:
            decay = np.array([rho ** (k - 1) for k in range(1, n + 1)], float)
            decay /= decay.sum()
            y = mixture(x, decay, [np.maximum(sigma * np.sqrt(k), 1e-6)[i] for k in range(1, n + 1)])
            y *= total[i]
            x += y
            spare.append(y)
            if h.halation_renormalize:
                x /= 1.0 + total[i]


def diffuse(f, d, px):  # apply_diffusion_filter_um
    if not d.active or d.strength <= 0 or d.spatial_scale <= 0:
        return
    p = diffusion._strength_to_scatter(d.strength, d.filter_family)
    if p <= 0:
        return
    extra = diffusion._overrides_from_params(d)
    longest = diffusion._bloom_max_lambda_um(d.filter_family, extra) * d.spatial_scale / px
    r = int(np.ceil(max(8.0 * longest, 5.0)))
    r = min(r, max(min(f.h, f.w) // 2 - 1, 1))
    psf = diffusion.diffusion_filter_psf((2 * r + 1, 2 * r + 1), family=d.filter_family, spatial_scale=d.spatial_scale,
                                         pixel_size_um=px, halo_warmth=float(d.halo_warmth), overrides=extra)
    for i, x in enumerate(f.c):
        y = diffusion.fftconvolve(np.pad(x, r, mode="reflect"), psf[..., i], mode="same")[r:-r, r:-r]
        x *= 1.0 - p
        x += p * y


def couplers(f, px, film, render, curves):  # apply_density_correction_dir_couplers
    """Film exposure to density, with the couplers' inhibition in between."""
    d, gamma, axis = render.dir_couplers, render.density_curve_gamma, film.data.log_exposure
    if d.active:
        positive = film.info.type == "positive"
        matrix = compute_dir_couplers_matrix(d)
        matrix *= d.amount
        before = compute_density_curves_before_dir_couplers(curves, axis, matrix, positive=positive)
        highest = np.nanmax(curves, axis=0)
        size, tail, w = d.diffusion_size_um / px, d.diffusion_tail_um / px, d.diffusion_tail_weight
        fix = Frame(f.h, f.w)
        for s in f.rows():
            silver = develop_simple(f[s], axis, curves, gamma_factor=gamma)
            if positive:
                silver = highest - silver
            fix[s] = contract("ijk, km->ijm", silver, matrix)
        for i in range(3):
            y = fix.c[i]
            if size > 0:
                z = exponential(y, tail)
                z *= w
                blur(y, size, y)
                y *= 1 - w
                y += z
                spare.append(z)
            f.c[i] -= y
            spare.append(y)
            fix.c[i] = None
        curves = before
    for s in f.rows():
        f[s] = interpolate_exposure_to_density(f[s], curves, axis, gamma)


def particles(density, shape, rows, highest, n, uniformity, seed, fast):  # layer_particle_model
    """density(rows) gives a strip of one layer. Seeds, then grains, each in one run over the photo."""
    np.random.seed(seed)
    poisson, binomial = (fast_poisson, fast_binomial) if fast else (scipy.stats.poisson.rvs, scipy.stats.binom.rvs)

    def chance(s):
        p = np.clip(density(s) / highest, 1e-6, 1 - 1e-6)
        return p, 1 - p * uniformity * (1 - 1e-6)

    out, od = take_buffer(shape), highest / n
    # The seeds wait in the second half of the output, which fills up from the
    # start: a row of grains (8 bytes each) never reaches seeds not yet used.
    seeds = out.reshape(-1).view(np.int32)[out.size:].reshape(shape)
    for s in rows:
        pulse()
        seeds[s] = poisson(n / chance(s)[1])
    for s in rows:
        pulse()
        p, saturation = chance(s)
        out[s] = np.double(binomial(seeds[s].astype(np.int64), p)) * od * saturation
    return out, od


def grain(f, px, g, curves, layers, kind, fast):  # apply_grain
    if not g.active:
        return
    rows, low, area = f.rows(), np.array(g.density_min), px ** 2
    if g.sublayers_active:  # apply_grain_to_density_layers
        top = np.nanmax(layers, axis=0)
        share = top / np.sum(top, axis=0)[None, :]
        low_layers = share * low[None, :]
        top = top + low_layers
        size = g.particle_area_um2 * np.array(g.particle_scale)[None, :] * np.array(g.particle_scale_layers)[:, None]
        number, sign = area * share / size, -1.0 if kind == "positive" else 1.0
        for c, x in enumerate(f.c):
            total = take_buffer(x.shape)
            total[:] = 0
            for k in range(3):
                y = np.repeat(layers[:, k:k + 1, c], 3, 1)

                def layer(s, y=y, k=k):  # interp_density_cmy_layers, for one layer
                    v = x[s]
                    n, pad = v.size, -v.size % 3
                    v = np.append(v.ravel() * sign, np.zeros(pad)).reshape(-1, 3)
                    return fast_interp(v, sign * curves[:, c], y).ravel()[:n].reshape(x[s].shape) + low_layers[k, c]

                grains, od = particles(layer, x.shape, rows, top[k, c], number[k, c], g.uniformity[c], c + 10 * k, fast)
                if g.blur_dye_clouds_um > 0:
                    sharp, grains = grains, blur(grains, g.blur_dye_clouds_um * np.sqrt(od))
                    spare.append(sharp)
                total += grains
                spare.append(grains)
            add_micro_structure(total[:, :, None], g.micro_structure, px)  # changes it in place
            total -= low[c]
            if g.blur > 0:
                blur(total, g.blur, x)
                spare.append(total)
            else:
                spare.append(x)
                f.c[c] = total
    else:  # apply_grain_to_density
        top = np.nanmax(curves, axis=0) + low
        number = area / (g.particle_area_um2 * np.array(g.particle_scale))
        if g.n_sub_layers > 1:
            number /= g.n_sub_layers
        for c, x in enumerate(f.c):
            total = take_buffer(x.shape)
            total[:] = 0
            for k in range(g.n_sub_layers):
                grains = particles(lambda s: x[s] + low[c], x.shape, rows, top[c], number[c], g.uniformity[c], c + 10 * k, False)[0]
                total += grains
                spare.append(grains)
            total /= g.n_sub_layers
            total -= low[c]
            if g.blur > 0.4:
                blur(total, g.blur, x)
                spare.append(total)
            else:
                spare.append(x)
                f.c[c] = total


def glare(g, f):  # compute_random_glare_amount
    y = take_buffer((f.h, f.w))
    for s in f.rows():
        one = np.ones(y[s].shape)
        y[s] = fast_lognormal_from_mean_std(g.percent * one, g.roughness * g.percent * one)
    z = blur(y, g.blur)
    spare.append(y)
    z /= 100
    return z


# ---- the pipeline ----------------------------------------------------------------

def process(params, f, sink, tick=lambda *_: None, opened=lambda *_: None):
    """Develop a photo. `params` has been through digest_params.

    f:    a Frame holding the linear photo. It is used up.
    sink: called with (first row, strip of the finished picture as floats).
    tick: called with (stage, fraction done).
    opened: called with the finished picture's height, width and rows per strip.
    Returns the seconds each stage took.
    """
    times, last = {}, [time.perf_counter()]

    def done(name):
        now = time.perf_counter()
        times[name] = now - last[0]
        last[0] = now
        gc.collect()

    def each(name, f, work):
        rows = f.rows()
        for i, s in enumerate(rows):
            pulse()
            work(s)
            tick(name, (i + 1) / len(rows))

    tick("Setting up", 0)
    pipe = SimulationPipeline(params)
    film, printing, scan, size = pipe._filming_stage, pipe._printing_stage, pipe._scanning_stage, pipe._resize_service
    cam, io, render = pipe.camera, pipe.io, pipe.film_render
    done("Setting up")

    # SimulationPipeline._preprocess
    tick("Metering", 0)
    gain = 1.0
    if cam.auto_exposure:  # FilmingStage.auto_exposure
        small = np.concatenate([size.small_preview(p[:, :, None]) for p in f.c], -1)
        gain = 2 ** measure_autoexposure_ev(small, io.input_color_space, io.input_cctf_decoding, method=cam.auto_exposure_method)
    if io.crop or io.upscale_factor != 1.0:
        image = np.stack(f.c, -1)
        image *= gain
        gain = 1.0
        spare.clear()
        f.c.clear()
        image = size.crop_and_rescale(image)
        f.__init__(*image.shape[:2])
        for c in range(3):
            f.c[c][:] = image[..., c]
        del image
    else:
        size.crop_and_rescale(np.broadcast_to(0.0, (f.h, f.w, 3)))  # only works out the pixel size
    px = size.pixel_size_um
    opened(f.h, f.w, f.n)
    done("Metering")

    # FilmingStage.expose
    def expose(s):
        raw = film._rgb_to_film_raw(f[s] * gain, color_space=io.input_color_space, apply_cctf_decoding=io.input_cctf_decoding)
        raw *= 2 ** cam.exposure_compensation_ev
        f[s] = raw
    each("Exposing the film", f, expose)
    h = render.halation
    if h.boost_ev != 0:  # boost_highlights scales by the brightest value of all three colours
        whole = np.stack(f.c, -1)
        spare.extend(f.c)
        f.c = []
        boost_highlights(whole, h.boost_ev, h.boost_range, h.protect_ev, out=whole)
        for c in range(3):
            f.c.append(take_buffer((f.h, f.w)))
            f.c[c][:] = whole[..., c]
        del whole
    diffuse(f, cam.diffusion_filter, px)
    if cam.lens_blur_um > 0:
        for c in range(3):
            blur(f.c[c], cam.lens_blur_um / px, f.c[c])
    done("Exposing the film")
    tick("Halation", 0)
    halation(f, h, px, bw.sampled if pipe.film.info.channel_model == "bw" else None)
    fix = pipe._color_reference_service.black_white_filming_exposure_correction()
    for s in f.rows():
        f[s] = np.log10(np.fmax(f[s] * fix, 0.0) + 1e-10)
    done("Halation")

    # FilmingStage.develop
    tick("Developing the film", 0)
    curves = np.asarray(pipe.film.data.density_curves)
    curves = curves - np.nanmin(curves, axis=0)
    couplers(f, px, pipe.film, render, curves)
    done("Developing the film")
    tick("Grain", 0)
    grain(f, px, render.grain, curves, pipe.film.data.density_curves_layers, pipe.film.info.type, pipe.settings.use_fast_stats)
    done("Grain")

    if not io.scan_film:
        # PrintingStage.expose
        low, high = -np.array(render.grain.density_min), np.nanmax(pipe.film.data.density_curves, axis=0)
        refs, to_print = pipe._color_reference_service, printing._film_cmy_to_print_log_raw
        refs.log_raw_print_black, refs.log_raw_print_white = to_print(np.zeros((1, 1, 3)) + low), to_print(high[None, None, :])
        fix, glass = None, pipe.enlarger.diffusion_filter

        def enlarge(s):
            nonlocal fix
            raw = 10 ** pipe._lut_service.spectral_compute_enlarger(f[s], spectral_calculation=to_print, data_min=low, data_max=high,
                                                                    use_lut=pipe.settings.use_enlarger_lut)
            raw *= pipe.enlarger.print_exposure
            if fix is None:
                fix = refs.black_white_printing_exposure_correction()
            raw *= fix
            f[s] = raw if glass.active else np.log10(np.fmax(raw, 0.0) + 1e-10)
        each("Printing", f, enlarge)
        if glass.active:
            diffuse(f, glass, px)
            for s in f.rows():
                f[s] = np.log10(np.fmax(f[s], 0.0) + 1e-10)
        for s in f.rows():
            f[s] = printing.develop(f[s])
        done("Printing")

    # ScanningStage.scan
    g = None if io.scan_film else pipe.print_render.glare
    field = glare(g, f) if g is not None and g.active and g.percent > 0 else None

    def look(s):
        original = glare_module.compute_random_glare_amount
        glare_module.compute_random_glare_amount = lambda *_: field[s]
        try:
            f[s] = scan._density_to_rgb(f[s], use_lut=pipe.settings.use_scanner_lut)
        finally:
            glare_module.compute_random_glare_amount = original
    each("Scanning", f, look)
    if field is not None:
        spare.append(field)
    field = None
    sigma, amount = pipe.scanner.unsharp_mask
    for c in range(3):
        if pipe.scanner.lens_blur > 0:
            blur(f.c[c], pipe.scanner.lens_blur, f.c[c])
        if sigma > 0 and amount > 0:  # apply_unsharp_mask
            x = f.c[c]
            y = blur(x, sigma)
            np.subtract(x, y, out=y)
            y *= amount
            x += y
            spare.append(y)
    for s in f.rows():
        sink(s.start, scan._apply_cctf_encoding(f[s]))
    done("Scanning")
    spare.extend(f.c)  # ready for the next photo of this size
    return times
