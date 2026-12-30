// Tiled WebGPU driver for the spektrafilm chain.
//
// Each tile is the visible "core" plus a margin wide enough for the largest
// blur. Every pass is a compute shader over plain storage buffers; four
// working buffers are reused throughout, so GPU memory depends on the tile
// size and never on the photo size.

const SHADERS = {
  front: [], density: [], dir_matmul: [], log10: [], gamut: [], glare_apply: [], print_spectral: [],
  scan_spectral: [], blur: [], accumulate: [], downsample: [], upsample_add: [], crop: [], finish: [],
  grain: ['rng'], glare_gen: ['rng'], gray: [],
};
const SLOT = 256; // uniform buffer stride
const SLOTS = 512;
const GRID = 32; // tile origins sit on this grid so downsampled blurs line up
const INNER = 16; // context kept for the small blurs after the couplers

// exp(-r/L) as three Gaussians [amplitude, sigma/L]; spektrafilm 0.3.4.
const EXP_FIT = [[0.1633, 0.5360], [0.6496, 1.5236], [0.1870, 2.7684]];

/** How much of the grain's variance a 48 um round opening still sees after a
 *  Gaussian blur of `s` um: 1 - exp(-q) (I0(q) + I1(q)), q = 24^2 / 2s^2. */
export function seen(s) {
  if (!(s > 0)) return 1;
  const q = 24 ** 2 / (2 * s * s), n = 400;
  let sum = 0;
  for (let i = 0; i < n; i++) { const c = Math.cos(Math.PI * (i + 0.5) / n); sum += Math.exp(q * (c - 1)) * (1 + c); }
  return 1 - sum / n;
}
/** A blur narrower than about a pixel is too weak once it is worked out pixel by pixel.
 *  This is the width that blurs detail four pixels long as much as `s` pixels should.
 *  Black and white only, whose sharpness is measured; colour does as spektrafilm does. */
export function sampled(s) {
  if (!(s > 0) || s > 2) return s;
  const left = (v) => {
    let sum = 1, at = 1;
    for (let i = 1; i <= Math.floor(3 * v + 0.5); i++) { const k = 2 * Math.exp(-i * i / (2 * v * v)); sum += k; at += k * [1, 0, -1, 0][i % 4]; }
    return at / sum;
  };
  const want = Math.exp(-((Math.PI * s / 2) ** 2) / 2);
  let a = s, b = s + 1;
  for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (left(m) > want) a = m; else b = m; }
  return b;
}
const max3 = (v) => Math.max(v[0], v[1], v[2]);
const scale3 = (v, k) => v.map((a) => a * k);

/** Counts live bytes so the page can report a peak; Safari exposes none. */
export class Meter {
  live = 0; peak = 0;
  add(n) { this.live += n; this.peak = Math.max(this.peak, this.live); }
  sub(n) { this.live -= n; }
}

export class Engine {
  static async create(base = '.') {
    if (!globalThis.navigator?.gpu) {
      throw new Error(globalThis.isSecureContext ? 'WebGPU is not available in this browser (needs iOS 26 Safari)'
        : 'WebGPU needs a secure page: open this over https:// or localhost');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter');
    const want = {};
    for (const k of ['maxBufferSize', 'maxStorageBufferBindingSize']) {
      want[k] = Math.min(adapter.limits[k], 512 << 20);
    }
    const e = new Engine();
    e.device = await adapter.requestDevice({ requiredLimits: want });
    e.adapterInfo = [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ');
    e.errors = [];
    e.lost = null;
    e.device.addEventListener('uncapturederror', (ev) => e.errors.push(ev.error.message));
    e.device.lost.then((i) => { e.lost = `GPU device lost: ${i.message || i.reason}`; });
    e.gpu = new Meter();
    const text = {};
    await Promise.all([...Object.keys(SHADERS), 'rng'].map(async (n) => {
      const r = await fetch(`${base}/shaders/${n}.wgsl`);
      if (!r.ok) throw new Error(`Missing shader ${n} (${r.status})`);
      text[n] = await r.text();
    }));
    e.pipes = {};
    await Promise.all(Object.entries(SHADERS).map(async ([n, deps]) => {
      const module = e.device.createShaderModule({ code: [...deps.map((d) => text[d]), text[n]].join('\n'), label: n });
      const bad = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
      if (bad.length) throw new Error(`Shader ${n}: ${bad.map((m) => `${m.lineNum}: ${m.message}`).join('; ')}`);
      e.pipes[n] = await e.device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    }));
    e.uniforms = e.buffer(SLOT * SLOTS, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    e.slot = 0;
    return e;
  }

  buffer(size, usage) {
    const b = this.device.createBuffer({ size, usage });
    this.gpu.add(size);
    return b;
  }
  free(b) { if (b) { this.gpu.sub(b.size); b.destroy(); } }

  /** Upload the tables produced by `calibrate()` in the WASM module. */
  setCalibration(cal, data) {
    for (const b of Object.values(this.tables ?? {})) this.free(b);
    this.cal = cal;
    this.tables = {};
    for (const [n, [off, len]] of Object.entries(cal.tables)) {
      const b = this.buffer(len * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      this.device.queue.writeBuffer(b, 0, data, off, len);
      this.tables[n] = b;
    }
    this.kernels = null;
  }

  // ---- pass recording ----------------------------------------------------

  /** Record one dispatch. `u` is the uniform block: numbers are f32, [n] u32. */
  pass(name, u, buffers, n) {
    if (this.slot >= SLOTS) throw new Error('uniform ring overflow');
    const ab = new ArrayBuffer(SLOT), f = new Float32Array(ab), i = new Uint32Array(ab);
    u.forEach((v, k) => { if (Array.isArray(v)) i[k] = v[0]; else f[k] = v; });
    const offset = SLOT * this.slot++;
    this.device.queue.writeBuffer(this.uniforms, offset, ab, 0, Math.ceil(u.length / 4) * 16);
    const pipe = this.pipes[name];
    this.enc ??= this.device.createCommandEncoder();
    const p = this.enc.beginComputePass();
    p.setPipeline(pipe);
    p.setBindGroup(0, this.device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniforms, offset, size: Math.ceil(u.length / 4) * 16 } },
        ...buffers.map((b, k) => ({ binding: k + 1, resource: { buffer: b } }))],
    }));
    p.dispatchWorkgroups(Math.ceil(n / 256));
    p.end();
  }
  submit() {
    if (this.enc) this.device.queue.submit([this.enc.finish()]);
    this.enc = null;
  }
  /** End of a named stage; with profiling on, wait so the time is its own. */
  async stage(name) {
    this.submit();
    if (!this.profile) return;
    await this.device.queue.onSubmittedWorkDone();
    const t = performance.now();
    this.times[name] = (this.times[name] ?? 0) + t - this.mark;
    this.mark = t;
  }

  // ---- blurs ---------------------------------------------------------------

  /** Decide how each Gaussian is evaluated and collect all kernels. */
  addBlur(sigma) {
    const m = max3(sigma);
    let d = 1;
    // Only smooth, wide kernels are worth shrinking; keep >= 4 px of sigma.
    while (m / (d * 2) >= 4 && d < GRID && Math.min(...sigma) > 0) d *= 2;
    // The box average and the bilinear interpolation blur slightly too.
    const s = d === 1 ? sigma : sigma.map((v) => Math.sqrt(v * v - (d * d - 1) / 12 - (d * d) / 6) / d);
    const small = m < 3; // the reference switches algorithm, reach and edges here
    const radii = s.map((v) => Math.floor((v * d < 3 ? 3 : 4) * v + 0.5));
    const radius = max3(radii);
    const taps = new Float32Array((radius + 1) * 4);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      const k = [];
      for (let i = 0; i <= radii[c]; i++) {
        k[i] = i === 0 ? 1 : Math.exp(-(i * i) / (2 * s[c] * s[c]));
        sum += i ? 2 * k[i] : k[i];
      }
      k.forEach((v, i) => { taps[i * 4 + c] = v / sum; });
    }
    const b = { d, radius, small, offset: this.tapData.length / 4, reach: m };
    this.tapData.push(...taps);
    return b;
  }

  /** dst = keep*dst + weight * G(src). `mid` is scratch the size of src. */
  blur(b, w, h, src, mid, dst, weight, keep) {
    const run = (vert, bw, bh, from, to, wt, kp) => this.pass('blur',
      [[bw], [bh], [b.radius], [vert], [b.small ? 0 : 1], kp, [b.offset], 0, ...wt, 0], [from, this.taps, to], bw * bh);
    if (b.d === 1) {
      if (b.radius === 0) {
        this.pass('accumulate', [[w * h], keep, 0, 0, ...weight, 0], [src, dst], w * h);
        return;
      }
      run(0, w, h, src, mid, [1, 1, 1], 0);
      run(1, w, h, mid, dst, weight, keep);
      return;
    }
    const sw = Math.ceil(w / b.d), sh = Math.ceil(h / b.d), [s0, s1] = this.small;
    this.pass('downsample', [[w], [h], [sw], [sh], [b.d], 0, 0, 0], [src, s0], sw * sh);
    run(0, sw, sh, s0, s1, [1, 1, 1], 0);
    run(1, sw, sh, s1, s0, [1, 1, 1], 0);
    this.pass('upsample_add', [[w], [h], [sw], [sh], [b.d], keep, 0, 0, ...weight, 0], [s0, dst], w * h);
  }

  /** Turn micrometres into pixels for this image and build every kernel. */
  plan(width, height, opt) {
    const c = this.cal, h = c.halation, um = opt.pixelUm ?? c.filmFormatMm * 1000 / Math.max(width, height);
    this.tapData = [];
    const px = (v) => v.map((a) => a / um);
    const P = { um, scatter: [], halation: [], dir: [], sub: [] };
    const strength = h.strength.map((a) => a * opt.halationAmount);
    if (h.active && opt.halation) {
      const tw = h.tailWeight, s = h.scatterAmount;
      P.identity = 1 - s;
      P.scatter.push([this.addBlur(c.gray ? px(h.coreUm).map(sampled) : px(h.coreUm)), tw.map((t) => s * (1 - t))]);
      if (max3(tw) > 0) for (const [a, r] of EXP_FIT) P.scatter.push([this.addBlur(c.gray ? px(scale3(h.tailUm, r)).map(sampled) : px(scale3(h.tailUm, r))), tw.map((t) => s * t * a)]);
      if (max3(strength) > 0) {
        const decay = Array.from({ length: h.bounces }, (_, k) => h.decay ** k);
        const total = decay.reduce((a, b) => a + b);
        P.norm = strength.map((a) => (h.renormalize ? 1 / (1 + a) : 1));
        decay.forEach((d, k) => P.halation.push([
          this.addBlur(px(scale3(h.sigmaUm, Math.sqrt(k + 1)))),
          strength.map((a, i) => a * P.norm[i] * d / total)]));
      }
    }
    if (opt.couplers && c.dir) {
      const { sizeUm, tailUm, tailWeight: w } = c.dirDiffusion, one = [1, 1, 1];
      P.dir.push([this.addBlur(px(scale3(one, sizeUm))), scale3(one, 1 - w)]);
      if (w > 0) for (const [a, r] of EXP_FIT) P.dir.push([this.addBlur(px(scale3(one, tailUm * r))), scale3(one, a * w)]);
    }
    if (c.grain.active && opt.grain && opt.grainAmount > 0) {
      const g = c.grain;
      if (g.microSigmaNm * 0.001 / um > 0.05) P.note = 'grain micro-structure (pixels under 0.6 um) is not implemented';
      // Kodak's figure for black and white is for the film itself: make up for the blur that follows.
      const size = opt.grainAmount ** 2 * (c.gray ? 1 / seen(g.blurPx * um) : 1);
      for (const l of g.sublayers) {
        // Larger grains mean fewer of them: the noise grows with the
        // square root of the particle area, so amount 2 is twice the noise.
        const npp = l.particlesPerUm2.map((v) => v * um * um / size);
        P.sub.push({ ...l, npp, blur: this.addBlur(l.densityMax.map((d, i) => g.dyeCloudUm * Math.sqrt(d / npp[i]))) });
      }
      P.grainBlur = this.addBlur([g.blurPx, g.blurPx, g.blurPx]);
    }
    if (c.glare && opt.glare) P.glareBlur = this.addBlur([c.glare.blurPx, c.glare.blurPx, c.glare.blurPx]);
    if (c.unsharp && opt.unsharp) P.unsharpBlur = this.addBlur([c.unsharp[0], c.unsharp[0], c.unsharp[0]]);
    // The passes chain, so their reaches add. The widest tail of each stage
    // carries ~1% of the light, hence a shorter reach for it.
    const reach = (list, k) => Math.max(0, ...list.map(([b, w]) => b.reach * (max3(w) < 0.03 ? k / 2 : k)));
    const need = reach(P.scatter, 3) + reach(P.halation, 3) + reach(P.dir, 3) + INNER;
    P.margin = opt.margin ?? Math.ceil(need / GRID) * GRID;
    this.free(this.taps);
    const taps = new Float32Array(this.tapData.length ? this.tapData : [0, 0, 0, 0]);
    this.taps = this.buffer(taps.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.device.queue.writeBuffer(this.taps, 0, taps);
    return P;
  }

  // ---- rendering -------------------------------------------------------------

  /**
   * Render a whole image tile by tile.
   * source: {width, height, region(x, y, w, h) -> Float32Array linear ProPhoto}
   * `window` {x, y, w, h} limits the work to a part of the image; every pixel
   * comes out the same as in a full render. `halationAmount` and `grainAmount`
   * scale spektrafilm's halation_amount and sqrt(particle_area_um2); 1 matches it.
   * `tap` 'film' or 'paper' gives the density there instead of the picture, for the tests.
   * onTile({x, y, w, h, data}) receives RGBA8 (or float RGB) as soon as ready.
   */
  async render(source, options, onTile) {
    const opt = { core: 1024, ev: 0, seed: 1, halation: true, couplers: true, grain: true, glare: true,
      halationAmount: 1, grainAmount: 1, unsharp: true, asFloat: false, profile: true, ...options };
    const { width: W, height: H } = source;
    this.profile = opt.profile;
    this.times = {};
    this.gpu.peak = this.gpu.live;
    const P = this.plan(W, H, opt);
    const snap = (v) => Math.floor(v / GRID) * GRID;
    const R = opt.window ? { x: snap(opt.window.x), y: snap(opt.window.y) } : { x: 0, y: 0 };
    R.x1 = opt.window ? Math.min(W, opt.window.x + opt.window.w) : W;
    R.y1 = opt.window ? Math.min(H, opt.window.y + opt.window.h) : H;
    const rw = R.x1 - R.x, rh = R.y1 - R.y;
    const whole = Math.max(rw, rh) <= opt.core;
    const core = whole ? Math.max(rw, rh) : Math.ceil(opt.core / GRID) * GRID;
    const fw = Math.min(W, core + 2 * P.margin), fh = Math.min(H, core + 2 * P.margin);
    const full = fw * fh * 12, S = GPUBufferUsage.STORAGE, D = GPUBufferUsage.COPY_DST;
    const limit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
    if (full > limit) throw new Error(`Tile needs a ${full >> 20} MB buffer, this GPU allows ${limit >> 20} MB: lower the tile size`);
    // Out-of-memory surfaces as an error scope, not an exception.
    this.device.pushErrorScope('out-of-memory');
    const b = [0, 1, 2, 3].map(() => this.buffer(full, S | D));
    const half = Math.ceil(fw / 2) * Math.ceil(fh / 2) * 12;
    this.small = [0, 1].map(() => this.buffer(half, S));
    const outSize = Math.min(rw, core) * Math.min(rh, core) * (opt.asFloat ? 12 : 4);
    const out = this.buffer(outSize, S | GPUBufferUsage.COPY_SRC);
    const read = this.buffer(outSize, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    const oom = await this.device.popErrorScope();
    let tiles = 0;
    try {
      if (oom) throw new Error(`GPU out of memory: ${oom.message}`);
      for (let y = R.y; y < R.y1; y += core) {
        for (let x = R.x; x < R.x1; x += core) {
          const t = { x, y, w: Math.min(core, R.x1 - x), h: Math.min(core, R.y1 - y) };
          t.data = await this.tile(source, t, P, opt, b, out, read);
          tiles++;
          if (this.lost) throw new Error(this.lost);
          if (this.errors.length) throw new Error(`WebGPU: ${this.errors.splice(0).join('; ')}`);
          this.mark = performance.now();
          await onTile(t);
          this.times.output = (this.times.output ?? 0) + performance.now() - this.mark;
        }
      }
    } finally {
      this.enc = null;
      this.slot = 0;
      for (const q of [...b, ...this.small, out, read]) this.free(q);
    }
    return { times: this.times, tiles, margin: P.margin, pixelUm: P.um, gpuPeak: this.gpu.peak, note: P.note, core };
  }

  async tile(source, t, P, opt, [b0, b1, b2, b3], out, read) {
    const c = this.cal, T = this.tables, W = source.width, H = source.height, m = P.margin;
    this.slot = 0;
    const x0 = Math.max(0, t.x - m), y0 = Math.max(0, t.y - m);
    let w = Math.min(W, t.x + t.w + m) - x0, h = Math.min(H, t.y + t.h + m) - y0, n = w * h;
    this.mark = performance.now();
    this.device.queue.writeBuffer(b0, 0, await source.region(x0, y0, w, h));
    const now = performance.now();
    this.times.decode = (this.times.decode ?? 0) + now - this.mark;
    this.mark = now;

    // 1. Light on film.
    const g = 2 ** opt.ev, M = c.rgbToXyz;
    const cols = (A, k) => [0, 1, 2].flatMap((j) => [A[0][j] * k, A[1][j] * k, A[2][j] * k, 0]);
    this.pass('front', [[w], [h], [c.tcSize], 0, ...cols(M, g)], [b0, T.tc_lut, b1], n);
    await this.stage('spectral upsampling');

    // 2. Scatter in the emulsion, then reflections off the film base.
    let raw = b1;
    if (P.scatter.length) {
      let keep = 0;
      if (P.identity > 0) {
        this.pass('accumulate', [[n], 0, 0, 0, P.identity, P.identity, P.identity, 0], [b1, b2], n);
        keep = 1;
      }
      for (const [k, wt] of P.scatter) { this.blur(k, w, h, b1, b0, b2, wt, keep); keep = 1; }
      raw = b2;
    }
    if (P.halation.length) {
      this.pass('accumulate', [[n], 0, 0, 0, ...P.norm, 0], [raw, b3], n);
      for (const [k, wt] of P.halation) this.blur(k, w, h, raw, b0, b3, wt, 1);
      raw = b3;
    }
    if (raw !== b3) this.pass('accumulate', [[n], 0, 0, 0, 1, 1, 1, 0], [raw, b3], n);
    await this.stage('halation');

    // 3. Development, with couplers diffusing between the layers.
    const density = (from, le, table, to, gamma, cnt) => this.pass('density',
      [[cnt], [1], [c.tables[le][1]], [1], 1 / gamma, 1 / gamma, 1 / gamma, 0], [from, T[le], T[table], to], cnt);
    this.pass('log10', [[n], 0, 0, 0, [0], [0], [0], 0], [b3], n);
    density(b3, 'film_le', 'film_curves', b1, c.filmGamma, n);
    if (P.dir.length) {
      const d = c.dir;
      this.pass('dir_matmul', [[n], [d.positive ? 1 : 0], 0, 0, ...d.densityMax, 0, ...d.matrix.flatMap((r) => [...r, 0])], [b1, b2], n);
      let keep = 0;
      for (const [k, wt] of P.dir) { this.blur(k, w, h, b2, b0, b1, wt, keep); keep = 1; }
      this.pass('accumulate', [[n], 1, 0, 0, -1, -1, -1, 0], [b1, b3], n);
      density(b3, 'film_le', 'film_curves_0', b1, c.filmGamma, n);
    }
    // Everything after this only needs a few pixels of context.
    const cx = Math.max(0, t.x - INNER), cy = Math.max(0, t.y - INNER);
    const cw = Math.min(W, t.x + t.w + INNER) - cx, ch = Math.min(H, t.y + t.h + INNER) - cy;
    this.pass('crop', [[w], [cx - x0], [cy - y0], [cw], [ch], 0, 0, 0], [b1, b2], cw * ch);
    w = cw; h = ch; n = w * h;
    let film = b2;
    await this.stage('couplers + development');

    // 4. Grain, one emulsion sublayer at a time.
    if (P.sub.length) {
      P.sub.forEach((l, i) => {
        this.pass('grain', [[w], [h], [cx], [cy], [W], [opt.seed], [i], [c.tables.layer_axis[1] / 3],
          ...l.densityMin, 0, ...l.densityMax, 0, ...l.npp, 0, ...c.grain.uniformity, c.grain.sign],
        [b2, T.layer_axis, T.layer_curves, b3], n);
        this.blur(l.blur, w, h, b3, b0, b1, [1, 1, 1], i ? 1 : 0);
      });
      this.blur(P.grainBlur, w, h, b1, b0, b2, [1, 1, 1], 0);
      film = b2;
    }
    await this.stage('grain');
    if (opt.tap === 'film') return this.read(film, [w, cx, cy], t, opt, out, read);

    // 5. Enlarger and paper. Slide film has neither: it is looked at directly.
    const wl = c.tables.film_dyes[1] / 4;
    if (!c.scan) {
      this.pass('print_spectral', [[n], [wl], c.printNorm, 0, ...c.preflash, 0], [film, T.film_dyes, T.print_light, b1], n);
      density(b1, 'print_le', 'print_curves', b2, c.printGamma, n);
      await this.stage('print');
      if (opt.tap === 'paper') return this.read(b2, [w, cx, cy], t, opt, out, read);
    }

    // 6. Scan of the print, or of the slide.
    this.pass('scan_spectral', [[n], [wl], 0, 0, ...cols(c.xyzToRgb, 1)], [b2, c.scan ? T.film_dyes : T.print_dyes, T.view_light, b1], n);
    if (P.glareBlur) {
      const q = c.glare;
      this.pass('glare_gen', [[w], [h], [cx], [cy], [W], [q.seed + opt.seed], q.mu, q.sigma], [b3], n);
      this.blur(P.glareBlur, w, h, b3, b0, b2, [1, 1, 1], 0);
      this.pass('glare_apply', [[n], 0, 0, 0, ...q.offset, 0], [b2, b1], n);
    }
    const q = c.gamut, L = q.lightness;
    this.pass('gamut', [[n], [q.mode], [q.nL], [q.nH], ...q.knee, 0, ...(L ? [...L, 1] : [0, 0, 0, 0]), q.lWhite, q.lMin, q.lMax, 0], [T.cmax, b1], n);
    // Black and white: rounding must not tint a pixel, so all three get the same number.
    if (c.gray) this.pass('gray', [[n], 0, 0, 0], [b1], n);
    let soft = b2;
    if (P.unsharpBlur) this.blur(P.unsharpBlur, w, h, b1, b0, b2, [1, 1, 1], 0);
    else this.pass('accumulate', [[n], 0, 0, 0, 1, 1, 1, 0], [b1, b2], n);
    this.pass('finish', [[w], [t.x - cx], [t.y - cy], [t.w], [t.h], [opt.asFloat ? 1 : 0], P.unsharpBlur ? c.unsharp[1] : 0, 0],
      [b1, soft, out], t.w * t.h);
    await this.stage('scan + glare + sharpen');
    return this.fetch(t, opt, out, read);
  }

  /** The tile's core of a working buffer, as it is. */
  read(from, [w, cx, cy], t, opt, out, read) {
    this.pass('crop', [[w], [t.x - cx], [t.y - cy], [t.w], [t.h], 0, 0, 0], [from, out], t.w * t.h);
    return this.fetch(t, opt, out, read);
  }
  async fetch(t, opt, out, read) {
    const bytes = t.w * t.h * (opt.asFloat ? 12 : 4);
    this.enc ??= this.device.createCommandEncoder();
    this.enc.copyBufferToBuffer(out, 0, read, 0, bytes);
    this.submit();
    await read.mapAsync(GPUMapMode.READ, 0, bytes);
    const copy = read.getMappedRange(0, bytes).slice(0);
    read.unmap();
    this.times.readback = (this.times.readback ?? 0) + performance.now() - this.mark;
    return opt.asFloat ? new Float32Array(copy) : new Uint8ClampedArray(copy);
  }
}
