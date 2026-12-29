# pocket-darkroom

Runs the real [spektrafilm](https://github.com/andreavolpato/spektrafilm) film
simulation on an iPhone, in Safari, on raw DNG files. Nothing leaves the device.

**Status: phase 1, engine proof.** `web/` is a bare test page, not the app.

## How it works

| Part | Where | Job |
| --- | --- | --- |
| Engine calibration | `engine/vendor/spektrafilm-rs`, `engine/wasm` | Rust to WebAssembly. Turns film and paper profiles into tables. |
| Raw decoder | `engine/dng` | Bayer and LinearRaw (Apple ProRAW) DNG, uncompressed, lossless JPEG or JPEG XL, to linear ProPhoto. Decodes only the raw tiles it needs. |
| Image processing | `web/shaders`, `web/engine.js` | WebGPU passes, run tile by tile with overlap. |
| Test page | `web/index.html`, `page.js`, `worker.js` | Time per stage, tracked memory, errors. |

Memory depends on the tile size, not on the photo. Grain is keyed to each
pixel's position in the photo, so it is identical whichever tile computes it.

## Open it on an iPhone

Needs iOS 26. The built page is in the repository, so no toolchain is needed.
GitHub Pages can serve it from the repository root; the address is
`https://<user>.github.io/pocket-darkroom/web/`.

To serve it from a computer on the same Wi-Fi instead:

    python3 tools/serve_https.py

HTTPS is required because Safari turns WebGPU off on plain http.

## Build and test

    ./tools/build.sh                        # rebuilds web/pkg
    python3 tools/third_party.py            # refreshes web/THIRD_PARTY.txt

    # needs spektrafilm 0.3.4 (Python 3.13), tifffile, imagecodecs, Playwright
    python tests/reference.py OUT [linear_prophoto.tif]
    node tests/compare.mjs OUT && python tests/report.py OUT
    python tests/make_dngs.py DNG && node tests/dng.test.mjs DNG
    node tests/page.test.mjs SHOTS DNG/proraw_jxl.dng

## Known differences from the Python reference

- Python evaluates wide blurs with a fast recursive filter that comes out up to
  about 10% wider than requested. This engine uses true Gaussians.
- Auto exposure samples single pixels (as spektrafilm-rs does); Python
  pre-blurs. The offset was 0.015 EV on a harsh test scene.
- Grain micro-structure, which only acts on pixels under 0.6 µm, is missing.
- Colour negative films only. No lens corrections or Apple local tone map
  from the DNG are applied.

## Credits and licence

GPLv3 (`LICENSE`). Built on [spektrafilm](https://github.com/andreavolpato/spektrafilm)
by Andrea Volpato (GPLv3; profiles CC BY-SA 4.0) and
[spektrafilm-rs](https://github.com/turbasvin/spektrafilm-rs) by turbasvin
(GPLv3). Details in `web/NOTICE.txt`.
