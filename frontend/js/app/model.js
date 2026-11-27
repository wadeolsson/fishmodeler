/**
 * Turns the pure geometry output into a three.js group:
 *   Fish
 *     Body
 *     Fin_0, Fin_1, ...          (midline: dorsal, anal, caudal)
 *     Fin_2_L, Fin_2_R, ...      (paired: pectoral, pelvic)
 */

import * as THREE from 'three';
import { bodyHalfThicknessAt, buildBodyMesh, maxHalfHeight } from '../lib/bodyMesh.js';
import { buildFinMesh, embedContour } from '../lib/finMesh.js';
import { polygonCentroid } from '../lib/mask.js';
import { sampleProfile, tForX } from '../lib/profile.js';

// A fin attaching at a thin part of the fish still needs a real overlap, so the
// embed depth is never scaled by less than this much of the body's full height.
const EMBED_FLOOR = 0.6;
// Least separation between the two copies of a paired fin, x the body's depth.
const PAIRED_MIN_OFFSET = 0.05;

function toGeometry(data) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geo.computeVertexNormals();
  return geo;
}

export function buildFishModel({ profile, space, params, fins, roles, bodyMaterial, finMaterial }) {
  const group = new THREE.Group();
  group.name = 'Fish';
  const stats = { bodyTris: 0, finTris: 0, finCount: 0 };

  const body = buildBodyMesh(profile, space, params);
  const bodyMesh = new THREE.Mesh(toGeometry(body), bodyMaterial);
  bodyMesh.name = 'Body';
  group.add(bodyMesh);
  stats.bodyTris = body.triangles;

  // Signed depth of an image point inside the body silhouette. A fin lives on
  // the midline plane, where the cross-section spans the body's full height, so
  // being inside the silhouette here is the same as being inside the solid.
  const depthAt = (px, py) => {
    if (px < profile.minX || px > profile.maxX) return -Infinity;
    const s = sampleProfile(profile, tForX(profile, px));
    return s.height / 2 - Math.abs(py - s.center);
  };
  let maxHeight = 0;
  for (const h of profile.height) maxHeight = Math.max(maxHeight, h);

  for (const fin of fins) {
    const role = roles.get(fin.id) || 'fin';
    if (role === 'body' || role === 'none') continue;

    const contour = embedContour(fin.contour, {
      inward: fin.inward,
      base: fin.base,
      embedPx: params.finEmbed * Math.max(fin.base_height, EMBED_FLOOR * maxHeight),
      depthAt,
      limit: Math.round(profile.lengthPx * 0.25),
    });

    if (role === 'paired') {
      // A pelvic fin attaches at the belly keel, where the cross-section has
      // run out of width, so the body's own half-thickness there is nearly
      // zero and both copies would land on the midline on top of each other.
      // The floor is a fraction of the fish's depth, not of the body height at
      // its snout, which is a few pixels on any pointed fish.
      const offset = Math.max(
        bodyHalfThicknessAt(profile, params, fin.base[0], fin.base[1]),
        maxHalfHeight(profile) * PAIRED_MIN_OFFSET
      );
      const centroid = polygonCentroid(contour);
      for (const side of [1, -1]) {
        const data = buildFinMesh(contour, space, {
          thicknessOffsetPx: side * offset,
          angleRad: (params.finAngle * Math.PI) / 180,
          basePoint: fin.base,
          bladePoint: centroid,
          side,
        });
        if (!data) continue;
        const mesh = new THREE.Mesh(toGeometry(data), finMaterial);
        mesh.name = `Fin_${fin.id}_${side > 0 ? 'R' : 'L'}`;
        group.add(mesh);
        stats.finTris += data.triangles;
      }
      stats.finCount++;
      continue;
    }

    const data = buildFinMesh(contour, space, {});
    if (!data) continue;
    const mesh = new THREE.Mesh(toGeometry(data), finMaterial);
    mesh.name = `Fin_${fin.id}`;
    group.add(mesh);
    stats.finTris += data.triangles;
    stats.finCount++;
  }

  return { group, stats, body };
}
