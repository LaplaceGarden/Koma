from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlparse

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .comfy_launcher import stop_comfyui_background
from .config import FRONTEND_DIST_DIR
from .db import close_shared_connection, db_session, get_settings, init_db, utc_now
from .routers import artifacts, generate, loras, system, tags, workflows
from .storage_service import scan_watched_folders


def _allowed_local_hosts() -> set[str]:
    hosts = {"127.0.0.1", "localhost", "::1", "[::1]", "testserver"}
    configured = os.environ.get("KOMA_HOST", "").strip()
    if configured and configured not in ("0.0.0.0", "::"):
        hosts.add(configured.lower())
    extra = os.environ.get("KOMA_ALLOWED_ORIGINS", "").strip()
    if extra:
        for item in extra.split(","):
            parsed = urlparse(item.strip())
            if parsed.hostname:
                hosts.add(parsed.hostname.lower())
    return hosts


def _allowed_local_origins() -> set[str]:
    port = os.environ.get("KOMA_PORT", "17890")
    configured_host = os.environ.get("KOMA_HOST", "127.0.0.1").strip()
    origins = {
        f"http://127.0.0.1:{port}",
        f"http://localhost:{port}",
    }
    # Only allow Vite dev-server cross-origin writes when explicitly in dev mode or frontend/dist is absent
    is_dev = (
        os.environ.get("KOMA_DEV", "").strip().lower() in ("1", "true", "yes")
        or not (FRONTEND_DIST_DIR / "index.html").exists()
    )
    if is_dev:
        origins.update({
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            "http://127.0.0.1:4173",
            "http://localhost:4173",
        })
    if configured_host and configured_host not in ("0.0.0.0", "::"):
        origins.add(f"http://{configured_host}:{port}")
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
    try:
        stop_comfyui_background()
    except Exception:
        pass
    close_shared_connection()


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
    """
    Protect local workbench APIs from both cross-origin browser writes and DNS Rebinding:
    1) Validate Host header hostname against allowed local hosts.
    2) Reject explicit browser cross-site fetches (Sec-Fetch-Site: cross-site) on /api/*.
    3) Require Origin on write requests to match allowed local origins OR the validated request Host.
    """
    allowed_hosts = _allowed_local_hosts()
    host_header = (request.headers.get("host") or "").strip()
    if host_header:
        parsed_host = urlparse(f"http://{host_header}")
        req_hostname = (parsed_host.hostname or "").lower()
        if req_hostname and req_hostname not in allowed_hosts:
            return JSONResponse(
                {"detail": "Forbidden: invalid Host header"},
                status_code=403,
            )

    if request.url.path.startswith("/api"):
        sec_fetch_site = (request.headers.get("sec-fetch-site") or "").lower()
        if sec_fetch_site == "cross-site":
            return JSONResponse(
                {"detail": "Forbidden: cross-site API request blocked"},
                status_code=403,
            )

    if request.method in ("POST", "PATCH", "PUT", "DELETE"):
        origin = request.headers.get("origin")
        if origin:
            clean_origin = origin.rstrip("/")
            allowed_origins = _allowed_local_origins()
            same_local_host = False
            if host_header:
                o_parsed = urlparse(clean_origin)
                if o_parsed.scheme in ("http", "https") and o_parsed.netloc.lower() == host_header.lower():
                    same_local_host = True
            if clean_origin not in allowed_origins and not same_local_host:
                return JSONResponse(
                    {"detail": "Forbidden: cross-origin write request blocked"},
                    status_code=403,
                )
    return await call_next(request)


app.include_router(tags.router)
app.include_router(artifacts.router)
app.include_router(generate.router)
app.include_router(workflows.router)
app.include_router(loras.router)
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
