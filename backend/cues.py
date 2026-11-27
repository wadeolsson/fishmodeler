"""Per-pixel evidence for "is this fin or is this body".

Two appearance cues, both computed over the whole cutout and then sampled near
the body's edge:

*Texture.* Fin rays are fine parallel striations with one consistent gradient
direction. Scaled body is a repeating lattice whose gradients point every which
way. A structure tensor separates those cleanly — but it would also flag a
fish's lateral stripes, which are just as oriented. What distinguishes them is
*which* direction: fin rays run across the body, so their gradients lie along
the body's long axis, while stripes run along the body and their gradients lie
across it. The score keeps the former and rejects the latter.

*Colour.* Fins are usually paler and less saturated than the flank, so a pixel
is scored on how far its saturation falls below the body's own median.
"""

from __future__ import annotations

import cv2
import numpy as np

TENSOR_SIGMA_FRAC = 0.018  # structure tensor window, x fish height
ENERGY_PERCENTILE = 85
CORE_BAND = 0.3  # central fraction of the body used as the "definitely body" sample


def _odd(value: int) -> int:
    value = max(3, int(value))
    return value if value % 2 else value + 1


def striation(rgb: np.ndarray, mask: np.ndarray, fish_height: float) -> np.ndarray:
    """0..1 per pixel: how much this looks like fin rays rather than scales."""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)

    k = _odd(round(TENSOR_SIGMA_FRAC * fish_height))
    jxx = cv2.GaussianBlur(gx * gx, (k, k), 0)
    jxy = cv2.GaussianBlur(gx * gy, (k, k), 0)
    jyy = cv2.GaussianBlur(gy * gy, (k, k), 0)

    trace = jxx + jyy
    disc = np.sqrt((jxx - jyy) ** 2 + 4.0 * jxy**2)

    # How one-directional the local texture is: 1 for a clean set of parallel
    # lines, 0 for an isotropic pattern.
    coherence = disc / (trace + 1e-8)

    # cos^2 of the dominant gradient angle, written without a trig call.
    # 1 when gradients point along the body's long axis (rays running across it),
    # 0 when they point across it (stripes running along it).
    along = 0.5 * (1.0 + (jxx - jyy) / (disc + 1e-8))

    inside = mask > 0
    if not inside.any():
        return np.zeros_like(gray)
    reference = np.percentile(trace[inside], ENERGY_PERCENTILE)
    energy = np.clip(trace / (reference + 1e-8), 0.0, 1.0)

    return np.clip(coherence * along * energy, 0.0, 1.0).astype(np.float32)


def paleness(rgb: np.ndarray, core: np.ndarray) -> np.ndarray:
    """0..1 per pixel: how much less saturated than the body's core this is."""
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    sat = hsv[:, :, 1].astype(np.float32) / 255.0
    if not core.any():
        return np.zeros_like(sat)
    reference = float(np.median(sat[core]))
    if reference < 0.02:
        return np.zeros_like(sat)
    return np.clip((reference - sat) / reference, 0.0, 1.0).astype(np.float32)


def core_mask(
    mask: np.ndarray, x0: int, top: np.ndarray, bottom: np.ndarray
) -> np.ndarray:
    """The middle band of the fitted body — pixels no cue should doubt."""
    core = np.zeros_like(mask, dtype=bool)
    center = (top + bottom) / 2.0
    half = (bottom - top) * CORE_BAND / 2.0
    rows = np.arange(mask.shape[0])[:, None]
    lo = (center - half)[None, :]
    hi = (center + half)[None, :]
    span = slice(x0, x0 + len(top))
    core[:, span] = (rows >= lo) & (rows <= hi)
    return core & (mask > 0)
