from __future__ import annotations

import asyncio
import hashlib
import json
import re
import struct
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException

from ..comfy_launcher import resolve_comfyui_root
from ..db import db_session, get_settings, utc_now
from ..schemas import LoraAutoDetectRequest, LoraProfileUpsert

router = APIRouter(prefix="/api/loras", tags=["loras"])

_GENERIC_TRAIN_TAGS = {
    "1girl", "solo", "looking at viewer", "simple background", "white background",
    "upper body", "full body", "standing", "long hair", "blush", "smile",
    "closed mouth", "open mouth", "blue eyes", "breasts", "thighs", "navel",
}


def _normalize_lora_key(raw: str) -> str:
    """Normalize a LoRA relative path key using POSIX '/' separators while preserving subdirectories."""
    s = str(raw or "").strip().replace("\\", "/")
    while s.startswith("./"):
        s = s[2:]
    s = s.lstrip("/")
    # Collapse duplicate slashes
    while "//" in s:
        s = s.replace("//", "/")
    return s


def _parse_extra_model_paths_lora_dirs(yaml_path: Path) -> list[Path]:
    """Lightweight parser for ComfyUI extra_model_paths.yaml to extract configured loras directories."""
    if not yaml_path.is_file():
        return []
    out: list[Path] = []
    try:
        lines = yaml_path.read_text(encoding="utf-8", errors="ignore").splitlines()
    except OSError:
        return []

    base_path: Path | None = None
    in_loras_block = False
    block_indent = 0

    def _add_lora_entry(raw_entry: str) -> None:
        cleaned = raw_entry.strip().strip('"').strip("'")
        if not cleaned or cleaned.startswith("#"):
            return
        p = Path(cleaned).expanduser()
        if not p.is_absolute() and base_path is not None:
            p = base_path / p
        try:
            if p.is_dir():
                resolved = p.resolve()
                if resolved not in out:
                    out.append(resolved)
        except OSError:
            pass

    for raw_line in lines:
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))

        if in_loras_block:
            if indent > block_indent:
                _add_lora_entry(stripped.lstrip("- "))
                continue
            in_loras_block = False

        if indent == 0 and stripped.endswith(":"):
            # New top-level section resets base_path
            base_path = None
            continue

        if ":" in stripped:
            key, val = stripped.split(":", 1)
            k = key.strip().lower()
            v = val.split("#", 1)[0].strip()
            if k == "base_path" and v:
                bp = Path(v.strip('"').strip("'")).expanduser()
                base_path = bp
            elif k == "loras":
                if v in ("", "|", ">", "|-", ">-"):
                    in_loras_block = True
                    block_indent = indent
                else:
                    for part in v.split("\n"):
                        _add_lora_entry(part)
    return out


def _get_lora_dirs() -> list[Path]:
    settings = get_settings()
    dirs: list[Path] = []

    def _add_if_dir(cand: Path) -> None:
        try:
            if cand.is_dir():
                resolved = cand.resolve()
                if resolved not in dirs:
                    dirs.append(resolved)
        except OSError:
            pass

    root = resolve_comfyui_root(settings)
    if root:
        for cand in (root / "ComfyUI" / "models" / "loras", root / "models" / "loras"):
            _add_if_dir(cand)
        for yaml_cand in (root / "ComfyUI" / "extra_model_paths.yaml", root / "extra_model_paths.yaml"):
            for extra_dir in _parse_extra_model_paths_lora_dirs(yaml_cand):
                _add_if_dir(extra_dir)

    shared = (settings.get("shared_models_root") or "").strip()
    if shared:
        p = Path(shared).expanduser()
        if p.name.lower() in ("lora", "loras"):
            _add_if_dir(p)
        else:
            # Never fall back to scanning the generic models root (would hash GB-sized checkpoints/UNETs)
            for cand in (p / "loras", p / "Lora", p / "models" / "loras", p / "models" / "Lora"):
                _add_if_dir(cand)
    return dirs


def _find_local_lora_files() -> dict[str, Path]:
    """Return {canonical_relative_path: absolute_Path} preserving subdirectories cleanly."""
    found: dict[str, Path] = {}
    for d in _get_lora_dirs():
        try:
            for item in d.rglob("*.safetensors"):
                if item.is_file():
                    rel_key = _normalize_lora_key(str(item.relative_to(d)))
                    if rel_key:
                        found.setdefault(rel_key, item)
        except OSError:
            continue
    return found


def _normalize_str_list(items: list[str]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in items:
        s = str(raw or "").strip()
        if not s:
            continue
        k = s.lower()
        if k not in seen:
            seen.add(k)
            out.append(s)
    return out


_CIVITAI_SAMPLER_MAP = {
    "euler a": ("euler_ancestral", "normal"),
    "euler ancestral": ("euler_ancestral", "normal"),
    "euler": ("euler", "normal"),
    "dpm++ 2m": ("dpmpp_2m", "normal"),
    "dpm++ 2m karras": ("dpmpp_2m", "karras"),
    "dpm++ 2m sde": ("dpmpp_2m_sde", "normal"),
    "dpm++ 2m sde karras": ("dpmpp_2m_sde", "karras"),
    "dpm++ sde": ("dpmpp_sde", "normal"),
    "dpm++ sde karras": ("dpmpp_sde", "karras"),
    "er_sde simple": ("er_sde", "simple"),
    "er_sde": ("er_sde", "simple"),
}


def _normalize_recommended_params(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    if isinstance(raw.get("steps"), (int, float)) and 1 <= int(raw["steps"]) <= 150:
        out["steps"] = int(raw["steps"])
    if isinstance(raw.get("cfg"), (int, float)) and 0.0 <= float(raw["cfg"]) <= 30.0:
        out["cfg"] = round(float(raw["cfg"]), 2)
    if isinstance(raw.get("width"), (int, float)) and 256 <= int(raw["width"]) <= 2048:
        out["width"] = int(raw["width"])
    if isinstance(raw.get("height"), (int, float)) and 256 <= int(raw["height"]) <= 2048:
        out["height"] = int(raw["height"])
    if isinstance(raw.get("sampler"), str) and raw["sampler"].strip():
        out["sampler"] = raw["sampler"].strip()
    if isinstance(raw.get("scheduler"), str) and raw["scheduler"].strip():
        out["scheduler"] = raw["scheduler"].strip()
    if isinstance(raw.get("clip_type"), str) and raw["clip_type"].strip():
        out["clip_type"] = raw["clip_type"].strip()
    return out


def _serialize_profile(row: Any, local_files: dict[str, Path] | None = None) -> dict[str, Any]:
    d = dict(row)
    fname = _normalize_lora_key(d["file_name"])
    exists_locally = True if local_files is None else (fname in local_files)
    raw_params = d.get("recommended_params_json") or "{}"
    try:
        rec_params = _normalize_recommended_params(json.loads(raw_params))
    except Exception:
        rec_params = {}
    return {
        "id": d["id"],
        "file_name": fname,
        "display_name": d["display_name"] or Path(fname).stem,
        "model_arch": d["model_arch"] or "unknown",
        "recommended_weight": float(d["recommended_weight"] if d["recommended_weight"] is not None else 0.8),
        "trigger_words": json.loads(d["trigger_words_json"] or "[]"),
        "recommended_tags": json.loads(d["recommended_tags_json"] or "[]"),
        "recommended_params": rec_params,
        "notes": d["notes"] or "",
        "civitai_model_id": d["civitai_model_id"],
        "sha256": d["sha256"] or "",
        "exists_locally": exists_locally,
        "created_at": d["created_at"],
        "updated_at": d["updated_at"],
    }


def _inspect_safetensors_local(path: Path) -> dict[str, Any]:
    """Read safetensors JSON header to infer base architecture, title, and high-frequency training tags."""
    arch = "unknown"
    display_name = path.stem
    top_tags: list[str] = []
    try:
        with path.open("rb") as f:
            hlen = struct.unpack("<Q", f.read(8))[0]
            if hlen > 32 * 1024 * 1024:
                return {"model_arch": arch, "display_name": display_name, "recommended_tags": []}
            header = json.loads(f.read(hlen).decode("utf-8"))
    except Exception:
        return {"model_arch": arch, "display_name": display_name, "recommended_tags": []}

    meta = header.get("__metadata__", {}) or {}
    tkeys = [k for k in header.keys() if k != "__metadata__"]

    title = str(meta.get("modelspec.title") or meta.get("ss_output_name") or "").strip()
    if title:
        display_name = title

    sd_name = str(meta.get("ss_sd_model_name") or "").lower()
    base_ver = str(meta.get("ss_base_model_version") or "").lower()
    spec_arch = str(meta.get("modelspec.architecture") or "").lower()
    net_mod = str(meta.get("ss_network_module") or "").lower()
    fname_low = path.name.lower()

    has_te2 = any("lora_te2_" in k for k in tkeys)
    has_single_te = any(k.startswith("lora_te_") for k in tkeys)
    has_anima_keys = any(
        "lora_unet_blocks_0_cross_attn" in k or "adaln_modulation_cross_attn" in k
        for k in tkeys
    )
    has_sdxl_attn2 = False
    for k in tkeys:
        if "attn2_to_k" in k or "attn2.to_k" in k:
            shape = header.get(k, {}).get("shape") or []
            if 2048 in shape:
                has_sdxl_attn2 = True
                break

    if "anima" in sd_name or "anima" in net_mod or "anima" in fname_low or has_anima_keys:
        arch = "anima"
    elif (
        "illustrious" in sd_name
        or "wai" in sd_name
        or "noob" in sd_name
        or "illustrious" in fname_low
        or "sdxl" in base_ver
        or "xl" in spec_arch
        or has_te2
        or has_sdxl_attn2
    ):
        arch = "illustrious"
    elif has_single_te:
        arch = "sd15"

    if "ss_tag_frequency" in meta:
        try:
            tf = json.loads(meta["ss_tag_frequency"])
            merged: dict[str, int] = {}
            for _ds, counts in tf.items():
                if isinstance(counts, dict):
                    for tag, cnt in counts.items():
                        t = str(tag).strip()
                        if t:
                            merged[t] = merged.get(t, 0) + int(cnt)
            ranked = sorted(merged.items(), key=lambda x: x[1], reverse=True)
            for tag, _cnt in ranked:
                if tag.lower() not in _GENERIC_TRAIN_TAGS:
                    top_tags.append(tag)
                if len(top_tags) >= 12:
                    break
        except Exception:
            pass

    return {
        "model_arch": arch,
        "display_name": display_name,
        "recommended_tags": top_tags,
    }


def _compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(8 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _map_civitai_base(base_model: str) -> str:
    low = (base_model or "").lower()
    if "anima" in low:
        return "anima"
    if "illustrious" in low or "noob" in low or "pony" in low or "sdxl" in low:
        return "illustrious"
    if "sd 1.5" in low or "sd1.5" in low:
        return "sd15"
    return "unknown"


async def _lookup_civitai_by_hash(
    client: httpx.AsyncClient,
    sha256: str,
) -> tuple[dict[str, Any] | None, bool]:
    """Query Civitai by SHA-256 using a shared AsyncClient. Returns (info_or_none, network_failed)."""
    url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha256}"
    try:
        resp = await client.get(url)
        if resp.status_code != 200:
            return None, False
        v = resp.json()
        model_id = v.get("modelId")
        model_name = (v.get("model") or {}).get("name") or ""
        base_arch = _map_civitai_base(str(v.get("baseModel") or ""))
        trained_words = [str(w).strip() for w in (v.get("trainedWords") or []) if str(w).strip()]
        raw_desc = str(v.get("description") or "")
        if not raw_desc and model_id:
            try:
                mresp = await client.get(f"https://civitai.com/api/v1/models/{model_id}")
                if mresp.status_code == 200:
                    raw_desc = str(mresp.json().get("description") or "")
            except Exception:
                pass
        clean_desc = " ".join(re.sub(r"<[^>]+>", " ", raw_desc).split())[:280]
        sample_params: dict[str, Any] = {}
        for im in (v.get("images") or [])[:4]:
            meta = im.get("meta") if isinstance(im, dict) else None
            if not isinstance(meta, dict):
                continue
            if "steps" not in sample_params and isinstance(meta.get("steps"), (int, float)):
                sample_params["steps"] = int(meta["steps"])
            if "cfg" not in sample_params and isinstance(meta.get("cfgScale"), (int, float)):
                sample_params["cfg"] = float(meta["cfgScale"])
            if "sampler" not in sample_params and isinstance(meta.get("sampler"), str):
                mapped = _CIVITAI_SAMPLER_MAP.get(meta["sampler"].strip().lower())
                if mapped:
                    sample_params["sampler"], sample_params["scheduler"] = mapped
            if "width" not in sample_params and isinstance(meta.get("Size"), str) and "x" in meta["Size"].lower():
                parts = meta["Size"].lower().split("x", 1)
                if parts[0].strip().isdigit() and parts[1].strip().isdigit():
                    sample_params["width"] = int(parts[0].strip())
                    sample_params["height"] = int(parts[1].strip())
            if sample_params:
                break
        return {
            "civitai_model_id": int(model_id) if model_id else None,
            "display_name": model_name,
            "model_arch": base_arch,
            "trigger_words": trained_words,
            "recommended_params": _normalize_recommended_params(sample_params),
            "notes": clean_desc,
        }, False
    except (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError):
        return None, True
    except Exception:
        return None, False


@router.get("/profiles")
def list_lora_profiles() -> list[dict[str, Any]]:
    local_files = _find_local_lora_files()
    with db_session() as conn:
        rows = conn.execute("SELECT * FROM lora_profiles ORDER BY updated_at DESC, file_name ASC").fetchall()
        return [_serialize_profile(r, local_files) for r in rows]


@router.put("/profiles/{file_name:path}")
def upsert_lora_profile(file_name: str, payload: LoraProfileUpsert) -> dict[str, Any]:
    clean_name = _normalize_lora_key(file_name)
    if not clean_name:
        raise HTTPException(status_code=400, detail="LoRA 文件名不能为空")
    now = utc_now()
    triggers = _normalize_str_list(payload.trigger_words)
    rec_tags = _normalize_str_list(payload.recommended_tags)
    rec_params = _normalize_recommended_params(payload.recommended_params)
    display_name = payload.display_name.strip() or Path(clean_name).stem

    with db_session() as conn:
        existing = conn.execute("SELECT * FROM lora_profiles WHERE file_name = ?", (clean_name,)).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE lora_profiles
                SET display_name = ?, model_arch = ?, recommended_weight = ?,
                    trigger_words_json = ?, recommended_tags_json = ?, recommended_params_json = ?,
                    notes = ?, updated_at = ?
                WHERE file_name = ?
                """,
                (
                    display_name,
                    payload.model_arch.strip() or "unknown",
                    float(payload.recommended_weight),
                    json.dumps(triggers, ensure_ascii=False),
                    json.dumps(rec_tags, ensure_ascii=False),
                    json.dumps(rec_params, ensure_ascii=False),
                    payload.notes.strip(),
                    now,
                    clean_name,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO lora_profiles
                (file_name, display_name, model_arch, recommended_weight, trigger_words_json,
                 recommended_tags_json, recommended_params_json, notes, civitai_model_id, sha256, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '', ?, ?)
                """,
                (
                    clean_name,
                    display_name,
                    payload.model_arch.strip() or "unknown",
                    float(payload.recommended_weight),
                    json.dumps(triggers, ensure_ascii=False),
                    json.dumps(rec_tags, ensure_ascii=False),
                    json.dumps(rec_params, ensure_ascii=False),
                    payload.notes.strip(),
                    now,
                    now,
                ),
            )
        row = conn.execute("SELECT * FROM lora_profiles WHERE file_name = ?", (clean_name,)).fetchone()
    return _serialize_profile(row, _find_local_lora_files())


@router.delete("/profiles/{file_name:path}")
def delete_lora_profile(file_name: str) -> dict[str, Any]:
    clean_name = _normalize_lora_key(file_name)
    with db_session() as conn:
        cur = conn.execute("DELETE FROM lora_profiles WHERE file_name = ?", (clean_name,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到该 LoRA 档案")
    return {"ok": True, "file_name": clean_name}


@router.post("/profiles/auto-detect")
async def auto_detect_lora_profiles(payload: LoraAutoDetectRequest) -> dict[str, Any]:
    local_files = _find_local_lora_files()
    if payload.file_name:
        target_name = _normalize_lora_key(payload.file_name)
        target_path = local_files.get(target_name)
        if target_path is None and "/" not in target_name:
            # Only fall back to bare basename when it matches uniquely across subdirs
            matches = [(k, p) for k, p in local_files.items() if Path(k).name.lower() == target_name.lower()]
            if len(matches) == 1:
                target_name, target_path = matches[0]
        if target_path is None:
            raise HTTPException(status_code=404, detail=f"未在本地 models/loras 目录找到 {target_name}")
        targets = [(target_name, target_path)]
    else:
        # Preserve exact normalized relative paths (no basename stripping!)
        seen_paths: set[Path] = set()
        targets = []
        for fname, fpath in sorted(local_files.items(), key=lambda x: x[0].lower()):
            if fpath not in seen_paths:
                seen_paths.add(fpath)
                targets.append((fname, fpath))

    now = utc_now()
    existing_map: dict[str, dict[str, Any]] = {}
    with db_session() as conn:
        for row in conn.execute("SELECT * FROM lora_profiles").fetchall():
            d = dict(row)
            existing_map[_normalize_lora_key(d["file_name"])] = d

    work_items: list[tuple[str, Path, dict[str, Any] | None]] = []
    skipped = 0
    for fname, fpath in targets:
        existing = existing_map.get(fname)
        # Allow non-overwrite batch scans to backfill profiles whose Civitai lookup previously failed/circuit-broke
        needs_civitai_backfill = bool(
            payload.fetch_civitai and existing and not str(existing.get("sha256") or "").strip()
        )
        if existing and not payload.overwrite and not payload.file_name and not needs_civitai_backfill:
            skipped += 1
            continue
        work_items.append((fname, fpath, existing))

    sem = asyncio.Semaphore(4)
    consecutive_net_failures = 0
    civitai_circuit_open = False

    async def _inspect_one(
        client: httpx.AsyncClient | None,
        fname: str,
        fpath: Path,
        existing: dict[str, Any] | None,
    ) -> dict[str, Any]:
        nonlocal consecutive_net_failures, civitai_circuit_open
        async with sem:
            local_info = await asyncio.to_thread(_inspect_safetensors_local, fpath)
            existing_sha = str(existing["sha256"]) if (existing and existing.get("sha256")) else ""
            persisted_sha = existing_sha
            civitai_info: dict[str, Any] | None = None

            if payload.fetch_civitai and client is not None and not civitai_circuit_open:
                computed_sha = existing_sha or await asyncio.to_thread(_compute_sha256, fpath)
                if not civitai_circuit_open:
                    civitai_info, net_failed = await _lookup_civitai_by_hash(client, computed_sha)
                    if net_failed:
                        consecutive_net_failures += 1
                        if consecutive_net_failures >= 2:
                            civitai_circuit_open = True
                    else:
                        consecutive_net_failures = 0
                        # Only persist sha256 once Civitai actually responded (200 or 404), so network-failed
                        # items remain eligible for automatic backfill after connectivity recovers.
                        persisted_sha = computed_sha

            display_name = (
                (civitai_info.get("display_name") if civitai_info else "")
                or local_info["display_name"]
                or Path(fname).stem
            )
            arch = (
                (civitai_info.get("model_arch") if civitai_info and civitai_info.get("model_arch") != "unknown" else "")
                or local_info["model_arch"]
                or "unknown"
            )
            triggers = _normalize_str_list((civitai_info.get("trigger_words") if civitai_info else []) or [])
            rec_tags = _normalize_str_list(
                [t for t in local_info.get("recommended_tags", []) if t.lower() not in {w.lower() for w in triggers}]
            )
            notes = (civitai_info.get("notes") if civitai_info else "") or ""
            civitai_id = civitai_info.get("civitai_model_id") if civitai_info else None
            rec_params = _normalize_recommended_params(
                civitai_info.get("recommended_params") if civitai_info else {}
            )
            rec_weight = float(existing["recommended_weight"]) if (existing and existing.get("recommended_weight") is not None) else 0.8

            return {
                "file_name": fname,
                "existing": existing,
                "display_name": display_name,
                "model_arch": arch,
                "recommended_weight": rec_weight,
                "trigger_words": triggers,
                "recommended_tags": rec_tags,
                "recommended_params": rec_params,
                "notes": notes,
                "civitai_model_id": civitai_id,
                "sha256": persisted_sha,
            }

    if payload.fetch_civitai and work_items:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(8.0, connect=3.0),
            headers={"User-Agent": "Koma-Workbench/1.0"},
        ) as shared_client:
            inspected_results = await asyncio.gather(
                *(_inspect_one(shared_client, fn, fp, ex) for fn, fp, ex in work_items)
            )
    else:
        inspected_results = await asyncio.gather(
            *(_inspect_one(None, fn, fp, ex) for fn, fp, ex in work_items)
        )

    updated_profiles: list[dict[str, Any]] = []
    if payload.dry_run:
        for item in inspected_results:
            existing = item["existing"]
            notes = item["notes"] or (str(existing["notes"]) if existing and existing.get("notes") else "")
            existing_params = {}
            if existing and existing.get("recommended_params_json"):
                try:
                    existing_params = _normalize_recommended_params(json.loads(existing["recommended_params_json"]))
                except Exception:
                    existing_params = {}
            merged_params = item["recommended_params"] or existing_params
            updated_profiles.append({
                "id": int(existing["id"]) if existing else 0,
                "file_name": item["file_name"],
                "display_name": item["display_name"],
                "model_arch": item["model_arch"],
                "recommended_weight": item["recommended_weight"],
                "trigger_words": item["trigger_words"],
                "recommended_tags": item["recommended_tags"],
                "recommended_params": merged_params,
                "notes": notes,
                "civitai_model_id": item["civitai_model_id"] or (existing.get("civitai_model_id") if existing else None),
                "sha256": item["sha256"],
                "exists_locally": True,
                "created_at": str(existing["created_at"]) if existing else now,
                "updated_at": now,
            })
    else:
        with db_session() as conn:
            for item in inspected_results:
                fname = item["file_name"]
                existing = item["existing"]
                display_name = item["display_name"]
                arch = item["model_arch"]
                triggers = item["trigger_words"]
                rec_tags = item["recommended_tags"]
                rec_params = item["recommended_params"]
                notes = item["notes"]
                civitai_id = item["civitai_model_id"]
                sha = item["sha256"]

                if existing:
                    existing_params: dict[str, Any] = {}
                    if existing.get("recommended_params_json"):
                        try:
                            existing_params = _normalize_recommended_params(json.loads(existing["recommended_params_json"]))
                        except Exception:
                            existing_params = {}
                    if not payload.overwrite:
                        display_name = existing["display_name"] or display_name
                        arch = existing["model_arch"] if existing["model_arch"] not in ("", "unknown") else arch
                        existing_triggers = json.loads(existing["trigger_words_json"] or "[]")
                        if existing_triggers:
                            triggers = existing_triggers
                        existing_rec = json.loads(existing["recommended_tags_json"] or "[]")
                        if existing_rec:
                            rec_tags = existing_rec
                        if existing_params:
                            rec_params = existing_params
                        notes = existing["notes"] or notes
                    else:
                        if not notes and existing.get("notes"):
                            notes = str(existing["notes"])
                        if not rec_params and existing_params:
                            rec_params = existing_params

                    conn.execute(
                        """
                        UPDATE lora_profiles
                        SET display_name = ?, model_arch = ?, trigger_words_json = ?,
                            recommended_tags_json = ?, recommended_params_json = ?, notes = ?,
                            civitai_model_id = COALESCE(?, civitai_model_id),
                            sha256 = ?, updated_at = ?
                        WHERE file_name = ?
                        """,
                        (
                            display_name,
                            arch,
                            json.dumps(triggers, ensure_ascii=False),
                            json.dumps(rec_tags, ensure_ascii=False),
                            json.dumps(rec_params, ensure_ascii=False),
                            notes,
                            civitai_id,
                            sha,
                            now,
                            fname,
                        ),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO lora_profiles
                        (file_name, display_name, model_arch, recommended_weight, trigger_words_json,
                         recommended_tags_json, recommended_params_json, notes, civitai_model_id, sha256, created_at, updated_at)
                        VALUES (?, ?, ?, 0.8, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            fname,
                            display_name,
                            arch,
                            json.dumps(triggers, ensure_ascii=False),
                            json.dumps(rec_tags, ensure_ascii=False),
                            json.dumps(rec_params, ensure_ascii=False),
                            notes,
                            civitai_id,
                            sha,
                            now,
                            now,
                        ),
                    )
                row = conn.execute("SELECT * FROM lora_profiles WHERE file_name = ?", (fname,)).fetchone()
                updated_profiles.append(_serialize_profile(row, local_files))

    return {
        "ok": True,
        "dry_run": payload.dry_run,
        "detected": len(updated_profiles),
        "skipped": skipped,
        "civitai_circuit_opened": civitai_circuit_open,
        "profiles": updated_profiles,
    }
