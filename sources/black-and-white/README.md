# Sources of the black and white film and paper

`negs` and `flx-film-lab` are unmodified copies. Black and white is not part of spektrafilm.

- `negs`: from <https://github.com/bobbygeo/negs>, commit `9c77ee9`. New
  preparations by the spektrafilm-rs contributors (Codex-assisted), 2026, except
  `ilford_hp5_plus.json`: from Fotufilm, <https://fotufilm.com>, Copyright 2026
  MUAStudio Inc., converted for Negs by Noah Haasis (`negs/FOTUFILM_LICENSE.txt`).
- `flx-film-lab`: from <https://github.com/felixjablonka/flx-film-lab>, commit
  `84b2260`. Copyright (c) 2026 Felix Jablonka.

Both are licensed CC BY-SA 4.0 (`flx-film-lab/LICENSE-CC-BY-SA-4.0.txt`), and so
are the changed copies the app uses. Links inside the copied files point to the
projects they came from.

`python3 tools/bw_profiles.py` makes the app's copies from these files. Every
change is listed in `web/data/CHANGELOG.txt`.

| File | From | SHA-256 |
| --- | --- | --- |
| `negs/kodak_trix400_d76_8min.json` | `data/profiles/` | `9f75031fbd6afe8a40b4ed91d4aa7d7855a536fba8487d92713698b18c57f381` |
| `negs/ilford_mgrc_deluxe_grade2.json` | `data/profiles/` | `12c5cb28e875b687bcc9a21078b8c95b8faa4b5ba7051e13f71e2a60f0f308da` |
| `negs/ilford_hp5_plus.json` | `data/profiles/` | `372a13c189606f20a3ba85e1c57b086ed84c097a054f77a3192cd63a1326755c` |
| `negs/FOTUFILM_LICENSE.txt` | `data/` | `cd6ebe8e48447315f672be4f49ab5e67430c26550816dbaba77a68388acc8b0e` |
| `negs/trix400-d76-8min.csv` | `data/profile-sources/bw-expansion/` | `0072018c977f4d71a20ef5b0c138e6200218e07e9de9b715440c1f983069e4bb` |
| `negs/trix400-sensitivity.csv` | `data/profile-sources/bw-expansion/` | `f10a8df016c7f4c61aa121dcf246dad6b6e4e1a0cbf08b38067aaf59e739c105` |
| `negs/ilford-mgrc-grade2.csv` | `data/profile-sources/bw-expansion/` | `769fd42343abee025bc18819e407f9f8d215dc4da31eac2a82827658a26454f9` |
| `negs/recipe.json` | `data/profile-sources/bw-expansion/` | `10943a77f9d527ebbd3253966b8a16cf2d22cb0bc1d3255f9b289bb0c3ff0a10` |
| `negs/README.md` | `data/profile-sources/bw-expansion/` | `5c3b29723d8b11e2f44d8903f6a9aeb0b61b60a1c6da2e4d6f665fe1a17734bd` |
| `negs/preparation-report.json` | `docs/bw-expansion-review/` | `752c840fa6ff1979683c2bd898b86510ed5004d77947118d2db50d1d46f68dd1` |
| `flx-film-lab/ilford_hp5_plus.json` | `profiles/` | `ecec70df44122cb445de5bc1a0c613e1eff776ba44df079c1d658cf9885ce62d` |

HP5 Plus takes its film curve from Negs, only the one for 6.5 minutes, and its
colour sensitivity from FLX Film Lab. The curves for 9.5 and 14 minutes are
estimates and are not used; nor is the curve from FLX Film Lab.

The sharpness of both films is from FLX Film Lab too, same commit: the values that
`tools/bake/bw_mtf.py` fitted to Kodak's chart, kept in `tools/bw_profiles.py`
(GPLv3). `kodak-f4017/trix400-mtf.csv` is that chart, read again for checking by
`tools/kodak_mtf.py` from Kodak's data sheet F-4017 (October 2021, page 8,
SHA-256 `1d86b030cf7a8502e6f1414c630fa2cda30b68df53f49bccccce73c9c6562078`). Its
columns are three ways to place the printed scale; the tests use the first.

Not copied: the data sheet itself, and the HP5 profile of
[Spektrafilm for Android](https://github.com/thetechgeekko/Spektrafilm-android)
(commit `e70771c`), which only served to check the curve.
