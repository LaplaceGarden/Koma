import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, parseRawPromptToChips } from './api/client'
import { LightboxModal } from './components/LightboxModal'
import { TopBar } from './components/TopBar'
import { usePreferences } from './hooks/usePreferences'
import { useToast } from './hooks/useToast'
import { ArtifactsPage } from './pages/ArtifactsPage'
import { GuidePage } from './pages/GuidePage'
import { SettingsPage } from './pages/SettingsPage'
import { StudioPage } from './pages/StudioPage'
import { SystemPage } from './pages/SystemPage'
import { TagsPage } from './pages/TagsPage'
import type {
  ActiveTab,
  Album,
  Artifact,
  ComfyWorkflow,
  ModelArch,
  PromptPreset,
  PromptTag,
  StudioDraftPayload,
  SystemStatus,
  TagCategory,
} from './types'

export default function App() {
  const { prefs, updatePrefs, toggleDarkLight, resetPrefs, themeMeta, isDark } = usePreferences()
  const { toasts, push, dismiss } = useToast()

  const [activeTab, setActiveTab] = useState<ActiveTab>('studio')
  const [categories, setCategories] = useState<TagCategory[]>([])
  const [tags, setTags] = useState<PromptTag[]>([])
  const [presets, setPresets] = useState<PromptPreset[]>([])
  const [workflows, setWorkflows] = useState<ComfyWorkflow[]>([])
  const [albums, setAlbums] = useState<Album[]>([])
  const [status, setStatus] = useState<SystemStatus | null>(null)
  const [freeingVram, setFreeingVram] = useState(false)
  const [startingComfy, setStartingComfy] = useState(false)
  const [stoppingComfy, setStoppingComfy] = useState(false)
  const awaitingComfyReadyRef = useRef(false)

  // Cross-tab bridges
  const [studioDraft, setStudioDraft] = useState<StudioDraftPayload | null>(null)
  const [galleryRefreshSignal, setGalleryRefreshSignal] = useState(0)
  const [resourcesRefreshSignal, setResourcesRefreshSignal] = useState(0)
  const [lastUpdatedArtifact, setLastUpdatedArtifact] = useState<Artifact | null>(null)

  // Shared Lightbox state
  const [lightboxId, setLightboxId] = useState<number | null>(null)
  const [lightboxList, setLightboxList] = useState<Artifact[]>([])
  const [lightboxSlideshow, setLightboxSlideshow] = useState(false)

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

  const loadTagData = useCallback(async () => {
    try {
      const [cats, tagList, presetList, albumList] = await Promise.all([
        api.getCategories(),
        api.getTags({ sort: 'popular' }),
        api.getPresets(),
        api.getAlbums(),
      ])
      setCategories(cats)
      setTags(tagList)
      setPresets(presetList)
      setAlbums(albumList)
    } catch {
      // ignore transient startup
    }
  }, [])

  const loadWorkflows = useCallback(async () => {
    try {
      const wfs = await api.getWorkflows()
      setWorkflows(wfs)
    } catch {
      // ignore
    }
  }, [])

  const loadStatus = useCallback(async () => {
    try {
      const st = await api.getSystemStatus()
      setStatus(st)
      if (awaitingComfyReadyRef.current) {
        if (st.comfyui.connected) {
          awaitingComfyReadyRef.current = false
          setStartingComfy(false)
          setResourcesRefreshSignal((n) => n + 1)
          push('ComfyUI 后台已就绪，已自动切换至 GPU 推理模式', 'success')
        } else if (!st.comfyui.starting && st.comfyui.last_error) {
          awaitingComfyReadyRef.current = false
          setStartingComfy(false)
          push(st.comfyui.last_error, 'error')
        }
      }
    } catch {
      // ignore
    }
  }, [push])

  useEffect(() => {
    loadTagData()
    loadWorkflows()
    loadStatus()
    const timer = window.setInterval(() => {
      if (!document.hidden) loadStatus()
    }, 12000)
    return () => window.clearInterval(timer)
  }, [loadTagData, loadWorkflows, loadStatus])

  // Poll faster (every 2s) while ComfyUI background process is booting up
  const isComfyBooting = startingComfy || Boolean(status?.comfyui.starting)
  useEffect(() => {
    if (!isComfyBooting) return
    const fastTimer = window.setInterval(() => {
      loadStatus()
    }, 2000)
    return () => window.clearInterval(fastTimer)
  }, [isComfyBooting, loadStatus])

  const handleRefreshSystemAndGallery = useCallback(() => {
    loadStatus()
    setGalleryRefreshSignal((n) => n + 1)
  }, [loadStatus])

  const handleFreeVram = async () => {
    setFreeingVram(true)
    try {
      await api.freeComfyVram()
      push('已通知 ComfyUI 卸载模型缓存并释放显存', 'success')
      loadStatus()
    } catch (err) {
      push((err as Error).message, 'error')
    } finally {
      setFreeingVram(false)
    }
  }

  const handleStartComfy = async () => {
    setStartingComfy(true)
    try {
      const res = await api.startComfyUi()
      if (res.already_running) {
        setStartingComfy(false)
        awaitingComfyReadyRef.current = false
        push('ComfyUI 已经在运行中', 'info')
        loadStatus()
        setResourcesRefreshSignal((n) => n + 1)
      } else {
        awaitingComfyReadyRef.current = true
        push(res.message || '已在后台启动 ComfyUI，正在等待服务就绪…', 'info')
        loadStatus()
      }
    } catch (err) {
      setStartingComfy(false)
      awaitingComfyReadyRef.current = false
      push((err as Error).message, 'error')
    }
  }

  const handleStopComfy = async () => {
    setStoppingComfy(true)
    try {
      const res = await api.stopComfyUi()
      awaitingComfyReadyRef.current = false
      setStartingComfy(false)
      push(res.message || '已停止 ComfyUI 后台进程', 'info')
      loadStatus()
    } catch (err) {
      push((err as Error).message, 'error')
    } finally {
      setStoppingComfy(false)
    }
  }

  const handleReuseArtifactInStudio = (art: Artifact) => {
    let posText = (art.prompt || '').trim()
    const natText = (art.natural_prompt || '').trim()
    if (natText && posText.endsWith(natText)) {
      posText = posText.slice(0, posText.length - natText.length).replace(/[,\s]+$/, '')
    }
    const posChips = parseRawPromptToChips(posText, tagLookup, 'positive')
    const negChips = parseRawPromptToChips(art.negative_prompt || '', tagLookup, 'negative')
    const arch: ModelArch =
      art.model_arch === 'anima_turbo'
        ? 'anima_turbo'
        : art.model_arch === 'anima'
          ? 'anima'
          : 'illustrious'

    setStudioDraft({
      mode: 'replace',
      model_arch: arch,
      model_name: art.model_name || undefined,
      positive_tags: posChips,
      natural_prompt: natText,
      negative_tags: negChips,
      steps: art.steps ?? undefined,
      cfg: art.cfg ?? undefined,
      width: art.width > 0 ? art.width : undefined,
      height: art.height > 0 ? art.height : undefined,
      sampler: art.sampler || undefined,
      scheduler: art.scheduler || undefined,
      // Studio is Text-to-Image (EmptyLatentImage); always use denoise=1.0 so bypassed/I2I denoise<1 never washes out T2I
      denoise: 1.0,
      seed: art.seed && /^-?\d+$/.test(art.seed.trim()) ? art.seed.trim() : '-1',
      loras: art.loras?.length
        ? art.loras.map((l) => ({
            name: l.name,
            strength_model: l.strength_model ?? 0.8,
            strength_clip: l.strength_clip ?? 0.8,
            enabled: true,
          }))
        : [],
    })
    setActiveTab('studio')
    push('已将产物提示词与采样参数复用到生图工作台', 'success')
  }

  const handleSendTagsToStudio = (selectedTags: PromptTag[]) => {
    const pos = selectedTags
      .filter((t) => t.polarity === 'positive')
      .map((t) => ({
        text: t.text,
        weight: t.default_weight,
        muted: false,
        label_zh: t.label_zh,
        color_token: t.color_token,
      }))
    const neg = selectedTags
      .filter((t) => t.polarity === 'negative')
      .map((t) => ({
        text: t.text,
        weight: t.default_weight,
        muted: false,
        label_zh: t.label_zh,
        color_token: t.color_token,
      }))

    setStudioDraft({
      mode: 'append',
      positive_tags: pos.length ? pos : undefined,
      negative_tags: neg.length ? neg : undefined,
    })
    setActiveTab('studio')
    push(`已追加 ${selectedTags.length} 个标签到生图工作台`, 'success')
  }

  const handleApplyPresetToStudio = (preset: PromptPreset) => {
    setStudioDraft({
      mode: 'replace',
      model_arch: preset.model_arch,
      positive_tags: preset.positive_tags,
      natural_prompt: preset.natural_prompt,
      negative_tags: preset.negative_tags,
      steps: preset.params.steps,
      cfg: preset.params.cfg,
      width: preset.params.width,
      height: preset.params.height,
      sampler: preset.params.sampler,
      scheduler: preset.params.scheduler,
      denoise: preset.params.denoise,
      batch_size: preset.params.batch_size,
    })
    setActiveTab('studio')
    push(`已载入配方「${preset.name}」`, 'success')
  }

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        isDark={isDark}
        themeLabel={themeMeta.name}
        onToggleTheme={toggleDarkLight}
        status={status}
        freeingVram={freeingVram}
        onFreeVram={handleFreeVram}
        startingComfy={startingComfy}
        stoppingComfy={stoppingComfy}
        onStartComfy={handleStartComfy}
        onStopComfy={handleStopComfy}
      />

      <main className="flex-1 min-h-0 overflow-hidden">
        <div className={activeTab === 'studio' ? 'h-full' : 'hidden'}>
          <StudioPage
            isActive={activeTab === 'studio' && lightboxId === null}
            resourcesRefreshSignal={resourcesRefreshSignal}
            categories={categories}
            tags={tags}
            presets={presets}
            workflows={workflows}
            incomingDraft={studioDraft}
            onConsumeDraft={() => setStudioDraft(null)}
            onOpenTagManager={() => setActiveTab('tags')}
            onOpenArtifact={(id) => {
              setLightboxList([])
              setLightboxId(id)
            }}
            onRefreshTags={loadTagData}
            onRefreshWorkflows={loadWorkflows}
            onRefreshSystem={handleRefreshSystemAndGallery}
            onNotify={push}
          />
        </div>

        {activeTab === 'tags' && (
          <TagsPage
            categories={categories}
            tags={tags}
            presets={presets}
            onRefresh={() => {
              loadTagData()
              loadStatus()
            }}
            onSendTagsToStudio={handleSendTagsToStudio}
            onApplyPresetToStudio={handleApplyPresetToStudio}
            onNotify={push}
          />
        )}

        {activeTab === 'artifacts' && (
          <ArtifactsPage
            albums={albums}
            updatedArtifact={lastUpdatedArtifact}
            onRefreshAlbums={loadTagData}
            onOpenLightbox={(art, list, opts) => {
              setLightboxList(list)
              setLightboxSlideshow(Boolean(opts?.slideshow))
              setLightboxId(art.id)
            }}
            onReuseInStudio={handleReuseArtifactInStudio}
            onRefreshSystem={loadStatus}
            onNotify={push}
            refreshSignal={galleryRefreshSignal}
          />
        )}

        {activeTab === 'system' && (
          <SystemPage
            status={status}
            onRefreshStatus={loadStatus}
            onSettingsSaved={() => {
              setResourcesRefreshSignal((n) => n + 1)
              setGalleryRefreshSignal((n) => n + 1)
            }}
            onFreeVram={handleFreeVram}
            freeingVram={freeingVram}
            startingComfy={startingComfy}
            stoppingComfy={stoppingComfy}
            onStartComfy={handleStartComfy}
            onStopComfy={handleStopComfy}
            onNotify={push}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsPage
            prefs={prefs}
            onUpdatePrefs={updatePrefs}
            onResetPrefs={resetPrefs}
            onJumpTab={setActiveTab}
            onNotify={push}
          />
        )}

        {activeTab === 'guide' && <GuidePage onJumpTab={setActiveTab} />}
      </main>

      {/* Global Artifact Inspector Lightbox */}
      <LightboxModal
        artifactId={lightboxId}
        artifacts={lightboxList}
        albums={albums}
        categories={categories}
        initialSlideshow={lightboxSlideshow}
        onClose={() => {
          setLightboxId(null)
          setLightboxSlideshow(false)
        }}
        onNavigate={(id) => setLightboxId(id)}
        onUpdated={(art) => {
          setLastUpdatedArtifact(art)
          setLightboxList((prev) => prev.map((x) => (x.id === art.id ? { ...x, ...art } : x)))
          loadTagData()
        }}
        onDeleted={(deletedId) => {
          setLightboxList((prev) => prev.filter((x) => x.id !== deletedId))
          setGalleryRefreshSignal((n) => n + 1)
          setResourcesRefreshSignal((n) => n + 1)
          loadStatus()
        }}
        onReuseInStudio={handleReuseArtifactInStudio}
        onWorkflowExtracted={loadWorkflows}
        onTagsExtracted={() => {
          loadTagData()
          loadStatus()
        }}
        onNotify={push}
      />

      {/* Lightweight Toast Stack (below TopBar) */}
      {toasts.length > 0 && (
        <div className="fixed top-16 right-4 z-[60] flex flex-col gap-2 max-w-sm pointer-events-none">
          {toasts.map((t) => (
            <div
              key={t.id}
              onClick={() => dismiss(t.id)}
              className="pointer-events-auto cursor-pointer px-3.5 py-2.5 rounded-lg border text-xs font-medium flex items-center gap-2"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor:
                  t.kind === 'error'
                    ? 'var(--tok-red)'
                    : t.kind === 'success'
                      ? 'var(--tok-green)'
                      : 'var(--tok-cyan)',
                color: 'var(--text-primary)',
                boxShadow: 'var(--shadow-md)',
              }}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{
                  backgroundColor:
                    t.kind === 'error'
                      ? 'var(--tok-red)'
                      : t.kind === 'success'
                        ? 'var(--tok-green)'
                        : 'var(--tok-cyan)',
                }}
              />
              <span>{t.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
