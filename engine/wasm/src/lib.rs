//! Browser entry points for Pocket Darkroom.
//!
//! The spektrafilm-rs crates do what they do natively: load profiles, run the
//! spectral calibration and derive every table the GPU chain needs. Instead of
//! a wgpu backend, `Capture` records those tables and hands them to JavaScript,
//! which drives the WGSL shaders through the browser's own WebGPU.
mod jpeg;

use std::path::Path;
use std::sync::Mutex;

use pd_camera::{Camera, Image, Lens, Settings};
use pd_dng::{Dng, Source};
use serde_json::{Map, Value, json};
use spektrafilm_core::{params::RuntimeParams, pipeline::Pipeline, profile, stages::filming};
use spektrafilm_gpu::{ComputeBackend, FilmChainParams, FrontPass};
use spektrafilm_math::{datafs, image::ImageBuf, spectral};
use wasm_bindgen::prelude::*;

const DATA: &str = "/data";
const INPUT_SPACE: &str = "ProPhoto RGB";

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

fn js_err(e: impl ToString) -> JsError {
    JsError::new(&e.to_string())
}

/// Register a data file (profiles/*.json, filters/*.json, luts/...).
#[wasm_bindgen]
pub fn put_file(path: &str, bytes: Vec<u8>) {
    datafs::put(Path::new(DATA).join(path), bytes);
}

/// Current WASM linear memory. It only ever grows, so this is also its peak.
#[wasm_bindgen]
pub fn wasm_bytes() -> f64 {
    #[cfg(target_arch = "wasm32")]
    return core::arch::wasm32::memory_size(0) as f64 * 65536.0;
    #[cfg(not(target_arch = "wasm32"))]
    0.0
}

/// Collects named f32 tables into one blob plus a JSON description.
#[derive(Default)]
struct Bag {
    data: Vec<f32>,
    index: Map<String, Value>,
    meta: Map<String, Value>,
}
impl Bag {
    fn table(&mut self, name: &str, it: impl IntoIterator<Item = f64>) {
        let off = self.data.len();
        self.data.extend(it.into_iter().map(|v| v as f32));
        self.index.insert(name.into(), json!([off, self.data.len() - off]));
    }
    fn set(&mut self, name: &str, v: Value) {
        self.meta.insert(name.into(), v);
    }
    /// Dye spectra: a wavelength with no data must contribute no light, which
    /// is what the NaN handling in the reference does. Fast-math shaders
    /// cannot test for NaN, so encode it as an opaque base density.
    fn dyes(&mut self, name: &str, cd: &[[f64; 3]], base: &[f64]) {
        let bad = |i: usize| base[i].is_nan() || cd[i].iter().any(|v| v.is_nan());
        self.table(name, (0..cd.len()).flat_map(|i| {
            let b = if bad(i) { 1000.0 } else { base[i] };
            let c = cd[i].map(|v| if v.is_nan() { 0.0 } else { v });
            [c[0], c[1], c[2], b]
        }));
    }
}

struct Capture(Mutex<Bag>);

fn curves(c: &[[f64; 3]]) -> impl Iterator<Item = f64> + '_ {
    c.iter().flatten().map(|&v| if v.is_nan() { 0.0 } else { v })
}

impl ComputeBackend for Capture {
    fn name(&self) -> &str {
        "capture"
    }
    fn resident_chain_applies_post_scan(&self) -> bool {
        true
    }
    fn try_run_film_chain(&self, p: &FilmChainParams<'_>) -> Option<ImageBuf> {
        let mut b = self.0.lock().unwrap();
        let FrontPass::Hanatos2025 { tc_lut, rgb_to_adapted_xyz } = &p.front else { return None };
        b.table("tc_lut", tc_lut.data.iter().map(|&v| v as f64));
        b.set("tcSize", json!(tc_lut.size));
        b.set("rgbToXyz", json!(rgb_to_adapted_xyz));

        b.table("film_le", p.film_log_exposure.iter().copied());
        b.table("film_curves", curves(p.film_density_curves_normalized));
        b.set("filmGamma", json!(p.film_gamma));
        b.dyes("film_dyes", p.film_channel_density, p.film_base_density);
        // Printing light and paper sensitivity only ever appear as a product.
        b.table("print_light", p.print_illuminant.iter().zip(p.print_sensitivity).flat_map(|(l, s)| {
            [l * s[0], l * s[1], l * s[2], 0.0]
        }));
        b.set("printNorm", json!(p.print_normalization_factor));
        b.set("preflash", json!(p.preflash));
        b.table("print_le", p.print_log_exposure.iter().copied());
        b.table("print_curves", curves(p.print_density_curves));
        b.set("printGamma", json!(p.print_gamma));
        b.dyes("print_dyes", p.print_channel_density, p.print_base_density);
        b.table("view_light", (0..p.print_channel_density.len()).flat_map(|i| {
            let l = p.viewing_illuminant[i] / p.scan_normalization;
            [l * spectral::CMF_X[i] as f64, l * spectral::CMF_Y[i] as f64, l * spectral::CMF_Z[i] as f64, 0.0]
        }));
        b.set("xyzToRgb", json!(p.scan_xyz_to_rgb));
        b.set("bwRemap", json!(p.bw_xyz_remap));

        if let Some(d) = p.dir_couplers.as_ref() {
            b.table("film_curves_0", curves(d.density_curves_0));
            b.set("dir", json!({
                "matrix": d.couplers_matrix_scaled, "densityMax": d.density_max, "positive": d.is_positive,
            }));
        }
        let g = p.gamut.as_ref()?;
        b.table("cmax", g.cmax.iter().copied());
        b.set("gamut", json!({
            "mode": g.mode, "knee": g.knee, "lightness": g.lightness, "lWhite": g.l_white,
            "lMin": g.l_min, "lMax": g.l_max, "nL": g.n_l, "nH": g.n_h,
        }));
        b.set("glare", p.glare.as_ref().map_or(Value::Null, |g| json!({
            "mu": g.mu, "sigma": g.sigma, "blurPx": g.blur_px, "seed": g.base_seed, "offset": g.rgb_offset,
        })));
        b.set("unsharp", p.unsharp.as_ref().map_or(Value::Null, |u| json!([u.sigma_px, u.amount])));
        Some(ImageBuf { width: 0, height: 0, data: vec![] })
    }

    // Per-stage methods: never reached, the resident chain above is captured.
    fn colorspace_convert(&self, _: &ImageBuf, _: &[[f32; 3]; 3]) -> ImageBuf {
        unreachable!()
    }
    fn cctf_encode_srgb(&self, _: &ImageBuf) -> ImageBuf {
        unreachable!()
    }
    fn cctf_decode_srgb(&self, _: &ImageBuf) -> ImageBuf {
        unreachable!()
    }
    fn gaussian_blur(&self, _: &ImageBuf, _: f32) -> ImageBuf {
        unreachable!()
    }
    fn table_lookup(&self, _: &ImageBuf, _: &[f32], _: &[[f32; 3]]) -> ImageBuf {
        unreachable!()
    }
    fn lut3d_interp(&self, _: &ImageBuf, _: &spektrafilm_gpu::Lut3D) -> ImageBuf {
        unreachable!()
    }
}

/// (first-bounce sigma in um, strength per channel) by film use and
/// antihalation layer. Same table as `_HALATION_PRESETS` in spektrafilm 0.3.4,
/// which spektrafilm-rs does not apply.
fn halation_preset(usage: &str, ah: &str) -> Option<(f64, [f64; 3])> {
    let sigma = match usage {
        "still" => 65.0,
        "cine" => 50.0,
        _ => return None,
    };
    Some((sigma, match ah {
        "strong" => [0.015, 0.005, 0.0],
        "weak" => [0.08, 0.02, 0.0],
        "no" => [0.30, 0.10, 0.015],
        _ => return None,
    }))
}

#[wasm_bindgen]
pub struct Calibration {
    json: String,
    data: Vec<f32>,
}

#[wasm_bindgen]
impl Calibration {
    /// JSON: `{tables: {name: [offset, length]}, ...scalars}`.
    #[wasm_bindgen(getter)]
    pub fn json(&self) -> String {
        self.json.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn tables(&self) -> Vec<f32> {
        self.data.clone()
    }
}

/// Calibrate a film/paper pair. Spatial parameters are returned in micrometres
/// so one calibration serves every image size.
#[wasm_bindgen]
pub fn calibrate(film: &str, print: &str, exposure_ev: f32) -> Result<Calibration, JsError> {
    let dir = Path::new(DATA);
    let file = dir.join(format!("profiles/{film}.json"));
    let film = profile::load_profile_by_name(dir, film).map_err(js_err)?;
    let print = profile::load_profile_by_name(dir, print).map_err(js_err)?;
    let bw = film.is_bw();
    if bw != print.is_bw() {
        return Err(js_err("black and white film and paper only go together"));
    }
    // The vendored crates fall back to daylight for a light source they do not
    // know, which looks plausible and is wrong.
    for light in [&film.info.reference_illuminant, &print.info.viewing_illuminant] {
        if !["D50", "D55", "D65", "T", "K75P"].contains(&light.as_str()) {
            return Err(js_err(format!("unknown light source {light}")));
        }
    }
    let mut params = RuntimeParams::default();
    params.io.input_color_space = INPUT_SPACE.into();
    params.camera.auto_exposure = false; // measured separately, see `autoexposure_ev`
    params.camera.exposure_compensation_ev = exposure_ev;
    if bw {
        // No colour cast to correct, so no filter in the enlarger.
        params.settings.neutral_print_filters_from_database = false;
        params.enlarger.c_filter_neutral = 0.0;
        params.enlarger.m_filter_neutral = 0.0;
        params.enlarger.y_filter_neutral = 0.0;
    }
    let mut pipe = Pipeline::new_with_spectral(film, print, params, dir).map_err(js_err)?;
    let info = &pipe.film.info;
    if let Some((sigma, strength)) = halation_preset(&info.usage, &info.antihalation) {
        let h = &mut pipe.params.film_render.halation;
        h.halation_first_sigma_um = [sigma; 3];
        // One layer: the light reflected off the base is what reaches all of it.
        h.halation_strength = if bw { [strength[0]; 3] } else { strength };
    }
    if bw {
        let text = datafs::read_to_string(file).map_err(js_err)?;
        let own: Value = serde_json::from_str(&text).map_err(js_err)?;
        let get = |k: &str| own["pocket_darkroom"][k].as_f64().ok_or_else(|| js_err(format!("the profile has no {k}")));
        let r = &mut pipe.params.film_render;
        r.grain.agx_particle_area_um2 = get("grain_area_um2")?;
        // One layer scatters light one way.
        r.halation.scatter_core_um = [get("scatter_um")?; 3];
        let or_none = |k: &str| own["pocket_darkroom"][k].as_f64().unwrap_or(0.0);
        r.halation.scatter_tail_um = [or_none("scatter_tail_um"); 3];
        r.halation.scatter_tail_weight = [or_none("scatter_tail_weight"); 3];
        // There are no couplers, but the by-products of development act the same
        // within the layer: they sharpen edges.
        let d = &mut r.dir_couplers;
        d.active = true;
        d.gamma_samelayer_rgb = [get("edge_gamma")?; 3];
        d.gamma_interlayer_r_to_gb = [0.0; 2];
        d.gamma_interlayer_g_to_rb = [0.0; 2];
        d.gamma_interlayer_b_to_rg = [0.0; 2];
        d.diffusion_size_um = get("edge_um")?;
        d.diffusion_tail_um = or_none("edge_tail_um");
        d.diffusion_tail_weight = or_none("edge_tail_weight");
    }
    // Slide films with couplers of their own in spektrafilm 0.3.4
    // (`_apply_film_specifics`), which spektrafilm-rs does not apply.
    let k = match pipe.film.info.stock.as_deref().unwrap_or("") {
        "fujifilm_velvia_100" => Some(0.9),
        "fujifilm_provia_100f" => Some(1.3),
        _ => None,
    };
    if let Some(k) = k {
        let d = &mut pipe.params.film_render.dir_couplers;
        d.gamma_samelayer_rgb = [0.12 * k, 0.08 * k, 0.06 * k];
        d.gamma_interlayer_r_to_gb = [0.12 * k, 0.06 * k];
        d.gamma_interlayer_g_to_rb = [0.08 * k, 0.06 * k];
        d.gamma_interlayer_b_to_rg = [0.06 * k, 0.06 * k];
    }

    let cap = Capture(Default::default());
    let dims = ImageBuf { width: 1000, height: 1000, data: vec![] };
    pipe.process_resident_borrowed(&dims, &cap).ok_or_else(|| js_err("calibration produced no parameters"))?;
    let mut b = cap.0.into_inner().unwrap();

    // Halation, coupler diffusion and grain per channel and per sublayer. The
    // capture struct only has the averaged / single-layer forms.
    let r = &pipe.params.film_render;
    b.set("halation", json!({
        "active": r.halation.active, "scatterAmount": r.halation.scatter_amount,
        "coreUm": r.halation.scatter_core_um.map(|v| v * r.halation.scatter_spatial_scale),
        "tailUm": r.halation.scatter_tail_um.map(|v| v * r.halation.scatter_spatial_scale),
        "tailWeight": r.halation.scatter_tail_weight,
        "strength": r.halation.halation_strength.map(|v| v * r.halation.halation_amount),
        "sigmaUm": r.halation.halation_first_sigma_um.map(|v| v * r.halation.halation_spatial_scale),
        "bounces": r.halation.halation_n_bounces, "decay": r.halation.halation_bounce_decay,
        "renormalize": r.halation.halation_renormalize,
    }));
    b.set("dirDiffusion", json!({
        "sizeUm": r.dir_couplers.diffusion_size_um, "tailUm": r.dir_couplers.diffusion_tail_um,
        "tailWeight": r.dir_couplers.diffusion_tail_weight,
    }));
    let layers = &pipe.film.data.density_curves_layers;
    let clean = |v: f64| if v.is_nan() { 0.0 } else { v };
    // A single channel stands for all three, as in the rest of the chain.
    let layers: &Vec<Vec<Vec<f64>>> = &if bw {
        layers.iter().map(|r| r.iter().map(|c| vec![c[0]; 3]).collect()).collect()
    } else {
        layers.clone()
    };
    if layers.iter().any(|r| r.len() != 3) {
        return Err(js_err("grain needs three layers"));
    }
    let mut dmax = [[0f64; 3]; 3]; // [sublayer][channel]
    for row in layers {
        for (l, chans) in row.iter().enumerate() {
            for (c, &v) in chans.iter().enumerate() {
                dmax[l][c] = dmax[l][c].max(clean(v));
            }
        }
    }
    // The sublayer split is looked up by density, so positive films (falling
    // curves) use negated densities as an ascending axis, as the reference does.
    let sign = if pipe.film.is_positive() { -1.0 } else { 1.0 };
    let axis: Vec<f64> = b.index["film_curves"].as_array().map(|a| {
        let (o, n) = (a[0].as_u64().unwrap() as usize, a[1].as_u64().unwrap() as usize);
        b.data[o..o + n].iter().map(|&v| v as f64 * sign).collect()
    }).unwrap();
    b.table("layer_axis", axis);
    b.table("layer_curves", (0..3).flat_map(|l| layers.iter().flat_map(move |r| r[l].clone())).map(clean));
    let g = &r.grain;
    let mut sub = vec![];
    for l in 0..3 {
        let mut v = json!({"densityMin": [0,0,0], "densityMax": [0,0,0], "particlesPerUm2": [0,0,0]});
        for c in 0..3 {
            let total: f64 = (0..3).map(|k| dmax[k][c]).sum();
            let frac = dmax[l][c] / total;
            let dmin = frac * g.density_min[c];
            let area = g.agx_particle_area_um2 * g.agx_particle_scale[c] * g.agx_particle_scale_layers[l];
            v["densityMin"][c] = json!(dmin);
            v["densityMax"][c] = json!(dmax[l][c] + dmin);
            v["particlesPerUm2"][c] = json!(frac / area);
        }
        sub.push(v);
    }
    b.set("grain", json!({
        "active": g.active, "sublayers": sub, "sign": sign, "uniformity": g.uniformity, "blurPx": g.blur,
        "dyeCloudUm": g.blur_dye_clouds_um, "microBlurUm": g.micro_structure[0], "microSigmaNm": g.micro_structure[1],
    }));
    if bw {
        b.set("gray", json!(true));
    }
    b.set("filmFormatMm", json!(pipe.params.camera.film_format_mm));
    b.set("stocks", json!([pipe.film.info.name, pipe.print.info.name]));
    let index = std::mem::take(&mut b.index);
    b.set("tables", Value::Object(index));
    Ok(Calibration { json: Value::Object(b.meta).to_string(), data: b.data })
}

/// The reference's centre-weighted meter, on an image of at most 256 px
/// (or a larger one, which is sampled the same way).
#[wasm_bindgen]
pub fn autoexposure_ev(width: u32, height: u32, rgb: &[f32]) -> f32 {
    let img = ImageBuf::from_data(width, height, rgb.iter().map(|&v| spektrafilm_math::precision::from_f32(v)).collect());
    filming::measure_autoexposure_ev(&img, &filming::input_colorspace_to_xyz(INPUT_SPACE), "center_weighted")
}

/// Random access into a browser `File` through `read(offset, length)`.
struct JsSource {
    read: js_sys::Function,
    len: f64,
}
impl Source for JsSource {
    fn len(&self) -> u64 {
        self.len as u64
    }
    fn read(&self, off: u64, len: usize) -> Result<Vec<u8>, String> {
        if off + len as u64 > self.len as u64 {
            return Err("DNG points past the end of the file (truncated?)".into());
        }
        let r = self
            .read
            .call2(&JsValue::NULL, &(off as f64).into(), &(len as f64).into())
            .map_err(|e| format!("file read failed: {e:?}"))?;
        Ok(js_sys::Uint8Array::new(&r).to_vec())
    }
}

#[wasm_bindgen]
pub struct DngFile(Dng<JsSource>);

#[wasm_bindgen]
impl DngFile {
    #[wasm_bindgen(constructor)]
    pub fn new(read: js_sys::Function, len: f64) -> Result<DngFile, JsError> {
        Ok(DngFile(Dng::open(JsSource { read, len }).map_err(js_err)?))
    }
    #[wasm_bindgen(getter)]
    pub fn info(&self) -> String {
        self.0.info().to_string()
    }
    /// Linear ProPhoto RGB, interleaved.
    pub fn region(&mut self, x: usize, y: usize, w: usize, h: usize) -> Result<Vec<f32>, JsError> {
        self.0.region(x, y, w, h).map_err(js_err)
    }
    pub fn autoexposure_ev(&mut self) -> Result<f32, JsError> {
        let (w, h, v) = self.0.meter_grid(256).map_err(js_err)?;
        Ok(autoexposure_ev(w as u32, h as u32, &v))
    }
    /// Start the single pass that makes both the small preview image (long
    /// edge `max`) and the metering samples. Returns the number of steps.
    pub fn overview_begin(&mut self, max: usize) -> usize {
        self.0.overview_begin(max, 256)
    }
    /// Read one row of raw tiles.
    pub fn overview_step(&mut self, step: usize) -> Result<(), JsError> {
        self.0.overview_step(step).map_err(js_err)
    }
    pub fn overview_end(&mut self) -> Result<Overview, JsError> {
        let o = self.0.overview_end().map_err(js_err)?;
        let ev = autoexposure_ev(o.meter_size.0 as u32, o.meter_size.1 as u32, &o.meter);
        Ok(Overview { width: o.size.0, height: o.size.1, ev, data: o.image })
    }
    #[wasm_bindgen(getter)]
    pub fn stats(&self) -> String {
        json!({"tilesDecoded": self.0.tiles_decoded, "cachePeak": self.0.cache_peak}).to_string()
    }
}

/// Small linear ProPhoto version of the photo, and its measured exposure.
#[wasm_bindgen]
pub struct Overview {
    pub width: usize,
    pub height: usize,
    pub ev: f32,
    data: Vec<f32>,
}
#[wasm_bindgen]
impl Overview {
    #[wasm_bindgen(getter)]
    pub fn data(&self) -> Vec<f32> {
        self.data.clone()
    }
}

/// Camera effects: what reaches the film instead of the photo. See `../../camera`.
#[wasm_bindgen]
#[derive(Default)]
pub struct CameraEffects(Camera);

#[wasm_bindgen]
impl CameraEffects {
    #[wasm_bindgen(constructor)]
    pub fn new() -> CameraEffects {
        CameraEffects::default()
    }
    /// JSON settings and the sizes of the small copy and the photo. True if `prepare` is needed.
    pub fn set(&mut self, json: &str, small_w: usize, small_h: usize, w: usize, h: usize) -> Result<bool, JsError> {
        let v: Value = serde_json::from_str(json).map_err(js_err)?;
        let num = |k: &str| v[k].as_f64().ok_or_else(|| js_err(format!("camera setting {k} is missing")));
        let lens = match v["lens"].as_str() {
            Some("pinhole") => Lens::Pinhole { focal35: num("focal35")?, size: num("hole")? },
            Some("toy") if num("toy")? > 0.0 => Lens::Toy(num("toy")?),
            _ => Lens::None,
        };
        let s = Settings { lens, square: v["square"] == true, leak: num("leak")?, seed: num("seed")? as u32, grey: num("grey")? };
        Ok(self.0.set(s, (small_w, small_h), (w, h)))
    }
    pub fn prepare(&mut self, small_w: usize, small_h: usize, small: Vec<f32>, w: usize, h: usize) {
        self.0.prepare(Image { w: small_w, h: small_h, d: small }, (w, h));
    }
    /// The part of a photo of this size that `region` wants to see: x, y, width, height, or nothing.
    pub fn needs(&self, w: usize, h: usize, x: usize, y: usize, rw: usize, rh: usize) -> Vec<u32> {
        self.0.needs(w, h, [x, y, rw, rh]).map(|r| r.map(|v| v as u32).to_vec()).unwrap_or_default()
    }
    #[allow(clippy::too_many_arguments)]
    pub fn region(&self, w: usize, h: usize, x: usize, y: usize, rw: usize, rh: usize, src: Vec<f32>, has: Vec<u32>) -> Vec<f32> {
        let has = if has.len() == 4 { [0, 1, 2, 3].map(|i| has[i] as usize) } else { [0; 4] };
        self.0.region(w, h, [x, y, rw, rh], src, has)
    }
}
/// The middle square of a photo, or all of it: x, y, width, height.
#[wasm_bindgen]
pub fn camera_frame(w: usize, h: usize, square: bool) -> Vec<u32> {
    pd_camera::frame(w, h, square).map(|v| v as u32).to_vec()
}
/// Distance from hole to film and diameter of the hole, in mm.
#[wasm_bindgen]
pub fn camera_pinhole(w: usize, h: usize, focal35: f64, size: f64) -> Vec<f64> {
    let (f, d) = pd_camera::pinhole(w, h, focal35, size);
    vec![f, d]
}

/// Full-size JPEG, written while the tiles arrive. See `jpeg.rs`.
#[wasm_bindgen]
pub struct JpegWriter(jpeg::Jpeg);

#[wasm_bindgen]
impl JpegWriter {
    #[wasm_bindgen(constructor)]
    pub fn new(width: usize, height: usize, quality: u32, orientation: u16, taken: Vec<String>) -> Result<JpegWriter, JsError> {
        let taken = taken.try_into().unwrap_or_default();
        jpeg::Jpeg::new(width, height, quality, orientation, &taken).map(JpegWriter).map_err(js_err)
    }
    pub fn push(&mut self, rgb: &[u8]) -> Result<(), JsError> {
        self.0.push(rgb).map_err(js_err)
    }
    pub fn finish(&mut self) -> Result<(), JsError> {
        self.0.finish().map_err(js_err)
    }
    /// Bytes produced since the last call.
    pub fn take(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.out)
    }
}
