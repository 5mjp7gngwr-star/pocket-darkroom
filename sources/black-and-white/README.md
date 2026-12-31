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
| `flx-film-lab/kodak_t_max_100.json` | `profiles/` | `e6779788d115ab098be79004f9c241207f3aec94fcad3bb7017df2dddc1fb192` |
| `flx-film-lab/kodak_double_x_5222.json` | `profiles/` | `f202a9052b7510cff2407519499d2e0859beffd03a2fdcf9a79adf4bfa7f7cee` |
| `flx-film-lab/agfa_apx_400.json` | `profiles/` | `f0ee452ea4924a4e2ab8a97dbe3db54b632a655292e494f1de911e22829e81ce` |
| `flx-film-lab/fujifilm_neopan_100_acros_ii.json` | `profiles/` | `2d1cb4488fcc2365ca61ecbb2df8f13e66989f795c71da147c1970d1580a5d55` |

HP5 Plus takes its film curve from Negs, only the one for 6.5 minutes, and its
colour sensitivity from FLX Film Lab. The curves for 9.5 and 14 minutes are
estimates and are not used; nor is the curve from FLX Film Lab.

The sharpness of Tri-X and HP5 Plus is from FLX Film Lab too, same commit: the values that
`tools/bake/bw_mtf.py` fitted to Kodak's chart, kept in `tools/bw_profiles.py`
(GPLv3). `kodak-f4017/trix400-mtf.csv` is that chart, read again for checking by
`tools/kodak_mtf.py` from Kodak's data sheet F-4017 (October 2021, page 8,
SHA-256 `1d86b030cf7a8502e6f1414c630fa2cda30b68df53f49bccccce73c9c6562078`). Its
columns are three ways to place the printed scale; the tests use the first.

`charts` holds what `tools/bw_charts.py` read from the makers' data sheets for
T-Max 100, Double-X 5222, APX 400 and Neopan 100 Acros II. The tests measure against
these files, and the app uses the curves and the colour sensitivity of all but APX 400
from them.
`d0.3` and `d1.0` are the densities the colour sensitivity was measured for; the
app uses 0.3 for the Kodak films. `doublex2003-mtf.csv` is only there to compare.
`acros2-spectrogram.csv` is Fujifilm's colour chart as printed, a "spectrogram to daylight
(5400K)"; `acros2-sensitivity.csv` is the same with that daylight taken out.

| Data sheet | From | SHA-256 |
| --- | --- | --- |
| Kodak F-4016, T-Max 100, June 2018 | <https://kodakprofessional.com/sites/default/files/wysiwyg/pro/resources/f4016_TMax_100.pdf> | `00518d7d1e296d6065f6e41ea3db999e5d8714679fb3d2b76d9a49eb207113be` |
| Kodak H-1-5222, Double-X, March 2022 | <https://www.kodak.com/content/products-brochures/Film/DOUBLEX-Technical-Data-EN.pdf> | `5ac74c3084d36170b0eaaa85606df3c7a866406155fbc0c43dd5b3c7b2e0e839` |
| Kodak H-1-5222, October 2003, a private copy | <https://juneleung.github.io/filmdoc/Kodak/BW/5222-Double-X.pdf> | `a024aaaad202b9ee13edc4f160e0a77981ada5c83c94bad6985c719897545d71` |
| Agfa-Gevaert APX 400, August 1995, a private copy | <https://125px.com/docs/film/agfa/apx400.pdf> | `dbce281b8618e6ba96897917482cb5e17933d1c4d499e7f9f056233eb2a4143a` |
| Fujifilm AF3-0258E, Neopan 100 Acros II, February 2020 | <https://asset.fujifilm.com/www/ca/files/2020-07/fb477bd9803b3c27ab592edcf9f3567c/AF3-0258E_PIB-NEOPAN-100-ACROSII-135-3_data-sheet.pdf> | `afb5e24db0d9b7a219b6682b640237a525b7927e8cf1b95ba2299c0be6385cdd` |

Fujifilm's sheets for Neopan 100 Acros II (AF3-0258E and AF3-0259E) have no sharpness
chart, so that film gets the sharpness of T-Max 100 as an estimate.

Not copied: the data sheets themselves, and the HP5 profile of
[Spektrafilm for Android](https://github.com/thetechgeekko/Spektrafilm-android)
(commit `e70771c`), which only served to check the curve.
