from __future__ import annotations

import asyncio
import copy
import inspect
import ipaddress
import json
import os
import re
import uuid
from pathlib import Path
from typing import Any, Callable, Awaitable
from urllib.parse import urlparse

import httpx

from .schemas import GenerateRequest

_PLACEHOLDER_RE = re.compile(
    r"\{\{(positive|negative|seed|steps|cfg|width|height|sampler|scheduler|denoise)\}\}"
)


def _node_title(nid: str, node: dict[str, Any]) -> str:
    meta = node.get("_meta")
    if isinstance(meta, dict) and meta.get("title"):
        return str(meta["title"])
    return str(node.get("class_type", f"Node {nid}"))


def inspect_comfy_workflow(raw_data: Any) -> dict[str, Any]:
    """
    Inspect a ComfyUI API-format workflow JSON and auto-detect parameter bindings.
    Raises ValueError with clear guidance if the user uploaded a UI-format JSON instead of API format.
    """
    if isinstance(raw_data, str):
        try:
            raw_data = json.loads(raw_data)
        except json.JSONDecodeError as exc:
            raise ValueError(f"JSON 格式无效: {exc}")

    if not isinstance(raw_data, dict):
        raise ValueError("工作流顶层必须是 JSON 对象。")

    # Unwrap {"prompt": {...}} if pasted from PNG metadata export
    if "prompt" in raw_data and isinstance(raw_data["prompt"], dict):
        inner = raw_data["prompt"]
        if any(isinstance(v, dict) and "class_type" in v for v in inner.values()):
            raw_data = inner

    # Detect ComfyUI UI-format export (contains 'nodes' list and 'links' list)
    if isinstance(raw_data.get("nodes"), list) and "links" in raw_data:
        raise ValueError(
            "检测到这是 ComfyUI 的画布 UI 格式 JSON（包含 nodes/links 数组），无法直接通过 API 执行。"
            "请二选一：\n"
            "① 在 ComfyUI 设置中开启 Dev Mode，然后点击「Save (API Format)」/「导出(API)」保存 JSON；\n"
            "② 更简单：直接拖入一张该工作流生成的 ComfyUI 原图 PNG，Koma 会自动提取内置 API 工作流！"
        )

    valid_nodes: dict[str, dict[str, Any]] = {}
    for k, v in raw_data.items():
        if isinstance(v, dict) and "class_type" in v:
            valid_nodes[str(k)] = v

    if not valid_nodes:
        raise ValueError("未找到有效的 ComfyUI API 节点（需要包含 class_type 与 inputs 字段）。")

    def trace_text_node(ref: Any, visited: set[str] | None = None) -> tuple[str | None, str]:
        if not isinstance(ref, list) or not ref:
            return None, "text"
        nid = str(ref[0])
        if visited is None:
            visited = set()
        if nid in visited or nid not in valid_nodes:
            return None, "text"
        visited.add(nid)
        node = valid_nodes[nid]
        inputs = node.get("inputs", {}) or {}
        for field in ("text", "text_g", "text_l", "prompt", "string", "value"):
            val = inputs.get(field)
            if isinstance(val, str):
                return nid, field
            if isinstance(val, list):
                res = trace_text_node(val, visited)
                if res[0]:
                    return res
        for link_key in ("conditioning", "clip", "conditioning_1", "conditioning_to"):
            val = inputs.get(link_key)
            if isinstance(val, list):
                res = trace_text_node(val, visited)
                if res[0]:
                    return res
        return None, "text"

    bindings: dict[str, Any] = {}
    nodes_summary: list[dict[str, Any]] = []
    text_candidates: list[dict[str, Any]] = []
    sampler_candidates: list[str] = []
    latent_candidates: list[str] = []
    detected_arch = "custom"
    detected_params: dict[str, Any] = {}
    detected_loras: list[str] = []

    for nid, node in valid_nodes.items():
        cls = str(node.get("class_type", ""))
        inputs = node.get("inputs", {}) or {}
        title = _node_title(nid, node)
        role = "other"

        if "KSampler" in cls or cls in ("SamplerCustom", "SamplerCustomAdvanced", "BasicScheduler"):
            role = "sampler"
            sampler_candidates.append(nid)
            if "sampler_node" not in bindings:
                bindings["sampler_node"] = nid
                pos_nid, pos_field = trace_text_node(inputs.get("positive"))
                neg_nid, neg_field = trace_text_node(inputs.get("negative"))
                if pos_nid:
                    bindings["positive_node"] = pos_nid
                    bindings["positive_field"] = pos_field
                if neg_nid:
                    bindings["negative_node"] = neg_nid
                    bindings["negative_field"] = neg_field
                if isinstance(inputs.get("steps"), (int, float)):
                    detected_params["steps"] = int(inputs["steps"])
                if isinstance(inputs.get("cfg"), (int, float)):
                    detected_params["cfg"] = float(inputs["cfg"])
                if isinstance(inputs.get("sampler_name"), str):
                    detected_params["sampler"] = inputs["sampler_name"]
                if isinstance(inputs.get("scheduler"), str):
                    detected_params["scheduler"] = inputs["scheduler"]
                if isinstance(inputs.get("denoise"), (int, float)):
                    detected_params["denoise"] = float(inputs["denoise"])
                # Also trace latent_image directly from sampler if present
                lat_ref = inputs.get("latent_image")
                if isinstance(lat_ref, list) and lat_ref and str(lat_ref[0]) in valid_nodes:
                    lat_id = str(lat_ref[0])
                    lat_in = valid_nodes[lat_id].get("inputs", {}) or {}
                    if "width" in lat_in and "height" in lat_in:
                        bindings["latent_node"] = lat_id
        elif cls in ("EmptyLatentImage", "EmptySD3LatentImage", "EmptyFlux2LatentImage") or (
            "Latent" in cls and "width" in inputs and "height" in inputs
        ):
            role = "latent"
            latent_candidates.append(nid)
            if "latent_node" not in bindings:
                bindings["latent_node"] = nid
            if isinstance(inputs.get("width"), (int, float)):
                detected_params["width"] = int(inputs["width"])
            if isinstance(inputs.get("height"), (int, float)):
                detected_params["height"] = int(inputs["height"])
            if isinstance(inputs.get("batch_size"), (int, float)):
                detected_params["batch_size"] = int(inputs["batch_size"])
        elif cls in ("CheckpointLoaderSimple", "CheckpointLoader"):
            role = "checkpoint"
            if "checkpoint_node" not in bindings:
                bindings["checkpoint_node"] = nid
            ckpt = str(inputs.get("ckpt_name", ""))
            detected_params["model_name"] = ckpt
            low = ckpt.lower()
            if "anima" in low:
                detected_arch = "anima"
            elif "illustrious" in low or "sdxl" in low or "noob" in low:
                detected_arch = "illustrious"
        elif cls in ("UNETLoader", "DiffusionModelLoader"):
            role = "unet"
            if "unet_node" not in bindings:
                bindings["unet_node"] = nid
            unet = str(inputs.get("unet_name", ""))
            detected_params["model_name"] = unet
            if "turbo" in unet.lower():
                detected_arch = "anima_turbo"
            elif "anima" in unet.lower():
                detected_arch = "anima"
        elif cls in ("CLIPLoader", "DualCLIPLoader"):
            role = "clip"
            if "clip_node" not in bindings:
                bindings["clip_node"] = nid
        elif cls == "VAELoader":
            role = "vae"
            if "vae_node" not in bindings:
                bindings["vae_node"] = nid
        elif "LoraLoader" in cls:
            role = "lora"
            lname = str(inputs.get("lora_name", "")).strip()
            if lname and lname not in detected_loras:
                detected_loras.append(lname)
        elif cls in ("SaveImage", "SaveAnimatedWEBP", "PreviewImage"):
            role = "save"
            if cls == "SaveImage" and "save_node" not in bindings:
                bindings["save_node"] = nid
        elif "CLIPTextEncode" in cls or cls in ("StringPrimitive", "PrimitiveString", "PromptText"):
            role = "prompt"
            for field in ("text", "text_g", "prompt", "string", "value"):
                if isinstance(inputs.get(field), str):
                    text_candidates.append({"id": nid, "field": field, "title": title, "class_type": cls, "preview": inputs[field][:80]})
                    break

        nodes_summary.append({
            "id": nid,
            "class_type": cls,
            "title": title,
            "role": role,
        })

    # Fallback if sampler didn't directly connect to text nodes
    if "positive_node" not in bindings and text_candidates:
        bindings["positive_node"] = text_candidates[0]["id"]
        bindings["positive_field"] = text_candidates[0]["field"]
    if "negative_node" not in bindings and len(text_candidates) > 1:
        bindings["negative_node"] = text_candidates[1]["id"]
        bindings["negative_field"] = text_candidates[1]["field"]

    # Ensure traced positive/negative nodes are always present in text_candidates
    # (even for custom text node classes outside the default whitelist)
    seen_text_ids = {c["id"] for c in text_candidates}
    for b_key, f_key in (("positive_node", "positive_field"), ("negative_node", "negative_field")):
        bnid = bindings.get(b_key)
        if bnid and str(bnid) in valid_nodes and str(bnid) not in seen_text_ids:
            bnode = valid_nodes[str(bnid)]
            bfield = str(bindings.get(f_key) or "text")
            bval = (bnode.get("inputs") or {}).get(bfield, "")
            text_candidates.append({
                "id": str(bnid),
                "field": bfield,
                "title": _node_title(str(bnid), bnode),
                "class_type": str(bnode.get("class_type", "")),
                "preview": str(bval)[:80] if isinstance(bval, str) else "",
            })
            seen_text_ids.add(str(bnid))

    return {
        "node_count": len(valid_nodes),
        "detected_arch": detected_arch,
        "bindings": bindings,
        "detected_params": detected_params,
        "detected_loras": detected_loras,
        "nodes": nodes_summary,
        "text_candidates": text_candidates,
        "sampler_candidates": sampler_candidates,
        "latent_candidates": latent_candidates,
        "workflow": valid_nodes,
    }


def _substitute_placeholders(obj: Any, typed_values: dict[str, Any]) -> Any:
    """
    Type-safe recursive placeholder substitution:
    - Exact match like "{{steps}}" becomes native int 28 (not string "28").
    - Embedded match inside a longer string uses single-pass regex (no double replacement).
    """
    if isinstance(obj, dict):
        return {k: _substitute_placeholders(v, typed_values) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_substitute_placeholders(v, typed_values) for v in obj]
    if isinstance(obj, str) and "{{" in obj:
        exact = _PLACEHOLDER_RE.fullmatch(obj)
        if exact:
            return typed_values[exact.group(1)]
        return _PLACEHOLDER_RE.sub(lambda m: str(typed_values[m.group(1)]), obj)
    return obj


def apply_workflow_bindings(
    base_workflow: dict[str, Any],
    bindings: dict[str, Any],
    req: GenerateRequest,
    positive_prompt: str,
    negative_prompt: str,
    seed: int,
) -> dict[str, Any]:
    """Inject Koma's prompt tags & sampling params cleanly into any user ComfyUI API workflow."""
    typed_values: dict[str, Any] = {
        "positive": positive_prompt,
        "negative": negative_prompt,
        "seed": int(seed),
        "steps": int(req.steps),
        "cfg": float(req.cfg),
        "width": int(req.width),
        "height": int(req.height),
        "sampler": req.sampler,
        "scheduler": req.scheduler,
        "denoise": float(req.denoise),
    }
    graph = _substitute_placeholders(copy.deepcopy(base_workflow), typed_values)
    b = bindings or {}

    pos_id = b.get("positive_node")
    if pos_id and str(pos_id) in graph:
        field = b.get("positive_field") or "text"
        graph[str(pos_id)].setdefault("inputs", {})[field] = positive_prompt

    neg_id = b.get("negative_node")
    if neg_id and str(neg_id) in graph:
        field = b.get("negative_field") or "text"
        graph[str(neg_id)].setdefault("inputs", {})[field] = negative_prompt

    sampler_id = b.get("sampler_node")
    if sampler_id and str(sampler_id) in graph:
        s_in = graph[str(sampler_id)].setdefault("inputs", {})
        if "noise_seed" in s_in and "seed" not in s_in:
            s_in["noise_seed"] = int(seed)
        else:
            s_in["seed"] = int(seed)
        if "steps" in s_in:
            s_in["steps"] = int(req.steps)
        if "cfg" in s_in:
            s_in["cfg"] = float(req.cfg)
        if "sampler_name" in s_in:
            s_in["sampler_name"] = req.sampler
        if "scheduler" in s_in:
            s_in["scheduler"] = req.scheduler
        if "denoise" in s_in:
            s_in["denoise"] = float(req.denoise)

    latent_id = b.get("latent_node")
    if latent_id and str(latent_id) in graph:
        l_in = graph[str(latent_id)].setdefault("inputs", {})
        if "width" in l_in:
            l_in["width"] = int(req.width)
        if "height" in l_in:
            l_in["height"] = int(req.height)
        if "batch_size" in l_in:
            l_in["batch_size"] = int(req.batch_size)

    if req.override_workflow_model:
        ckpt_id = b.get("checkpoint_node")
        unet_id = b.get("unet_node")
        has_ckpt = bool(ckpt_id and str(ckpt_id) in graph)
        has_unet = bool(unet_id and str(unet_id) in graph)

        if has_ckpt and req.checkpoint:
            graph[str(ckpt_id)].setdefault("inputs", {})["ckpt_name"] = req.checkpoint
        if has_unet and req.unet_name:
            graph[str(unet_id)].setdefault("inputs", {})["unet_name"] = req.unet_name

        # Only override standalone CLIP / VAE loaders on split-loader workflows (e.g. Anima UNET)
        # or when no CheckpointLoader is present, preventing hidden Qwen defaults from breaking
        # SDXL/Illustrious workflows that attach an external VAELoader.
        if has_unet or not has_ckpt:
            clip_id = b.get("clip_node")
            if clip_id and str(clip_id) in graph and req.clip_name:
                graph[str(clip_id)].setdefault("inputs", {})["clip_name"] = req.clip_name
            vae_id = b.get("vae_node")
            if vae_id and str(vae_id) in graph and req.vae_name:
                graph[str(vae_id)].setdefault("inputs", {})["vae_name"] = req.vae_name

    save_id = b.get("save_node")
    if save_id and str(save_id) in graph and req.filename_prefix:
        s_in = graph[str(save_id)].setdefault("inputs", {})
        if "filename_prefix" in s_in:
            s_in["filename_prefix"] = f"{req.filename_prefix.strip()}/workflow"

    return graph


def _should_bypass_proxy(host: str) -> bool:
    """Bypass system HTTP/HTTPS proxy (e.g. Clash) for loopback, LAN, Docker, and WSL2 hosts."""
    h = host.strip().lower().strip("[]")
    if not h or h in ("localhost", "127.0.0.1", "::1", "0.0.0.0") or h.endswith(".local"):
        return True
    try:
        ip = ipaddress.ip_address(h)
        return ip.is_loopback or ip.is_private or ip.is_link_local
    except ValueError:
        return False


class ComfyUIClient:
    """Lightweight async ComfyUI API client with Illustrious-XL, Anima, and Custom workflow builders."""

    def __init__(self, base_url: str) -> None:
        self.base_url = base_url.rstrip("/")
        host = urlparse(self.base_url).hostname or ""
        self._trust_env = not _should_bypass_proxy(host)

    def _client(self, timeout: float) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=timeout, trust_env=self._trust_env)

    async def check_health(self, timeout: float = 2.5) -> dict[str, Any]:
        try:
            async with self._client(timeout=timeout) as client:
                resp = await client.get(f"{self.base_url}/system_stats")
                if resp.status_code == 200:
                    return {"connected": True, "url": self.base_url, "system_stats": resp.json()}
                return {"connected": False, "url": self.base_url, "error": f"HTTP {resp.status_code}"}
        except Exception as exc:
            return {"connected": False, "url": self.base_url, "error": str(exc)}

    async def free_memory(self, unload_models: bool = True, free_memory: bool = True) -> dict[str, Any]:
        """Ask ComfyUI to immediately unload cached checkpoints/UNET/CLIP/VAE from GPU VRAM & RAM."""
        async with self._client(timeout=10.0) as client:
            resp = await client.post(
                f"{self.base_url}/free",
                json={"unload_models": unload_models, "free_memory": free_memory},
            )
            resp.raise_for_status()
            return {"ok": True, "unload_models": unload_models, "free_memory": free_memory}

    async def interrupt(self) -> dict[str, Any]:
        async with self._client(timeout=5.0) as client:
            resp = await client.post(f"{self.base_url}/interrupt")
            resp.raise_for_status()
            return {"ok": True}

    async def get_available_resources(self) -> dict[str, list[str]]:
        """Query ComfyUI /object_info for locally installed models, UNETs, CLIPs, VAEs, LoRAs, and samplers."""
        defaults = {
            "checkpoints": [],
            "unets": [],
            "clips": [],
            "clip_types": ["qwen_image", "anima", "stable_diffusion", "sdxl", "flux"],
            "vaes": [],
            "loras": [],
            "samplers": [
                "euler_ancestral",
                "euler",
                "dpmpp_2m",
                "dpmpp_2m_sde",
                "dpmpp_sde",
                "dpmpp_3m_sde",
                "uni_pc",
                "res_multistep",
            ],
            "schedulers": ["normal", "karras", "exponential", "sgm_uniform", "simple", "beta"],
        }
        try:
            async with self._client(timeout=5.0) as client:
                # Query individual lightweight node definitions instead of huge full /object_info dump
                node_queries = [
                    ("CheckpointLoaderSimple", "ckpt_name", "checkpoints"),
                    ("UNETLoader", "unet_name", "unets"),
                    ("CLIPLoader", "clip_name", "clips"),
                    ("VAELoader", "vae_name", "vaes"),
                    ("LoraLoader", "lora_name", "loras"),
                    ("KSampler", "sampler_name", "samplers"),
                ]
                for node_name, field_name, target_key in node_queries:
                    try:
                        r = await client.get(f"{self.base_url}/object_info/{node_name}")
                        if r.status_code != 200:
                            continue
                        data = r.json().get(node_name, {}).get("input", {}).get("required", {})
                        spec = data.get(field_name)
                        if isinstance(spec, list) and spec and isinstance(spec[0], list):
                            defaults[target_key] = spec[0]
                        if node_name == "CLIPLoader" and "type" in data:
                            tspec = data["type"]
                            if isinstance(tspec, list) and tspec and isinstance(tspec[0], list):
                                defaults["clip_types"] = tspec[0]
                        if node_name == "KSampler" and "scheduler" in data:
                            sspec = data["scheduler"]
                            if isinstance(sspec, list) and sspec and isinstance(sspec[0], list):
                                defaults["schedulers"] = sspec[0]
                    except Exception:
                        continue
        except Exception:
            pass
        return defaults

    def build_workflow(
        self,
        req: GenerateRequest,
        positive_prompt: str,
        negative_prompt: str,
        seed: int,
    ) -> dict[str, Any]:
        """Build a valid ComfyUI API graph for Illustrious-XL, Anima, or Custom Workflow."""
        if req.model_arch == "custom":
            if not req.custom_workflow_json:
                raise ValueError("请先在「ComfyUI 工作流」面板中选择或导入一个工作流。")
            inspected = inspect_comfy_workflow(req.custom_workflow_json)
            return apply_workflow_bindings(
                inspected["workflow"], inspected["bindings"], req, positive_prompt, negative_prompt, seed
            )

        graph: dict[str, Any] = {}
        next_id = 1

        def alloc() -> str:
            nonlocal next_id
            nid = str(next_id)
            next_id += 1
            return nid

        if req.model_arch in ("anima", "anima_turbo"):
            unet_id = alloc()
            clip_id = alloc()
            vae_id = alloc()
            graph[unet_id] = {
                "class_type": "UNETLoader",
                "inputs": {
                    "unet_name": req.unet_name or "anima_base.safetensors",
                    "weight_dtype": "default",
                },
            }
            graph[clip_id] = {
                "class_type": "CLIPLoader",
                "inputs": {
                    "clip_name": req.clip_name or "qwen_3_06b_base.safetensors",
                    "type": req.clip_type or "qwen_image",
                },
            }
            graph[vae_id] = {
                "class_type": "VAELoader",
                "inputs": {
                    "vae_name": req.vae_name or "qwen_image_vae.safetensors",
                },
            }
            model_ref: list[Any] = [unet_id, 0]
            clip_ref: list[Any] = [clip_id, 0]
            vae_ref: list[Any] = [vae_id, 0]
        else:
            # Illustrious-XL / SDXL Checkpoint pipeline
            ckpt_id = alloc()
            graph[ckpt_id] = {
                "class_type": "CheckpointLoaderSimple",
                "inputs": {
                    "ckpt_name": req.checkpoint or "illustriousXL_v10.safetensors",
                },
            }
            model_ref = [ckpt_id, 0]
            clip_ref = [ckpt_id, 1]
            vae_ref = [ckpt_id, 2]

        # Chain enabled LoRAs cleanly
        for lora in req.loras:
            if not lora.enabled or not lora.name.strip():
                continue
            lora_id = alloc()
            graph[lora_id] = {
                "class_type": "LoraLoader",
                "inputs": {
                    "lora_name": lora.name.strip(),
                    "strength_model": float(lora.strength_model),
                    "strength_clip": float(lora.strength_clip),
                    "model": model_ref,
                    "clip": clip_ref,
                },
            }
            model_ref = [lora_id, 0]
            clip_ref = [lora_id, 1]

        pos_id = alloc()
        neg_id = alloc()
        latent_id = alloc()
        sampler_id = alloc()
        decode_id = alloc()
        save_id = alloc()

        graph[pos_id] = {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": positive_prompt, "clip": clip_ref},
        }
        graph[neg_id] = {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": negative_prompt, "clip": clip_ref},
        }
        graph[latent_id] = {
            "class_type": "EmptyLatentImage",
            "inputs": {
                "width": int(req.width),
                "height": int(req.height),
                "batch_size": int(req.batch_size),
            },
        }
        graph[sampler_id] = {
            "class_type": "KSampler",
            "inputs": {
                "seed": int(seed),
                "steps": int(req.steps),
                "cfg": float(req.cfg),
                "sampler_name": req.sampler,
                "scheduler": req.scheduler,
                "denoise": float(req.denoise),
                "model": model_ref,
                "positive": [pos_id, 0],
                "negative": [neg_id, 0],
                "latent_image": [latent_id, 0],
            },
        }
        graph[decode_id] = {
            "class_type": "VAEDecode",
            "inputs": {"samples": [sampler_id, 0], "vae": vae_ref},
        }
        prefix = f"{req.filename_prefix.strip() or 'Koma'}/{req.model_arch}"
        graph[save_id] = {
            "class_type": "SaveImage",
            "inputs": {"filename_prefix": prefix, "images": [decode_id, 0]},
        }
        return graph

    async def _submit_prompt_http(self, workflow: dict[str, Any], client_id: str) -> str:
        async with self._client(timeout=30.0) as client:
            resp = await client.post(
                f"{self.base_url}/prompt",
                json={"prompt": workflow, "client_id": client_id},
            )
            if resp.status_code != 200:
                raise RuntimeError(f"ComfyUI 拒绝任务 ({resp.status_code}): {resp.text[:300]}")
            prompt_id = resp.json().get("prompt_id")
            if not prompt_id:
                raise RuntimeError("ComfyUI 未返回 prompt_id")
            return str(prompt_id)

    async def execute_prompt(
        self,
        workflow: dict[str, Any],
        on_progress: Callable[[int, int, str], Awaitable[None]] | None = None,
    ) -> dict[str, Any]:
        """
        Connect WebSocket BEFORE submitting POST /prompt so fast Turbo or cached runs never race
        and stall waiting for missed completion events; inspect /history status for errors and
        filter out PreviewImage temp files when real output images exist.
        """
        client_id = str(uuid.uuid4())
        ws_url = self.base_url.replace("http://", "ws://").replace("https://", "wss://") + f"/ws?clientId={client_id}"

        prompt_id: str | None = None
        ws_finished = False
        current_node_label = ""

        # 1. Connect WebSocket first, THEN POST /prompt
        try:
            import websockets

            ws_kwargs: dict[str, Any] = {"max_size": 2**22, "open_timeout": 5.0}
            if not self._trust_env and "proxy" in inspect.signature(websockets.connect).parameters:
                ws_kwargs["proxy"] = None
            async with websockets.connect(ws_url, **ws_kwargs) as ws:
                prompt_id = await self._submit_prompt_http(workflow, client_id)
                while True:
                    raw_msg = await asyncio.wait_for(ws.recv(), timeout=300.0)
                    if isinstance(raw_msg, bytes):
                        continue
                    msg = json.loads(raw_msg)
                    mtype = msg.get("type")
                    mdata = msg.get("data", {}) or {}
                    if mtype == "executing" and mdata.get("prompt_id") == prompt_id:
                        nid = mdata.get("node")
                        if nid is None:
                            ws_finished = True
                            break
                        node_obj = workflow.get(str(nid), {})
                        current_node_label = _node_title(str(nid), node_obj) if isinstance(node_obj, dict) else f"Node #{nid}"
                        if on_progress:
                            await on_progress(0, 1, current_node_label)
                    elif mtype == "progress" and mdata.get("prompt_id") == prompt_id:
                        val = int(mdata.get("value", 0))
                        mx = int(mdata.get("max", 1))
                        if on_progress:
                            await on_progress(val, mx, current_node_label or "KSampler")
                    elif mtype == "execution_error" and mdata.get("prompt_id") == prompt_id:
                        raise RuntimeError(f"ComfyUI 执行出错: {mdata.get('exception_message', '未知错误')}")
                    elif mtype == "execution_interrupted" and mdata.get("prompt_id") == prompt_id:
                        raise asyncio.CancelledError("ComfyUI 任务被中断")
        except (RuntimeError, asyncio.CancelledError):
            raise
        except Exception:
            ws_finished = False
            if prompt_id is None:
                prompt_id = await self._submit_prompt_http(workflow, client_id)

        # 2. Fetch /history/{prompt_id}, check execution status for errors, and filter temp previews
        async with self._client(timeout=30.0) as client:
            for _ in range(180 if not ws_finished else 12):
                hresp = await client.get(f"{self.base_url}/history/{prompt_id}")
                if hresp.status_code == 200:
                    history = hresp.json()
                    if prompt_id in history:
                        entry = history[prompt_id]
                        status_obj = entry.get("status") or {}
                        if status_obj.get("status_str") == "error":
                            err_msg = "ComfyUI 工作流执行失败"
                            for msg_item in status_obj.get("messages") or []:
                                if isinstance(msg_item, list) and len(msg_item) >= 2 and msg_item[0] == "execution_error":
                                    detail = msg_item[1] if isinstance(msg_item[1], dict) else {}
                                    node_t = detail.get("node_type", "")
                                    exc_m = detail.get("exception_message", "")
                                    err_msg = f"ComfyUI 节点 {node_t} 报错: {exc_m}".strip()
                                    break
                            raise RuntimeError(err_msg)

                        output_images: list[dict[str, Any]] = []
                        temp_images: list[dict[str, Any]] = []
                        for _nid, node_out in (entry.get("outputs") or {}).items():
                            for img in node_out.get("images") or []:
                                if img.get("type", "output") == "output":
                                    output_images.append(img)
                                else:
                                    temp_images.append(img)
                        images = output_images if output_images else temp_images
                        return {"prompt_id": prompt_id, "images": images}
                await asyncio.sleep(1.0)
        raise TimeoutError("等待 ComfyUI 出图超时")

    async def download_output_image(self, img_ref: dict[str, Any], base_dir: Path) -> Path:
        raw_fname = str(img_ref.get("filename", "") or "")
        safe_fname = Path(raw_fname).name
        if not safe_fname or safe_fname in (".", ".."):
            raise ValueError(f"非法输出文件名: {raw_fname}")

        raw_sub = str(img_ref.get("subfolder", "") or "").replace("\\", "/")
        safe_parts = [p for p in raw_sub.split("/") if p and p not in (".", "..") and ":" not in p]
        dest_path = (base_dir / Path(*safe_parts) / safe_fname) if safe_parts else (base_dir / safe_fname)

        resolved_base = base_dir.resolve()
        resolved_dest = dest_path.resolve()
        if os.path.commonpath([str(resolved_base), str(resolved_dest)]) != str(resolved_base):
            raise ValueError("拒绝写入目标输出目录之外的路径")

        params = {
            "filename": raw_fname,
            "subfolder": str(img_ref.get("subfolder", "") or ""),
            "type": img_ref.get("type", "output"),
        }
        async with self._client(timeout=60.0) as client:
            resp = await client.get(f"{self.base_url}/view", params=params)
            resp.raise_for_status()
            resolved_dest.parent.mkdir(parents=True, exist_ok=True)
            resolved_dest.write_bytes(resp.content)
        return resolved_dest
