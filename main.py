"""FishModeler — side-profile fish photo to textured, game-ready 3D model.

Run:  python main.py      then open http://127.0.0.1:8000
"""

from __future__ import annotations

import argparse
import os
import webbrowser
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.errors import FishModelerError
from backend.library import BEHAVIORS, library_path, publish, slugify, validate
from backend.pipeline import DEFAULT_SMOOTHNESS, analyze, get, segmentation_payload

FRONTEND = Path(__file__).parent / "frontend"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_MODEL_BYTES = 80 * 1024 * 1024
MAX_CUTS = 32

app = FastAPI(title="FishModeler", docs_url=None, redoc_url=None)


@app.exception_handler(FishModelerError)
async def handle_known_error(_request, exc: FishModelerError):
    return JSONResponse(status_code=400, content={"error": exc.message, "hint": exc.hint})


@app.post("/api/analyze")
async def api_analyze(
    image: UploadFile = File(...),
    smoothness: float = Form(DEFAULT_SMOOTHNESS),
):
    data = await image.read()
    if not data:
        raise FishModelerError("The uploaded file was empty.", "Pick a JPG or PNG.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise FishModelerError(
            "That image is larger than 25 MB.", "Export a smaller copy and retry."
        )
    _, payload = analyze(data, _clamp01(smoothness))
    return payload


class SegmentRequest(BaseModel):
    session_id: str
    smoothness: float = DEFAULT_SMOOTHNESS
    cuts: list[list[float]] = []


@app.post("/api/segment")
async def api_segment(req: SegmentRequest):
    cutout = get(req.session_id)
    return segmentation_payload(cutout, _clamp01(req.smoothness), req.cuts[:MAX_CUTS])


@app.post("/api/publish")
async def api_publish(
    model: UploadFile = File(...),
    species: str = Form(...),
    length_cm: float = Form(...),
    swim_speed: float = Form(1.0),
    behavior: str = Form("solitary"),
):
    data = await model.read()
    if not data:
        raise FishModelerError("The model came through empty.", "Try exporting again.")
    if len(data) > MAX_MODEL_BYTES:
        raise FishModelerError(
            "That model is larger than 80 MB.", "Lower the mesh resolution and retry."
        )
    meta = validate(species, length_cm, swim_speed, behavior)
    return publish(data, meta, slugify(species))


@app.get("/api/library")
async def api_library():
    folder = library_path()
    return {
        "path": str(folder),
        "exists": folder.is_dir(),
        "behaviors": list(BEHAVIORS),
    }


def _clamp01(value: float) -> float:
    return min(1.0, max(0.0, float(value)))


@app.get("/")
async def index():
    return FileResponse(FRONTEND / "index.html")


app.mount("/", StaticFiles(directory=FRONTEND), name="frontend")


def main() -> None:
    parser = argparse.ArgumentParser(description="FishModeler local web app")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--reload", action="store_true")
    parser.add_argument(
        "--library",
        default=None,
        help="Shared fish library folder (default: ../fish-library, or $FISH_LIBRARY)",
    )
    args = parser.parse_args()

    if args.library:
        os.environ["FISH_LIBRARY"] = args.library
    folder = library_path()

    url = f"http://{args.host}:{args.port}"
    print(f"FishModeler running at {url}")
    print(f"Fish library: {folder}{'' if folder.is_dir() else '  (will be created on publish)'}")
    if not args.no_browser and not args.reload:
        webbrowser.open(url)
    uvicorn.run(
        "main:app" if args.reload else app,
        host=args.host,
        port=args.port,
        reload=args.reload,
        log_level="info",
    )


if __name__ == "__main__":
    main()
