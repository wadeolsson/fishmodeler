/**
 * Export the current model as a single binary .glb with the texture embedded.
 *
 * The preview materials carry shader patches that glTF cannot represent, so the
 * export builds plain standard materials instead and, when the dorsal/belly
 * blend is on, hands them a texture with that blend already baked in.
 */

import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/GLTFExporter.js';

export function buildGlb(group, { texture }) {
  const bodyMaterial = new THREE.MeshStandardMaterial({
    name: 'FishBody',
    map: texture,
    roughness: 0.62,
    metalness: 0.04,
    side: THREE.FrontSide,
  });
  const finMaterial = new THREE.MeshStandardMaterial({
    name: 'FishFin',
    map: texture,
    roughness: 0.72,
    metalness: 0.0,
    side: THREE.DoubleSide,
    transparent: false,
    alphaTest: 0.5,
  });

  const out = new THREE.Group();
  out.name = group.name || 'Fish';
  for (const child of group.children) {
    if (!child.isMesh) continue;
    const mesh = new THREE.Mesh(child.geometry, child.name === 'Body' ? bodyMaterial : finMaterial);
    mesh.name = child.name;
    child.geometry.name = child.name;
    out.add(mesh);
  }

  return new Promise((resolve, reject) => {
    new GLTFExporter().parse(
      out,
      (result) => {
        bodyMaterial.dispose();
        finMaterial.dispose();
        resolve(result);
      },
      (error) => reject(error),
      { binary: true, onlyVisible: false }
    );
  });
}

export function download(buffer, filename) {
  downloadBlob(new Blob([buffer], { type: 'model/gltf-binary' }), filename);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
