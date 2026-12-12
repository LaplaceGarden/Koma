from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from .config import DB_PATH, DEFAULT_OUTPUT_DIR, DEFAULT_SETTINGS, ensure_dirs

_db_lock = threading.RLock()
_shared_conn: sqlite3.Connection | None = None
_shared_db_path: str = ""


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def get_connection() -> sqlite3.Connection:
    if not DB_PATH.parent.exists():
        ensure_dirs()
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA cache_size=-8000;")  # Cap SQLite RAM cache to ~8MB
    conn.execute("PRAGMA temp_store=MEMORY;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def _get_shared_connection() -> sqlite3.Connection:
    global _shared_conn, _shared_db_path
    target = str(DB_PATH.resolve())
    if _shared_conn is not None and _shared_db_path != target:
        try:
            _shared_conn.close()
        except Exception:
            pass
        _shared_conn = None
    if _shared_conn is None:
        _shared_conn = get_connection()
        _shared_db_path = target
    return _shared_conn


def close_shared_connection() -> None:
    global _shared_conn, _shared_db_path
    with _db_lock:
        if _shared_conn is not None:
            try:
                _shared_conn.close()
            except Exception:
                pass
            _shared_conn = None
            _shared_db_path = ""


@contextmanager
def db_session() -> Iterator[sqlite3.Connection]:
    with _db_lock:
        conn = _get_shared_connection()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tag_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    slug TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color_token TEXT NOT NULL DEFAULT 'cyan',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    label_zh TEXT NOT NULL DEFAULT '',
    polarity TEXT NOT NULL DEFAULT 'positive' CHECK(polarity IN ('positive', 'negative')),
    default_weight REAL NOT NULL DEFAULT 1.0,
    model_hint TEXT NOT NULL DEFAULT 'both' CHECK(model_hint IN ('both', 'illustrious', 'anima')),
    notes TEXT NOT NULL DEFAULT '',
    is_favorite INTEGER NOT NULL DEFAULT 0,
    use_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(text, polarity),
    FOREIGN KEY (category_id) REFERENCES tag_categories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS prompt_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    model_arch TEXT NOT NULL DEFAULT 'illustrious',
    positive_tags_json TEXT NOT NULL DEFAULT '[]',
    natural_prompt TEXT NOT NULL DEFAULT '',
    negative_tags_json TEXT NOT NULL DEFAULT '[]',
    params_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watched_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    is_default INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_scanned_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS albums (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color_token TEXT NOT NULL DEFAULT 'purple',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id INTEGER,
    file_path TEXT NOT NULL UNIQUE,
    file_name TEXT NOT NULL,
    file_ext TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    file_mtime REAL NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    model_name TEXT NOT NULL DEFAULT '',
    model_arch TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    negative_prompt TEXT NOT NULL DEFAULT '',
    natural_prompt TEXT NOT NULL DEFAULT '',
    seed TEXT NOT NULL DEFAULT '',
    steps INTEGER,
    cfg REAL,
    sampler TEXT NOT NULL DEFAULT '',
    scheduler TEXT NOT NULL DEFAULT '',
    denoise REAL,
    loras_json TEXT NOT NULL DEFAULT '[]',
    metadata_format TEXT NOT NULL DEFAULT '',
    raw_metadata TEXT NOT NULL DEFAULT '',
    is_favorite INTEGER NOT NULL DEFAULT 0,
    rating INTEGER NOT NULL DEFAULT 0,
    album_id INTEGER,
    custom_tags_json TEXT NOT NULL DEFAULT '[]',
    notes TEXT NOT NULL DEFAULT '',
    is_trashed INTEGER NOT NULL DEFAULT 0,
    trashed_at TEXT,
    source_engine TEXT NOT NULL DEFAULT 'imported',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (folder_id) REFERENCES watched_folders(id) ON DELETE SET NULL,
    FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS comfy_workflows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    model_arch TEXT NOT NULL DEFAULT 'custom',
    workflow_json TEXT NOT NULL,
    bindings_json TEXT NOT NULL DEFAULT '{}',
    is_builtin INTEGER NOT NULL DEFAULT 0,
    use_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS generation_jobs (
    id TEXT PRIMARY KEY,
    engine TEXT NOT NULL,
    model_arch TEXT NOT NULL,
    status TEXT NOT NULL,
    progress REAL NOT NULL DEFAULT 0.0,
    current_step INTEGER NOT NULL DEFAULT 0,
    total_steps INTEGER NOT NULL DEFAULT 0,
    prompt TEXT NOT NULL DEFAULT '',
    negative_prompt TEXT NOT NULL DEFAULT '',
    params_json TEXT NOT NULL DEFAULT '{}',
    comfy_prompt_id TEXT,
    artifact_ids_json TEXT NOT NULL DEFAULT '[]',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS lora_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_name TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL DEFAULT '',
    model_arch TEXT NOT NULL DEFAULT 'unknown',
    recommended_weight REAL NOT NULL DEFAULT 0.8,
    trigger_words_json TEXT NOT NULL DEFAULT '[]',
    recommended_tags_json TEXT NOT NULL DEFAULT '[]',
    recommended_params_json TEXT NOT NULL DEFAULT '{}',
    notes TEXT NOT NULL DEFAULT '',
    civitai_model_id INTEGER,
    sha256 TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_prompt_tags_cat ON prompt_tags(category_id);
CREATE INDEX IF NOT EXISTS idx_prompt_tags_polarity ON prompt_tags(polarity);
CREATE INDEX IF NOT EXISTS idx_prompt_tags_fav ON prompt_tags(is_favorite DESC, use_count DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_trashed_created ON artifacts(is_trashed, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_sha256 ON artifacts(sha256);
CREATE INDEX IF NOT EXISTS idx_artifacts_model ON artifacts(model_name);
CREATE INDEX IF NOT EXISTS idx_artifacts_fav_rating ON artifacts(is_favorite DESC, rating DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_folder ON artifacts(folder_id);
"""

SEED_CATEGORIES = [
    ("画质与通用", "quality", "画质增强、精细度与通用正向起手词", "green", 10),
    ("人数与构图", "composition", "主体数量、景别、镜头视角与构图方式", "cyan", 20),
    ("外貌特征", "appearance", "发型发色、瞳色、耳朵及面部特征", "yellow", 30),
    ("服装与配饰", "outfit", "制服、日常穿搭、风格服饰与饰品", "orange", 40),
    ("动作与神态", "pose", "姿势动作、视线方向与表情神态", "pink", 50),
    ("场景与光影", "scene", "环境背景、季节天气、光影氛围", "purple", 60),
    ("画风与渲染", "style", "上色技法、厚涂/赛璐璐、线条与介质", "blue", 70),
    ("负向通用", "negative", "常见画质瑕疵、畸形与水印排除词", "red", 80),
]

# (category_slug, text, label_zh, polarity, default_weight, model_hint, notes, is_favorite)
SEED_TAGS = [
    # Quality
    ("quality", "masterpiece", "杰作", "positive", 1.0, "illustrious", "Illustrious/SDXL 常用起手画质词", 1),
    ("quality", "best quality", "最佳画质", "positive", 1.0, "illustrious", "提升整体细节与完成度", 1),
    ("quality", "newest", "最新画风", "positive", 1.0, "illustrious", "Illustrious 偏向现代精致二次元审美", 1),
    ("quality", "very aesthetic", "极高审美", "positive", 1.0, "both", "增强构图美感与色彩协调度", 1),
    ("quality", "highres", "高分辨率细节", "positive", 1.0, "both", "减少糊感", 0),
    ("quality", "absurdres", "超高细节", "positive", 1.0, "illustrious", "适合精细立绘", 0),
    # Composition
    ("composition", "1girl", "1位女孩", "positive", 1.0, "both", "核心主体数量标签", 1),
    ("composition", "solo", "单人", "positive", 1.0, "both", "防止画面多出路人角色", 1),
    ("composition", "upper body", "上半身", "positive", 1.0, "both", "半身特写构图", 1),
    ("composition", "cowboy shot", "七分身", "positive", 1.0, "both", "大腿以上经典立绘景别", 1),
    ("composition", "full body", "全身", "positive", 1.0, "both", "展示完整服装与鞋袜", 0),
    ("composition", "from above", "俯视视角", "positive", 1.0, "both", "高位镜头", 0),
    ("composition", "depth of field", "景深虚化", "positive", 1.0, "both", "突出主体、柔和虚化背景", 1),
    ("composition", "dynamic angle", "动态镜头", "positive", 1.0, "both", "增强画面张力", 0),
    # Appearance
    ("appearance", "long hair", "长发", "positive", 1.0, "both", "经典长发", 1),
    ("appearance", "silver hair", "银发", "positive", 1.0, "both", "冷色调银白发", 1),
    ("appearance", "twintails", "双马尾", "positive", 1.0, "both", "双马尾发型", 0),
    ("appearance", "floating hair", "飘动长发", "positive", 1.0, "both", "增强风感与灵动度", 1),
    ("appearance", "red eyes", "红瞳", "positive", 1.0, "both", "高对比度瞳色", 1),
    ("appearance", "blue eyes", "蓝瞳", "positive", 1.0, "both", "清澈蓝眼", 0),
    ("appearance", "blush", "微红脸颊", "positive", 0.9, "both", "轻微害羞或气色", 0),
    # Outfit
    ("outfit", "serafuku", "水手服", "positive", 1.0, "both", "经典日系水手校服", 1),
    ("outfit", "school uniform", "校服", "positive", 1.0, "both", "通用学院制服", 0),
    ("outfit", "cyberpunk jacket", "赛博夹克", "positive", 1.1, "anima", "科技感高领机能外套", 1),
    ("outfit", "hoodie", "连帽卫衣", "positive", 1.0, "both", "休闲街头风格", 0),
    ("outfit", "ribbon", "丝带蝴蝶结", "positive", 1.0, "both", "发饰或领结细节", 0),
    ("outfit", "glasses", "眼镜", "positive", 1.0, "both", "镜框配饰", 0),
    # Pose & Mood
    ("pose", "looking at viewer", "直视镜头", "positive", 1.0, "both", "增强角色眼神互动感", 1),
    ("pose", "gentle smile", "温柔微笑", "positive", 1.0, "both", "自然舒展的笑容", 1),
    ("pose", "sitting", "坐姿", "positive", 1.0, "both", "坐姿构图", 0),
    ("pose", "hand on own chin", "托腮", "positive", 1.0, "both", "柔和沉思动作", 0),
    ("pose", "wind lift", "微风拂动", "positive", 1.0, "both", "发丝与衣摆随风扬起", 0),
    # Scene & Lighting
    ("scene", "cherry blossoms", "樱花飘落", "positive", 1.0, "both", "春日花瓣前景与氛围", 1),
    ("scene", "backlighting", "逆光轮廓光", "positive", 1.1, "both", "发丝边缘高光，极具氛围感", 1),
    ("scene", "sunset", "黄昏日落", "positive", 1.0, "both", "暖金与紫红晚霞色调", 1),
    ("scene", "volumetric lighting", "体积光/丁达尔", "positive", 1.0, "anima", "Anima 表现大气光束非常出色", 1),
    ("scene", "rainy neon street", "雨夜霓虹街景", "positive", 1.0, "anima", "赛博湿滑路面反射光效", 1),
    ("scene", "outdoors", "户外场景", "positive", 1.0, "both", "自然外景", 0),
    ("scene", "indoors", "室内场景", "positive", 1.0, "both", "室内环境", 0),
    # Style
    ("style", "anime coloring", "日系插画上色", "positive", 1.0, "both", "干净通透的动画插画质感", 1),
    ("style", "cel shading", "赛璐璐平涂", "positive", 1.0, "illustrious", "清晰明暗交界线", 0),
    ("style", "impasto", "厚涂质感", "positive", 1.0, "both", "油画感笔触层次", 0),
    ("style", "watercolor (medium)", "水彩晕染", "positive", 1.0, "both", "轻盈透明水彩纸感", 0),
    # Negative
    ("negative", "worst quality", "最差画质", "negative", 1.0, "both", "核心通用负向词", 1),
    ("negative", "low quality", "低画质", "negative", 1.0, "both", "核心通用负向词", 1),
    ("negative", "lowres", "低分辨率", "negative", 1.0, "both", "避免模糊与马赛克感", 1),
    ("negative", "bad anatomy", "人体结构崩坏", "negative", 1.0, "both", "减少肢体比例错乱", 1),
    ("negative", "bad hands", "手部畸形", "negative", 1.0, "both", "减少多指/融指", 1),
    ("negative", "missing fingers", "缺指", "negative", 1.0, "both", "手部修复常用负向", 1),
    ("negative", "extra digits", "多余手指", "negative", 1.0, "both", "手部修复常用负向", 0),
    ("negative", "watermark", "水印", "negative", 1.0, "both", "避免角落签名与站标", 1),
    ("negative", "text", "杂乱文字", "negative", 1.0, "both", "减少画面乱码文字", 1),
    ("negative", "jpeg artifacts", "压缩伪影", "negative", 1.0, "both", "保证画面干净", 0),
    ("negative", "blurry", "画面模糊", "negative", 1.0, "both", "避免对焦失败", 0),
]

SEED_PRESETS = [
    {
        "name": "Illustrious-XL · 樱花逆光立绘",
        "description": "经典 Danbooru 标签串写法，28 步 / CFG 6.0 / 竖版 832×1216，开箱即用。",
        "model_arch": "illustrious",
        "positive_tags": [
            {"text": "masterpiece", "weight": 1.0, "muted": False},
            {"text": "best quality", "weight": 1.0, "muted": False},
            {"text": "newest", "weight": 1.0, "muted": False},
            {"text": "1girl", "weight": 1.0, "muted": False},
            {"text": "solo", "weight": 1.0, "muted": False},
            {"text": "cowboy shot", "weight": 1.0, "muted": False},
            {"text": "silver hair", "weight": 1.1, "muted": False},
            {"text": "floating hair", "weight": 1.0, "muted": False},
            {"text": "red eyes", "weight": 1.0, "muted": False},
            {"text": "serafuku", "weight": 1.0, "muted": False},
            {"text": "looking at viewer", "weight": 1.0, "muted": False},
            {"text": "gentle smile", "weight": 1.0, "muted": False},
            {"text": "cherry blossoms", "weight": 1.0, "muted": False},
            {"text": "backlighting", "weight": 1.1, "muted": False},
            {"text": "depth of field", "weight": 1.0, "muted": False},
        ],
        "natural_prompt": "",
        "negative_tags": [
            {"text": "worst quality", "weight": 1.0, "muted": False},
            {"text": "low quality", "weight": 1.0, "muted": False},
            {"text": "lowres", "weight": 1.0, "muted": False},
            {"text": "bad anatomy", "weight": 1.0, "muted": False},
            {"text": "bad hands", "weight": 1.0, "muted": False},
            {"text": "watermark", "weight": 1.0, "muted": False},
            {"text": "text", "weight": 1.0, "muted": False},
        ],
        "params": {
            "steps": 28,
            "cfg": 6.0,
            "width": 832,
            "height": 1216,
            "sampler": "euler_ancestral",
            "scheduler": "normal",
            "denoise": 1.0,
            "batch_size": 1,
        },
    },
    {
        "name": "Anima · 雨夜霓虹氛围插画",
        "description": "结合 Booru 标签与自然语言场景描述，发挥 Anima 2B + Qwen 文本编码器的光影氛围优势。",
        "model_arch": "anima",
        "positive_tags": [
            {"text": "very aesthetic", "weight": 1.0, "muted": False},
            {"text": "1girl", "weight": 1.0, "muted": False},
            {"text": "solo", "weight": 1.0, "muted": False},
            {"text": "upper body", "weight": 1.0, "muted": False},
            {"text": "cyberpunk jacket", "weight": 1.1, "muted": False},
            {"text": "rainy neon street", "weight": 1.0, "muted": False},
            {"text": "volumetric lighting", "weight": 1.0, "muted": False},
            {"text": "anime coloring", "weight": 1.0, "muted": False},
        ],
        "natural_prompt": "An anime illustration of a silver-haired girl standing under a glowing rain-soaked arcade awning at night, warm cyan and magenta reflections shimmering on wet pavement, cinematic atmospheric depth.",
        "negative_tags": [
            {"text": "worst quality", "weight": 1.0, "muted": False},
            {"text": "low quality", "weight": 1.0, "muted": False},
            {"text": "bad anatomy", "weight": 1.0, "muted": False},
            {"text": "watermark", "weight": 1.0, "muted": False},
            {"text": "blurry", "weight": 1.0, "muted": False},
        ],
        "params": {
            "steps": 25,
            "cfg": 5.0,
            "width": 1024,
            "height": 1024,
            "sampler": "euler",
            "scheduler": "simple",
            "denoise": 1.0,
            "batch_size": 1,
        },
    },
    {
        "name": "Anima Turbo · 极速 6 步抽卡",
        "description": "适合快速验证构图和提示词灵感：低步数 (6) + 低 CFG (1.5)，大幅缩短单张生成耗时。",
        "model_arch": "anima_turbo",
        "positive_tags": [
            {"text": "very aesthetic", "weight": 1.0, "muted": False},
            {"text": "1girl", "weight": 1.0, "muted": False},
            {"text": "solo", "weight": 1.0, "muted": False},
            {"text": "long hair", "weight": 1.0, "muted": False},
            {"text": "sunset", "weight": 1.0, "muted": False},
            {"text": "backlighting", "weight": 1.0, "muted": False},
        ],
        "natural_prompt": "Dynamic anime key visual bathed in golden hour sunset light, crisp expressive linework.",
        "negative_tags": [
            {"text": "worst quality", "weight": 1.0, "muted": False},
            {"text": "lowres", "weight": 1.0, "muted": False},
            {"text": "watermark", "weight": 1.0, "muted": False},
        ],
        "params": {
            "steps": 6,
            "cfg": 1.5,
            "width": 832,
            "height": 1216,
            "sampler": "euler",
            "scheduler": "simple",
            "denoise": 1.0,
            "batch_size": 2,
        },
    },
]

SEED_ALBUMS = [
    ("精选收藏", "满意的成品与参考标杆", "pink"),
    ("Illustrious 角色立绘", "Booru Tag 驱动的二次元角色实验", "green"),
    ("Anima 氛围场景", "自然语言光影与复杂构图实验", "cyan"),
]

SEED_WORKFLOWS = [
    {
        "name": "ComfyUI 标准模板 · Illustrious-XL 文生图",
        "description": "经典 SDXL / Illustrious API 节点图（Checkpoint → CLIP → KSampler → VAE → SaveImage），可直接复用或作为二次修改起点。",
        "model_arch": "illustrious",
        "workflow": {
            "1": {
                "class_type": "CheckpointLoaderSimple",
                "_meta": {"title": "Load Checkpoint (Illustrious-XL)"},
                "inputs": {"ckpt_name": "illustriousXL_v10.safetensors"},
            },
            "2": {
                "class_type": "CLIPTextEncode",
                "_meta": {"title": "Positive Prompt"},
                "inputs": {"text": "masterpiece, best quality, 1girl, solo", "clip": ["1", 1]},
            },
            "3": {
                "class_type": "CLIPTextEncode",
                "_meta": {"title": "Negative Prompt"},
                "inputs": {"text": "worst quality, low quality, bad hands", "clip": ["1", 1]},
            },
            "4": {
                "class_type": "EmptyLatentImage",
                "_meta": {"title": "Empty Latent Image"},
                "inputs": {"width": 832, "height": 1216, "batch_size": 1},
            },
            "5": {
                "class_type": "KSampler",
                "_meta": {"title": "KSampler"},
                "inputs": {
                    "seed": 123456,
                    "steps": 28,
                    "cfg": 6.0,
                    "sampler_name": "euler_ancestral",
                    "scheduler": "normal",
                    "denoise": 1.0,
                    "model": ["1", 0],
                    "positive": ["2", 0],
                    "negative": ["3", 0],
                    "latent_image": ["4", 0],
                },
            },
            "6": {
                "class_type": "VAEDecode",
                "_meta": {"title": "VAE Decode"},
                "inputs": {"samples": ["5", 0], "vae": ["1", 2]},
            },
            "7": {
                "class_type": "SaveImage",
                "_meta": {"title": "Save Image"},
                "inputs": {"filename_prefix": "Koma/illustrious", "images": ["6", 0]},
            },
        },
        "bindings": {
            "positive_node": "2",
            "positive_field": "text",
            "negative_node": "3",
            "negative_field": "text",
            "sampler_node": "5",
            "latent_node": "4",
            "checkpoint_node": "1",
            "save_node": "7",
        },
    },
    {
        "name": "ComfyUI 标准模板 · Anima 2B + Qwen",
        "description": "ComfyUI 官方 Anima 分离式节点图（UNETLoader + CLIPLoader(Qwen) + VAELoader），支持标签与自然语言混合提示词。",
        "model_arch": "anima",
        "workflow": {
            "1": {
                "class_type": "UNETLoader",
                "_meta": {"title": "Load Diffusion Model (Anima)"},
                "inputs": {"unet_name": "anima_aesthetic_v1.safetensors", "weight_dtype": "default"},
            },
            "2": {
                "class_type": "CLIPLoader",
                "_meta": {"title": "Load Text Encoder (Qwen)"},
                "inputs": {"clip_name": "qwen_3_06b_base.safetensors", "type": "qwen_image"},
            },
            "3": {
                "class_type": "VAELoader",
                "_meta": {"title": "Load VAE"},
                "inputs": {"vae_name": "qwen_image_vae.safetensors"},
            },
            "4": {
                "class_type": "CLIPTextEncode",
                "_meta": {"title": "Positive Prompt"},
                "inputs": {"text": "very aesthetic, 1girl, solo", "clip": ["2", 0]},
            },
            "5": {
                "class_type": "CLIPTextEncode",
                "_meta": {"title": "Negative Prompt"},
                "inputs": {"text": "worst quality, low quality, blurry", "clip": ["2", 0]},
            },
            "6": {
                "class_type": "EmptyLatentImage",
                "_meta": {"title": "Empty Latent Image"},
                "inputs": {"width": 1024, "height": 1024, "batch_size": 1},
            },
            "7": {
                "class_type": "KSampler",
                "_meta": {"title": "KSampler"},
                "inputs": {
                    "seed": 123456,
                    "steps": 25,
                    "cfg": 5.0,
                    "sampler_name": "euler",
                    "scheduler": "simple",
                    "denoise": 1.0,
                    "model": ["1", 0],
                    "positive": ["4", 0],
                    "negative": ["5", 0],
                    "latent_image": ["6", 0],
                },
            },
            "8": {
                "class_type": "VAEDecode",
                "_meta": {"title": "VAE Decode"},
                "inputs": {"samples": ["7", 0], "vae": ["3", 0]},
            },
            "9": {
                "class_type": "SaveImage",
                "_meta": {"title": "Save Image"},
                "inputs": {"filename_prefix": "Koma/anima", "images": ["8", 0]},
            },
        },
        "bindings": {
            "positive_node": "4",
            "positive_field": "text",
            "negative_node": "5",
            "negative_field": "text",
            "sampler_node": "7",
            "latent_node": "6",
            "unet_node": "1",
            "clip_node": "2",
            "vae_node": "3",
            "save_node": "9",
        },
    },
]


def init_db() -> None:
    ensure_dirs()
    now = utc_now()
    with db_session() as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.executescript(SCHEMA_SQL)

        # Lightweight additive migration for existing DBs missing recommended_params_json on lora_profiles
        lp_cols = {r[1] for r in conn.execute("PRAGMA table_info(lora_profiles)").fetchall()}
        if "recommended_params_json" not in lp_cols:
            conn.execute("ALTER TABLE lora_profiles ADD COLUMN recommended_params_json TEXT NOT NULL DEFAULT '{}'")

        # Ensure default settings
        for key, value in DEFAULT_SETTINGS.items():
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                (key, value, now),
            )

        # Ensure default watched folder (zero-copy local outputs)
        default_dir_str = str(DEFAULT_OUTPUT_DIR.resolve())
        conn.execute(
            """
            INSERT OR IGNORE INTO watched_folders (name, path, is_default, enabled, created_at)
            VALUES (?, ?, 1, 1, ?)
            """,
            ("工作台默认输出目录", default_dir_str, now),
        )

        # Seed categories & tags only if table is completely empty
        cat_count = conn.execute("SELECT COUNT(*) FROM tag_categories").fetchone()[0]
        if cat_count == 0:
            slug_to_id: dict[str, int] = {}
            for name, slug, desc, color, order in SEED_CATEGORIES:
                cur = conn.execute(
                    """
                    INSERT INTO tag_categories (name, slug, description, color_token, sort_order, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (name, slug, desc, color, order, now, now),
                )
                slug_to_id[slug] = int(cur.lastrowid)

            for slug, text, label_zh, polarity, weight, hint, notes, fav in SEED_TAGS:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO prompt_tags
                    (category_id, text, label_zh, polarity, default_weight, model_hint, notes, is_favorite, use_count, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                    """,
                    (slug_to_id[slug], text, label_zh, polarity, weight, hint, notes, fav, now, now),
                )

        preset_count = conn.execute("SELECT COUNT(*) FROM prompt_presets").fetchone()[0]
        if preset_count == 0:
            for preset in SEED_PRESETS:
                conn.execute(
                    """
                    INSERT INTO prompt_presets
                    (name, description, model_arch, positive_tags_json, natural_prompt, negative_tags_json, params_json, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        preset["name"],
                        preset["description"],
                        preset["model_arch"],
                        json.dumps(preset["positive_tags"], ensure_ascii=False),
                        preset["natural_prompt"],
                        json.dumps(preset["negative_tags"], ensure_ascii=False),
                        json.dumps(preset["params"], ensure_ascii=False),
                        now,
                        now,
                    ),
                )

        album_count = conn.execute("SELECT COUNT(*) FROM albums").fetchone()[0]
        if album_count == 0:
            for name, desc, color in SEED_ALBUMS:
                conn.execute(
                    "INSERT OR IGNORE INTO albums (name, description, color_token, created_at) VALUES (?, ?, ?, ?)",
                    (name, desc, color, now),
                )

        wf_count = conn.execute("SELECT COUNT(*) FROM comfy_workflows").fetchone()[0]
        if wf_count == 0:
            for wf in SEED_WORKFLOWS:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO comfy_workflows
                    (name, description, model_arch, workflow_json, bindings_json, is_builtin, use_count, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)
                    """,
                    (
                        wf["name"],
                        wf["description"],
                        wf["model_arch"],
                        json.dumps(wf["workflow"], ensure_ascii=False),
                        json.dumps(wf["bindings"], ensure_ascii=False),
                        now,
                        now,
                    ),
                )


def get_settings(conn: sqlite3.Connection | None = None) -> dict[str, str]:
    if conn is not None:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        merged = dict(DEFAULT_SETTINGS)
        for row in rows:
            merged[row["key"]] = row["value"]
        return merged
    with db_session() as c:
        return get_settings(c)


def set_setting(key: str, value: str, conn: sqlite3.Connection | None = None) -> None:
    now = utc_now()
    if conn is not None:
        conn.execute(
            """
            INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """,
            (key, value, now),
        )
        return
    with db_session() as c:
        set_setting(key, value, c)


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return dict(row)
