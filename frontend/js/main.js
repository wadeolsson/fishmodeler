import * as THREE from 'three';

import { mergeOutline, rasterizeOutline } from './lib/outline.js';
import { convexHull, polygonCentroid } from './lib/mask.js';
import { profileFromOutline } from './lib/profile.js';
import { createSpace } from './lib/space.js';
import { sampleEdgeColors } from './lib/shade.js';

import { createBakedTexture, createTexture, imageToPixels, loadImage } from './app/assets.js';
import { createBodyMaterial, createFinMaterial, createUniforms, setBlendColors } from './app/materials.js';
import { buildFishModel } from './app/model.js';
import { createPreview2d } from './app/preview2d.js';
import { createViewer } from './app/viewer.js';
import { buildGlb, download } from './app/exportGlb.js';

const el = (id) => document.getElementById(id);

const RANGES = [
  'smoothness', 'thickness', 'roundness', 'headWidth', 'maxWidthPos', 'taper',
  'rings', 'segments',
  'blendStrength', 'finEmbed', 'finAngle', 'swimAmp', 'swimSpeed',
];
const DECIMALS = { rings: 0, segments: 0, finAngle: 0, finEmbed: 3 };

const state = {
  sessionId: null,
  filename: 'fish',
  fishBox: null,
  image: null,
  pixels: null,
  alpha: null,
  baseOutline: null,
  outline: null,
  bodyMask: null,
  fins: [],
  roles: new Map(),
  cuts: [],
  picked: new Set(),
  nextId: 1000,
  profile: null,
  space: null,
  colors: null,
  texture: null,
  group: null,
};

const uniforms = createUniforms();
const bodyMaterial = createBodyMaterial(uniforms);
const finMaterial = createFinMaterial(uniforms);
const viewer = createViewer(el('viewport'));
const preview = createPreview2d(el('preview2d'), el('finmenu'), {
  onAssign: setRole,
  onCut: addCut,
});

viewer.setFrameCallback((t) => {
  uniforms.uTime.value = t;
});

function params() {
  return {
    flip: el('flip').checked,
    smoothness: +el('smoothness').value,
    thickness: +el('thickness').value,
    roundness: +el('roundness').value,
    taper: +el('taper').value,
    headWidth: +el('headWidth').value,
    maxWidthPos: +el('maxWidthPos').value,
    rings: +el('rings').value,
    segments: +el('segments').value,
    blendEnabled: el('blendEnabled').checked,
    blendStrength: +el('blendStrength').value,
    finEmbed: +el('finEmbed').value,
    finAngle: +el('finAngle').value,
    swim: el('swim').checked,
    swimAmp: +el('swimAmp').value,
    swimSpeed: +el('swimSpeed').value,
    wireframe: el('showWire').checked,
    scale: Math.max(0.01, +el('scale').value || 1),
  };
}

/**
 * Turn a failed response into something worth reading.
 *
 * The app's own errors come back as {error, hint}. Anything else means the
 * request never reached the handler — most often a server still running from
 * before an endpoint existed, where the static file mount answers the POST with
 * a 405 and the old code path fails with a bare "Error".
 */
async function apiError(res) {
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  const message = payload && [payload.error, payload.hint].filter(Boolean).join(' ');
  if (message) return new Error(message);
  if (res.status === 404 || res.status === 405) {
    return new Error(
      `The server does not have ${res.url.replace(location.origin, '')} ` +
        `(HTTP ${res.status}). It is probably running older code — restart it.`
    );
  }
  return new Error(`Server returned HTTP ${res.status}.`);
}

/* ---------------------------------------------------------------- status UI */

function setStatus(text, busy = false) {
  const node = el('status');
  node.textContent = text;
  node.classList.toggle('busy', busy);
}

function showBanner(message, kind = 'error') {
  const node = el('banner');
  node.textContent = message;
  node.className = `banner ${kind === 'warn' ? 'warn' : ''}`;
  node.hidden = !message;
}

/* ------------------------------------------------------------------ loading */

async function upload(file) {
  if (!file) return;
  state.filename = file.name.replace(/\.[^.]+$/, '') || 'fish';
  state.cuts = [];
  el('cutTool').classList.remove('on');
  preview.setCutting(false);
  setStatus('Removing background…', true);
  showBanner('');
  el('export').disabled = true;

  const form = new FormData();
  form.append('image', file);
  form.append('smoothness', String(params().smoothness));

  try {
    const res = await fetch('/api/analyze', { method: 'POST', body: form });
    if (!res.ok) throw await apiError(res);
    await applyPayload(await res.json(), true);
  } catch (err) {
    setStatus('');
    showBanner(err.message || String(err));
  }
}

async function resegment() {
  if (!state.sessionId) return;
  setStatus('Re-segmenting…', true);
  try {
    const res = await fetch('/api/segment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: state.sessionId,
        smoothness: params().smoothness,
        cuts: state.cuts,
      }),
    });
    if (!res.ok) throw await apiError(res);
    const payload = await res.json();
    applySegmentation(payload);
    rebuild(false);
    setStatus(summary());
  } catch (err) {
    setStatus('');
    showBanner(err.message || String(err));
  }
}

async function applyPayload(payload, isNew) {
  state.sessionId = payload.session_id;
  state.fishBox = payload.fish_bbox || null;
  state.image = await loadImage(payload.cutout_png);
  state.pixels = imageToPixels(state.image);
  state.alpha = alphaMask(state.pixels);
  if (state.texture) state.texture.dispose();
  state.texture = createTexture(state.image);
  bodyMaterial.map = state.texture;
  finMaterial.map = state.texture;
  bodyMaterial.needsUpdate = true;
  finMaterial.needsUpdate = true;

  applySegmentation(payload);
  if (isNew) viewer.forgetFraming();
  rebuild(isNew);
  showBanner((payload.warnings || []).join('\n'), 'warn');
  setStatus(summary());
  el('export').disabled = false;
  el('publish').disabled = false;
  if (!el('species').value) el('species').value = prettySpecies(state.filename);
}

function applySegmentation(payload) {
  state.baseOutline = {
    x0: payload.outline.x0,
    top: Float32Array.from(payload.outline.top),
    bottom: Float32Array.from(payload.outline.bottom),
    imageWidth: state.pixels.width,
    imageHeight: state.pixels.height,
  };
  state.fins = payload.fins || [];
  // The backend's own call on each region — small bits, and anything at the
  // snout, start out as body — but every one of them stays clickable.
  state.roles = new Map(state.fins.map((f) => [f.id, f.suggested_role || 'fin']));
  state.picked.clear();
  preview.hideMenu();
  showBanner((payload.warnings || []).join('\n'), 'warn');
  renderFinList();
}

/** "banded_killifish" -> "Banded killifish", as a starting point for the field. */
function prettySpecies(name) {
  const words = name.replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}

function alphaMask(pixels) {
  const out = new Uint8Array(pixels.width * pixels.height);
  for (let i = 0; i < out.length; i++) out[i] = pixels.data[i * 4 + 3] > 127 ? 255 : 0;
  return out;
}

/* ------------------------------------------------------------------- build */

let pending = 0;
let rebuildFailed = false;

function scheduleRebuild() {
  if (pending) return;
  pending = requestAnimationFrame(() => {
    pending = 0;
    rebuild(false);
  });
}

function rebuild(reframe) {
  if (!state.baseOutline) return;
  const p = params();
  try {
    state.outline = mergeOutline(state.baseOutline, state.fins, state.roles);
    state.bodyMask = rasterizeOutline(
      state.outline,
      state.pixels.width,
      state.pixels.height,
      state.alpha
    );
    state.profile = profileFromOutline(state.outline, p.rings);
    state.space = createSpace({
      profile: state.profile,
      imageWidth: state.pixels.width,
      imageHeight: state.pixels.height,
      lengthPx: state.fishBox ? state.fishBox[2] - state.fishBox[0] : state.pixels.width,
      scale: p.scale,
      flip: p.flip,
    });
    state.colors = sampleEdgeColors(
      state.pixels.data,
      state.pixels.width,
      state.pixels.height,
      state.bodyMask,
      state.profile
    );
    setBlendColors(uniforms, state.colors);
    el('swDorsal').style.background = `rgb(${state.colors.dorsal.join(',')})`;
    el('swBelly').style.background = `rgb(${state.colors.belly.join(',')})`;

    const built = buildFishModel({
      profile: state.profile,
      space: state.space,
      params: p,
      fins: state.fins,
      roles: state.roles,
      bodyMaterial,
      finMaterial,
    });
    state.group = built.group;
    viewer.setContent(built.group);
    viewer.frameObject(built.group, { reset: reframe });

    const box = new THREE.Box3().setFromObject(built.group);
    uniforms.uSwimHeadZ.value = box.max.z;
    uniforms.uSwimLength.value = Math.max(1e-3, box.max.z - box.min.z);

    el('tris').textContent =
      `${built.stats.bodyTris + built.stats.finTris} tris  (body ${built.stats.bodyTris}, ` +
      `fins ${built.stats.finTris} across ${built.stats.finCount})`;
    if (rebuildFailed) showBanner('');
    rebuildFailed = false;
  } catch (err) {
    rebuildFailed = true;
    showBanner(err.message || String(err));
  }
  applyUniforms(p);
  drawPreview();
}

function drawPreview() {
  preview.render({
    image: state.image,
    width: state.pixels.width,
    height: state.pixels.height,
    bodyMask: state.bodyMask,
    outline: state.outline,
    fins: state.fins,
    roles: state.roles,
    cuts: state.cuts,
  });
}

function applyUniforms(p) {
  uniforms.uBlend.value = p.blendEnabled ? p.blendStrength : 0;
  uniforms.uSwimAmp.value = p.swim ? p.swimAmp : 0;
  uniforms.uSwimSpeed.value = p.swimSpeed;
  bodyMaterial.wireframe = p.wireframe;
  finMaterial.wireframe = p.wireframe;
}

function summary() {
  const kept = state.fins.filter((f) => {
    const role = state.roles.get(f.id);
    return role !== 'body' && role !== 'none';
  }).length;
  return `${state.pixels.width}x${state.pixels.height}px · ${kept} fin${kept === 1 ? '' : 's'}`;
}

/* --------------------------------------------------------------- fin roles */

function setRole(id, role) {
  state.roles.set(id, role);
  renderFinList();
  rebuild(false);
  setStatus(summary());
}

function addCut(cut) {
  state.cuts.push(cut.map((v) => Math.round(v)));
  resegment();
}

function mergePicked() {
  const chosen = state.fins.filter((f) => state.picked.has(f.id));
  if (chosen.length < 2) return;
  const hull = convexHull(chosen.flatMap((f) => f.contour));
  if (hull.length < 3) return;

  const centroid = polygonCentroid(hull);
  const anchor = chosen.reduce((a, b) => (a.area >= b.area ? a : b));
  const xs = hull.map((p) => p[0]);
  state.fins.push({
    ...anchor,
    id: state.nextId++,
    contour: hull,
    centroid,
    area: chosen.reduce((sum, f) => sum + f.area, 0),
    span: [Math.round(Math.min(...xs)), Math.round(Math.max(...xs))],
    reason: `merged from ${chosen.map((f) => `#${f.id}`).join(' + ')}`,
  });
  state.roles.set(state.nextId - 1, 'fin');
  // The merged outline is a hull, so it spans the gap between the two pieces —
  // but fins render with an alpha cutout, so the transparent part between them
  // is discarded anyway and the true shape survives.
  for (const fin of chosen) state.roles.set(fin.id, 'none');
  state.picked.clear();
  renderFinList();
  rebuild(false);
}

function renderFinList() {
  const list = el('finlist');
  list.textContent = '';
  if (!state.fins.length) {
    const li = document.createElement('li');
    li.className = 'name';
    li.textContent = 'No regions separated yet.';
    list.append(li);
    return;
  }
  for (const fin of state.fins) {
    const role = state.roles.get(fin.id) || 'fin';
    const li = document.createElement('li');
    if (role === 'body') li.classList.add('muted');

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `#${fin.id}`;
    if (fin.reason) name.title = fin.reason;
    name.addEventListener('click', () => {
      if (state.picked.has(fin.id)) state.picked.delete(fin.id);
      else state.picked.add(fin.id);
      renderFinList();
    });
    li.append(name);
    if (state.picked.has(fin.id)) li.classList.add('picked');

    for (const value of ['fin', 'paired', 'body', 'none']) {
      const btn = document.createElement('button');
      btn.textContent = value === 'none' ? 'off' : value;
      if (role === value) btn.classList.add('on');
      btn.addEventListener('click', () => setRole(fin.id, value));
      li.append(btn);
    }
    list.append(li);
  }
  el('mergeFins').disabled = state.picked.size < 2;
}

/* ------------------------------------------------------------------- events */

function syncOutputs() {
  for (const id of RANGES) {
    const out = el(`${id}Out`);
    if (!out) continue;
    const digits = DECIMALS[id] ?? 2;
    out.textContent = (+el(id).value).toFixed(digits);
  }
}

function wire() {
  syncOutputs();

  el('file').addEventListener('change', (e) => upload(e.target.files[0]));

  let segmentTimer = 0;
  el('smoothness').addEventListener('input', () => {
    syncOutputs();
    clearTimeout(segmentTimer);
    segmentTimer = setTimeout(resegment, 250);
  });

  for (const id of RANGES) {
    if (id === 'smoothness') continue;
    el(id).addEventListener('input', () => {
      syncOutputs();
      scheduleRebuild();
    });
  }

  for (const id of ['blendEnabled', 'swim', 'showWire']) {
    el(id).addEventListener('change', () => applyUniforms(params()));
  }
  el('flip').addEventListener('change', () => rebuild(true));
  el('scale').addEventListener('input', () => rebuild(true));

  el('export').addEventListener('click', doExport);
  el('publish').addEventListener('click', doPublish);

  el('cutTool').addEventListener('click', () => {
    const on = !el('cutTool').classList.contains('on');
    el('cutTool').classList.toggle('on', on);
    preview.setCutting(on);
    setStatus(on ? 'Click two points across the fish to cut a fin.' : summary());
  });
  el('mergeFins').addEventListener('click', mergePicked);
  el('resetView').addEventListener('click', () => viewer.frameObject(state.group, { reset: true }));
  el('resetCuts').addEventListener('click', () => {
    if (!state.cuts.length) return;
    state.cuts = [];
    resegment();
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) document.body.classList.remove('dragging');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    upload(e.dataTransfer.files[0]);
  });
}

/**
 * One export path for both buttons. The swim preview is a vertex shader, so it
 * never reaches the geometry — but the uniform is zeroed anyway so that what is
 * written can never depend on whether the animation happened to be running.
 */
async function buildExport() {
  const p = params();
  const wasSwimming = uniforms.uSwimAmp.value;
  uniforms.uSwimAmp.value = 0;
  try {
    const texture = p.blendEnabled
      ? createBakedTexture(state.pixels, state.bodyMask, state.profile, p, state.colors)
      : state.texture;
    const buffer = await buildGlb(state.group, { texture });
    if (texture !== state.texture) texture.dispose();
    return buffer;
  } finally {
    uniforms.uSwimAmp.value = wasSwimming;
  }
}

async function doExport() {
  if (!state.group) return;
  setStatus('Exporting…', true);
  try {
    const buffer = await buildExport();
    download(buffer, `${state.filename}.glb`);
    setStatus(`${summary()} · exported ${(buffer.byteLength / 1048576).toFixed(2)} MB`);
  } catch (err) {
    setStatus('');
    showBanner(`Export failed: ${err.message || err}`);
  }
}

async function doPublish() {
  if (!state.group) return;
  setStatus('Publishing…', true);
  showBanner('');
  try {
    const buffer = await buildExport();
    const form = new FormData();
    form.append('model', new Blob([buffer], { type: 'model/gltf-binary' }), 'fish.glb');
    form.append('species', el('species').value || state.filename);
    form.append('length_cm', el('lengthCm').value);
    form.append('swim_speed', el('metaSpeed').value);
    form.append('behavior', el('behavior').value);

    const res = await fetch('/api/publish', { method: 'POST', body: form });
    if (!res.ok) throw await apiError(res);
    const payload = await res.json();
    setStatus(
      `${payload.replaced ? 'Replaced' : 'Published'} ${payload.slug} · ` +
        `${(payload.bytes / 1048576).toFixed(2)} MB → ${payload.library}`
    );
  } catch (err) {
    setStatus('');
    showBanner(`Publish failed: ${err.message || err}`);
  }
}

wire();
setStatus('Open a side-profile fish photo to start.');
fetch('/api/library')
  .then((r) => r.json())
  .then((info) => {
    el('libraryPath').textContent =
      `${info.path}${info.exists ? '' : ' (will be created)'}`;
  })
  .catch(() => {});
