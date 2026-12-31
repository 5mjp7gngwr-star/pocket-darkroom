//! Streaming DNG reader: Bayer and LinearRaw (Apple ProRAW) to linear ProPhoto.
//!
//! Only the raw tiles that touch a requested region are decoded, and a small
//! byte-budgeted cache keeps them for the next region, so a 48 MP file never
//! has to exist in memory as a whole.
pub mod color;
pub mod ljpeg;

use color::{Calib, M3};
use std::collections::BTreeMap;
use std::rc::Rc;

/// Random access to the file (a slice natively, `Blob.slice` in the browser).
pub trait Source {
    fn len(&self) -> u64;
    fn read(&self, off: u64, len: usize) -> Result<Vec<u8>, String>;
}
impl Source for Vec<u8> {
    fn len(&self) -> u64 {
        self.as_slice().len() as u64
    }
    fn read(&self, off: u64, len: usize) -> Result<Vec<u8>, String> {
        let o = off as usize;
        self.get(o..o.saturating_add(len)).map(|s| s.to_vec()).ok_or("read past end of file".into())
    }
}

#[derive(Clone, Debug)]
struct Entry {
    typ: u16,
    data: Vec<u8>,
}
struct Ifd {
    le: bool,
    e: BTreeMap<u16, Entry>,
}

fn type_size(t: u16) -> usize {
    match t {
        1 | 2 | 6 | 7 => 1,
        3 | 8 => 2,
        4 | 9 | 11 | 13 => 4,
        5 | 10 | 12 => 8,
        _ => 0,
    }
}
fn u16at(le: bool, b: &[u8]) -> u16 {
    let a = [b[0], b[1]];
    if le { u16::from_le_bytes(a) } else { u16::from_be_bytes(a) }
}
fn u32at(le: bool, b: &[u8]) -> u32 {
    let a = [b[0], b[1], b[2], b[3]];
    if le { u32::from_le_bytes(a) } else { u32::from_be_bytes(a) }
}

impl Ifd {
    fn read(s: &dyn Source, le: bool, off: u32) -> Result<(Self, u32), String> {
        let n = u16at(le, &s.read(off as u64, 2)?) as usize;
        let raw = s.read(off as u64 + 2, n * 12 + 4)?;
        let mut e = BTreeMap::new();
        for r in raw[..n * 12].chunks_exact(12) {
            let (tag, typ, cnt) = (u16at(le, r), u16at(le, &r[2..]), u32at(le, &r[4..]) as usize);
            let size = type_size(typ).saturating_mul(cnt);
            // Skip bulky entries we never use (thumbnails, opcode lists, maps).
            if size == 0 || size > 4 << 20 {
                continue;
            }
            let data = if size <= 4 { r[8..8 + size].to_vec() } else { s.read(u32at(le, &r[8..]) as u64, size)? };
            e.insert(tag, Entry { typ, data });
        }
        Ok((Ifd { le, e }, u32at(le, &raw[n * 12..])))
    }
    fn f(&self, tag: u16) -> Option<Vec<f64>> {
        let e = self.e.get(&tag)?;
        let le = self.le;
        let div = |n: f64, d: f64| if d == 0.0 { 0.0 } else { n / d };
        Some(match e.typ {
            1 | 2 | 7 => e.data.iter().map(|&v| v as f64).collect(),
            6 => e.data.iter().map(|&v| v as i8 as f64).collect(),
            3 => e.data.chunks_exact(2).map(|c| u16at(le, c) as f64).collect(),
            8 => e.data.chunks_exact(2).map(|c| u16at(le, c) as i16 as f64).collect(),
            4 | 13 => e.data.chunks_exact(4).map(|c| u32at(le, c) as f64).collect(),
            9 => e.data.chunks_exact(4).map(|c| u32at(le, c) as i32 as f64).collect(),
            11 => e.data.chunks_exact(4).map(|c| f32::from_bits(u32at(le, c)) as f64).collect(),
            5 => e.data.chunks_exact(8).map(|c| div(u32at(le, c) as f64, u32at(le, &c[4..]) as f64)).collect(),
            10 => e
                .data
                .chunks_exact(8)
                .map(|c| div(u32at(le, c) as i32 as f64, u32at(le, &c[4..]) as i32 as f64))
                .collect(),
            12 => e
                .data
                .chunks_exact(8)
                .map(|c| {
                    let (a, b) = (u32at(le, c) as u64, u32at(le, &c[4..]) as u64);
                    f64::from_bits(if le { a | b << 32 } else { a << 32 | b })
                })
                .collect(),
            _ => return None,
        })
    }
    fn u(&self, tag: u16) -> Option<u32> {
        self.f(tag)?.first().map(|&v| v as u32)
    }
    fn text(&self, tag: u16) -> String {
        self.e
            .get(&tag)
            .map(|e| String::from_utf8_lossy(&e.data).trim_matches(['\0', ' ']).to_string())
            .unwrap_or_default()
    }
}

struct Cached {
    data: Rc<Vec<u16>>,
    used: u64,
}

pub struct Dng<S: Source> {
    src: S,
    le: bool,
    /// Stored raster size, before ActiveArea / DefaultCrop.
    full_w: usize,
    full_h: usize,
    spp: usize,
    bps: u32,
    compression: u32,
    tile_w: usize,
    tile_h: usize,
    tiles_x: usize,
    offsets: Vec<u64>,
    counts: Vec<usize>,
    lin: Option<Vec<u16>>,
    black: Vec<f32>,
    black_dim: (usize, usize),
    white: Vec<f32>,
    cfa: Option<[u8; 4]>,
    /// Output rectangle inside the stored raster.
    ox: usize,
    oy: usize,
    act: (usize, usize),
    pub width: usize,
    pub height: usize,
    pub orientation: u32,
    pub model: String,
    /// Capture time as EXIF writes it, its UTC offset and sub-seconds; empty
    /// when unknown.
    pub taken: [String; 3],
    /// Focal length as on 35 mm film, which tells the field of view. Apart from
    /// the time nothing else from the EXIF data is kept, and this is never saved.
    pub focal35: Option<f64>,
    pub baseline_ev: f64,
    pub kelvin: f64,
    neutral: [f64; 3],
    matrix: M3,
    cache: BTreeMap<usize, Cached>,
    clock: u64,
    pub cache_budget: usize,
    pub cache_bytes: usize,
    pub cache_peak: usize,
    pub tiles_decoded: usize,
    pub notes: Vec<String>,
    overview: Option<Overview>,
}

/// Preview image and metering samples, gathered in one pass over the raw tiles.
pub struct Overview {
    pub size: (usize, usize),
    pub image: Vec<f32>,
    pub meter_size: (usize, usize),
    pub meter: Vec<f32>,
    /// Per axis and source pixel: first output pixel it covers, and its share.
    share: [Vec<(usize, f32)>; 2],
}

/// Source pixel behind each output pixel of an order-0 rescale.
fn nearest(o: usize, out: usize, n: usize) -> usize {
    (((o as f64 + 0.5) * n as f64 / out as f64 - 0.5).round() as usize).min(n - 1)
}
fn fit(max: usize, w: usize, h: usize) -> (usize, usize) {
    let k = (max as f64 / w.max(h) as f64).min(1.0);
    ((w as f64 * k).round().max(1.0) as usize, (h as f64 * k).round().max(1.0) as usize)
}

fn m3(v: Vec<f64>) -> Option<M3> {
    (v.len() == 9).then(|| [[v[0], v[1], v[2]], [v[3], v[4], v[5]], [v[6], v[7], v[8]]])
}

impl<S: Source> Dng<S> {
    pub fn open(src: S) -> Result<Self, String> {
        let head = src.read(0, 12.min(src.len() as usize))?;
        if head.len() < 12 {
            return Err("file is too short".into());
        }
        let le = match &head[..4] {
            b"II*\0" => true,
            b"MM\0*" => false,
            [0xFF, 0xD8, ..] => {
                return Err("this is a JPEG, not a DNG. iOS converted it: pick the original through Files".into());
            }
            _ if &head[4..8] == b"ftyp" => return Err("this is a HEIC/ISO media file, not a DNG".into()),
            _ => return Err("not a TIFF/DNG file".into()),
        };
        let mut queue = vec![u32at(le, &head[4..])];
        let mut ifds: Vec<Ifd> = vec![];
        while let Some(off) = queue.pop() {
            if off == 0 || ifds.len() > 32 {
                continue;
            }
            let (ifd, next) = Ifd::read(&src, le, off)?;
            queue.push(next);
            // Reversed so SubIFDs are visited in file order.
            queue.extend(ifd.f(330).unwrap_or_default().iter().rev().map(|&v| v as u32));
            ifds.push(ifd);
        }
        if !ifds.iter().any(|i| i.e.contains_key(&50706)) {
            return Err("TIFF file without a DNGVersion tag".into());
        }
        let area = |i: &Ifd| i.u(256).unwrap_or(0) as u64 * i.u(257).unwrap_or(0) as u64;
        let raw = ifds
            .iter()
            .filter(|i| i.u(254).unwrap_or(0) == 0 && matches!(i.u(262), Some(32803 | 34892)))
            .max_by_key(|i| area(i))
            .ok_or("no full-size CFA or LinearRaw image in this DNG")?;
        let root = &ifds[0];
        // A damaged EXIF block must not stop the photo from opening.
        let exif = root.u(34665).and_then(|o| Ifd::read(&src, le, o).ok()).map(|(i, _)| i);
        let date = |s: String| -> Option<String> {
            let shape = |(i, c): (usize, u8)| if matches!(i, 4 | 7 | 13 | 16) { c == b':' } else if i == 10 { c == b' ' } else { c.is_ascii_digit() };
            (s.len() == 19 && s.bytes().enumerate().all(shape) && !s.starts_with("0000")).then_some(s)
        };
        let taken = exif
            .as_ref()
            .and_then(|e| {
                let zone = e.text(36881);
                let zone = if zone.len() == 6 && zone.starts_with(['+', '-']) { zone } else { String::new() };
                let sub = e.text(37521);
                let sub = if sub.len() < 10 && sub.bytes().all(|c| c.is_ascii_digit()) { sub } else { String::new() };
                Some([date(e.text(36867))?, zone, sub])
            })
            .or_else(|| Some([date(root.text(36867)).or_else(|| date(root.text(306)))?, String::new(), String::new()]))
            .unwrap_or_default();
        let focal35 = exif.as_ref().and_then(|e| e.f(41989)?.first().copied()).filter(|v| (5.0..=2000.0).contains(v));
        // Colour tags live in IFD0, but some writers put them in the raw IFD.
        let tag = |t: u16| root.f(t).or_else(|| raw.f(t));

        let (full_w, full_h) = (raw.u(256).unwrap() as usize, raw.u(257).unwrap() as usize);
        let spp = raw.u(277).unwrap_or(1) as usize;
        let bps = raw.u(258).unwrap_or(16);
        let compression = raw.u(259).unwrap_or(1);
        let is_cfa = raw.u(262) == Some(32803);
        if (is_cfa && spp != 1) || (!is_cfa && spp != 3) {
            return Err(format!("unsupported layout: {spp} samples per pixel"));
        }
        if raw.u(284).unwrap_or(1) != 1 {
            return Err("planar DNGs are not supported".into());
        }
        if raw.u(339).unwrap_or(1) != 1 {
            return Err("floating-point DNGs are not supported".into());
        }
        if !matches!(compression, 1 | 7 | 52546) {
            return Err(format!(
                "unsupported raw compression {compression}{}",
                if compression == 34892 { " (lossy JPEG)" } else { "" }
            ));
        }
        if compression == 1 && !(8..=16).contains(&bps) {
            return Err(format!("unsupported bit depth {bps}"));
        }
        let (tile_w, tile_h, o, c) = if let Some(tw) = raw.u(322) {
            (tw as usize, raw.u(323).unwrap_or(0) as usize, raw.f(324), raw.f(325))
        } else {
            let rps = raw.u(278).unwrap_or(full_h as u32) as usize;
            (full_w, rps.min(full_h), raw.f(273), raw.f(279))
        };
        let offsets: Vec<u64> = o.ok_or("no strip or tile offsets")?.iter().map(|&v| v as u64).collect();
        let counts: Vec<usize> = c.ok_or("no strip or tile byte counts")?.iter().map(|&v| v as usize).collect();
        if tile_w == 0 || tile_h == 0 || full_w == 0 || full_h == 0 {
            return Err("zero-sized image".into());
        }
        let tiles_x = full_w.div_ceil(tile_w);
        let need = tiles_x * full_h.div_ceil(tile_h);
        if offsets.len() < need || counts.len() < need {
            return Err("truncated tile table".into());
        }
        let cfa = if is_cfa {
            if raw.f(33421).is_some_and(|d| d != [2.0, 2.0]) {
                return Err("only 2x2 Bayer patterns are supported (not X-Trans or Quad Bayer)".into());
            }
            let p = raw.f(33422).filter(|p| p.len() == 4).ok_or("missing CFAPattern")?;
            let p = [p[0] as u8, p[1] as u8, p[2] as u8, p[3] as u8];
            let mut s = p;
            s.sort();
            if s != [0, 1, 1, 2] || p[0] == p[3] && p[0] != 1 || (p[0] == 1) != (p[3] == 1) {
                return Err(format!("unsupported CFA pattern {p:?}"));
            }
            Some(p)
        } else {
            None
        };

        let mut notes = vec![];
        // ActiveArea (top, left, bottom, right), then DefaultCrop inside it.
        let aa = raw.f(50829).filter(|v| v.len() == 4).unwrap_or(vec![0.0, 0.0, full_h as f64, full_w as f64]);
        let (at, al) = (aa[0] as usize, aa[1] as usize);
        let (ab, ar) = ((aa[2] as usize).min(full_h), (aa[3] as usize).min(full_w));
        if at >= ab || al >= ar {
            return Err("bad ActiveArea".into());
        }
        let co = raw.f(50719).filter(|v| v.len() == 2).unwrap_or(vec![0.0, 0.0]);
        let cs = raw.f(50720).filter(|v| v.len() == 2).unwrap_or(vec![1e9, 1e9]);
        let (ox, oy) = ((al + co[0] as usize).min(ar - 1), (at + co[1] as usize).min(ab - 1));
        let (width, height) = ((cs[0] as usize).min(ar - ox), (cs[1] as usize).min(ab - oy));

        let bd = raw.f(50713).filter(|v| v.len() == 2).unwrap_or(vec![1.0, 1.0]);
        let black_dim = (bd[0].max(1.0) as usize, bd[1].max(1.0) as usize);
        let nb = black_dim.0 * black_dim.1 * spp;
        let mut black: Vec<f32> = raw.f(50714).unwrap_or(vec![0.0]).iter().map(|&v| v as f32).collect();
        if black.len() < nb {
            black = vec![black.first().copied().unwrap_or(0.0); nb];
        }
        if raw.e.contains_key(&50715) || raw.e.contains_key(&50716) {
            notes.push("BlackLevelDelta tags ignored".into());
        }
        let lin = raw.f(50712).map(|v| v.iter().map(|&x| x as u16).collect::<Vec<u16>>());
        let default_white = if lin.is_some() { 65535.0 } else { ((1u32 << bps) - 1) as f64 };
        let mut white: Vec<f32> = raw.f(50717).unwrap_or(vec![default_white]).iter().map(|&v| v as f32).collect();
        while white.len() < spp {
            white.push(white[0]);
        }
        if root.e.contains_key(&52525) || raw.e.contains_key(&52525) {
            notes.push("ProfileGainTableMap present: Apple's local tone map is not applied (data stays scene-linear)".into());
        }
        if [51008u16, 51009, 51022].iter().any(|t| raw.e.contains_key(t)) {
            notes.push("DNG opcode lists (lens corrections) are not applied".into());
        }

        let ab_ = tag(50727).filter(|v| v.len() == 3).unwrap_or(vec![1.0; 3]);
        let balance = color::diag([ab_[0], ab_[1], ab_[2]]);
        let cc = |t: u16| tag(t).and_then(m3).unwrap_or(color::diag([1.0; 3]));
        let calib = Calib {
            // XYZ->camera is AnalogBalance * CameraCalibration * ColorMatrix.
            color: [
                tag(50721).and_then(m3).map(|m| color::mul(&balance, &color::mul(&cc(50723), &m))),
                tag(50722).and_then(m3).map(|m| color::mul(&balance, &color::mul(&cc(50724), &m))),
            ],
            forward: [tag(50964).and_then(m3), tag(50965).and_then(m3)],
            illuminant: [
                tag(50778).map_or(0, |v| v[0] as u32),
                tag(50779).map_or(0, |v| v[0] as u32),
            ],
            neutral: tag(50728).filter(|v| v.len() == 3).map(|v| [v[0], v[1], v[2]]),
        };
        let (matrix, neutral, kelvin) = color::camera_to_prophoto(&calib)?;
        let mut d = Dng {
            le, full_w, full_h, spp, bps, compression, tile_w, tile_h, tiles_x, offsets, counts, lin, black, black_dim,
            white, cfa, ox, oy, act: (al, at), width, height,
            orientation: root.u(274).or(raw.u(274)).unwrap_or(1),
            model: { let m = root.text(50708); if m.is_empty() { root.text(272) } else { m } },
            taken,
            focal35,
            baseline_ev: tag(50730).map_or(0.0, |v| v[0]),
            kelvin, neutral, matrix,
            cache: BTreeMap::new(), clock: 0, cache_budget: 96 << 20, cache_bytes: 0, cache_peak: 0, tiles_decoded: 0,
            notes, src, overview: None,
        };
        // A single-strip file is one "tile"; it must fit whatever the budget.
        d.cache_budget = d.cache_budget.max(tile_w * tile_h * spp * 2);
        Ok(d)
    }

    pub fn info(&self) -> serde_json::Value {
        serde_json::json!({
            "model": self.model, "width": self.width, "height": self.height, "orientation": self.orientation,
            "taken": self.taken, "focal35": self.focal35,
            "kind": if self.cfa.is_some() { "Bayer" } else { "LinearRaw" },
            "compression": match self.compression { 1 => "none", 7 => "lossless JPEG", _ => "JPEG XL" },
            "bits": self.bps, "tile": [self.tile_w, self.tile_h], "tiles": self.offsets.len(),
            "baselineEV": self.baseline_ev, "kelvin": self.kelvin.round(), "neutral": self.neutral, "notes": self.notes,
        })
    }

    fn decode_tile(&self, i: usize) -> Result<Vec<u16>, String> {
        let (row, h) = (self.tile_w * self.spp, self.tile_h);
        let raw = self.src.read(self.offsets[i], self.counts[i])?;
        let mut out = match self.compression {
            1 => {
                // Uncompressed: rows are byte-aligned. The last strip may be short.
                let stride = (row * self.bps as usize).div_ceil(8);
                let mut o = vec![0u16; row * h];
                for (dst, s) in o.chunks_exact_mut(row).zip(raw.chunks_exact(stride)) {
                    if self.bps == 16 {
                        dst.iter_mut().zip(s.chunks_exact(2)).for_each(|(d, c)| *d = u16at(self.le, c));
                    } else {
                        let (mut acc, mut n, mut p) = (0u32, 0u32, 0usize);
                        for d in dst {
                            while n < self.bps {
                                acc = acc << 8 | s[p] as u32;
                                p += 1;
                                n += 8;
                            }
                            n -= self.bps;
                            *d = (acc >> n & ((1 << self.bps) - 1)) as u16;
                        }
                    }
                }
                o
            }
            7 => {
                let (_, _, mut v) = ljpeg::decode(&raw)?;
                // CFA tiles are often coded as 2 components of half width;
                // in scan order the samples are the same either way.
                if v.len() < row * h {
                    let rows_left = self.full_h - (i / self.tiles_x) * self.tile_h;
                    if v.len() < row * rows_left.min(h) {
                        return Err(format!("tile {i}: {} samples, expected {}", v.len(), row * h));
                    }
                }
                v.resize(row * h, 0);
                v
            }
            _ => self.decode_jxl(&raw, row, h)?,
        };
        if let Some(l) = &self.lin {
            let last = l.len() - 1;
            out.iter_mut().for_each(|v| *v = l[(*v as usize).min(last)]);
        }
        Ok(out)
    }

    fn decode_jxl(&self, raw: &[u8], row: usize, h: usize) -> Result<Vec<u16>, String> {
        let img = jxl_oxide::JxlImage::builder().read(raw).map_err(|e| format!("JPEG XL: {e}"))?;
        let r = img.render_frame(0).map_err(|e| format!("JPEG XL: {e}"))?;
        let mut st = r.stream();
        let (w, jh, ch) = (st.width() as usize, st.height() as usize, st.channels() as usize);
        if w * ch < row.min(self.full_w * self.spp) || ch != self.spp {
            return Err(format!("JPEG XL tile is {w}x{jh}x{ch}, expected {}x{h}x{}", self.tile_w, self.spp));
        }
        let mut f = vec![0f32; w * jh * ch];
        st.write_to_buffer(&mut f);
        let k = ((1u32 << self.bps) - 1) as f32;
        let mut o = vec![0u16; row * h];
        for (d, s) in o.chunks_exact_mut(row).zip(f.chunks_exact(w * ch)) {
            d.iter_mut().zip(s).for_each(|(d, &s)| *d = (s * k + 0.5).clamp(0.0, k) as u16);
        }
        Ok(o)
    }

    fn tile(&mut self, i: usize) -> Result<Rc<Vec<u16>>, String> {
        self.clock += 1;
        if let Some(c) = self.cache.get_mut(&i) {
            c.used = self.clock;
            return Ok(c.data.clone());
        }
        let size = self.tile_w * self.tile_h * self.spp * 2;
        while self.cache_bytes + size > self.cache_budget && !self.cache.is_empty() {
            let old = *self.cache.iter().min_by_key(|(_, c)| c.used).unwrap().0;
            self.cache.remove(&old);
            self.cache_bytes -= size;
        }
        let data = Rc::new(self.decode_tile(i)?);
        self.tiles_decoded += 1;
        self.cache_bytes += size;
        self.cache_peak = self.cache_peak.max(self.cache_bytes);
        self.cache.insert(i, Cached { data: data.clone(), used: self.clock });
        Ok(data)
    }

    /// Black-subtracted, white-scaled samples of a rectangle of the stored raster.
    fn samples(&mut self, x0: usize, y0: usize, w: usize, h: usize) -> Result<Vec<f32>, String> {
        let n = self.spp;
        let mut out = vec![0f32; w * h * n];
        let (tw, th) = (self.tile_w, self.tile_h);
        let (br, bc) = self.black_dim;
        // Per black-pattern-cell scale factors.
        let mut lv = vec![(0f32, 0f32); br * bc * n];
        for (i, l) in lv.iter_mut().enumerate() {
            let c = i % n;
            let maxb = (0..br * bc).map(|k| self.black[k * n + c]).fold(f32::MIN, f32::max);
            *l = (self.black[i], 1.0 / (self.white[c] - maxb).max(1.0));
        }
        for ty in y0 / th..=(y0 + h - 1) / th {
            for tx in x0 / tw..=(x0 + w - 1) / tw {
                let t = self.tile(ty * self.tiles_x + tx)?;
                let (xa, xb) = (x0.max(tx * tw), (x0 + w).min((tx + 1) * tw));
                for y in y0.max(ty * th)..(y0 + h).min((ty + 1) * th) {
                    let s = &t[((y - ty * th) * tw + xa - tx * tw) * n..][..(xb - xa) * n];
                    let d = &mut out[((y - y0) * w + xa - x0) * n..][..(xb - xa) * n];
                    // Black pattern repeats from the top-left of ActiveArea.
                    let ry = (y + br * self.act.1 - self.act.1) % br;
                    for (k, (d, s)) in d.chunks_exact_mut(n).zip(s.chunks_exact(n)).enumerate() {
                        let rx = (xa + k + bc * self.act.0 - self.act.0) % bc;
                        for c in 0..n {
                            let (b, m) = lv[(ry * bc + rx) * n + c];
                            d[c] = (s[c] as f32 - b) * m;
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    /// Linear ProPhoto RGB (D50) for a region of the output image.
    /// Interleaved f32; BaselineExposure is applied.
    pub fn region(&mut self, x: usize, y: usize, w: usize, h: usize) -> Result<Vec<f32>, String> {
        if w == 0 || h == 0 || x + w > self.width || y + h > self.height {
            return Err("region outside the image".into());
        }
        let wb = self.neutral.map(|v| (self.neutral[1] / v) as f32);
        let (rx, ry) = (x + self.ox, y + self.oy);
        let mut rgb = if let Some(p) = self.cfa {
            self.demosaic(rx, ry, w, h, p, wb)?
        } else {
            let mut s = self.samples(rx, ry, w, h)?;
            s.chunks_exact_mut(3).for_each(|p| (0..3).for_each(|c| p[c] = (p[c] * wb[c]).clamp(0.0, 1.0)));
            s
        };
        let gain = 2f64.powf(self.baseline_ev);
        let m = self.matrix.map(|r| r.map(|v| (v * gain) as f32));
        for p in rgb.chunks_exact_mut(3) {
            let v = [p[0], p[1], p[2]];
            for c in 0..3 {
                p[c] = (m[c][0] * v[0] + m[c][1] * v[1] + m[c][2] * v[2]).max(0.0);
            }
        }
        Ok(rgb)
    }

    /// Malvar-He-Cutler 5x5 linear demosaic on white-balanced, clipped data.
    fn demosaic(&mut self, x0: usize, y0: usize, w: usize, h: usize, p: [u8; 4], wb: [f32; 3]) -> Result<Vec<f32>, String> {
        let (al, at) = self.act;
        // Sensor border: 2 px of context, mirrored about the edge pixel so
        // the Bayer phase is preserved.
        let (fx, fy) = (x0.saturating_sub(2).max(al), y0.saturating_sub(2).max(at));
        let (lx, ly) = ((x0 + w + 2).min(self.full_w), (y0 + h + 2).min(self.full_h));
        let (sw, sh) = (lx - fx, ly - fy);
        let s = self.samples(fx, fy, sw, sh)?;
        let color = |x: usize, y: usize| p[((y - at) & 1) * 2 + ((x - al) & 1)];
        let mirror = |i: isize, n: usize| -> usize {
            let n = n as isize;
            let i = if i < 0 { -i } else { i };
            (if i >= n { 2 * (n - 1) - i } else { i }).clamp(0, n - 1) as usize
        };
        let pw = w + 4;
        let mut b = vec![0f32; pw * (h + 4)];
        for j in 0..h + 4 {
            let sy = mirror((y0 + j) as isize - 2 - fy as isize, sh);
            for i in 0..pw {
                let sx = mirror((x0 + i) as isize - 2 - fx as isize, sw);
                let c = color(fx + sx, fy + sy) as usize;
                b[j * pw + i] = (s[sy * sw + sx] * wb[c]).clamp(0.0, 1.0);
            }
        }
        let mut out = vec![0f32; w * h * 3];
        for j in 0..h {
            for i in 0..w {
                let k = (j + 2) * pw + i + 2;
                let c0 = b[k];
                let (n, so, e, we) = (b[k - pw], b[k + pw], b[k + 1], b[k - 1]);
                let (n2, s2, e2, w2) = (b[k - 2 * pw], b[k + 2 * pw], b[k + 2], b[k - 2]);
                let dg = b[k - pw - 1] + b[k - pw + 1] + b[k + pw - 1] + b[k + pw + 1];
                let (cross, far) = (n + so + e + we, n2 + s2 + e2 + w2);
                let o = &mut out[(j * w + i) * 3..][..3];
                let c = color(x0 + i, y0 + j);
                if c == 1 {
                    // On green: red/blue lie horizontally or vertically.
                    let hor = (5.0 * c0 + 4.0 * (e + we) - dg - (e2 + w2) + 0.5 * (n2 + s2)) / 8.0;
                    let ver = (5.0 * c0 + 4.0 * (n + so) - dg - (n2 + s2) + 0.5 * (e2 + w2)) / 8.0;
                    let hc = color(x0 + i + 1, y0 + j) as usize;
                    o[1] = c0;
                    o[hc] = hor.clamp(0.0, 1.0);
                    o[2 - hc] = ver.clamp(0.0, 1.0);
                } else {
                    let c = c as usize;
                    o[c] = c0;
                    o[1] = ((4.0 * c0 + 2.0 * cross - far) / 8.0).clamp(0.0, 1.0);
                    o[2 - c] = ((6.0 * c0 + 2.0 * dg - 1.5 * far) / 8.0).clamp(0.0, 1.0);
                }
            }
        }
        Ok(out)
    }

    pub fn overview_begin(&mut self, image: usize, meter: usize) -> usize {
        let size = fit(image, self.width, self.height);
        let meter_size = fit(meter, self.width, self.height);
        let share = |n: usize, out: usize| {
            let k = out as f64 / n as f64;
            (0..n)
                .map(|i| {
                    let (a, b) = (i as f64 * k, (i + 1) as f64 * k);
                    let o = (a as usize).min(out - 1);
                    let first = if b > (o + 1) as f64 && o + 1 < out { ((o + 1) as f64 - a) / k } else { 1.0 };
                    (o, first as f32)
                })
                .collect()
        };
        self.overview = Some(Overview {
            size, image: vec![0.0; size.0 * size.1 * 3], meter_size, meter: vec![0.0; meter_size.0 * meter_size.1 * 3],
            share: [share(self.width, size.0), share(self.height, size.1)],
        });
        self.full_h.div_ceil(self.tile_h)
    }

    /// Read raw tile row `ty`. Going tile by tile decodes each of them once,
    /// even when the cache cannot hold a whole row.
    pub fn overview_step(&mut self, ty: usize) -> Result<(), String> {
        const BLOCK: usize = 512; // single-strip files are one huge tile
        let mut o = self.overview.take().ok_or("overview_begin was not called")?;
        let area = (o.size.0 as f64 * o.size.1 as f64 / (self.width as f64 * self.height as f64)) as f32;
        let span = |t: usize, size: usize, off: usize, n: usize| {
            ((t * size).saturating_sub(off).min(n), ((t + 1) * size).saturating_sub(off).min(n))
        };
        let (ya, yb) = span(ty, self.tile_h, self.oy, self.height);
        let hits = |out: usize, n: usize, a: usize, b: usize| -> Vec<(usize, usize)> {
            (0..out).map(|i| (i, nearest(i, out, n))).filter(|&(_, s)| s >= a && s < b).collect()
        };
        for tx in 0..self.tiles_x {
            let (xa, xb) = span(tx, self.tile_w, self.ox, self.width);
            for y in (ya..yb).step_by(BLOCK) {
                for x in (xa..xb).step_by(BLOCK) {
                    let (w, h) = (BLOCK.min(xb - x), BLOCK.min(yb - y));
                    let p = self.region(x, y, w, h)?;
                    for j in 0..h {
                        let (oy, fy) = o.share[1][y + j];
                        for i in 0..w {
                            let (ox, fx) = o.share[0][x + i];
                            let s = &p[(j * w + i) * 3..][..3];
                            for (dy, wy) in [(0, fy), (1, 1.0 - fy)] {
                                for (dx, wx) in [(0, fx), (1, 1.0 - fx)] {
                                    let k = wx * wy * area;
                                    if k > 0.0 {
                                        let d = &mut o.image[((oy + dy) * o.size.0 + ox + dx) * 3..][..3];
                                        d.iter_mut().zip(s).for_each(|(d, s)| *d += s * k);
                                    }
                                }
                            }
                        }
                    }
                    let (mw, mh) = o.meter_size;
                    for &(j, sy) in &hits(mh, self.height, y, y + h) {
                        for &(i, sx) in &hits(mw, self.width, x, x + w) {
                            o.meter[(j * mw + i) * 3..][..3].copy_from_slice(&p[((sy - y) * w + sx - x) * 3..][..3]);
                        }
                    }
                }
            }
        }
        self.overview = Some(o);
        Ok(())
    }

    pub fn overview_end(&mut self) -> Result<Overview, String> {
        self.overview.take().ok_or_else(|| "overview_begin was not called".into())
    }

    /// Nearest-neighbour thumbnail (long edge `max`) for exposure metering,
    /// sampled the way Python's `small_preview` (order-0 rescale) does.
    pub fn meter_grid(&mut self, max: usize) -> Result<(usize, usize, Vec<f32>), String> {
        let (sw, sh) = fit(max, self.width, self.height);
        let map = nearest;
        let mut v = vec![0f32; sw * sh * 3];
        // Walk raw tile by raw tile so each is decoded once even when the
        // cache cannot hold a full row of tiles.
        for ty in 0..self.full_h.div_ceil(self.tile_h) {
            let rows: Vec<usize> =
                (0..sh).filter(|&j| (map(j, sh, self.height) + self.oy) / self.tile_h == ty).collect();
            for tx in 0..self.tiles_x {
                let cols: Vec<usize> =
                    (0..sw).filter(|&i| (map(i, sw, self.width) + self.ox) / self.tile_w == tx).collect();
                for &j in &rows {
                    for &i in &cols {
                        let p = self.region(map(i, sw, self.width), map(j, sh, self.height), 1, 1)?;
                        v[(j * sw + i) * 3..][..3].copy_from_slice(&p);
                    }
                }
            }
        }
        Ok((sw, sh, v))
    }
}
