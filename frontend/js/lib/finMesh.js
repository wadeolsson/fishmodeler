/**
 * Fins: a simplified outline from the backend, triangulated flat and placed on
 * the midline plane. Paired fins (pectoral, pelvic) get one copy per side,
 * pushed out to the body surface and rotated outward.
 *
 * Before triangulating, the base of the fin is pushed back into the body. The
 * segmentation cuts a fin off exactly at the fitted body outline, which is also
 * where the lofted surface sits — so without this the two meshes meet at a
 * shared edge and any shading or animation difference opens a visible crack.
 * Burying the base a few percent of the body's height puts the join inside the
 * solid.
 */

import earcut from 'earcut';

const EMBED_REACH = 0.5; // the push fades out this far up the blade

/**
 * How far the base has to travel inward to end up `target` pixels inside the
 * body, rather than merely `target` pixels from where it started.
 *
 * The difference matters at the tail. A caudal fin meets the body at the
 * peduncle, which is the thinnest part of the fish, so a push measured as a
 * fraction of the local body height is a couple of pixels and leaves the fin
 * hanging off the end cap. Marching until the body is genuinely that deep works
 * the same way for every fin, wherever it attaches.
 */
function pushToBury(base, inward, target, depthAt, limit) {
  if (!depthAt) return target;
  for (let d = 0; d <= limit; d++) {
    const x = base[0] + inward[0] * d;
    const y = base[1] + inward[1] * d;
    if (depthAt(x, y) >= target) return d + target;
  }
  return target;
}

/** Move the base of the fin into the body, leaving the tip where it is. */
export function embedContour(contour, { inward, base, embedPx, depthAt, limit = 200 }) {
  if (!embedPx || !inward || (inward[0] === 0 && inward[1] === 0)) return contour;
  const [ix, iy] = inward;

  let reach = 0;
  const along = contour.map(([px, py]) => {
    // Distance out from the base, along the fin's own outward direction.
    const d = -((px - base[0]) * ix + (py - base[1]) * iy);
    reach = Math.max(reach, d);
    return d;
  });
  if (reach <= 1e-3) return contour;

  const push = Math.min(pushToBury(base, inward, embedPx, depthAt, limit), reach * 0.8);
  const fade = Math.max(1e-3, reach * EMBED_REACH);
  return contour.map(([px, py], i) => {
    const w = Math.max(0, Math.min(1, 1 - along[i] / fade));
    return [px + ix * push * w, py + iy * push * w];
  });
}

/**
 * The axis a paired fin swings about: its own base, not a fixed world axis.
 *
 * A fin is built flat in the plane of the midline, so it can only swing away
 * from the body by rotating about a line that also lies in that plane and runs
 * across the blade — the hinge where it meets the body. Using the vertical axis
 * instead works for a fin that trails straight backward and does nothing at all
 * for one that hangs straight down, which is exactly how a pectoral or pelvic
 * fin sits: its blade is offset from its base almost entirely in Y, so a
 * vertical rotation leaves every point where it was and the fin merely spins
 * about its own length.
 */
function hingeAxis(base, blade) {
  const dy = blade[1] - base[1];
  const dz = blade[2] - base[2];
  const len = Math.hypot(dy, dz);
  if (len < 1e-6) return [0, 1, 0];
  // Perpendicular to the blade, within the fin's own plane.
  return [0, -dz / len, dy / len];
}

/** Rodrigues rotation of `p` about the unit `axis` through `origin`. */
function rotateAbout(p, origin, axis, cos, sin) {
  const d = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
  const dot = axis[0] * d[0] + axis[1] * d[1] + axis[2] * d[2];
  const cross = [
    axis[1] * d[2] - axis[2] * d[1],
    axis[2] * d[0] - axis[0] * d[2],
    axis[0] * d[1] - axis[1] * d[0],
  ];
  return [
    origin[0] + d[0] * cos + cross[0] * sin + axis[0] * dot * (1 - cos),
    origin[1] + d[1] * cos + cross[1] * sin + axis[1] * dot * (1 - cos),
    origin[2] + d[2] * cos + cross[2] * sin + axis[2] * dot * (1 - cos),
  ];
}

export function buildFinMesh(contour, space, options = {}) {
  const {
    thicknessOffsetPx = 0,
    angleRad = 0,
    basePoint = null,
    bladePoint = null,
    side = 1,
  } = options;

  const flat = new Float64Array(contour.length * 2);
  for (let i = 0; i < contour.length; i++) {
    flat[i * 2] = contour[i][0];
    flat[i * 2 + 1] = contour[i][1];
  }
  const tri = earcut(flat, null, 2);
  if (!tri.length) return null;

  const count = contour.length;
  const positions = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);

  const base = basePoint ? space.toWorld(basePoint[0], basePoint[1], thicknessOffsetPx) : null;
  const blade =
    base && bladePoint ? space.toWorld(bladePoint[0], bladePoint[1], thicknessOffsetPx) : null;
  const axis = base && blade ? hingeAxis(base, blade) : [0, 1, 0];
  // Rotating about that hinge carries the blade toward -X, so the side that
  // wants +X turns the other way.
  const turn = -side * angleRad;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);

  for (let i = 0; i < count; i++) {
    const [px, py] = contour[i];
    let [x, y, z] = space.toWorld(px, py, thicknessOffsetPx);
    if (base && angleRad !== 0) {
      [x, y, z] = rotateAbout([x, y, z], base, axis, cos, sin);
    }
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    const [u, v] = space.uv(px, py);
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }

  return {
    positions,
    uvs,
    indices: new Uint32Array(tri),
    vertexCount: count,
    triangles: tri.length / 3,
    side,
  };
}
