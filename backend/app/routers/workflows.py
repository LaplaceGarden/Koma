from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from PIL import Image

from ..comfy_client import inspect_comfy_workflow
from ..db import db_session, utc_now
from ..schemas import ComfyWorkflowCreate, ComfyWorkflowInspectRequest, ComfyWorkflowUpdate

router = APIRouter(prefix="/api/workflows", tags=["workflows"])


_inspect_cache: dict[tuple[int, str], dict[str, Any]] = {}


def _serialize_workflow(row: Any, include_json: bool = True) -> dict[str, Any]:
    d = dict(row)
    cache_key = (int(d["id"]), str(d["updated_at"]))
    info = _inspect_cache.get(cache_key)
    if info is None:
        wf_obj = json.loads(d["workflow_json"] or "{}")
        try:
            info = inspect_comfy_workflow(wf_obj)
        except Exception:
            info = {"node_count": len(wf_obj), "nodes": [], "detected_params": {}}
        if len(_inspect_cache) > 128:
            _inspect_cache.clear()
        _inspect_cache[cache_key] = info
    bindings = json.loads(d["bindings_json"] or "{}")

    out = {
        "id": d["id"],
        "name": d["name"],
        "description": d["description"],
        "model_arch": d["model_arch"],
        "bindings": bindings,
        "node_count": info.get("node_count", 0),
        "nodes": info.get("nodes", []),
        "text_candidates": info.get("text_candidates", []),
        "sampler_candidates": info.get("sampler_candidates", []),
        "latent_candidates": info.get("latent_candidates", []),
        "detected_params": info.get("detected_params", {}),
        "detected_loras": info.get("detected_loras", []),
        "has_placeholders": "{{positive}}" in (d["workflow_json"] or ""),
        "is_builtin": bool(d["is_builtin"]),
        "use_count": int(d["use_count"] or 0),
        "created_at": d["created_at"],
        "updated_at": d["updated_at"],
    }
    if include_json:
        out["workflow_json"] = d["workflow_json"]
    return out


@router.get("")
def list_workflows(include_json: bool = False) -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM comfy_workflows ORDER BY is_builtin ASC, use_count DESC, updated_at DESC"
        ).fetchall()
        return [_serialize_workflow(r, include_json=include_json) for r in rows]


@router.post("/inspect")
def inspect_workflow(payload: ComfyWorkflowInspectRequest) -> dict[str, Any]:
    try:
        res = inspect_comfy_workflow(payload.workflow_json)
        return {
            "node_count": res["node_count"],
            "detected_arch": res["detected_arch"],
            "bindings": res["bindings"],
            "detected_params": res["detected_params"],
            "nodes": res["nodes"],
            "text_candidates": res["text_candidates"],
            "sampler_candidates": res["sampler_candidates"],
            "latent_candidates": res["latent_candidates"],
            "workflow_json": json.dumps(res["workflow"], ensure_ascii=False, indent=2),
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/import-file")
async def import_workflow_file(
    file: UploadFile = File(...),
    name: str = Form(default=""),
    description: str = Form(default=""),
    save: bool = Form(default=True),
) -> dict[str, Any]:
    """
    Import a ComfyUI workflow from EITHER:
    - A ComfyUI API-format `.json` file
    - Any ComfyUI-generated `.png` image (auto-extracts embedded `prompt` API graph!)
    """
    fname = Path(file.filename or "workflow.json").name
    ext = Path(fname).suffix.lower()
    raw_bytes = await file.read()

    raw_graph: Any = None
    if ext == ".png":
        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                prompt_chunk = (img.info or {}).get("prompt")
                if not prompt_chunk:
                    raise HTTPException(
                        status_code=400,
                        detail="该 PNG 图片中未找到 ComfyUI 的 prompt 工作流元数据（请确认是 ComfyUI 原图，未经微信/QQ压缩）。",
                    )
                raw_graph = json.loads(str(prompt_chunk))
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"读取 PNG 元数据失败: {exc}")
    elif ext == ".json":
        try:
            raw_graph = json.loads(raw_bytes.decode("utf-8"))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"解析 JSON 文件失败: {exc}")
    else:
        raise HTTPException(status_code=400, detail="仅支持导入 ComfyUI 的 .json (API格式) 或 ComfyUI 原图 .png")

    try:
        inspected = inspect_comfy_workflow(raw_graph)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    wf_json_str = json.dumps(inspected["workflow"], ensure_ascii=False, indent=2)
    resolved_name = name.strip() or Path(fname).stem[:80]

    if not save:
        return {
            "saved": False,
            "suggested_name": resolved_name,
            "node_count": inspected["node_count"],
            "detected_arch": inspected["detected_arch"],
            "bindings": inspected["bindings"],
            "detected_params": inspected["detected_params"],
            "nodes": inspected["nodes"],
            "text_candidates": inspected["text_candidates"],
            "sampler_candidates": inspected["sampler_candidates"],
            "latent_candidates": inspected["latent_candidates"],
            "workflow_json": wf_json_str,
        }

    now = utc_now()
    with db_session() as conn:
        # Ensure unique name if importing same filename twice
        candidate = resolved_name
        suffix = 2
        while conn.execute("SELECT id FROM comfy_workflows WHERE name = ?", (candidate,)).fetchone():
            candidate = f"{resolved_name} ({suffix})"
            suffix += 1
        cur = conn.execute(
            """
            INSERT INTO comfy_workflows
            (name, description, model_arch, workflow_json, bindings_json, is_builtin, use_count, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)
            """,
            (
                candidate,
                description.strip() or f"从 {fname} 导入的 ComfyUI 工作流",
                inspected["detected_arch"],
                wf_json_str,
                json.dumps(inspected["bindings"], ensure_ascii=False),
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM comfy_workflows WHERE id = ?", (cur.lastrowid,)).fetchone()
        return {"saved": True, "workflow": _serialize_workflow(row)}


@router.post("/from-artifact/{artifact_id}")
def save_workflow_from_artifact(artifact_id: int, name: str = "") -> dict[str, Any]:
    """One-click extract a reusable ComfyUI API workflow directly from an indexed Artifact PNG."""
    with db_session() as conn:
        art = conn.execute(
            "SELECT id, file_name, raw_metadata, model_arch FROM artifacts WHERE id = ?", (artifact_id,)
        ).fetchone()
        if not art:
            raise HTTPException(status_code=404, detail="产物不存在")
        raw = str(art["raw_metadata"] or "").strip()
        if not raw:
            raise HTTPException(status_code=400, detail="该图片不包含可提取的 ComfyUI 工作流数据")
        try:
            parsed = json.loads(raw)
        except Exception:
            raise HTTPException(status_code=400, detail="该图片元数据不是 ComfyUI JSON 格式（可能是 A1111 文本格式）")

        try:
            inspected = inspect_comfy_workflow(parsed)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        base_name = name.strip() or f"提取自 {Path(art['file_name']).stem[:48]}"
        candidate = base_name
        suffix = 2
        while conn.execute("SELECT id FROM comfy_workflows WHERE name = ?", (candidate,)).fetchone():
            candidate = f"{base_name} ({suffix})"
            suffix += 1

        now = utc_now()
        cur = conn.execute(
            """
            INSERT INTO comfy_workflows
            (name, description, model_arch, workflow_json, bindings_json, is_builtin, use_count, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)
            """,
            (
                candidate,
                f"从产物 #{artifact_id} ({art['file_name']}) 提取的 ComfyUI API 工作流",
                inspected["detected_arch"] if inspected["detected_arch"] != "custom" else (art["model_arch"] or "custom"),
                json.dumps(inspected["workflow"], ensure_ascii=False, indent=2),
                json.dumps(inspected["bindings"], ensure_ascii=False),
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM comfy_workflows WHERE id = ?", (cur.lastrowid,)).fetchone()
        return _serialize_workflow(row)


@router.post("")
def create_workflow(payload: ComfyWorkflowCreate) -> dict[str, Any]:
    try:
        inspected = inspect_comfy_workflow(payload.workflow_json)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    bindings = payload.bindings if payload.bindings is not None else inspected["bindings"]
    arch = payload.model_arch if payload.model_arch != "custom" else inspected["detected_arch"]
    now = utc_now()

    with db_session() as conn:
        dup = conn.execute("SELECT id FROM comfy_workflows WHERE name = ?", (payload.name.strip(),)).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail="工作流名称已存在")
        cur = conn.execute(
            """
            INSERT INTO comfy_workflows
            (name, description, model_arch, workflow_json, bindings_json, is_builtin, use_count, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)
            """,
            (
                payload.name.strip(),
                payload.description.strip(),
                arch,
                json.dumps(inspected["workflow"], ensure_ascii=False, indent=2),
                json.dumps(bindings, ensure_ascii=False),
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM comfy_workflows WHERE id = ?", (cur.lastrowid,)).fetchone()
        return _serialize_workflow(row)


@router.patch("/{workflow_id}")
def update_workflow(workflow_id: int, payload: ComfyWorkflowUpdate) -> dict[str, Any]:
    now = utc_now()
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM comfy_workflows WHERE id = ?", (workflow_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="工作流不存在")

        wf_json = existing["workflow_json"]
        bindings_json = existing["bindings_json"]

        if payload.workflow_json is not None:
            try:
                inspected = inspect_comfy_workflow(payload.workflow_json)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
            wf_json = json.dumps(inspected["workflow"], ensure_ascii=False, indent=2)
            if payload.bindings is None:
                bindings_json = json.dumps(inspected["bindings"], ensure_ascii=False)

        if payload.bindings is not None:
            bindings_json = json.dumps(payload.bindings, ensure_ascii=False)

        name = payload.name.strip() if payload.name is not None else existing["name"]
        dup = conn.execute(
            "SELECT id FROM comfy_workflows WHERE name = ? AND id != ?", (name, workflow_id)
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail="工作流名称已被占用")
        desc = payload.description.strip() if payload.description is not None else existing["description"]
        arch = payload.model_arch if payload.model_arch is not None else existing["model_arch"]

        conn.execute(
            """
            UPDATE comfy_workflows
            SET name = ?, description = ?, model_arch = ?, workflow_json = ?, bindings_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (name, desc, arch, wf_json, bindings_json, now, workflow_id),
        )
        row = conn.execute("SELECT * FROM comfy_workflows WHERE id = ?", (workflow_id,)).fetchone()
        return _serialize_workflow(row)


@router.delete("/{workflow_id}")
def delete_workflow(workflow_id: int) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute("SELECT id, is_builtin FROM comfy_workflows WHERE id = ?", (workflow_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="工作流不存在")
        if row["is_builtin"]:
            raise HTTPException(status_code=400, detail="内置标准模板不可删除")
        conn.execute("DELETE FROM comfy_workflows WHERE id = ?", (workflow_id,))
        return {"ok": True, "deleted_id": workflow_id}
