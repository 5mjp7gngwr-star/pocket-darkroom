// d x d box average. The last row / column repeats the edge pixel.
struct Params {
    width: u32,
    height: u32,
    small_w: u32,
    small_h: u32,
    d: u32,
    _pad0: u32,
    _pad1: u32,
    _pad2: u32,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.small_w * p.small_h { return; }
    let x0 = (gid.x % p.small_w) * p.d;
    let y0 = (gid.x / p.small_w) * p.d;
    var s = vec3<f32>(0.0);
    for (var j = 0u; j < p.d; j++) {
        let row = min(y0 + j, p.height - 1u) * p.width;
        for (var i = 0u; i < p.d; i++) {
            let k = (row + min(x0 + i, p.width - 1u)) * 3u;
            s += vec3<f32>(src[k], src[k + 1u], src[k + 2u]);
        }
    }
    s /= f32(p.d * p.d);
    let k = gid.x * 3u;
    dst[k] = s.x;
    dst[k + 1u] = s.y;
    dst[k + 2u] = s.z;
}
