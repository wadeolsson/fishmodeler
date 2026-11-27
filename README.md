# FishModeler

Turn a side-profile photo of a fish into a textured 3D model you can drop into a
game engine. Runs entirely on your own machine: a small FastAPI service does the
image work, the browser builds the mesh live as you move sliders, and the
**Download .glb** button hands you a single self-contained file.

![FishModeler: 2D segmentation on the left, live 3D model on the right](docs/screenshot.png)

---

## Install and run

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python main.py
```

`main.py` opens <http://127.0.0.1:8000> for you. Drop a photo anywhere on the
page, or use **Open photo…**.

Run it from the project's own virtualenv rather than whatever `python3` happens
to be — this tree sits under a parent directory that has a `.venv` of its own,
and a bare `python main.py` picks that one up and fails on `import fastapi`.
`source .venv/bin/activate` first if you prefer.

The first upload is slow (30–90 s): `rembg` downloads its ~176 MB u2net model to
`~/.u2net/` once, then caches it. Every upload after that takes a second or two.

Useful flags: `--port 8080`, `--host 0.0.0.0`, `--no-browser`, `--reload`.

### How long a fish takes

Measured on an M-series Mac, CPU-only, with a 922x571 photo:

| Step | Time |
|---|---|
| Upload to a finished model on screen | **2.3 s** |
| ↳ of which: rembg background removal | 830 ms |
| ↳ of which: segmentation (arc fit + cues) | 50–105 ms |
| Shape sliders (thickness, roundness, rings, …) | **0.2 ms** — re-lofts faster than the screen refreshes |
| Body smoothness slider (round trip to the server) | ~300 ms, including a deliberate 250 ms debounce |
| Download .glb | 133 ms with the texture bake, 49 ms without |

A pre-cut PNG that already has a transparent background skips rembg and halves
the upload step. Only the very first upload is slow, while rembg fetches its
model.

No JavaScript build step. three.js and earcut are vendored in
`frontend/js/vendor/`, so the app works offline.

### No photo handy?

```bash
python samples/make_sample_fish.py
```

writes three synthetic test fish into `samples/` — a transparent PNG, a
"photo" with a background (exercises the rembg path), and a messier one with a
second object in frame.

---

## What the pipeline does

**1. Cutout** (`backend/cutout.py`) — If the upload already has a transparent
background, that alpha is used as-is. Otherwise `rembg` produces one. The mask is
reduced to its largest connected component, interior holes are filled (so a
bright eye doesn't punch through the body profile), and the image is cropped to
the fish with a small margin. Fish colour is then inpainted into a band just
outside the silhouette: the body's top and bottom surfaces sample a thin strip
of pixels right at the edge, and in a concave notch — between two finlets, say —
that strip falls outside the mask, so without this the model gets black holes
punched through its back.

**2. Body vs. fins** (`backend/segmentation.py`) — Three things that only work
together, because no one of them survives the range of shapes a fish can be.

*The tail comes from the peduncle.* Body height falls to a waist behind the body
and flares again into the tail; that waist is the fork base and everything
behind it is the caudal fin. It is read off the raw silhouette and does not care
whether the tail is forked, rounded or lunate. The one subtlety: it is the first
local minimum *followed by a flare*, not the smallest height in the rear —
a deeply forked tail is at its narrowest at the extreme back, where only one
lobe tip remains.

*The body outline is a single arc*, anchored at the snout tip and the peduncle
and allowed exactly one peak, fitted by iteratively reweighted local-quadratic
regression. A shape constraint is what rescues a broad-based fin: outlier
rejection alone fails once a fin base runs along a third of the fish, because
then there is more "fin" than "body" in that edge and the fit simply follows the
fin. No single-peaked curve can bulge out over a dorsal fin and come back,
however wide its base. The peak is pinned to the front half of the fish, since a
peak is the one place a bump *is* allowed and a dorsal fin will take it
otherwise.

*Appearance says where the fin actually starts.* The arc is a prior, not an
answer. `backend/cues.py` scores every pixel on two cues: fin rays are fine
parallel striations with one consistent gradient direction, which a structure
tensor separates from the every-which-way gradients of scales; and fins are
usually less saturated than the flank. Geometry, texture and colour are then
weighed together per column — a big enough bulge is a fin even when it is
smooth, a shallow one is a fin when it is full of rays — and where the verdict
is "fin" the boundary walks further in to where the rays actually stop.

Morphological opening survives in one small job: cutting the hairline bridges
that would otherwise weld every fin along one edge into a single region.

**3. Body mesh** (`frontend/js/lib/`) — The fitted outline is resampled to *N*
rings. It is deliberately not smoothed again: it is already smooth, and another
pass would pull the surface in from the silhouette every fin base is anchored
to. Each ring is a superellipse whose half-height is the body height and whose
exponent is the **Roundness** slider (2 = ellipse, lower = flattened diamond,
higher = boxy), rounder at the head than at the tail.

Thickness along the body is asymmetric, because a fish is not a spindle: widest
across the shoulders about a third of the way back, carrying nearly that width
forward through the gills, pinching in only over the last of the snout, and
doing all its long tapering behind the peak. It is also only partly tied to how
deep the fish is at that point — tie it fully and the head can never be thick,
because a head is *short*, and the model comes out with a knife edge for a face.

**4. Fins** — Each fin outline is triangulated flat with earcut and placed on
the midline plane, which is where dorsal, anal and caudal fins belong. Fins
marked **paired** (pectoral, pelvic) are duplicated, pushed out to the body
surface at their base, and swung outward by the **Paired fin angle**.

The segmentation cuts a fin off exactly at the fitted outline, which is also
exactly where the lofted surface sits — so left alone the two meshes meet at a
shared edge and any shading or animation difference opens a visible crack. The
base is therefore pushed back into the body first, by *marching until the body
is genuinely that deep* rather than by a fixed nudge: a caudal fin meets the
body at the peduncle, the thinnest part of the fish, where a push measured as a
fraction of the local body height is about two pixels.

**5. Texture** — UVs are a planar side projection: every vertex's UV *is* its own
pixel position in the cutout, so both sides of the fish sample the same photo.
That smears the top and belly surfaces, so the optional **dorsal/belly blend**
fades those surfaces toward a flat colour sampled from the fish's own back and
belly edge. The live preview does this in the shader; export bakes the identical
function into the texture, so the .glb matches what you saw.

---

## Export conventions

The **Download .glb** button writes one binary glTF with the texture embedded.

| | |
|---|---|
| Up axis | **+Y** |
| Head points | **+Z** |
| Thickness axis | **X** (the fish is mirror-symmetric across X = 0) |
| Scale | the silhouette's length, fins included, is exactly **Fish length** units (default 1) |
| Origin | centre of the **body's** bounding box — not the whole silhouette, so the caudal fin hangs off the back |
| UVs | pixel coordinates, `flipY = false`, glTF's top-left origin |
| Units | whatever you decide 1 unit means. For metres, set Fish length to the real length (a 24 cm perch: `0.24`) |

Scene graph:

```
Fish                 (root node)
├── Body             material "FishBody" — opaque, front faces only
├── Fin_0            material "FishFin"  — doubleSided, alphaMode MASK, cutoff 0.5
├── Fin_1
├── Fin_2_L          paired fins get _L / _R suffixes
└── Fin_2_R
```

Fin ids match the numbers drawn on the 2D preview. Alpha is **masked, not
blended**, so fins sort correctly in an engine without per-object sorting.

Geometry ships in final world units — there are no node transforms to bake down.
The swim animation is preview-only and is never written to the file.

Verified with the Khronos glTF validator (0 errors, 0 warnings) and by loading
the result back through an independent `GLTFLoader`. The validator does note
that textures are non-power-of-two; every modern engine handles that, but Unity
users who want mipmaps may prefer to set the import setting to scale to POT.

---

## Publish to the library

**Publish to library** writes the finished fish straight into the shared folder
the dive game reads, so it can be in the game without a download-and-move. Fill
in species, length, swim speed and behaviour beside the export button and press
it. **Download .glb** is still there for every other engine.

One fish is a pair of files sharing a base name, the contract documented in
`../fish-library/README.md`:

```
skipjack-tuna.glb
skipjack-tuna.json   {"species": "Skipjack tuna", "length_cm": 80,
                      "swim_speed": 1.0, "behavior": "schooling"}
```

`behavior` is one of `schooling`, `solitary`, `bottom`, `skittish`,
`aggressive`. `length_cm`
is the real nose-to-tail length — the game scales the model to it, which is why
the .glb is always written at scale 1. The filename is a slug of the species
name, restricted to `[A-Za-z0-9._-]`; publishing over an existing name is fine
and the app says "Replaced" rather than "Published".

The library folder defaults to `../fish-library`, and is settable with
`--library PATH` or `FISH_LIBRARY`; the resolved path is printed at startup and
shown under the form.

The sidecar is written *before* the model, both via temp files and a rename. The
game enumerates `*.glb` and then looks for the matching `.json`, so a model that
landed first could be picked up by a rescan with no metadata and silently take
defaults.

---

## Controls

| Control | Effect |
|---|---|
| Head faces right | Mirrors the length axis. Default assumes the head is on the left |
| Body smoothness | How stiff the fitted body outline is. Raise it if a fin is being followed as body, lower it if body is being called fin (server round trip) |
| Thickness ratio | Body thickness as a fraction of its height |
| Roundness | Superellipse exponent of the cross-section |
| Head width | Thickness through the gills, as a fraction of the widest point |
| Max width at | Where along the body the widest cross-section sits |
| Tail taper | How sharply thickness narrows behind that point |
| Rings / Segments | Mesh resolution. Defaults give a ~1.9k-triangle body |
| Dorsal/belly blend | Fixes side-projection smear on the top and bottom surfaces. Baked on export |
| Base embed | How far each fin is buried in the body |
| Paired fin angle | How far pectoral/pelvic fins swing outward |
| Swim animation | Travelling sine wave, amplitude growing toward the tail. Preview only |
| Fish length | Units the finished fish spans along Z |
| Reset view | Re-frames the camera. It also re-frames itself whenever a slider changes the model's size materially |

### Fixing it by hand

Click any region in the 2D view and a menu appears on the spot: **fin**,
**paired**, **body** or **off**. The same buttons are in the sidebar list. Every
region the segmentation found stays listed, including the ones it assigned to
body itself (drawn dashed and dimmed), so the automatic call can be overridden in
either direction. **body** folds a region back into the body outline and re-lofts
around it, **fin** promotes one back out, **off** drops it from the model
entirely.

**Cut fin** is the fallback for a fin the silhouette cannot show — a pectoral
fin lying flat against the flank changes nothing about the outline. Click the
button, then click two points across the fish: everything outside the straight
line between them becomes a fin. Cuts are listed as dashed orange lines and
survive the smoothness slider; **Clear cuts** removes them.

**Merge selected** joins two or more regions into one fin — click their names in
the list to select them. The merged outline is a convex hull, so it spans the
gap between the pieces, but fins render with an alpha cutout and the transparent
part is discarded, so a split crescent tail merges back into the right shape.

---

## Code layout

```
main.py                     FastAPI app, static hosting, CLI entry point
backend/
  cutout.py                 decode, background removal, largest component, crop
  segmentation.py           peduncle, body arc, fin regions, manual cuts
  cues.py                   structure-tensor and colour evidence per pixel
  library.py                writing the .glb/.json pair into the shared folder
  pipeline.py               orchestration + PNG/JSON payloads
  errors.py                 user-facing error type
frontend/js/
  lib/                      pure, DOM-free: no three.js, no browser APIs
    mask.js                 point-in-polygon, polygon centroid
    outline.js              folds reassigned regions back into the body outline
    profile.js              outline -> the rings the loft needs
    superellipse.js         cross-section shape, normals, taper
    space.js                the single image-pixels -> world-units mapping
    bodyMesh.js             the loft: positions, uvs, indices
    finMesh.js              base embedding, earcut, paired-fin placement
    shade.js                dorsal/belly sampling and texture bake
  app/                      browser layer: three.js, canvas, DOM
  main.js                   wiring
```

The split is deliberate. `backend/` never imports FastAPI, and `frontend/js/lib/`
never imports three.js or touches the DOM — both halves already run headless.

### Toward batch mode

`backend.pipeline.analyze(image_bytes)` is already a pure function that returns
everything the frontend consumes, so a `folder of images -> folder of .glb`
script needs only two things on the Node side: a glTF writer fed by the typed
arrays out of `lib/bodyMesh.js` and `lib/finMesh.js`, and an image surface for
`lib/shade.js` to bake onto (`sharp` or `@napi-rs/canvas`). No geometry code
would need to change.

---

## Known limitations

- **A fin lying flat against the flank is invisible to every part of this.** A
  folded pectoral fin changes nothing about the outline, and the texture cue is
  only consulted near the edge, so it stays painted on rather than becoming
  geometry. This is what **Cut fin** is for.
- **The arc's peak is assumed to be in the front half of the fish.** That is
  true of everything tested and is what stops a dorsal fin from claiming the
  peak, but a fish that is genuinely deepest behind mid-body would have that
  region read as fin.
- **The texture cue needs resolution.** Fin rays have to actually resolve as
  striations; below roughly 600px of fish the structure tensor has nothing to
  work with and the split falls back to the geometric arc alone.
- **The peduncle cut assumes a tail that flares.** Forked and lunate tails give
  a clear waist at the fork base. A rounded or truncate tail has no such point,
  so the body simply runs to the end of the fish and no caudal fin is split off.
- **Fin placement is inferred, not understood.** Nothing knows a pectoral fin
  from a pelvic one; you mark paired fins yourself, and both get the same angle.
- **Fins are zero-thickness polygons.** Correct for a game asset, but they show
  no edge when viewed exactly side-on.
- **The snout and tail caps streak.** A planar projection has no pixels for
  surfaces facing along the length axis, so the end caps stretch the snout
  column across the cap.
- **Both flanks get the same texture**, mirrored — asymmetric markings, and the
  eye, appear identically on both sides.
- **The photo's lighting is baked in.** A photo lit from above ships with that
  highlight painted onto the model.
- **Anything not perpendicular to the camera distorts.** A fish photographed at
  an angle, with a curved body, or with fins folded, produces a mesh with that
  same distortion frozen in.
- Texture resolution is capped by a 1600 px working size, and the server keeps
  only the last 8 uploads in memory.

## What I'd do next

1. **Bake a dedicated texture atlas** instead of reusing the photo's pixel
   coordinates: unwrap the body into one chart, project the photo onto it, then
   inpaint the top, belly and end caps. That kills the smear, the cap streaking
   and the NPOT warning in one move.
2. **Let the user paint body/fin corrections** with a brush on the 2D view.
   Click-to-reassign and Cut fin cover whole regions and straight cuts; a brush
   would handle a curved fin base without adding a segmentation model.
3. **Detect the fin type** from position and shape (a fin below the centreline
   and forward of centre is almost always pectoral) and default the paired flag
   and its angle accordingly.
4. **Export a rigged spine** — a chain of bones down the length with automatic
   vertex weights — so the swim motion becomes an engine-side animation instead
   of a preview-only shader.
5. **Give fins real thickness** via a thin extrusion with a bevelled edge.
6. **Ship the batch CLI** described above.
