from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from PIL import Image, PngImagePlugin

# Regex to parse A1111/Forge parameter line: e.g. "Steps: 28, Sampler: Euler a, CFG scale: 6, Seed: 12345, Size: 832x1216, Model: xxx"
_A1111_KV_RE = re.compile(r'([A-Za-z0-9_ \-/]+?):\s*("[^"]*"|[^,]+)(?:,\s*|$)')
_WEIGHT_TAG_RE = re.compile(r"^\((.+?):([0-9]+(?:\.[0-9]+)?)\)$")


_UNESCAPED_PAREN_RE = re.compile(r"(?<!\\)([()])")


def _escape_prompt_parens(text: str) -> str:
    """Escape unescaped literal parentheses inside a single tag so ComfyUI/A1111 won't treat them as 1.1x weights."""
    return _UNESCAPED_PAREN_RE.sub(r"\\\1", text)


def _unescape_prompt_parens(text: str) -> str:
    return text.replace(r"\(", "(").replace(r"\)", ")")


_EMOTICON_PAREN_PREFIXES = frozenset({
    ":", ";", "=", ":-", ";-", "=-", ">:", ">;", ">:-", ">;-", "8", "8-", "^", ">",
})


def _is_emoticon_paren(text: str, idx: int) -> bool:
    """Return True only when '(' or ')' at idx is a standalone emoticon token like ':(', ':)', '>:(', '8)'."""
    if idx <= 0:
        return False
    # Right boundary: emoticon paren must end the token (followed by comma, whitespace, or end-of-string)
    if idx + 1 < len(text) and text[idx + 1] not in ", \t":
        return False
    # Left boundary: extract token prefix from previous comma/whitespace to idx
    start = idx - 1
    while start > 0 and text[start - 1] not in ", \t":
        start -= 1
    return text[start:idx] in _EMOTICON_PAREN_PREFIXES


def _has_outer_wrapping_parens(text: str) -> bool:
    """Return True only when the leading unescaped '(' pairs directly with the trailing unescaped ')'."""
    if len(text) < 3 or not (text.startswith("(") and text.endswith(")")):
        return False
    depth = 0
    escaped = False
    for idx, ch in enumerate(text):
        if escaped:
            escaped = False
            continue
        if ch == "\\":
            escaped = True
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0 and idx < len(text) - 1:
                return False
    return depth == 0


def parse_weighted_prompt_tags(raw_prompt: str) -> list[dict[str, Any]]:
    """Split a Booru comma-separated prompt string into structured tags with weights."""
    if not raw_prompt or not raw_prompt.strip():
        return []
    normalized = raw_prompt.replace("\r\n", "\n").replace("\n", ",")
    # Match unescaped '(' and ')' with a stack so unbalanced emoticons like ':('
    # (even when followed later by a weighted tag like '(smile:1.15)') never corrupt paren depth.
    n = len(normalized)
    escaped_flags = [False] * n
    esc = False
    for i, ch in enumerate(normalized):
        if esc:
            escaped_flags[i] = True
            esc = False
        elif ch == "\\":
            esc = True

    matched_parens = [False] * n
    open_stack: list[int] = []
    for i, ch in enumerate(normalized):
        if escaped_flags[i] or (ch in ("(", ")") and _is_emoticon_paren(normalized, i)):
            continue
        if ch == "(":
            open_stack.append(i)
        elif ch == ")" and open_stack:
            matched_parens[open_stack.pop()] = True
            matched_parens[i] = True

    tokens: list[str] = []
    buf: list[str] = []
    depth = 0
    for i, ch in enumerate(normalized):
        if matched_parens[i] and ch == "(":
            depth += 1
            buf.append(ch)
        elif matched_parens[i] and ch == ")":
            depth -= 1
            buf.append(ch)
        elif ch == "," and depth == 0:
            part = "".join(buf).strip()
            if part:
                tokens.append(part)
            buf = []
        else:
            buf.append(ch)
    tail = "".join(buf).strip()
    if tail:
        tokens.append(tail)

    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in tokens:
        weight = 1.0
        text = raw.strip()
        # Loop-unwrap nested weighting parentheses like ((masterpiece)) or ((silver hair:1.2))
        while _has_outer_wrapping_parens(text):
            m = _WEIGHT_TAG_RE.match(text)
            if m:
                inner = m.group(1).strip()
                try:
                    explicit = float(m.group(2))
                except ValueError:
                    explicit = 1.0
                weight *= explicit
                text = inner
            else:
                inner = text[1:-1].strip()
                if not inner:
                    break
                weight *= 1.1
                text = inner

        text = _unescape_prompt_parens(text)
        text = re.sub(r"\s+", " ", text).strip()
        if not text:
            continue
        key = text.lower()
        if key in seen:
            continue
        seen.add(key)
        results.append({"text": text, "weight": round(max(0.1, min(3.0, weight)), 2)})
    return results


def compose_prompt_string(
    tags: list[dict[str, Any]],
    natural_prompt: str = "",
) -> str:
    """Format tag chips + optional natural language prompt into a clean prompt string."""
    parts: list[str] = []
    for item in tags:
        if item.get("muted"):
            continue
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        escaped = _escape_prompt_parens(text)
        weight = float(item.get("weight", 1.0))
        if abs(weight - 1.0) >= 0.01:
            w_str = f"{weight:.2f}".rstrip("0").rstrip(".")
            parts.append(f"({escaped}:{w_str})")
        else:
            parts.append(escaped)
    tag_str = ", ".join(parts)
    nat = natural_prompt.strip()
    if tag_str and nat:
        return f"{tag_str}, {nat}"
    return tag_str or nat


def _collect_active_nodes(prompt_graph: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    """
    Trace upstream from SaveImage nodes while respecting ComfySwitchNode (`switch` bool).
    Prevents bypassed img2img branches (e.g. denoise=0.55) from overwriting active T2I KSampler params.
    """
    saves = [
        str(k)
        for k, v in prompt_graph.items()
        if isinstance(v, dict) and str(v.get("class_type", "")).startswith("SaveImage")
    ]
    if not saves:
        return [(str(k), v) for k, v in prompt_graph.items() if isinstance(v, dict)]

    visited: set[str] = set()
    ordered: list[tuple[str, dict[str, Any]]] = []

    def visit(nid: str) -> None:
        if nid in visited:
            return
        node = prompt_graph.get(nid)
        if not isinstance(node, dict):
            return
        visited.add(nid)
        inputs = node.get("inputs") or {}
        if node.get("class_type") == "ComfySwitchNode" and isinstance(inputs.get("switch"), bool):
            branch_vals = [inputs.get("on_true" if inputs["switch"] else "on_false")]
        else:
            branch_vals = list(inputs.values())
        for val in branch_vals:
            if isinstance(val, list) and len(val) >= 1 and isinstance(val[0], (str, int)):
                child_id = str(val[0])
                if child_id in prompt_graph:
                    visit(child_id)
        ordered.append((nid, node))

    for sid in saves:
        visit(sid)
    return ordered if ordered else [(str(k), v) for k, v in prompt_graph.items() if isinstance(v, dict)]


def _extract_comfyui_graph(prompt_graph: dict[str, Any]) -> dict[str, Any]:
    """Extract generation parameters from a ComfyUI API prompt JSON graph."""
    out: dict[str, Any] = {
        "metadata_format": "comfyui",
        "model_name": "",
        "model_arch": "",
        "prompt": "",
        "negative_prompt": "",
        "natural_prompt": "",
        "seed": "",
        "steps": None,
        "cfg": None,
        "sampler": "",
        "scheduler": "",
        "denoise": None,
        "loras": [],
    }
    if not isinstance(prompt_graph, dict):
        return out

    def resolve_text(node_ref: Any, visited: set[str] | None = None) -> str:
        if isinstance(node_ref, str):
            return node_ref
        if not isinstance(node_ref, list) or not node_ref:
            return ""
        nid = str(node_ref[0])
        if visited is None:
            visited = set()
        if nid in visited:
            return ""
        visited.add(nid)
        node = prompt_graph.get(nid)
        if not isinstance(node, dict):
            return ""
        inputs = node.get("inputs", {})
        for key in ("text", "text_g", "text_l", "prompt", "string", "value"):
            val = inputs.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
            if isinstance(val, list):
                resolved = resolve_text(val, visited)
                if resolved:
                    return resolved
        for key in ("conditioning", "clip"):
            val = inputs.get(key)
            if isinstance(val, list):
                resolved = resolve_text(val, visited)
                if resolved:
                    return resolved
        return ""

    def traces_to_empty_latent(ref: Any, visited: set[str] | None = None) -> bool:
        if not isinstance(ref, list) or not ref:
            return False
        nid = str(ref[0])
        if visited is None:
            visited = set()
        if nid in visited:
            return False
        visited.add(nid)
        node = prompt_graph.get(nid)
        if not isinstance(node, dict):
            return False
        cls = str(node.get("class_type", ""))
        if cls in ("EmptyLatentImage", "EmptySD3LatentImage", "EmptyFlux2LatentImage") or (
            "Empty" in cls and "Latent" in cls
        ):
            return True
        # Stop at another sampler or image encoder (those are downstream / img2img stages)
        if "KSampler" in cls or cls in ("SamplerCustom", "SamplerCustomAdvanced") or "VAEEncode" in cls:
            return False
        inputs = node.get("inputs", {}) or {}
        if cls in ("ComfySwitchNode", "SwitchNode") and "switch" in inputs:
            branch_key = "on_true" if bool(inputs.get("switch")) else "on_false"
            return traces_to_empty_latent(inputs.get(branch_key), visited)
        for key in ("samples", "latent", "latent_image", "input"):
            if isinstance(inputs.get(key), list) and traces_to_empty_latent(inputs.get(key), visited):
                return True
        return False

    def select_primary_sampler(candidates: list[tuple[int, dict[str, Any]]]) -> dict[str, Any] | None:
        if not candidates:
            return None

        def score(item: tuple[int, dict[str, Any]]) -> tuple[int, int, float, int]:
            topo_idx, node = item
            cls = str(node.get("class_type", "")).lower()
            meta = node.get("_meta")
            title = str(meta.get("title", "")).lower() if isinstance(meta, dict) else ""
            inputs = node.get("inputs", {}) or {}
            is_empty = 1 if traces_to_empty_latent(inputs.get("latent_image")) else 0
            not_detailer = 0 if ("detailer" in cls or "detailer" in title or "refiner" in title) else 1
            raw_denoise = inputs.get("denoise")
            denoise_val = float(raw_denoise) if isinstance(raw_denoise, (int, float)) else 1.0
            # Prefer EmptyLatent-connected -> non-detailer -> highest denoise -> earliest upstream node
            return (is_empty, not_detailer, denoise_val, -topo_idx)

        return max(candidates, key=score)[1]

    sampler_candidates: list[tuple[int, dict[str, Any]]] = []
    clip_texts: list[str] = []
    has_unet_loader = False

    for topo_idx, (_nid, node) in enumerate(_collect_active_nodes(prompt_graph)):
        if not isinstance(node, dict):
            continue
        cls = str(node.get("class_type", ""))
        inputs = node.get("inputs", {}) or {}

        if cls in ("CheckpointLoaderSimple", "CheckpointLoader"):
            ckpt = str(inputs.get("ckpt_name", ""))
            if ckpt and not out["model_name"]:
                out["model_name"] = ckpt
                low = ckpt.lower()
                if "anima" in low:
                    out["model_arch"] = "anima"
                elif "illustrious" in low or "ilxl" in low or "noob" in low or "sdxl" in low:
                    out["model_arch"] = "illustrious"
        elif cls in ("UNETLoader", "DiffusionModelLoader"):
            unet = str(inputs.get("unet_name", ""))
            has_unet_loader = True
            if unet:
                out["model_name"] = unet
                out["model_arch"] = "anima" if "anima" in unet.lower() else (out["model_arch"] or "anima")
        elif cls in ("LoraLoader", "LoraLoaderModelOnly"):
            lora_name = str(inputs.get("lora_name", ""))
            if lora_name:
                out["loras"].append({
                    "name": lora_name,
                    "strength_model": inputs.get("strength_model", 1.0),
                    "strength_clip": inputs.get("strength_clip", inputs.get("strength_model", 1.0)),
                })
        elif "KSampler" in cls or cls in ("SamplerCustom", "SamplerCustomAdvanced"):
            sampler_candidates.append((topo_idx, node))
        elif cls == "CLIPTextEncode":
            txt = inputs.get("text")
            if isinstance(txt, str) and txt.strip():
                clip_texts.append(txt.strip())

    ksampler_node = select_primary_sampler(sampler_candidates)

    if ksampler_node:
        inputs = ksampler_node.get("inputs", {}) or {}
        if "seed" in inputs:
            out["seed"] = str(inputs["seed"])
        elif "noise_seed" in inputs:
            out["seed"] = str(inputs["noise_seed"])
        if isinstance(inputs.get("steps"), (int, float)):
            out["steps"] = int(inputs["steps"])
        if isinstance(inputs.get("cfg"), (int, float)):
            out["cfg"] = float(inputs["cfg"])
        if isinstance(inputs.get("sampler_name"), str):
            out["sampler"] = inputs["sampler_name"]
        if isinstance(inputs.get("scheduler"), str):
            out["scheduler"] = inputs["scheduler"]
        if isinstance(inputs.get("denoise"), (int, float)):
            out["denoise"] = float(inputs["denoise"])

        pos = resolve_text(inputs.get("positive"))
        neg = resolve_text(inputs.get("negative"))
        if pos:
            out["prompt"] = pos
        if neg:
            out["negative_prompt"] = neg

    if not out["prompt"] and clip_texts:
        out["prompt"] = clip_texts[0]
        if len(clip_texts) > 1 and not out["negative_prompt"]:
            out["negative_prompt"] = clip_texts[1]

    if not out["model_arch"]:
        if has_unet_loader:
            out["model_arch"] = "anima"
        elif out["model_name"]:
            out["model_arch"] = "illustrious"

    # Extract optional Koma metadata block if present (keeps legacy _atelier compatibility)
    koma_meta = prompt_graph.get("_koma") or prompt_graph.get("_atelier")
    if isinstance(koma_meta, dict):
        if koma_meta.get("model_arch"):
            out["model_arch"] = str(koma_meta["model_arch"])
        if koma_meta.get("natural_prompt"):
            out["natural_prompt"] = str(koma_meta["natural_prompt"])

    return out


def _extract_a1111_parameters(param_str: str) -> dict[str, Any]:
    """Parse A1111 / Forge / WebUI PNG 'parameters' text chunk."""
    out: dict[str, Any] = {
        "metadata_format": "a1111",
        "model_name": "",
        "model_arch": "",
        "prompt": "",
        "negative_prompt": "",
        "natural_prompt": "",
        "seed": "",
        "steps": None,
        "cfg": None,
        "sampler": "",
        "scheduler": "",
        "denoise": None,
        "loras": [],
    }
    text = param_str.strip()
    if not text:
        return out

    lines = text.splitlines()
    # Last line starting with Steps: is usually the parameter block
    param_line_idx = -1
    for i in range(len(lines) - 1, -1, -1):
        if "Steps:" in lines[i]:
            param_line_idx = i
            break

    body_lines = lines[:param_line_idx] if param_line_idx >= 0 else lines
    param_line = lines[param_line_idx] if param_line_idx >= 0 else ""

    body = "\n".join(body_lines)
    if "Negative prompt:" in body:
        pos_part, neg_part = body.split("Negative prompt:", 1)
        out["prompt"] = pos_part.strip()
        out["negative_prompt"] = neg_part.strip()
    else:
        out["prompt"] = body.strip()

    # Extract inline <lora:name:weight> tags and strip them from prompt text so ComfyUI CLIP won't receive raw A1111 syntax
    lora_re = re.compile(r"<lora:([^:>]+):([0-9.+-]+)>")
    for m in lora_re.finditer(out["prompt"]):
        try:
            w = float(m.group(2))
        except ValueError:
            w = 1.0
        out["loras"].append({"name": m.group(1), "strength_model": w, "strength_clip": w})
    if out["loras"]:
        cleaned = lora_re.sub("", out["prompt"])
        cleaned = re.sub(r"\s*,\s*,+", ", ", cleaned).strip(" ,\n\t")
        out["prompt"] = cleaned

    if param_line:
        for m in _A1111_KV_RE.finditer(param_line):
            k = m.group(1).strip().lower()
            v = m.group(2).strip().strip('"')
            if k == "steps":
                try:
                    out["steps"] = int(v)
                except ValueError:
                    pass
            elif k in ("cfg scale", "cfg"):
                try:
                    out["cfg"] = float(v)
                except ValueError:
                    pass
            elif k == "seed":
                out["seed"] = v
            elif k == "sampler":
                out["sampler"] = v
            elif k in ("schedule type", "scheduler"):
                out["scheduler"] = v
            elif k in ("denoising strength", "denoise"):
                try:
                    out["denoise"] = float(v)
                except ValueError:
                    pass
            elif k == "model":
                out["model_name"] = v
                low = v.lower()
                if "anima" in low:
                    out["model_arch"] = "anima"
                elif "illustrious" in low or "sdxl" in low or "noob" in low:
                    out["model_arch"] = "illustrious"

    return out


def extract_image_metadata(file_path: Path) -> dict[str, Any]:
    """Read dimensions and embedded AI generation metadata from PNG/WebP/JPEG without loading full pixel buffer."""
    result: dict[str, Any] = {
        "width": 0,
        "height": 0,
        "model_name": "",
        "model_arch": "",
        "prompt": "",
        "negative_prompt": "",
        "natural_prompt": "",
        "seed": "",
        "steps": None,
        "cfg": None,
        "sampler": "",
        "scheduler": "",
        "denoise": None,
        "loras": [],
        "metadata_format": "",
        "raw_metadata": "",
    }
    try:
        with Image.open(file_path) as img:
            result["width"], result["height"] = img.size
            info = img.info or {}

            # 1. ComfyUI PNG metadata ('prompt' and/or 'workflow')
            if "prompt" in info:
                raw_prompt_str = str(info["prompt"])
                try:
                    prompt_obj = json.loads(raw_prompt_str)
                    parsed = _extract_comfyui_graph(prompt_obj)
                    result.update(parsed)
                    raw_bundle: dict[str, Any] = {"prompt": prompt_obj}
                    if "workflow" in info:
                        try:
                            raw_bundle["workflow"] = json.loads(str(info["workflow"]))
                        except Exception:
                            raw_bundle["workflow"] = str(info["workflow"])
                    result["raw_metadata"] = json.dumps(raw_bundle, ensure_ascii=False)
                    return result
                except Exception:
                    pass

            # 2. A1111 / Forge PNG 'parameters'
            if "parameters" in info:
                param_str = str(info["parameters"])
                parsed = _extract_a1111_parameters(param_str)
                result.update(parsed)
                result["raw_metadata"] = param_str
                return result

            # 3. NovelAI PNG metadata ('Software': 'NovelAI', 'Comment': JSON)
            if "Comment" in info and "Description" in info:
                try:
                    comment_obj = json.loads(str(info["Comment"]))
                    result["metadata_format"] = "novelai"
                    result["prompt"] = str(info.get("Description", "")).strip()
                    result["negative_prompt"] = str(comment_obj.get("uc", "")).strip()
                    if "steps" in comment_obj:
                        result["steps"] = int(comment_obj["steps"])
                    if "scale" in comment_obj:
                        result["cfg"] = float(comment_obj["scale"])
                    if "seed" in comment_obj:
                        result["seed"] = str(comment_obj["seed"])
                    if "sampler" in comment_obj:
                        result["sampler"] = str(comment_obj["sampler"])
                    result["model_name"] = str(info.get("Source", "NovelAI"))
                    result["raw_metadata"] = json.dumps(comment_obj, ensure_ascii=False)
                    return result
                except Exception:
                    pass

            # 4. Koma WebP / EXIF UserComment fallback (stored after PNG->WebP conversion!)
            exif = img.getexif()
            if exif:
                # 0x9286 UserComment or 0x010E ImageDescription
                desc = exif.get(0x010E)
                if isinstance(desc, bytes):
                    desc = desc.decode("utf-8", errors="ignore")
                if isinstance(desc, str) and desc.strip():
                    try:
                        payload = json.loads(desc)
                        if isinstance(payload, dict) and (payload.get("_koma_webp") or payload.get("_atelier_webp")):
                            for key in (
                                "model_name",
                                "model_arch",
                                "prompt",
                                "negative_prompt",
                                "natural_prompt",
                                "seed",
                                "steps",
                                "cfg",
                                "sampler",
                                "scheduler",
                                "denoise",
                                "loras",
                                "metadata_format",
                            ):
                                if key in payload:
                                    result[key] = payload[key]
                            if isinstance(payload.get("raw_metadata"), str) and payload["raw_metadata"].strip():
                                result["raw_metadata"] = payload["raw_metadata"]
                            else:
                                result["raw_metadata"] = desc
                            return result
                    except Exception:
                        parsed = _extract_a1111_parameters(desc)
                        if parsed["prompt"]:
                            result.update(parsed)
                            result["raw_metadata"] = desc
                            return result
    except Exception:
        pass
    return result


def build_png_metadata(
    prompt: str,
    negative_prompt: str,
    model_name: str,
    model_arch: str,
    seed: int,
    steps: int,
    cfg: float,
    sampler: str,
    scheduler: str,
    width: int,
    height: int,
    denoise: float = 1.0,
    loras: list[dict[str, Any]] | None = None,
    natural_prompt: str = "",
    clip_name: str = "qwen_3_06b_base.safetensors",
    clip_type: str = "qwen_image",
    vae_name: str = "qwen_image_vae.safetensors",
) -> PngImagePlugin.PngInfo:
    """Create a PngInfo containing both valid ComfyUI API JSON and A1111 parameters text."""
    pnginfo = PngImagePlugin.PngInfo()
    graph: dict[str, Any] = {}
    next_id = 1

    def alloc() -> str:
        nonlocal next_id
        nid = str(next_id)
        next_id += 1
        return nid

    if model_arch.startswith("anima"):
        unet_id = alloc()
        clip_id = alloc()
        vae_id = alloc()
        graph[unet_id] = {
            "class_type": "UNETLoader",
            "_meta": {"title": "Load Diffusion Model (Anima)"},
            "inputs": {"unet_name": model_name, "weight_dtype": "default"},
        }
        graph[clip_id] = {
            "class_type": "CLIPLoader",
            "_meta": {"title": "Load Text Encoder (Qwen)"},
            "inputs": {"clip_name": clip_name or "qwen_3_06b_base.safetensors", "type": clip_type or "qwen_image"},
        }
        graph[vae_id] = {
            "class_type": "VAELoader",
            "_meta": {"title": "Load VAE"},
            "inputs": {"vae_name": vae_name or "qwen_image_vae.safetensors"},
        }
        model_ref: list[Any] = [unet_id, 0]
        clip_ref: list[Any] = [clip_id, 0]
        vae_ref: list[Any] = [vae_id, 0]
    else:
        ckpt_id = alloc()
        graph[ckpt_id] = {
            "class_type": "CheckpointLoaderSimple",
            "_meta": {"title": "Load Checkpoint"},
            "inputs": {"ckpt_name": model_name},
        }
        model_ref = [ckpt_id, 0]
        clip_ref = [ckpt_id, 1]
        vae_ref = [ckpt_id, 2]

    for lora in loras or []:
        lname = str(lora.get("name", "")).strip()
        if not lname:
            continue
        lid = alloc()
        graph[lid] = {
            "class_type": "LoraLoader",
            "inputs": {
                "lora_name": lname,
                "strength_model": float(lora.get("strength_model", 0.8)),
                "strength_clip": float(lora.get("strength_clip", 0.8)),
                "model": model_ref,
                "clip": clip_ref,
            },
        }
        model_ref = [lid, 0]
        clip_ref = [lid, 1]

    pos_id = alloc()
    neg_id = alloc()
    latent_id = alloc()
    sampler_id = alloc()
    decode_id = alloc()
    save_id = alloc()

    graph[pos_id] = {
        "class_type": "CLIPTextEncode",
        "_meta": {"title": "Positive Prompt"},
        "inputs": {"text": prompt, "clip": clip_ref},
    }
    graph[neg_id] = {
        "class_type": "CLIPTextEncode",
        "_meta": {"title": "Negative Prompt"},
        "inputs": {"text": negative_prompt, "clip": clip_ref},
    }
    graph[latent_id] = {
        "class_type": "EmptyLatentImage",
        "_meta": {"title": "Empty Latent Image"},
        "inputs": {"width": width, "height": height, "batch_size": 1},
    }
    graph[sampler_id] = {
        "class_type": "KSampler",
        "_meta": {"title": "KSampler"},
        "inputs": {
            "seed": seed,
            "steps": steps,
            "cfg": cfg,
            "sampler_name": sampler,
            "scheduler": scheduler,
            "denoise": denoise,
            "model": model_ref,
            "positive": [pos_id, 0],
            "negative": [neg_id, 0],
            "latent_image": [latent_id, 0],
        },
    }
    graph[decode_id] = {
        "class_type": "VAEDecode",
        "_meta": {"title": "VAE Decode"},
        "inputs": {"samples": [sampler_id, 0], "vae": vae_ref},
    }
    graph[save_id] = {
        "class_type": "SaveImage",
        "_meta": {"title": "Save Image"},
        "inputs": {"filename_prefix": f"Koma/{model_arch}", "images": [decode_id, 0]},
    }
    graph["_koma"] = {
        "model_arch": model_arch,
        "natural_prompt": natural_prompt,
        "loras": loras or [],
    }

    pnginfo.add_text("prompt", json.dumps(graph, ensure_ascii=False))
    a1111_text = (
        f"{prompt}\n"
        f"Negative prompt: {negative_prompt}\n"
        f"Steps: {steps}, Sampler: {sampler}, Schedule type: {scheduler}, "
        f"CFG scale: {cfg}, Seed: {seed}, Size: {width}x{height}, "
        f"Model: {model_name}, Denoising strength: {denoise}"
    )
    pnginfo.add_text("parameters", a1111_text)
    return pnginfo
