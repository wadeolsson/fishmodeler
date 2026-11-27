"""Writing a finished fish into the shared library the dive game reads.

The contract is in ../fish-library/README.md: one fish is a `.glb` and a `.json`
sharing a base name. Nothing here touches the geometry — the game normalises
against the conventions `frontend/js/lib/space.js` already produces.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from .errors import FishModelerError

BEHAVIORS = ("schooling", "solitary", "bottom", "skittish", "aggressive")
DEFAULT_LIBRARY = Path(__file__).resolve().parent.parent.parent / "fish-library"
SLUG_SAFE = re.compile(r"[^A-Za-z0-9._-]+")


def library_path() -> Path:
    return Path(os.environ.get("FISH_LIBRARY") or DEFAULT_LIBRARY).expanduser().resolve()


def slugify(species: str) -> str:
    """A filename from free text, restricted to characters that cannot escape
    the library folder."""
    slug = SLUG_SAFE.sub("-", species.strip().lower()).strip("-._")
    slug = re.sub(r"-{2,}", "-", slug)
    if not slug or slug in {".", ".."} or "/" in slug or "\\" in slug:
        raise FishModelerError(
            "That species name has no usable characters for a filename.",
            "Use letters or digits, for example 'Skipjack tuna'.",
        )
    return slug[:80]


def validate(species: str, length_cm: float, swim_speed: float, behavior: str) -> dict:
    if not species.strip():
        raise FishModelerError("Species name is required.", "For example 'Skipjack tuna'.")
    if behavior not in BEHAVIORS:
        raise FishModelerError(
            f"Unknown behavior {behavior!r}.", "Use one of: " + ", ".join(BEHAVIORS) + "."
        )
    if not length_cm > 0:
        raise FishModelerError("Length must be greater than zero.", "It is in centimetres.")
    if not swim_speed > 0:
        raise FishModelerError("Swim speed must be greater than zero.", "1.0 is normal.")
    return {
        "species": species.strip(),
        "length_cm": round(float(length_cm), 3),
        "swim_speed": round(float(swim_speed), 3),
        "behavior": behavior,
    }


def publish(glb: bytes, meta: dict, slug: str) -> dict:
    folder = library_path()
    folder.mkdir(parents=True, exist_ok=True)

    model = folder / f"{slug}.glb"
    sidecar = folder / f"{slug}.json"
    # Both paths are built from a slug that cannot contain a separator, but the
    # library folder is shared, so confirm rather than assume.
    for path in (model, sidecar):
        if path.parent != folder:
            raise FishModelerError("Refusing to write outside the library folder.", "")

    replaced = model.exists() or sidecar.exists()

    tmp_sidecar = folder / f".{slug}.json.tmp"
    tmp_model = folder / f".{slug}.glb.tmp"
    try:
        tmp_sidecar.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
        tmp_model.write_bytes(glb)
        # Sidecar first: the game enumerates *.glb and then looks for the
        # matching .json, so a model that appears without its metadata can be
        # picked up by a rescan and silently fall back to defaults.
        os.replace(tmp_sidecar, sidecar)
        os.replace(tmp_model, model)
    finally:
        for tmp in (tmp_sidecar, tmp_model):
            tmp.unlink(missing_ok=True)

    return {
        "slug": slug,
        "glb": str(model),
        "json": str(sidecar),
        "library": str(folder),
        "replaced": replaced,
        "bytes": len(glb),
    }
