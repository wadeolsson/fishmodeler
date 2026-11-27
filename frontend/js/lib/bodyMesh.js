/**
 * Loft the body: one superellipse ring per column sample, stitched into quads,
 * with a fan cap closing the snout and the tail.
 *
 * Returns plain typed arrays — three.js never appears in this file, so a
 * headless batch run can hand the same output to a glTF writer.
 */

import { sampleProfile, tForX } from './profile.js';
import {
  halfThickness,
  roundnessAt,
  superellipsePoint,
  thicknessAtVertical,
} from './superellipse.js';

const CAP_EXTEND = 0.6; // how far the end cap pokes past the last ring, in half-widths
// The body outline runs along the base of every fin, so the outermost texels it
// would sample are fin pixels. Sampling from fractionally inside the outline
// keeps fin texture off the back and belly. Geometry is untouched — it has to
// stay on the real outline for the fin bases to meet it.
const UV_INSET = 0.03;

export function buildBodyMesh(profile, space, params) {
  const segments = Math.max(4, Math.round(params.segments));
  const rings = profile.count;

  const ringVerts = rings * segments;
  const vertexCount = ringVerts + 2;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  const halfHeight = new Float32Array(rings);
  const halfWidth = new Float32Array(rings);
  const maxHalf = maxHalfHeight(profile);

  for (let i = 0; i < rings; i++) {
    const t = rings === 1 ? 0 : i / (rings - 1);
    const px = profile.x[i];
    const cy = profile.center[i];
    const h = profile.height[i];
    const a = h / 2;
    const b = halfThickness(h / 2, maxHalf, t, params);
    const n = roundnessAt(t, params);
    halfHeight[i] = a;
    halfWidth[i] = b;

    for (let j = 0; j < segments; j++) {
      const [v, w] = superellipsePoint((2 * Math.PI * j) / segments, n);
      const py = cy - v * a;
      const [x, y, z] = space.toWorld(px, py, w * b);
      const vi = i * segments + j;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      const [u, vv] = space.uv(px, cy - v * a * (1 - UV_INSET));
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = vv;
    }
  }

  // Cap vertices: pushed past the end rings so the ends round off instead of
  // ending in a flat disc. Their UV stays on the end column, which keeps the
  // snout sampling fish pixels rather than the transparent margin.
  const caps = [
    { ring: 0, px: profile.x[0] - CAP_EXTEND * halfWidth[0], index: ringVerts },
    {
      ring: rings - 1,
      px: profile.x[rings - 1] + CAP_EXTEND * halfWidth[rings - 1],
      index: ringVerts + 1,
    },
  ];
  for (const cap of caps) {
    const cy = profile.center[cap.ring];
    const [x, y, z] = space.toWorld(cap.px, cy, 0);
    positions[cap.index * 3] = x;
    positions[cap.index * 3 + 1] = y;
    positions[cap.index * 3 + 2] = z;
    const [u, v] = space.uv(profile.x[cap.ring], cy);
    uvs[cap.index * 2] = u;
    uvs[cap.index * 2 + 1] = v;
  }

  const triangles = (rings - 1) * segments * 2 + segments * 2;
  const indices = new Uint32Array(triangles * 3);
  let o = 0;
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < segments; j++) {
      const j1 = (j + 1) % segments;
      const a = i * segments + j;
      const b = i * segments + j1;
      const c = (i + 1) * segments + j1;
      const d = (i + 1) * segments + j;
      indices[o++] = a; indices[o++] = b; indices[o++] = c;
      indices[o++] = a; indices[o++] = c; indices[o++] = d;
    }
  }
  const headTip = ringVerts;
  const tailTip = ringVerts + 1;
  const last = (rings - 1) * segments;
  for (let j = 0; j < segments; j++) {
    const j1 = (j + 1) % segments;
    indices[o++] = headTip; indices[o++] = j1; indices[o++] = j;
    indices[o++] = tailTip; indices[o++] = last + j; indices[o++] = last + j1;
  }

  return { positions, uvs, indices, vertexCount, triangles, halfHeight, halfWidth };
}

export function maxHalfHeight(profile) {
  let max = 0;
  for (const h of profile.height) max = Math.max(max, h);
  return max / 2;
}

/**
 * Half-thickness of the body surface, in pixels, at an arbitrary image point.
 * Used to sit paired fins on the body instead of inside it.
 */
export function bodyHalfThicknessAt(profile, params, px, py) {
  const s = sampleProfile(profile, tForX(profile, px));
  const a = s.height / 2;
  if (a <= 0) return 0;
  const t = tForX(profile, px);
  const b = halfThickness(a, maxHalfHeight(profile), t, params);
  const v = (s.center - py) / a;
  return b * thicknessAtVertical(v, roundnessAt(t, params));
}
