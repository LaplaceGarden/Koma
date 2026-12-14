from __future__ import annotations

import json
import re
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from ..db import db_session, utc_now
from ..dict_updater import dict_update_manager
from ..metadata_parser import parse_weighted_prompt_tags
from ..tag_dict import tag_dictionary
from ..schemas import (
    BatchImportTagsRequest,
    CategoryCreate,
    CategoryUpdate,
    PresetCreate,
    PresetUpdate,
    TagCreate,
    TagLibraryImportPayload,
    TagUpdate,
)

router = APIRouter(prefix="/api/tags", tags=["tags"])


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9\u4e00-\u9fff]+", "-", name.strip().lower()).strip("-")
    return slug or f"cat-{abs(hash(name)) % 100000}"


def _serialize_preset(row: Any) -> dict[str, Any]:
    d = dict(row)
    return {
        "id": d["id"],
        "name": d["name"],
        "description": d["description"],
        "model_arch": d["model_arch"],
        "positive_tags": json.loads(d["positive_tags_json"] or "[]"),
        "natural_prompt": d["natural_prompt"],
        "negative_tags": json.loads(d["negative_tags_json"] or "[]"),
        "params": json.loads(d["params_json"] or "{}"),
        "created_at": d["created_at"],
        "updated_at": d["updated_at"],
    }


# ---------- Offline Local Dictionary (Multi-source Danbooru EN <-> ZH) ----------

class DictLookupRequest(BaseModel):
    texts: list[str]


class DictUpdateRequest(BaseModel):
    source_ids: list[str] | None = None
    mirror_prefix: str = ""


@router.get("/dict/status")
def dict_status() -> dict[str, Any]:
    return dict_update_manager.full_status()


@router.get("/dict/search")
def dict_search(q: str = "", limit: int = Query(default=15, ge=1, le=50)) -> list[dict[str, Any]]:
    return tag_dictionary.search(q, limit=limit)


@router.post("/dict/lookup")
def dict_lookup(payload: DictLookupRequest) -> dict[str, str]:
    return tag_dictionary.lookup_batch(payload.texts[:500])


@router.post("/dict/reload")
def dict_reload() -> dict[str, Any]:
    tag_dictionary.reload()
    return dict_update_manager.full_status()


@router.post("/dict/update")
def dict_update(payload: DictUpdateRequest) -> dict[str, Any]:
    try:
        return dict_update_manager.start_update(
            source_ids=payload.source_ids,
            mirror_prefix=payload.mirror_prefix,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/dict/update-status")
def dict_update_status() -> dict[str, Any]:
    return dict_update_manager.get_update_state()


@router.delete("/dict/sources/{source_id}")
def dict_reset_source(source_id: str) -> dict[str, Any]:
    try:
        return dict_update_manager.reset_source(source_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------- Categories CRUD ----------

@router.get("/categories")
def list_categories() -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT c.*, COUNT(t.id) AS tag_count
            FROM tag_categories c
            LEFT JOIN prompt_tags t ON t.category_id = c.id
            GROUP BY c.id
            ORDER BY c.sort_order ASC, c.id ASC
            """
        ).fetchall()
        return [dict(r) for r in rows]


@router.post("/categories")
def create_category(payload: CategoryCreate) -> dict[str, Any]:
    now = utc_now()
    slug = _slugify(payload.slug or payload.name)
    with db_session() as conn:
        exists = conn.execute(
            "SELECT id FROM tag_categories WHERE name = ? OR slug = ?",
            (payload.name.strip(), slug),
        ).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="分类名称或标识已存在")
        cur = conn.execute(
            """
            INSERT INTO tag_categories (name, slug, description, color_token, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (payload.name.strip(), slug, payload.description.strip(), payload.color_token, payload.sort_order, now, now),
        )
        row = conn.execute("SELECT *, 0 AS tag_count FROM tag_categories WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)


@router.patch("/categories/{category_id}")
def update_category(category_id: int, payload: CategoryUpdate) -> dict[str, Any]:
    now = utc_now()
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM tag_categories WHERE id = ?", (category_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="分类不存在")

        name = payload.name.strip() if payload.name is not None else existing["name"]
        desc = payload.description.strip() if payload.description is not None else existing["description"]
        color = payload.color_token if payload.color_token is not None else existing["color_token"]
        sort_order = payload.sort_order if payload.sort_order is not None else existing["sort_order"]

        dup = conn.execute(
            "SELECT id FROM tag_categories WHERE name = ? AND id != ?", (name, category_id)
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail="分类名称已被占用")

        conn.execute(
            """
            UPDATE tag_categories
            SET name = ?, description = ?, color_token = ?, sort_order = ?, updated_at = ?
            WHERE id = ?
            """,
            (name, desc, color, sort_order, now, category_id),
        )
        row = conn.execute(
            """
            SELECT c.*, COUNT(t.id) AS tag_count
            FROM tag_categories c
            LEFT JOIN prompt_tags t ON t.category_id = c.id
            WHERE c.id = ?
            GROUP BY c.id
            """,
            (category_id,),
        ).fetchone()
        return dict(row)


@router.delete("/categories/{category_id}")
def delete_category(
    category_id: int,
    move_to_category_id: Optional[int] = Query(default=None),
) -> dict[str, Any]:
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM tag_categories WHERE id = ?", (category_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="分类不存在")

        if move_to_category_id is not None:
            if move_to_category_id == category_id:
                raise HTTPException(status_code=400, detail="目标分类不能与当前分类相同")
            target = conn.execute("SELECT id FROM tag_categories WHERE id = ?", (move_to_category_id,)).fetchone()
            if not target:
                raise HTTPException(status_code=404, detail="目标迁移分类不存在")
            conn.execute(
                "UPDATE prompt_tags SET category_id = ?, updated_at = ? WHERE category_id = ?",
                (move_to_category_id, utc_now(), category_id),
            )

        conn.execute("DELETE FROM tag_categories WHERE id = ?", (category_id,))
        return {"ok": True, "deleted_id": category_id}


# ---------- Prompt Tags CRUD ----------

@router.get("")
def list_tags(
    q: str = "",
    category_id: Optional[int] = None,
    polarity: Optional[str] = None,
    model_hint: Optional[str] = None,
    favorite_only: bool = False,
    sort: str = "popular",
) -> list[dict[str, Any]]:
    where: list[str] = []
    params: list[Any] = []

    if q.strip():
        like = f"%{q.strip()}%"
        where.append("(t.text LIKE ? OR t.label_zh LIKE ? OR t.notes LIKE ?)")
        params.extend([like, like, like])
    if category_id is not None:
        where.append("t.category_id = ?")
        params.append(category_id)
    if polarity in ("positive", "negative"):
        where.append("t.polarity = ?")
        params.append(polarity)
    if model_hint in ("illustrious", "anima", "both"):
        if model_hint == "both":
            where.append("t.model_hint = 'both'")
        else:
            where.append("(t.model_hint = ? OR t.model_hint = 'both')")
            params.append(model_hint)
    if favorite_only:
        where.append("t.is_favorite = 1")

    order_map = {
        "popular": "t.is_favorite DESC, t.use_count DESC, c.sort_order ASC, t.text ASC",
        "name": "t.text ASC",
        "recent": "t.updated_at DESC, t.id DESC",
        "category": "c.sort_order ASC, t.is_favorite DESC, t.text ASC",
    }
    order_sql = order_map.get(sort, order_map["popular"])
    where_sql = ("WHERE " + " AND ".join(where)) if where else ""

    with db_session() as conn:
        rows = conn.execute(
            f"""
            SELECT t.*, c.name AS category_name, c.slug AS category_slug, c.color_token AS color_token
            FROM prompt_tags t
            JOIN tag_categories c ON c.id = t.category_id
            {where_sql}
            ORDER BY {order_sql}
            """,
            params,
        ).fetchall()
        res = []
        for r in rows:
            d = dict(r)
            d["is_favorite"] = bool(d["is_favorite"])
            res.append(d)
        return res


@router.post("")
def create_tag(payload: TagCreate) -> dict[str, Any]:
    now = utc_now()
    text = payload.text.strip()
    with db_session() as conn:
        cat = conn.execute("SELECT id FROM tag_categories WHERE id = ?", (payload.category_id,)).fetchone()
        if not cat:
            raise HTTPException(status_code=404, detail="所选分类不存在")
        dup = conn.execute(
            "SELECT id FROM prompt_tags WHERE LOWER(text) = LOWER(?) AND polarity = ?",
            (text, payload.polarity),
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail=f"标签 '{text}' 在该极性下已存在")
        label_zh = payload.label_zh.strip() or tag_dictionary.lookup(text)
        cur = conn.execute(
            """
            INSERT INTO prompt_tags
            (category_id, text, label_zh, polarity, default_weight, model_hint, notes, is_favorite, use_count, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                payload.category_id,
                text,
                label_zh,
                payload.polarity,
                round(float(payload.default_weight), 2),
                payload.model_hint,
                payload.notes.strip(),
                1 if payload.is_favorite else 0,
                now,
                now,
            ),
        )
        row = conn.execute(
            """
            SELECT t.*, c.name AS category_name, c.slug AS category_slug, c.color_token AS color_token
            FROM prompt_tags t
            JOIN tag_categories c ON c.id = t.category_id
            WHERE t.id = ?
            """,
            (cur.lastrowid,),
        ).fetchone()
        d = dict(row)
        d["is_favorite"] = bool(d["is_favorite"])
        return d


@router.patch("/{tag_id}")
def update_tag(tag_id: int, payload: TagUpdate) -> dict[str, Any]:
    now = utc_now()
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM prompt_tags WHERE id = ?", (tag_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="标签不存在")

        cat_id = payload.category_id if payload.category_id is not None else existing["category_id"]
        text = payload.text.strip() if payload.text is not None else existing["text"]
        label_zh = payload.label_zh.strip() if payload.label_zh is not None else existing["label_zh"]
        polarity = payload.polarity if payload.polarity is not None else existing["polarity"]
        weight = round(float(payload.default_weight), 2) if payload.default_weight is not None else existing["default_weight"]
        hint = payload.model_hint if payload.model_hint is not None else existing["model_hint"]
        notes = payload.notes.strip() if payload.notes is not None else existing["notes"]
        is_fav = (1 if payload.is_favorite else 0) if payload.is_favorite is not None else existing["is_favorite"]

        cat = conn.execute("SELECT id FROM tag_categories WHERE id = ?", (cat_id,)).fetchone()
        if not cat:
            raise HTTPException(status_code=404, detail="目标分类不存在")

        dup = conn.execute(
            "SELECT id FROM prompt_tags WHERE LOWER(text) = LOWER(?) AND polarity = ? AND id != ?",
            (text, polarity, tag_id),
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail=f"标签 '{text}' 在该极性下已存在")

        conn.execute(
            """
            UPDATE prompt_tags
            SET category_id = ?, text = ?, label_zh = ?, polarity = ?, default_weight = ?,
                model_hint = ?, notes = ?, is_favorite = ?, updated_at = ?
            WHERE id = ?
            """,
            (cat_id, text, label_zh, polarity, weight, hint, notes, is_fav, now, tag_id),
        )
        row = conn.execute(
            """
            SELECT t.*, c.name AS category_name, c.slug AS category_slug, c.color_token AS color_token
            FROM prompt_tags t
            JOIN tag_categories c ON c.id = t.category_id
            WHERE t.id = ?
            """,
            (tag_id,),
        ).fetchone()
        d = dict(row)
        d["is_favorite"] = bool(d["is_favorite"])
        return d


@router.delete("/{tag_id}")
def delete_tag(tag_id: int) -> dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM prompt_tags WHERE id = ?", (tag_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="标签不存在")
        return {"ok": True, "deleted_id": tag_id}


@router.post("/batch-import")
def batch_import_tags(payload: BatchImportTagsRequest) -> dict[str, Any]:
    parsed = parse_weighted_prompt_tags(payload.raw_prompt)
    if not parsed:
        return {"created": 0, "skipped": 0, "tags": []}

    now = utc_now()
    created_ids: list[int] = []
    skipped = 0

    with db_session() as conn:
        cat = conn.execute("SELECT id FROM tag_categories WHERE id = ?", (payload.category_id,)).fetchone()
        if not cat:
            raise HTTPException(status_code=404, detail="所选分类不存在")

        for item in parsed:
            exists = conn.execute(
                "SELECT id FROM prompt_tags WHERE LOWER(text) = LOWER(?) AND polarity = ?",
                (item["text"], payload.polarity),
            ).fetchone()
            if exists:
                skipped += 1
                continue
            auto_zh = tag_dictionary.lookup(item["text"])
            cur = conn.execute(
                """
                INSERT INTO prompt_tags
                (category_id, text, label_zh, polarity, default_weight, model_hint, notes, is_favorite, use_count, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, '', 0, 0, ?, ?)
                """,
                (
                    payload.category_id,
                    item["text"],
                    auto_zh,
                    payload.polarity,
                    item["weight"],
                    payload.model_hint,
                    now,
                    now,
                ),
            )
            created_ids.append(int(cur.lastrowid))

    return {"created": len(created_ids), "skipped": skipped, "parsed_total": len(parsed)}


@router.get("/export")
def export_library() -> dict[str, Any]:
    with db_session() as conn:
        cats = [dict(r) for r in conn.execute("SELECT * FROM tag_categories ORDER BY sort_order ASC, id ASC").fetchall()]
        tags = [
            dict(r)
            for r in conn.execute(
                """
                SELECT t.*, c.slug AS category_slug
                FROM prompt_tags t
                JOIN tag_categories c ON c.id = t.category_id
                ORDER BY t.id ASC
                """
            ).fetchall()
        ]
        presets = [_serialize_preset(r) for r in conn.execute("SELECT * FROM prompt_presets ORDER BY id ASC").fetchall()]
    return {
        "schema_version": 1,
        "exported_at": utc_now(),
        "categories": cats,
        "tags": tags,
        "presets": presets,
    }


@router.post("/import")
def import_library(payload: TagLibraryImportPayload) -> dict[str, Any]:
    now = utc_now()
    cats_added = 0
    tags_added = 0
    presets_added = 0

    with db_session() as conn:
        slug_to_id: dict[str, int] = {
            r["slug"]: int(r["id"]) for r in conn.execute("SELECT id, slug FROM tag_categories").fetchall()
        }
        for c in payload.categories:
            name = str(c.get("name", "")).strip()
            if not name:
                continue
            slug = _slugify(str(c.get("slug") or name))
            if slug in slug_to_id:
                continue
            existing_name = conn.execute("SELECT id FROM tag_categories WHERE name = ?", (name,)).fetchone()
            if existing_name:
                slug_to_id[slug] = int(existing_name["id"])
                continue
            cur = conn.execute(
                """
                INSERT INTO tag_categories (name, slug, description, color_token, sort_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    name,
                    slug,
                    str(c.get("description", "")),
                    str(c.get("color_token", "cyan")),
                    int(c.get("sort_order", 100)),
                    now,
                    now,
                ),
            )
            slug_to_id[slug] = int(cur.lastrowid)
            cats_added += 1

        default_cat_row = conn.execute("SELECT id FROM tag_categories ORDER BY sort_order ASC, id ASC LIMIT 1").fetchone()
        default_cat_id = int(default_cat_row["id"]) if default_cat_row else None

        for t in payload.tags:
            text = str(t.get("text", "")).strip()
            if not text or default_cat_id is None:
                continue
            polarity = t.get("polarity", "positive")
            if polarity not in ("positive", "negative"):
                polarity = "positive"
            cat_id = slug_to_id.get(str(t.get("category_slug", "")), default_cat_id)
            exists = conn.execute(
                "SELECT id FROM prompt_tags WHERE LOWER(text) = LOWER(?) AND polarity = ?",
                (text, polarity),
            ).fetchone()
            if exists:
                continue
            hint = t.get("model_hint", "both")
            if hint not in ("both", "illustrious", "anima"):
                hint = "both"
            imported_zh = str(t.get("label_zh", "")).strip() or tag_dictionary.lookup(text)
            conn.execute(
                """
                INSERT INTO prompt_tags
                (category_id, text, label_zh, polarity, default_weight, model_hint, notes, is_favorite, use_count, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cat_id,
                    text,
                    imported_zh,
                    polarity,
                    float(t.get("default_weight", 1.0)),
                    hint,
                    str(t.get("notes", "")),
                    1 if t.get("is_favorite") else 0,
                    int(t.get("use_count", 0)),
                    now,
                    now,
                ),
            )
            tags_added += 1

        for p in payload.presets:
            name = str(p.get("name", "")).strip()
            if not name:
                continue
            exists = conn.execute("SELECT id FROM prompt_presets WHERE name = ?", (name,)).fetchone()
            if exists:
                continue
            conn.execute(
                """
                INSERT INTO prompt_presets
                (name, description, model_arch, positive_tags_json, natural_prompt, negative_tags_json, params_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    name,
                    str(p.get("description", "")),
                    str(p.get("model_arch", "illustrious")),
                    json.dumps(p.get("positive_tags", []), ensure_ascii=False),
                    str(p.get("natural_prompt", "")),
                    json.dumps(p.get("negative_tags", []), ensure_ascii=False),
                    json.dumps(p.get("params", {}), ensure_ascii=False),
                    now,
                    now,
                ),
            )
            presets_added += 1

    return {"categories_added": cats_added, "tags_added": tags_added, "presets_added": presets_added}


# ---------- Prompt Presets CRUD ----------

@router.get("/presets")
def list_presets() -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute("SELECT * FROM prompt_presets ORDER BY updated_at DESC, id DESC").fetchall()
        return [_serialize_preset(r) for r in rows]


@router.post("/presets")
def create_preset(payload: PresetCreate) -> dict[str, Any]:
    now = utc_now()
    with db_session() as conn:
        exists = conn.execute("SELECT id FROM prompt_presets WHERE name = ?", (payload.name.strip(),)).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="预设名称已存在")
        cur = conn.execute(
            """
            INSERT INTO prompt_presets
            (name, description, model_arch, positive_tags_json, natural_prompt, negative_tags_json, params_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.name.strip(),
                payload.description.strip(),
                payload.model_arch,
                json.dumps([t.model_dump() for t in payload.positive_tags], ensure_ascii=False),
                payload.natural_prompt,
                json.dumps([t.model_dump() for t in payload.negative_tags], ensure_ascii=False),
                json.dumps(payload.params, ensure_ascii=False),
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM prompt_presets WHERE id = ?", (cur.lastrowid,)).fetchone()
        return _serialize_preset(row)


@router.patch("/presets/{preset_id}")
def update_preset(preset_id: int, payload: PresetUpdate) -> dict[str, Any]:
    now = utc_now()
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM prompt_presets WHERE id = ?", (preset_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="预设不存在")
        name = payload.name.strip() if payload.name is not None else existing["name"]
        dup = conn.execute(
            "SELECT id FROM prompt_presets WHERE name = ? AND id != ?", (name, preset_id)
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail="预设名称已被占用")
        desc = payload.description.strip() if payload.description is not None else existing["description"]
        arch = payload.model_arch if payload.model_arch is not None else existing["model_arch"]
        pos_json = (
            json.dumps([t.model_dump() for t in payload.positive_tags], ensure_ascii=False)
            if payload.positive_tags is not None
            else existing["positive_tags_json"]
        )
        nat = payload.natural_prompt if payload.natural_prompt is not None else existing["natural_prompt"]
        neg_json = (
            json.dumps([t.model_dump() for t in payload.negative_tags], ensure_ascii=False)
            if payload.negative_tags is not None
            else existing["negative_tags_json"]
        )
        params_json = (
            json.dumps(payload.params, ensure_ascii=False)
            if payload.params is not None
            else existing["params_json"]
        )
        conn.execute(
            """
            UPDATE prompt_presets
            SET name = ?, description = ?, model_arch = ?, positive_tags_json = ?,
                natural_prompt = ?, negative_tags_json = ?, params_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (name, desc, arch, pos_json, nat, neg_json, params_json, now, preset_id),
        )
        row = conn.execute("SELECT * FROM prompt_presets WHERE id = ?", (preset_id,)).fetchone()
        return _serialize_preset(row)


@router.delete("/presets/{preset_id}")
def delete_preset(preset_id: int) -> dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM prompt_presets WHERE id = ?", (preset_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="预设不存在")
        return {"ok": True, "deleted_id": preset_id}
