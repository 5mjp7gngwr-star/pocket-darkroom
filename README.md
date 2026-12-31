# Pocket Darkroom

Develops raw photos with a true film simulation, on an iPhone, in Safari. It runs
[spektrafilm](https://github.com/andreavolpato/spektrafilm), which models film and
paper from their measured spectra. Free, works offline, and photos never leave
the device.

**Open it: <https://5mjp7gngwr-star.github.io/pocket-darkroom/web/>**

Version 1.0. Tested on an iPhone with Safari 27.2. Black and white is newer. It
works on an iPhone 16 Pro too, tested with Tri-X and the corrected sharpness: the
preview, Actual pixels, Save at 48 megapixels, Save with Original at 12
megapixels, and offline in Airplane Mode. T-Max 100, Double-X 5222 and APX 400 are
newer still, and so is Neopan 100 Acros II. They work on the iPhone 16 Pro as well:
all four were tested zoomed in on the preview at 12 megapixels, and one of them also
with Save, Save with Original, and offline in Airplane Mode. The four have not been
tested at 48 megapixels on an iPhone. The film browser and the camera effects are
the newest part and have not been tried on an iPhone yet.

## What it does

- Opens DNG files: Apple ProRAW and Bayer raw, up to 48 megapixels.
- 16 negative films on 8 papers, and 4 slide films.
- Black and white: Kodak Tri-X 400, T-Max 100 and Double-X 5222, Ilford HP5 Plus,
  Agfa APX 400 and Fujifilm Neopan 100 Acros II, on Ilford Multigrade paper.
  These are not part of spektrafilm; see "Black and white" below.
- A film browser: films by group, favorites first, and **Try all films**, which shows
  your photo in every film with the exposure you have set.
- Camera effects, off by default: pinhole, toy lens, light leaks and a square crop.
  They are not part of the film or of spektrafilm; see "Camera effects" below.
- Exposure in third stops (±3), grain and halation, with a live preview. Your own presets.
- Pinch to zoom, actual pixels, and hold to compare with the undeveloped photo.
- Saves JPEG or TIFF, with the date the photo was taken, but no location or camera data.
- Two ways to save: **Save** uses a fast engine that closely matches spektrafilm.
  **Save with Original** runs the unmodified Python program itself.

## How to use it

1. In Photos, open a ProRAW photo, tap Share, then **Export Unmodified Original**, and save it to Files.
2. Open the app and tap **Open** to choose that file.
3. Choose a film and a paper, then adjust exposure, grain and halation.
   **All films**, at the start of the film row, opens the browser. Tap a star to keep
   a film in front, or **Try all films** to compare them on your photo.
   **Camera** has the camera effects; a dot on the tab says that one is on.
4. Tap **Save**, choose JPEG or TIFF, then:
   - **Save**: full size, in seconds.
   - **Save with Original**: about 80 seconds at 12 megapixels. The first time it
     downloads 47 MB. Stay on the page until it is done.
5. In the share sheet, choose **Save Image**.

To use it like an app, tap Share in Safari, then **Add to Home Screen**. It works
offline once About says "Ready to use offline".

## Limits

- Needs iOS 26 or later, for WebGPU in Safari.
- Raw DNG only. JPEG and HEIC photos are refused.
- Save with Original is limited to 12 megapixels, because of the memory Safari
  allows a page. Larger photos are reduced; the fast Save keeps every pixel.
- Leaving the page or locking the phone pauses or ends a save with Original.
- In a Private tab, presets and offline files are deleted when the tab closes.
- No lens corrections, and Apple's local tone map in the DNG is not applied.
- The fast engine is very close to the original, not identical: see "Known
  differences from the Python reference" below.

## How it works

| Part | Where | Job |
| --- | --- | --- |
| Engine calibration | `engine/vendor/spektrafilm-rs`, `engine/wasm` | Rust to WebAssembly. Turns film and paper profiles into tables. |
| Prepared tables | `tools/bake.mjs`, `web/tables.js`, `web/data` | The calibration of every film and paper, done ahead of time. Bit-identical to doing it on the phone. |
| Raw decoder | `engine/dng` | Bayer and LinearRaw (Apple ProRAW) DNG, uncompressed, lossless JPEG or JPEG XL, to linear ProPhoto. Decodes only the raw tiles it needs. |
| Camera effects | `engine/camera`, `web/camera.js` | Changes the light before either engine gets it. See below. |
| Image processing | `web/shaders`, `web/engine.js` | WebGPU passes, run tile by tile with overlap. |
| App | `web/index.html`, `app.js`, `app-worker.js`, `sw.js` | Interface, preview, saving, offline use. |
| Files | `web/output.js`, `engine/wasm/src/jpeg.rs` | Full-size JPEG and TIFF, written strip by strip. |
| Speed test | `web/test.html`, `test-page.js`, `test-worker.js` | Time per stage, tracked memory, errors. |
| Original mode | `web/original`, `engine/original` | The Python program itself. See below. |
| Save with Original | `web/with-original.js` | Runs Original mode from the app: settings, download, progress, time left. |

Memory depends on the tile size, not on the photo. Grain is keyed to each
pixel's position in the photo, so it is identical whichever tile computes it.

## Original mode

Runs the unmodified Python spektrafilm 0.3.4 in Pyodide: all 20 films, 8 papers
and 132 settings. Against spektrafilm on a desktop computer, 83 finished photos
of 0.14 megapixels were identical in every 8-bit pixel with the glare off,
grain included. Full-size photos were 100% (3 MP) and 99.999% (6 and 12 MP)
identical, off by 1 of 255 at most; at 6 and 12 MP the desktop also worked in
strips, because the untouched program needs too much memory there. Glare is random in the original too and
matches in its statistics.

| Size | Python memory, peak | Time on the test computer |
| --- | --- | --- |
| 3 MP | 406 MB | 37 s |
| 6 MP | 628 MB | 87 s |
| 12 MP | 1038 MB | 171 s |

About 100 MB of program files come on top.

What is replaced, all of it outside spektrafilm's files (`standins.py`, `strips.py`):

- **Numba.** The loops of its five helper modules run as C (`engine/original/helpers.c`).
  Only the random numbers of `fast_stats` come from another generator.
- **The order of work.** The original keeps 81 wavelengths for every pixel at
  once. Here steps that look at single pixels get the photo in strips, and blurs
  get one colour of the whole photo. There are no overlapping tiles, so no seams.
- **rawpy, lensfunpy.** The app's DNG decoder is used. No lens corrections.
- **OpenImageIO, exiv2.** The app's JPEG and TIFF writer is used. No colour profile is embedded.
- **matplotlib.pyplot.** Left out; it only draws plots.

Not offered: `taps` and `debug.print_timings`, which inspect the program.

## Black and white

spektrafilm has no black and white film. The app adds six, all printed on Ilford
Multigrade RC Deluxe, grade 2. Black and white film only goes on that paper, and
colour film never does.

| Film | Development | Estimated |
| --- | --- | --- |
| Kodak Tri-X 400 | D-76, 8 minutes, 20 °C | |
| Ilford HP5 Plus | ILFOTEC HC 1+31, 6.5 minutes, 20 °C | Colour sensitivity, grain, sharpness |
| Kodak T-Max 100 | D-76, small tank, 6.5 minutes, 20 °C | Curve |
| Kodak Double-X 5222 | D-96, 6.5 minutes, 21 °C | |
| Agfa APX 400 (Agfa-Gevaert's film of 1995) | Refinal, 6 minutes, 20 °C | The developer of the curve |
| Fujifilm Neopan 100 Acros II | Microfine, small tank, 10 minutes, 20 °C | Sharpness |

**Accurate here means matching the charts Kodak, Ilford, Agfa and Fujifilm publish,
not a real roll of film.** Nobody measured a roll, a developer or a print for this. Measured
on the density each engine really uses:

| | Fast engine | Original |
| --- | --- | --- |
| Tri-X curve against Kodak's chart, 137 points, worst | 0.30% of the density range | 0.30% |
| Multigrade curve against Ilford's chart, 35 points, worst | 0.78% | 0.79% |
| Tri-X colour sensitivity, 400 to 650 nm, worst | 0.024 log units | 0.024 |
| HP5 Plus curve against a second reading of Ilford's chart, worst | 0.38% | 0.38% |
| Tri-X grain, RMS granularity (Kodak publishes 17) | 16.9 to 17.0 | 16.9 to 17.1 |
| HP5 Plus grain, set to the same 17 as an estimate | 16.9 to 17.0 | 16.9 to 17.1 |
| Tri-X sharpness against Kodak's chart, 2.4 to 71 cycles/mm, 48 megapixels, worst | 3.0% | 2.9% |
| The same at 12 megapixels, 2.4 to 36 cycles/mm, worst | 2.9% | 2.6% |
| Pixels that are not neutral grey | 0 | 0 |

- **HP5 Plus is made from two sources.** Its curve (ILFOTEC HC 1+31, 6.5 minutes)
  comes from Negs, whose data is from Fotufilm by MUAStudio Inc. Its colour
  sensitivity comes from FLX Film Lab and is an interpretation, because Ilford's
  chart has no labelled scale.
- Beyond the edges of Ilford's chart, in extreme highlights, every source has to
  guess. There the two readings of HP5 Plus differ by up to 0.29 in density.
- **HP5 Plus grain and sharpness are estimates.** Ilford does not publish them, so
  it gets those of Tri-X.
- **Sharpness** follows the chart in Kodak's F-4017. Light scatters in the film,
  which blurs, and development by-products hold back their surroundings, which
  sharpens edges. Both were fitted by Felix Jablonka for FLX Film Lab. How strong
  the edge effect must be depends on the film curve, so it is worked out for each
  film here. Response in %, 48 megapixels, grain off:

  | Cycles/mm | Kodak | Fast | Original | Before, fast | Before, Original |
  | --- | --- | --- | --- | --- | --- |
  | 2.4 | 106.3 | 103.2 | 103.6 | 97.0 | 96.6 |
  | 5 | 109.4 | 110.4 | 110.6 | 89.7 | 88.5 |
  | 8 | 111.1 | 114.4 | 114.3 | 78.7 | 77.0 |
  | 16 | 107.4 | 109.1 | 109.0 | 50.9 | 50.4 |
  | 24 | 99.8 | 98.8 | 98.8 | 35.3 | 36.3 |
  | 36 | 81.0 | 79.1 | 79.1 | 26.5 | 27.4 |
  | 50 | 55.3 | 54.6 | 54.6 | 21.5 | 21.8 |
  | 60 | 38.7 | 38.8 | 38.8 | 18.7 | 18.8 |
  | 71 | 25.2 | 24.9 | 24.9 | 16.2 | 16.2 |
- At 12 megapixels the finest detail comes out sharper than Kodak's chart: 7% at
  43 and 22% at 50 cycles/mm. The pixels are too coarse there, and only a filter
  that leaves dark rings around highlights could correct it.
- What Kodak's chart does not show, highlights above density 2.1, is an
  assumption in the source too. So are the neutral tone of film and paper.
- There is one grade of paper, and no colour filters in front of the lens.
- "Matches spektrafilm" is not shown, because there is nothing there to match.

### T-Max 100, Double-X 5222 and APX 400

The profiles come from FLX Film Lab. Every chart was read again from the makers'
data sheets with `tools/bw_charts.py`, and the app is measured against those
readings. Where there are two figures, the first is the fast engine, the second Original.

| | Limit | T-Max 100 | Double-X 5222 | APX 400 |
| --- | --- | --- | --- | --- |
| Curve against the maker's chart, worst | 1% of the density range | 0.02% (against the estimate) | 0.57%, 0.56% | 0.31%, 0.32% |
| Colour sensitivity, worst | 0.03 log units | 0.012 | 0.009 | 0.009 |
| Sharpness, 48 megapixels, worst | 5% | 3.2%, 3 to 112 cycles/mm | 3.0%, 3 to 85 | 2.1%, 2.2%, 2.4 to 71 |
| Sharpness, 12 megapixels, up to 36 cycles/mm, worst | 5% | 3.2% | 3.5% | 4.8% |
| The same at 43 and 50 cycles/mm | 5% | −0.5%, +3.2% | **+9.7%, +20.2%: missed** | **+9.3%, +18.5%: missed** |
| Grain, RMS, and the published figure | 3% | 7.9 to 8.0, 8 | 13.9 to 14.1, 14 | 14.0, 14 |
| Pixels that are not neutral grey | 0 | 0 | 0 | 0 |
| The two engines, grain and glare off, mean and worst of 255 | | 0.04, 15 | 0.10, 16 | 0.05, 7 |

- **The miss at 12 megapixels** has the same cause as for Tri-X: above 36
  cycles/mm the pixels are too coarse, and the finest detail comes out too sharp.
- **The curve of T-Max 100 is an estimate.** Kodak recommends 6.5 minutes, but only
  prints curves for 6, 7.5 and 10. The one used lies between 6 and 7.5, at each
  exposure by the logarithm of the time. The same method predicts the printed
  7.5 minutes from 6 and 10 to within 1.2% of the density range, over more than
  twice the gap. Kodak gives D-76 for the grain and sharpness, but not the time.
- **T-Max 100 has two charts of colour sensitivity**, for a density of 0.3 and of
  1.0 above base. FLX Film Lab took 1.0, Negs and Fotufilm 0.3. The app uses 0.3,
  because with it Kodak's own filter factors come out better: 3.9 for the red
  No. 25 in tungsten light, where Kodak says 4, against 5.3. Over ten factors the
  typical error is 0.48 stops instead of 0.68. The filters are those of Kodak's
  Wratten 2 data sheets.
- **Double-X** also has both. The factors do not decide there (0.31 and 0.33
  stops), so 0.3 is used for the same reason and because Kodak drew it wider. Its
  curve was read again, because FLX's was up to 1.2% off. Kodak's sharpness chart
  changed by up to 6% between 2003 and 2022; the app follows the one of 2022.
- **APX 400:** Agfa does not name the developer of its curve. Refinal, 6 minutes,
  which it does name for the grain, has the same contrast (0.65), so that is
  assumed. The AgfaPhoto APX 400 sold today is a different film.
- **Sharpness** takes a wide part in addition to the narrow one: in the light
  scatter for Double-X and APX 400, in the edge effect for T-Max 100. One width
  alone missed the charts by 5 to 25%. Fitted with `tools/bw_sharpness.py`.

### Neopan 100 Acros II

The profile comes from FLX Film Lab too. The curve and the colour sensitivity were read
again from Fujifilm's data sheet AF3-0258E. The daylight is taken out of the colour chart,
because Fujifilm describes it as a "spectrogram to daylight (5400K)".

| | Limit | Fast engine | Original |
| --- | --- | --- | --- |
| Curve against Fujifilm's chart, worst | 1% of the density range | 0.08% | 0.08% |
| Colour sensitivity at the 5 nm steps the app calculates with, worst | 0.03 log units | 0.000 | 0.000 |
| Blue, green, red and deep red subjects in daylight, against the whole chart, worst | 0.03 stops | 0.023 | 0.023 |
| The same colours as recorded from a photo, chart held level from 400 to 397.5 nm, worst | 0.03 stops | 0.012 | 0.013 |
| The same with the chart cut off at 400 nm, for comparison | 0.03 stops | 0.038, blue: over | 0.038, blue: over |
| Sharpness against **the chart of T-Max 100, not Fujifilm's own**, 48 megapixels, worst | 5% | 3.6% | 3.6% |
| The same at 12 megapixels, up to 36 and up to 50 cycles/mm | 5% | 3.1%, 3.2% | 3.1%, 3.2% |
| Grain, RMS (Fujifilm publishes 7) | 3% | 6.9 to 7.0 | 7.0 |
| Pixels that are not neutral grey | 0 | 0 | 0 |

- **Against the whole colour chart it misses by 0.093 log units**, just before 650 nm,
  where the limit is 0.03. spektrafilm counts light in fixed steps of 5 nm, and between
  650 and 655 nm Fujifilm's curve drops almost upright. No values at those steps could
  follow it: the best possible is 0.08. At the steps themselves the app uses Fujifilm's
  own values, so the subjects above test what is lost between them.
- **Deep red is the least certain part.** Fujifilm's chart and its factor for the red
  No. 25 filter disagree by about one stop: from the chart it comes out at 4.2 in
  daylight, where Fujifilm says 8.
- **Where the chart begins, an assumption is needed.** It begins at 400 nm, and the step
  there stands for 397.5 to 402.5 nm. The test holds the chart level for that half step,
  for this film only; the worst colour is then 0.013 stops off, and a strong blue 0.008.
  Cut off at 400 nm instead, a strong blue is 0.038 stops too bright, over the limit. But
  that would be a film blind just below 400 nm, about which the chart says nothing.
- **Sharpness is an estimate, taken from T-Max 100**, because Fujifilm publishes no
  chart (MTF), neither in AF3-0258E and AF3-0259E nor for the first Acros. The two
  films resolve nearly the same: 60 and 200 lines/mm at low and high contrast, against
  63 and 200 for T-Max 100 (F-4016).

### Settings

**In the fast engine** the film has one layer, and one grain pattern for all three
colours. **Original** always works with three layers, so `web/original/bw.py` gives it
the same layer three times with a third of the density each. Its files stay
unmodified. These settings differ from its defaults for colour film:

| Setting | Without it |
| --- | --- |
| `dir_couplers` within each layer only, as strong and wide as the edge effect | Up to 119 of 255 off as for colour, 74 without it |
| `apply_hanatos2025_adaptation_window` off | Stops with an error |
| Same halation strength for all three layers | Up to 101 of 255 off |
| Light scatter of Tri-X, the same for all three layers | Up to 223 of 255 off |
| Same grain settings for all three layers, grains three times as large | Grain about 40% too weak |
| `midscale_neutral_density` filled in | Refused by its own check; the value has no effect |
| `neutral_print_filters_from_database` off, neutral filters 0 | Only a warning; the picture is the same |

Grain is a little larger the larger the pixels are, to make up for the blur
spektrafilm applies per pixel. Otherwise 12 megapixels would measure less than 17.

With grain and glare off the two engines differ by 0.06 of 255 on average, and by
22 at worst: single pixels next to hard edges in a synthetic test scene, 8 at
worst in a photo. That comes from Python's quick approximation of wide blurs (see
"Known differences"); with exact blurs in its place the worst is 0.15.
In the browser, Original gives the same black and white pixels as on a desktop
computer, all of them, grain included.

## Camera effects

**Camera effect, not part of the film**, as the app says too. They change the light
before it reaches the film. Grain, halation and the film's own sharpness come
afterwards, so grain stays sharp on top of a soft picture. Neither engine is
changed: each gets a different picture to develop. One piece of code makes that
picture for both, for the preview and for the saved file. With everything off the
engines get the photo itself.

The exposure is metered on the whole photo, before any effect. So the middle of the
picture keeps its brightness, and corners that a real camera would leave dark are dark.
A camera has one lens, so the pinholes and the toy lens exclude each other.

### Pinhole

There is no glass, so everything is equally soft, from the middle to the corners. All
lengths are on the film, whose long edge is 35 mm here, as in spektrafilm.

| | Formula |
| --- | --- |
| Distance from hole to film | *f* = *f*₃₅ × diagonal of the film / 43.27 mm. *f*₃₅ is the 35 mm equivalent focal length in the DNG, or 24 mm if it has none |
| Diameter of the ideal hole | *d* = 1.9 √(*f* λ), λ = 550 nm (Rayleigh). The larger hole is twice as wide |
| Contrast left in lines of ν per mm | *C*(ν) = 4 / (π *a*²) × ∫ √(*a*² − (*x* + *s*)²) cos(2π ν *x*) d*x*, from *x* = 0 to *a* − *s*, with *a* = *d* / 2 and *s* = λ *f* ν / 2 |
| Light at the distance *r* from the middle | cos⁴θ = 1 / (1 + *r*² / *f*²)² |

*C* covers both causes of softness at once. Seen as plain shadows, every point of the
subject becomes a disc as wide as the hole, so a wide hole is soft. Light also bends at
the edge of the hole (diffraction), and more so the narrower it is. The ideal hole is the
best compromise. The formula is the overlap of two copies of the hole, shifted by
2*s*, with the phase that light from off the centre arrives with (Fresnel's
approximation). It is averaged over five wavelengths for each colour: 590 to 650, 510 to
570 and 430 to 490 nm. Red is therefore a little softer than blue in a small hole.

At 24 mm, a 3:2 or 4:3 photo gets a hole of 0.22 mm, about f/111, and corners
1.7 stops darker. At 77 mm it is 0.39 mm, f/198, and
0.2 stops. The fourth power is four separate losses: the hole looks narrower from the side (once),
the film is further away (twice) and the light falls on it at a slant (once).

What is left out: the extra exposure time a pinhole needs, and the thickness of the
plate it is made in. What the phone's own lens did to
the photo stays in it.

### Toy lens

An impression, not a measured lens. The slider is the strength *s*, from 0 to 1. ρ is 0 in
the middle and 1 in the corners.

| | At full strength |
| --- | --- |
| Softness | None up to ρ = 0.2, then growing to a blur of 0.5% of the diagonal in the corners |
| Dark corners | 2.2 stops × ρ^2.4 |
| Distortion | Barrel-shaped: the middle about 5% larger |
| Color fringing | Green 0.3% and blue 0.6% off red in the corners |

### Light leaks

One to three gaps at the edges, chosen by a number that **Shuffle** changes. The number
is saved with the look, so the saved photo and a preset have the leak that you saw. Red
gets deepest into the film, yellow stays near the gap. The light is added before
development, so the film responds as it does to any other light: it saturates, and
halation spreads it. It does not come through the lens, so the exposure slider does not
change it.

The strength *s* (0 to 1) changes how bright the leak is and how far it gets:

| | |
| --- | --- |
| Brightness at the gap | 2^(5*s*) − 1 middle greys: 2.5 stops above grey at 50%, 5 at 100% |
| Falling off into the frame | exp(−(*t* / *D*)²), *t* in short sides of the frame |
| Depth *D* for red | 0.045 to 0.08, by chance, plus 0.32 *s*⁴. Green gets 62% as far, blue 42% |
| Along the edge | A spot, or most of the side; 0.8 *s*⁴ wider |

Because of the fourth power a leak stays at the edges up to 50% and floods the photo at
100%.

### Square

The middle of the photo, as a cut from the same film. Grain and halation therefore
keep their size.

### Tested

Generated patterns, the shipped WebAssembly, and formulas written a second time in the
test: the pinhole's softness comes from Fresnel's integral for a point of light there.

| Test | Limit | Result |
| --- | --- | --- |
| Pinhole softness against the formula: 13, 24 and 77 mm, and the larger hole at 24 mm | 2% | 0.15% at most |
| Width of a point of light, both holes | 2% | 0.07% at most |
| Corner darkening against cos⁴, 81 places each at 13, 24, 24 square and 120 mm | 2% | 0.01% at most |
| All effects off, fast engine: 26 films, preview and saved TIFF | Identical | 52 of 52 |
| All effects off, Save with Original: 26 films | Identical | 26 of 26 |
| Fast against Original, eleven looks with effects: colour, mean | 1 dE2000 | 0.20 to 0.41 |
| The same, 99th percentile | 3 dE2000 | 1.38 at most |
| The leak on screen against Save and Save with Original, six looks: colour, mean | 1 dE2000 | 0.19, 0.30 at most |
| The same, 99th percentile; another shuffle gives 41 or more | 3 dE2000 | 0.62, 1.02 at most |
| Light leaks at 50%, 250 shuffles in three shapes: light in the middle half of the width and height | 1/30 stop on a middle grey | 0.016 at most |
| The same shuffles, at the edge | 1 stop or more | 2.5 or more |
| The same shuffles at 100%, middle half on average | 1 stop or more | 1.9 or more |
| One notch of the leak's slider, anywhere in the photo | 1/3 stop, never less light | 0.27 at most |
| Black and white with each effect, and with toy lens, leak and square together | Neutral | Every pixel |
| "Actual pixels" against the saved file, with effects | | 1 of 255 at most |

Time and memory, in Chrome with a graphics chip imitated in software. A phone's
times will be different; compare them only with each other. Memory is what the app
itself holds.

| | Time | Most memory |
| --- | --- | --- |
| Try all films, 26 films, 3 MP photo | 1.0 s a film; the page never stood still for more than 33 ms | 198 MB, as before it; the 26 pictures take 10 MB |
| 48 MP save, no effect | 379 s | 360 MB |
| 48 MP save, toy lens | 437 s | 407 MB |
| 48 MP save, pinhole and leak | 374 s | 397 MB |
| 48 MP save, toy lens, leak and square (37 MP) | 298 s | 401 MB |

Each was saved once, so small differences mean nothing. The toy lens took longest,
15% more than no effect.

## Save with Original

The app's controls in the original's own settings. At their defaults nothing is sent.

| App | spektrafilm | Exact? |
| --- | --- | --- |
| Film, paper | The same profiles; slide film sets `io.scan_film` | Yes |
| Exposure | `camera.exposure_compensation_ev`, with `enlarger.print_exposure_compensation` off for prints | Yes |
| Halation | `film_render.halation.halation_amount` | Yes |
| Grain off | `film_render.grain.active` off | Yes |
| Camera effects | The picture is changed beforehand and handed over as metered before the effects, with `camera.auto_exposure` off; for a square, `camera.film_format_mm` is that much smaller | Yes |
| Grain strength *g* | `film_render.grain.particle_area_um2` × *g*² | No such setting: grain size stands in, and the app says so |

Black and white follows the same table, with its own grain size.

Twelve looks saved both ways differed by 0.17 to 0.41 dE2000 on average over
areas of 12 pixels, with grain equally strong (1.00 times). Half a level
of that is rounding: the original cuts to 8 bits, the app rounds. Six black
and white looks, one per film, differed by 0.23 to 0.59, with grain equally strong;
the number is higher because one grain pattern for all colours evens out less. Eleven
looks with camera effects differed by 0.20 to 0.41, two of them black and white.

The app's engine is shut down while Python runs and started again afterwards.
Photos over 12 megapixels are reduced to 12. The files (47 MB) are downloaded
when it is first used, checked against their hashes, and kept.

## Host it yourself

The built page is in the repository, so no toolchain is needed. GitHub Pages can
serve it from the repository root; the app is then at `/pocket-darkroom/web/`.
To serve it from a computer on the same Wi-Fi instead:

    python3 tools/serve_https.py

HTTPS is required because Safari turns WebGPU off on plain http.

## Build and test

    ./tools/build.sh                        # rebuilds web/pkg
    python3 tools/kodak_mtf.py F4017.pdf    # reads the sharpness chart from Kodak's data sheet
    python3 tools/bw_charts.py SHEETS       # reads the other makers' charts; needs pymupdf and colour-science
    python3 tools/bw_sharpness.py           # fits the sharpness to them
    python3 tools/bw_profiles.py            # rebuilds the black and white profiles from sources/
    node tools/bake.mjs                     # rebuilds the film and paper tables
    python3 tools/third_party.py            # refreshes web/THIRD_PARTY.txt
    ./tools/build_original.sh               # rebuilds web/original/helpers.so
    python3 -I tools/pack_original.py PYODIDE WHEELS SPEKTRAFILM   # rebuilds web/original/engine
    python3 tools/precache.py               # last: updates the offline file lists

    # needs spektrafilm 0.3.4 (Python 3.13), tifffile, imagecodecs, Playwright
    python tests/reference.py OUT [linear_prophoto.tif]
    node tests/compare.mjs OUT && python tests/report.py OUT
    python tests/reference.py OUT2 linear_prophoto.tif more   # other films, papers, sliders
    python tests/reference.py OUT3 linear_prophoto.tif slides # slide films; the next line for each
    node tests/compare.mjs OUT2 more && python tests/report.py OUT2
    node tests/tables.test.mjs
    python tests/make_dngs.py DNG && node tests/dng.test.mjs DNG
    node tests/page.test.mjs SHOTS DNG/proraw_jxl.dng        # speed test page
    node tests/app.test.mjs SHOTS DNG/portrait.dng           # the app
    node tests/camera.test.mjs                               # camera effects against their formulas
    python tests/files.py SHOTS/camera                       # the files saved with them
    python tests/make_scene.py scene.dng 8064 6048           # a generated landscape
    node tests/large.mjs 48MP.dng none toy pinhole+leak      # time and memory of a large save
    python tests/files.py SHOTS exif                         # the files it saved
    node tests/with-original.test.mjs match OUT4 DNG/proraw_ljpeg_p6.dng && python tests/match.py OUT4
    node tests/with-original.test.mjs flow SHOTS DNG/portrait.dng    # also: large SHOTS 48MP.dng
    python tests/original.py desktop OUT3 && node tests/original-phone.mjs OUT3 && python tests/original.py compare OUT3
    python tests/original.py preview OUT3                        # its preview, in every orientation
    node tests/original.test.mjs DNG/proraw_ljpeg_p6.dng SHOTS DNG/portrait.dng   # its page
    node tests/original-size.mjs PHOTO.dng SHOTS 3 6 12          # its time and memory
    # black and white; HP5.json is ilford_hp5_plus_400.json from Spektrafilm for Android
    python tests/black_white.py original OUT5 linear_prophoto.tif && node tests/black_white.mjs OUT5
    python tests/black_white.py report OUT5 HP5.json             # also: needed OUT5
    python tests/black_white.py original OUT6 linear_prophoto.tif films=kodak_t_max_100,kodak_double_x_5222,agfa_apx_400,fujifilm_neopan_100_acros_ii
    node tests/black_white.mjs OUT6 && python tests/black_white.py report OUT6 films=kodak_t_max_100,kodak_double_x_5222,agfa_apx_400,fujifilm_neopan_100_acros_ii
    # is the output still that of an earlier version, byte for byte?
    node tests/unchanged.mjs OLD_CHECKOUT DNG/portrait.dng && python tests/unchanged.py OLD_CHECKOUT
    node tests/unchanged-app.mjs OLD_CHECKOUT small.dng fast # and through the app, effects off; also: original

## Known differences from the Python reference

- Python evaluates wide blurs with a fast recursive filter that comes out up to
  about 10% wider than requested. This engine uses true Gaussians.
- Auto exposure samples single pixels (as spektrafilm-rs does); Python
  pre-blurs. The offset was 0.015 EV on a harsh test scene.
- Exposure in the app makes the print brighter or darker (spektrafilm's
  `print_exposure_compensation` off). With it on, as in spektrafilm's default,
  the print hides the change. At 0 the two are the same.
- Grain micro-structure, which only acts on pixels under 0.6 µm, is missing.
- No lens corrections or Apple local tone map
  from the DNG are applied.

## Credits and licences

This app is free software under the GNU GPL, version 3 (`LICENSE`), without any
warranty. It is not affiliated with the authors below or with any film
manufacturer; film names are trademarks of their owners.

| Work | Author | Licence |
| --- | --- | --- |
| [spektrafilm](https://github.com/andreavolpato/spektrafilm) 0.3.4, the simulation and the Python program | Andrea Volpato | GPLv3 |
| Film and paper profiles, and the tables made from them | Andrea Volpato | CC BY-SA 4.0 (`web/data/SPEKTRAFILM_LICENSE.txt`; changes in `web/data/CHANGELOG.txt`) |
| Kodak Tri-X 400 and Ilford Multigrade data, from [Negs](https://github.com/bobbygeo/negs) `9c77ee9` | The spektrafilm-rs contributors | CC BY-SA 4.0 (originals in `sources/black-and-white`; changes in `web/data/CHANGELOG.txt`) |
| Ilford HP5 Plus curve, from [Negs](https://github.com/bobbygeo/negs) `9c77ee9`, whose data is from [Fotufilm](https://github.com/DhaliwalX/fotufilm-engine) | MUAStudio Inc. | CC BY-SA 4.0 (the same) |
| Sharpness of Tri-X and HP5 Plus, the fit to Kodak's chart, from [FLX Film Lab](https://github.com/felixjablonka/flx-film-lab) `84b2260` | Felix Jablonka | GPLv3 |
| Kodak T-Max 100, Kodak Double-X 5222 and Agfa APX 400, from [FLX Film Lab](https://github.com/felixjablonka/flx-film-lab) `84b2260`; the curves and colour sensitivity of the Kodak films and the sharpness of all three replaced | Felix Jablonka | CC BY-SA 4.0 (the same) |
| Fujifilm Neopan 100 Acros II, from [FLX Film Lab](https://github.com/felixjablonka/flx-film-lab) `84b2260`; the curve, colour sensitivity and sharpness replaced | Felix Jablonka | CC BY-SA 4.0 (the same) |
| Ilford HP5 Plus colour sensitivity, from [FLX Film Lab](https://github.com/felixjablonka/flx-film-lab) `84b2260` | Felix Jablonka | CC BY-SA 4.0 (the same) |
| [spektrafilm-rs](https://github.com/turbasvin/spektrafilm-rs), the base of the fast engine | turbasvin | GPLv3 |
| [Pyodide](https://github.com/pyodide/pyodide), Python in the browser | The Pyodide developers | MPL-2.0 |

The charts were published by the makers, who keep their rights in them: Kodak
F-4017 (Tri-X), F-4016 (T-Max 100) and H-1-5222 (Double-X), HARMAN technology
(Ilford) for HP5 Plus and Multigrade, Agfa-Gevaert (APX 400) and Fujifilm AF3-0258E
(Neopan 100 Acros II). The data sheets are not in this repository;
`sources/black-and-white` lists where they are.

Full credits are in `web/NOTICE.txt`. The licences of all other libraries are in
`web/THIRD_PARTY.txt` and `web/original/THIRD_PARTY.txt`.
