from __future__ import annotations

from typing import Any, Literal, Optional, Union
from pydantic import BaseModel, Field, field_validator


# ---------- Tag Categories ----------

class CategoryCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    slug: Optional[str] = Field(default=None, max_length=64)
    description: str = Field(default="", max_length=256)
    color_token: str = Field(default="cyan", max_length=32)
    sort_order: int = Field(default=100)


class CategoryUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=64)
    description: Optional[str] = Field(default=None, max_length=256)
    color_token: Optional[str] = Field(default=None, max_length=32)
    sort_order: Optional[int] = None


# ---------- Prompt Tags ----------

class TagCreate(BaseModel):
    category_id: int
    text: str = Field(..., min_length=1, max_length=240)
    label_zh: str = Field(default="", max_length=120)
    polarity: Literal["positive", "negative"] = "positive"
    default_weight: float = Field(default=1.0, ge=0.1, le=3.0)
    model_hint: Literal["both", "illustrious", "anima"] = "both"
    notes: str = Field(default="", max_length=300)
    is_favorite: bool = False


class TagUpdate(BaseModel):
    category_id: Optional[int] = None
    text: Optional[str] = Field(default=None, min_length=1, max_length=240)
    label_zh: Optional[str] = Field(default=None, max_length=120)
    polarity: Optional[Literal["positive", "negative"]] = None
    default_weight: Optional[float] = Field(default=None, ge=0.1, le=3.0)
    model_hint: Optional[Literal["both", "illustrious", "anima"]] = None
    notes: Optional[str] = Field(default=None, max_length=300)
    is_favorite: Optional[bool] = None


class BatchImportTagsRequest(BaseModel):
    raw_prompt: str = Field(..., min_length=1)
    category_id: int
    polarity: Literal["positive", "negative"] = "positive"
    model_hint: Literal["both", "illustrious", "anima"] = "both"


class TagLibraryImportPayload(BaseModel):
    categories: list[dict[str, Any]] = Field(default_factory=list)
    tags: list[dict[str, Any]] = Field(default_factory=list)
    presets: list[dict[str, Any]] = Field(default_factory=list)


# ---------- Prompt Presets ----------

class PromptTagChip(BaseModel):
    text: str
    weight: float = 1.0
    muted: bool = False
    label_zh: Optional[str] = None
    color_token: Optional[str] = None


class PresetCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    description: str = Field(default="", max_length=300)
    model_arch: str = Field(default="illustrious", max_length=32)
    positive_tags: list[PromptTagChip] = Field(default_factory=list)
    natural_prompt: str = Field(default="")
    negative_tags: list[PromptTagChip] = Field(default_factory=list)
    params: dict[str, Any] = Field(default_factory=dict)


class PresetUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    description: Optional[str] = Field(default=None, max_length=300)
    model_arch: Optional[str] = Field(default=None, max_length=32)
    positive_tags: Optional[list[PromptTagChip]] = None
    natural_prompt: Optional[str] = None
    negative_tags: Optional[list[PromptTagChip]] = None
    params: Optional[dict[str, Any]] = None


# ---------- Generation ----------

class LoraItem(BaseModel):
    name: str
    strength_model: float = Field(default=0.8, ge=-2.0, le=2.0)
    strength_clip: float = Field(default=0.8, ge=-2.0, le=2.0)
    enabled: bool = True


class GenerateRequest(BaseModel):
    engine: Literal["auto", "comfyui", "sandbox"] = "auto"
    model_arch: Literal["illustrious", "anima", "anima_turbo", "custom"] = "illustrious"
    checkpoint: str = ""
    unet_name: str = ""
    clip_name: str = ""
    clip_type: str = "qwen_image"
    vae_name: str = ""
    loras: list[LoraItem] = Field(default_factory=list)
    positive_tags: list[PromptTagChip] = Field(default_factory=list)
    natural_prompt: str = ""
    negative_tags: list[PromptTagChip] = Field(default_factory=list)
    raw_positive_override: Optional[str] = None
    raw_negative_override: Optional[str] = None
    steps: int = Field(default=28, ge=1, le=150)
    cfg: float = Field(default=6.0, ge=0.0, le=30.0)
    width: int = Field(default=832, ge=256, le=2048)
    height: int = Field(default=1216, ge=256, le=2048)
    sampler: str = "euler_ancestral"
    scheduler: str = "normal"
    denoise: float = Field(default=1.0, ge=0.05, le=1.0)
    seed: Union[int, str] = -1  # -1 means random; supports 64-bit ComfyUI seeds as string without JS precision loss
    batch_size: int = Field(default=1, ge=1, le=8)

    @field_validator("seed", mode="before")
    @classmethod
    def _parse_seed(cls, v: Any) -> int:
        if v is None or v == "":
            return -1
        if isinstance(v, bool):
            raise ValueError("seed 必须是整数")
        try:
            parsed = int(str(v).strip())
        except (TypeError, ValueError):
            raise ValueError("seed 必须是整数或 -1")
        if parsed < -1 or parsed > 0xFFFFFFFFFFFFFFFF:
            raise ValueError("seed 超出有效 64 位无符号整数范围 (-1 ~ 18446744073709551615)")
        return parsed
    workflow_id: Optional[int] = None
    workflow_bindings: Optional[dict[str, Any]] = None
    override_workflow_model: bool = False
    custom_workflow_json: Optional[str] = None
    filename_prefix: str = "Koma"


# ---------- ComfyUI Saved Workflows ----------

class ComfyWorkflowInspectRequest(BaseModel):
    workflow_json: str = Field(..., min_length=2)


class ComfyWorkflowCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = Field(default="", max_length=300)
    model_arch: str = Field(default="custom", max_length=32)
    workflow_json: str = Field(..., min_length=2)
    bindings: Optional[dict[str, Any]] = None


class ComfyWorkflowUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    description: Optional[str] = Field(default=None, max_length=300)
    model_arch: Optional[str] = Field(default=None, max_length=32)
    workflow_json: Optional[str] = None
    bindings: Optional[dict[str, Any]] = None


# ---------- Artifacts ----------

class ArtifactUpdate(BaseModel):
    is_favorite: Optional[bool] = None
    rating: Optional[int] = Field(default=None, ge=0, le=5)
    album_id: Optional[int] = None
    clear_album: bool = False
    custom_tags: Optional[list[str]] = None
    notes: Optional[str] = None


class BatchArtifactAction(BaseModel):
    ids: list[int] = Field(..., min_length=1)
    action: Literal["favorite", "unfavorite", "trash", "restore", "delete_permanent", "set_album", "convert_webp"]
    album_id: Optional[int] = None
    webp_lossless: bool = False
    webp_quality: int = Field(default=92, ge=50, le=100)


class AlbumCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    description: str = Field(default="", max_length=200)
    color_token: str = Field(default="purple", max_length=32)


class ExtractTagsRequest(BaseModel):
    category_id: int
    polarity: Literal["positive", "negative"] = "positive"
    model_hint: Literal["both", "illustrious", "anima"] = "both"


# ---------- System & Storage ----------

class SettingsUpdate(BaseModel):
    settings: dict[str, str]


class WatchedFolderCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    path: str = Field(..., min_length=1)


class DedupeRequest(BaseModel):
    mode: Literal["hardlink", "trash", "delete"] = "hardlink"
    keep_strategy: Literal["favorited_or_oldest", "oldest", "newest"] = "favorited_or_oldest"
    hashes: Optional[list[str]] = None  # None = apply to all duplicate groups


class OptimizeWebpRequest(BaseModel):
    artifact_ids: Optional[list[int]] = None
    lossless: bool = False
    quality: int = Field(default=92, ge=50, le=100)
    min_size_kb: int = Field(default=500, ge=0)
    limit: int = Field(default=50, ge=1, le=500)


class ExtraModelPathsRequest(BaseModel):
    base_path: str = Field(..., min_length=1)
    include_a1111_style: bool = True


# ---------- LoRA Profiles ----------

class LoraProfileUpsert(BaseModel):
    display_name: str = Field(default="", max_length=120)
    model_arch: str = Field(default="unknown", max_length=32)
    recommended_weight: float = Field(default=0.8, ge=-2.0, le=2.0)
    trigger_words: list[str] = Field(default_factory=list)
    recommended_tags: list[str] = Field(default_factory=list)
    recommended_params: dict[str, Any] = Field(default_factory=dict)
    notes: str = Field(default="", max_length=600)


class LoraAutoDetectRequest(BaseModel):
    file_name: Optional[str] = None
    fetch_civitai: bool = True
    overwrite: bool = False
    dry_run: bool = False
