"""Image -> clean RGBA fish cutout + binary mask.

Pure functions over numpy arrays so the same code path serves the web app and a
headless batch run.
"""

from __future__ import annotations

import io
from dataclasses import dataclass

import cv2
import numpy as np
from PIL import Image

from .errors import FishModelerError

MIN_INPUT_DIM = 64
MAX_WORKING_DIM = 1600
MIN_FISH_AREA_FRAC = 0.002
CROP_PAD_PX = 4
MOUTH_REGION_FRAC = 0.18  # front of the fish where the jaw gap is closed
MOUTH_KERNEL_FRAC = 0.10  # closing kernel, x fish height
BLEED_FRAC = 0.012  # how far fish colour is painted past the silhouette

_rembg_session = None


@dataclass
class Cutout:
    rgba: np.ndarray  # (H, W, 4) uint8, cropped to the fish
    mask: np.ndarray  # (H, W) uint8, 0 or 255
    source_had_alpha: bool
    extra_components: int
    resized_from: tuple[int, int] | None


def decode_image(data: bytes) -> np.ndarray:
    try:
        pil = Image.open(io.BytesIO(data))
        pil.load()
    except Exception as exc:
        raise FishModelerError(
            "That file could not be read as an image.",
            "Upload a JPG or PNG.",
        ) from exc

    if pil.mode not in ("RGBA", "RGB", "LA", "L", "P"):
        pil = pil.convert("RGBA")
    if pil.mode == "P":
        pil = pil.convert("RGBA" if "transparency" in pil.info else "RGB")
    if pil.mode in ("L", "LA"):
        pil = pil.convert("RGBA" if pil.mode == "LA" else "RGB")
    if pil.mode == "RGB":
        pil = pil.convert("RGBA")

    rgba = np.array(pil, dtype=np.uint8)
    h, w = rgba.shape[:2]
    if w < MIN_INPUT_DIM or h < MIN_INPUT_DIM:
        raise FishModelerError(
            f"Image is too small ({w}x{h}).",
            f"Use an image at least {MIN_INPUT_DIM}x{MIN_INPUT_DIM} pixels; "
            "1000px wide or more gives a usable texture.",
        )
    return rgba


def downscale_for_work(rgba: np.ndarray) -> tuple[np.ndarray, tuple[int, int] | None]:
    h, w = rgba.shape[:2]
    longest = max(h, w)
    if longest <= MAX_WORKING_DIM:
        return rgba, None
    scale = MAX_WORKING_DIM / longest
    out = cv2.resize(
        rgba, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA
    )
    return out, (w, h)


def has_usable_alpha(rgba: np.ndarray) -> bool:
    alpha = rgba[:, :, 3]
    transparent_frac = float((alpha < 16).mean())
    return transparent_frac > 0.02


def _get_rembg_session():
    global _rembg_session
    if _rembg_session is None:
        try:
            from rembg import new_session
        except ImportError as exc:  # pragma: no cover
            raise FishModelerError(
                "rembg is not installed.",
                "Run: pip install -r requirements.txt",
            ) from exc
        _rembg_session = new_session("u2net")
    return _rembg_session


def remove_background(rgba: np.ndarray) -> np.ndarray:
    """Return an alpha channel produced by rembg."""
    from rembg import remove

    rgb = Image.fromarray(rgba[:, :, :3])
    try:
        cut = remove(rgb, session=_get_rembg_session())
    except Exception as exc:  # network failure on first-run model download, etc.
        raise FishModelerError(
            "Background removal failed.",
            "rembg downloads its u2net model on first use; check the connection "
            "and try again, or upload a PNG that already has a transparent background.",
        ) from exc
    return np.array(cut.convert("RGBA"), dtype=np.uint8)[:, :, 3]


def clean_mask(alpha: np.ndarray) -> np.ndarray:
    mask = (alpha > 127).astype(np.uint8) * 255
    # Close pinholes (eye highlights, specular spots) without eating thin fins.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    return mask


def largest_component(mask: np.ndarray) -> tuple[np.ndarray, int]:
    """Keep only the biggest blob. Also report how many other blobs were sizeable."""
    count, labels, stats, _ = cv2.connectedComponentsWithStats((mask > 0).astype(np.uint8), 8)
    if count <= 1:
        raise FishModelerError(
            "No fish found in that image.",
            "The background removal returned an empty cutout. Try a photo with the "
            "fish clearly separated from the background, or upload a PNG cutout.",
        )
    areas = stats[1:, cv2.CC_STAT_AREA]
    biggest = int(np.argmax(areas)) + 1
    biggest_area = int(areas.max())

    total_px = mask.shape[0] * mask.shape[1]
    if biggest_area < total_px * MIN_FISH_AREA_FRAC:
        raise FishModelerError(
            "No fish found in that image.",
            "The largest object found covers less than 0.2% of the frame. "
            "Crop closer to the fish and try again.",
        )

    extra = int(np.sum(areas >= biggest_area * 0.25)) - 1
    out = np.where(labels == biggest, 255, 0).astype(np.uint8)
    # Fill interior holes so the body profile is not punctured by a bright eye.
    filled = out.copy()
    flood = np.zeros((out.shape[0] + 2, out.shape[1] + 2), np.uint8)
    cv2.floodFill(filled, flood, (0, 0), 255)
    out = out | cv2.bitwise_not(filled)
    return out, extra


def close_mouth(mask: np.ndarray) -> np.ndarray:
    """Close the jaw gap so the snout reads as one solid shape.

    Only the front of the fish is touched: a closing large enough to bridge an
    open mouth would otherwise fill the notch of a forked tail as well.
    """
    xs = np.nonzero(mask.any(axis=0))[0]
    ys = np.nonzero(mask.any(axis=1))[0]
    if not xs.size or not ys.size:
        return mask
    x0, x1 = int(xs[0]), int(xs[-1])
    height = int(ys[-1] - ys[0] + 1)

    k = max(3, int(round(MOUTH_KERNEL_FRAC * height)))
    if k % 2 == 0:
        k += 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    closed = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)

    out = mask.copy()
    front = x0 + max(1, int(round(MOUTH_REGION_FRAC * (x1 - x0 + 1))))
    out[:, x0:front] = closed[:, x0:front]
    return out


def crop_to_mask(rgba: np.ndarray, mask: np.ndarray, *extras: np.ndarray) -> tuple:
    ys, xs = np.nonzero(mask)
    y0 = max(0, int(ys.min()) - CROP_PAD_PX)
    y1 = min(mask.shape[0], int(ys.max()) + 1 + CROP_PAD_PX)
    x0 = max(0, int(xs.min()) - CROP_PAD_PX)
    x1 = min(mask.shape[1], int(xs.max()) + 1 + CROP_PAD_PX)
    crop = (rgba, mask, *extras)
    return tuple(a[y0:y1, x0:x1].copy() for a in crop)


def make_cutout(data: bytes) -> Cutout:
    rgba = decode_image(data)
    rgba, resized_from = downscale_for_work(rgba)

    source_had_alpha = has_usable_alpha(rgba)
    alpha = rgba[:, :, 3] if source_had_alpha else remove_background(rgba)

    mask = clean_mask(alpha)
    mask, extra = largest_component(mask)
    # Done here rather than in segmentation so the alpha, the colour bleed and
    # the fitted outline all agree about where the snout is.
    closed = close_mouth(mask)
    added = cv2.bitwise_and(closed, cv2.bitwise_not(mask))
    mask = closed

    rgba = rgba.copy()
    rgba[:, :, 3] = mask

    rgba, mask, added = crop_to_mask(rgba, mask, added)
    if min(rgba.shape[:2]) < 16:
        raise FishModelerError(
            "The detected fish is too small to model.",
            "It came out under 16px in one dimension. Use a larger or tighter photo.",
        )

    rgba[:, :, :3] = _fill_outside(rgba[:, :, :3], mask, added)
    return Cutout(rgba, mask, source_had_alpha, extra, resized_from)


def _fill_outside(rgb: np.ndarray, mask: np.ndarray, added: np.ndarray) -> np.ndarray:
    """Paint fish colour into everything the model might sample but the cutout
    does not cover.

    Two places need it. The filled jaw gap is inside the silhouette but still
    shows whatever was behind the fish. And the body's top and bottom surfaces
    sample a thin band of pixels right at the silhouette edge, which in a
    concave notch — between two finlets, say — lies *outside* the mask; without
    this they sample transparent black and the model gets holes in it.
    """
    band = max(3, int(round(BLEED_FRAC * max(mask.shape))))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (band * 2 + 1,) * 2)
    unknown = cv2.bitwise_and(cv2.dilate(mask, kernel), cv2.bitwise_not(mask))
    unknown = cv2.bitwise_or(unknown, added)
    if not unknown.any():
        return rgb
    return cv2.inpaint(rgb, unknown, 5, cv2.INPAINT_TELEA)
