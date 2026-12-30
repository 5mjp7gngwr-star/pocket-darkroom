// One axis of a separable Gaussian with a different width per channel.
//   dst = keep * dst + weight * (kernel * src)
// so the second axis can accumulate straight into a sum of Gaussians.
// Edges follow the reference: mirrored for small kernels, clamped for large.
struct Params {
    width: u32,
    height: u32,
    radius: u32,
    vertical: u32,
    clamp_edge: u32,
    keep: f32,
    kernel: u32,     // offset of this kernel in `taps`
    _pad: u32,
    weight: vec4<f32>,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read> taps: array<vec4<f32>>; // [radius + 1]
@group(0) @binding(3) var<storage, read_write> dst: array<f32>;

fn edge(i: i32, n: i32) -> i32 {
    if p.clamp_edge == 1u { return clamp(i, 0, n - 1); }
    var j = i;
    if j < 0 { j = -j - 1; }
    if j >= n { j = 2 * n - 1 - j; }
    return clamp(j, 0, n - 1);
}
fn load(x: i32, y: i32) -> vec3<f32> {
    let i = u32(y * i32(p.width) + x) * 3u;
    return vec3<f32>(src[i], src[i + 1u], src[i + 2u]);
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.width * p.height { return; }
    let x = i32(gid.x % p.width);
    let y = i32(gid.x / p.width);
    let w = i32(p.width);
    let h = i32(p.height);
    var s = load(x, y) * taps[p.kernel].xyz;
    if p.vertical == 0u {
        for (var k = 1; k <= i32(p.radius); k++) {
            s += (load(edge(x - k, w), y) + load(edge(x + k, w), y)) * taps[p.kernel + u32(k)].xyz;
        }
    } else {
        for (var k = 1; k <= i32(p.radius); k++) {
            s += (load(x, edge(y - k, h)) + load(x, edge(y + k, h))) * taps[p.kernel + u32(k)].xyz;
        }
    }
    s *= p.weight.xyz;
    let i = gid.x * 3u;
    // Branch rather than multiply: dst may hold anything when keep is 0.
    if p.keep != 0.0 {
        s += p.keep * vec3<f32>(dst[i], dst[i + 1u], dst[i + 2u]);
    }
    dst[i] = s.x;
    dst[i + 1u] = s.y;
    dst[i + 2u] = s.z;
}
