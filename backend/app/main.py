from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .config import FRONTEND_DIST_DIR
from .db import db_session, get_settings, init_db, utc_now
from .routers import artifacts, generate, system, tags, workflows
from .storage_service import scan_watched_folders


def _allowed_local_origins() -> set[str]:
    port = os.environ.get("KOMA_PORT", "7890")
    origins = {
        f"http://127.0.0.1:{port}",
        f"http://localhost:{port}",
        "http://127.0.0.1:7890",
        "http://localhost:7890",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:4173",
        "http://localhost:4173",
    }
    extra = os.environ.get("KOMA_ALLOWED_ORIGINS", "").strip()
    if extra:
        for item in extra.split(","):
            if item.strip():
                origins.add(item.strip().rstrip("/"))
    return origins


ALLOWED_ORIGINS = _allowed_local_origins()


def _cleanup_stale_jobs() -> None:
    """Mark leftover queued/running jobs from an unexpected crash as failed on startup."""
    with db_session() as conn:
        conn.execute(
            """
            UPDATE generation_jobs
            SET status = 'failed',
                error_message = '服务重启导致任务中断',
                finished_at = ?
            WHERE status IN ('queued', 'running')
            """,
            (utc_now(),),
        )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    _cleanup_stale_jobs()
    settings = get_settings()
    if settings.get("auto_scan_on_start", "true").lower() == "true":
        asyncio.create_task(asyncio.to_thread(scan_watched_folders))
    yield


app = FastAPI(
    title="Koma — Local AI Image Workbench",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(ALLOWED_ORIGINS),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Accept"],
)


@app.middleware("http")
async def local_origin_guard(request: Request, call_next):
    """Block cross-origin write requests from arbitrary third-party web pages."""
    if request.method in ("POST", "PATCH", "PUT", "DELETE"):
        origin = request.headers.get("origin")
        if origin and origin.rstrip("/") not in ALLOWED_ORIGINS:
            return JSONResponse(
                {"detail": "Forbidden: cross-origin write request blocked"},
                status_code=403,
            )
    return await call_next(request)


app.include_router(tags.router)
app.include_router(artifacts.router)
app.include_router(generate.router)
app.include_router(workflows.router)
app.include_router(system.router)


@app.get("/api/health")
def health_check() -> dict[str, str]:
    return {"status": "ok", "app": "koma"}


def _is_within_dir(base_dir: Path, target: Path) -> bool:
    try:
        return os.path.commonpath([str(base_dir.resolve()), str(target.resolve())]) == str(base_dir.resolve())
    except ValueError:
        return False


# Mount built frontend static assets if present
if FRONTEND_DIST_DIR.exists() and (FRONTEND_DIST_DIR / "index.html").exists():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        clean = full_path.lstrip("/")
        if clean == "api" or clean.startswith("api/"):
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        candidate: Path = (FRONTEND_DIST_DIR / clean).resolve()
        if clean and candidate.is_file() and _is_within_dir(FRONTEND_DIST_DIR, candidate):
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST_DIR / "index.html")
