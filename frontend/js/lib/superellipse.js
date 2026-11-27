/**
 * Cross-section shape shared by the mesh builder, the fin placement code and the
 * dorsal/belly texture bake, so all three agree on where the body's surface is.
 *
 * Implicit form:  |v / a|^n + |t / b|^n = 1
 *   v = vertical offset from the centreline (image pixels, up positive)
 *   t = thickness offset from the midline plane
 *   n = roundness (2 = ellipse, <2 = diamond-ish, >2 = boxy)
 */

const SNOUT_FLOOR = 0.12; // thickness at the very tip of the snout
const TAIL_FLOOR = 0.12; // thickness at the peduncle
const GILL_AT = 0.12; // where along the body "the head" is measured
const HEAD_ROUND = 1.45; // the head's cross-section, relative to the body's
const HEAD_FILL = 0.55; // how far thickness is decoupled from local body depth

/** Parametric point on the unit superellipse: [vertical, thickness], each -1..1. */
export function superellipsePoint(theta, n) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const e = 2 / n;
  return [Math.sign(c) * Math.abs(c) ** e, Math.sign(s) * Math.abs(s) ** e];
}

/** Half-thickness (0..1) at a normalised vertical position v in -1..1. */
export function thicknessAtVertical(v, n) {
  const a = Math.min(1, Math.abs(v));
  return (1 - a ** n) ** (1 / n);
}

/**
 * Unit normal of the cross-section in the (vertical, thickness) plane.
 * `a` and `b` are the half-height and half-thickness in the same units.
 */
export function crossSectionNormal(v, n, a, b, thicknessSign) {
  const av = Math.min(1, Math.abs(v));
  const gv = (av ** (n - 1) * Math.sign(v)) / Math.max(1e-6, a);
  const gt = ((1 - av ** n) ** ((n - 1) / n) * Math.sign(thicknessSign || 1)) / Math.max(1e-6, b);
  const len = Math.hypot(gv, gt) || 1;
  return [gv / len, gt / len];
}

/**
 * How thick the body is at `t` along its length, 0 at the snout and 1 at the
 * peduncle, as a fraction of its widest.
 *
 * Deliberately asymmetric. A fish is not a spindle: it is widest across the
 * shoulders a third of the way back, carries almost that width forward through
 * the gills, and only pinches in over the last bit of the snout. The long taper
 * is all behind the peak, toward the tail. A symmetric curve gives a model with
 * a knife-edge head, which is the one thing that reads as wrong from above.
 */
export function widthFactor(t, shape) {
  const peak = Math.min(0.9, Math.max(0.05, shape.maxWidthPos));
  const u = Math.max(0, Math.min(1, t));

  if (u <= peak) {
    const a = peak <= 0 ? 1 : u / peak;
    return SNOUT_FLOOR + (1 - SNOUT_FLOOR) * a ** frontExponent(shape.headWidth, peak);
  }
  const b = (u - peak) / (1 - peak);
  return TAIL_FLOOR + (1 - TAIL_FLOOR) * (1 - b) ** shape.taper;
}

/**
 * The exponent that makes the front curve pass through the requested head
 * width at the gills, so the slider means a thickness rather than a curve
 * shape nobody can picture.
 */
function frontExponent(headWidth, peak) {
  const target = (Math.min(0.99, Math.max(SNOUT_FLOOR + 0.02, headWidth)) - SNOUT_FLOOR) /
    (1 - SNOUT_FLOOR);
  const at = Math.min(0.95, Math.max(0.05, GILL_AT / peak));
  return Math.max(0.05, Math.log(target) / Math.log(at));
}

/**
 * Half-thickness of the body at `t`, in the same units as the half-heights.
 *
 * Thickness is only partly tied to how deep the fish is at that point. Tie it
 * fully and the head can never be thick, because a head is *short* — the
 * silhouette is converging toward the snout there — and the model comes out
 * with a knife edge for a face no matter what the width profile says. Real
 * heads are nearly as wide as the shoulders while being much shallower, so the
 * reference is blended toward the fish's overall depth.
 */
export function halfThickness(localHalf, maxHalf, t, shape) {
  const reference = localHalf * (1 - HEAD_FILL) + maxHalf * HEAD_FILL;
  return reference * shape.thickness * widthFactor(t, shape);
}

/** Cross-section exponent at `t`: a rounder head, easing to the body's own. */
export function roundnessAt(t, shape) {
  const u = Math.max(0, Math.min(1, t));
  const head = shape.roundness * HEAD_ROUND;
  const blend = Math.min(1, u / 0.45);
  return head + (shape.roundness - head) * blend;
}
