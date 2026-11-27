/**
 * Dorsal / belly colour blend.
 *
 * A planar side projection smears the top and bottom edge pixels across the
 * whole upper and lower surface. This blends those surfaces toward a flat colour
 * sampled from the fish's own back and belly instead.
 *
 * The live preview does it in the shader; export bakes the identical function
 * into the texture so the .glb matches what the viewport showed. Both use
 * `blendWeight` below with the same falloff.
 */

import { sampleProfile, tForX } from './profile.js';
import { crossSectionNormal, halfThickness, roundnessAt } from './superellipse.js';

export const BLEND_FALLOFF = 1.6;
// Sample a shallow band just inside the edge, not a single depth: a fish's
// dark dorsal stripe is often only a few percent of its height, and one sample
// taken deeper than that comes back as pale flank.
const EDGE_BAND = [0.01, 0.05];
const EDGE_STEPS = 5;
const SAMPLE_SPAN = [0.15, 0.85]; // ignore snout and tail when averaging

// The shader mixes in linear space (three.js decodes the sRGB texture before
// the blend), so the bake has to as well or the export drifts from the preview.
const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const LINEAR_STEPS = 4096;
const LINEAR_TO_SRGB = new Uint8Array(LINEAR_STEPS + 1);
for (let i = 0; i <= LINEAR_STEPS; i++) {
  const l = i / LINEAR_STEPS;
  const s = l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
  LINEAR_TO_SRGB[i] = Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function toByte(linear) {
  const i = Math.round(Math.max(0, Math.min(1, linear)) * LINEAR_STEPS);
  return LINEAR_TO_SRGB[i];
}

export function blendWeight(normalY, strength) {
  const up = Math.max(0, normalY) ** BLEND_FALLOFF * strength;
  const down = Math.max(0, -normalY) ** BLEND_FALLOFF * strength;
  return [up, down];
}

/**
 * Representative colour just inside the top and bottom edges of the body.
 *
 * Per channel median, not mean. Some of these samples land on the base of a fin
 * that happens to sit over that column, and a mean would let those drag the
 * back's colour toward the fin's. The median ignores them as long as most
 * columns see real body.
 */
export function sampleEdgeColors(pixels, width, height, mask, profile) {
  const dorsal = [[], [], []];
  const belly = [[], [], []];

  for (let i = 0; i < profile.count; i++) {
    const t = profile.count === 1 ? 0.5 : i / (profile.count - 1);
    if (t < SAMPLE_SPAN[0] || t > SAMPLE_SPAN[1]) continue;
    const px = Math.round(profile.x[i]);
    if (px < 0 || px >= width) continue;
    const h = profile.height[i];
    const top = profile.center[i] - h / 2;
    const bottom = profile.center[i] + h / 2;

    for (let s = 0; s < EDGE_STEPS; s++) {
      const f = EDGE_BAND[0] + ((EDGE_BAND[1] - EDGE_BAND[0]) * s) / (EDGE_STEPS - 1);
      const inset = Math.max(1, h * f);
      addSample(dorsal, pixels, width, height, mask, px, Math.round(top + inset));
      addSample(belly, pixels, width, height, mask, px, Math.round(bottom - inset));
    }
  }

  return {
    dorsal: median(dorsal) || [110, 120, 130],
    belly: median(belly) || [210, 212, 208],
  };
}

function addSample(acc, pixels, width, height, mask, x, y) {
  if (y < 0 || y >= height) return;
  const idx = y * width + x;
  if (!mask.data[idx] || pixels[idx * 4 + 3] < 128) return;
  for (let c = 0; c < 3; c++) acc[c].push(SRGB_TO_LINEAR[pixels[idx * 4 + c]]);
}

function median(channels) {
  if (!channels[0].length) return null;
  return channels.map((values) => {
    const sorted = values.slice().sort((a, b) => a - b);
    return toByte(sorted[sorted.length >> 1]);
  });
}

/**
 * Bake the blend into an RGBA buffer (mutated in place). Only body pixels are
 * touched; fin pixels keep the photo exactly as it was.
 */
export function bakeDorsalBelly(pixels, width, height, mask, profile, params, colors) {
  const strength = params.blendStrength;
  if (strength <= 0) return pixels;

  const dorsal = colors.dorsal.map((v) => SRGB_TO_LINEAR[v]);
  const belly = colors.belly.map((v) => SRGB_TO_LINEAR[v]);
  let maxHalf = 0;
  for (const h of profile.height) maxHalf = Math.max(maxHalf, h / 2);

  for (let i = 0; i < profile.count - 1; i++) {
    const x0 = Math.max(0, Math.floor(profile.x[i]));
    const x1 = Math.min(width - 1, Math.ceil(profile.x[i + 1]));
    for (let x = x0; x <= x1; x++) {
      const t = tForX(profile, x);
      const s = sampleProfile(profile, t);
      const a = s.height / 2;
      if (a <= 0) continue;
      const b = halfThickness(a, maxHalf, t, params);
      const n = roundnessAt(t, params);

      for (let y = 0; y < height; y++) {
        const idx = y * width + x;
        if (!mask.data[idx]) continue;
        const v = Math.max(-1, Math.min(1, (s.center - y) / a));
        const [ny] = crossSectionNormal(v, n, a, b, 1);
        const [up, down] = blendWeight(ny, strength);
        if (up <= 0.001 && down <= 0.001) continue;
        const o = idx * 4;
        for (let c = 0; c < 3; c++) {
          const base = SRGB_TO_LINEAR[pixels[o + c]];
          pixels[o + c] = toByte(base + (dorsal[c] - base) * up + (belly[c] - base) * down);
        }
      }
    }
  }
  return pixels;
}
