"""Glue between the image modules and whatever is calling them (API or batch)."""

from __future__ import annotations

import base64
import io
import time
import uuid
from dataclasses import asdict

import numpy as np
from PIL import Image

from .cutout import Cutout, make_cutout
from .errors import FishModelerError
from .segmentation import segment

DEFAULT_SMOOTHNESS = 0.35
SESSION_LIMIT = 8

_sessions: dict[str, tuple[float, Cutout]] = {}


def _png_data_url(array: np.ndarray, mode: str) -> str:
    buf = io.BytesIO()
    Image.fromarray(array, mode=mode).save(buf, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def store(cutout: Cutout) -> str:
    if len(_sessions) >= SESSION_LIMIT:
        oldest = min(_sessions, key=lambda k: _sessions[k][0])
        _sessions.pop(oldest, None)
    key = uuid.uuid4().hex
    _sessions[key] = (time.time(), cutout)
    return key


def get(session_id: str) -> Cutout:
    entry = _sessions.get(session_id)
    if entry is None:
        raise FishModelerError(
            "That upload is no longer in memory.",
            "Re-upload the photo (the server keeps only the most recent few).",
        )
    _sessions[session_id] = (time.time(), entry[1])
    return entry[1]


def segmentation_payload(
    cutout: Cutout, smoothness: float, cuts: list[list[float]] | None = None
) -> dict:
    seg = segment(cutout.mask, cutout.rgba[:, :, :3], smoothness, cuts)
    return {
        "outline": seg.outline,
        "body_end_x": seg.body_end_x,
        "fins": [asdict(f) for f in seg.fins],
        "sigma_px": round(seg.sigma_px, 1),
        "warnings": list(seg.warnings),
    }


def analyze(data: bytes, smoothness: float = DEFAULT_SMOOTHNESS) -> tuple[str, dict]:
    """Full first pass: bytes in, everything the frontend needs out."""
    cutout = make_cutout(data)
    session_id = store(cutout)
    height, width = cutout.mask.shape

    warnings: list[str] = []
    if cutout.extra_components:
        warnings.append(
            f"Found {cutout.extra_components + 1} large objects; kept the biggest one. "
            "Crop the photo to a single fish if the wrong one was picked."
        )
    if cutout.resized_from:
        warnings.append(
            f"Downscaled from {cutout.resized_from[0]}x{cutout.resized_from[1]} for processing."
        )
    if min(width, height) < 200:
        warnings.append(
            f"The cutout is only {width}x{height}px, so the baked texture will be soft."
        )

    ys, xs = np.nonzero(cutout.mask)
    payload = {
        "session_id": session_id,
        "width": width,
        "height": height,
        # The silhouette inside the padded cutout. The frontend scales the model
        # so this box's width is exactly one "fish length".
        "fish_bbox": [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1],
        "cutout_png": _png_data_url(cutout.rgba, "RGBA"),
        "source_had_alpha": cutout.source_had_alpha,
        "smoothness": smoothness,
    }
    seg = segmentation_payload(cutout, smoothness, None)
    payload.update(seg)
    payload["warnings"] = warnings + seg["warnings"]
    return session_id, payload
