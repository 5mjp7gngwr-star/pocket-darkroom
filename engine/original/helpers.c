/* The compiled loops of spektrafilm 0.3.4 (Andrea Volpato, GPLv3), which the
 * original leaves to Numba, written out in C for WebAssembly.
 *
 * Each function does the same arithmetic in the same order as the @njit
 * function of the same name in spektrafilm/utils/{fast_gaussian_filter,
 * fast_interp,fast_interp_lut,fast_stats,numba_boost_hightlights}.py.
 * Only the random numbers of fast_stats come from another generator: the
 * original's differ on every run too.
 *
 * Built by tools/build_original.sh as a module that shares Python's memory.
 */
typedef long i32;
typedef long long i64;
typedef unsigned long long u64;
typedef double v2 __attribute__((vector_size(16), aligned(8)));
#define API __attribute__((visibility("default")))

double exp(double), log(double), sqrt(double), floor(double), rint(double), pow(double, double);
void *malloc(unsigned long);
void free(void *);

/* ---- fast_gaussian_filter ------------------------------------------------ */

static i32 reflect(i32 i, i32 n) {
    if (0 <= i && i < n) return i;
    if (-n <= i && i < 0) return -i - 1;
    if (n <= i && i < 2 * n) return 2 * n - 1 - i;
    i32 period = 2 * n;
    i %= period;
    if (i < 0) i += period;
    return i >= n ? period - 1 - i : i;
}

/* Sums run over the kernel in the same order as the original; the loops are
 * only swapped so that whole rows are handled at once. */
API int fir_2d(const double *restrict in, double *restrict out, i32 n, i32 m, const double *kernel, i32 radius) {
    double *row = malloc(sizeof(double) * (m + 2 * radius));
    if (!row) return 1;
    double *mid = row + radius;
    for (i32 i = 0; i < n; i++) {
        for (i32 j = 0; j < m; j++) mid[j] = 0;
        for (i32 k = -radius; k <= radius; k++) {
            const double w = kernel[k + radius], *src = in + (u64)reflect(i + k, n) * m;
            for (i32 j = 0; j < m; j++) mid[j] += src[j] * w;
        }
        for (i32 k = 1; k <= radius; k++) {
            mid[-k] = mid[reflect(-k, m)];
            mid[m - 1 + k] = mid[reflect(m - 1 + k, m)];
        }
        double *restrict o = out + (u64)i * m;
        for (i32 j = 0; j < m; j++) o[j] = 0;
        for (i32 k = -radius; k <= radius; k++) {
            const double w = kernel[k + radius], *src = mid + k;
            for (i32 j = 0; j < m; j++) o[j] += src[j] * w;
        }
    }
    free(row);
    return 0;
}

/* in and out may be the same array, here and in iir_vertical. */
API void iir_horizontal(const double *in, double *out, i32 n, i32 m, double B, double B1, double B2, double B3) {
    i32 i = 0;
    for (; i + 1 < n; i += 2) { /* two rows side by side */
        const double *a = in + (u64)i * m, *b = a + m;
        double *p = out + (u64)i * m, *q = p + m;
        v2 w1 = {a[0], b[0]}, w2 = w1, w3 = w1;
        for (i32 j = 0; j < m; j++) {
            v2 w = B * (v2){a[j], b[j]} + B1 * w1 + B2 * w2 + B3 * w3;
            p[j] = w[0]; q[j] = w[1];
            w3 = w2; w2 = w1; w1 = w;
        }
        w2 = w3 = w1;
        for (i32 j = m - 1; j >= 0; j--) {
            v2 w = B * (v2){p[j], q[j]} + B1 * w1 + B2 * w2 + B3 * w3;
            p[j] = w[0]; q[j] = w[1];
            w3 = w2; w2 = w1; w1 = w;
        }
    }
    for (; i < n; i++) {
        const double *a = in + (u64)i * m;
        double *p = out + (u64)i * m, w1 = a[0], w2 = w1, w3 = w1;
        for (i32 j = 0; j < m; j++) {
            double w = B * a[j] + B1 * w1 + B2 * w2 + B3 * w3;
            p[j] = w;
            w3 = w2; w2 = w1; w1 = w;
        }
        w2 = w3 = w1;
        for (i32 j = m - 1; j >= 0; j--) {
            double w = B * p[j] + B1 * w1 + B2 * w2 + B3 * w3;
            p[j] = w;
            w3 = w2; w2 = w1; w1 = w;
        }
    }
}

#define CHUNK 32
API void iir_vertical(const double *in, double *out, i32 n, i32 m, double B, double B1, double B2, double B3) {
    for (i32 j0 = 0; j0 < m; j0 += CHUNK) {
        i32 cs = m - j0 < CHUNK ? m - j0 : CHUNK;
        double s1[CHUNK], s2[CHUNK], s3[CHUNK];
        for (i32 k = 0; k < cs; k++) s1[k] = s2[k] = s3[k] = in[j0 + k];
        for (i32 i = 0; i < n; i++) {
            const double *a = in + (u64)i * m + j0;
            double *o = out + (u64)i * m + j0;
            for (i32 k = 0; k < cs; k++) {
                double w = B * a[k] + B1 * s1[k] + B2 * s2[k] + B3 * s3[k];
                o[k] = w;
                s3[k] = s2[k]; s2[k] = s1[k]; s1[k] = w;
            }
        }
        for (i32 k = 0; k < cs; k++) s2[k] = s3[k] = s1[k];
        for (i32 i = n - 1; i >= 0; i--) {
            double *o = out + (u64)i * m + j0;
            for (i32 k = 0; k < cs; k++) {
                double w = B * o[k] + B1 * s1[k] + B2 * s2[k] + B3 * s3[k];
                o[k] = w;
                s3[k] = s2[k]; s2[k] = s1[k]; s1[k] = w;
            }
        }
    }
}

/* ---- fast_interp --------------------------------------------------------- */

/* axis and y: K x 3. */
API int interp3(const double *in, double *out, i64 n, const double *axis, const double *y, i32 K) {
    double *inv = malloc(sizeof(double) * 3 * K), *xs = malloc(sizeof(double) * 3 * K);
    if (!inv || !xs) return 1;
    for (int c = 0; c < 3; c++) {
        double *xa = xs + c * K, *iv = inv + c * K;
        for (i32 i = 0; i < K; i++) xa[i] = axis[3 * i + c];
        for (i32 i = 0; i < K - 1; i++) {
            double dx = xa[i + 1] - xa[i];
            iv[i] = dx != 0 ? 1.0 / dx : 0.0;
        }
    }
    for (int c = 0; c < 3; c++) {
        const double *xa = xs + c * K, *iv = inv + c * K, lo = xa[0], hi = xa[K - 1];
        for (i64 i = 0; i < n; i++) {
            double x = in[3 * i + c];
            if (x <= lo) out[3 * i + c] = y[c];
            else if (x >= hi) out[3 * i + c] = y[3 * (K - 1) + c];
            else {
                /* Same steps as Numba's searchsorted(side='right'): some curves
                 * dip slightly, and there the path decides where it ends. */
                i32 a = 0, b = K;
                while (b > a) {
                    i32 mid = (a + b) >> 1;
                    if (xa[mid] <= x) a = mid + 1; else b = mid;
                }
                i32 low = a < 1 ? 0 : a > K - 1 ? K - 2 : a - 1;
                double t = (x - xa[low]) * iv[low];
                out[3 * i + c] = y[3 * low + c] + t * (y[3 * low + 3 + c] - y[3 * low + c]);
            }
        }
    }
    free(inv); free(xs);
    return 0;
}

/* ---- numba_boost_hightlights --------------------------------------------- */

API void boost_curve(const double *x, double *y, i64 n, double inv_max, double a, double x0, double scale) {
    for (i64 i = 0; i < n; i++) {
        double v = x[i];
        if (v <= x0) y[i] = v;
        else {
            double dx = (v - x0) * inv_max;
            y[i] = v + scale * (exp(a * dx) - a * dx - 1.0);
        }
    }
}

/* ---- fast_interp_lut ----------------------------------------------------- */

static double mitchell(double t) {
    const double B = 1.0 / 3, C = 1.0 / 3;
    double x = t < 0 ? -t : t;
    if (x < 1) return (1.0 / 6) * ((12 - 9 * B - 6 * C) * (x * x * x) + (-18 + 12 * B + 6 * C) * (x * x) + (6 - 2 * B));
    if (x < 2) return (1.0 / 6) * ((-B - 6 * C) * (x * x * x) + (6 * B + 30 * C) * (x * x) + (-12 * B - 48 * C) * x + (8 * B + 24 * C));
    return 0;
}
static i32 safe_index(i32 i, i32 L) { return i < 0 ? -i : i >= L ? 2 * (L - 1) - i : i; }
static double clamp_coord(double c, i32 L) { return c <= 0 ? 0 : c >= L - 1 ? L - 1 : c; }
static i32 base_fraction(double c, i32 L, double *f) {
    c = clamp_coord(c, L);
    if (c >= L - 1) { *f = 1.0; return L - 2; }
    if (c != c) c = 0; /* not a number: any cell will do, the photo is black there */
    i32 b = (i32)floor(c);
    *f = c - b;
    return b;
}
static void weights(double f, double *w) {
    w[0] = mitchell(f + 1); w[1] = mitchell(f); w[2] = mitchell(f - 1); w[3] = mitchell(f - 2);
}

/* image: n x C pixels, of which the first two are coordinates. */
API void lut_cubic_2d(const double *lut, i32 L, i32 C, const double *image, i32 stride, double *out, i64 n) {
    for (i64 p = 0; p < n; p++) {
        double fx, fy, wx[4], wy[4], sum = 0, *o = out + p * C;
        i32 bx = base_fraction(image[p * stride] * (L - 1), L, &fx), by = base_fraction(image[p * stride + 1] * (L - 1), L, &fy);
        weights(fx, wx); weights(fy, wy);
        for (i32 c = 0; c < C; c++) o[c] = 0;
        for (int i = 0; i < 4; i++) {
            const double *line = lut + (u64)safe_index(bx - 1 + i, L) * L * C;
            for (int j = 0; j < 4; j++) {
                const double *v = line + safe_index(by - 1 + j, L) * C;
                double w = wx[i] * wy[j];
                sum += w;
                for (i32 c = 0; c < C; c++) o[c] += w * v[c];
            }
        }
        if (sum != 0) for (i32 c = 0; c < C; c++) o[c] /= sum;
    }
}

API void lut_linear_2d(const double *lut, i32 L, i32 C, const double *image, i32 stride, double *out, i64 n) {
    for (i64 p = 0; p < n; p++) {
        double x = clamp_coord(image[p * stride] * (L - 1), L), y = clamp_coord(image[p * stride + 1] * (L - 1), L), *o = out + p * C;
        i32 x0 = (i32)floor(x), y0 = (i32)floor(y), x1 = x0 + 1 < L - 1 ? x0 + 1 : L - 1, y1 = y0 + 1 < L - 1 ? y0 + 1 : L - 1;
        double tx = x - x0, ty = y - y0;
        for (i32 c = 0; c < C; c++) o[c] = 0;
        for (int i = 0; i < 2; i++) for (int j = 0; j < 2; j++) {
            double w = (i ? tx : 1.0 - tx) * (j ? ty : 1.0 - ty);
            const double *v = lut + ((u64)(i ? x1 : x0) * L + (j ? y1 : y0)) * C;
            for (i32 c = 0; c < C; c++) o[c] += w * v[c];
        }
    }
}

API void lut_cubic_3d(const double *lut, i32 L, const double *image, double *out, i64 n) {
    for (i64 p = 0; p < n; p++) {
        double f[3], w[3][4], sum = 0, o0 = 0, o1 = 0, o2 = 0;
        i32 b[3];
        for (int c = 0; c < 3; c++) { b[c] = base_fraction(image[3 * p + c] * (L - 1), L, &f[c]); weights(f[c], w[c]); }
        for (int i = 0; i < 4; i++) {
            i32 ri = safe_index(b[0] - 1 + i, L);
            for (int j = 0; j < 4; j++) {
                i32 gj = safe_index(b[1] - 1 + j, L);
                for (int k = 0; k < 4; k++) {
                    const double *v = lut + (((u64)ri * L + gj) * L + safe_index(b[2] - 1 + k, L)) * 3;
                    double t = w[0][i] * w[1][j] * w[2][k];
                    sum += t;
                    o0 += t * v[0]; o1 += t * v[1]; o2 += t * v[2];
                }
            }
        }
        if (sum != 0) { o0 /= sum; o1 /= sum; o2 /= sum; }
        out[3 * p] = o0; out[3 * p + 1] = o1; out[3 * p + 2] = o2;
    }
}

static void slopes_1d(const double *v, i32 step, double *s, i32 n) {
#define V(i) v[(i) * step]
#define S(i) s[(i) * step]
#define D(i) (V((i) + 1) - V(i))
#define ABS(x) ((x) < 0 ? -(x) : (x))
    if (n == 1) { S(0) = 0; return; }
    if (n == 2) { S(0) = S(1) = D(0); return; }
    double left = 0.5 * (3.0 * D(0) - D(1));
    if (left * D(0) <= 0) left = 0;
    else if (D(0) * D(1) < 0 && ABS(left) > ABS(3.0 * D(0))) left = 3.0 * D(0);
    S(0) = left;
    for (i32 i = 1; i < n - 1; i++) {
        double a = D(i - 1), b = D(i);
        S(i) = a == 0 || b == 0 || a * b <= 0 ? 0 : 2.0 * a * b / (a + b);
    }
    double right = 0.5 * (3.0 * D(n - 2) - D(n - 3));
    if (right * D(n - 2) <= 0) right = 0;
    else if (D(n - 2) * D(n - 3) < 0 && ABS(right) > ABS(3.0 * D(n - 2))) right = 3.0 * D(n - 2);
    S(n - 1) = right;
}

API void lut_pchip_prepare(const double *lut, i32 L, double *sx, double *sy, double *sz, double *lo, double *hi) {
    i32 dz = 3, dy = 3 * L, dx = 3 * L * L;
    for (i32 a = 0; a < L; a++) for (i32 b = 0; b < L; b++) for (i32 c = 0; c < 3; c++) {
        u64 x = (u64)a * dy + b * dz + c, y = (u64)a * dx + b * dz + c, z = (u64)a * dx + b * dy + c;
        slopes_1d(lut + x, dx, sx + x, L);
        slopes_1d(lut + y, dy, sy + y, L);
        slopes_1d(lut + z, dz, sz + z, L);
    }
    for (i32 i = 0; i < L - 1; i++) for (i32 j = 0; j < L - 1; j++) for (i32 k = 0; k < L - 1; k++) for (i32 c = 0; c < 3; c++) {
        const double *v = lut + (u64)i * dx + j * dy + k * dz + c;
        double a = *v, b = *v;
        for (int q = 1; q < 8; q++) {
            double s = v[(q >> 2) * dx + (q >> 1 & 1) * dy + (q & 1) * dz];
            if (s < a) a = s; else if (s > b) b = s;
        }
        u64 o = (((u64)i * (L - 1) + j) * (L - 1) + k) * 3 + c;
        lo[o] = a; hi[o] = b;
    }
}

static double hermite(double y0, double y1, double m0, double m1, double t) {
    double t2 = t * t, t3 = t2 * t;
    return (2.0 * t3 - 3.0 * t2 + 1.0) * y0 + (t3 - 2.0 * t2 + t) * m0 + (-2.0 * t3 + 3.0 * t2) * y1 + (t3 - t2) * m1;
}
static double mix(double a, double b, double t) { return a + t * (b - a); }

API void lut_pchip_3d(const double *lut, const double *sx, const double *sy, const double *sz, const double *lo, const double *hi, i32 L,
                      const double *image, double *out, i64 n) {
    i32 dz = 3, dy = 3 * L, dx = 3 * L * L;
    for (i64 p = 0; p < n; p++) {
        double tr, tg, tb;
        i32 i = base_fraction(image[3 * p] * (L - 1), L, &tr), j = base_fraction(image[3 * p + 1] * (L - 1), L, &tg),
            k = base_fraction(image[3 * p + 2] * (L - 1), L, &tb);
        for (int c = 0; c < 3; c++) {
            u64 o = (u64)i * dx + j * dy + k * dz + c;
            const double *v = lut + o, *X = sx + o, *Y = sy + o, *Z = sz + o;
            double vz[2], s[2];
            for (int q = 0; q < 2; q++) {
                i32 d = q * dz;
                double v0 = hermite(v[d], v[dx + d], X[d], X[dx + d], tr), v1 = hermite(v[dy + d], v[dx + dy + d], X[dy + d], X[dx + dy + d], tr);
                double s0 = mix(Y[d], Y[dx + d], tr), s1 = mix(Y[dy + d], Y[dx + dy + d], tr);
                vz[q] = hermite(v0, v1, s0, s1, tg);
                s[q] = mix(mix(Z[d], Z[dx + d], tr), mix(Z[dy + d], Z[dx + dy + d], tr), tg);
            }
            double r = hermite(vz[0], vz[1], s[0], s[1], tb);
            u64 cell = (((u64)i * (L - 1) + j) * (L - 1) + k) * 3 + c;
            out[3 * p + c] = r < lo[cell] ? lo[cell] : r > hi[cell] ? hi[cell] : r;
        }
    }
}

/* ---- fast_stats ---------------------------------------------------------- */

static u64 st[4]; /* xoshiro256++ (Blackman and Vigna, public domain) */
static double spare;
static int has_spare;
static u64 rotl(u64 x, int k) { return x << k | x >> (64 - k); }
static u64 next(void) {
    u64 r = rotl(st[0] + st[3], 23) + st[0], t = st[1] << 17;
    st[2] ^= st[0]; st[3] ^= st[1]; st[1] ^= st[2]; st[0] ^= st[3]; st[2] ^= t; st[3] = rotl(st[3], 45);
    return r;
}
static double uniform(void) { return (next() >> 11) * 0x1p-53; }
static double normal(void) { /* polar method, as NumPy and Numba */
    if (has_spare) { has_spare = 0; return spare; }
    double a, b, r;
    do { a = 2 * uniform() - 1; b = 2 * uniform() - 1; r = a * a + b * b; } while (r >= 1 || r == 0);
    r = sqrt(-2 * log(r) / r);
    spare = a * r; has_spare = 1;
    return b * r;
}
API void seed(u64 s) {
    has_spare = 0;
    for (int i = 0; i < 4; i++) { /* splitmix64 */
        u64 z = (s += 0x9e3779b97f4a7c15ULL);
        z = (z ^ z >> 30) * 0xbf58476d1ce4e5b9ULL; z = (z ^ z >> 27) * 0x94d049bb133111ebULL;
        st[i] = z ^ z >> 31;
    }
}

API void binomial(const i64 *N, const double *P, i64 *out, i64 len) {
    for (i64 i = 0; i < len; i++) {
        i64 n = N[i];
        double p = P[i];
        if (p <= 0) out[i] = 0;
        else if (p >= 1) out[i] = n;
        else if (n < 25) {
            i64 count = 0;
            for (i64 k = 0; k < n; k++) count += uniform() < p;
            out[i] = count;
        } else {
            double mean = n * p, var = n * p * (1 - p);
            if (var > 10) {
                i64 v = (i64)rint(mean + sqrt(var) * normal());
                out[i] = v < 0 ? 0 : v > n ? n : v;
            } else {
                double u = uniform(), cdf = 0, prob = pow(1 - p, (double)n);
                i64 k = 0;
                while (cdf < u && k <= n) {
                    cdf += prob;
                    if (k < n) prob = prob * ((double)(n - k) / (k + 1)) * (p / (1 - p));
                    k++;
                }
                out[i] = k - 1;
            }
        }
    }
}

API void poisson(const double *lam, i64 *out, i64 len) {
    for (i64 i = 0; i < len; i++) {
        double l = lam[i];
        if (l <= 0) out[i] = 0;
        else if (l < 30) {
            double L = exp(-l), p = 1;
            i64 k = 0;
            while (p > L) { k++; p *= uniform(); }
            out[i] = k - 1;
        } else {
            i64 v = (i64)rint(l + sqrt(l) * normal());
            out[i] = v < 0 ? 0 : v;
        }
    }
}

API void lognormal(const double *mu, const double *sigma, double *out, i64 len) {
    for (i64 i = 0; i < len; i++) out[i] = sigma[i] < 1e-6 ? exp(mu[i]) : exp(mu[i] + sigma[i] * normal());
}
API void lognormal_mean_std(const double *mean, const double *std, double *out, i64 len) {
    for (i64 i = 0; i < len; i++) {
        double m = mean[i], s = std[i];
        double s2 = m <= 0 ? 0 : log(1.0 + (s * s) / (m * m)), mu = m <= 0 ? 0 : log(m) - s2 / 2.0, sig = sqrt(s2);
        out[i] = sig < 1e-6 ? exp(mu) : exp(mu + sig * normal());
    }
}
