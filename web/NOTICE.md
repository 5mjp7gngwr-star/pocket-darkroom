# Credits and licences

Pocket Darkroom is free software under the GNU GPL, version 3 (`LICENSE`).
It comes with no warranty. It is not affiliated with or endorsed by the
authors below or by any film manufacturer; film names are trademarks of their
owners and only identify the stock being simulated.

## spektrafilm by Andrea Volpato
<https://github.com/andreavolpato/spektrafilm>

- The simulation model. Halation presets, the sublayer grain model and the
  exponential blur mixture were ported from version 0.3.4 (GPLv3).
- The film and paper profiles in `data/profiles`, copied unmodified, and data
  derived from them. Licensed CC BY-SA 4.0; full terms in
  `data/SPEKTRAFILM_LICENSE.txt`.
- `data/luts/spectral_upsampling/irradiance_xy_tc.npy` (the hanatos2025
  spectral upsampling table, credited to hanatos,
  <https://github.com/hanatos>) and the neutral filter table in
  `data/filters`, as distributed with spektrafilm and spektrafilm-rs.

## spektrafilm-rs by turbasvin
<https://github.com/turbasvin/spektrafilm-rs>, GPLv3, commit `9dd59b0`

- The calibration engine, compiled to WebAssembly. Changes are listed in
  `engine/vendor/spektrafilm-rs/PATCHES.md`.
- The base of most WebGPU shaders in `shaders/`. Each modified file says what
  was changed.

Modified for Pocket Darkroom in December 2026.

## Other libraries
JPEG XL decoding is by jxl-oxide. The WebAssembly module's Rust dependencies
and their licence texts are in `THIRD_PARTY.txt`.
