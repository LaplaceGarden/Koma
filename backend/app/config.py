from __future__ import annotations

import os
from pathlib import Path

# Project root: .../Koma
BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

DATA_DIR = Path(os.environ.get("KOMA_DATA_DIR", str(PROJECT_ROOT / "data"))).resolve()
DB_PATH = DATA_DIR / "koma.db"
DEFAULT_OUTPUT_DIR = DATA_DIR / "outputs"
THUMB_CACHE_DIR = DATA_DIR / ".cache" / "thumbs"
DICT_DIR = DATA_DIR / "dict"
BUILTIN_DICT_DIR = BACKEND_DIR / "app" / "assets" / "dict"
FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}

DEFAULT_SETTINGS: dict[str, str] = {
    "engine_mode": "auto",  # "auto" | "comfyui" | "sandbox"
    "comfyui_url": "http://127.0.0.1:8188",
    "comfyui_output_dir": "",
    "comfyui_root_dir": "",
    "comfyui_launch_args": "--windows-standalone-build --disable-auto-launch",
    "thumb_cache_max_mb": "256",
    "thumb_default_width": "400",
    "webp_quality": "92",
    "webp_lossless": "false",
    "auto_scan_on_start": "true",
    "shared_models_root": "D:\\AI-Models",
    "default_arch": "illustrious",
    "default_clip_type": "stable_diffusion",
    # User UI Preferences (synced across sessions)
    "ui_theme": "monokai",
    "ui_dark_theme": "monokai",
    "ui_light_theme": "latte",
    "ui_font_sans": "koma",
    "ui_font_mono": "jetbrains",
    "ui_font_size": "14",
    "ui_mono_scale": "100",
    "ui_disable_context_menu": "true",
}


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    DEFAULT_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    THUMB_CACHE_DIR.mkdir(parents=True, exist_ok=True)
