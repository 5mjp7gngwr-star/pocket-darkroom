// dst = keep * dst + weight * bilinear(src), src being d times smaller.
struct Params {
    width: u32,
    height: u32,
    small_w: u32,
    small_h: u32,
    d: u32,
    keep: f32,
    _pad0: u32,
    _pad1: u32,
    weight: vec4<f32>,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;

fn load(x: i32, y: i32) -> vec3<f32> {
    let xc = clamp(x, 0, i32(p.small_w) - 1);
    let yc = clamp(y, 0, i32(p.small_h) - 1);
    let i = u32(yc * i32(p.small_w) + xc) * 3u;
    return vec3<f32>(src[i], src[i + 1u], src[i + 2u]);
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.width * p.height { return; }
    let fx = (f32(gid.x % p.width) + 0.5) / f32(p.d) - 0.5;
    let fy = (f32(gid.x / p.width) + 0.5) / f32(p.d) - 0.5;
    let x = i32(floor(fx));
    let y = i32(floor(fy));
    let tx = fx - f32(x);
    let ty = fy - f32(y);
    var s = mix(mix(load(x, y), load(x + 1, y), tx), mix(load(x, y + 1), load(x + 1, y + 1), tx), ty);
    s *= p.weight.xyz;
    let i = gid.x * 3u;
    if p.keep != 0.0 {
        s += p.keep * vec3<f32>(dst[i], dst[i + 1u], dst[i + 2u]);
    }
    dst[i] = s.x;
    dst[i + 1u] = s.y;
    dst[i + 2u] = s.z;
}
