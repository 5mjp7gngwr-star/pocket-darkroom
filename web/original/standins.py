"""Stand-ins for the parts of spektrafilm's surroundings that do not exist for
WebAssembly. Import and call install() before importing spektrafilm.

spektrafilm's own files are not changed. Everything replaced is listed in
REPLACED, which the page shows.
"""
import ctypes
import os
import sys
import types

import numpy as np

REPLACED = {
    "numba": "Not available for WebAssembly. Its @njit loops in fast_gaussian_filter, fast_interp, fast_interp_lut, "
             "fast_stats and numba_boost_hightlights run as C compiled to WebAssembly, with the same arithmetic in the "
             "same order. Only the random numbers of fast_stats come from another generator; the original's differ on every run too.",
    "matplotlib.pyplot": "Plotting only. Never used while developing a photo, so it is left out; the rest of matplotlib is the real one.",
    "rawpy, lensfunpy": "Raw files are decoded by this project's own DNG reader, to the same linear ProPhoto RGB. No lens corrections.",
    "OpenImageIO, exiv2": "JPEG and TIFF are written by this project's own writer. The numbers are cut to 8 bits the way the original does it.",
}

_D, _I = ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_int64)
_n, _N, _f = ctypes.c_long, ctypes.c_int64, ctypes.c_double
_SIGNATURES = {
    "fir_2d": ([_D, _D, _n, _n, _D, _n], ctypes.c_int),
    "iir_horizontal": ([_D, _D, _n, _n, _f, _f, _f, _f], None),
    "iir_vertical": ([_D, _D, _n, _n, _f, _f, _f, _f], None),
    "interp3": ([_D, _D, _N, _D, _D, _n], ctypes.c_int),
    "boost_curve": ([_D, _D, _N, _f, _f, _f, _f], None),
    "lut_cubic_2d": ([_D, _n, _n, _D, _n, _D, _N], None),
    "lut_linear_2d": ([_D, _n, _n, _D, _n, _D, _N], None),
    "lut_cubic_3d": ([_D, _n, _D, _D, _N], None),
    "lut_pchip_prepare": ([_D, _n, _D, _D, _D, _D, _D], None),
    "lut_pchip_3d": ([_D, _D, _D, _D, _D, _D, _n, _D, _D, _N], None),
    "seed": ([ctypes.c_uint64], None),
    "binomial": ([_I, _D, _I, _N], None),
    "poisson": ([_D, _I, _N], None),
    "lognormal": ([_D, _D, _D, _N], None),
    "lognormal_mean_std": ([_D, _D, _D, _N], None),
}


def _d(a):
    return a.ctypes.data_as(_D)


def _in(a):
    return np.ascontiguousarray(a, dtype=np.float64)


def _kernels(lib):
    """The compiled replacement of each @njit function, by its name."""
    def ok(code):
        if code:
            raise MemoryError("not enough memory for a blur")

    def out_is(a):
        assert a.flags.c_contiguous and a.dtype == np.float64
        return _d(a)

    def fir(image, output, kernel, radius):
        ok(lib.fir_2d(_d(_in(image)), out_is(output), *image.shape, _d(_in(kernel)), radius))

    def horizontal(image, output, *b):
        lib.iir_horizontal(_d(_in(image)), out_is(output), *image.shape, *b)

    def vertical(image, output, *b):
        lib.iir_vertical(_d(_in(image)), out_is(output), *image.shape, *b)

    def fast_interp(image, x_axis, y_vals):
        x = _in(image)
        axis = _in(x_axis if x_axis.ndim == 2 else np.repeat(x_axis[:, None], 3, 1))
        out = np.empty_like(x)
        ok(lib.interp3(_d(x), _d(out), x.size // 3, _d(axis), _d(_in(y_vals)), len(axis)))
        return out

    def boost(x, y, *p):
        lib.boost_curve(_d(_in(x)), out_is(y), x.size, *p)

    def lut_2d(fn):
        def apply(lut, image):
            image, lut = _in(image), _in(lut)
            out = np.empty((*image.shape[:2], lut.shape[2]))
            fn(_d(lut), lut.shape[0], lut.shape[2], _d(image), image.shape[2], _d(out), out.shape[0] * out.shape[1])
            return out
        return apply

    def lut_3d(lut, image):
        image, out = _in(image), np.empty(image.shape)
        lib.lut_cubic_3d(_d(_in(lut)), lut.shape[0], _d(image), _d(out), out.size // 3)
        return out

    def pchip_prepare(lut):
        n = lut.shape[0]
        parts = [np.empty(lut.shape) for _ in range(3)] + [np.empty((n - 1, n - 1, n - 1, 3)) for _ in range(2)]
        lib.lut_pchip_prepare(_d(_in(lut)), n, *map(_d, parts))
        return tuple(parts)

    def pchip(lut, *rest):
        *parts, image = rest
        image, out = _in(image), np.empty(image.shape)
        lib.lut_pchip_3d(_d(_in(lut)), *(_d(_in(p)) for p in parts), lut.shape[0], _d(image), _d(out), out.size // 3)
        return out

    def binomial(n, p):
        n, p, out = np.ascontiguousarray(n, np.int64), _in(p), np.empty(n.shape, np.int64)
        lib.binomial(n.ctypes.data_as(_I), _d(p), out.ctypes.data_as(_I), out.size)
        return out

    def poisson(lam):
        out = np.empty(lam.shape, np.int64)
        lib.poisson(_d(_in(lam)), out.ctypes.data_as(_I), out.size)
        return out

    def two(fn):
        def draw(a, b):
            out = np.empty(a.shape)
            fn(_d(_in(a)), _d(_in(b)), _d(out), out.size)
            return out
        return draw

    return {
        "_fir_2d_fused": fir, "_iir_horizontal": horizontal, "_iir_vertical": vertical,
        "fast_interp": fast_interp, "_boost_curve_kernel": boost,
        "_apply_lut_cubic_2d": lut_2d(lib.lut_cubic_2d), "_apply_lut_linear_2d": lut_2d(lib.lut_linear_2d),
        "_apply_lut_cubic_3d": lut_3d, "_prepare_lut_pchip_3d_impl": pchip_prepare, "_apply_lut_pchip_3d_prepared": pchip,
        "fast_binomial": binomial, "fast_poisson": poisson,
        "fast_lognormal": two(lib.lognormal), "fast_lognormal_from_mean_std": two(lib.lognormal_mean_std),
    }


# @njit functions that stay plain Python: they only run a handful of times,
# or only from inside the loops above.
SMALL = {"_gaussian_kernel_1d", "_reflect", "mitchell_weight", "safe_index", "clamp_coordinate", "cubic_coordinate_base_fraction",
         "_constant_lut_value_3d", "linear_interp_lut_at_2d", "_cubic_interp_lut_at_3d", "_apply_lut_constant_3d",
         "_fill_monotone_slopes_1d", "_hermite_value", "_linear_mix", "_bilinear_mix", "_clamp_to_range",
         "_pchip_interp_lut_at_3d_prepared", "_cubic_interp_lut_at_2d"}


def install(library):
    """Provide numba and the missing libraries. Returns the compiled library."""
    lib = ctypes.CDLL(library)
    for name, (args, result) in _SIGNATURES.items():
        f = getattr(lib, name)
        f.argtypes, f.restype = args, result
    lib.seed(int.from_bytes(os.urandom(8), "little"))
    compiled = _kernels(lib)

    def njit(fn=None, **_):
        def pick(f):
            if f.__name__ in compiled:
                return compiled[f.__name__]
            if f.__name__ not in SMALL:
                raise NotImplementedError(f"no WebAssembly version of {f.__module__}.{f.__name__}")
            return f
        return pick(fn) if fn else pick

    def module(name, **contents):
        m = sys.modules[name] = types.ModuleType(name, "Stand-in, see standins.py")
        m.__dict__.update(contents)
        return m

    def missing(name):
        def fail(attribute):
            if attribute.startswith("__"):
                raise AttributeError(attribute)
            raise ImportError(f"{name}.{attribute} is not available on the phone")
        return fail

    import colour  # noqa: F401  before the stand-ins: it looks for these libraries itself, and copes without
    module("numba", njit=njit, prange=range)
    kind = lambda n: type(n, (), {})
    module("exiv2", ExifData=kind("ExifData"), IptcData=kind("IptcData"), XmpData=kind("XmpData")).__getattr__ = missing("exiv2")
    for name in ("OpenImageIO", "rawpy", "lensfunpy"):
        module(name).__getattr__ = missing(name)
    import matplotlib
    import skimage.transform  # noqa: F401
    matplotlib.pyplot = module("matplotlib.pyplot")
    matplotlib.pyplot.__getattr__ = missing("matplotlib.pyplot")
    return lib
