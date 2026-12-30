//! Lossless JPEG (ITU-T T.81 process 14, SOF3), the codec inside most DNGs.

struct Huff {
    /// Fast path: index by the next 9 bits -> (length << 8 | symbol), 0 = slow.
    fast: [u16; 512],
    maxcode: [i32; 18],
    valptr: [i32; 17],
    mincode: [i32; 17],
    vals: Vec<u8>,
}

impl Huff {
    fn new(counts: &[u8], vals: &[u8]) -> Result<Self, String> {
        let mut h = Huff { fast: [0; 512], maxcode: [-1; 18], valptr: [0; 17], mincode: [0; 17], vals: vals.to_vec() };
        let (mut code, mut k) = (0i32, 0usize);
        for len in 1..=16usize {
            let n = counts[len - 1] as usize;
            if n > 0 {
                if k + n > vals.len() || code + n as i32 > (1 << len) {
                    return Err("bad Huffman table".into());
                }
                h.valptr[len] = k as i32;
                h.mincode[len] = code;
                for i in 0..n {
                    if len <= 9 {
                        let base = ((code as usize) + i) << (9 - len);
                        for f in &mut h.fast[base..base + (1 << (9 - len))] {
                            *f = ((len as u16) << 8) | vals[k + i] as u16;
                        }
                    }
                }
                code += n as i32;
                k += n;
                h.maxcode[len] = code - 1;
            }
            code <<= 1;
        }
        Ok(h)
    }
}

struct Bits<'a> {
    d: &'a [u8],
    pos: usize,
    acc: u64,
    n: u32,
}

impl Bits<'_> {
    #[inline]
    fn fill(&mut self) {
        while self.n <= 48 {
            let mut b = 0u8;
            if self.pos < self.d.len() {
                b = self.d[self.pos];
                if b == 0xFF {
                    if self.d.get(self.pos + 1) == Some(&0) {
                        self.pos += 2;
                    } else {
                        b = 0; // marker: feed zeros, do not advance
                    }
                } else {
                    self.pos += 1;
                }
            }
            self.acc = (self.acc << 8) | b as u64;
            self.n += 8;
        }
    }
    #[inline]
    fn peek(&self, k: u32) -> u32 {
        ((self.acc >> (self.n - k)) & ((1u64 << k) - 1)) as u32
    }
    /// Decode one Huffman-coded difference.
    #[inline]
    fn diff(&mut self, h: &Huff) -> Result<i32, String> {
        self.fill();
        let f = h.fast[self.peek(9) as usize];
        let s = if f != 0 {
            self.n -= (f >> 8) as u32;
            (f & 0xFF) as u32
        } else {
            let mut len = 10usize;
            loop {
                if len > 16 {
                    return Err("bad Huffman code".into());
                }
                let c = self.peek(len as u32) as i32;
                if h.maxcode[len] >= 0 && c <= h.maxcode[len] && c >= h.mincode[len] {
                    self.n -= len as u32;
                    break h.vals[(h.valptr[len] + c - h.mincode[len]) as usize] as u32;
                }
                len += 1;
            }
        };
        if s == 0 {
            return Ok(0);
        }
        if s == 16 {
            return Ok(32768);
        }
        if s > 16 {
            return Err("bad difference size".into());
        }
        let v = self.peek(s) as i32;
        self.n -= s;
        Ok(if v < (1 << (s - 1)) { v - (1 << s) + 1 } else { v })
    }
}

/// Decode to samples in scan order (components interleaved).
/// Returns (samples per line, lines, data).
pub fn decode(d: &[u8]) -> Result<(usize, usize, Vec<u16>), String> {
    let be = |p: usize| -> Result<usize, String> {
        Ok(((*d.get(p).ok_or("truncated JPEG")? as usize) << 8) | *d.get(p + 1).ok_or("truncated JPEG")? as usize)
    };
    if be(0)? != 0xFFD8 {
        return Err("not a JPEG stream".into());
    }
    let mut p = 2;
    let mut tables: [Option<Huff>; 4] = [None, None, None, None];
    let (mut w, mut h, mut prec, mut restart) = (0usize, 0usize, 0u32, 0usize);
    let mut comps: Vec<u8> = vec![];
    loop {
        let m = be(p)?;
        p += 2;
        if m >> 8 != 0xFF {
            return Err("lost JPEG marker".into());
        }
        let len = be(p)?;
        let seg = d.get(p + 2..p + len).ok_or("truncated JPEG segment")?;
        match m {
            0xFFC3 => {
                if seg.len() < 6 {
                    return Err("bad SOF3".into());
                }
                prec = seg[0] as u32;
                h = ((seg[1] as usize) << 8) | seg[2] as usize;
                w = ((seg[3] as usize) << 8) | seg[4] as usize;
                comps = seg[6..].chunks_exact(3).map(|c| c[0]).collect();
                if seg[6..].chunks_exact(3).any(|c| c[1] != 0x11) {
                    return Err("subsampled lossless JPEG is not supported".into());
                }
            }
            0xFFC0..=0xFFC2 => return Err("lossy JPEG raw data is not supported".into()),
            0xFFC4 => {
                let mut q = 0;
                while q + 17 <= seg.len() {
                    let id = (seg[q] & 3) as usize;
                    let n: usize = seg[q + 1..q + 17].iter().map(|&v| v as usize).sum();
                    let vals = seg.get(q + 17..q + 17 + n).ok_or("bad DHT")?;
                    tables[id] = Some(Huff::new(&seg[q + 1..q + 17], vals)?);
                    q += 17 + n;
                }
            }
            0xFFDD => restart = ((seg[0] as usize) << 8) | seg[1] as usize,
            0xFFDA => {
                let nc = seg[0] as usize;
                if nc == 0 || nc != comps.len() || w == 0 || h == 0 || seg.len() < 1 + 2 * nc + 3 {
                    return Err("unsupported scan layout".into());
                }
                let sel: Vec<usize> = (0..nc).map(|i| (seg[2 + 2 * i] >> 4) as usize & 3).collect();
                let pred = seg[1 + 2 * nc];
                let pt = (seg[3 + 2 * nc] & 15) as u32;
                let hs: Vec<&Huff> =
                    sel.iter().map(|&s| tables[s].as_ref().ok_or("missing Huffman table")).collect::<Result<_, _>>()?;
                return scan(&d[p + len..], w, h, nc, prec, pt, pred, restart, &hs);
            }
            _ => {}
        }
        p += len;
    }
}

#[allow(clippy::too_many_arguments)]
fn scan(
    d: &[u8], w: usize, h: usize, nc: usize, prec: u32, pt: u32, pred: u8, restart: usize, hs: &[&Huff],
) -> Result<(usize, usize, Vec<u16>), String> {
    if !(1..=7).contains(&pred) || prec < 2 || prec > 16 || pt >= prec {
        return Err(format!("unsupported predictor {pred} / precision {prec}"));
    }
    let row = w * nc;
    let mut out = vec![0u16; row * h];
    let mut b = Bits { d, pos: 0, acc: 0, n: 0 };
    let init = 1i32 << (prec - pt - 1);
    let mut mcu = 0usize;
    let mut first_line = true; // first line after start or a restart
    for y in 0..h {
        for x in 0..w {
            if restart > 0 && mcu == restart {
                // Byte-align, skip the RSTn marker.
                (b.acc, b.n) = (0, 0);
                while b.pos + 1 < d.len() && !(d[b.pos] == 0xFF && (0xD0..=0xD7).contains(&d[b.pos + 1])) {
                    b.pos += 1;
                }
                b.pos += 2;
                mcu = 0;
                first_line = true;
                if x != 0 {
                    return Err("mid-line restart intervals are not supported".into());
                }
            }
            for c in 0..nc {
                let i = y * row + x * nc + c;
                let px = if first_line {
                    if x == 0 { init } else { out[i - nc] as i32 }
                } else if x == 0 {
                    out[i - row] as i32
                } else {
                    let (a, bb, cc) = (out[i - nc] as i32, out[i - row] as i32, out[i - row - nc] as i32);
                    match pred {
                        1 => a,
                        2 => bb,
                        3 => cc,
                        4 => a + bb - cc,
                        5 => a + ((bb - cc) >> 1),
                        6 => bb + ((a - cc) >> 1),
                        _ => (a + bb) >> 1,
                    }
                };
                out[i] = (px + b.diff(hs[c])?) as u16;
            }
            mcu += 1;
        }
        first_line = false;
    }
    if pt > 0 {
        out.iter_mut().for_each(|v| *v <<= pt);
    }
    Ok((row, h, out))
}
