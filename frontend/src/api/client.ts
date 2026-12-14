import type {
  Album,
  Artifact,
  ArtifactsPageResponse,
  ComfyWorkflow,
  ComfyWorkflowBindings,
  DuplicateGroup,
  GenerationJob,
  GenerationResourcesResponse,
  LoraProfile,
  PromptPreset,
  PromptTag,
  PromptTagChip,
  StorageStats,
  SystemStatus,
  TagCategory,
  TagDictStatus,
  DictUpdateState,
  WatchedFolder,
} from '../types'

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const { headers: customHeaders, ...rest } = options || {}
  const mergedHeaders =
    rest.body instanceof FormData
      ? customHeaders
      : { 'Content-Type': 'application/json', ...(customHeaders as Record<string, string> | undefined) }
  const res = await fetch(url, {
    ...rest,
    headers: mergedHeaders,
  })
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`
    try {
      const data = await res.json()
      if (data?.detail) msg = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)
    } catch {
      // ignore
    }
    throw new Error(msg)
  }
  return res.json() as Promise<T>
}

export function normalizeLoraKey(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
}

function encodeLoraPath(fileName: string): string {
  return normalizeLoraKey(fileName)
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`
}

function escapePromptParens(text: string): string {
  return text.replace(/(?<!\\)([()])/g, '\\$1')
}

function unescapePromptParens(text: string): string {
  return text.replace(/\\\(/g, '(').replace(/\\\)/g, ')')
}

export function composePromptString(tags: PromptTagChip[], naturalPrompt = ''): string {
  const parts: string[] = []
  for (const t of tags) {
    if (t.muted) continue
    const text = t.text.trim()
    if (!text) continue
    const escaped = escapePromptParens(text)
    const w = Number(t.weight ?? 1)
    if (Math.abs(w - 1) >= 0.01) {
      parts.push(`(${escaped}:${Number(w.toFixed(2))})`)
    } else {
      parts.push(escaped)
    }
  }
  const tagStr = parts.join(', ')
  const nat = naturalPrompt.trim()
  if (tagStr && nat) return `${tagStr}, ${nat}`
  return tagStr || nat
}

const EMOTICON_PAREN_PREFIXES = new Set([
  ':', ';', '=', ':-', ';-', '=-', '>:', '>;', '>:-', '>;-', '8', '8-', '^', '>',
])

function isEmoticonParen(text: string, idx: number): boolean {
  if (idx <= 0) return false
  if (idx + 1 < text.length && !', \t'.includes(text[idx + 1])) return false
  let start = idx - 1
  while (start > 0 && !', \t'.includes(text[start - 1])) {
    start--
  }
  return EMOTICON_PAREN_PREFIXES.has(text.slice(start, idx))
}

function hasOuterWrappingParens(text: string): boolean {
  if (text.length < 3 || !text.startsWith('(') || !text.endsWith(')')) return false
  let depth = 0
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0 && i < text.length - 1) return false
    }
  }
  return depth === 0
}

export function lookupPromptTag(
  tagLookup: Map<string, PromptTag> | undefined,
  text: string,
  polarity?: 'positive' | 'negative',
): PromptTag | undefined {
  if (!tagLookup) return undefined
  const key = text.toLowerCase()
  if (polarity) {
    const exact = tagLookup.get(`${polarity}:${key}`)
    if (exact) return exact
  }
  return tagLookup.get(key)
}

export function parseRawPromptToChips(
  raw: string,
  tagLookup?: Map<string, PromptTag>,
  polarity?: 'positive' | 'negative',
): PromptTagChip[] {
  if (!raw.trim()) return []
  const normalized = raw.replace(/\r?\n/g, ',')
  const n = normalized.length
  const escapedFlags = new Array<boolean>(n).fill(false)
  let esc = false
  for (let i = 0; i < n; i++) {
    if (esc) {
      escapedFlags[i] = true
      esc = false
    } else if (normalized[i] === '\\') {
      esc = true
    }
  }
  const matchedParens = new Array<boolean>(n).fill(false)
  const openStack: number[] = []
  for (let i = 0; i < n; i++) {
    const ch = normalized[i]
    if (escapedFlags[i] || ((ch === '(' || ch === ')') && isEmoticonParen(normalized, i))) continue
    if (ch === '(') {
      openStack.push(i)
    } else if (ch === ')' && openStack.length > 0) {
      const openIdx = openStack.pop()!
      matchedParens[openIdx] = true
      matchedParens[i] = true
    }
  }

  const tokens: string[] = []
  let buf = ''
  let depth = 0
  for (let i = 0; i < n; i++) {
    const ch = normalized[i]
    if (matchedParens[i] && ch === '(') {
      depth++
      buf += ch
    } else if (matchedParens[i] && ch === ')') {
      depth--
      buf += ch
    } else if (ch === ',' && depth === 0) {
      if (buf.trim()) tokens.push(buf.trim())
      buf = ''
    } else {
      buf += ch
    }
  }
  if (buf.trim()) tokens.push(buf.trim())

  const seen = new Set<string>()
  const chips: PromptTagChip[] = []
  for (const rawTok of tokens) {
    let text = rawTok.trim()
    let weight = 1.0
    while (hasOuterWrappingParens(text)) {
      const m = /^\((.+?):([0-9]+(?:\.[0-9]+)?)\)$/.exec(text)
      if (m) {
        text = m[1].trim()
        const explicit = Number(m[2])
        weight *= Number.isFinite(explicit) ? explicit : 1.0
      } else {
        const inner = text.slice(1, -1).trim()
        if (!inner) break
        text = inner
        weight *= 1.1
      }
    }
    text = unescapePromptParens(text).replace(/\s+/g, ' ').trim()
    if (!text) continue
    const k = text.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    const found = lookupPromptTag(tagLookup, text, polarity)
    chips.push({
      text,
      weight: Math.round(Math.max(0.1, Math.min(3.0, weight)) * 100) / 100,
      muted: false,
      label_zh: found?.label_zh,
      color_token: found?.color_token,
    })
  }
  return chips
}

export const api = {
  // Categories & Tags
  getCategories: () => request<TagCategory[]>('/api/tags/categories'),
  createCategory: (body: { name: string; description: string; color_token: string; sort_order?: number }) =>
    request<TagCategory>('/api/tags/categories', { method: 'POST', body: JSON.stringify(body) }),
  updateCategory: (id: number, body: Partial<{ name: string; description: string; color_token: string; sort_order: number }>) =>
    request<TagCategory>(`/api/tags/categories/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCategory: (id: number, moveToCategoryId?: number) => {
    const qs = moveToCategoryId ? `?move_to_category_id=${moveToCategoryId}` : ''
    return request<{ ok: boolean }>(`/api/tags/categories/${id}${qs}`, { method: 'DELETE' })
  },

  getTags: (params?: Record<string, string | number | boolean | undefined>) => {
    const sp = new URLSearchParams()
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '' && v !== false) sp.set(k, String(v))
      }
    }
    const qs = sp.toString()
    return request<PromptTag[]>(`/api/tags${qs ? `?${qs}` : ''}`)
  },
  createTag: (body: {
    category_id: number
    text: string
    label_zh: string
    polarity: 'positive' | 'negative'
    default_weight: number
    model_hint: 'both' | 'illustrious' | 'anima'
    notes: string
    is_favorite: boolean
  }) => request<PromptTag>('/api/tags', { method: 'POST', body: JSON.stringify(body) }),
  updateTag: (id: number, body: Record<string, unknown>) =>
    request<PromptTag>(`/api/tags/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTag: (id: number) => request<{ ok: boolean }>(`/api/tags/${id}`, { method: 'DELETE' }),
  batchImportTags: (body: { raw_prompt: string; category_id: number; polarity: 'positive' | 'negative'; model_hint: 'both' | 'illustrious' | 'anima' }) =>
    request<{ created: number; skipped: number; parsed_total: number }>('/api/tags/batch-import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  exportTagLibrary: () => request<Record<string, unknown>>('/api/tags/export'),
  importTagLibrary: (payload: Record<string, unknown>) =>
    request<{ categories_added: number; tags_added: number; presets_added: number }>('/api/tags/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getTagDictStatus: () => request<TagDictStatus>('/api/tags/dict/status'),
  reloadTagDict: () => request<TagDictStatus>('/api/tags/dict/reload', { method: 'POST' }),
  updateTagDict: (body?: { source_ids?: string[]; mirror_prefix?: string }) =>
    request<{ started: boolean; already_running?: boolean; error?: string; update_state: DictUpdateState }>(
      '/api/tags/dict/update',
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    ),
  getTagDictUpdateStatus: () => request<DictUpdateState>('/api/tags/dict/update-status'),
  resetTagDictSource: (sourceId: string) =>
    request<TagDictStatus>(`/api/tags/dict/sources/${encodeURIComponent(sourceId)}`, { method: 'DELETE' }),
  searchTagDict: (q: string, limit = 12) =>
    request<Array<{ tag: string; zh: string; zh_all: string; category?: number; category_label?: string; post_count?: number; rank: number }>>(
      `/api/tags/dict/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),
  lookupTagDict: (texts: string[]) =>
    request<Record<string, string>>('/api/tags/dict/lookup', {
      method: 'POST',
      body: JSON.stringify({ texts }),
    }),

  // Presets
  getPresets: () => request<PromptPreset[]>('/api/tags/presets'),
  createPreset: (body: Record<string, unknown>) =>
    request<PromptPreset>('/api/tags/presets', { method: 'POST', body: JSON.stringify(body) }),
  deletePreset: (id: number) => request<{ ok: boolean }>(`/api/tags/presets/${id}`, { method: 'DELETE' }),

  // Generation
  getGenResources: () => request<GenerationResourcesResponse>('/api/generate/resources'),
  submitGeneration: (body: Record<string, unknown>) =>
    request<GenerationJob>('/api/generate', { method: 'POST', body: JSON.stringify(body) }),
  previewWorkflow: (body: Record<string, unknown>) =>
    request<{ seed: string; positive_prompt: string; negative_prompt: string; workflow: Record<string, unknown>; workflow_json?: string }>(
      '/api/generate/preview-workflow',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  getJobs: (limit = 20) => request<GenerationJob[]>(`/api/generate/jobs?limit=${limit}`),
  cancelJob: (jobId: string) => request<{ ok: boolean }>(`/api/generate/jobs/${jobId}/cancel`, { method: 'POST' }),

  // Artifacts & Albums
  getArtifacts: (params: Record<string, string | number | boolean | undefined>) => {
    const sp = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== false && v !== 0) sp.set(k, String(v))
    }
    return request<ArtifactsPageResponse>(`/api/artifacts?${sp.toString()}`)
  },
  getArtifact: (id: number) => request<Artifact>(`/api/artifacts/${id}`),
  updateArtifact: (id: number, body: Record<string, unknown>) =>
    request<Artifact>(`/api/artifacts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteArtifact: (id: number, permanent = false) =>
    request<{ ok: boolean; freed_bytes?: number }>(`/api/artifacts/${id}?permanent=${permanent}`, {
      method: 'DELETE',
    }),
  restoreArtifact: (id: number) => request<{ ok: boolean }>(`/api/artifacts/${id}/restore`, { method: 'POST' }),
  revealArtifact: (id: number) => request<{ ok: boolean; path: string }>(`/api/artifacts/${id}/reveal`, { method: 'POST' }),

  // ComfyUI Workflows Library
  getWorkflows: () => request<ComfyWorkflow[]>('/api/workflows'),
  inspectWorkflow: (workflow_json: string) =>
    request<{
      node_count: number
      detected_arch: string
      bindings: ComfyWorkflowBindings
      detected_params: Record<string, unknown>
      nodes: ComfyWorkflow['nodes']
      text_candidates: ComfyWorkflow['text_candidates']
      sampler_candidates: string[]
      latent_candidates: string[]
      workflow_json: string
    }>('/api/workflows/inspect', {
      method: 'POST',
      body: JSON.stringify({ workflow_json }),
    }),
  importWorkflowFile: (file: File, name = '', description = '', save = true) => {
    const fd = new FormData()
    fd.append('file', file)
    if (name) fd.append('name', name)
    if (description) fd.append('description', description)
    fd.append('save', String(save))
    return request<{ saved: boolean; workflow?: ComfyWorkflow; suggested_name?: string; workflow_json?: string; bindings?: ComfyWorkflowBindings }>(
      '/api/workflows/import-file',
      { method: 'POST', body: fd },
    )
  },
  saveWorkflowFromArtifact: (artifactId: number, name = '') => {
    const qs = name ? `?name=${encodeURIComponent(name)}` : ''
    return request<ComfyWorkflow>(`/api/workflows/from-artifact/${artifactId}${qs}`, { method: 'POST' })
  },
  createWorkflow: (body: {
    name: string
    description?: string
    model_arch?: string
    workflow_json: string
    bindings?: ComfyWorkflowBindings
  }) => request<ComfyWorkflow>('/api/workflows', { method: 'POST', body: JSON.stringify(body) }),
  updateWorkflow: (id: number, body: Partial<{ name: string; description: string; model_arch: string; workflow_json: string; bindings: ComfyWorkflowBindings }>) =>
    request<ComfyWorkflow>(`/api/workflows/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteWorkflow: (id: number) => request<{ ok: boolean }>(`/api/workflows/${id}`, { method: 'DELETE' }),

  // LoRA Profiles
  getLoraProfiles: () => request<LoraProfile[]>('/api/loras/profiles'),
  upsertLoraProfile: (
    fileName: string,
    body: {
      display_name: string
      model_arch: string
      recommended_weight: number
      trigger_words: string[]
      recommended_tags: string[]
      recommended_params?: {
        steps?: number
        cfg?: number
        sampler?: string
        scheduler?: string
        width?: number
        height?: number
        clip_type?: string
      }
      notes: string
    },
  ) =>
    request<LoraProfile>(`/api/loras/profiles/${encodeLoraPath(fileName)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteLoraProfile: (fileName: string) =>
    request<{ ok: boolean }>(`/api/loras/profiles/${encodeLoraPath(fileName)}`, { method: 'DELETE' }),
  autoDetectLoraProfiles: (body: { file_name?: string; fetch_civitai?: boolean; overwrite?: boolean; dry_run?: boolean }) =>
    request<{ ok: boolean; dry_run?: boolean; detected: number; skipped: number; civitai_circuit_opened?: boolean; profiles: LoraProfile[] }>(
      '/api/loras/profiles/auto-detect',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  extractArtifactTags: (id: number, body: { category_id: number; polarity: 'positive' | 'negative'; model_hint: 'both' | 'illustrious' | 'anima' }) =>
    request<{ created: number; skipped: number; total_parsed: number }>(`/api/artifacts/${id}/extract-tags`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  batchArtifactAction: (body: Record<string, unknown>) =>
    request<{ ok: boolean; affected: number; freed_bytes?: number; saved_bytes?: number; errors?: string[] }>(
      '/api/artifacts/batch',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  emptyTrash: () => request<{ ok: boolean; deleted: number; freed_bytes: number }>('/api/artifacts/empty-trash', { method: 'POST' }),
  uploadArtifacts: (files: FileList | File[]) => {
    const fd = new FormData()
    for (const f of Array.from(files)) fd.append('files', f)
    return request<{ uploaded: number; skipped: number }>('/api/artifacts/upload', { method: 'POST', body: fd })
  },
  getAlbums: () => request<Album[]>('/api/artifacts/albums/list'),
  createAlbum: (body: { name: string; description: string; color_token: string }) =>
    request<Album>('/api/artifacts/albums', { method: 'POST', body: JSON.stringify(body) }),
  deleteAlbum: (id: number) => request<{ ok: boolean }>(`/api/artifacts/albums/${id}`, { method: 'DELETE' }),

  // System & Storage
  getSystemStatus: () => request<SystemStatus>('/api/system/status'),
  getSettings: () => request<Record<string, string>>('/api/system/settings'),
  updateSettings: (settings: Record<string, string>) =>
    request<Record<string, string>>('/api/system/settings', {
      method: 'PATCH',
      body: JSON.stringify({ settings }),
    }),
  freeComfyVram: () => request<{ ok: boolean }>('/api/system/comfyui/free', { method: 'POST' }),
  startComfyUi: () =>
    request<{
      ok: boolean
      already_running?: boolean
      starting?: boolean
      managed?: boolean
      pid?: number | null
      resolved_root?: string
      log_path?: string
      message?: string
    }>('/api/system/comfyui/start', { method: 'POST' }),
  stopComfyUi: () =>
    request<{ ok: boolean; stopped?: boolean; pid?: number | null; message?: string }>(
      '/api/system/comfyui/stop',
      { method: 'POST' },
    ),
  getComfyUiLog: (lines = 80) =>
    request<{ exists: boolean; path: string; content: string }>(`/api/system/comfyui/log?lines=${lines}`),
  getFolders: () => request<WatchedFolder[]>('/api/system/folders'),
  addFolder: (body: { name: string; path: string }) =>
    request<WatchedFolder & { scan_result?: Record<string, unknown> }>('/api/system/folders', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  removeFolder: (id: number) =>
    request<{ ok: boolean; preserved_curated?: number; removed_index?: number }>(`/api/system/folders/${id}`, {
      method: 'DELETE',
    }),
  scanFolders: (folderId?: number) => {
    const qs = folderId ? `?folder_id=${folderId}` : ''
    return request<{ folders_scanned: number; indexed: number; updated: number; unchanged: number; removed: number; errors: string[] }>(
      `/api/system/folders/scan${qs}`,
      { method: 'POST' },
    )
  },
  getStorageStats: () => request<StorageStats>('/api/system/storage'),
  getDuplicates: () => request<DuplicateGroup[]>('/api/system/storage/duplicates'),
  runDedupe: (body: { mode: 'hardlink' | 'trash' | 'delete'; keep_strategy: 'favorited_or_oldest' | 'oldest' | 'newest'; hashes?: string[] }) =>
    request<{ mode: string; processed_files: number; freed_bytes: number; trashed_bytes?: number; errors: string[] }>(
      '/api/system/storage/dedupe',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  purgeThumbs: () => request<{ deleted_files: number; freed_bytes: number }>('/api/system/storage/purge-thumbs', { method: 'POST' }),
  optimizeWebp: (body: { lossless: boolean; quality: number; min_size_kb: number; limit: number }) =>
    request<{ converted: number; skipped: number; saved_bytes: number; errors: string[] }>(
      '/api/system/storage/optimize-webp',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  generateExtraModelPaths: (body: { base_path: string; include_a1111_style: boolean }) =>
    request<{ yaml: string; filename: string }>('/api/system/storage/extra-model-paths', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
}
