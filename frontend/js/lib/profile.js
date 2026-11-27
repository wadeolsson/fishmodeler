/**
 * The body outline, resampled into the rings the loft needs.
 *
 * The curve itself comes from the backend's robust fit, already smooth. It is
 * deliberately NOT smoothed again here: another pass would pull the surface in
 * from the silhouette it was fitted to, and every fin base is anchored to that
 * silhouette. Shrink the body and the fins float off it.
 */

export function profileFromOutline(outline, rings) {
  const { x0, top, bottom } = outline;
  const columns = top.length;
  if (columns < 4) {
    throw new Error('The fitted body outline is too short to loft.');
  }

  const n = Math.max(6, Math.round(rings));
  const xs = new Float32Array(n);
  const center = new Float32Array(n);
  const heights = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const u = ((columns - 1) * i) / (n - 1);
    const i0 = Math.floor(u);
    const i1 = Math.min(columns - 1, i0 + 1);
    const f = u - i0;
    const t = top[i0] + (top[i1] - top[i0]) * f;
    const b = bottom[i0] + (bottom[i1] - bottom[i0]) * f;
    xs[i] = x0 + u;
    center[i] = (t + b) / 2;
    heights[i] = Math.max(1, b - t);
  }

  return {
    count: n,
    x: xs,
    center,
    height: heights,
    minX: x0,
    maxX: x0 + columns - 1,
    lengthPx: columns - 1,
    imageWidth: outline.imageWidth,
    imageHeight: outline.imageHeight,
  };
}

/** Interpolate the profile at a normalised position t along the body (0..1). */
export function sampleProfile(profile, t) {
  const u = Math.max(0, Math.min(1, t)) * (profile.count - 1);
  const i0 = Math.floor(u);
  const i1 = Math.min(profile.count - 1, i0 + 1);
  const f = u - i0;
  return {
    x: profile.x[i0] + (profile.x[i1] - profile.x[i0]) * f,
    center: profile.center[i0] + (profile.center[i1] - profile.center[i0]) * f,
    height: profile.height[i0] + (profile.height[i1] - profile.height[i0]) * f,
  };
}

/** Where a given image x falls along the body, as t in 0..1. */
export function tForX(profile, x) {
  if (profile.lengthPx <= 0) return 0;
  return Math.max(0, Math.min(1, (x - profile.minX) / profile.lengthPx));
}
