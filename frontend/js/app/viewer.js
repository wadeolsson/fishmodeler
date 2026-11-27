import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

export function createViewer(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0c0f13);

  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 200);
  camera.position.set(1.6, 0.9, 1.9);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;

  const hemi = new THREE.HemisphereLight(0xdfeaf2, 0x2b3038, 1.6);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 1.9);
  key.position.set(2.5, 4, 3);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xbfd4e6, 0.75);
  fill.position.set(-3, 1.2, -2.5);
  scene.add(fill);

  const grid = new THREE.GridHelper(4, 16, 0x3a4652, 0x232b34);
  grid.position.y = -0.5;
  scene.add(grid);

  const root = new THREE.Group();
  scene.add(root);

  function resize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  new ResizeObserver(resize).observe(container);

  let onFrame = null;
  let framedSize = null;
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const t = clock.getElapsedTime();
    if (onFrame) onFrame(t);
    controls.update();
    renderer.render(scene, camera);
  });

  return {
    scene,
    camera,
    controls,
    renderer,
    root,
    grid,
    setContent(group) {
      disposeChildren(root);
      root.add(group);
    },
    forgetFraming() {
      framedSize = null;
    },
    setFrameCallback(fn) {
      onFrame = fn;
    },
    frameObject(group, { reset = false } = {}) {
      if (!group) return;
      const box = new THREE.Box3().setFromObject(group);
      if (box.isEmpty()) return;
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      grid.position.y = box.min.y - size.y * 0.35;
      grid.scale.setScalar(Math.max(0.25, size.length() / 2.2));

      // Re-frame when the model changes size enough that the old camera would
      // no longer show it properly — a thickness or head-width slider can
      // double the thing's extent — but not for every small nudge, which would
      // make the view jitter while a slider is being dragged.
      const resized =
        !framedSize ||
        ['x', 'y', 'z'].some(
          (axis) => Math.abs(size[axis] - framedSize[axis]) > Math.max(1e-4, framedSize[axis] * 0.2)
        );
      if (!reset && !resized) return;
      framedSize = size.clone();

      // Fit the bounding sphere inside whichever of the two field-of-view
      // angles is tighter. A long fish in a tall panel is limited by the
      // horizontal angle, and using the vertical one alone runs it off the
      // sides of the viewport.
      const radius = Math.max(size.length() * 0.5, 1e-3);
      const vFov = (camera.fov * Math.PI) / 180;
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
      const dist = (radius / Math.sin(Math.min(vFov, hFov) / 2)) * 1.1;

      const dir = new THREE.Vector3(0.55, 0.35, 0.75).normalize();
      camera.position.copy(center).addScaledVector(dir, dist);
      camera.near = dist / 200;
      camera.far = dist * 50;
      camera.updateProjectionMatrix();
      controls.target.copy(center);
      controls.update();
    },
  };
}

function disposeChildren(root) {
  for (const child of [...root.children]) {
    root.remove(child);
    child.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
    });
  }
}
