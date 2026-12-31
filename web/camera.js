// Camera effects, as the app's controls describe them. The light itself is
// worked out in engine/camera, by the same code for both engines.

/** All off. `toy` is the toy lens's strength, `leak` the light leak's (0 is off), `seed` which leak. */
export const CAMERA = { lens: 'none', toy: 0.5, leak: 0, seed: 1, square: false };
const HOLE = { pinhole: 1, 'pinhole-soft': 2 }; // times the ideal diameter
export const VIEW = 24; // mm equivalent, for photos that do not say

const part = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
/** A look with a complete camera, whatever version of the app wrote it. */
export function withCamera(l) {
  const c = { ...CAMERA };
  if (l.lens in HOLE || l.lens === 'toy') c.lens = l.lens;
  if (part(l.toy) && l.toy > 0) c.toy = l.toy;
  if (part(l.leak)) c.leak = l.leak;
  if (Number.isInteger(l.seed) && l.seed > 0 && l.seed < 2 ** 31) c.seed = l.seed;
  c.square = l.square === true;
  return { ...l, ...c };
}
/** What the engines need to know, or null with everything off. */
export function cameraOf(l, info) {
  if (l.lens === 'none' && !l.leak && !l.square) return null;
  const hole = HOLE[l.lens];
  return { lens: hole ? 'pinhole' : l.lens, hole: hole ?? 0, focal35: info?.focal35 ?? VIEW, toy: l.lens === 'toy' ? l.toy : 0, leak: l.leak, seed: l.leak ? l.seed : 0, square: l.square };
}
/** Hole and film as spektrafilm sees the film: the photo's long edge is 35 mm. */
export function pinhole(l, info) {
  const f = (info.focal35 ?? VIEW) * Math.hypot(info.full[0], info.full[1]) / Math.max(...info.full) * 35 / 2 / 21.6333;
  const d = HOLE[l.lens] * 1.9 * Math.sqrt(f * 550e-6);
  return { f, d, stop: f / d };
}
