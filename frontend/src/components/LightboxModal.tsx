import {
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowRight,
  ArrowsIn,
  ArrowsOut,
  ArrowSquareOut,
  Check,
  Code,
  Copy,
  DownloadSimple,
  FlowArrow,
  FolderOpen,
  Heart,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Pause,
  Play,
  SidebarSimple,
  Sparkle,
  Star,
  Tag,
  Trash,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, formatBytes } from '../api/client'
import type { Album, Artifact, TagCategory } from '../types'

interface LightboxModalProps {
  artifactId: number | null
  artifacts: Artifact[]
  albums: Album[]
  categories: TagCategory[]
  initialSlideshow?: boolean
  onClose: () => void
  onNavigate: (nextId: number) => void
  onUpdated: (art: Artifact) => void
  onDeleted: (id: number) => void
  onReuseInStudio: (art: Artifact) => void
  onWorkflowExtracted?: () => void
  onTagsExtracted?: () => void
  onNotify: (msg: string, kind?: 'success' | 'info' | 'error') => void
}

const SLIDESHOW_INTERVALS = [2, 3, 5, 8] as const

export function LightboxModal({
  artifactId,
  artifacts,
  albums,
  categories,
  initialSlideshow = false,
  onClose,
  onNavigate,
  onUpdated,
  onDeleted,
  onReuseInStudio,
  onWorkflowExtracted,
  onTagsExtracted,
  onNotify,
}: LightboxModalProps) {
  const [detail, setDetail] = useState<Artifact | null>(null)
  const [loading, setLoading] = useState(false)
  const [zoomed, setZoomed] = useState(false)
  const [immersive, setImmersive] = useState(false)
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [intervalSec, setIntervalSec] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('koma.slideshow.intervalSec'))
      if (saved && SLIDESHOW_INTERVALS.includes(saved as (typeof SLIDESHOW_INTERVALS)[number])) return saved
    } catch {
      // ignore
    }
    return 3
  })
  const [showRaw, setShowRaw] = useState(false)
  const [notesDraft, setNotesDraft] = useState('')
  const [customTagsDraft, setCustomTagsDraft] = useState('')
  const [extractCatId, setExtractCatId] = useState<number>(categories[0]?.id ?? 1)
  const [extractPolarity, setExtractPolarity] = useState<'positive' | 'negative'>('positive')
  const [savingMeta, setSavingMeta] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const modalRootRef = useRef<HTMLDivElement | null>(null)
  const prevOpenRef = useRef(false)
  const immersiveRef = useRef(immersive)
  immersiveRef.current = immersive
  const autoImmersiveFromFsRef = useRef(false)

  const currentIndex = artifacts.findIndex((a) => a.id === artifactId)
  const prevArt =
    currentIndex > 0
      ? artifacts[currentIndex - 1]
      : artifacts.length > 1 && (immersive || playing)
        ? artifacts[artifacts.length - 1]
        : null
  const nextArt =
    currentIndex >= 0 && currentIndex < artifacts.length - 1
      ? artifacts[currentIndex + 1]
      : artifacts.length > 1 && (immersive || playing)
        ? artifacts[0]
        : null

  const toggleFullscreen = useCallback(async () => {
    const el = modalRootRef.current
    if (!el) return
    try {
      if (!document.fullscreenElement) {
        autoImmersiveFromFsRef.current = !immersiveRef.current
        setImmersive(true)
        await el.requestFullscreen()
      } else {
        await document.exitFullscreen()
      }
    } catch {
      // Fallback to viewport immersive mode if browser blocks fullscreen API
      autoImmersiveFromFsRef.current = false
      setImmersive((v) => !v)
    }
  }, [])

  // Initialize slideshow / immersive state when modal opens, reset when closed
  useEffect(() => {
    const isOpen = artifactId != null
    if (isOpen && !prevOpenRef.current) {
      autoImmersiveFromFsRef.current = false
      if (initialSlideshow) {
        setImmersive(true)
        setPlaying(artifacts.length > 1)
      } else {
        setImmersive(false)
        setPlaying(false)
      }
    } else if (!isOpen && prevOpenRef.current) {
      autoImmersiveFromFsRef.current = false
      setPlaying(false)
      setImmersive(false)
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {})
      }
    }
    prevOpenRef.current = isOpen
  }, [artifactId, initialSlideshow, artifacts.length])

  // Sync native browser fullscreen state (restore sidebar if immersive was auto-enabled by fullscreen)
  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement)
      setIsNativeFullscreen(active)
      if (active) {
        setImmersive(true)
      } else if (autoImmersiveFromFsRef.current) {
        autoImmersiveFromFsRef.current = false
        setImmersive(false)
      }
    }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  // Persist slideshow interval
  useEffect(() => {
    try {
      localStorage.setItem('koma.slideshow.intervalSec', String(intervalSec))
    } catch {
      // ignore
    }
  }, [intervalSec])

  // Slideshow auto-advance timer
  useEffect(() => {
    if (!playing || artifactId == null || artifacts.length <= 1) return
    const timer = window.setInterval(() => {
      const idx = artifacts.findIndex((a) => a.id === artifactId)
      if (idx < 0) return
      const nextIdx = (idx + 1) % artifacts.length
      onNavigate(artifacts[nextIdx].id)
    }, intervalSec * 1000)
    return () => window.clearInterval(timer)
  }, [playing, artifactId, artifacts, intervalSec, onNavigate])

  // Preload next image for instant zero-flash slideshow transitions
  useEffect(() => {
    if (!nextArt) return
    const img = new Image()
    img.src = nextArt.image_url
  }, [nextArt])

  useEffect(() => {
    if (categories.length && !categories.some((c) => c.id === extractCatId)) {
      setExtractCatId(categories[0].id)
    }
  }, [categories, extractCatId])

  useEffect(() => {
    if (artifactId == null) {
      setDetail(null)
      return
    }
    let alive = true
    setLoading(true)
    setZoomed(false)
    setShowRaw(false)
    api
      .getArtifact(artifactId)
      .then((art) => {
        if (!alive) return
        setDetail(art)
        setNotesDraft(art.notes || '')
        setCustomTagsDraft((art.custom_tags || []).join(', '))
      })
      .catch((err) => {
        if (alive) onNotify(err.message, 'error')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [artifactId, onNotify])

  useEffect(() => {
    if (artifactId == null) return
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return
      }
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {})
        } else if (immersive) {
          autoImmersiveFromFsRef.current = false
          setPlaying(false)
          setImmersive(false)
        } else {
          onClose()
        }
        return
      }
      // Do not hijack browser shortcuts (e.g. Ctrl+F find, Ctrl+Shift+I DevTools, Alt+Arrow navigation)
      if (e.ctrlKey || e.metaKey || e.altKey) return

      if (e.key === 'ArrowLeft' && prevArt) onNavigate(prevArt.id)
      if (e.key === 'ArrowRight' && nextArt) onNavigate(nextArt.id)
      if (e.key === ' ' && artifacts.length > 1) {
        e.preventDefault()
        setPlaying((p) => !p)
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        toggleFullscreen()
      }
      if (e.key === 'i' || e.key === 'I') {
        e.preventDefault()
        autoImmersiveFromFsRef.current = false
        setImmersive((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [artifactId, prevArt, nextArt, artifacts.length, immersive, onClose, onNavigate, toggleFullscreen])

  if (artifactId == null) return null

  const copyText = (text: string, field: string) => {
    navigator.clipboard?.writeText(text).catch(() => {})
    setCopiedField(field)
    window.setTimeout(() => setCopiedField(null), 1500)
  }

  const patchArt = async (body: Record<string, unknown>, toastMsg?: string) => {
    if (!detail) return
    try {
      const updated = await api.updateArtifact(detail.id, body)
      setDetail(updated)
      onUpdated(updated)
      if (toastMsg) onNotify(toastMsg, 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const saveNotesAndTags = async () => {
    if (!detail) return
    setSavingMeta(true)
    try {
      const tags = customTagsDraft
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean)
      const updated = await api.updateArtifact(detail.id, {
        notes: notesDraft,
        custom_tags: tags,
      })
      setDetail(updated)
      onUpdated(updated)
      onNotify('备注与自定义标签已保存', 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setSavingMeta(false)
    }
  }

  const handleExtractTags = async () => {
    if (!detail) return
    try {
      const res = await api.extractArtifactTags(detail.id, {
        category_id: extractCatId,
        polarity: extractPolarity,
        model_hint: detail.model_arch.startsWith('anima') ? 'anima' : detail.model_arch === 'illustrious' ? 'illustrious' : 'both',
      })
      onTagsExtracted?.()
      onNotify(`已提取 ${res.created} 个新标签入库（跳过已有 ${res.skipped} 个）`, 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const handleMoveToTrash = async () => {
    if (!detail || deleting) return
    if (!window.confirm('确定将这张图片移入回收站吗？')) return
    setDeleting(true)
    try {
      const targetId = detail.id
      const fallbackNext = nextArt && nextArt.id !== targetId ? nextArt : prevArt && prevArt.id !== targetId ? prevArt : null
      await api.deleteArtifact(targetId, false)
      onDeleted(targetId)
      onNotify('已移入回收站', 'info')
      if (fallbackNext) onNavigate(fallbackNext.id)
      else onClose()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setDeleting(false)
    }
  }

  const handleRestore = async () => {
    if (!detail || deleting) return
    setDeleting(true)
    try {
      const targetId = detail.id
      const fallbackNext = nextArt && nextArt.id !== targetId ? nextArt : prevArt && prevArt.id !== targetId ? prevArt : null
      await api.restoreArtifact(targetId)
      onDeleted(targetId)
      onNotify('已从回收站还原', 'success')
      if (fallbackNext) onNavigate(fallbackNext.id)
      else onClose()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div
      ref={modalRootRef}
      className={`fixed inset-0 z-50 flex items-center justify-center ${immersive ? 'p-0' : 'p-4'}`}
      style={{
        backgroundColor: immersive ? '#09090b' : 'var(--bg-overlay)',
        backdropFilter: immersive ? undefined : 'blur(4px)',
      }}
      onClick={() => {
        if (!immersive) onClose()
      }}
    >
      <div
        className={
          immersive
            ? 'w-screen h-screen rounded-none border-0 overflow-hidden flex flex-col'
            : 'w-full max-w-[1360px] h-[90vh] rounded-xl border overflow-hidden flex flex-col lg:flex-row'
        }
        style={{
          backgroundColor: immersive ? '#09090b' : 'var(--bg-canvas)',
          borderColor: 'var(--border-strong)',
          boxShadow: immersive ? undefined : 'var(--shadow-lg)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left: High-res Image Inspection Stage */}
        <div
          className="relative flex-1 min-h-[320px] flex items-center justify-center overflow-auto"
          style={{ backgroundColor: immersive ? '#09090b' : 'var(--bg-input)' }}
        >
          {detail && (
            <img
              src={detail.image_url}
              alt={detail.file_name}
              onClick={() => setZoomed((z) => !z)}
              className={
                zoomed
                  ? 'max-w-none cursor-zoom-out select-none'
                  : 'max-w-full max-h-full object-contain cursor-zoom-in select-none'
              }
            />
          )}

          {loading && !detail && (
            <div className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
              正在读取原图与元数据...
            </div>
          )}

          {/* Top-left floating bar */}
          <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5 z-10">
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              className="btn-secondary p-1.5"
              title={zoomed ? '适应窗口' : '1:1 放大查看细节'}
            >
              {zoomed ? <MagnifyingGlassMinus size={16} /> : <MagnifyingGlassPlus size={16} />}
            </button>
            <button
              type="button"
              onClick={toggleFullscreen}
              className="btn-secondary px-2 py-1.5 text-xs inline-flex items-center gap-1"
              title="切换全屏 (F)"
            >
              {isNativeFullscreen ? <ArrowsIn size={15} /> : <ArrowsOut size={15} />}
              <span className="hidden sm:inline">{isNativeFullscreen ? '退出全屏' : '全屏'}</span>
            </button>
            <button
              type="button"
              onClick={() => setImmersive((v) => !v)}
              className="btn-secondary p-1.5"
              title={immersive ? '显示右侧信息栏 (I)' : '隐藏右侧信息栏，纯图浏览 (I)'}
            >
              <SidebarSimple size={16} weight={immersive ? 'regular' : 'duotone'} />
            </button>

            {artifacts.length > 1 && (
              <div
                className="inline-flex items-center rounded-md border overflow-hidden"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
              >
                <button
                  type="button"
                  onClick={() => setPlaying((p) => !p)}
                  className="px-2.5 py-1.5 text-xs inline-flex items-center gap-1 font-medium transition-colors"
                  style={{
                    color: playing ? 'var(--tok-green)' : 'var(--text-primary)',
                  }}
                  title={playing ? '暂停幻灯片 (Space)' : '开始幻灯片播放 (Space)'}
                >
                  {playing ? <Pause size={14} weight="fill" /> : <Play size={14} weight="fill" />}
                  <span>{playing ? '暂停' : '幻灯片'}</span>
                </button>
                <select
                  value={intervalSec}
                  onChange={(e) => setIntervalSec(Number(e.target.value))}
                  className="bg-transparent border-l px-1.5 py-1.5 text-[11px] font-mono outline-none cursor-pointer"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                  title="幻灯片切换间隔"
                >
                  {SLIDESHOW_INTERVALS.map((sec) => (
                    <option key={sec} value={sec} style={{ backgroundColor: 'var(--bg-surface)' }}>
                      {sec}s
                    </option>
                  ))}
                </select>
              </div>
            )}

            {detail && !immersive && (
              <a
                href={detail.image_url}
                download={detail.file_name}
                className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 no-underline"
              >
                <DownloadSimple size={15} />
                <span>下载原图</span>
              </a>
            )}
          </div>

          {/* Top-right index & close button when in immersive mode */}
          <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10">
            {currentIndex >= 0 && (
              <span
                className="px-2.5 py-1 rounded-md text-xs font-mono border"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--bg-surface) 85%, transparent)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-secondary)',
                }}
              >
                {currentIndex + 1} / {artifacts.length}
              </span>
            )}
            {immersive && (
              <button
                type="button"
                onClick={() => {
                  setPlaying(false)
                  if (document.fullscreenElement) {
                    document.exitFullscreen().catch(() => {})
                  }
                  onClose()
                }}
                className="btn-secondary p-1.5"
                title="关闭 (Esc)"
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            )}
          </div>

          {/* Prev / Next Navigation */}
          {prevArt && (
            <button
              type="button"
              onClick={() => onNavigate(prevArt.id)}
              className="btn-secondary absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-full z-10"
              title="上一张 (←)"
            >
              <ArrowLeft size={18} />
            </button>
          )}
          {nextArt && (
            <button
              type="button"
              onClick={() => onNavigate(nextArt.id)}
              className="btn-secondary absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full z-10"
              title="下一张 (→)"
            >
              <ArrowRight size={18} />
            </button>
          )}

          {/* Bottom compact filmstrip in immersive mode */}
          {immersive && artifacts.length > 1 && (
            <div
              className="absolute bottom-3 left-1/2 -translate-x-1/2 max-w-[92vw] px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 overflow-x-auto z-10"
              style={{
                backgroundColor: 'rgba(18, 18, 22, 0.82)',
                borderColor: 'rgba(255, 255, 255, 0.14)',
                backdropFilter: 'blur(8px)',
              }}
            >
              {artifacts.slice(Math.max(0, currentIndex - 6), Math.min(artifacts.length, currentIndex + 7)).map((item) => {
                const active = item.id === artifactId
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate(item.id)}
                    className="w-11 h-11 rounded overflow-hidden shrink-0 border-2 transition-all"
                    style={{
                      borderColor: active ? 'var(--tok-green)' : 'transparent',
                      opacity: active ? 1 : 0.6,
                    }}
                    title={item.file_name}
                  >
                    <img src={item.thumb_url} alt={item.file_name} className="w-full h-full object-cover" />
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Right: Structured Metadata & Actions Inspector */}
        {!immersive && (
        <aside
          className="w-full lg:w-[430px] shrink-0 border-t lg:border-t-0 lg:border-l flex flex-col overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border)',
          }}
        >
          {/* Inspector Header */}
          <div
            className="px-4 py-3 border-b flex items-center justify-between gap-2"
            style={{ borderColor: 'var(--border)' }}
          >
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate" title={detail?.file_name}>
                {detail?.file_name || '加载中...'}
              </div>
              {detail && (
                <div className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  {detail.width}×{detail.height} · {detail.file_ext.toUpperCase()} · {formatBytes(detail.file_size)}
                </div>
              )}
            </div>
            <button type="button" onClick={onClose} className="btn-secondary p-1.5" aria-label="关闭">
              <X size={16} />
            </button>
          </div>

          {/* Inspector Body */}
          {detail && (
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* Primary Action Row */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onReuseInStudio(detail)
                    onClose()
                  }}
                  className="btn-primary flex-1 py-2 px-3 text-xs flex items-center justify-center gap-1.5"
                >
                  <Sparkle size={15} weight="duotone" />
                  <span>一键复用参数到工作台</span>
                </button>
                <button
                  type="button"
                  onClick={() => patchArt({ is_favorite: !detail.is_favorite })}
                  className="btn-secondary p-2"
                  title={detail.is_favorite ? '取消收藏' : '收藏'}
                >
                  <Heart
                    size={16}
                    weight={detail.is_favorite ? 'fill' : 'regular'}
                    style={{ color: detail.is_favorite ? 'var(--tok-pink)' : 'var(--text-muted)' }}
                  />
                </button>
                {detail.is_trashed ? (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleRestore}
                    className="btn-secondary p-2 disabled:opacity-50"
                    title="从回收站还原"
                  >
                    <ArrowCounterClockwise size={16} />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleMoveToTrash}
                    className="btn-danger p-2 disabled:opacity-50"
                    title="移入回收站"
                  >
                    <Trash size={16} />
                  </button>
                )}
              </div>

              {/* Rating & Album */}
              <div
                className="p-3 rounded-lg border flex items-center justify-between gap-3"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => patchArt({ rating: detail.rating === star ? 0 : star })}
                      className="p-0.5 transition-transform hover:scale-110"
                      title={`${star} 星评分`}
                    >
                      <Star
                        size={17}
                        weight={star <= detail.rating ? 'fill' : 'regular'}
                        style={{ color: star <= detail.rating ? 'var(--tok-yellow)' : 'var(--text-faint)' }}
                      />
                    </button>
                  ))}
                </div>
                <select
                  value={detail.album_id ?? ''}
                  onChange={(e) => {
                    const val = e.target.value
                    patchArt(val ? { album_id: Number(val) } : { clear_album: true }, '已更新所属图集')
                  }}
                  className="input-control text-xs px-2 py-1 max-w-[180px]"
                >
                  <option value="">未归类图集</option>
                  {albums.map((al) => (
                    <option key={al.id} value={al.id}>
                      {al.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Generation Parameters Grid */}
              <div className="space-y-2">
                <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  生成参数
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2 rounded border col-span-2" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>底模 / 架构</div>
                    <div className="font-mono truncate mt-0.5" title={detail.model_name}>
                      {detail.model_name || '未记录'}
                      {detail.model_arch && (
                        <span className="ml-1.5 px-1.5 py-0.2 rounded text-[10px] tok-pill tok-purple">
                          {detail.model_arch}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="p-2 rounded border" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>步数 Steps / CFG</div>
                    <div className="font-mono mt-0.5">
                      {detail.steps ?? '--'} / {detail.cfg ?? '--'}
                    </div>
                  </div>

                  <div className="p-2 rounded border" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                    <div className="text-[10px] flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
                      <span>种子 Seed</span>
                      {detail.seed && (
                        <button
                          type="button"
                          onClick={() => copyText(detail.seed, 'seed')}
                          className="hover:underline"
                          style={{ color: 'var(--tok-cyan)' }}
                        >
                          {copiedField === 'seed' ? '已复制' : '复制'}
                        </button>
                      )}
                    </div>
                    <div className="font-mono truncate mt-0.5">{detail.seed || '--'}</div>
                  </div>

                  <div className="p-2 rounded border col-span-2" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>采样器 / 调度器 / 降噪</div>
                    <div className="font-mono mt-0.5">
                      {detail.sampler || '--'} · {detail.scheduler || '--'} · denoise {detail.denoise ?? '--'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Prompts */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold" style={{ color: 'var(--tok-green)' }}>
                    正向提示词 (Prompt)
                  </span>
                  {detail.prompt && (
                    <button
                      type="button"
                      onClick={() => copyText(detail.prompt, 'pos')}
                      className="text-[11px] inline-flex items-center gap-1"
                      style={{ color: 'var(--tok-cyan)' }}
                    >
                      {copiedField === 'pos' ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedField === 'pos' ? '已复制' : '复制'}</span>
                    </button>
                  )}
                </div>
                <div
                  className="p-2.5 rounded-md border font-mono text-[11px] leading-relaxed max-h-32 overflow-y-auto break-words"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                >
                  {detail.prompt || <span style={{ color: 'var(--text-faint)' }}>图片内未包含正向提示词元数据</span>}
                </div>

                {detail.negative_prompt && (
                  <>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-xs font-semibold" style={{ color: 'var(--tok-red)' }}>
                        负向提示词 (Negative)
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText(detail.negative_prompt, 'neg')}
                        className="text-[11px] inline-flex items-center gap-1"
                        style={{ color: 'var(--tok-cyan)' }}
                      >
                        {copiedField === 'neg' ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedField === 'neg' ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    <div
                      className="p-2.5 rounded-md border font-mono text-[11px] leading-relaxed max-h-24 overflow-y-auto break-words"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                    >
                      {detail.negative_prompt}
                    </div>
                  </>
                )}

                {/* One-click Extract Tags into Prompt Library */}
                {(detail.prompt || detail.negative_prompt) && categories.length > 0 && (
                  <div
                    className="p-2.5 rounded-md border flex flex-wrap items-center gap-1.5"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  >
                    <Tag size={14} style={{ color: 'var(--tok-purple)' }} />
                    <select
                      value={extractPolarity}
                      onChange={(e) => setExtractPolarity(e.target.value as 'positive' | 'negative')}
                      className="input-control text-[11px] px-1.5 py-1"
                    >
                      <option value="positive">正向词</option>
                      <option value="negative">负向词</option>
                    </select>
                    <select
                      value={extractCatId}
                      onChange={(e) => setExtractCatId(Number(e.target.value))}
                      className="input-control text-[11px] px-1.5 py-1 flex-1 min-w-[100px]"
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          存到：{c.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={handleExtractTags}
                      className="btn-secondary px-2 py-1 text-[11px]"
                    >
                      提取入库
                    </button>
                  </div>
                )}
              </div>

              {/* Notes & Custom Tags */}
              <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  自定义检索标签（逗号分隔）
                </label>
                <input
                  type="text"
                  value={customTagsDraft}
                  onChange={(e) => setCustomTagsDraft(e.target.value)}
                  placeholder="例如：壁纸候选, 角色定稿, 待高清修复"
                  className="input-control w-full px-2.5 py-1.5 text-xs"
                />
                <label className="block text-xs font-semibold pt-1" style={{ color: 'var(--text-secondary)' }}>
                  产物备注
                </label>
                <textarea
                  rows={2}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  placeholder="记录修改思路、LoRA 权重心得..."
                  className="input-control w-full px-2.5 py-1.5 text-xs resize-none"
                />
                <button
                  type="button"
                  disabled={savingMeta}
                  onClick={saveNotesAndTags}
                  className="btn-secondary w-full py-1.5 text-xs"
                >
                  {savingMeta ? '保存中...' : '保存备注与标签'}
                </button>
              </div>

              {/* File path & Raw Metadata */}
              <div className="space-y-2 pt-2 border-t text-[11px]" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--text-muted)' }}>本地路径（零拷贝原文件）</span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.revealArtifact(detail.id)
                          onNotify('已在系统文件管理器中定位该原图', 'info')
                        } catch (err) {
                          onNotify((err as Error).message, 'error')
                        }
                      }}
                      className="inline-flex items-center gap-1 hover:underline"
                      style={{ color: 'var(--tok-green)' }}
                    >
                      <FolderOpen size={12} />
                      <span>定位文件</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText(detail.file_path, 'path')}
                      className="inline-flex items-center gap-1 hover:underline"
                      style={{ color: 'var(--tok-cyan)' }}
                    >
                      <ArrowSquareOut size={12} />
                      <span>{copiedField === 'path' ? '已复制路径' : '复制路径'}</span>
                    </button>
                  </div>
                </div>
                <div
                  className="font-mono p-2 rounded border break-all text-[10px]"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  {detail.file_path}
                </div>

                {detail.raw_metadata && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowRaw((s) => !s)}
                      className="btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
                    >
                      <Code size={12} />
                      <span>{showRaw ? '收起原始元数据' : `查看原始 ${detail.metadata_format || 'PNG'} 元数据`}</span>
                    </button>
                    {detail.metadata_format === 'comfyui' && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const wf = await api.saveWorkflowFromArtifact(detail.id)
                            onWorkflowExtracted?.()
                            onNotify(`已提取 ComfyUI 工作流「${wf.name}」到工作流库！`, 'success')
                          } catch (err) {
                            onNotify((err as Error).message, 'error')
                          }
                        }}
                        className="btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
                        style={{ color: 'var(--tok-purple)' }}
                      >
                        <FlowArrow size={12} />
                        <span>提取工作流到工作流库</span>
                      </button>
                    )}
                  </div>
                )}
                {detail.raw_metadata && showRaw && (
                  <pre
                    className="mt-1 p-2.5 rounded border font-mono text-[10px] overflow-auto max-h-56 whitespace-pre-wrap break-all"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    {detail.raw_metadata}
                  </pre>
                )}
              </div>
            </div>
          )}
        </aside>
        )}
      </div>
    </div>
  )
}
