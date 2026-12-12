from __future__ import annotations

import asyncio
import json
import os
import random
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from ..comfy_client import ComfyUIClient, apply_workflow_bindings, inspect_comfy_workflow
from ..config import DEFAULT_OUTPUT_DIR, ensure_dirs
from ..db import db_session, get_settings, utc_now
from ..metadata_parser import compose_prompt_string, parse_weighted_prompt_tags
from ..sandbox_engine import run_sandbox_generation
from ..schemas import GenerateRequest
from ..storage_service import index_single_file

router = APIRouter(prefix="/api/generate", tags=["generate"])

# Lightweight pub-sub broker for live job progress SSE
_sse_subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
_active_tasks: dict[str, asyncio.Task[Any]] = {}
_cancelled_job_ids: set[str] = set()
_comfy_exec_lock: asyncio.Lock | None = None
_running_comfy_job_id: str | None = None


def _get_comfy_lock() -> asyncio.Lock:
    global _comfy_exec_lock
    if _comfy_exec_lock is None:
        _comfy_exec_lock = asyncio.Lock()
    return _comfy_exec_lock


async def _broadcast(event_type: str, payload: dict[str, Any]) -> None:
    msg = {"event": event_type, "data": payload}
    dead: list[asyncio.Queue[dict[str, Any]]] = []
    for q in list(_sse_subscribers):
        try:
            q.put_nowait(msg)
        except asyncio.QueueFull:
            dead.append(q)
    for q in dead:
        _sse_subscribers.discard(q)


def _update_job(job_id: str, **fields: Any) -> None:
    if not fields:
        return
    cols = ", ".join(f"{k} = ?" for k in fields.keys())
    vals = list(fields.values()) + [job_id]
    with db_session() as conn:
        conn.execute(f"UPDATE generation_jobs SET {cols} WHERE id = ?", vals)


def _serialize_job(row: Any) -> dict[str, Any]:
    d = dict(row)
    return {
        "id": d["id"],
        "engine": d["engine"],
        "model_arch": d["model_arch"],
        "status": d["status"],
        "progress": float(d["progress"] or 0.0),
        "current_step": int(d["current_step"] or 0),
        "total_steps": int(d["total_steps"] or 0),
        "prompt": d["prompt"],
        "negative_prompt": d["negative_prompt"],
        "params": json.loads(d["params_json"] or "{}"),
        "comfy_prompt_id": d["comfy_prompt_id"],
        "artifact_ids": json.loads(d["artifact_ids_json"] or "[]"),
        "error_message": d["error_message"],
        "created_at": d["created_at"],
        "finished_at": d["finished_at"],
    }


def _bump_tag_usage(
    pos_tags: list[dict[str, Any]],
    neg_tags: list[dict[str, Any]],
    raw_pos: str | None = None,
    raw_neg: str | None = None,
) -> None:
    pos_items = parse_weighted_prompt_tags(raw_pos) if raw_pos is not None else pos_tags
    neg_items = parse_weighted_prompt_tags(raw_neg) if raw_neg is not None else neg_tags
    pairs: list[tuple[str, str]] = []
    for t in pos_items:
        if not t.get("muted") and str(t.get("text", "")).strip():
            pairs.append((str(t["text"]).strip().lower(), "positive"))
    for t in neg_items:
        if not t.get("muted") and str(t.get("text", "")).strip():
            pairs.append((str(t["text"]).strip().lower(), "negative"))
    if not pairs:
        return
    with db_session() as conn:
        for name, polarity in pairs:
            conn.execute(
                "UPDATE prompt_tags SET use_count = use_count + 1 WHERE LOWER(text) = ? AND polarity = ?",
                (name, polarity),
            )


@router.get("/resources")
async def get_generation_resources() -> dict[str, Any]:
    settings = get_settings()
    comfy_url = settings.get("comfyui_url", "http://127.0.0.1:8188")
    client = ComfyUIClient(comfy_url)
    health = await client.check_health(timeout=1.8)

    if health["connected"]:
        resources = await client.get_available_resources()
    else:
        from .loras import _find_local_lora_files

        local_loras = sorted(str(Path(k)) for k in _find_local_lora_files().keys())
        resources = {
            "checkpoints": [
                "WAI-Nsfw-Illustrious-17.safetensors",
                "illustriousXL_v10.safetensors",
            ],
            "unets": [
                "WAI-ANIMA1.safetensors",
                "Hoseki_LustrousMix_animaBaseV1_v1.safetensors",
                "NovaAnimeAMV802B.safetensors",
                "anima-turbo-v1.2b.safetensors",
            ],
            "clips": ["qwen_3_06b_base.safetensors", "qwen_2.5_vl_7b_fp8.safetensors"],
            "clip_types": ["stable_diffusion", "qwen_image", "anima", "sdxl"],
            "vaes": ["qwen_image_vae.safetensors", "sdxl_vae.safetensors"],
            "loras": local_loras or ["anime_lineart_boost.safetensors"],
            "samplers": [
                "euler_ancestral",
                "euler",
                "dpmpp_2m",
                "dpmpp_2m_sde",
                "dpmpp_sde",
                "uni_pc",
                "res_multistep",
            ],
            "schedulers": ["normal", "karras", "simple", "sgm_uniform", "exponential", "beta"],
        }

    return {
        "comfyui": health,
        "engine_mode": settings.get("engine_mode", "auto"),
        "resources": resources,
    }


def _resolve_workflow_graph(
    client: ComfyUIClient,
    req: GenerateRequest,
    positive_prompt: str,
    negative_prompt: str,
    seed: int,
) -> dict[str, Any]:
    """Build workflow graph either from a saved ComfyUI Workflow ID (with smart bindings), pasted JSON, or built-in arch."""
    if req.workflow_id is not None:
        with db_session() as conn:
            row = conn.execute(
                "SELECT id, workflow_json, bindings_json FROM comfy_workflows WHERE id = ?",
                (req.workflow_id,),
            ).fetchone()
            if not row:
                raise ValueError("所选 ComfyUI 工作流不存在")
            base_wf = json.loads(row["workflow_json"])
            stored_bindings = json.loads(row["bindings_json"] or "{}")
            conn.execute("UPDATE comfy_workflows SET use_count = use_count + 1 WHERE id = ?", (req.workflow_id,))
        merged_bindings = dict(stored_bindings)
        if req.workflow_bindings:
            for k, v in req.workflow_bindings.items():
                # Explicit "" or None means "不覆盖" (do not inject into this node)
                merged_bindings[k] = "" if v is None else v
        return apply_workflow_bindings(base_wf, merged_bindings, req, positive_prompt, negative_prompt, seed)

    if req.model_arch == "custom":
        if not req.custom_workflow_json:
            raise ValueError("请先在「ComfyUI 工作流」面板中选择或导入一个工作流。")
        inspected = inspect_comfy_workflow(req.custom_workflow_json)
        merged_bindings = dict(inspected["bindings"])
        if req.workflow_bindings:
            for k, v in req.workflow_bindings.items():
                merged_bindings[k] = "" if v is None else v
        return apply_workflow_bindings(inspected["workflow"], merged_bindings, req, positive_prompt, negative_prompt, seed)

    return client.build_workflow(req, positive_prompt, negative_prompt, seed)


@router.post("/preview-workflow")
def preview_workflow(req: GenerateRequest) -> dict[str, Any]:
    pos = req.raw_positive_override if req.raw_positive_override is not None else compose_prompt_string(
        [t.model_dump() for t in req.positive_tags], req.natural_prompt
    )
    neg = req.raw_negative_override if req.raw_negative_override is not None else compose_prompt_string(
        [t.model_dump() for t in req.negative_tags]
    )
    seed = req.seed if req.seed >= 0 else random.randint(1, 2**31 - 1)
    client = ComfyUIClient(get_settings().get("comfyui_url", "http://127.0.0.1:8188"))
    try:
        workflow = _resolve_workflow_graph(client, req, pos, neg, seed)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"工作流 JSON 解析失败: {exc}")
    return {
        "seed": str(seed),
        "positive_prompt": pos,
        "negative_prompt": neg,
        "workflow": workflow,
        "workflow_json": json.dumps(workflow, ensure_ascii=False, indent=2),
    }


async def _run_job_task(
    job_id: str,
    req: GenerateRequest,
    resolved_engine: str,
    positive_prompt: str,
    negative_prompt: str,
    seed: int,
) -> None:
    global _running_comfy_job_id
    lock = _get_comfy_lock() if resolved_engine == "comfyui" else None
    acquired = False
    try:
        if lock is not None:
            await lock.acquire()
            acquired = True
            _running_comfy_job_id = job_id

        _update_job(job_id, status="running", progress=0.05)
        await _broadcast("job_update", {"id": job_id, "status": "running", "progress": 0.05, "current_step": 0, "total_steps": req.steps})

        async def on_progress(step: int, total: int, node_label: str = "") -> None:
            pct = round(min(0.98, step / max(1, total)), 3) if total > 0 else 0.08
            _update_job(job_id, current_step=step, total_steps=total, progress=pct)
            await _broadcast(
                "job_update",
                {
                    "id": job_id,
                    "status": "running",
                    "progress": pct,
                    "current_step": step,
                    "total_steps": total,
                    "current_node": node_label,
                },
            )

        artifact_ids: list[int] = []
        with db_session() as conn:
            default_folder = conn.execute("SELECT id FROM watched_folders WHERE is_default = 1 LIMIT 1").fetchone()
            default_folder_id = int(default_folder["id"]) if default_folder else None

        if resolved_engine == "comfyui":
            settings = get_settings()
            comfy_url = settings.get("comfyui_url", "http://127.0.0.1:8188")
            comfy_out_dir_str = settings.get("comfyui_output_dir", "").strip()
            client = ComfyUIClient(comfy_url)
            workflow = _resolve_workflow_graph(client, req, positive_prompt, negative_prompt, seed)
            res = await client.execute_prompt(workflow, on_progress=on_progress)
            _update_job(job_id, comfy_prompt_id=res.get("prompt_id"))

            # Zero-copy indexing when ComfyUI's output directory is mounted locally!
            comfy_folder_id: int | None = None
            if comfy_out_dir_str:
                comfy_root = Path(comfy_out_dir_str).resolve()
                with db_session() as conn:
                    wf = conn.execute("SELECT id FROM watched_folders WHERE path = ?", (str(comfy_root),)).fetchone()
                    if wf:
                        comfy_folder_id = int(wf["id"])

            for img_ref in res.get("images", []):
                fname = Path(str(img_ref.get("filename", "") or "")).name
                raw_sub = str(img_ref.get("subfolder", "") or "").replace("\\", "/")
                safe_sub_parts = [p for p in raw_sub.split("/") if p and p not in (".", "..") and ":" not in p]
                indexed_path: Path | None = None
                target_folder_id = default_folder_id

                if comfy_out_dir_str and fname and fname not in (".", ".."):
                    comfy_base = Path(comfy_out_dir_str).resolve()
                    candidate = (comfy_base / Path(*safe_sub_parts) / fname) if safe_sub_parts else (comfy_base / fname)
                    try:
                        resolved_cand = candidate.resolve()
                        if os.path.commonpath([str(comfy_base), str(resolved_cand)]) == str(comfy_base) and resolved_cand.exists():
                            indexed_path = resolved_cand
                            target_folder_id = comfy_folder_id or default_folder_id
                    except ValueError:
                        indexed_path = None

                if indexed_path is None:
                    ensure_dirs()
                    indexed_path = await client.download_output_image(img_ref, DEFAULT_OUTPUT_DIR / "comfyui")

                idx_res = index_single_file(
                    indexed_path,
                    folder_id=target_folder_id,
                    source_engine="comfyui",
                    override_meta={
                        "model_arch": req.model_arch,
                        "natural_prompt": req.natural_prompt,
                    },
                )
                if idx_res:
                    artifact_ids.append(int(idx_res["id"]))
        else:
            outputs = await run_sandbox_generation(
                req,
                positive_prompt,
                negative_prompt,
                seed,
                on_progress=lambda s, t: on_progress(s, t, "Sandbox KSampler"),
            )
            for item in outputs:
                idx_res = index_single_file(
                    item["file_path"],
                    folder_id=default_folder_id,
                    source_engine="sandbox",
                    override_meta={
                        "model_name": item["model_name"],
                        "model_arch": req.model_arch,
                        "natural_prompt": req.natural_prompt,
                    },
                )
                if idx_res:
                    artifact_ids.append(int(idx_res["id"]))

        finished_at = utc_now()
        _update_job(
            job_id,
            status="completed",
            progress=1.0,
            current_step=req.steps,
            total_steps=req.steps,
            artifact_ids_json=json.dumps(artifact_ids),
            finished_at=finished_at,
        )
        await _broadcast(
            "job_completed",
            {
                "id": job_id,
                "status": "completed",
                "progress": 1.0,
                "artifact_ids": artifact_ids,
                "finished_at": finished_at,
            },
        )
    except asyncio.CancelledError:
        _update_job(job_id, status="cancelled", finished_at=utc_now())
        await _broadcast("job_update", {"id": job_id, "status": "cancelled"})
    except Exception as exc:
        if job_id in _cancelled_job_ids:
            _update_job(job_id, status="cancelled", finished_at=utc_now())
            await _broadcast("job_update", {"id": job_id, "status": "cancelled"})
        else:
            err = str(exc)
            _update_job(job_id, status="failed", error_message=err, finished_at=utc_now())
            await _broadcast("job_failed", {"id": job_id, "status": "failed", "error_message": err})
    finally:
        if _running_comfy_job_id == job_id:
            _running_comfy_job_id = None
        if acquired and lock is not None and lock.locked():
            lock.release()
        _active_tasks.pop(job_id, None)
        _cancelled_job_ids.discard(job_id)


@router.post("")
async def submit_generation(req: GenerateRequest) -> dict[str, Any]:
    pos = req.raw_positive_override if req.raw_positive_override is not None else compose_prompt_string(
        [t.model_dump() for t in req.positive_tags], req.natural_prompt
    )
    neg = req.raw_negative_override if req.raw_negative_override is not None else compose_prompt_string(
        [t.model_dump() for t in req.negative_tags]
    )

    if req.model_arch == "custom" and req.workflow_id is None and not req.custom_workflow_json:
        raise HTTPException(status_code=400, detail="请先在「ComfyUI 工作流」面板中选择或导入一个工作流。")

    # Allow empty Studio positive tags whenever the effective custom workflow has no positive_node
    # bound (neither in DB stored bindings nor in request override) and uses no {{positive}} placeholder
    skip_pos_override = False
    if req.model_arch == "custom":
        effective_bindings: dict[str, Any] = {}
        wf_json_text = req.custom_workflow_json or ""
        if req.workflow_id is not None:
            with db_session() as conn:
                wf_row = conn.execute(
                    "SELECT workflow_json, bindings_json FROM comfy_workflows WHERE id = ?",
                    (req.workflow_id,),
                ).fetchone()
                if not wf_row:
                    raise HTTPException(status_code=404, detail="所选 ComfyUI 工作流不存在")
                wf_json_text = str(wf_row["workflow_json"] or "")
                effective_bindings = json.loads(wf_row["bindings_json"] or "{}")
        elif req.custom_workflow_json:
            try:
                effective_bindings = inspect_comfy_workflow(req.custom_workflow_json)["bindings"]
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))

        if req.workflow_bindings:
            for k, v in req.workflow_bindings.items():
                effective_bindings[k] = "" if v is None else v

        has_pos_node = bool(effective_bindings.get("positive_node"))
        has_pos_placeholder = "{{positive}}" in wf_json_text
        if not has_pos_node and not has_pos_placeholder:
            skip_pos_override = True

    if not pos.strip() and not skip_pos_override:
        raise HTTPException(status_code=400, detail="请至少添加一个正向 Prompt 标签或场景描述")

    seed_int = int(req.seed)
    seed = seed_int if seed_int >= 0 else random.randint(1, 2**31 - 1)
    settings = get_settings()
    engine_pref = req.engine if req.engine != "auto" else settings.get("engine_mode", "auto")

    resolved_engine = "sandbox"
    if engine_pref == "comfyui":
        client = ComfyUIClient(settings.get("comfyui_url", "http://127.0.0.1:8188"))
        health = await client.check_health(timeout=2.0)
        if not health["connected"]:
            raise HTTPException(
                status_code=503,
                detail=f"ComfyUI 未连接 ({health.get('error', '无法访问')})。请先启动本地 ComfyUI，或切换到 Sandbox 演示引擎。",
            )
        resolved_engine = "comfyui"
    elif engine_pref == "auto":
        client = ComfyUIClient(settings.get("comfyui_url", "http://127.0.0.1:8188"))
        health = await client.check_health(timeout=1.2)
        resolved_engine = "comfyui" if health["connected"] else "sandbox"
    else:
        resolved_engine = "sandbox"

    _bump_tag_usage(
        [t.model_dump() for t in req.positive_tags],
        [t.model_dump() for t in req.negative_tags],
        raw_pos=req.raw_positive_override,
        raw_neg=req.raw_negative_override,
    )

    job_id = uuid.uuid4().hex[:12]
    now = utc_now()
    params_snapshot = {
        "seed": str(seed),
        "steps": req.steps,
        "cfg": req.cfg,
        "width": req.width,
        "height": req.height,
        "sampler": req.sampler,
        "scheduler": req.scheduler,
        "denoise": req.denoise,
        "batch_size": req.batch_size,
        "checkpoint": req.checkpoint,
        "unet_name": req.unet_name,
        "clip_name": req.clip_name,
        "vae_name": req.vae_name,
        "loras": [l.model_dump() for l in req.loras if l.enabled],
        "natural_prompt": req.natural_prompt,
    }

    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO generation_jobs
            (id, engine, model_arch, status, progress, current_step, total_steps, prompt, negative_prompt, params_json, created_at)
            VALUES (?, ?, ?, 'queued', 0.0, 0, ?, ?, ?, ?, ?)
            """,
            (
                job_id,
                resolved_engine,
                req.model_arch,
                req.steps,
                pos,
                neg,
                json.dumps(params_snapshot, ensure_ascii=False),
                now,
            ),
        )
        row = conn.execute("SELECT * FROM generation_jobs WHERE id = ?", (job_id,)).fetchone()

    task = asyncio.create_task(_run_job_task(job_id, req, resolved_engine, pos, neg, seed))
    _active_tasks[job_id] = task
    job_dict = _serialize_job(row)
    await _broadcast("job_created", job_dict)
    return job_dict


@router.get("/jobs")
def list_jobs(limit: int = 20) -> list[dict[str, Any]]:
    limit = max(1, min(100, limit))
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM generation_jobs ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
        jobs = [_serialize_job(r) for r in rows]

        # Attach lightweight artifact thumb references
        all_aids: set[int] = set()
        for j in jobs:
            for aid in j["artifact_ids"]:
                all_aids.add(int(aid))

        art_map: dict[int, dict[str, Any]] = {}
        if all_aids:
            placeholders = ",".join("?" for _ in all_aids)
            arows = conn.execute(
                f"SELECT id, file_name, sha256, width, height, seed, model_name, is_favorite FROM artifacts WHERE id IN ({placeholders}) AND is_trashed = 0",
                list(all_aids),
            ).fetchall()
            for r in arows:
                d = dict(r)
                art_map[int(d["id"])] = {
                    "id": d["id"],
                    "file_name": d["file_name"],
                    "width": d["width"],
                    "height": d["height"],
                    "seed": d["seed"],
                    "model_name": d["model_name"],
                    "is_favorite": bool(d["is_favorite"]),
                    "thumb_url": f"/api/artifacts/{d['id']}/thumb?w=420&v={d['sha256'][:10]}",
                    "image_url": f"/api/artifacts/{d['id']}/image?v={d['sha256'][:10]}",
                }

        for j in jobs:
            j["artifacts"] = [art_map[aid] for aid in j["artifact_ids"] if aid in art_map]
    return jobs


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(job_id: str) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute("SELECT id, status, engine FROM generation_jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在")
        if row["status"] not in ("queued", "running"):
            raise HTTPException(status_code=409, detail=f"任务当前状态为 {row['status']}，无法中止")
        job_engine = row["engine"]

    task = _active_tasks.get(job_id)
    _cancelled_job_ids.add(job_id)
    # Interrupt ComfyUI BEFORE cancelling the running task so _comfy_exec_lock stays held
    # until /interrupt finishes; otherwise a queued next job could acquire the lock and get killed.
    if job_engine == "comfyui" and _running_comfy_job_id == job_id:
        try:
            settings = get_settings()
            client = ComfyUIClient(settings.get("comfyui_url", "http://127.0.0.1:8188"))
            await client.interrupt()
        except Exception:
            pass
    if task and not task.done():
        task.cancel()
    _update_job(job_id, status="cancelled", finished_at=utc_now())
    await _broadcast("job_update", {"id": job_id, "status": "cancelled"})
    return {"ok": True, "id": job_id}


@router.get("/events")
async def stream_events() -> StreamingResponse:
    """Server-Sent Events stream for real-time job progress without frontend polling overhead."""
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=64)
    _sse_subscribers.add(queue)

    async def event_gen():
        try:
            yield "event: connected\ndata: {}\n\n"
            while True:
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=20.0)
                    yield f"event: {msg['event']}\ndata: {json.dumps(msg['data'], ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            _sse_subscribers.discard(queue)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
