/**
 * The one place image pixels become world units.
 *
 * Conventions (documented in the README, and what the .glb ships with):
 *   +Y up, +Z toward the head, +X the thickness axis
 *   fish length (the silhouette's width, fins included) = `scale` units
 *   origin at the centre of the body's bounding box
 *   UVs are the vertex's own pixel position, with texture.flipY = false
 */

export function createSpace({
  profile,
  imageWidth,
  imageHeight,
  scale = 1,
  flip = false,
  lengthPx = imageWidth,
}) {
  let top = Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < profile.count; i++) {
    top = Math.min(top, profile.center[i] - profile.height[i] / 2);
    bottom = Math.max(bottom, profile.center[i] + profile.height[i] / 2);
  }

  const k = scale / Math.max(1, lengthPx);
  const originX = (profile.minX + profile.maxX) / 2;
  const originY = (top + bottom) / 2;
  // Flipping mirrors X as well as Z: two mirrors make a rotation, which keeps
  // the winding (and therefore the outward normals) intact.
  const sign = flip ? -1 : 1;

  return {
    k,
    scale,
    flip,
    originX,
    originY,
    imageWidth,
    imageHeight,
    /** px along the length, px down the image, px of thickness -> world XYZ */
    toWorld(px, py, thicknessPx = 0) {
      return [
        sign * thicknessPx * k,
        (originY - py) * k,
        sign * (originX - px) * k,
      ];
    },
    uv(px, py) {
      return [px / imageWidth, py / imageHeight];
    },
  };
}
