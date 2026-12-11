from __future__ import annotations

import asyncio
import hashlib
import math
import random
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Awaitable

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .config import DEFAULT_OUTPUT_DIR, ensure_dirs
from .metadata_parser import build_png_metadata
from .schemas import GenerateRequest


# Palette themes reactive to prompt keywords for distinctive sandbox previews
KEYWORD_PALETTES = [
    (["cherry", "blossom", "sakura", "pink", "blush"], [(34, 24, 38), (249, 38, 114), (255, 183, 197), (255, 240, 245)]),
    (["cyber", "neon", "rain", "night"], [(16, 20, 32), (102, 217, 239), (249, 38, 114), (174, 129, 255)]),
    (["sunset", "golden", "autumn", "warm"], [(36, 22, 28), (253, 151, 31), (249, 38, 114), (230, 219, 116)]),
    (["forest", "nature", "green", "emerald"], [(22, 34, 28), (166, 226, 46), (102, 217, 239), (230, 219, 116)]),
    (["silver", "snow", "ice", "winter", "blue"], [(24, 29, 42), (102, 217, 239), (174, 129, 255), (244, 248, 255)]),
]


def _pick_palette(prompt: str, rng: random.Random) -> list[tuple[int, int, int]]:
    low = prompt.lower()
    for keys, pal in KEYWORD_PALETTES:
        if any(k in low for k in keys):
            return pal
    return rng.choice(KEYWORD_PALETTES)[1]


def _render_sandbox_png(
    out_path: Path,
    req: GenerateRequest,
    positive_prompt: str,
    negative_prompt: str,
    seed: int,
    model_name: str,
) -> Path:
    """Render a deterministic, richly-shaded generative art preview card with authentic PNG metadata."""
    # Cap sandbox canvas size slightly if huge, keeping exact aspect ratio for snappy CPU generation
    w, h = int(req.width), int(req.height)
    rng = random.Random(seed)
    pal = _pick_palette(positive_prompt, rng)
    bg, c1, c2, c3 = pal

    img = Image.new("RGB", (w, h), bg)
    draw = ImageDraw.Draw(img, "RGBA")

    # Atmospheric vertical gradient
    for y in range(0, h, 4):
        t = y / max(1, h)
        r = int(bg[0] * (1 - t * 0.45) + c1[0] * t * 0.25)
        g = int(bg[1] * (1 - t * 0.45) + c1[1] * t * 0.22)
        b = int(bg[2] * (1 - t * 0.45) + c2[2] * t * 0.30)
        draw.rectangle([(0, y), (w, y + 4)], fill=(max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b)), 255))

    # Luminous bokeh orbs & volumetric light beams
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    odraw = ImageDraw.Draw(overlay, "RGBA")

    for _ in range(9):
        cx = rng.randint(int(w * 0.05), int(w * 0.95))
        cy = rng.randint(int(h * 0.08), int(h * 0.88))
        rad = rng.randint(int(min(w, h) * 0.12), int(min(w, h) * 0.38))
        col = rng.choice([c1, c2, c3])
        alpha = rng.randint(28, 72)
        odraw.ellipse([(cx - rad, cy - rad), (cx + rad, cy + rad)], fill=(col[0], col[1], col[2], alpha))

    # Stylized anime light-shaft diagonals
    for _ in range(4):
        x0 = rng.randint(-w // 4, w)
        beam_w = rng.randint(w // 12, w // 5)
        odraw.polygon(
            [(x0, 0), (x0 + beam_w, 0), (x0 + beam_w + w // 3, h), (x0 + w // 3, h)],
            fill=(c3[0], c3[1], c3[2], 22),
        )

    overlay = overlay.filter(ImageFilter.GaussianBlur(radius=max(16, min(w, h) // 24)))
    img = Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")
    draw = ImageDraw.Draw(img, "RGBA")

    # Crisp geometric focal silhouette / composition frame
    cx, cy = w // 2, int(h * 0.46)
    ring_r = int(min(w, h) * 0.28)
    for idx, scale in enumerate([1.0, 0.82, 0.56]):
        rr = int(ring_r * scale)
        col = [c3, c2, c1][idx]
        draw.ellipse(
            [(cx - rr, cy - rr), (cx + rr, cy + rr)],
            outline=(col[0], col[1], col[2], 140 - idx * 30),
            width=max(2, w // 320),
        )

    # Fine floating particles / petals
    for _ in range(48):
        px = rng.randint(24, w - 24)
        py = rng.randint(24, h - 180)
        pr = rng.randint(2, max(4, w // 140))
        ang = rng.uniform(0, math.tau)
        col = rng.choice([c1, c2, c3])
        draw.ellipse(
            [(px - pr, py - pr), (px + pr + int(math.cos(ang) * pr), py + pr)],
            fill=(col[0], col[1], col[2], rng.randint(130, 235)),
        )

    # Bottom glass specimen bar with crisp technical stamp (clearly indicates Sandbox Preview)
    bar_h = max(124, int(h * 0.14))
    draw.rectangle([(0, h - bar_h), (w, h)], fill=(18, 19, 16, 212))
    draw.line([(0, h - bar_h), (w, h - bar_h)], fill=(c1[0], c1[1], c1[2], 210), width=2)

    font_lg = ImageFont.load_default()
    pad = max(24, w // 32)
    arch_label = req.model_arch.upper().replace("_", " ")
    header_text = f"KOMA SANDBOX PREVIEW  |  {arch_label}  |  SEED {seed}"
    param_text = f"Steps {req.steps}  |  CFG {req.cfg}  |  {req.sampler} / {req.scheduler}  |  {w}x{h}"
    prompt_preview = (positive_prompt[:96] + "...") if len(positive_prompt) > 96 else positive_prompt

    draw.text((pad, h - bar_h + 18), header_text, fill=(c2[0], c2[1], c2[2], 255), font=font_lg)
    draw.text((pad, h - bar_h + 44), param_text, fill=(248, 248, 242, 230), font=font_lg)
    draw.text((pad, h - bar_h + 72), f"Model: {model_name}", fill=(200, 200, 190, 220), font=font_lg)
    draw.text((pad, h - bar_h + 96), prompt_preview.encode("ascii", "replace").decode("ascii"), fill=(180, 178, 168, 210), font=font_lg)

    pnginfo = build_png_metadata(
        prompt=positive_prompt,
        negative_prompt=negative_prompt,
        model_name=model_name,
        model_arch=req.model_arch,
        seed=seed,
        steps=req.steps,
        cfg=req.cfg,
        sampler=req.sampler,
        scheduler=req.scheduler,
        width=w,
        height=h,
        denoise=req.denoise,
        loras=[l.model_dump() for l in req.loras if l.enabled],
        natural_prompt=req.natural_prompt,
        clip_name=req.clip_name or "qwen_3_06b_base.safetensors",
        clip_type=req.clip_type or "qwen_image",
        vae_name=req.vae_name or "qwen_image_vae.safetensors",
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path, format="PNG", pnginfo=pnginfo, optimize=True)
    return out_path


async def run_sandbox_generation(
    req: GenerateRequest,
    positive_prompt: str,
    negative_prompt: str,
    base_seed: int,
    on_progress: Callable[[int, int], Awaitable[None]] | None = None,
) -> list[dict[str, Any]]:
    """Simulate realistic step progression and emit authentic PNGs into data/outputs."""
    ensure_dirs()
    total_steps = max(4, min(req.steps, 40))
    tick_count = min(8, total_steps)
    for i in range(1, tick_count + 1):
        step_now = max(1, int((i / tick_count) * req.steps))
        if on_progress:
            await on_progress(step_now, req.steps)
        await asyncio.sleep(0.12)

    if req.model_arch in ("anima", "anima_turbo"):
        model_name = req.unet_name or ("anima_turbo_v1.safetensors" if req.model_arch == "anima_turbo" else "anima_aesthetic_v1.safetensors")
    else:
        model_name = req.checkpoint or "illustriousXL_v10.safetensors"

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    outputs: list[dict[str, Any]] = []
    for idx in range(req.batch_size):
        seed = base_seed + idx
        short_hash = hashlib.sha1(f"{seed}-{positive_prompt}".encode("utf-8")).hexdigest()[:6]
        fname = f"{req.filename_prefix or 'Koma'}_{req.model_arch}_{stamp}_{seed}_{short_hash}.png"
        out_path = DEFAULT_OUTPUT_DIR / fname
        await asyncio.to_thread(
            _render_sandbox_png,
            out_path,
            req,
            positive_prompt,
            negative_prompt,
            seed,
            model_name,
        )
        outputs.append({"file_path": out_path, "seed": seed, "model_name": model_name})

    if on_progress:
        await on_progress(req.steps, req.steps)
    return outputs
