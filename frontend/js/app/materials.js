/**
 * Standard materials patched with two preview-only shader effects:
 *   - dorsal/belly colour blend driven by the surface normal (baked into the
 *     texture on export, so the .glb matches — see lib/shade.js)
 *   - a travelling sine wave for the swim preview (never exported)
 */

import * as THREE from 'three';
import { BLEND_FALLOFF } from '../lib/shade.js';

const VARYING = 'varying vec3 vFishNormal;';

export function createUniforms() {
  return {
    uTime: { value: 0 },
    uBlend: { value: 0 },
    uDorsal: { value: new THREE.Color(0.4, 0.45, 0.5) },
    uBelly: { value: new THREE.Color(0.85, 0.86, 0.84) },
    uSwimAmp: { value: 0 },
    uSwimSpeed: { value: 1.6 },
    uSwimWaves: { value: 1.25 },
    uSwimHeadZ: { value: 0.5 },
    uSwimLength: { value: 1 },
  };
}

function patch(material, uniforms) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VARYING}\nuniform float uTime;\nuniform float uSwimAmp;\nuniform float uSwimSpeed;\nuniform float uSwimWaves;\nuniform float uSwimHeadZ;\nuniform float uSwimLength;`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n  vFishNormal = objectNormal;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
  if (uSwimAmp > 0.0) {
    float zn = clamp((uSwimHeadZ - transformed.z) / max(1e-4, uSwimLength), 0.0, 1.0);
    transformed.x += uSwimAmp * uSwimLength * zn * zn *
      sin(6.2831853 * (zn * uSwimWaves - uTime * uSwimSpeed));
  }`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${VARYING}\nuniform float uBlend;\nuniform vec3 uDorsal;\nuniform vec3 uBelly;`)
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
  if (uBlend > 0.0) {
    // Normal component in the cross-section plane only: matches the analytic
    // value the texture bake uses, so preview and export agree.
    float ny = vFishNormal.y / max(1e-4, length(vec2(vFishNormal.y, vFishNormal.x)));
    float up = pow(max(ny, 0.0), ${BLEND_FALLOFF.toFixed(2)}) * uBlend;
    float dn = pow(max(-ny, 0.0), ${BLEND_FALLOFF.toFixed(2)}) * uBlend;
    diffuseColor.rgb = mix(diffuseColor.rgb, uDorsal, up);
    diffuseColor.rgb = mix(diffuseColor.rgb, uBelly, dn);
  }`
      );
  };
  material.customProgramCacheKey = () => 'fishmodeler';
  return material;
}

export function createBodyMaterial(uniforms) {
  return patch(
    new THREE.MeshStandardMaterial({
      name: 'FishBody',
      roughness: 0.62,
      metalness: 0.04,
      side: THREE.FrontSide,
    }),
    uniforms
  );
}

export function createFinMaterial(uniforms) {
  return patch(
    new THREE.MeshStandardMaterial({
      name: 'FishFin',
      roughness: 0.72,
      metalness: 0.0,
      side: THREE.DoubleSide,
      transparent: false,
      alphaTest: 0.5,
    }),
    uniforms
  );
}

export function setBlendColors(uniforms, colors) {
  uniforms.uDorsal.value.setRGB(
    colors.dorsal[0] / 255, colors.dorsal[1] / 255, colors.dorsal[2] / 255, THREE.SRGBColorSpace
  );
  uniforms.uBelly.value.setRGB(
    colors.belly[0] / 255, colors.belly[1] / 255, colors.belly[2] / 255, THREE.SRGBColorSpace
  );
}
