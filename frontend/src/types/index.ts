export type ThemeId =
  | 'monokai'
  | 'dracula'
  | 'tokyo-night'
  | 'catppuccin-mocha'
  | 'one-dark'
  | 'nord'
  | 'gruvbox-dark'
  | 'latte'
  | 'github-light'
  | 'solarized-light'
  | 'tokyo-day'
  | 'gruvbox-light'
  | 'rose-pine-dawn'

export type FontSansId = 'koma' | 'inter' | 'mono-ui' | 'system'
export type FontMonoId = 'jetbrains' | 'fira' | 'system-mono'

export interface UserPreferences {
  theme: ThemeId
  darkTheme: ThemeId
  lightTheme: ThemeId
  fontSans: FontSansId
  fontMono: FontMonoId
  fontSize: number
  monoScale: number
  disableContextMenu: boolean
}

export interface ComfyWorkflowNodeSummary {
  id: string
  class_type: string
  title: string
  role: string
}

export interface ComfyWorkflowTextCandidate {
  id: string
  field: string
  title: string
  class_type: string
  preview: string
}

export interface ComfyWorkflowBindings {
  positive_node?: string
  positive_field?: string
  negative_node?: string
  negative_field?: string
  sampler_node?: string
  latent_node?: string
  checkpoint_node?: string
  unet_node?: string
  clip_node?: string
  vae_node?: string
  save_node?: string
}

export interface ComfyWorkflow {
  id: number
  name: string
  description: string
  model_arch: string
  workflow_json?: string
  bindings: ComfyWorkflowBindings
  node_count: number
  nodes: ComfyWorkflowNodeSummary[]
  text_candidates: ComfyWorkflowTextCandidate[]
  sampler_candidates: string[]
  latent_candidates: string[]
  detected_params: {
    steps?: number
    cfg?: number
    width?: number
    height?: number
    batch_size?: number
    sampler?: string
    scheduler?: string
    denoise?: number
    model_name?: string
  }
  detected_loras?: string[]
  has_placeholders?: boolean
  is_builtin: boolean
  use_count: number
  created_at: string
  updated_at: string
}

export type ColorToken =
  | 'green'
  | 'cyan'
  | 'yellow'
  | 'orange'
  | 'pink'
  | 'purple'
  | 'blue'
  | 'red'

export type Polarity = 'positive' | 'negative'
export type ModelHint = 'both' | 'illustrious' | 'anima'
export type ModelArch = 'illustrious' | 'anima' | 'anima_turbo' | 'custom'
export type EngineMode = 'auto' | 'comfyui' | 'sandbox'

export interface TagCategory {
  id: number
  name: string
  slug: string
  description: string
  color_token: ColorToken
  sort_order: number
  tag_count: number
  created_at: string
  updated_at: string
}

export interface PromptTag {
  id: number
  category_id: number
  category_name: string
  category_slug: string
  color_token: ColorToken
  text: string
  label_zh: string
  polarity: Polarity
  default_weight: number
  model_hint: ModelHint
  notes: string
  is_favorite: boolean
  use_count: number
  created_at: string
  updated_at: string
}

export interface PromptTagChip {
  text: string
  weight: number
  muted: boolean
  label_zh?: string
  color_token?: ColorToken
}

export interface PromptPreset {
  id: number
  name: string
  description: string
  model_arch: ModelArch
  positive_tags: PromptTagChip[]
  natural_prompt: string
  negative_tags: PromptTagChip[]
  params: {
    steps?: number
    cfg?: number
    width?: number
    height?: number
    sampler?: string
    scheduler?: string
    denoise?: number
    batch_size?: number
  }
  created_at: string
  updated_at: string
}

export interface LoraItem {
  name: string
  strength_model: number
  strength_clip: number
  enabled: boolean
}

export interface LoraRecommendedParams {
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  width?: number
  height?: number
  clip_type?: string
}

export interface LoraProfile {
  id: number
  file_name: string
  display_name: string
  model_arch: string
  recommended_weight: number
  trigger_words: string[]
  recommended_tags: string[]
  recommended_params?: LoraRecommendedParams
  notes: string
  civitai_model_id: number | null
  sha256: string
  exists_locally: boolean
  created_at: string
  updated_at: string
}

export interface Artifact {
  id: number
  folder_id: number | null
  folder_name: string
  file_path: string
  file_name: string
  file_ext: string
  file_size: number
  sha256: string
  width: number
  height: number
  model_name: string
  model_arch: string
  prompt: string
  negative_prompt: string
  natural_prompt: string
  seed: string
  steps: number | null
  cfg: number | null
  sampler: string
  scheduler: string
  denoise: number | null
  loras: LoraItem[]
  metadata_format: string
  raw_metadata?: string
  is_favorite: boolean
  rating: number
  album_id: number | null
  album_name: string
  custom_tags: string[]
  notes: string
  is_trashed: boolean
  trashed_at: string | null
  source_engine: string
  created_at: string
  updated_at: string
  thumb_url: string
  image_url: string
}

export interface ArtifactsPageResponse {
  items: Artifact[]
  total: number
  page: number
  page_size: number
  has_more: boolean
  trash_count: number
  facets: {
    models: string[]
  }
}

export interface Album {
  id: number
  name: string
  description: string
  color_token: ColorToken
  artifact_count: number
  created_at: string
}

export interface GenerationJob {
  id: string
  engine: string
  model_arch: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  progress: number
  current_step: number
  total_steps: number
  current_node?: string
  prompt: string
  negative_prompt: string
  params: Record<string, unknown>
  comfy_prompt_id: string | null
  artifact_ids: number[]
  artifacts?: Array<{
    id: number
    file_name: string
    width: number
    height: number
    seed: string
    model_name: string
    is_favorite: boolean
    thumb_url: string
    image_url: string
  }>
  error_message: string
  created_at: string
  finished_at: string | null
}

export interface GenerationResourcesResponse {
  comfyui: {
    connected: boolean
    url: string
    error?: string
  }
  engine_mode: EngineMode
  resources: {
    checkpoints: string[]
    unets: string[]
    clips: string[]
    clip_types: string[]
    vaes: string[]
    loras: string[]
    samplers: string[]
    schedulers: string[]
  }
}

export interface SystemStatus {
  comfyui: {
    connected: boolean
    url: string
    error?: string
    starting?: boolean
    managed?: boolean
    pid?: number | null
    can_launch?: boolean
    resolved_root?: string
    last_error?: string
  }
  engine_mode: EngineMode
  active_engine: 'comfyui' | 'sandbox'
  telemetry: {
    platform: string
    python_version: string
    server_rss_bytes: number
    ram: {
      total_bytes: number
      used_bytes: number
      available_bytes: number
      percent: number
    }
    gpus: Array<{
      name: string
      vram_used_bytes: number
      vram_total_bytes: number
      vram_percent: number
      gpu_util_percent: number | null
      temperature_c: number | null
    }>
  }
  counts: {
    tags: number
    categories: number
    artifacts: number
    running_jobs: number
  }
}

export interface WatchedFolder {
  id: number
  name: string
  path: string
  is_default: boolean
  enabled: boolean
  exists: boolean
  last_scanned_at: string | null
  artifact_count: number
  total_bytes: number
  created_at: string
}

export interface StorageStats {
  active_count: number
  active_bytes: number
  trash_count: number
  trash_bytes: number
  png_count: number
  png_bytes: number
  thumb_count: number
  thumb_bytes: number
  db_bytes: number
  duplicate_groups: number
  duplicate_reclaimable_bytes: number
  hardlinked_saved_bytes: number
  disk_free_bytes: number
  disk_total_bytes: number
}

export interface DuplicateGroup {
  sha256: string
  count: number
  physical_copies: number
  reclaimable_bytes: number
  items: Array<{
    id: number
    file_path: string
    file_name: string
    file_size: number
    width: number
    height: number
    is_favorite: boolean
    rating: number
    created_at: string
    already_hardlinked: boolean
  }>
}

export interface StudioDraftPayload {
  mode?: 'replace' | 'append'
  model_arch?: ModelArch
  model_name?: string
  positive_tags?: PromptTagChip[]
  natural_prompt?: string
  negative_tags?: PromptTagChip[]
  steps?: number
  cfg?: number
  width?: number
  height?: number
  sampler?: string
  scheduler?: string
  denoise?: number
  seed?: string
  batch_size?: number
  loras?: LoraItem[]
}

export interface DictSourceInfo {
  id: string
  name: string
  repo: string
  repo_url: string
  description: string
  kind: 'builtin' | 'online'
  updatable: boolean
  local_file: string
  format: string
  url: string
  installed: boolean
  using_downloaded: boolean
  size_bytes: number
  entry_count: number | null
  updated_at: string | null
  last_error: string
}

export interface DictUpdateResultItem {
  id: string
  name: string
  ok: boolean
  entry_count: number
  updated_at: string | null
  error: string
}

export interface DictUpdateState {
  updating: boolean
  phase: 'idle' | 'downloading' | 'converting' | 'reloading' | 'done' | 'error'
  current_source_id: string
  current_source_name: string
  completed_sources: number
  total_sources: number
  downloaded_bytes: number
  total_bytes: number
  percent: number
  started_at: string | null
  finished_at: string | null
  results: DictUpdateResultItem[]
  error: string
}

export interface TagDictStatus {
  loaded: boolean
  entry_count: number
  zh_entry_count?: number
  files: string[]
  file_stats?: Array<{
    file: string
    dir: string
    added_count: number
    size_bytes: number
  }>
  dict_dir: string
  user_dict_dir: string
  sources: DictSourceInfo[]
  update_state: DictUpdateState
}

export type ActiveTab = 'studio' | 'tags' | 'artifacts' | 'system' | 'settings' | 'guide'
