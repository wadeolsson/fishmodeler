/**
 * The body outline the user ends up with: the backend's fitted curve, plus any
 * fin the user reassigned to "body" folded back into it.
 *
 * Folding a fin in means widening the outline over that fin's columns to cover
 * it, which is the same thing the fit would have produced had it not judged
 * those columns to be an outward excursion.
 */

/** Per-column vertical extent of a simple polygon, over [x0, x1]. */
export function polygonColumnExtents(polygon, x0, x1) {
  const width = x1 - x0 + 1;
  const top = new Float32Array(width).fill(Infinity);
  const bottom = new Float32Array(width).fill(-Infinity);

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    let [ax, ay] = polygon[j];
    let [bx, by] = polygon[i];
    if (ax === bx) {
      const c = Math.round(ax) - x0;
      if (c >= 0 && c < width) {
        top[c] = Math.min(top[c], ay, by);
        bottom[c] = Math.max(bottom[c], ay, by);
      }
      continue;
    }
    if (ax > bx) {
      [ax, bx] = [bx, ax];
      [ay, by] = [by, ay];
    }
    const from = Math.max(x0, Math.ceil(ax));
    const to = Math.min(x1, Math.floor(bx));
    for (let x = from; x <= to; x++) {
      const y = ay + ((x - ax) / (bx - ax)) * (by - ay);
      const c = x - x0;
      top[c] = Math.min(top[c], y);
      bottom[c] = Math.max(bottom[c], y);
    }
  }
  return { top, bottom };
}

export function mergeOutline(outline, fins, roles) {
  const merged = fins.filter((f) => roles.get(f.id) === 'body' && f.contour.length >= 3);

  let x0 = outline.x0;
  let x1 = outline.x0 + outline.top.length - 1;
  for (const fin of merged) {
    for (const [px] of fin.contour) {
      x0 = Math.min(x0, Math.floor(px));
      x1 = Math.max(x1, Math.ceil(px));
    }
  }

  const width = x1 - x0 + 1;
  const top = new Float32Array(width);
  const bottom = new Float32Array(width);
  const offset = outline.x0 - x0;
  const last = outline.top.length - 1;
  for (let i = 0; i < width; i++) {
    // Columns beyond the fitted span hold their nearest fitted value, so a fin
    // folded in past the tail extends the body instead of pinching it.
    const src = Math.max(0, Math.min(last, i - offset));
    top[i] = outline.top[src];
    bottom[i] = outline.bottom[src];
  }

  for (const fin of merged) {
    const extents = polygonColumnExtents(fin.contour, x0, x1);
    for (let i = 0; i < width; i++) {
      if (!Number.isFinite(extents.top[i])) continue;
      top[i] = Math.min(top[i], extents.top[i]);
      bottom[i] = Math.max(bottom[i], extents.bottom[i]);
    }
  }

  return {
    x0,
    x1,
    top,
    bottom,
    imageWidth: outline.imageWidth,
    imageHeight: outline.imageHeight,
  };
}

/**
 * Body pixels, for sampling dorsal/belly colours and for the texture bake.
 * Clipped to the silhouette so it never reaches past the fish.
 */
export function rasterizeOutline(outline, width, height, alpha) {
  const data = new Uint8Array(width * height);
  const columns = outline.top.length;
  for (let i = 0; i < columns; i++) {
    const x = outline.x0 + i;
    if (x < 0 || x >= width) continue;
    const y0 = Math.max(0, Math.round(outline.top[i]));
    const y1 = Math.min(height - 1, Math.round(outline.bottom[i]) - 1);
    for (let y = y0; y <= y1; y++) {
      const idx = y * width + x;
      if (!alpha || alpha[idx]) data[idx] = 255;
    }
  }
  return { width, height, data };
}
