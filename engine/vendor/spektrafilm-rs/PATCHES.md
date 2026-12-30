# Changes to spektrafilm-rs

Vendored from <https://github.com/turbasvin/spektrafilm-rs> at commit
`9dd59b0380194b93686aaa230a8bb9680aa270a4` (GPL-3.0), December 2026.
Only the `math`, `model`, `core` and `gpu` crates are kept.

- `spektrafilm-gpu`: removed the wgpu and CUDA backends, `select_backend`, the
  examples and their dependencies. The browser's WebGPU is driven from
  `web/engine.js` instead.
- `spektrafilm-math/src/datafs.rs` (new): in-memory data files with a
  `std::fs` fallback. `profile.rs`, `neutral_filters.rs` and
  `spectral_service.rs` read through it.
- BLAS / Accelerate paths are disabled on `wasm32`, which uses the scalar loops.
- `spektrafilm-core`: tests that need the upstream fixtures removed.

- `spektrafilm-math/src/light_sources.rs` (new) and the `select_illuminant`
  matches: tungsten light (`T`) and the Kinoton 75P projector (`K75P`), which
  upstream silently replaces with daylight. That made tungsten films wrong
  (about 10-15 CIEDE2000) and cinema print stocks slightly off (about 0.25-0.6).

- `profile.rs`: a wavelength without sensitivity data (`null`) now counts as not
  sensitive. Upstream reads it as log sensitivity 0, which is full sensitivity,
  and exposed the black and white films by 0.55 log units too much. No colour
  profile has such gaps, so nothing else changes.

No other numerical code was changed. Differences from the reference that affect the
picture are handled outside this folder, in `engine/wasm/src/lib.rs`,
`web/engine.js` and `web/shaders/`:

- per-channel halation strength and scatter widths (upstream averages them),
- halation strength taken from each film's antihalation tag,
- exponential tails as three Gaussians (upstream's GPU path uses one),
- three-sublayer grain with dye-cloud blur (upstream's GPU path is single-layer),
- random streams tied to the position in the photo, so tiles agree.
