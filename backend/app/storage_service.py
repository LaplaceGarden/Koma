from __future__ import annotations

import hashlib
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from PIL import Image

from .config import DB_PATH, DEFAULT_OUTPUT_DIR, IMAGE_EXTENSIONS, THUMB_CACHE_DIR, ensure_dirs
from .db import db_session, get_settings, utc_now
from .metadata_parser import extract_image_metadata


def compute_sha256(file_path: Path) -> str:
    """Stream file in 64KB chunks to compute SHA-256 with constant minimal RAM usage."""
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _normalize_path(p: Path | str) -> str:
    return str(Path(p).resolve())


def index_single_file(
    file_path: Path,
    folder_id: int | None = None,
    source_engine: str = "imported",
    override_meta: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Index or update a single image file in SQLite without copying it."""
    if not file_path.exists() or not file_path.is_file():
        return None
    ext = file_path.suffix.lower()
    if ext not in IMAGE_EXTENSIONS:
        return None

    norm_path = _normalize_path(file_path)
    stat = file_path.stat()
    file_size = stat.st_size
    file_mtime = stat.st_mtime
    now = utc_now()

    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, file_size, file_mtime, sha256 FROM artifacts WHERE file_path = ?",
            (norm_path,),
        ).fetchone()
        if (
            existing
            and existing["file_size"] == file_size
            and abs(existing["file_mtime"] - file_mtime) < 0.01
            and override_meta is None
        ):
            return {"id": existing["id"], "status": "unchanged"}

    meta = extract_image_metadata(file_path)
    if override_meta:
        for k, v in override_meta.items():
            if v is not None and v != "":
                meta[k] = v

    sha256 = compute_sha256(file_path)
    created_ts = datetime.fromtimestamp(file_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    loras_json = json.dumps(meta.get("loras") or [], ensure_ascii=False)

    with db_session() as conn:
        existing = conn.execute(
            "SELECT id FROM artifacts WHERE file_path = ?",
            (norm_path,),
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE artifacts SET
                    folder_id = COALESCE(?, folder_id),
                    file_name = ?,
                    file_ext = ?,
                    file_size = ?,
                    file_mtime = ?,
                    sha256 = ?,
                    width = ?,
                    height = ?,
                    model_name = ?,
                    model_arch = ?,
                    prompt = ?,
                    negative_prompt = ?,
                    natural_prompt = ?,
                    seed = ?,
                    steps = ?,
                    cfg = ?,
                    sampler = ?,
                    scheduler = ?,
                    denoise = ?,
                    loras_json = ?,
                    metadata_format = ?,
                    raw_metadata = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    folder_id,
                    file_path.name,
                    ext.lstrip("."),
                    file_size,
                    file_mtime,
                    sha256,
                    int(meta.get("width") or 0),
                    int(meta.get("height") or 0),
                    str(meta.get("model_name") or ""),
                    str(meta.get("model_arch") or ""),
                    str(meta.get("prompt") or ""),
                    str(meta.get("negative_prompt") or ""),
                    str(meta.get("natural_prompt") or ""),
                    str(meta.get("seed") or ""),
                    meta.get("steps"),
                    meta.get("cfg"),
                    str(meta.get("sampler") or ""),
                    str(meta.get("scheduler") or ""),
                    meta.get("denoise"),
                    loras_json,
                    str(meta.get("metadata_format") or ""),
                    str(meta.get("raw_metadata") or ""),
                    now,
                    existing["id"],
                ),
            )
            return {"id": int(existing["id"]), "status": "updated"}

        cur = conn.execute(
            """
            INSERT INTO artifacts (
                folder_id, file_path, file_name, file_ext, file_size, file_mtime, sha256,
                width, height, model_name, model_arch, prompt, negative_prompt, natural_prompt,
                seed, steps, cfg, sampler, scheduler, denoise, loras_json, metadata_format,
                raw_metadata, source_engine, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                folder_id,
                norm_path,
                file_path.name,
                ext.lstrip("."),
                file_size,
                file_mtime,
                sha256,
                int(meta.get("width") or 0),
                int(meta.get("height") or 0),
                str(meta.get("model_name") or ""),
                str(meta.get("model_arch") or ""),
                str(meta.get("prompt") or ""),
                str(meta.get("negative_prompt") or ""),
                str(meta.get("natural_prompt") or ""),
                str(meta.get("seed") or ""),
                meta.get("steps"),
                meta.get("cfg"),
                str(meta.get("sampler") or ""),
                str(meta.get("scheduler") or ""),
                meta.get("denoise"),
                loras_json,
                str(meta.get("metadata_format") or ""),
                str(meta.get("raw_metadata") or ""),
                source_engine,
                created_ts,
                now,
            ),
        )
        return {"id": int(cur.lastrowid), "status": "indexed"}


def scan_watched_folders(folder_id: int | None = None) -> dict[str, Any]:
    """
    Zero-copy incremental scanner across enabled watched folders.
    Loads existing file stat snapshots once per folder so scanning 10,000+ unchanged images
    performs ZERO per-file SQLite opens or PRAGMAs.
    """
    ensure_dirs()
    with db_session() as conn:
        if folder_id is not None:
            folders = conn.execute(
                "SELECT * FROM watched_folders WHERE id = ?", (folder_id,)
            ).fetchall()
        else:
            folders = conn.execute(
                "SELECT * FROM watched_folders WHERE enabled = 1"
            ).fetchall()
        folders_list = [dict(r) for r in folders]

    indexed = 0
    updated = 0
    unchanged = 0
    removed = 0
    errors: list[str] = []

    # Hoist global indexed-path snapshot ONCE outside the folder loop (avoids N full-table scans!)
    with db_session() as conn:
        all_path_rows = conn.execute("SELECT id, file_path, file_size, file_mtime, folder_id FROM artifacts").fetchall()
    global_map: dict[str, tuple[int, int, float, int | None]] = {
        r["file_path"]: (int(r["id"]), int(r["file_size"]), float(r["file_mtime"]), r["folder_id"])
        for r in all_path_rows
    }

    for folder in folders_list:
        root = Path(folder["path"])
        fid = int(folder["id"])
        if not root.exists() or not root.is_dir():
            errors.append(f"目录不存在或不可访问: {folder['path']}")
            continue

        folder_map = {
            fp: (aid, sz, mt)
            for fp, (aid, sz, mt, f_id) in global_map.items()
            if f_id == fid
        }

        seen_paths: set[str] = set()
        to_insert: list[tuple[Any, ...]] = []
        to_update: list[tuple[Any, ...]] = []
        now = utc_now()

        # Walk disk without holding DB lock; parse metadata ONLY for new or modified files
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]
            for fname in filenames:
                fp = Path(dirpath) / fname
                if fp.suffix.lower() not in IMAGE_EXTENSIONS:
                    continue
                norm = _normalize_path(fp)
                seen_paths.add(norm)
                try:
                    st = fp.stat()
                    file_size = st.st_size
                    file_mtime = st.st_mtime
                    prev = global_map.get(norm)
                    if prev and prev[1] == file_size and abs(prev[2] - file_mtime) < 0.01:
                        if norm not in folder_map:
                            to_update.append(("reattach", fid, now, prev[0]))
                            global_map[norm] = (prev[0], file_size, file_mtime, fid)
                            updated += 1
                        else:
                            unchanged += 1
                        continue

                    meta = extract_image_metadata(fp)
                    sha256 = compute_sha256(fp)
                    created_ts = datetime.fromtimestamp(file_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                    loras_json = json.dumps(meta.get("loras") or [], ensure_ascii=False)
                    ext = fp.suffix.lower().lstrip(".")

                    if prev:
                        to_update.append((
                            "full",
                            fid,
                            fp.name,
                            ext,
                            file_size,
                            file_mtime,
                            sha256,
                            int(meta.get("width") or 0),
                            int(meta.get("height") or 0),
                            str(meta.get("model_name") or ""),
                            str(meta.get("model_arch") or ""),
                            str(meta.get("prompt") or ""),
                            str(meta.get("negative_prompt") or ""),
                            str(meta.get("natural_prompt") or ""),
                            str(meta.get("seed") or ""),
                            meta.get("steps"),
                            meta.get("cfg"),
                            str(meta.get("sampler") or ""),
                            str(meta.get("scheduler") or ""),
                            meta.get("denoise"),
                            loras_json,
                            str(meta.get("metadata_format") or ""),
                            str(meta.get("raw_metadata") or ""),
                            now,
                            prev[0],
                        ))
                        global_map[norm] = (prev[0], file_size, file_mtime, fid)
                        updated += 1
                    else:
                        to_insert.append((
                            fid,
                            norm,
                            fp.name,
                            ext,
                            file_size,
                            file_mtime,
                            sha256,
                            int(meta.get("width") or 0),
                            int(meta.get("height") or 0),
                            str(meta.get("model_name") or ""),
                            str(meta.get("model_arch") or ""),
                            str(meta.get("prompt") or ""),
                            str(meta.get("negative_prompt") or ""),
                            str(meta.get("natural_prompt") or ""),
                            str(meta.get("seed") or ""),
                            meta.get("steps"),
                            meta.get("cfg"),
                            str(meta.get("sampler") or ""),
                            str(meta.get("scheduler") or ""),
                            meta.get("denoise"),
                            loras_json,
                            str(meta.get("metadata_format") or ""),
                            str(meta.get("raw_metadata") or ""),
                            "watched",
                            created_ts,
                            now,
                        ))
                        global_map[norm] = (0, file_size, file_mtime, fid)
                        indexed += 1
                except Exception as exc:
                    errors.append(f"{fname}: {exc}")

        missing_paths = [fpath for fpath in folder_map.keys() if fpath not in seen_paths]
        missing_ids = [folder_map[fpath][0] for fpath in missing_paths]
        for fpath in missing_paths:
            global_map.pop(fpath, None)

        # 3. Apply all inserts, updates, and missing-file prunes in ONE single transaction
        with db_session() as conn:
            if to_insert:
                conn.executemany(
                    """
                    INSERT OR IGNORE INTO artifacts (
                        folder_id, file_path, file_name, file_ext, file_size, file_mtime, sha256,
                        width, height, model_name, model_arch, prompt, negative_prompt, natural_prompt,
                        seed, steps, cfg, sampler, scheduler, denoise, loras_json, metadata_format,
                        raw_metadata, source_engine, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    to_insert,
                )
            for item in to_update:
                if item[0] == "reattach":
                    conn.execute(
                        "UPDATE artifacts SET folder_id = ?, updated_at = ? WHERE id = ?",
                        (item[1], item[2], item[3]),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE artifacts SET
                            folder_id = ?, file_name = ?, file_ext = ?, file_size = ?, file_mtime = ?,
                            sha256 = ?, width = ?, height = ?, model_name = ?, model_arch = ?,
                            prompt = ?, negative_prompt = ?, natural_prompt = ?, seed = ?, steps = ?,
                            cfg = ?, sampler = ?, scheduler = ?, denoise = ?, loras_json = ?,
                            metadata_format = ?, raw_metadata = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        item[1:],
                    )
            if missing_ids:
                conn.executemany("DELETE FROM artifacts WHERE id = ?", [(i,) for i in missing_ids])
                removed += len(missing_ids)
            conn.execute(
                "UPDATE watched_folders SET last_scanned_at = ? WHERE id = ?",
                (utc_now(), fid),
            )

    return {
        "folders_scanned": len(folders_list),
        "indexed": indexed,
        "updated": updated,
        "unchanged": unchanged,
        "removed": removed,
        "errors": errors[:20],
    }


def get_or_create_thumbnail(file_path: Path, sha256: str, width: int = 400) -> Path:
    """Generate and cache a compact WebP thumbnail keyed by content hash (shared across duplicates)."""
    ensure_dirs()
    width = max(120, min(960, width))
    key = sha256[:24] if sha256 else hashlib.md5(str(file_path).encode()).hexdigest()[:24]
    thumb_path = THUMB_CACHE_DIR / f"{key}_{width}.webp"

    if thumb_path.exists():
        # Touch mtime lazily for LRU tracking (only if older than 1 hour to minimize disk writes)
        try:
            st = thumb_path.stat()
            if (datetime.now().timestamp() - st.st_mtime) > 3600:
                os.utime(thumb_path, None)
        except OSError:
            pass
        return thumb_path

    tmp_path = THUMB_CACHE_DIR / f".tmp_{key}_{width}_{os.getpid()}.webp"
    with Image.open(file_path) as img:
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGB")
        img.thumbnail((width, width * 2), Image.Resampling.LANCZOS)
        img.save(tmp_path, format="WEBP", quality=78, method=4)
    os.replace(tmp_path, thumb_path)
    enforce_thumb_cache_quota()
    return thumb_path


def enforce_thumb_cache_quota() -> int:
    """Evict least-recently-used thumbnails when cache exceeds configured MB cap."""
    settings = get_settings()
    try:
        max_mb = max(32, int(settings.get("thumb_cache_max_mb", "256")))
    except ValueError:
        max_mb = 256
    max_bytes = max_mb * 1024 * 1024

    if not THUMB_CACHE_DIR.exists():
        return 0
    files: list[tuple[float, int, Path]] = []
    total = 0
    for p in THUMB_CACHE_DIR.iterdir():
        if p.is_file() and not p.name.startswith(".tmp_"):
            try:
                st = p.stat()
                total += st.st_size
                files.append((st.st_mtime, st.st_size, p))
            except OSError:
                continue
    if total <= max_bytes:
        return 0

    files.sort(key=lambda item: item[0])  # oldest first
    freed = 0
    target = int(max_bytes * 0.8)
    for _mtime, size, p in files:
        if total <= target:
            break
        try:
            p.unlink(missing_ok=True)
            total -= size
            freed += size
        except OSError:
            continue
    return freed


def purge_thumb_cache() -> dict[str, Any]:
    count = 0
    freed = 0
    if THUMB_CACHE_DIR.exists():
        for p in THUMB_CACHE_DIR.iterdir():
            if p.is_file():
                try:
                    freed += p.stat().st_size
                    p.unlink(missing_ok=True)
                    count += 1
                except OSError:
                    continue
    return {"deleted_files": count, "freed_bytes": freed}


def get_disk_usage_stats() -> dict[str, Any]:
    """Compute exact disk footprint of originals, thumbnails, SQLite DB, trash, and reclaimable duplicate space."""
    with db_session() as conn:
        active_row = conn.execute(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(file_size), 0) AS total FROM artifacts WHERE is_trashed = 0"
        ).fetchone()
        trash_row = conn.execute(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(file_size), 0) AS total FROM artifacts WHERE is_trashed = 1"
        ).fetchone()
        png_row = conn.execute(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(file_size), 0) AS total FROM artifacts WHERE is_trashed = 0 AND file_ext = 'png'"
        ).fetchone()
        dup_rows = conn.execute(
            """
            SELECT sha256, COUNT(*) AS cnt, MAX(file_size) AS size_each
            FROM artifacts
            WHERE sha256 != '' AND is_trashed = 0
            GROUP BY sha256
            HAVING COUNT(*) > 1
            """
        ).fetchall()

        # Check physical inode/file-index deduplication so already-hardlinked files aren't double-counted!
        dup_groups = 0
        dup_reclaimable_bytes = 0
        hardlinked_saved_bytes = 0
        for row in dup_rows:
            members = conn.execute(
                "SELECT file_path, file_size FROM artifacts WHERE sha256 = ? AND is_trashed = 0",
                (row["sha256"],),
            ).fetchall()
            seen_inodes: set[tuple[int, int]] = set()
            unique_physical = 0
            for m in members:
                try:
                    st = os.stat(m["file_path"])
                    inode_key = (st.st_dev, st.st_ino)
                    if inode_key not in seen_inodes:
                        seen_inodes.add(inode_key)
                        unique_physical += 1
                    else:
                        hardlinked_saved_bytes += m["file_size"]
                except OSError:
                    continue
            if unique_physical > 1:
                dup_groups += 1
                dup_reclaimable_bytes += (unique_physical - 1) * int(row["size_each"] or 0)

    thumb_bytes = 0
    thumb_count = 0
    if THUMB_CACHE_DIR.exists():
        for p in THUMB_CACHE_DIR.iterdir():
            if p.is_file():
                try:
                    thumb_bytes += p.stat().st_size
                    thumb_count += 1
                except OSError:
                    pass

    db_bytes = 0
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(DB_PATH) + suffix)
        if p.exists():
            try:
                db_bytes += p.stat().st_size
            except OSError:
                pass

    disk_free = 0
    disk_total = 0
    try:
        usage = shutil.disk_usage(DEFAULT_OUTPUT_DIR)
        disk_free = usage.free
        disk_total = usage.total
    except OSError:
        pass

    return {
        "active_count": int(active_row["cnt"]),
        "active_bytes": int(active_row["total"]),
        "trash_count": int(trash_row["cnt"]),
        "trash_bytes": int(trash_row["total"]),
        "png_count": int(png_row["cnt"]),
        "png_bytes": int(png_row["total"]),
        "thumb_count": thumb_count,
        "thumb_bytes": thumb_bytes,
        "db_bytes": db_bytes,
        "duplicate_groups": dup_groups,
        "duplicate_reclaimable_bytes": dup_reclaimable_bytes,
        "hardlinked_saved_bytes": hardlinked_saved_bytes,
        "disk_free_bytes": disk_free,
        "disk_total_bytes": disk_total,
    }


def find_duplicate_groups() -> list[dict[str, Any]]:
    """Return duplicate groups where >1 distinct physical copy exists on disk."""
    with db_session() as conn:
        dup_hashes = conn.execute(
            """
            SELECT sha256, COUNT(*) AS cnt
            FROM artifacts
            WHERE sha256 != '' AND is_trashed = 0
            GROUP BY sha256
            HAVING COUNT(*) > 1
            ORDER BY SUM(file_size) DESC
            """
        ).fetchall()

        groups: list[dict[str, Any]] = []
        for dh in dup_hashes:
            rows = conn.execute(
                """
                SELECT id, file_path, file_name, file_size, width, height, is_favorite, rating, created_at
                FROM artifacts
                WHERE sha256 = ? AND is_trashed = 0
                ORDER BY is_favorite DESC, created_at ASC
                """,
                (dh["sha256"],),
            ).fetchall()
            items = []
            inodes: set[tuple[int, int]] = set()
            for r in rows:
                d = dict(r)
                d["is_favorite"] = bool(d["is_favorite"])
                try:
                    st = os.stat(d["file_path"])
                    inode_key = (st.st_dev, st.st_ino)
                    d["already_hardlinked"] = inode_key in inodes
                    inodes.add(inode_key)
                except OSError:
                    d["already_hardlinked"] = False
                items.append(d)

            physical_copies = sum(1 for x in items if not x["already_hardlinked"])
            if physical_copies > 1:
                reclaimable = (physical_copies - 1) * int(items[0]["file_size"])
                groups.append({
                    "sha256": dh["sha256"],
                    "count": len(items),
                    "physical_copies": physical_copies,
                    "reclaimable_bytes": reclaimable,
                    "items": items,
                })
        return groups


def deduplicate_artifacts(
    mode: str = "hardlink",
    keep_strategy: str = "favorited_or_oldest",
    hashes: list[str] | None = None,
) -> dict[str, Any]:
    """Reclaim duplicate disk space via NTFS/APFS hardlink replacement, soft-trash, or permanent delete."""
    groups = find_duplicate_groups()
    if hashes is not None:
        allowed = set(hashes)
        groups = [g for g in groups if g["sha256"] in allowed]

    processed_files = 0
    freed_bytes = 0
    trashed_bytes = 0
    errors: list[str] = []

    for group in groups:
        items = list(group["items"])
        if keep_strategy == "oldest":
            items.sort(key=lambda x: x["created_at"])
        elif keep_strategy == "newest":
            items.sort(key=lambda x: x["created_at"], reverse=True)
        else:
            items.sort(key=lambda x: (-(1 if x["is_favorite"] else 0), x["created_at"]))

        primary = items[0]
        primary_path = Path(primary["file_path"])
        if not primary_path.exists():
            continue
        primary_stat = os.stat(primary_path)

        for dup in items[1:]:
            dup_path = Path(dup["file_path"])
            if not dup_path.exists():
                continue
            try:
                dup_stat = os.stat(dup_path)
                if (dup_stat.st_dev, dup_stat.st_ino) == (primary_stat.st_dev, primary_stat.st_ino):
                    continue  # Already hardlinked

                if mode == "hardlink":
                    if dup_stat.st_dev != primary_stat.st_dev:
                        errors.append(
                            f"跨磁盘无法创建硬链接 ({dup_path.name} 与 {primary_path.name} 不在同一分区)，请改用移入回收站或删除。"
                        )
                        continue
                    tmp_link = dup_path.with_name(f".koma_hl_{dup_path.name}")
                    if tmp_link.exists():
                        tmp_link.unlink()
                    os.link(primary_path, tmp_link)
                    os.replace(tmp_link, dup_path)
                    processed_files += 1
                    if dup_stat.st_nlink == 1:
                        freed_bytes += int(dup["file_size"])
                elif mode == "trash":
                    with db_session() as conn:
                        conn.execute(
                            "UPDATE artifacts SET is_trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?",
                            (utc_now(), utc_now(), dup["id"]),
                        )
                    processed_files += 1
                    trashed_bytes += int(dup["file_size"])
                elif mode == "delete":
                    nlink = dup_stat.st_nlink
                    dup_path.unlink(missing_ok=True)
                    with db_session() as conn:
                        conn.execute("DELETE FROM artifacts WHERE id = ?", (dup["id"],))
                    processed_files += 1
                    if nlink == 1:
                        freed_bytes += int(dup["file_size"])
            except Exception as exc:
                errors.append(f"{dup_path.name}: {exc}")

    return {
        "mode": mode,
        "processed_files": processed_files,
        "freed_bytes": freed_bytes,
        "trashed_bytes": trashed_bytes,
        "errors": errors[:20],
    }


def _pick_unique_webp_path(src_path: Path) -> Path:
    """Pick a WebP destination path guaranteed not to collide on disk OR in SQLite (exact check, no LIKE wildcards)."""
    candidate = src_path.with_suffix(".webp")
    idx = 1
    with db_session() as conn:
        while True:
            norm_cand = _normalize_path(candidate)
            in_db = conn.execute(
                "SELECT 1 FROM artifacts WHERE LOWER(file_path) = LOWER(?) LIMIT 1",
                (norm_cand,),
            ).fetchone()
            if not candidate.exists() and in_db is None:
                return candidate
            candidate = src_path.with_name(f"{src_path.stem}_opt{idx}.webp")
            idx += 1


def convert_artifact_to_webp(
    artifact_id: int,
    lossless: bool = False,
    quality: int = 92,
) -> dict[str, Any]:
    """
    Convert a PNG artifact to WebP while:
    1) Losslessly preserving Chinese/Unicode prompt metadata via pure-ASCII JSON (ensure_ascii=True) in EXIF 0x010E,
    2) Preserving ComfyUI raw_metadata workflow graph when within EXIF size limits,
    3) Updating SQLite BEFORE deleting the original PNG so failures can never lose the source image.
    """
    with db_session() as conn:
        row = conn.execute("SELECT * FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        if not row:
            raise ValueError("Artifact not found")
        art = dict(row)

    src_path = Path(art["file_path"])
    if not src_path.exists():
        raise FileNotFoundError(f"文件不存在: {src_path}")
    if src_path.suffix.lower() == ".webp":
        return {"id": artifact_id, "skipped": True, "saved_bytes": 0, "new_path": str(src_path)}

    dst_path = _pick_unique_webp_path(src_path)
    old_size = src_path.stat().st_size

    meta_payload: dict[str, Any] = {
        "_koma_webp": True,
        "model_name": art["model_name"],
        "model_arch": art["model_arch"],
        "prompt": art["prompt"],
        "negative_prompt": art["negative_prompt"],
        "natural_prompt": art["natural_prompt"],
        "seed": art["seed"],
        "steps": art["steps"],
        "cfg": art["cfg"],
        "sampler": art["sampler"],
        "scheduler": art["scheduler"],
        "denoise": art["denoise"],
        "loras": json.loads(art["loras_json"] or "[]"),
        "metadata_format": art["metadata_format"] or "koma",
    }
    raw_meta = str(art.get("raw_metadata") or "")
    if raw_meta:
        # Include compact ComfyUI workflow graph if ASCII-escaped size stays safely under 60KB EXIF cap
        candidate_with_raw = {**meta_payload, "raw_metadata": raw_meta}
        encoded_with_raw = json.dumps(candidate_with_raw, ensure_ascii=True, separators=(",", ":"))
        if len(encoded_with_raw.encode("ascii")) <= 58000:
            exif_json = encoded_with_raw
        else:
            exif_json = json.dumps(meta_payload, ensure_ascii=True, separators=(",", ":"))
    else:
        exif_json = json.dumps(meta_payload, ensure_ascii=True, separators=(",", ":"))

    with Image.open(src_path) as img:
        exif = img.getexif()
        exif[0x010E] = exif_json
        img.save(
            dst_path,
            format="WEBP",
            lossless=lossless,
            quality=quality,
            method=5,
            exif=exif.tobytes(),
        )

    new_size = dst_path.stat().st_size
    if new_size >= old_size:
        dst_path.unlink(missing_ok=True)
        return {"id": artifact_id, "skipped": True, "saved_bytes": 0, "reason": "转换后体积未减小，已保留原图"}

    new_sha = compute_sha256(dst_path)
    new_mtime = dst_path.stat().st_mtime
    norm_dst = _normalize_path(dst_path)

    # Atomically move src_path aside BEFORE touching SQLite so Windows locked files fail cleanly
    # without leaving duplicate PNG + WebP files or misreporting saved_bytes!
    bak_path = src_path.with_name(f".koma_bak_{os.getpid()}_{src_path.name}")
    try:
        os.replace(src_path, bak_path)
    except OSError as exc:
        dst_path.unlink(missing_ok=True)
        raise PermissionError(f"原图正被其他程序占用，已跳过转换 ({src_path.name}): {exc}")

    # Commit DB update; if DB fails, seamlessly restore bak_path -> src_path and remove dst_path!
    try:
        with db_session() as conn:
            conn.execute(
                """
                UPDATE artifacts
                SET file_path = ?, file_name = ?, file_ext = 'webp',
                    file_size = ?, file_mtime = ?, sha256 = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    norm_dst,
                    dst_path.name,
                    new_size,
                    new_mtime,
                    new_sha,
                    utc_now(),
                    artifact_id,
                ),
            )
    except Exception:
        try:
            os.replace(bak_path, src_path)
        except OSError:
            pass
        dst_path.unlink(missing_ok=True)
        raise

    try:
        bak_path.unlink(missing_ok=True)
    except OSError:
        pass

    return {
        "id": artifact_id,
        "skipped": False,
        "old_bytes": old_size,
        "new_bytes": new_size,
        "saved_bytes": old_size - new_size,
        "new_path": norm_dst,
    }


def generate_extra_model_paths_yaml(base_path: str, include_a1111_style: bool = True) -> str:
    """Generate a ready-to-use ComfyUI extra_model_paths.yaml so ComfyUI & Forge/A1111 share one single model folder."""
    cleaned = base_path.strip().rstrip("\\/")
    yaml_quoted = "'" + cleaned.replace("'", "''") + "'"
    a1111_quoted = "'" + (cleaned + "\\stable-diffusion-webui").replace("'", "''") + "'"
    lines = [
        "# Koma 生成的 ComfyUI 模型路径复用配置 (extra_model_paths.yaml)",
        "# 使用方式：将此文件保存到 ComfyUI 根目录，重命名为 extra_model_paths.yaml 并重启 ComfyUI。",
        "# 效果：Illustrious-XL 底模、Anima UNET/Qwen 编码器、VAE 与 LoRA 只需存一份，磁盘空间 100% 复用！",
        "",
        "koma_shared_models:",
        f"    base_path: {yaml_quoted}",
        "    is_default: true",
        "    checkpoints: checkpoints/",
        "    diffusion_models: |",
        "        diffusion_models/",
        "        unet/",
        "    unet: unet/",
        "    text_encoders: |",
        "        text_encoders/",
        "        clip/",
        "    clip: clip/",
        "    vae: vae/",
        "    loras: loras/",
        "    embeddings: embeddings/",
        "    controlnet: controlnet/",
        "    upscale_models: upscale_models/",
        "    clip_vision: clip_vision/",
    ]
    if include_a1111_style:
        lines.extend([
            "",
            "# 若你同时安装了 SD WebUI / Forge，可取消下方注释直接复用其 models 目录：",
            "# a1111_forge_shared:",
            f"#     base_path: {a1111_quoted}",
            "#     checkpoints: models/Stable-diffusion",
            "#     loras: models/Lora",
            "#     vae: models/VAE",
            "#     embeddings: embeddings",
            "#     controlnet: models/ControlNet",
        ])
    return "\n".join(lines) + "\n"
