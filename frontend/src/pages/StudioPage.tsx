import {
  ArrowsClockwise,
  BookmarkSimple,
  CaretDown,
  CaretRight,
  Code,
  DiceFive,
  Eye,
  FlowArrow,
  FloppyDisk,
  Lightning,
  MagicWand,
  Plus,
  Sparkle,
  StopCircle,
  Trash,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, composePromptString, normalizeLoraKey, parseRawPromptToChips } from '../api/client'
import { ComfyWorkflowPanel } from '../components/ComfyWorkflowPanel'
import { LoraApplyConfirmModal, type LoraApplySelection } from '../components/LoraApplyConfirmModal'
import { LoraInfoCard } from '../components/LoraInfoCard'
import { LoraProfileModal } from '../components/LoraProfileModal'
import { ParameterTooltip } from '../components/ParameterTooltip'
import { PromptRibbon } from '../components/PromptRibbon'
import { TagPalette } from '../components/TagPalette'
import type {
  ComfyWorkflow,
  ComfyWorkflowBindings,
  EngineMode,
  GenerationJob,
  GenerationResourcesResponse,
  LoraItem,
  LoraProfile,
  ModelArch,
  PromptPreset,
  PromptTag,
  PromptTagChip,
  StudioDraftPayload,
  TagCategory,
} from '../types'

interface StudioPageProps {
  isActive: boolean
  resourcesRefreshSignal: number
  categories: TagCategory[]
  tags: PromptTag[]
  presets: PromptPreset[]
  workflows: ComfyWorkflow[]
  incomingDraft: StudioDraftPayload | null
  onConsumeDraft: () => void
  onOpenTagManager: () => void
  onOpenArtifact: (artifactId: number) => void
  onRefreshTags: () => void
  onRefreshWorkflows: () => void
  onRefreshSystem: () => void
  onNotify: (msg: string, kind?: 'success' | 'info' | 'error') => void
}

const RESOLUTION_PRESETS = [
  { label: '竖图 832×1216', w: 832, h: 1216 },
  { label: '方图 1024×1024', w: 1024, h: 1024 },
  { label: '横图 1216×832', w: 1216, h: 832 },
  { label: '壁纸 768×1344', w: 768, h: 1344 },
  { label: '宽屏 1344×768', w: 1344, h: 768 },
]

const ARCH_OPTIONS: Array<{
  id: ModelArch
  label: string
  badge: string
  desc: string
  defaults: { steps: number; cfg: number; sampler: string; scheduler: string; width: number; height: number }
}> = [
  {
    id: 'illustrious',
    label: 'Illustrious-XL',
    badge: 'SDXL · Tag 控图',
    desc: '经典二次元 SDXL 生态，擅长 Danbooru 标签串与海量角色/画风 LoRA。',
    defaults: { steps: 28, cfg: 6.0, sampler: 'euler_ancestral', scheduler: 'normal', width: 832, height: 1216 },
  },
  {
    id: 'anima',
    label: 'Anima',
    badge: '2B · Qwen 自然语言',
    desc: '新一代 ComfyUI 原生二次元底座，支持自然语言场景描述，光影氛围极强。',
    defaults: { steps: 25, cfg: 5.0, sampler: 'euler', scheduler: 'simple', width: 1024, height: 1024 },
  },
  {
    id: 'anima_turbo',
    label: 'Anima Turbo',
    badge: '4~8 步极速',
    desc: '蒸馏加速版，低步数低 CFG 极速出图，适合快速验证构图和抽卡。',
    defaults: { steps: 6, cfg: 1.5, sampler: 'euler', scheduler: 'simple', width: 832, height: 1216 },
  },
  {
    id: 'custom',
    label: 'ComfyUI 工作流',
    badge: '导入 .json / .png',
    desc: '直接运行你在 Windows 上导出的 ComfyUI API 工作流（或从 ComfyUI 原图 PNG 提取），自动映射提示词与采样节点。',
    defaults: { steps: 25, cfg: 5.5, sampler: 'euler', scheduler: 'normal', width: 1024, height: 1024 },
  },
]

function mergeSelectOptions(list: string[] | undefined, current: string): string[] {
  const base = list && list.length > 0 ? [...list] : []
  if (current && !base.includes(current)) {
    base.unshift(current)
  }
  return base.length > 0 ? base : ['']
}

function clampDim(val: number): number {
  const clamped = Math.max(256, Math.min(2048, Math.round(val / 8) * 8))
  return clamped
}

export function StudioPage({
  isActive,
  resourcesRefreshSignal,
  categories,
  tags,
  presets,
  workflows,
  incomingDraft,
  onConsumeDraft,
  onOpenTagManager,
  onOpenArtifact,
  onRefreshTags,
  onRefreshWorkflows,
  onRefreshSystem,
  onNotify,
}: StudioPageProps) {
  const [resources, setResources] = useState<GenerationResourcesResponse | null>(null)
  const [loraProfilesList, setLoraProfilesList] = useState<LoraProfile[]>([])
  const [editingLoraFile, setEditingLoraFile] = useState<string | null>(null)
  const [applyConfirmTarget, setApplyConfirmTarget] = useState<{
    profile: LoraProfile
    loraIndex?: number
  } | null>(null)
  const [scanningLoras, setScanningLoras] = useState(false)
  const [jobs, setJobs] = useState<GenerationJob[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [previewCollapsed, setPreviewCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('koma-studio-preview-collapsed') === 'true'
    } catch {
      return false
    }
  })

  const togglePreviewCollapsed = () => {
    setPreviewCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem('koma-studio-preview-collapsed', String(next))
      } catch {
        // ignore
      }
      return next
    })
  }

  // Generation State
  const [engineMode, setEngineMode] = useState<EngineMode>('auto')
  const [modelArch, setModelArch] = useState<ModelArch>('illustrious')
  const [checkpoint, setCheckpoint] = useState('illustriousXL_v10.safetensors')
  const [unetName, setUnetName] = useState('anima_aesthetic_v1.safetensors')
  const [clipName, setClipName] = useState('qwen_3_06b_base.safetensors')
  const [clipType, setClipType] = useState('stable_diffusion')
  const [vaeName, setVaeName] = useState('qwen_image_vae.safetensors')
  const [loras, setLoras] = useState<LoraItem[]>([])
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<number | null>(null)
  const [workflowBindings, setWorkflowBindings] = useState<ComfyWorkflowBindings>({})
  const [overrideWorkflowModel, setOverrideWorkflowModel] = useState(false)

  const [positiveTags, setPositiveTags] = useState<PromptTagChip[]>([
    { text: 'masterpiece', weight: 1.0, muted: false },
    { text: 'best quality', weight: 1.0, muted: false },
    { text: 'newest', weight: 1.0, muted: false },
    { text: '1girl', weight: 1.0, muted: false },
    { text: 'solo', weight: 1.0, muted: false },
    { text: 'cowboy shot', weight: 1.0, muted: false },
    { text: 'silver hair', weight: 1.1, muted: false },
    { text: 'red eyes', weight: 1.0, muted: false },
    { text: 'serafuku', weight: 1.0, muted: false },
    { text: 'cherry blossoms', weight: 1.0, muted: false },
    { text: 'backlighting', weight: 1.1, muted: false },
  ])
  const [naturalPrompt, setNaturalPrompt] = useState('')
  const [positiveRawOverride, setPositiveRawOverride] = useState<string | null>(null)
  const [negativeRawOverride, setNegativeRawOverride] = useState<string | null>(null)
  const [negativeTags, setNegativeTags] = useState<PromptTagChip[]>([
    { text: 'worst quality', weight: 1.0, muted: false },
    { text: 'low quality', weight: 1.0, muted: false },
    { text: 'lowres', weight: 1.0, muted: false },
    { text: 'bad anatomy', weight: 1.0, muted: false },
    { text: 'bad hands', weight: 1.0, muted: false },
    { text: 'watermark', weight: 1.0, muted: false },
  ])

  const [steps, setSteps] = useState(28)
  const [cfg, setCfg] = useState(6.0)
  const [width, setWidth] = useState(832)
  const [height, setHeight] = useState(1216)
  const [sampler, setSampler] = useState('euler_ancestral')
  const [scheduler, setScheduler] = useState('normal')
  const [denoise, setDenoise] = useState(1.0)
  const [seed, setSeed] = useState('-1')
  const [batchSize, setBatchSize] = useState(1)

  // Modals / Drawers
  const [showPresetSave, setShowPresetSave] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [presetDesc, setPresetDesc] = useState('')
  const [workflowPreview, setWorkflowPreview] = useState<string | null>(null)
  const [leftTab, setLeftTab] = useState<'palette' | 'presets' | 'workflows'>('palette')

  const tagLookup = useMemo(() => {
    const map = new Map<string, PromptTag>()
    for (const t of tags) {
      map.set(`${t.polarity}:${t.text.toLowerCase()}`, t)
      if (!map.has(t.text.toLowerCase())) {
        map.set(t.text.toLowerCase(), t)
      }
    }
    return map
  }, [tags])

  const activePositiveSet = useMemo(() => {
    if (positiveRawOverride !== null) {
      return new Set(parseRawPromptToChips(positiveRawOverride, tagLookup, 'positive').map((t) => t.text.toLowerCase()))
    }
    return new Set(positiveTags.map((t) => t.text.toLowerCase()))
  }, [positiveTags, positiveRawOverride, tagLookup])

  const activeNegativeSet = useMemo(() => {
    if (negativeRawOverride !== null) {
      return new Set(parseRawPromptToChips(negativeRawOverride, tagLookup, 'negative').map((t) => t.text.toLowerCase()))
    }
    return new Set(negativeTags.map((t) => t.text.toLowerCase()))
  }, [negativeTags, negativeRawOverride, tagLookup])

  const loadResourcesAndJobs = useCallback(async () => {
    try {
      const [resData, jobList, profiles] = await Promise.all([
        api.getGenResources(),
        api.getJobs(16),
        api.getLoraProfiles().catch(() => [] as LoraProfile[]),
      ])
      setResources(resData)
      setJobs(jobList)
      setLoraProfilesList(profiles)
      if (resData.engine_mode) {
        setEngineMode(resData.engine_mode)
      }
      if (resData.resources.checkpoints.length) {
        setCheckpoint((prev) =>
          resData.resources.checkpoints.includes(prev) ? prev : resData.resources.checkpoints[0],
        )
      }
      if (resData.resources.unets.length) {
        setUnetName((prev) =>
          resData.resources.unets.includes(prev) ? prev : resData.resources.unets[0],
        )
      }
      if (resData.resources.clips.length) {
        setClipName((prev) =>
          resData.resources.clips.includes(prev) ? prev : resData.resources.clips[0],
        )
      }
      if (resData.resources.vaes.length) {
        setVaeName((prev) =>
          resData.resources.vaes.includes(prev) ? prev : resData.resources.vaes[0],
        )
      }
    } catch {
      // ignore initial transient
    }
  }, [])

  useEffect(() => {
    loadResourcesAndJobs()
  }, [loadResourcesAndJobs, resourcesRefreshSignal])

  const onNotifyRef = useRef(onNotify)
  const onRefreshSystemRef = useRef(onRefreshSystem)
  useEffect(() => {
    onNotifyRef.current = onNotify
    onRefreshSystemRef.current = onRefreshSystem
  }, [onNotify, onRefreshSystem])

  // Subscribe to SSE live progress stream ONCE per session (no churn on parent re-renders)
  useEffect(() => {
    const es = new EventSource('/api/generate/events')
    const onUpdate = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data)
        setJobs((prev) =>
          prev.map((j) =>
            j.id === data.id
              ? {
                  ...j,
                  status: data.status ?? j.status,
                  progress: data.progress ?? j.progress,
                  current_step: data.current_step ?? j.current_step,
                  total_steps: data.total_steps ?? j.total_steps,
                  current_node: data.current_node ?? j.current_node,
                  error_message: data.error_message ?? j.error_message,
                }
              : j,
          ),
        )
      } catch {
        // ignore
      }
    }
    const onDone = () => {
      api.getJobs(16).then(setJobs).catch(() => {})
      onRefreshSystemRef.current()
    }
    const onFail = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data)
        onNotifyRef.current(`生成失败: ${data.error_message || '请检查 ComfyUI 日志'}`, 'error')
      } catch {
        // ignore
      }
      api.getJobs(16).then(setJobs).catch(() => {})
      onRefreshSystemRef.current()
    }

    const onCreated = (ev: MessageEvent) => {
      try {
        const job = JSON.parse(ev.data) as GenerationJob
        setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)])
      } catch {
        // ignore
      }
    }

    let hasConnectedOnce = false
    const onConnected = () => {
      if (hasConnectedOnce) {
        api.getJobs(16).then(setJobs).catch(() => {})
        onRefreshSystemRef.current()
      }
      hasConnectedOnce = true
    }

    es.addEventListener('connected', onConnected)
    es.addEventListener('job_created', onCreated)
    es.addEventListener('job_update', onUpdate)
    es.addEventListener('job_completed', onDone)
    es.addEventListener('job_failed', onFail)
    return () => {
      es.close()
    }
  }, [])

  // Consume incoming draft (from Artifact "Reuse in Studio", Preset, or Tag Library append)
  useEffect(() => {
    if (!incomingDraft) return
    const isAppend = incomingDraft.mode === 'append'
    if (incomingDraft.model_arch) setModelArch(incomingDraft.model_arch)
    if (incomingDraft.model_name) {
      if (incomingDraft.model_arch === 'anima' || incomingDraft.model_arch === 'anima_turbo') {
        setUnetName(incomingDraft.model_name)
      } else {
        setCheckpoint(incomingDraft.model_name)
      }
    }
    if (incomingDraft.positive_tags) {
      if (isAppend) {
        if (positiveRawOverride !== null) {
          const toAdd = incomingDraft.positive_tags
            .map((c) => (Math.abs(c.weight - 1) >= 0.01 ? `(${c.text}:${c.weight})` : c.text))
            .join(', ')
          setPositiveRawOverride((prev) => (prev && prev.trim() ? `${prev.replace(/,\s*$/, '')}, ${toAdd}` : toAdd))
        } else {
          setPositiveTags((prev) => {
            const seen = new Set(prev.map((c) => c.text.toLowerCase()))
            const added = incomingDraft.positive_tags!.filter((c) => !seen.has(c.text.toLowerCase()))
            return [...prev, ...added]
          })
        }
      } else {
        setPositiveRawOverride(null)
        setPositiveTags(incomingDraft.positive_tags)
      }
    }
    if (incomingDraft.natural_prompt !== undefined) setNaturalPrompt(incomingDraft.natural_prompt)
    if (incomingDraft.negative_tags) {
      if (isAppend) {
        if (negativeRawOverride !== null) {
          const toAdd = incomingDraft.negative_tags
            .map((c) => (Math.abs(c.weight - 1) >= 0.01 ? `(${c.text}:${c.weight})` : c.text))
            .join(', ')
          setNegativeRawOverride((prev) => (prev && prev.trim() ? `${prev.replace(/,\s*$/, '')}, ${toAdd}` : toAdd))
        } else {
          setNegativeTags((prev) => {
            const seen = new Set(prev.map((c) => c.text.toLowerCase()))
            const added = incomingDraft.negative_tags!.filter((c) => !seen.has(c.text.toLowerCase()))
            return [...prev, ...added]
          })
        }
      } else {
        setNegativeRawOverride(null)
        setNegativeTags(incomingDraft.negative_tags)
      }
    }
    if (incomingDraft.steps) setSteps(incomingDraft.steps)
    if (incomingDraft.cfg) setCfg(incomingDraft.cfg)
    if (incomingDraft.width) setWidth(clampDim(incomingDraft.width))
    if (incomingDraft.height) setHeight(clampDim(incomingDraft.height))
    if (incomingDraft.sampler) setSampler(incomingDraft.sampler)
    if (incomingDraft.scheduler) setScheduler(incomingDraft.scheduler)
    if (incomingDraft.denoise) setDenoise(incomingDraft.denoise)
    if (incomingDraft.seed !== undefined) setSeed(String(incomingDraft.seed))
    if (incomingDraft.batch_size) setBatchSize(incomingDraft.batch_size)
    if (incomingDraft.loras) setLoras(incomingDraft.loras)
    onConsumeDraft()
  }, [incomingDraft, onConsumeDraft])

  const selectArch = (arch: ModelArch) => {
    setModelArch(arch)
    if (arch === 'custom' && selectedWorkflowId == null && workflows.length > 0) {
      setSelectedWorkflowId(workflows[0].id)
      setWorkflowBindings(workflows[0].bindings || {})
    }
    const meta = ARCH_OPTIONS.find((a) => a.id === arch)
    if (meta && arch !== 'custom') {
      setSteps(meta.defaults.steps)
      setCfg(meta.defaults.cfg)
      setSampler(meta.defaults.sampler)
      setScheduler(meta.defaults.scheduler)
    }
  }

  const handleSelectSavedWorkflow = (wf: ComfyWorkflow | null, preserveParams = false) => {
    setSelectedWorkflowId(wf ? wf.id : null)
    setWorkflowBindings(wf?.bindings || {})
    if (wf) {
      setModelArch('custom')
      if (!preserveParams) {
        const dp = wf.detected_params || {}
        if (dp.steps) setSteps(dp.steps)
        if (dp.cfg !== undefined) setCfg(dp.cfg)
        if (dp.width) setWidth(dp.width)
        if (dp.height) setHeight(dp.height)
        if (dp.sampler) setSampler(dp.sampler)
        if (dp.scheduler) setScheduler(dp.scheduler)
      }
    }
  }

  const applyPreset = (preset: PromptPreset) => {
    setModelArch(preset.model_arch)
    setPositiveRawOverride(null)
    setNegativeRawOverride(null)
    setPositiveTags(preset.positive_tags)
    setNaturalPrompt(preset.natural_prompt || '')
    setNegativeTags(preset.negative_tags)
    setLoras([])
    if (preset.params.steps) setSteps(preset.params.steps)
    if (preset.params.cfg !== undefined) setCfg(preset.params.cfg)
    if (preset.params.width) setWidth(preset.params.width)
    if (preset.params.height) setHeight(preset.params.height)
    if (preset.params.sampler) setSampler(preset.params.sampler)
    if (preset.params.scheduler) setScheduler(preset.params.scheduler)
    if (preset.params.denoise) setDenoise(preset.params.denoise)
    if (preset.params.batch_size) setBatchSize(preset.params.batch_size)
    onNotify(`已加载预设「${preset.name}」`, 'success')
  }

  const loraProfilesMap = useMemo(() => {
    const m = new Map<string, LoraProfile>()
    for (const p of loraProfilesList) {
      const key = normalizeLoraKey(p.file_name)
      m.set(key, p)
    }
    return m
  }, [loraProfilesList])

  const injectPositiveTexts = useCallback(
    (texts: string[], mode: 'prepend' | 'append', silent = false) => {
      const cleaned = texts.map((s) => s.trim()).filter(Boolean)
      if (!cleaned.length) return
      if (positiveRawOverride !== null) {
        setPositiveRawOverride((prev) => {
          const cur = (prev || '').trim()
          const parsed = parseRawPromptToChips(cur, tagLookup, 'positive')
          const seen = new Set(parsed.map((c) => c.text.toLowerCase()))
          const toAdd = cleaned.filter((t) => !seen.has(t.toLowerCase()))
          if (!toAdd.length) return prev
          const addedStr = toAdd.join(', ')
          if (!cur) return addedStr
          return mode === 'prepend'
            ? `${addedStr}, ${cur.replace(/^,\s*/, '')}`
            : `${cur.replace(/,\s*$/, '')}, ${addedStr}`
        })
      } else {
        setPositiveTags((prev) => {
          const seen = new Set(prev.map((c) => c.text.toLowerCase()))
          const newChips: PromptTagChip[] = cleaned
            .filter((t) => !seen.has(t.toLowerCase()))
            .map((t) => {
              const found = tagLookup.get(`positive:${t.toLowerCase()}`) || tagLookup.get(t.toLowerCase())
              return {
                text: t,
                weight: found?.default_weight ?? 1.0,
                muted: false,
                label_zh: found?.label_zh,
                color_token: found?.color_token,
              }
            })
          if (!newChips.length) return prev
          return mode === 'prepend' ? [...newChips, ...prev] : [...prev, ...newChips]
        })
      }
      if (!silent) {
        onNotify(
          mode === 'prepend'
            ? `已将触发词插入正向提示词开头：${cleaned.join(', ')}`
            : `已追加 ${cleaned.length} 个推荐提示词`,
          'success',
        )
      }
    },
    [positiveRawOverride, tagLookup, onNotify],
  )

  const handleConfirmApplyLora = useCallback(
    (selection: LoraApplySelection) => {
      if (!applyConfirmTarget) return
      const { profile, loraIndex } = applyConfirmTarget
      const appliedParts: string[] = []

      if (selection.applyWeight && loraIndex !== undefined) {
        const w = profile.recommended_weight
        setLoras((prev) =>
          prev.map((x, idx) => (idx === loraIndex ? { ...x, strength_model: w, strength_clip: w } : x)),
        )
        appliedParts.push(`权重 ${w.toFixed(2)}`)
      }

      if (selection.applyTriggers && profile.trigger_words.length > 0) {
        injectPositiveTexts(profile.trigger_words, 'prepend', true)
        appliedParts.push(`触发词 (${profile.trigger_words.length})`)
      }

      if (selection.applyRecommendedTags && profile.recommended_tags.length > 0) {
        injectPositiveTexts(profile.recommended_tags, 'append', true)
        appliedParts.push(`推荐词 (${profile.recommended_tags.length})`)
      }

      if (selection.applySamplingParams && profile.recommended_params) {
        const rp = profile.recommended_params
        if (rp.steps !== undefined) setSteps(rp.steps)
        if (rp.cfg !== undefined) setCfg(rp.cfg)
        if (rp.sampler) setSampler(rp.sampler)
        if (rp.scheduler) setScheduler(rp.scheduler)
        if (rp.width !== undefined) setWidth(rp.width)
        if (rp.height !== undefined) setHeight(rp.height)
        if (rp.clip_type && (profile.model_arch === 'anima' || profile.model_arch === 'anima_turbo')) {
          setClipType(rp.clip_type)
        }
        appliedParts.push('采样参数')
      }

      setApplyConfirmTarget(null)
      if (appliedParts.length > 0) {
        onNotify(`已为「${profile.display_name}」应用：${appliedParts.join('、')}`, 'success')
      }
    },
    [applyConfirmTarget, injectPositiveTexts, onNotify],
  )

  const handleScanAllLoras = async () => {
    setScanningLoras(true)
    try {
      const res = await api.autoDetectLoraProfiles({ fetch_civitai: true, overwrite: false })
      const fresh = await api.getLoraProfiles()
      setLoraProfilesList(fresh)
      if (res.detected > 0) {
        const suffix = res.civitai_circuit_opened ? '（Civitai 连接受限，其余已自动走本地解析）' : ''
        onNotify(`已自动识别并入库 ${res.detected} 个新 LoRA 档案${suffix}`, 'success')
      } else {
        onNotify('本地 LoRA 档案均已最新（点卡片右上角铅笔可单独重新识别或编辑）', 'info')
      }
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setScanningLoras(false)
    }
  }

  const toggleLibraryTag = (tag: PromptTag) => {
    const key = tag.text.toLowerCase()
    const formatted =
      Math.abs(tag.default_weight - 1) >= 0.01 ? `(${tag.text}:${tag.default_weight})` : tag.text
    if (tag.polarity === 'negative') {
      if (negativeRawOverride !== null) {
        setNegativeRawOverride((prev) => {
          const cur = (prev || '').trim()
          const parsed = parseRawPromptToChips(cur, tagLookup, 'negative')
          if (parsed.some((c) => c.text.toLowerCase() === key)) {
            return composePromptString(parsed.filter((c) => c.text.toLowerCase() !== key))
          }
          return cur ? `${cur.replace(/,\s*$/, '')}, ${formatted}` : formatted
        })
        return
      }
      if (activeNegativeSet.has(key)) {
        setNegativeTags((prev) => prev.filter((c) => c.text.toLowerCase() !== key))
      } else {
        setNegativeTags((prev) => [
          ...prev,
          { text: tag.text, weight: tag.default_weight, muted: false, label_zh: tag.label_zh, color_token: tag.color_token },
        ])
      }
    } else {
      if (positiveRawOverride !== null) {
        setPositiveRawOverride((prev) => {
          const cur = (prev || '').trim()
          const parsed = parseRawPromptToChips(cur, tagLookup, 'positive')
          if (parsed.some((c) => c.text.toLowerCase() === key)) {
            return composePromptString(parsed.filter((c) => c.text.toLowerCase() !== key))
          }
          return cur ? `${cur.replace(/,\s*$/, '')}, ${formatted}` : formatted
        })
        return
      }
      if (activePositiveSet.has(key)) {
        setPositiveTags((prev) => prev.filter((c) => c.text.toLowerCase() !== key))
      } else {
        setPositiveTags((prev) => [
          ...prev,
          { text: tag.text, weight: tag.default_weight, muted: false, label_zh: tag.label_zh, color_token: tag.color_token },
        ])
      }
    }
  }

  const deleteLibraryTag = async (tag: PromptTag) => {
    try {
      await api.deleteTag(tag.id)
      const key = tag.text.toLowerCase()
      if (tag.polarity === 'negative') {
        setNegativeTags((prev) => prev.filter((c) => c.text.toLowerCase() !== key))
      } else {
        setPositiveTags((prev) => prev.filter((c) => c.text.toLowerCase() !== key))
      }
      onRefreshTags()
      onNotify(`已删除标签 "${tag.text}"`, 'info')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const saveQuickTagToLibrary = async (text: string, polarity: 'positive' | 'negative') => {
    const targetCat =
      categories.find((c) => (polarity === 'negative' ? c.slug === 'negative' : c.slug === 'quality')) ||
      categories[0]
    if (!targetCat) return
    try {
      await api.createTag({
        category_id: targetCat.id,
        text,
        label_zh: '',
        polarity,
        default_weight: 1.0,
        model_hint: modelArch.startsWith('anima') ? 'anima' : 'illustrious',
        notes: '从生图工作台快速收录',
        is_favorite: false,
      })
      onRefreshTags()
      onNotify(`已将 "${text}" 收录到「${targetCat.name}」`, 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const buildPayload = useCallback(() => {
    const rawPos =
      positiveRawOverride !== null
        ? [positiveRawOverride.trim(), naturalPrompt.trim()].filter(Boolean).join(', ')
        : null
    const rawNeg = negativeRawOverride !== null ? negativeRawOverride.trim() : null
    const activeCustomWf = modelArch === 'custom' ? workflows.find((w) => w.id === selectedWorkflowId) : undefined
    const effectiveBindings =
      modelArch === 'custom' ? { ...(activeCustomWf?.bindings || {}), ...workflowBindings } : {}
    const customUsesCheckpoint =
      modelArch === 'custom' &&
      (Boolean(effectiveBindings.checkpoint_node) ||
        (!effectiveBindings.unet_node && activeCustomWf?.model_arch === 'illustrious'))
    const hideSplitLoaders = modelArch === 'custom' && overrideWorkflowModel && customUsesCheckpoint
    const hideCheckpoint = modelArch === 'custom' && overrideWorkflowModel && !customUsesCheckpoint

    return {
      engine: engineMode,
      model_arch: modelArch,
      checkpoint: hideCheckpoint ? '' : checkpoint,
      unet_name: hideSplitLoaders ? '' : unetName,
      clip_name: hideSplitLoaders ? '' : clipName,
      clip_type: clipType,
      vae_name: hideSplitLoaders ? '' : vaeName,
      loras,
      positive_tags: positiveTags,
      natural_prompt: naturalPrompt,
      negative_tags: negativeTags,
      raw_positive_override: rawPos,
      raw_negative_override: rawNeg,
      steps,
      cfg,
      width: clampDim(width),
      height: clampDim(height),
      sampler,
      scheduler,
      denoise,
      seed: /^-?\d+$/.test(seed.trim()) ? seed.trim() : '-1',
      batch_size: batchSize,
      workflow_id: modelArch === 'custom' ? selectedWorkflowId : null,
      workflow_bindings: modelArch === 'custom' ? workflowBindings : null,
      override_workflow_model: modelArch === 'custom' ? overrideWorkflowModel : false,
      filename_prefix: 'Koma',
    }
  }, [
      engineMode,
      modelArch,
      checkpoint,
      unetName,
      clipName,
      clipType,
      vaeName,
      loras,
      positiveTags,
      naturalPrompt,
      negativeTags,
      positiveRawOverride,
      negativeRawOverride,
      steps,
      cfg,
      width,
      height,
      sampler,
      scheduler,
      denoise,
      seed,
      batchSize,
      workflows,
      selectedWorkflowId,
      workflowBindings,
      overrideWorkflowModel,
    ])

  const handleGenerate = useCallback(async () => {
    if (submitting) return
    if (modelArch === 'custom' && selectedWorkflowId == null) {
      onNotify('请先在「ComfyUI 工作流」面板中选择或导入一个工作流', 'error')
      return
    }
    const activeWf = modelArch === 'custom' ? workflows.find((w) => w.id === selectedWorkflowId) : undefined
    const effectiveBindings = { ...(activeWf?.bindings || {}), ...workflowBindings }
    const skipPosCheck =
      modelArch === 'custom' &&
      !effectiveBindings.positive_node &&
      !activeWf?.has_placeholders &&
      !activeWf?.workflow_json?.includes('{{positive}}')

    const compiled =
      positiveRawOverride !== null
        ? [positiveRawOverride.trim(), naturalPrompt.trim()].filter(Boolean).join(', ')
        : composePromptString(positiveTags, naturalPrompt)
    if (!compiled.trim() && !skipPosCheck) {
      onNotify('请先点选或输入至少一个正向提示词标签', 'error')
      return
    }
    setSubmitting(true)
    try {
      const job = await api.submitGeneration(buildPayload())
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)])
      onNotify(
        job.engine === 'comfyui'
          ? `任务已提交至 ComfyUI (${job.id})`
          : `正在使用 Sandbox 演示引擎生成 (${job.id})`,
        'info',
      )
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setSubmitting(false)
    }
  }, [
    submitting,
    modelArch,
    selectedWorkflowId,
    workflows,
    workflowBindings,
    positiveRawOverride,
    positiveTags,
    naturalPrompt,
    buildPayload,
    onNotify,
  ])

  // Keyboard shortcut Ctrl+Enter / Cmd+Enter ONLY when Studio tab is active and no modal is open
  useEffect(() => {
    if (!isActive || showPresetSave || workflowPreview !== null || editingLoraFile !== null || applyConfirmTarget !== null) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        handleGenerate()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isActive, showPresetSave, workflowPreview, editingLoraFile, applyConfirmTarget, handleGenerate])

  const handleSavePreset = async () => {
    if (!presetName.trim()) {
      onNotify('请输入预设名称', 'error')
      return
    }
    try {
      const posChipsToSave =
        positiveRawOverride !== null
          ? parseRawPromptToChips(positiveRawOverride, tagLookup, 'positive')
          : positiveTags
      const negChipsToSave =
        negativeRawOverride !== null
          ? parseRawPromptToChips(negativeRawOverride, tagLookup, 'negative')
          : negativeTags
      await api.createPreset({
        name: presetName.trim(),
        description: presetDesc.trim(),
        model_arch: modelArch,
        positive_tags: posChipsToSave,
        natural_prompt: naturalPrompt,
        negative_tags: negChipsToSave,
        params: { steps, cfg, width, height, sampler, scheduler, denoise, batch_size: batchSize },
      })
      setShowPresetSave(false)
      setPresetName('')
      setPresetDesc('')
      onRefreshTags()
      onNotify('提示词预设已保存', 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const handlePreviewWorkflow = async () => {
    try {
      const res = await api.previewWorkflow(buildPayload())
      setWorkflowPreview(res.workflow_json || JSON.stringify(res.workflow, null, 2))
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const activeJob =
    jobs.find((j) => j.status === 'running') ?? jobs.find((j) => j.status === 'queued')
  const latestCompletedJob = jobs.find((j) => j.status === 'completed' && j.artifacts && j.artifacts.length > 0)
  const latestImages = useMemo(
    () =>
      jobs
        .flatMap((j) => j.artifacts || [])
        .slice(0, 12),
    [jobs],
  )

  return (
    <div className="h-full grid grid-cols-1 lg:grid-cols-[300px_1fr_320px] xl:grid-cols-[320px_1fr_340px] gap-3 p-3 overflow-y-auto lg:overflow-hidden">
      {/* LEFT COLUMN: Quick Tag Palette, Saved Presets & ComfyUI Workflows */}
      <section className="flex flex-col min-h-[380px] lg:min-h-0 lg:h-full gap-2">
        <div
          className="grid grid-cols-3 p-1 rounded-lg border shrink-0"
          style={{ backgroundColor: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={() => setLeftTab('palette')}
            className="py-1.5 rounded text-xs font-medium transition-colors"
            style={{
              backgroundColor: leftTab === 'palette' ? 'var(--bg-surface)' : 'transparent',
              color: leftTab === 'palette' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            标签抽屉
          </button>
          <button
            type="button"
            onClick={() => setLeftTab('workflows')}
            className="py-1.5 rounded text-xs font-medium transition-colors"
            style={{
              backgroundColor: leftTab === 'workflows' ? 'var(--bg-surface)' : 'transparent',
              color: leftTab === 'workflows' ? 'var(--tok-purple)' : 'var(--text-muted)',
            }}
          >
            工作流 ({workflows.length})
          </button>
          <button
            type="button"
            onClick={() => setLeftTab('presets')}
            className="py-1.5 rounded text-xs font-medium transition-colors"
            style={{
              backgroundColor: leftTab === 'presets' ? 'var(--bg-surface)' : 'transparent',
              color: leftTab === 'presets' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            配方 ({presets.length})
          </button>
        </div>

        <div className="flex-1 min-h-0">
          {leftTab === 'palette' ? (
            <TagPalette
              categories={categories}
              tags={tags}
              activePositiveTexts={activePositiveSet}
              activeNegativeTexts={activeNegativeSet}
              onToggleTag={toggleLibraryTag}
              onDeleteTag={deleteLibraryTag}
              onOpenTagManager={onOpenTagManager}
            />
          ) : leftTab === 'workflows' ? (
            <div className="surface-card h-full flex flex-col overflow-hidden">
              <div
                className="px-3 py-2.5 border-b flex items-center justify-between"
                style={{ borderColor: 'var(--border)' }}
              >
                <span className="text-xs font-semibold flex items-center gap-1.5">
                  <FlowArrow size={14} style={{ color: 'var(--tok-purple)' }} />
                  <span>ComfyUI 工作流库</span>
                </span>
                <button
                  type="button"
                  onClick={() => selectArch('custom')}
                  className="text-[11px] font-medium hover:underline"
                  style={{ color: 'var(--tok-cyan)' }}
                >
                  导入 / 映射
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
                {workflows.map((wf) => {
                  const active = modelArch === 'custom' && selectedWorkflowId === wf.id
                  return (
                    <button
                      key={wf.id}
                      type="button"
                      onClick={() => {
                        handleSelectSavedWorkflow(wf)
                        onNotify(`已切换至 ComfyUI 工作流「${wf.name}」`, 'success')
                      }}
                      className="w-full p-2.5 rounded-lg border text-left transition-all space-y-1"
                      style={{
                        backgroundColor: active ? 'var(--bg-surface-hover)' : 'var(--bg-input)',
                        borderColor: active ? 'var(--tok-purple)' : 'var(--border-subtle)',
                        boxShadow: active ? '0 0 0 1px var(--tok-purple)' : undefined,
                      }}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="text-xs font-semibold line-clamp-1">{wf.name}</span>
                        <span className="tok-pill tok-purple px-1.5 py-0.2 rounded font-mono text-[10px] shrink-0">
                          {wf.node_count} 节点
                        </span>
                      </div>
                      {wf.description && (
                        <div className="text-[11px] line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                          {wf.description}
                        </div>
                      )}
                      <div className="flex items-center justify-between text-[10px] font-mono pt-0.5" style={{ color: 'var(--text-faint)' }}>
                        <span>{wf.is_builtin ? '标准模板' : '自定义导入'}</span>
                        <span>已运行 {wf.use_count} 次</span>
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            <div className="surface-card h-full flex flex-col overflow-hidden">
              <div
                className="px-3 py-2.5 border-b flex items-center justify-between"
                style={{ borderColor: 'var(--border)' }}
              >
                <span className="text-xs font-semibold">一键配方预设</span>
                <button
                  type="button"
                  onClick={() => setShowPresetSave(true)}
                  className="btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
                >
                  <FloppyDisk size={12} />
                  <span>存当前为配方</span>
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
                {presets.map((p) => (
                  <div
                    key={p.id}
                    className="p-2.5 rounded-lg border transition-colors"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => applyPreset(p)}
                        className="text-left flex-1 group"
                      >
                        <div className="text-xs font-semibold group-hover:underline" style={{ color: 'var(--text-primary)' }}>
                          {p.name}
                        </div>
                        <div className="text-[11px] mt-0.5 line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                          {p.description || '点击应用标签与采样参数'}
                        </div>
                      </button>
                      <span className="tok-pill tok-purple px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0">
                        {p.model_arch}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[10px] font-mono" style={{ color: 'var(--text-faint)' }}>
                      <span>
                        {p.positive_tags.length} 正向词 · {p.params.steps ?? 25}步 · CFG {p.params.cfg ?? 5}
                      </span>
                      <button
                        type="button"
                        onClick={() => applyPreset(p)}
                        className="font-sans font-medium"
                        style={{ color: 'var(--tok-green)' }}
                      >
                        载入
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* CENTER COLUMN: Architecture Picker, Prompt Composer, Live Preview Canvas */}
      <section className="flex flex-col min-h-0 gap-3 lg:overflow-y-auto pr-0.5">
        {/* Architecture Switcher */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
          {ARCH_OPTIONS.map((opt) => {
            const active = modelArch === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => selectArch(opt.id)}
                className="p-2.5 rounded-lg border text-left transition-all"
                style={{
                  backgroundColor: active ? 'var(--bg-surface)' : 'var(--bg-sidebar)',
                  borderColor: active ? 'var(--tok-green)' : 'var(--border)',
                  boxShadow: active ? '0 0 0 1px var(--tok-green)' : undefined,
                }}
                title={opt.desc}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold truncate">{opt.label}</span>
                  {opt.id === 'anima_turbo' && <Lightning size={13} style={{ color: 'var(--tok-yellow)' }} />}
                </div>
                <div className="text-[10px] font-mono mt-0.5 truncate" style={{ color: active ? 'var(--tok-green)' : 'var(--text-muted)' }}>
                  {opt.badge}
                </div>
              </button>
            )
          })}
        </div>

        {/* Positive Tag Composer */}
        <PromptRibbon
          title="正向提示词 · Booru 标签积木 (Positive)"
          polarity="positive"
          chips={positiveTags}
          onChange={setPositiveTags}
          rawOverride={positiveRawOverride}
          onRawOverrideChange={setPositiveRawOverride}
          tagLookup={tagLookup}
          placeholder="输入英文 Booru 标签按回车添加，或在左侧点击标签..."
          onCopy={() => onNotify('已复制正向提示词', 'success')}
          onSaveTagToLibrary={saveQuickTagToLibrary}
        />

        {/* Anima Natural Language Block (always available, highlighted for Anima) */}
        <div
          className="rounded-lg border p-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: modelArch.startsWith('anima') ? 'color-mix(in srgb, var(--tok-cyan) 55%, var(--border))' : 'var(--border)',
          }}
        >
          <div className="flex items-center justify-between mb-1.5">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--tok-cyan)' }} />
              <span className="text-xs font-semibold">自然语言场景描述（Anima 推荐）</span>
            </div>
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              会与上方标签自动拼接发送
            </span>
          </div>
          <textarea
            rows={modelArch.startsWith('anima') ? 3 : 2}
            value={naturalPrompt}
            onChange={(e) => setNaturalPrompt(e.target.value)}
            placeholder="例如：An anime girl with silver hair standing under glowing neon rain at night, cinematic backlighting and delicate reflections..."
            className="input-control w-full px-2.5 py-2 text-xs resize-y leading-relaxed"
          />
        </div>

        {/* Negative Tag Composer */}
        <PromptRibbon
          title="负向提示词 · 画面避坑 (Negative)"
          polarity="negative"
          chips={negativeTags}
          onChange={setNegativeTags}
          rawOverride={negativeRawOverride}
          onRawOverrideChange={setNegativeRawOverride}
          tagLookup={tagLookup}
          placeholder="输入排除词..."
          onCopy={() => onNotify('已复制负向提示词', 'success')}
          onSaveTagToLibrary={saveQuickTagToLibrary}
        />

        {/* ComfyUI Custom Workflow Manager Panel when custom arch selected */}
        {modelArch === 'custom' && (
          <ComfyWorkflowPanel
            workflows={workflows}
            selectedWorkflowId={selectedWorkflowId}
            bindingsOverride={workflowBindings}
            overrideModel={overrideWorkflowModel}
            loraProfiles={loraProfilesMap}
            onRequestApplyLora={(prof) => setApplyConfirmTarget({ profile: prof })}
            onInjectTriggers={(words) => injectPositiveTexts(words, 'prepend')}
            onInjectRecommended={(rec) => injectPositiveTexts(rec, 'append')}
            onEditLoraProfile={(fn) => setEditingLoraFile(fn)}
            onSelectWorkflow={handleSelectSavedWorkflow}
            onChangeBindings={setWorkflowBindings}
            onToggleOverrideModel={setOverrideWorkflowModel}
            onRefreshWorkflows={onRefreshWorkflows}
            onNotify={onNotify}
          />
        )}

        {/* Live Output Stage & Recent Filmstrip */}
        <div
          className={`surface-card p-3 flex flex-col gap-3 ${previewCollapsed ? 'shrink-0' : 'flex-1 min-h-[260px]'}`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={togglePreviewCollapsed}
                className="inline-flex items-center gap-1.5 text-xs font-semibold hover:opacity-80 focus:outline-none"
                title={previewCollapsed ? '展开实时预览与近期生成' : '折叠实时预览与近期生成'}
              >
                {previewCollapsed ? (
                  <CaretRight size={14} style={{ color: 'var(--text-muted)' }} />
                ) : (
                  <CaretDown size={14} style={{ color: 'var(--text-muted)' }} />
                )}
                <span>实时预览与近期生成</span>
              </button>
              {previewCollapsed && latestImages.length > 0 && (
                <span
                  className="px-1.5 py-0.2 rounded font-mono text-[11px]"
                  style={{ backgroundColor: 'var(--bg-input)', color: 'var(--text-muted)' }}
                >
                  {latestImages.length} 张
                </span>
              )}
              {activeJob && (
                <span
                  className="px-2 py-0.5 rounded font-mono text-[11px] inline-flex items-center gap-1.5"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--tok-orange) 18%, transparent)',
                    color: 'var(--tok-orange)',
                  }}
                >
                  <span>
                    {activeJob.status === 'queued'
                      ? '排队中...'
                      : `${activeJob.current_node ? `${activeJob.current_node} · ` : '采样中 '}${activeJob.current_step}/${activeJob.total_steps} (${Math.round(activeJob.progress * 100)}%)`}
                  </span>
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {activeJob && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.cancelJob(activeJob.id)
                      setJobs((prev) =>
                        prev.map((j) => (j.id === activeJob.id ? { ...j, status: 'cancelled' } : j)),
                      )
                      api.getJobs(16).then(setJobs).catch(() => {})
                      onRefreshSystem()
                      onNotify('已中止生成任务', 'info')
                    } catch (err) {
                      onNotify((err as Error).message, 'error')
                    }
                  }}
                  className="btn-danger px-2 py-1 text-[11px] inline-flex items-center gap-1"
                >
                  <StopCircle size={13} />
                  <span>中止</span>
                </button>
              )}
              <button
                type="button"
                onClick={handlePreviewWorkflow}
                className="btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
                title="查看本次参数生成的 ComfyUI API 节点图"
              >
                <Code size={13} />
                <span>工作流 JSON</span>
              </button>
              <button
                type="button"
                onClick={togglePreviewCollapsed}
                className="btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
                title={previewCollapsed ? '展开实时预览与近期生成' : '折叠实时预览与近期生成'}
              >
                {previewCollapsed ? <CaretRight size={12} /> : <CaretDown size={12} />}
                <span>{previewCollapsed ? '展开' : '折叠'}</span>
              </button>
            </div>
          </div>

          {/* Active Progress Bar */}
          {activeJob && (
            <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-input)' }}>
              <div
                className="h-full transition-all duration-200 rounded-full"
                style={{
                  width: `${Math.max(6, Math.round(activeJob.progress * 100))}%`,
                  backgroundColor: 'var(--tok-green)',
                }}
              />
            </div>
          )}

          {/* Featured Preview + Strip */}
          {!previewCollapsed &&
            (latestCompletedJob && latestCompletedJob.artifacts && latestCompletedJob.artifacts.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-3 items-start">
                <div
                  className="rounded-lg border overflow-hidden cursor-pointer group relative"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border)' }}
                  onClick={() => onOpenArtifact(latestCompletedJob.artifacts![0].id)}
                >
                  <img
                    src={latestCompletedJob.artifacts[0].thumb_url}
                    alt={latestCompletedJob.artifacts[0].file_name}
                    className="w-full h-56 object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                  />
                  <div
                    className="absolute bottom-0 inset-x-0 px-2 py-1.5 text-[10px] font-mono flex items-center justify-between"
                    style={{ backgroundColor: 'rgba(18, 19, 15, 0.78)', color: '#f8f8f2' }}
                  >
                    <span>Seed {latestCompletedJob.artifacts[0].seed || '--'}</span>
                    <span className="inline-flex items-center gap-1">
                      <Eye size={12} /> 详情
                    </span>
                  </div>
                </div>

                <div className="space-y-2 min-w-0">
                  <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    <span>最近生成记录（点击放大并查看元数据）</span>
                    <span className="font-mono">{latestImages.length} 张</span>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                    {latestImages.map((art) => (
                      <button
                        key={art.id}
                        type="button"
                        onClick={() => onOpenArtifact(art.id)}
                        className="rounded border overflow-hidden aspect-[3/4] group relative focus:outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                        title={`${art.file_name} | Seed: ${art.seed}`}
                      >
                        <img
                          src={art.thumb_url}
                          alt={art.file_name}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="flex-1 rounded-lg border border-dashed flex flex-col items-center justify-center text-center p-6 gap-2"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-input)' }}
              >
                <Sparkle size={26} weight="duotone" style={{ color: 'var(--tok-green)' }} />
                <div className="text-xs font-medium">配置好标签与参数后，点击右侧「立即生成」开始出图</div>
                <div className="text-[11px] max-w-md" style={{ color: 'var(--text-muted)' }}>
                  本地已运行 ComfyUI 时将自动调用 GPU 真实出图；未启动 ComfyUI 时默认走零显存 Sandbox 演示引擎，方便随时验证提示词与产物管理流程。
                </div>
              </div>
            ))}
        </div>
      </section>

      {/* RIGHT COLUMN: Model, LoRA & Beginner-Friendly Sampler Controls */}
      <aside className="surface-card flex flex-col lg:h-full overflow-hidden">
        <div
          className="px-3.5 py-2.5 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <span className="text-xs font-semibold">模型与采样参数</span>
          <div className="flex items-center gap-1.5">
            <select
              value={engineMode}
              onChange={(e) => setEngineMode(e.target.value as EngineMode)}
              className="input-control text-[11px] px-1.5 py-0.5 font-mono"
              title="选择执行引擎：Auto 自动优先本地 ComfyUI，离线时回退 Sandbox"
            >
              <option value="auto">引擎: 自动 (优先ComfyUI)</option>
              <option value="comfyui">引擎: 仅 ComfyUI</option>
              <option value="sandbox">引擎: Sandbox 演示</option>
            </select>
            <button
              type="button"
              onClick={loadResourcesAndJobs}
              className="btn-secondary p-1"
              title="刷新本地模型与采样器列表"
            >
              <ArrowsClockwise size={13} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
          {/* Model Files (also shown in custom workflow mode when user enabled model override) */}
          {(modelArch !== 'custom' || overrideWorkflowModel) && (() => {
            const activeCustomWf = modelArch === 'custom' ? workflows.find((w) => w.id === selectedWorkflowId) : undefined
            const effectiveBindings =
              modelArch === 'custom' ? { ...(activeCustomWf?.bindings || {}), ...workflowBindings } : {}
            const useCheckpointUi =
              modelArch === 'illustrious' ||
              (modelArch === 'custom' &&
                (Boolean(effectiveBindings.checkpoint_node) ||
                  (!effectiveBindings.unet_node && activeCustomWf?.model_arch === 'illustrious')))
            return (
            <div className="space-y-2.5">
              {useCheckpointUi ? (
                <div>
                  <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                    底模 Checkpoint (.safetensors)
                  </label>
                  <select
                    value={checkpoint}
                    onChange={(e) => setCheckpoint(e.target.value)}
                    className="input-control w-full px-2.5 py-1.5 text-xs font-mono"
                  >
                    {mergeSelectOptions(resources?.resources.checkpoints, checkpoint).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                      Anima 扩散模型 (UNET / Diffusion Model)
                    </label>
                    <select
                      value={unetName}
                      onChange={(e) => setUnetName(e.target.value)}
                      className="input-control w-full px-2.5 py-1.5 text-xs font-mono"
                    >
                      {mergeSelectOptions(resources?.resources.unets, unetName).map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-[minmax(0,1fr)_108px] gap-2">
                    <div className="min-w-0">
                      <label className="block text-[11px] font-medium mb-1 truncate" style={{ color: 'var(--text-secondary)' }}>
                        文本编码器 (Qwen)
                      </label>
                      <select
                        value={clipName}
                        onChange={(e) => setClipName(e.target.value)}
                        title={clipName}
                        className="input-control w-full min-w-0 px-2 py-1.5 text-[11px] font-mono truncate"
                      >
                        {mergeSelectOptions(resources?.resources.clips, clipName).map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="min-w-0">
                      <label className="block text-[11px] font-medium mb-1 truncate" style={{ color: 'var(--text-secondary)' }}>
                        CLIP 类型
                      </label>
                      <select
                        value={clipType}
                        onChange={(e) => setClipType(e.target.value)}
                        className="input-control w-full min-w-0 px-2 py-1.5 text-[11px] font-mono truncate"
                      >
                        {mergeSelectOptions(resources?.resources.clip_types, clipType).map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                      VAE 解码器
                    </label>
                    <select
                      value={vaeName}
                      onChange={(e) => setVaeName(e.target.value)}
                      className="input-control w-full px-2.5 py-1.5 text-xs font-mono"
                    >
                      {mergeSelectOptions(resources?.resources.vaes, vaeName).map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              {/* LoRA Stack (built-in pipelines only; custom workflows manage their own LoRA nodes) */}
              {modelArch !== 'custom' && (
              <div className="pt-1 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    挂载 LoRA ({loras.length})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleScanAllLoras}
                      disabled={scanningLoras}
                      className="text-[11px] inline-flex items-center gap-0.5 opacity-85 hover:opacity-100"
                      style={{ color: 'var(--tok-cyan)' }}
                      title="自动扫描本地 models/loras 新增文件，识别架构与触发词"
                    >
                      <MagicWand size={11} />
                      <span>{scanningLoras ? '识别中...' : '自动识别'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const avail = resources?.resources.loras || []
                        const preferred =
                          avail.find((n) => {
                            const prof = loraProfilesMap.get(normalizeLoraKey(n))
                            if (!prof) return false
                            if (modelArch === 'anima' || modelArch === 'anima_turbo') return prof.model_arch === 'anima'
                            return prof.model_arch === 'illustrious'
                          }) ||
                          avail[0] ||
                          'character_style.safetensors'
                        const prof = loraProfilesMap.get(normalizeLoraKey(preferred))
                        const rw = prof?.recommended_weight ?? 0.8
                        setLoras((prev) => [...prev, { name: preferred, strength_model: rw, strength_clip: rw, enabled: true }])
                      }}
                      className="text-[11px] inline-flex items-center gap-0.5 font-medium"
                      style={{ color: 'var(--tok-purple)' }}
                    >
                      <Plus size={12} /> 添加 LoRA
                    </button>
                  </div>
                </div>
                {loras.map((lora, i) => {
                  const normKey = normalizeLoraKey(lora.name)
                  const prof = loraProfilesMap.get(normKey)
                  return (
                  <div
                    key={i}
                    className="p-2 rounded border space-y-1.5"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={lora.enabled}
                        onChange={(e) =>
                          setLoras((prev) => prev.map((x, idx) => (idx === i ? { ...x, enabled: e.target.checked } : x)))
                        }
                      />
                      <select
                        value={lora.name}
                        onChange={(e) => {
                          const nextName = e.target.value
                          const nextProf = loraProfilesMap.get(normalizeLoraKey(nextName))
                          const rw = nextProf?.recommended_weight
                          setLoras((prev) =>
                            prev.map((x, idx) =>
                              idx === i
                                ? {
                                    ...x,
                                    name: nextName,
                                    strength_model: rw ?? x.strength_model,
                                    strength_clip: rw ?? x.strength_clip,
                                  }
                                : x,
                            ),
                          )
                        }}
                        className="input-control flex-1 px-1.5 py-1 text-[11px] font-mono min-w-0"
                      >
                        {mergeSelectOptions(resources?.resources.loras, lora.name).map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => setLoras((prev) => prev.filter((_, idx) => idx !== i))}
                        className="p-1 opacity-70 hover:opacity-100"
                      >
                        <Trash size={12} style={{ color: 'var(--tok-red)' }} />
                      </button>
                    </div>
                    <div className="flex items-center gap-2 text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                      <span>权重</span>
                      <input
                        type="range"
                        min={-1}
                        max={2}
                        step={0.05}
                        value={lora.strength_model}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          setLoras((prev) =>
                            prev.map((x, idx) => (idx === i ? { ...x, strength_model: v, strength_clip: v } : x)),
                          )
                        }}
                        className="flex-1 accent-[var(--tok-purple)]"
                      />
                      <span className="w-8 text-right">{lora.strength_model.toFixed(2)}</span>
                    </div>
                    <LoraInfoCard
                      fileName={normKey}
                      profile={prof}
                      currentArch={modelArch}
                      currentWeight={lora.strength_model}
                      onApplyWeight={(w) =>
                        setLoras((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, strength_model: w, strength_clip: w } : x)),
                        )
                      }
                      onRequestApplyAll={(p) => setApplyConfirmTarget({ profile: p, loraIndex: i })}
                      onInjectTriggers={(words) => injectPositiveTexts(words, 'prepend')}
                      onInjectRecommended={(rec) => injectPositiveTexts(rec, 'append')}
                      onEdit={(fn) => setEditingLoraFile(fn)}
                      compact
                    />
                  </div>
                  )
                })}
              </div>
              )}
            </div>
            )
          })()}

          {/* Resolution Presets */}
          <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium flex items-center gap-1" style={{ color: 'var(--text-secondary)' }}>
                画布分辨率 (Width × Height)
                <ParameterTooltip
                  title="分辨率"
                  body="Illustrious 和 Anima 均以 1024×1024 总像素为基准训练，过高容易爆显存或画面重影。"
                  tip="推荐：竖图 832×1216 | 方图 1024×1024 | 横图 1216×832"
                />
              </span>
              <button
                type="button"
                onClick={() => {
                  setWidth(height)
                  setHeight(width)
                }}
                className="text-[11px]"
                style={{ color: 'var(--tok-cyan)' }}
              >
                横竖互换
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {RESOLUTION_PRESETS.map((r) => {
                const active = width === r.w && height === r.h
                return (
                  <button
                    key={r.label}
                    type="button"
                    onClick={() => {
                      setWidth(r.w)
                      setHeight(r.h)
                    }}
                    className="px-2 py-1 rounded text-[11px] font-mono border transition-colors"
                    style={{
                      backgroundColor: active ? 'color-mix(in srgb, var(--tok-cyan) 16%, transparent)' : 'var(--bg-input)',
                      borderColor: active ? 'var(--tok-cyan)' : 'var(--border-subtle)',
                      color: active ? 'var(--tok-cyan)' : 'var(--text-muted)',
                    }}
                  >
                    {r.label}
                  </button>
                )
              })}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step={64}
                min={256}
                max={2048}
                value={width}
                onChange={(e) => setWidth(Number(e.target.value) || 832)}
                className="input-control px-2.5 py-1 text-xs font-mono"
                aria-label="宽度"
              />
              <input
                type="number"
                step={64}
                min={256}
                max={2048}
                value={height}
                onChange={(e) => setHeight(Number(e.target.value) || 1216)}
                className="input-control px-2.5 py-1 text-xs font-mono"
                aria-label="高度"
              />
            </div>
          </div>

          {/* Steps & CFG */}
          <div className="space-y-3 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <div>
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="flex items-center gap-1 font-medium" style={{ color: 'var(--text-secondary)' }}>
                  采样步数 (Steps)
                  <ParameterTooltip
                    title="步数 Steps（画师一共画几遍）"
                    body="迭代去噪次数。太低像半成品；过高耗时变长且收益极小。"
                    tip="普通模型 20~30 步 | Turbo 加速模型 4~8 步"
                  />
                </span>
                <span className="font-mono font-semibold" style={{ color: 'var(--tok-green)' }}>
                  {steps}
                </span>
              </div>
              <input
                type="range"
                min={4}
                max={60}
                step={1}
                value={steps}
                onChange={(e) => setSteps(Number(e.target.value))}
                className="w-full accent-[var(--tok-green)]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="flex items-center gap-1 font-medium" style={{ color: 'var(--text-secondary)' }}>
                  引导系数 (CFG)
                  <ParameterTooltip
                    title="CFG（画师有多听话）"
                    body="控制 AI 严格遵守提示词的程度。太低会放飞自我；超过 10 画面容易发焦、线条油腻。"
                    tip="Illustrious: 5~7 | Anima: 4~6 | Turbo: 1~2"
                  />
                </span>
                <span
                  className="font-mono font-semibold"
                  style={{ color: cfg > 10 ? 'var(--tok-orange)' : 'var(--tok-cyan)' }}
                >
                  {cfg.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={15}
                step={0.5}
                value={cfg}
                onChange={(e) => setCfg(Number(e.target.value))}
                className="w-full accent-[var(--tok-cyan)]"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0">
                <label className="flex items-center gap-1 text-[11px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  采样器
                  <ParameterTooltip
                    title="Sampler & Scheduler"
                    body="决定每一步去噪的笔法与节奏。直接沿用模型作者推荐组合即可。"
                    tip="Illustrious 常用 euler_ancestral + normal"
                  />
                </label>
                <select
                  value={sampler}
                  onChange={(e) => setSampler(e.target.value)}
                  className="input-control w-full min-w-0 px-2 py-1.5 text-[11px] font-mono truncate"
                >
                  {mergeSelectOptions(resources?.resources.samplers, sampler).map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  调度器
                </label>
                <select
                  value={scheduler}
                  onChange={(e) => setScheduler(e.target.value)}
                  className="input-control w-full min-w-0 px-2 py-1.5 text-[11px] font-mono truncate"
                >
                  {mergeSelectOptions(resources?.resources.schedulers, scheduler).map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Seed & Batch */}
            <div className="grid grid-cols-[1fr_76px] gap-2">
              <div>
                <label className="flex items-center gap-1 text-[11px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  种子 Seed (-1 随机)
                  <ParameterTooltip
                    title="种子 Seed（抽卡编号）"
                    body="-1 表示每次随机抽卡；填固定数字可在几乎不变构图的情况下微调单个标签。"
                  />
                </label>
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    inputMode="numeric"
                    value={seed}
                    onChange={(e) => {
                      const v = e.target.value.trim()
                      if (/^-?\d*$/.test(v)) setSeed(v)
                    }}
                    onBlur={() => {
                      if (!/^-?\d+$/.test(seed.trim())) setSeed('-1')
                    }}
                    className="input-control w-full px-2 py-1 text-xs font-mono"
                    title="支持 ComfyUI 完整 64 位整数种子，-1 表示随机"
                  />
                  <button
                    type="button"
                    onClick={() => setSeed('-1')}
                    className="btn-secondary p-1.5"
                    title="设为随机 (-1)"
                  >
                    <DiceFive size={14} />
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                  批量张数
                </label>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={batchSize}
                  onChange={(e) => setBatchSize(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
                  className="input-control w-full px-2 py-1 text-xs font-mono"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Sticky Generate Footer */}
        <div
          className="p-3 border-t space-y-2 shrink-0"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-sidebar)' }}
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={submitting}
              onClick={handleGenerate}
              className="btn-primary flex-1 py-2.5 px-4 text-sm flex items-center justify-center gap-2"
            >
              <Sparkle size={17} weight="fill" />
              <span>{submitting ? '提交中...' : '立即生成'}</span>
              <span className="font-mono text-[10px] opacity-75 hidden sm:inline">Ctrl+Enter</span>
            </button>
            <button
              type="button"
              onClick={() => setShowPresetSave(true)}
              className="btn-secondary p-2.5"
              title="将当前标签和参数保存为配方预设"
            >
              <BookmarkSimple size={17} />
            </button>
          </div>
        </div>
      </aside>

      {/* Save Preset Modal */}
      {showPresetSave && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={() => setShowPresetSave(false)}
        >
          <div
            className="surface-card w-full max-w-md p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">保存当前配置为配方预设</span>
              <button type="button" onClick={() => setShowPresetSave(false)} className="btn-secondary p-1">
                <X size={14} />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">配方名称</label>
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="例如：Illustrious · 银发夕阳校园"
                className="input-control w-full px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">简介备注</label>
              <textarea
                rows={2}
                value={presetDesc}
                onChange={(e) => setPresetDesc(e.target.value)}
                placeholder="记录适用的底模、LoRA 或画面特点..."
                className="input-control w-full px-3 py-1.5 text-xs resize-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setShowPresetSave(false)} className="btn-secondary px-3 py-1.5 text-xs">
                取消
              </button>
              <button type="button" onClick={handleSavePreset} className="btn-primary px-4 py-1.5 text-xs">
                保存配方
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Workflow JSON Preview Modal */}
      {workflowPreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={() => setWorkflowPreview(null)}
        >
          <div
            className="surface-card w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
              <span className="text-sm font-semibold">即将提交至 ComfyUI 的 API 工作流节点图</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(workflowPreview).catch(() => {})
                    onNotify('已复制工作流 JSON', 'success')
                  }}
                  className="btn-secondary px-2.5 py-1 text-xs"
                >
                  复制 JSON
                </button>
                <button type="button" onClick={() => setWorkflowPreview(null)} className="btn-secondary p-1">
                  <X size={15} />
                </button>
              </div>
            </div>
            <pre
              className="flex-1 overflow-auto p-4 font-mono text-[11px] leading-relaxed m-0"
              style={{ backgroundColor: 'var(--bg-input)', color: 'var(--text-secondary)' }}
            >
              {workflowPreview}
            </pre>
          </div>
        </div>
      )}
      {/* LoRA Profile Editor Modal */}
      {editingLoraFile && (
        <LoraProfileModal
          fileName={editingLoraFile}
          initial={loraProfilesMap.get(normalizeLoraKey(editingLoraFile))}
          onClose={() => setEditingLoraFile(null)}
          onSaved={(saved) => {
            const savedKey = normalizeLoraKey(saved.file_name)
            setLoraProfilesList((prev) => [
              saved,
              ...prev.filter((p) => normalizeLoraKey(p.file_name) !== savedKey),
            ])
          }}
          onNotify={onNotify}
        />
      )}

      {/* LoRA One-Click Apply Recommended Params Confirmation Modal */}
      {applyConfirmTarget && (
        <LoraApplyConfirmModal
          profile={applyConfirmTarget.profile}
          canSetWeight={applyConfirmTarget.loraIndex !== undefined}
          currentParams={{
            steps,
            cfg,
            sampler,
            scheduler,
            width,
            height,
            clipType,
            loraWeight:
              applyConfirmTarget.loraIndex !== undefined
                ? loras[applyConfirmTarget.loraIndex]?.strength_model
                : undefined,
          }}
          existingPositiveLower={activePositiveSet}
          onCancel={() => setApplyConfirmTarget(null)}
          onConfirm={handleConfirmApplyLora}
        />
      )}
    </div>
  )
}
