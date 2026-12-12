from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException

from ..comfy_client import ComfyUIClient
from ..comfy_launcher import (
    get_launcher_status,
    read_comfyui_log,
    start_comfyui_background,
    stop_comfyui_background,
)
from ..config import DEFAULT_SETTINGS
from ..db import db_session, get_settings, set_setting, utc_now
from ..schemas import (
    DedupeRequest,
    ExtraModelPathsRequest,
    OptimizeWebpRequest,
    SettingsUpdate,
    WatchedFolderCreate,
)
from ..storage_service import (
    convert_artifact_to_webp,
    deduplicate_artifacts,
    find_duplicate_groups,
    generate_extra_model_paths_yaml,
    get_disk_usage_stats,
    purge_thumb_cache,
    scan_watched_folders,
)
from ..system_monitor import get_system_telemetry

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/status")
async def get_system_status() -> dict[str, Any]:
    settings = get_settings()
    comfy_url = settings.get("comfyui_url", "http://127.0.0.1:8188")
    client = ComfyUIClient(comfy_url)
    health = await client.check_health(timeout=1.5)
    telemetry = get_system_telemetry(health.get("system_stats"))
    launcher = get_launcher_status(bool(health["connected"]), settings)

    with db_session() as conn:
        tag_count = int(conn.execute("SELECT COUNT(*) FROM prompt_tags").fetchone()[0])
        cat_count = int(conn.execute("SELECT COUNT(*) FROM tag_categories").fetchone()[0])
        art_count = int(conn.execute("SELECT COUNT(*) FROM artifacts WHERE is_trashed = 0").fetchone()[0])
        running_jobs = int(
            conn.execute("SELECT COUNT(*) FROM generation_jobs WHERE status IN ('queued', 'running')").fetchone()[0]
        )

    return {
        "comfyui": {
            "connected": health["connected"],
            "url": comfy_url,
            "error": health.get("error"),
            "starting": launcher["starting"],
            "managed": launcher["managed"],
            "pid": launcher["pid"],
            "can_launch": launcher["configured"],
            "resolved_root": launcher["resolved_root"],
            "last_error": launcher["last_error"],
        },
        "engine_mode": settings.get("engine_mode", "auto"),
        "active_engine": "comfyui" if (health["connected"] and settings.get("engine_mode") != "sandbox") else "sandbox",
        "telemetry": telemetry,
        "counts": {
            "tags": tag_count,
            "categories": cat_count,
            "artifacts": art_count,
            "running_jobs": running_jobs,
        },
    }


@router.get("/settings")
def read_settings() -> dict[str, str]:
    return get_settings()


ALLOWED_SETTING_KEYS = set(DEFAULT_SETTINGS.keys())


def _validate_comfyui_url(raw_url: str) -> str:
    url = raw_url.strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(status_code=400, detail="ComfyUI 地址必须是合法的 http:// 或 https:// URL")
    # Strip #fragment and ?query pasted from browser address bar (e.g. http://127.0.0.1:8188/#)
    clean_path = parsed.path.rstrip("/")
    return f"{parsed.scheme}://{parsed.netloc}{clean_path}"


@router.patch("/settings")
async def update_settings(payload: SettingsUpdate) -> dict[str, str]:
    new_folder_id: Optional[int] = None
    with db_session() as conn:
        for k, raw_v in payload.settings.items():
            if k not in ALLOWED_SETTING_KEYS:
                raise HTTPException(status_code=400, detail=f"不支持的配置项: {k}")
            v = str(raw_v)
            if k == "comfyui_url":
                v = _validate_comfyui_url(v)
            elif k == "engine_mode" and v not in ("auto", "comfyui", "sandbox"):
                raise HTTPException(status_code=400, detail="engine_mode 必须是 auto / comfyui / sandbox")
            set_setting(k, v, conn)
            if k == "comfyui_output_dir" and v.strip():
                p = Path(v.strip()).expanduser()
                if not p.exists() or not p.is_dir():
                    raise HTTPException(status_code=400, detail=f"ComfyUI 输出目录不存在或不是有效文件夹: {v.strip()}")
                norm = str(p.resolve())
                existing_wf = conn.execute("SELECT id FROM watched_folders WHERE path = ?", (norm,)).fetchone()
                if existing_wf:
                    new_folder_id = int(existing_wf["id"])
                else:
                    cur = conn.execute(
                        """
                        INSERT INTO watched_folders (name, path, is_default, enabled, created_at)
                        VALUES (?, ?, 0, 1, ?)
                        """,
                        ("ComfyUI 输出目录 (零拷贝挂载)", norm, utc_now()),
                    )
                    new_folder_id = int(cur.lastrowid)
        updated = get_settings(conn)

    if new_folder_id is not None:
        # Wait for the fast incremental scan so the response immediately reflects newly indexed images
        await asyncio.to_thread(scan_watched_folders, new_folder_id)
    return updated


@router.post("/comfyui/free")
async def free_comfyui_vram() -> dict[str, Any]:
    settings = get_settings()
    client = ComfyUIClient(settings.get("comfyui_url", "http://127.0.0.1:8188"))
    try:
        return await client.free_memory(unload_models=True, free_memory=True)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"无法释放显存（ComfyUI 未连接或接口不可用）: {exc}")


@router.post("/comfyui/start")
async def start_comfyui() -> dict[str, Any]:
    settings = get_settings()
    client = ComfyUIClient(settings.get("comfyui_url", "http://127.0.0.1:8188"))
    health = await client.check_health(timeout=1.0)
    try:
        return start_comfyui_background(already_connected=bool(health["connected"]))
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/comfyui/stop")
def stop_comfyui() -> dict[str, Any]:
    try:
        return stop_comfyui_background()
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/comfyui/log")
def get_comfyui_log(lines: int = 80) -> dict[str, Any]:
    return read_comfyui_log(tail_lines=lines)


# ---------- Watched Folders (Zero-Copy Mounting) ----------

@router.get("/folders")
def list_watched_folders() -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT wf.*, COUNT(a.id) AS artifact_count, COALESCE(SUM(a.file_size), 0) AS total_bytes
            FROM watched_folders wf
            LEFT JOIN artifacts a ON a.folder_id = wf.id AND a.is_trashed = 0
            GROUP BY wf.id
            ORDER BY wf.is_default DESC, wf.id ASC
            """
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["exists"] = Path(d["path"]).exists()
            d["is_default"] = bool(d["is_default"])
            d["enabled"] = bool(d["enabled"])
            out.append(d)
        return out


@router.post("/folders")
def add_watched_folder(payload: WatchedFolderCreate) -> dict[str, Any]:
    p = Path(payload.path.strip()).expanduser()
    if not p.exists() or not p.is_dir():
        raise HTTPException(status_code=400, detail=f"目录不存在或不是有效文件夹: {payload.path}")
    norm = str(p.resolve())
    now = utc_now()
    with db_session() as conn:
        exists = conn.execute("SELECT id FROM watched_folders WHERE path = ?", (norm,)).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="该目录已在监听列表中")
        cur = conn.execute(
            "INSERT INTO watched_folders (name, path, is_default, enabled, created_at) VALUES (?, ?, 0, 1, ?)",
            (payload.name.strip(), norm, now),
        )
        fid = int(cur.lastrowid)
    scan_res = scan_watched_folders(folder_id=fid)
    with db_session() as conn:
        row = conn.execute("SELECT * FROM watched_folders WHERE id = ?", (fid,)).fetchone()
        d = dict(row)
        d["scan_result"] = scan_res
        return d


@router.delete("/folders/{folder_id}")
def remove_watched_folder(folder_id: int) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute("SELECT * FROM watched_folders WHERE id = ?", (folder_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目录不存在")
        if row["is_default"]:
            raise HTTPException(status_code=400, detail="不能移除默认输出目录")
        # Preserve artifacts that carry user-curated metadata (favorites/ratings/albums/notes/tags)
        preserved = conn.execute(
            """
            UPDATE artifacts SET folder_id = NULL, updated_at = ?
            WHERE folder_id = ? AND (
                is_favorite = 1 OR rating > 0 OR album_id IS NOT NULL
                OR notes != '' OR custom_tags_json != '[]'
            )
            """,
            (utc_now(), folder_id),
        ).rowcount
        # Remove only uncurated index entries; NEVER delete user's original files on disk
        removed_index = conn.execute("DELETE FROM artifacts WHERE folder_id = ?", (folder_id,)).rowcount
        conn.execute("DELETE FROM watched_folders WHERE id = ?", (folder_id,))
        return {
            "ok": True,
            "deleted_id": folder_id,
            "preserved_curated": int(preserved),
            "removed_index": int(removed_index),
        }


@router.post("/folders/scan")
def trigger_folder_scan(folder_id: Optional[int] = None) -> dict[str, Any]:
    return scan_watched_folders(folder_id=folder_id)


# ---------- Disk Space Reuse & Optimization ----------

@router.get("/storage")
def read_storage_stats() -> dict[str, Any]:
    return get_disk_usage_stats()


@router.get("/storage/duplicates")
def list_duplicates() -> list[dict[str, Any]]:
    return find_duplicate_groups()


@router.post("/storage/dedupe")
def run_dedupe(payload: DedupeRequest) -> dict[str, Any]:
    return deduplicate_artifacts(
        mode=payload.mode,
        keep_strategy=payload.keep_strategy,
        hashes=payload.hashes,
    )


@router.post("/storage/purge-thumbs")
def run_purge_thumbs() -> dict[str, Any]:
    return purge_thumb_cache()


@router.post("/storage/optimize-webp")
def run_optimize_webp(payload: OptimizeWebpRequest) -> dict[str, Any]:
    if payload.artifact_ids:
        target_ids = payload.artifact_ids
    else:
        min_bytes = payload.min_size_kb * 1024
        with db_session() as conn:
            rows = conn.execute(
                """
                SELECT id FROM artifacts
                WHERE is_trashed = 0 AND LOWER(file_ext) = 'png' AND file_size >= ?
                ORDER BY file_size DESC
                LIMIT ?
                """,
                (min_bytes, payload.limit),
            ).fetchall()
            target_ids = [int(r["id"]) for r in rows]

    converted = 0
    skipped = 0
    saved_bytes = 0
    errors: list[str] = []

    for aid in target_ids:
        try:
            res = convert_artifact_to_webp(aid, lossless=payload.lossless, quality=payload.quality)
            if res.get("skipped"):
                skipped += 1
            else:
                converted += 1
                saved_bytes += int(res.get("saved_bytes", 0))
        except Exception as exc:
            errors.append(f"#{aid}: {exc}")

    return {
        "converted": converted,
        "skipped": skipped,
        "saved_bytes": saved_bytes,
        "errors": errors[:20],
    }


@router.post("/storage/extra-model-paths")
def build_extra_model_paths(payload: ExtraModelPathsRequest) -> dict[str, str]:
    set_setting("shared_models_root", payload.base_path.strip())
    yaml_text = generate_extra_model_paths_yaml(
        base_path=payload.base_path,
        include_a1111_style=payload.include_a1111_style,
    )
    return {"yaml": yaml_text, "filename": "extra_model_paths.yaml"}
