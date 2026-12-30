//! Streaming baseline JPEG writer (4:4:4), fed a few rows at a time.
//!
//! A full-size canvas for the browser's own encoder would need ~200 MB at
//! 48 MP; this one only holds eight rows. Colour is not subsampled because
//! film grain differs between the colour layers.

#[rustfmt::skip]
const ZIGZAG: [u8; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];
// Example tables from the JPEG standard (ITU T.81, annex K), natural order.
#[rustfmt::skip]
const Q_LUMA: [u16; 64] = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
    18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
#[rustfmt::skip]
const Q_CHROMA: [u16; 64] = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];
const DC_BITS: [[u8; 16]; 2] =
    [[0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]];
const AC_BITS: [[u8; 16]; 2] =
    [[0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d], [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77]];
#[rustfmt::skip]
const AC_LUMA: [u8; 162] = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
    0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
    0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
    0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];
#[rustfmt::skip]
const AC_CHROMA: [u8; 162] = [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91,
    0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58,
    0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
    0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4,
    0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];
/// Output scale of the AAN transform per axis.
const AAN: [f32; 8] = [1.0, 1.387_039_8, 1.306_563, 1.175_875_6, 1.0, 0.785_694_96, 0.541_196_1, 0.275_899_4];

type Codes = [(u32, u32); 256];

fn codes(bits: &[u8; 16], vals: &[u8]) -> Codes {
    let mut t = [(0, 0); 256];
    let (mut code, mut k) = (0, 0);
    for (len, &n) in bits.iter().enumerate() {
        for _ in 0..n {
            t[vals[k] as usize] = (code, len as u32 + 1);
            code += 1;
            k += 1;
        }
        code <<= 1;
    }
    t
}

/// Arai-Agui-Nakajima forward transform of eight lanes at once.
fn dct8(v: &mut [[f32; 8]; 8]) {
    for i in 0..8 {
        let d: [f32; 8] = std::array::from_fn(|k| v[k][i]);
        let (t0, t7, t1, t6) = (d[0] + d[7], d[0] - d[7], d[1] + d[6], d[1] - d[6]);
        let (t2, t5, t3, t4) = (d[2] + d[5], d[2] - d[5], d[3] + d[4], d[3] - d[4]);
        let (e0, e3, e1, e2) = (t0 + t3, t0 - t3, t1 + t2, t1 - t2);
        v[0][i] = e0 + e1;
        v[4][i] = e0 - e1;
        let z1 = (e2 + e3) * 0.707_106_77;
        v[2][i] = e3 + z1;
        v[6][i] = e3 - z1;
        let (o0, o1, o2) = (t4 + t5, t5 + t6, t6 + t7);
        let z5 = (o0 - o2) * 0.382_683_43;
        let z2 = 0.541_196_1 * o0 + z5;
        let z4 = 1.306_563 * o2 + z5;
        let z3 = o1 * 0.707_106_77;
        let (z11, z13) = (t7 + z3, t7 - z3);
        v[5][i] = z13 + z2;
        v[3][i] = z13 - z2;
        v[1][i] = z11 + z4;
        v[7][i] = z11 - z4;
    }
}

/// Big-endian TIFF block: orientation, sRGB and, when known, the capture
/// time with its UTC offset and sub-seconds. No camera and no location.
fn exif(orientation: u16, taken: &[String; 3]) -> Vec<u8> {
    let text = |t: u16, s: &str| (t, 2u16, s.len() as u32 + 1, [s.as_bytes(), b"\0"].concat());
    let short = |t: u16, v: u16| (t, 3u16, 1u32, v.to_be_bytes().to_vec());
    let mut sub = vec![(0x9000, 7, 4, b"0232".to_vec())];
    let [date, zone, frac] = taken;
    if !date.is_empty() {
        sub.extend([text(0x9003, date), text(0x9004, date)]);
        if !zone.is_empty() {
            sub.extend([text(0x9011, zone), text(0x9012, zone)]);
        }
        if !frac.is_empty() {
            sub.extend([text(0x9291, frac), text(0x9292, frac)]);
        }
    }
    sub.push(short(0xA001, 1));
    let mut o = b"MM\0*\0\0\0\x08".to_vec();
    let mut ifd = |tags: &[(u16, u16, u32, Vec<u8>)]| {
        let mut at = o.len() + 2 + tags.len() * 12 + 4;
        let mut data = vec![];
        o.extend((tags.len() as u16).to_be_bytes());
        for (t, ty, n, v) in tags {
            o.extend(t.to_be_bytes());
            o.extend(ty.to_be_bytes());
            o.extend(n.to_be_bytes());
            if v.len() <= 4 {
                o.extend(v);
                o.resize(o.len() + 4 - v.len(), 0);
            } else {
                o.extend((at as u32).to_be_bytes());
                let pad = v.len() % 2;
                at += v.len() + pad;
                data.extend(v);
                data.resize(data.len() + pad, 0);
            }
        }
        o.extend([0; 4]);
        o.extend(data);
    };
    let first = [short(0x112, orientation), (0x8769, 4, 1, (8u32 + 2 + 24 + 4).to_be_bytes().to_vec())];
    ifd(&first);
    ifd(&sub);
    o
}

pub struct Jpeg {
    w: usize,
    h: usize,
    rows_in: usize,
    /// Rows waiting for a full block row.
    pending: Vec<u8>,
    recip: [[f32; 64]; 2],
    dc: [Codes; 2],
    ac: [Codes; 2],
    pred: [i32; 3],
    acc: u64,
    nbits: u32,
    pub out: Vec<u8>,
}

impl Jpeg {
    pub fn new(w: usize, h: usize, quality: u32, orientation: u16, taken: &[String; 3]) -> Result<Self, String> {
        if w == 0 || h == 0 || w > 65500 || h > 65500 {
            return Err("size not possible in a JPEG".into());
        }
        let q = quality.clamp(1, 100);
        let scale = if q < 50 { 5000 / q } else { 200 - 2 * q };
        let quant = [Q_LUMA, Q_CHROMA].map(|t| t.map(|v| ((v as u32 * scale + 50) / 100).clamp(1, 255) as u8));
        let recip = quant.map(|t| std::array::from_fn(|i| 1.0 / (t[i] as f32 * AAN[i / 8] * AAN[i % 8] * 8.0)));
        let dc_vals: Vec<u8> = (0..12).collect();
        let mut o = vec![0xFF, 0xD8];
        let mut seg = |marker: u8, body: &[u8]| {
            o.extend([0xFF, marker]);
            o.extend((body.len() as u16 + 2).to_be_bytes());
            o.extend(body);
        };
        seg(0xE0, b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0");
        seg(0xE1, &[b"Exif\0\0", &exif(orientation, taken)[..]].concat());
        for (i, t) in quant.iter().enumerate() {
            let mut b = vec![i as u8];
            b.extend(ZIGZAG.iter().map(|&z| t[z as usize]));
            seg(0xDB, &b);
        }
        let mut b = vec![8];
        b.extend((h as u16).to_be_bytes());
        b.extend((w as u16).to_be_bytes());
        b.extend([3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
        seg(0xC0, &b);
        for i in 0..2 {
            for (class, bits, vals) in
                [(0u8, &DC_BITS[i], &dc_vals[..]), (0x10, &AC_BITS[i], if i == 0 { &AC_LUMA[..] } else { &AC_CHROMA[..] })]
            {
                let mut b = vec![class | i as u8];
                b.extend(bits);
                b.extend(vals);
                seg(0xC4, &b);
            }
        }
        seg(0xDA, &[3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);
        Ok(Jpeg {
            w, h, rows_in: 0, pending: vec![], recip,
            dc: DC_BITS.map(|b| codes(&b, &dc_vals)),
            ac: [codes(&AC_BITS[0], &AC_LUMA), codes(&AC_BITS[1], &AC_CHROMA)],
            pred: [0; 3], acc: 0, nbits: 0, out: o,
        })
    }

    fn put(&mut self, code: u32, len: u32) {
        self.acc = self.acc << len | code as u64;
        self.nbits += len;
        while self.nbits >= 8 {
            self.nbits -= 8;
            let b = (self.acc >> self.nbits) as u8;
            self.out.push(b);
            if b == 0xFF {
                self.out.push(0);
            }
        }
    }

    fn block(&mut self, v: &mut [[f32; 8]; 8], c: usize) {
        let t = (c > 0) as usize;
        dct8(v);
        let mut x: [[f32; 8]; 8] = std::array::from_fn(|i| std::array::from_fn(|j| v[j][i]));
        dct8(&mut x); // transposed: x[u][v] holds row v, column u
        let mut q = [0i32; 64];
        for i in 0..64 {
            let f = x[i % 8][i / 8] * self.recip[t][i];
            q[i] = (f + f32::copysign(0.5, f)) as i32;
        }
        let bits = |v: i32| {
            let n = 32 - v.unsigned_abs().leading_zeros();
            (n, (if v < 0 { v - 1 } else { v }) as u32 & ((1u32 << n) - 1))
        };
        let (n, m) = bits(q[0] - self.pred[c]);
        self.pred[c] = q[0];
        let (code, len) = self.dc[t][n as usize];
        self.put(code << n | m, len + n);
        let mut run = 0;
        for &z in &ZIGZAG[1..] {
            let v = q[z as usize];
            if v == 0 {
                run += 1;
                continue;
            }
            while run > 15 {
                let (code, len) = self.ac[t][0xF0];
                self.put(code, len);
                run -= 16;
            }
            let (n, m) = bits(v);
            let (code, len) = self.ac[t][run << 4 | n as usize];
            self.put(code << n | m, len + n);
            run = 0;
        }
        if run > 0 {
            let (code, len) = self.ac[t][0];
            self.put(code, len);
        }
    }

    /// Eight rows of RGB; the last block column repeats the edge pixel.
    fn block_row(&mut self, rows: &[u8]) {
        for bx in (0..self.w).step_by(8) {
            let mut b = [[[0f32; 8]; 8]; 3];
            for j in 0..8 {
                for i in 0..8 {
                    let p = &rows[(j * self.w + (bx + i).min(self.w - 1)) * 3..][..3];
                    let (r, g, bl) = (p[0] as f32, p[1] as f32, p[2] as f32);
                    b[0][j][i] = 0.299 * r + 0.587 * g + 0.114 * bl - 128.0;
                    b[1][j][i] = -0.168_735_9 * r - 0.331_264_1 * g + 0.5 * bl;
                    b[2][j][i] = 0.5 * r - 0.418_687_6 * g - 0.081_312_4 * bl;
                }
            }
            for (c, b) in b.iter_mut().enumerate() {
                self.block(b, c);
            }
        }
    }

    /// Append whole rows of interleaved RGB.
    pub fn push(&mut self, rgb: &[u8]) -> Result<(), String> {
        let row = self.w * 3;
        if rgb.len() % row != 0 || self.rows_in + rgb.len() / row > self.h {
            return Err("JPEG writer got the wrong number of pixels".into());
        }
        self.rows_in += rgb.len() / row;
        let mut data = std::mem::take(&mut self.pending);
        data.extend_from_slice(rgb);
        let mut chunks = data.chunks_exact(row * 8);
        for c in &mut chunks {
            self.block_row(c);
        }
        self.pending = chunks.remainder().to_vec();
        Ok(())
    }

    pub fn finish(&mut self) -> Result<(), String> {
        if self.rows_in != self.h {
            return Err(format!("JPEG is missing rows: {} of {}", self.rows_in, self.h));
        }
        let mut p = std::mem::take(&mut self.pending);
        if !p.is_empty() {
            let last = p[p.len() - self.w * 3..].to_vec();
            while p.len() < self.w * 24 {
                p.extend_from_slice(&last);
            }
            self.block_row(&p);
        }
        self.put(0x7F, 7); // pad with ones
        self.nbits = 0;
        self.out.extend([0xFF, 0xD9]);
        Ok(())
    }
}
