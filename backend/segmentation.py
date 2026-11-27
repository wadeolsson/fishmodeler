"""Split a fish mask into body and fins.

Three ideas working together, because no one of them survives contact with the
range of shapes a fish can be:

1. **The tail comes from the peduncle.** Body height falls to a minimum behind
   the body and rises again into the tail. That waist is the fork base, and
   everything behind it is the caudal fin. This is purely geometric and does not
   care whether the tail is forked, rounded or lunate.

2. **The body outline is a single arc**, anchored at the snout tip and at the
   peduncle and allowed exactly one peak. Pure outlier rejection fails when a fin
   base runs along a third of the fish — there is then more "fin" than "body" in
   the edge and the fit follows the fin. A shape constraint does not care about
   the proportions: a single-peaked curve cannot bulge out over a dorsal fin and
   come back, however wide its base.

3. **Appearance says where the fin actually starts.** The arc is only a prior;
   it lands somewhere in the neighbourhood of the join. Walking inward from it
   while the pixels still look like fin rays (see `cues.py`) snaps the boundary
   onto the real base, which is what rescues broad-based fins whose rays reach
   well inside any smooth body curve.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from . import cues
from .errors import FishModelerError

# Body curve
FIT_ITERATIONS = 6
FIT_TOLERANCE_FRAC = 0.014  # outward slack before a column is treated as fin
SIGMA_RANGE = (0.015, 0.12)  # smoothness slider, as a fraction of fish length
PEAK_WINDOW = 0.5  # the body's deepest point is in its front half

# Caudal peduncle
PEDUNCLE_SEARCH = 0.35  # the waist is looked for in this much of the rear
PEDUNCLE_MARGIN = 0.012  # body carries on this far past the waist, x fish length
PEDUNCLE_FLARE = 0.15  # the tail must widen this much past the waist to count

# Appearance-driven boundary
CUE_TEXTURE_WEIGHT = 0.75
CUE_COLOUR_WEIGHT = 0.25
CUE_CORE_PERCENTILE = 92  # the bar a pixel must clear to beat this fish's own flank
CUE_THRESHOLD_RANGE = (0.18, 0.62)
CUE_MAX_WALK = 0.42  # never eat more than this fraction of the local body height
CUE_RUN = 3  # pixels of "not fin" needed to stop the walk
GEOM_WEIGHT = 0.55  # a bulge is a fin even when smooth...
RAY_WEIGHT = 0.45  # ...and rays make a fin of a shallow one
RAY_TARGET = 0.3  # this fraction of the gap reading as rays scores full marks
BIG_GAP_FRAC = 0.06  # a gap this deep, x fish height, is a fin on shape alone
FIN_EVIDENCE = 0.5

# Fins
SNOUT_MERGE_FRAC = 0.12  # regions entirely inside this front fraction become body
SNOUT_TOUCH_FRAC = 0.03  # regions reaching this close to the snout become body
MIN_FIN_AREA_FRAC = 0.0015
BRIDGE_FRAC = 0.03  # hairline links between fins, as a fraction of fish height
MAX_FINS = 24
CONTOUR_EPS_FRAC = 0.004


@dataclass
class Fin:
    id: int
    contour: list[list[int]]
    area: int
    centroid: list[float]
    bbox: list[int]
    base: list[float]
    inward: list[float]
    base_height: float
    span: list[int]
    suggested_role: str
    reason: str


@dataclass
class Segmentation:
    outline: dict
    fins: list[Fin]
    body_end_x: int
    sigma_px: float
    warnings: list[str] = field(default_factory=list)


def segment(
    mask: np.ndarray,
    rgb: np.ndarray,
    smoothness: float,
    cuts: list[list[float]] | None = None,
) -> Segmentation:
    warnings: list[str] = []

    x0, x1, raw_top, raw_bottom = column_edges(mask)
    length = x1 - x0 + 1
    fish_height = float(np.max(raw_bottom - raw_top))
    if length < 8:
        raise FishModelerError(
            "The fish is too short to model.", "Use a photo where the fish spans more pixels."
        )

    frac = SIGMA_RANGE[0] + (SIGMA_RANGE[1] - SIGMA_RANGE[0]) * _clamp01(smoothness)
    sigma = max(2.0, frac * length)
    tolerance = max(2.5, FIT_TOLERANCE_FRAC * fish_height)

    body_end = _find_peduncle(raw_bottom - raw_top, sigma, length)
    top = raw_top[: body_end + 1]
    bottom = raw_bottom[: body_end + 1]

    top_fit = _fit_convex_edge(top, +1, sigma, tolerance)
    bottom_fit = _fit_convex_edge(bottom, -1, sigma, tolerance)

    top_fit, bottom_fit = _snap_to_texture(
        rgb, mask, x0, top_fit, bottom_fit, top, bottom, fish_height, sigma
    )

    collapsed = bottom_fit - top_fit < 1.0
    if collapsed.any():
        mid = (top + bottom) / 2
        top_fit[collapsed] = mid[collapsed] - 0.5
        bottom_fit[collapsed] = mid[collapsed] + 0.5

    body_mask = _rasterize_body(mask, x0, top_fit, bottom_fit, body_end)
    for cut in cuts or []:
        body_mask = _apply_cut(body_mask, cut)

    fish_area = int((mask > 0).sum())
    if int((body_mask > 0).sum()) < fish_area * 0.15:
        warnings.append(
            "The fitted body covers less than a sixth of the fish. "
            "Raise the body smoothness slider."
        )

    fins = _extract_fins(
        mask, body_mask, x0, x1, top_fit, bottom_fit, fish_area, fish_height
    )
    if not fins:
        warnings.append(
            "No fins were separated. Lower the body smoothness slider so the body "
            "outline hugs the fish more tightly."
        )

    outline = {
        "x0": int(x0),
        "x1": int(x1),
        "top": [round(float(v), 2) for v in top_fit],
        "bottom": [round(float(v), 2) for v in bottom_fit],
    }
    return Segmentation(outline, fins, int(x0 + body_end), float(sigma), warnings)


def column_edges(mask: np.ndarray) -> tuple[int, int, np.ndarray, np.ndarray]:
    """Top and bottom edge of the mask for every column it occupies."""
    filled = mask > 0
    cols = np.nonzero(filled.any(axis=0))[0]
    if not cols.size:
        raise FishModelerError("No fish found in that image.", "The cutout came back empty.")
    x0, x1 = int(cols[0]), int(cols[-1])
    sub = filled[:, x0 : x1 + 1]

    top = np.argmax(sub, axis=0).astype(np.float64)
    bottom = (sub.shape[0] - 1 - np.argmax(sub[::-1], axis=0)).astype(np.float64) + 1.0

    empty = ~sub.any(axis=0)
    if empty.any():
        idx = np.arange(sub.shape[1])
        good = ~empty
        top[empty] = np.interp(idx[empty], idx[good], top[good])
        bottom[empty] = np.interp(idx[empty], idx[good], bottom[good])
    return x0, x1, top, bottom


# ------------------------------------------------------------------- the tail

def _find_peduncle(raw_height: np.ndarray, sigma: float, length: int) -> int:
    """The waist between the body and the tail.

    The *first* local minimum that is followed by a flare, not the smallest
    height in the rear. On a deeply forked tail the outermost columns hold only
    the tip of one lobe, so the silhouette is at its narrowest at the very back
    of the fish and a plain minimum lands there instead of at the fork.
    """
    height = _smooth(raw_height, max(2.0, sigma * 0.5))
    n = len(height)
    start = max(int(np.argmax(height)) + 1, int((1.0 - PEDUNCLE_SEARCH) * n))
    if start >= n - 3:
        return n - 1

    margin = int(round(PEDUNCLE_MARGIN * length))
    for i in range(start, n - 2):
        if height[i] > height[i - 1] or height[i] >= height[i + 1]:
            continue
        if float(height[i + 1 :].max()) >= height[i] * (1.0 + PEDUNCLE_FLARE):
            return min(n - 1, i + margin)

    # Nothing flares: a rounded or truncate tail, or a fish cut off at the edge.
    waist = start + int(np.argmin(height[start:]))
    return min(n - 1, waist + margin)


# ------------------------------------------------------------- the body curve

def _clamp01(v: float) -> float:
    return min(1.0, max(0.0, float(v)))


def _gaussian(sigma: float) -> np.ndarray:
    radius = max(1, int(round(2.5 * sigma)))
    t = np.arange(-radius, radius + 1, dtype=np.float64)
    k = np.exp(-0.5 * (t / sigma) ** 2)
    return k / k.sum()


def _smooth(values: np.ndarray, sigma: float) -> np.ndarray:
    kernel = _gaussian(sigma)
    num = np.convolve(values, kernel, mode="same")
    den = np.convolve(np.ones_like(values), kernel, mode="same")
    return num / np.maximum(den, 1e-9)


def _local_quadratic(values: np.ndarray, weights: np.ndarray, kernel: np.ndarray) -> np.ndarray:
    """Weighted local quadratic regression, evaluated at every sample."""
    offsets = np.arange(len(kernel)) - (len(kernel) - 1) / 2.0
    d = -offsets  # convolution flips the kernel
    kd = [kernel * d**p for p in range(5)]

    wv = weights * values
    m0, m1, m2, m3, m4 = (np.convolve(weights, k, mode="same") for k in kd)
    b0, b1, b2 = (np.convolve(wv, k, mode="same") for k in kd[:3])

    # Only the constant term is wanted, so Cramer's rule beats solving, and
    # stays vectorised across every position at once.
    c0 = m2 * m4 - m3 * m3
    det = m0 * c0 - m1 * (m1 * m4 - m3 * m2) + m2 * (m1 * m3 - m2 * m2)
    num = b0 * c0 - m1 * (b1 * m4 - m3 * b2) + m2 * (b1 * m3 - m2 * b2)

    ok = np.abs(det) > 1e-9 * np.maximum(np.abs(m0 * c0), 1e-12)
    fallback = np.where(m0 > 1e-9, b0 / np.maximum(m0, 1e-9), values)
    return np.where(ok, num / np.where(ok, det, 1.0), fallback)


def _isotonic(values: np.ndarray, weights: np.ndarray) -> np.ndarray:
    """Pool adjacent violators: nearest non-decreasing sequence."""
    v_stack: list[float] = []
    w_stack: list[float] = []
    n_stack: list[int] = []
    for value, weight in zip(values, weights):
        v, w, count = float(value), float(weight) + 1e-9, 1
        while v_stack and v_stack[-1] > v:
            pv, pw, pc = v_stack.pop(), w_stack.pop(), n_stack.pop()
            v = (pv * pw + v * w) / (pw + w)
            w += pw
            count += pc
        v_stack.append(v)
        w_stack.append(w)
        n_stack.append(count)

    out = np.empty(len(values))
    at = 0
    for v, count in zip(v_stack, n_stack):
        out[at : at + count] = v
        at += count
    return out


def _single_arc(values: np.ndarray, weights: np.ndarray, sigma: float) -> np.ndarray:
    """Nearest single-peaked curve through `values`: down to one turning point,
    then up, with no local bumps on the way.

    This is unimodality, not convexity. Convexity — non-decreasing slopes — is
    the tighter reading of "one peak, no inflections", and it does reject fins,
    but it also rejects real fish. A back that climbs steeply from the snout,
    crests, drops away behind the dorsal fin and then flattens toward the
    peduncle has an inflection in that flattening, and forcing it out drags the
    curve 25 to 45 pixels inside the silhouette along the whole animal, which
    then reads as fin from end to end.

    Unimodality keeps what the constraint was for — a fin part way along the
    body is a local bump, and no single-peaked curve can follow one — without
    dictating how the body may curve between its ends.
    """
    n = len(values)
    if n < 3:
        return values.copy()

    # Where the turning point goes decides everything: put it inside a dorsal fin
    # and unimodality happily lets the curve climb that fin, since a peak is the
    # one place a bump is allowed. Two things keep it honest — heavy smoothing,
    # so a fin cannot out-vote the body it sits on, and the anatomical fact that
    # a fish is deepest in its front half.
    window = max(2, int(n * PEAK_WINDOW))
    peak = int(np.argmin(_smooth(values, max(2.0, sigma * 2.5))[:window]))
    peak = min(max(peak, 1), n - 2)

    out = np.empty(n)
    left = slice(0, peak + 1)
    out[left] = _isotonic(values[left][::-1], weights[left][::-1])[::-1]
    right = slice(peak, n)
    out[right] = _isotonic(values[right], weights[right])
    return out


def _fit_convex_edge(values: np.ndarray, sign: int, sigma: float, tolerance: float) -> np.ndarray:
    """A single convex arc along one edge of the body.

    Everything is done in a space where the body arc is convex and fins are
    downward dips, which makes the two edges the same problem: for the top edge
    that is the edge itself (it dips toward the top of the image at a fin), and
    for the bottom edge it is its negation.
    """
    v = values.astype(np.float64) if sign > 0 else -values.astype(np.float64)

    kernel = _gaussian(sigma)
    weights = np.ones_like(v)
    fit = _single_arc(_local_quadratic(v, weights, kernel), weights, sigma)

    for _ in range(FIT_ITERATIONS):
        # A fin pushes the edge below the curve; how far decides the weight.
        excess = np.maximum(0.0, fit - v) / tolerance
        weights = np.exp(-excess * excess)
        fit = _single_arc(_local_quadratic(v, weights, kernel), weights, sigma)

    # The body may never poke outside the silhouette. At a fin column the edge
    # sits below the curve and this does nothing; in a genuine hollow it pulls
    # the curve back in.
    fit = np.maximum(fit, v)
    fit[0] = v[0]
    fit[-1] = v[-1]
    return fit if sign > 0 else -fit


# --------------------------------------------------- appearance-driven snapping

def _snap_to_texture(
    rgb: np.ndarray,
    mask: np.ndarray,
    x0: int,
    top_fit: np.ndarray,
    bottom_fit: np.ndarray,
    raw_top: np.ndarray,
    raw_bottom: np.ndarray,
    fish_height: float,
    sigma: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Walk each edge inward while the pixels still look like fin."""
    core = cues.core_mask(mask, x0, top_fit, bottom_fit)
    texture = cues.striation(rgb, mask, fish_height)
    pale = cues.paleness(rgb, core)
    score = np.clip(CUE_TEXTURE_WEIGHT * texture + CUE_COLOUR_WEIGHT * pale, 0.0, 1.0)

    # The bar is set by this fish's own flank rather than by a fixed number.
    # A killifish's scale rows are genuinely striated, so an absolute threshold
    # reads half its body as fin; what matters is being *more* striated than the
    # body already is.
    threshold = CUE_THRESHOLD_RANGE[0]
    if core.any():
        threshold = float(np.percentile(score[core], CUE_CORE_PERCENTILE))
    threshold = float(np.clip(threshold, *CUE_THRESHOLD_RANGE))

    height, width = mask.shape
    columns = len(top_fit)
    new_top = top_fit.copy()
    new_bottom = bottom_fit.copy()
    tolerance = max(2.0, FIT_TOLERANCE_FRAC * fish_height)
    big_gap = max(4.0, BIG_GAP_FRAC * fish_height)

    for i in range(columns):
        x = x0 + i
        if x < 0 or x >= width:
            continue
        local = bottom_fit[i] - top_fit[i]
        if local < 4:
            continue
        cap = int(local * CUE_MAX_WALK)
        column = score[:, x]

        new_top[i] = _resolve(
            column, raw_top[i], top_fit[i], +1, cap, height, threshold, tolerance, big_gap
        )
        new_bottom[i] = _resolve(
            column, raw_bottom[i], bottom_fit[i], -1, cap, height, threshold, tolerance, big_gap
        )

    # Fin bases are continuous along the fish, so a column that disagrees with
    # its neighbours is noise, not anatomy. Light smoothing only: the boundary
    # is no longer required to be a single arc, because where there is no fin it
    # follows the silhouette, and a real fish is not convex everywhere.
    window = max(2.0, sigma * 0.2)
    new_top = _smooth(new_top, window)
    new_bottom = _smooth(new_bottom, window)

    new_top = np.clip(new_top, raw_top, bottom_fit - 2)
    new_bottom = np.clip(new_bottom, new_top + 1, raw_bottom)
    return new_top, new_bottom


def _resolve(
    column: np.ndarray,
    raw: float,
    fit: float,
    step: int,
    cap: int,
    height: int,
    threshold: float,
    tolerance: float,
    big_gap: float,
) -> float:
    """Decide where the body actually ends in one column.

    The arc is a prior, not an answer. Three outcomes:
      - the silhouette is already on the arc, so there is no fin here;
      - the silhouette stands off the arc but nothing about the gap says fin, so
        it is body that the arc merely undercut — take the silhouette;
      - the gap is fin, so keep the arc and walk further in to find where the
        rays actually stop.

    Without the middle case a smooth arc leaves a hairline of false "fin" down
    the whole length of any fish whose back or belly is straighter than an arc,
    and that hairline welds every fin on that side into one region.

    Geometry and appearance are weighed together rather than gated one behind
    the other: a big enough bulge is a fin even if it is smooth, and a shallow
    one is a fin if it is full of rays.
    """
    gap = (fit - raw) * step
    if gap <= tolerance:
        return raw

    lo = int(round(min(raw, fit)))
    hi = int(round(max(raw, fit)))
    strip = column[max(0, lo) : min(height, hi)]
    rays = float((strip >= threshold).mean()) if strip.size else 0.0

    evidence = GEOM_WEIGHT * min(1.0, gap / big_gap) + RAY_WEIGHT * min(1.0, rays / RAY_TARGET)
    if evidence < FIN_EVIDENCE:
        return raw

    return fit + step * _walk(column, int(round(fit)), step, cap, height, threshold)


def _walk(
    column: np.ndarray, start: int, step: int, cap: int, height: int, threshold: float
) -> float:
    """How far the fin-looking texture continues inward from `start`."""
    if cap <= 0:
        return 0.0
    misses = 0
    last_hit = 0
    for d in range(cap):
        y = start + step * d
        if y < 0 or y >= height:
            break
        if column[y] >= threshold:
            misses = 0
            last_hit = d + 1
        else:
            misses += 1
            if misses >= CUE_RUN:
                break
    return float(last_hit)


# ------------------------------------------------------------------ body mask

def _rasterize_body(
    mask: np.ndarray, x0: int, top_fit: np.ndarray, bottom_fit: np.ndarray, body_end: int
) -> np.ndarray:
    body = np.zeros_like(mask)
    rows = np.arange(mask.shape[0])[:, None]
    inside = (rows >= np.floor(top_fit[None, :])) & (rows < np.ceil(bottom_fit[None, :]))
    body[:, x0 : x0 + body_end + 1] = np.where(inside, 255, 0)
    return cv2.bitwise_and(body, mask)


def _apply_cut(body: np.ndarray, cut: list[float]) -> np.ndarray:
    """Chop the body along a line the user drew; the far side becomes fin."""
    x1, y1, x2, y2 = (float(v) for v in cut[:4])
    dx, dy = x2 - x1, y2 - y1
    if abs(dx) < 1e-6 and abs(dy) < 1e-6:
        return body

    ys, xs = np.nonzero(body)
    if not xs.size:
        return body
    # Which side of the line the bulk of the body is on; the other side is cut.
    side = (xs - x1) * dy - (ys - y1) * dx
    keep_positive = float(side.sum()) >= 0

    rows, cols = np.indices(body.shape)
    field = (cols - x1) * dy - (rows - y1) * dx
    keep = field >= 0 if keep_positive else field <= 0
    return np.where(keep, body, 0).astype(np.uint8)


# ----------------------------------------------------------------------- fins

def _simplify(contour: np.ndarray) -> list[list[int]]:
    eps = max(1.0, CONTOUR_EPS_FRAC * cv2.arcLength(contour, True))
    approx = cv2.approxPolyDP(contour, eps, True).reshape(-1, 2)
    if len(approx) < 3:
        approx = contour.reshape(-1, 2)
    if cv2.contourArea(approx.astype(np.int32)) < 0:
        approx = approx[::-1]
    return approx.astype(int).tolist()


def _split_fin_field(fin_field: np.ndarray, fish_height: float):
    """Label the fin regions, cutting the hairline bridges between them first.

    The fitted arc rarely sits exactly on the silhouette, so a one- or two-pixel
    sliver of "fin" tends to run the whole length of the fish just outside it.
    That sliver welds every fin along one edge into a single component — on a
    killifish the pectoral, pelvic and anal fins arrive as one blob reaching the
    snout, which then trips the snout rule and demotes the lot to body.

    An opening is the right tool for this one job (a bridge really is just thin),
    so it survives here as a weak signal rather than as the primary split. The
    opened regions are only seeds; each is then grown back out to fill its own
    fin, so nothing is lost to the erosion.
    """
    bridge = max(3, int(round(BRIDGE_FRAC * fish_height)))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (bridge, bridge))
    seeds = cv2.morphologyEx(fin_field, cv2.MORPH_OPEN, kernel)
    if not seeds.any():
        return cv2.connectedComponentsWithStats((fin_field > 0).astype(np.uint8), 8)

    count, labels = cv2.connectedComponents((seeds > 0).astype(np.uint8), 8)
    labels = labels.astype(np.int32)
    target = fin_field > 0
    # Only far enough to undo the erosion. Growing further would let a fin creep
    # back along the very sliver the opening was there to cut, and swallow its
    # neighbours again.
    grow = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    for _ in range(max(1, bridge // 2 + 1)):
        missing = target & (labels == 0)
        if not missing.any():
            break
        spread = cv2.dilate(labels.astype(np.uint16), grow).astype(np.int32)
        take = missing & (spread > 0)
        labels[take] = spread[take]
    # Whatever the opening cut away and the growth did not reach is a sliver a
    # pixel or two thick between the fitted arc and the silhouette. It belongs
    # to no fin, and at that size it belongs in no mesh either.
    labels[~target] = 0

    # Recompute the stats that connectedComponentsWithStats would have given.
    stats = np.zeros((count, 5), dtype=np.int32)
    centroids = np.zeros((count, 2), dtype=np.float64)
    for label in range(1, count):
        ys, xs = np.nonzero(labels == label)
        if not xs.size:
            continue
        stats[label] = [
            xs.min(), ys.min(), np.ptp(xs) + 1, np.ptp(ys) + 1, xs.size
        ]
        centroids[label] = [xs.mean(), ys.mean()]
    return count, labels, stats, centroids


def _extract_fins(
    mask: np.ndarray,
    body: np.ndarray,
    x0: int,
    x1: int,
    top_fit: np.ndarray,
    bottom_fit: np.ndarray,
    fish_area: int,
    fish_height: float,
) -> list[Fin]:
    fin_field = cv2.bitwise_and(mask, cv2.bitwise_not(body))
    count, labels, stats, centroids = _split_fin_field(fin_field, fish_height)
    if count <= 1:
        return []

    length = x1 - x0 + 1
    snout_limit = x0 + SNOUT_MERGE_FRAC * length
    snout_touch = x0 + SNOUT_TOUCH_FRAC * length
    body_edge = cv2.dilate(body, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))

    ranked = sorted(((int(stats[i, cv2.CC_STAT_AREA]), i) for i in range(1, count)), reverse=True)

    fins: list[Fin] = []
    for area, label in ranked[:MAX_FINS]:
        piece = np.where(labels == label, 255, 0).astype(np.uint8)
        contours, _ = cv2.findContours(piece, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not contours:
            continue
        outer = max(contours, key=cv2.contourArea)
        if len(outer) < 3 or cv2.contourArea(outer) < 1:
            continue

        bx, by, bw, bh = (int(v) for v in stats[label, :4])
        cx, cy = float(centroids[label][0]), float(centroids[label][1])

        contact = cv2.bitwise_and(piece, body_edge)
        if contact.any():
            ys, xs = np.nonzero(contact)
            base = [float(xs.mean()), float(ys.mean())]
        else:
            base = [cx, cy]

        role, reason = "fin", ""
        if area < fish_area * MIN_FIN_AREA_FRAC:
            role, reason = "body", "tiny"
        elif bx + bw <= snout_limit:
            role, reason = "body", "front"
        elif bx <= snout_touch:
            role, reason = "body", "snout"

        dx, dy = base[0] - cx, base[1] - cy
        norm = float(np.hypot(dx, dy))
        inward = [dx / norm, dy / norm] if norm > 1e-3 else [0.0, 0.0]

        col = int(min(max(base[0] - x0, 0), len(top_fit) - 1))
        fins.append(
            Fin(
                id=len(fins),
                contour=_simplify(outer),
                area=area,
                centroid=[cx, cy],
                bbox=[bx, by, bw, bh],
                base=base,
                inward=inward,
                base_height=float(bottom_fit[col] - top_fit[col]),
                span=[bx, bx + bw],
                suggested_role=role,
                reason=reason,
            )
        )
    return fins
