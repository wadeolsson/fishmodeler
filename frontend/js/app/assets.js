/**
 * Browser-side decoding: data URLs from the backend into pixels, masks and
 * textures. The rest of the app works on plain arrays.
 */

import * as THREE from 'three';
import { bakeDorsalBelly } from '../lib/shade.js';

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode the image returned by the server.'));
    img.src = src;
  });
}

function toCanvas(image) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  return { canvas, ctx };
}

export function imageToPixels(image) {
  const { ctx } = toCanvas(image);
  return ctx.getImageData(0, 0, image.width, image.height);
}

function textureFromCanvas(canvas) {
  const texture = new THREE.CanvasTexture(canvas);
  // glTF's UV origin is the top-left, which is also how the UVs are built
  // (straight from pixel coordinates), so no flip anywhere in the chain.
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

export function createTexture(image) {
  const { canvas } = toCanvas(image);
  return textureFromCanvas(canvas);
}

/** A texture with the dorsal/belly blend burned in, for export. */
export function createBakedTexture(pixels, bodyMask, profile, params, colors) {
  const canvas = document.createElement('canvas');
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const ctx = canvas.getContext('2d');
  const copy = new ImageData(
    new Uint8ClampedArray(pixels.data),
    pixels.width,
    pixels.height
  );
  bakeDorsalBelly(copy.data, copy.width, copy.height, bodyMask, profile, params, colors);
  ctx.putImageData(copy, 0, 0);
  return textureFromCanvas(canvas);
}
