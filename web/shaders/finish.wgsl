// Last pass: unsharp mask, crop to the tile core, sRGB encode, pack to RGBA8
// (or leave as sRGB-encoded floats for the comparison tests).
// Unsharp and encoding as in spektrafilm-rs' unsharp_combine / post_scan
// (GPL-3.0, github.com/turbasvin/spektrafilm-rs).
struct Params {
    src_w: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    as_float: u32,
    amount: f32,
    _pad: u32,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> image: array<f32>;
@group(0) @binding(2) var<storage, read> blurred: array<f32>;
@group(0) @binding(3) var<storage, read_write> output: array<u32>;

fn encode(v: f32) -> f32 {
    let x = clamp(v, 0.0, 1.0);
    if x <= 0.0031308 { return 12.92 * x; }
    return 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.width * p.height { return; }
    let k = ((gid.x / p.width + p.y) * p.src_w + gid.x % p.width + p.x) * 3u;
    let v = vec3<f32>(image[k], image[k + 1u], image[k + 2u]);
    let b = vec3<f32>(blurred[k], blurred[k + 1u], blurred[k + 2u]);
    let s = v + p.amount * (v - b);
    let c = vec3<f32>(encode(s.x), encode(s.y), encode(s.z));
    if p.as_float == 1u {
        let i = gid.x * 3u;
        output[i] = bitcast<u32>(c.x);
        output[i + 1u] = bitcast<u32>(c.y);
        output[i + 2u] = bitcast<u32>(c.z);
    } else {
        let q = vec3<u32>(c * 255.0 + 0.5);
        output[gid.x] = q.x | (q.y << 8u) | (q.z << 16u) | 0xff000000u;
    }
}
