from __future__ import annotations

import json
import os
import platform
import subprocess
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse

from ..config import DEFAULT_OUTPUT_DIR, IMAGE_EXTENSIONS, ensure_dirs
from ..db import db_session, utc_now
from ..metadata_parser import parse_weighted_prompt_tags
from ..tag_dict import tag_dictionary
from ..schemas import AlbumCreate, ArtifactUpdate, BatchArtifactAction, ExtractTagsRequest
from ..storage_service import convert_artifact_to_webp, get_or_create_thumbnail, index_single_file

router = APIRouter(prefix="/api/artifacts", tags=["artifacts"])

MAX_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB per uploaded image safety cap
SQL_IN_CHUNK_SIZE = 400


def _chunked(seq: list[int], size: int = SQL_IN_CHUNK_SIZE) -> list[list[int]]:
    return [seq[i : i + size] for i in range(0, len(seq), size)]


def _safe_unlink_file(fp: Path, fallback_size: int) -> tuple[bool, int, Optional[str]]:
    """
    Safely unlink a file from disk.
    Returns (removed_or_missing, actually_freed_bytes, error_message).
    Only counts freed_bytes when physical link count (st_nlink) == 1 so hardlinked copies
    don't misreport freed space, and catches Windows file-in-use OSErrors cleanly.
    """
    if not fp.exists():
        return True, 0, None
    try:
        st = os.stat(fp)
        nlink = st.st_nlink
        size = st.st_size or fallback_size
        fp.unlink()
        return True, (int(size) if nlink == 1 else 0), None
    except OSError as exc:
        return False, 0, f"{fp.name}: {exc}"


def _serialize_artifact(row: Any, include_raw: bool = False) -> dict[str, Any]:
    d = dict(row)
    out = {
        "id": d["id"],
        "folder_id": d["folder_id"],
        "folder_name": d.get("folder_name", ""),
        "file_path": d["file_path"],
        "file_name": d["file_name"],
        "file_ext": d["file_ext"],
        "file_size": d["file_size"],
        "sha256": d["sha256"],
        "width": d["width"],
        "height": d["height"],
        "model_name": d["model_name"],
        "model_arch": d["model_arch"],
        "prompt": d["prompt"],
        "negative_prompt": d["negative_prompt"],
        "natural_prompt": d["natural_prompt"],
        "seed": d["seed"],
        "steps": d["steps"],
        "cfg": d["cfg"],
        "sampler": d["sampler"],
        "scheduler": d["scheduler"],
        "denoise": d["denoise"],
        "loras": json.loads(d["loras_json"] or "[]"),
        "metadata_format": d["metadata_format"],
        "is_favorite": bool(d["is_favorite"]),
        "rating": int(d["rating"] or 0),
        "album_id": d["album_id"],
        "album_name": d.get("album_name", ""),
        "custom_tags": json.loads(d["custom_tags_json"] or "[]"),
        "notes": d["notes"],
        "is_trashed": bool(d["is_trashed"]),
        "trashed_at": d["trashed_at"],
        "source_engine": d["source_engine"],
        "created_at": d["created_at"],
        "updated_at": d["updated_at"],
        "thumb_url": f"/api/artifacts/{d['id']}/thumb?w=420&v={d['sha256'][:10]}",
        "image_url": f"/api/artifacts/{d['id']}/image?v={d['sha256'][:10]}",
    }
    if include_raw:
        out["raw_metadata"] = d["raw_metadata"]
    return out


# ---------- Albums ----------

@router.get("/albums/list")
def list_albums() -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT al.*, COUNT(a.id) AS artifact_count
            FROM albums al
            LEFT JOIN artifacts a ON a.album_id = al.id AND a.is_trashed = 0
            GROUP BY al.id
            ORDER BY al.id ASC
            """
        ).fetchall()
        return [dict(r) for r in rows]


@router.post("/albums")
def create_album(payload: AlbumCreate) -> dict[str, Any]:
    now = utc_now()
    with db_session() as conn:
        exists = conn.execute("SELECT id FROM albums WHERE name = ?", (payload.name.strip(),)).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="图集名称已存在")
        cur = conn.execute(
            "INSERT INTO albums (name, description, color_token, created_at) VALUES (?, ?, ?, ?)",
            (payload.name.strip(), payload.description.strip(), payload.color_token, now),
        )
        row = conn.execute("SELECT *, 0 AS artifact_count FROM albums WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)


@router.delete("/albums/{album_id}")
def delete_album(album_id: int) -> dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM albums WHERE id = ?", (album_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="图集不存在")
        return {"ok": True, "deleted_id": album_id}


# ---------- Artifacts Listing & Facets ----------

@router.get("")
def list_artifacts(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=36, ge=6, le=120),
    q: str = "",
    favorite_only: bool = False,
    min_rating: int = Query(default=0, ge=0, le=5),
    model: str = "",
    model_arch: str = "",
    album_id: Optional[int] = None,
    folder_id: Optional[int] = None,
    ext: str = "",
    trashed: bool = False,
    sort: str = "newest",
) -> dict[str, Any]:
    where: list[str] = ["a.is_trashed = ?"]
    params: list[Any] = [1 if trashed else 0]

    if q.strip():
        like = f"%{q.strip()}%"
        where.append(
            "(a.prompt LIKE ? OR a.negative_prompt LIKE ? OR a.file_name LIKE ? OR a.model_name LIKE ? OR a.seed LIKE ? OR a.notes LIKE ? OR a.custom_tags_json LIKE ?)"
        )
        params.extend([like, like, like, like, like, like, like])
    if favorite_only:
        where.append("a.is_favorite = 1")
    if min_rating > 0:
        where.append("a.rating >= ?")
        params.append(min_rating)
    if model.strip():
        where.append("a.model_name = ?")
        params.append(model.strip())
    if model_arch.strip():
        where.append("a.model_arch = ?")
        params.append(model_arch.strip())
    if album_id is not None:
        where.append("a.album_id = ?")
        params.append(album_id)
    if folder_id is not None:
        where.append("a.folder_id = ?")
        params.append(folder_id)
    if ext.strip():
        clean_ext = ext.strip().lower().lstrip(".")
        if clean_ext in ("jpg", "jpeg"):
            where.append("LOWER(a.file_ext) IN ('jpg', 'jpeg')")
        else:
            where.append("LOWER(a.file_ext) = ?")
            params.append(clean_ext)

    order_map = {
        "newest": "a.created_at DESC, a.id DESC",
        "oldest": "a.created_at ASC, a.id ASC",
        "rating": "a.rating DESC, a.is_favorite DESC, a.created_at DESC",
        "size_desc": "a.file_size DESC, a.id DESC",
        "size_asc": "a.file_size ASC, a.id DESC",
    }
    order_sql = order_map.get(sort, order_map["newest"])
    where_sql = "WHERE " + " AND ".join(where)
    offset = (page - 1) * page_size

    with db_session() as conn:
        total = int(
            conn.execute(f"SELECT COUNT(*) FROM artifacts a {where_sql}", params).fetchone()[0]
        )
        rows = conn.execute(
            f"""
            SELECT a.*, wf.name AS folder_name, al.name AS album_name
            FROM artifacts a
            LEFT JOIN watched_folders wf ON wf.id = a.folder_id
            LEFT JOIN albums al ON al.id = a.album_id
            {where_sql}
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
            """,
            [*params, page_size, offset],
        ).fetchall()

        models = [
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT model_name FROM artifacts WHERE is_trashed = 0 AND model_name != '' ORDER BY model_name ASC"
            ).fetchall()
        ]
        trash_count = int(conn.execute("SELECT COUNT(*) FROM artifacts WHERE is_trashed = 1").fetchone()[0])

    return {
        "items": [_serialize_artifact(r, include_raw=False) for r in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
        "has_more": (offset + len(rows)) < total,
        "trash_count": trash_count,
        "facets": {"models": models},
    }


@router.get("/{artifact_id}")
def get_artifact(artifact_id: int) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT a.*, wf.name AS folder_name, al.name AS album_name
            FROM artifacts a
            LEFT JOIN watched_folders wf ON wf.id = a.folder_id
            LEFT JOIN albums al ON al.id = a.album_id
            WHERE a.id = ?
            """,
            (artifact_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="产物不存在")
        return _serialize_artifact(row, include_raw=True)


@router.get("/{artifact_id}/image")
def serve_artifact_image(artifact_id: int) -> FileResponse:
    with db_session() as conn:
        row = conn.execute("SELECT file_path, file_name, sha256 FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="产物不存在")
        fp = Path(row["file_path"])
        if not fp.exists():
            raise HTTPException(status_code=404, detail="本地原图文件已被移动或删除")
        headers = {"Cache-Control": "public, max-age=3600"}
        if row["sha256"]:
            headers["ETag"] = f'"{row["sha256"][:24]}"'
        return FileResponse(path=fp, filename=row["file_name"], headers=headers)


@router.get("/{artifact_id}/thumb")
def serve_artifact_thumb(
    artifact_id: int,
    w: int = Query(default=420, ge=120, le=960),
) -> FileResponse:
    with db_session() as conn:
        row = conn.execute("SELECT file_path, sha256 FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="产物不存在")
        fp = Path(row["file_path"])
        sha = str(row["sha256"] or "")
    if not fp.exists():
        raise HTTPException(status_code=404, detail="本地原图文件不存在")
    try:
        thumb = get_or_create_thumbnail(fp, sha, width=w)
    except Exception:
        return FileResponse(path=fp)
    headers = {"Cache-Control": "public, max-age=31536000, immutable"}
    if sha:
        headers["ETag"] = f'"{sha[:24]}-{w}"'
    return FileResponse(path=thumb, media_type="image/webp", headers=headers)


@router.post("/upload")
async def upload_artifacts(files: list[UploadFile] = File(...)) -> dict[str, Any]:
    ensure_dirs()
    import_dir = DEFAULT_OUTPUT_DIR / "imported"
    import_dir.mkdir(parents=True, exist_ok=True)

    with db_session() as conn:
        default_folder = conn.execute("SELECT id FROM watched_folders WHERE is_default = 1 LIMIT 1").fetchone()
        folder_id = int(default_folder["id"]) if default_folder else None

    indexed_items: list[dict[str, Any]] = []
    skipped = 0
    errors: list[str] = []

    for up in files:
        orig_name = Path(up.filename or "image.png").name
        ext = Path(orig_name).suffix.lower()
        if ext not in IMAGE_EXTENSIONS:
            skipped += 1
            continue
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        safe_stem = Path(orig_name).stem[:64]
        dest = import_dir / f"{safe_stem}_{stamp}_{uuid.uuid4().hex[:5]}{ext}"
        written = 0
        too_large = False
        try:
            with open(dest, "wb") as out_f:
                while True:
                    chunk = await up.read(65536)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > MAX_UPLOAD_BYTES:
                        too_large = True
                        break
                    out_f.write(chunk)
            if too_large:
                dest.unlink(missing_ok=True)
                skipped += 1
                errors.append(f"{orig_name} 超过 100 MB 单文件上传上限，已跳过")
                continue
            res = index_single_file(dest, folder_id=folder_id, source_engine="uploaded")
            if res:
                indexed_items.append({"id": res["id"], "file_name": dest.name})
        except Exception as exc:
            dest.unlink(missing_ok=True)
            skipped += 1
            errors.append(f"{orig_name}: {exc}")

    return {"uploaded": len(indexed_items), "skipped": skipped, "items": indexed_items, "errors": errors[:20]}


@router.patch("/{artifact_id}")
def update_artifact(artifact_id: int, payload: ArtifactUpdate) -> dict[str, Any]:
    now = utc_now()
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="产物不存在")

        is_fav = (1 if payload.is_favorite else 0) if payload.is_favorite is not None else existing["is_favorite"]
        rating = payload.rating if payload.rating is not None else existing["rating"]
        if payload.clear_album:
            album_id = None
        elif payload.album_id is not None:
            album_id = payload.album_id
        else:
            album_id = existing["album_id"]

        custom_tags_json = (
            json.dumps([t.strip() for t in payload.custom_tags if t.strip()], ensure_ascii=False)
            if payload.custom_tags is not None
            else existing["custom_tags_json"]
        )
        notes = payload.notes if payload.notes is not None else existing["notes"]

        conn.execute(
            """
            UPDATE artifacts
            SET is_favorite = ?, rating = ?, album_id = ?, custom_tags_json = ?, notes = ?, updated_at = ?
            WHERE id = ?
            """,
            (is_fav, rating, album_id, custom_tags_json, notes, now, artifact_id),
        )
        row = conn.execute(
            """
            SELECT a.*, wf.name AS folder_name, al.name AS album_name
            FROM artifacts a
            LEFT JOIN watched_folders wf ON wf.id = a.folder_id
            LEFT JOIN albums al ON al.id = a.album_id
            WHERE a.id = ?
            """,
            (artifact_id,),
        ).fetchone()
        return _serialize_artifact(row, include_raw=True)


@router.delete("/{artifact_id}")
def delete_artifact(artifact_id: int, permanent: bool = False) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute("SELECT id, file_path, file_size FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="产物不存在")
        if permanent:
            fp = Path(row["file_path"])
            ok, freed, err = _safe_unlink_file(fp, int(row["file_size"]))
            if not ok:
                raise HTTPException(status_code=409, detail=f"无法删除本地文件（可能正被其他程序占用）: {err}")
            conn.execute("DELETE FROM artifacts WHERE id = ?", (artifact_id,))
            return {"ok": True, "permanent": True, "freed_bytes": freed}
        now = utc_now()
        conn.execute(
            "UPDATE artifacts SET is_trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?",
            (now, now, artifact_id),
        )
        return {"ok": True, "permanent": False}


@router.post("/{artifact_id}/restore")
def restore_artifact(artifact_id: int) -> dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute(
            "UPDATE artifacts SET is_trashed = 0, trashed_at = NULL, updated_at = ? WHERE id = ?",
            (utc_now(), artifact_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="产物不存在")
        return {"ok": True}


@router.post("/{artifact_id}/reveal")
def reveal_artifact_in_explorer(artifact_id: int) -> dict[str, Any]:
    """Open local OS file manager highlighting this indexed artifact (Windows Explorer / macOS Finder)."""
    with db_session() as conn:
        row = conn.execute("SELECT file_path FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="产物不存在")
        fp = Path(row["file_path"])
    if not fp.exists():
        raise HTTPException(status_code=404, detail="本地文件不存在或已被移动")
    sys_name = platform.system()
    try:
        if sys_name == "Windows":
            # No space between /select, and path so Windows Explorer handles paths containing spaces!
            subprocess.Popen(["explorer", f"/select,{fp}"])
        elif sys_name == "Darwin":
            subprocess.Popen(["open", "-R", str(fp)])
        else:
            subprocess.Popen(["xdg-open", str(fp.parent)])
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"打开资源管理器失败: {exc}")
    return {"ok": True, "path": str(fp)}


@router.post("/{artifact_id}/extract-tags")
def extract_tags_from_artifact(artifact_id: int, payload: ExtractTagsRequest) -> dict[str, Any]:
    now = utc_now()
    with db_session() as conn:
        art = conn.execute("SELECT prompt, negative_prompt FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        if not art:
            raise HTTPException(status_code=404, detail="产物不存在")
        cat = conn.execute("SELECT id FROM tag_categories WHERE id = ?", (payload.category_id,)).fetchone()
        if not cat:
            raise HTTPException(status_code=404, detail="分类不存在")

        raw = art["prompt"] if payload.polarity == "positive" else art["negative_prompt"]
        parsed = parse_weighted_prompt_tags(raw)
        created = 0
        skipped = 0
        for item in parsed:
            # Skip very long natural language sentences (>80 chars) so tag library stays clean
            if len(item["text"]) > 80:
                skipped += 1
                continue
            exists = conn.execute(
                "SELECT id FROM prompt_tags WHERE LOWER(text) = LOWER(?) AND polarity = ?",
                (item["text"], payload.polarity),
            ).fetchone()
            if exists:
                skipped += 1
                continue
            auto_zh = tag_dictionary.lookup(item["text"])
            conn.execute(
                """
                INSERT INTO prompt_tags
                (category_id, text, label_zh, polarity, default_weight, model_hint, notes, is_favorite, use_count, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, '从产物元数据提取', 0, 0, ?, ?)
                """,
                (payload.category_id, item["text"], auto_zh, payload.polarity, item["weight"], payload.model_hint, now, now),
            )
            created += 1
        return {"created": created, "skipped": skipped, "total_parsed": len(parsed)}


@router.post("/batch")
def batch_action(payload: BatchArtifactAction) -> dict[str, Any]:
    now = utc_now()
    affected = 0
    freed_bytes = 0
    saved_bytes = 0
    errors: list[str] = []

    if payload.action == "convert_webp":
        for aid in payload.ids:
            try:
                res = convert_artifact_to_webp(aid, lossless=payload.webp_lossless, quality=payload.webp_quality)
                if not res.get("skipped"):
                    affected += 1
                    saved_bytes += int(res.get("saved_bytes", 0))
            except Exception as exc:
                errors.append(f"#{aid}: {exc}")
        return {"ok": True, "action": payload.action, "affected": affected, "saved_bytes": saved_bytes, "errors": errors}

    with db_session() as conn:
        for batch in _chunked(payload.ids):
            placeholders = ",".join("?" for _ in batch)
            if payload.action == "favorite":
                cur = conn.execute(f"UPDATE artifacts SET is_favorite = 1, updated_at = ? WHERE id IN ({placeholders})", [now, *batch])
                affected += cur.rowcount
            elif payload.action == "unfavorite":
                cur = conn.execute(f"UPDATE artifacts SET is_favorite = 0, updated_at = ? WHERE id IN ({placeholders})", [now, *batch])
                affected += cur.rowcount
            elif payload.action == "trash":
                cur = conn.execute(
                    f"UPDATE artifacts SET is_trashed = 1, trashed_at = ?, updated_at = ? WHERE id IN ({placeholders})",
                    [now, now, *batch],
                )
                affected += cur.rowcount
            elif payload.action == "restore":
                cur = conn.execute(
                    f"UPDATE artifacts SET is_trashed = 0, trashed_at = NULL, updated_at = ? WHERE id IN ({placeholders})",
                    [now, *batch],
                )
                affected += cur.rowcount
            elif payload.action == "set_album":
                cur = conn.execute(
                    f"UPDATE artifacts SET album_id = ?, updated_at = ? WHERE id IN ({placeholders})",
                    [payload.album_id, now, *batch],
                )
                affected += cur.rowcount
            elif payload.action == "delete_permanent":
                rows = conn.execute(
                    f"SELECT id, file_path, file_size FROM artifacts WHERE id IN ({placeholders})", batch
                ).fetchall()
                deleted_ids: list[int] = []
                for r in rows:
                    ok, freed, err = _safe_unlink_file(Path(r["file_path"]), int(r["file_size"]))
                    if ok:
                        deleted_ids.append(int(r["id"]))
                        freed_bytes += freed
                    elif err:
                        errors.append(err)
                if deleted_ids:
                    del_ph = ",".join("?" for _ in deleted_ids)
                    cur = conn.execute(f"DELETE FROM artifacts WHERE id IN ({del_ph})", deleted_ids)
                    affected += cur.rowcount

    return {"ok": True, "action": payload.action, "affected": affected, "freed_bytes": freed_bytes, "errors": errors[:20]}


@router.post("/empty-trash")
def empty_trash() -> dict[str, Any]:
    deleted = 0
    freed_bytes = 0
    errors: list[str] = []
    with db_session() as conn:
        rows = conn.execute("SELECT id, file_path, file_size FROM artifacts WHERE is_trashed = 1").fetchall()
        deleted_ids: list[int] = []
        for r in rows:
            ok, freed, err = _safe_unlink_file(Path(r["file_path"]), int(r["file_size"]))
            if ok:
                deleted_ids.append(int(r["id"]))
                freed_bytes += freed
                deleted += 1
            elif err:
                errors.append(err)
        for batch in _chunked(deleted_ids):
            ph = ",".join("?" for _ in batch)
            conn.execute(f"DELETE FROM artifacts WHERE id IN ({ph})", batch)
    return {"ok": True, "deleted": deleted, "freed_bytes": freed_bytes, "errors": errors[:20]}
