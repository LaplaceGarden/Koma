import {
  ArrowCounterClockwise,
  ArrowsClockwise,
  ArrowsLeftRight,
  CheckSquare,
  FileArrowUp,
  FolderPlus,
  Heart,
  Images,
  MagnifyingGlass,
  Package,
  Play,
  Sparkle,
  Star,
  Trash,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, formatBytes } from '../api/client'
import { CompareModal } from '../components/CompareModal'
import type { Album, Artifact, WatchedFolder } from '../types'

interface ArtifactsPageProps {
  albums: Album[]
  updatedArtifact: Artifact | null
  onRefreshAlbums: () => void
  onOpenLightbox: (artifact: Artifact, list: Artifact[], options?: { slideshow?: boolean }) => void
  onReuseInStudio: (artifact: Artifact) => void
  onRefreshSystem: () => void
  onNotify: (msg: string, kind?: 'success' | 'info' | 'error') => void
  refreshSignal: number
}

export function ArtifactsPage({
  albums,
  updatedArtifact,
  onRefreshAlbums,
  onOpenLightbox,
  onReuseInStudio,
  onRefreshSystem,
  onNotify,
  refreshSignal,
}: ArtifactsPageProps) {
  const [items, setItems] = useState<Artifact[]>([])
  const [total, setTotal] = useState(0)
  const [trashCount, setTrashCount] = useState(0)
  const [models, setModels] = useState<string[]>([])
  const [folders, setFolders] = useState<WatchedFolder[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [scanning, setScanning] = useState(false)

  // Filters
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [viewMode, setViewMode] = useState<'all' | 'favorites' | 'trash'>('all')
  const [selectedAlbumId, setSelectedAlbumId] = useState<number | null>(null)
  const [selectedFolderId, setSelectedFolderId] = useState<number | null>(null)
  const [modelFilter, setModelFilter] = useState('')
  const [minRating, setMinRating] = useState(0)
  const [extFilter, setExtFilter] = useState('')
  const [sort, setSort] = useState('newest')
  const [density, setDensity] = useState<'compact' | 'normal' | 'large'>('normal')

  // Selection & Compare
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [comparePair, setComparePair] = useState<[Artifact, Artifact] | null>(null)
  const [dragOver, setDragOver] = useState(false)

  // New Album modal
  const [albumModalOpen, setAlbumModalOpen] = useState(false)
  const [newAlbumName, setNewAlbumName] = useState('')
  const [newAlbumDesc, setNewAlbumDesc] = useState('')

  const uploadInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 220)
    return () => window.clearTimeout(timer)
  }, [search])

  const loadMeta = useCallback(async () => {
    try {
      const fds = await api.getFolders()
      setFolders(fds)
    } catch {
      // ignore
    }
  }, [])

  const loadReqIdRef = useRef(0)
  const itemsRef = useRef<Artifact[]>([])
  itemsRef.current = items

  // Apply in-place artifact edits from Lightbox without resetting pagination scroll!
  useEffect(() => {
    if (!updatedArtifact) return
    const shouldRemove =
      (viewMode === 'favorites' && !updatedArtifact.is_favorite) ||
      (selectedAlbumId !== null && updatedArtifact.album_id !== selectedAlbumId) ||
      (minRating > 0 && updatedArtifact.rating < minRating)

    const existed = itemsRef.current.some((x) => x.id === updatedArtifact.id)
    if (!existed) return

    if (shouldRemove) {
      setItems((prev) => prev.filter((x) => x.id !== updatedArtifact.id))
      setTotal((t) => Math.max(0, t - 1))
    } else {
      setItems((prev) =>
        prev.map((x) => (x.id === updatedArtifact.id ? { ...x, ...updatedArtifact } : x)),
      )
    }
  }, [updatedArtifact, viewMode, selectedAlbumId, minRating])

  const loadArtifacts = useCallback(
    async (targetPage: number, append = false) => {
      const reqId = ++loadReqIdRef.current
      setLoading(true)
      try {
        const res = await api.getArtifacts({
          page: targetPage,
          page_size: 36,
          q: debouncedSearch,
          favorite_only: viewMode === 'favorites',
          trashed: viewMode === 'trash',
          album_id: selectedAlbumId ?? undefined,
          folder_id: selectedFolderId ?? undefined,
          model: modelFilter,
          min_rating: minRating,
          ext: extFilter,
          sort,
        })
        if (loadReqIdRef.current !== reqId) return
        setItems((prev) => (append ? [...prev, ...res.items] : res.items))
        setTotal(res.total)
        setTrashCount(res.trash_count)
        setHasMore(res.has_more)
        setPage(res.page)
        setModels(res.facets.models)
      } catch (err) {
        if (loadReqIdRef.current !== reqId) return
        onNotify((err as Error).message, 'error')
      } finally {
        if (loadReqIdRef.current === reqId) {
          setLoading(false)
        }
      }
    },
    [debouncedSearch, viewMode, selectedAlbumId, selectedFolderId, modelFilter, minRating, extFilter, sort, onNotify],
  )

  useEffect(() => {
    loadMeta()
  }, [loadMeta, refreshSignal])

  // Reset selection only when filters/view change, not when background generation triggers refreshSignal
  useEffect(() => {
    setSelectedIds(new Set())
  }, [loadArtifacts])

  useEffect(() => {
    loadArtifacts(1, false)
  }, [loadArtifacts, refreshSignal])

  const handleRescan = async () => {
    setScanning(true)
    try {
      const res = await api.scanFolders(selectedFolderId ?? undefined)
      onNotify(
        `零拷贝扫描完成：新增 ${res.indexed}、更新 ${res.updated}、未变跳过 ${res.unchanged}`,
        'success',
      )
      await Promise.all([loadArtifacts(1, false), loadMeta()])
      onRefreshSystem()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setScanning(false)
    }
  }

  const handleUploadFiles = async (files: FileList | File[]) => {
    if (!files.length) return
    try {
      const res = await api.uploadArtifacts(files)
      onNotify(`已导入 ${res.uploaded} 张图片并自动解析元数据`, 'success')
      await Promise.all([loadArtifacts(1, false), loadMeta()])
      onRefreshSystem()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const quickFavorite = async (art: Artifact) => {
    try {
      const updated = await api.updateArtifact(art.id, { is_favorite: !art.is_favorite })
      if (viewMode === 'favorites' && !updated.is_favorite) {
        setItems((prev) => prev.filter((x) => x.id !== art.id))
        setTotal((t) => Math.max(0, t - 1))
      } else {
        setItems((prev) => prev.map((x) => (x.id === art.id ? updated : x)))
      }
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const runBatch = async (
    action: 'favorite' | 'unfavorite' | 'trash' | 'restore' | 'delete_permanent' | 'set_album' | 'convert_webp',
    extra?: Record<string, unknown>,
  ) => {
    const ids = Array.from(selectedIds)
    if (!ids.length) return
    if (action === 'delete_permanent' && !window.confirm(`确认永久删除选中的 ${ids.length} 张原图文件？无法恢复。`)) {
      return
    }
    try {
      const res = await api.batchArtifactAction({ ids, action, ...extra })
      if (action === 'convert_webp') {
        onNotify(`已优化 ${res.affected} 张为 WebP，节省磁盘 ${formatBytes(res.saved_bytes || 0)}`, 'success')
      } else if (action === 'delete_permanent') {
        onNotify(`已永久删除 ${res.affected} 项，释放 ${formatBytes(res.freed_bytes || 0)}`, 'info')
      } else {
        onNotify(`批量操作已完成（影响 ${res.affected} 项）`, 'success')
      }
      setSelectedIds(new Set())
      await Promise.all([loadArtifacts(1, false), loadMeta()])
      onRefreshSystem()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const openCompareSelected = () => {
    const chosen = items.filter((it) => selectedIds.has(it.id))
    if (chosen.length !== 2) {
      onNotify('请正好勾选 2 张产物进行并排对比', 'info')
      return
    }
    setComparePair([chosen[0], chosen[1]])
  }

  const handleEmptyTrash = async () => {
    if (!window.confirm(`确认清空回收站中的 ${trashCount} 张文件？将从磁盘永久删除并释放空间。`)) return
    try {
      const res = await api.emptyTrash()
      onNotify(`回收站已清空：删除 ${res.deleted} 张，释放 ${formatBytes(res.freed_bytes)}`, 'success')
      await Promise.all([loadArtifacts(1, false), loadMeta()])
      onRefreshSystem()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const createNewAlbum = async () => {
    if (!newAlbumName.trim()) return
    try {
      await api.createAlbum({ name: newAlbumName.trim(), description: newAlbumDesc.trim(), color_token: 'purple' })
      setAlbumModalOpen(false)
      setNewAlbumName('')
      setNewAlbumDesc('')
      onRefreshAlbums()
      onNotify('已新建图集', 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const removeAlbum = async (al: Album) => {
    if (!window.confirm(`确认删除图集「${al.name}」？（图集内的图片不会被删除，只会取消归类）`)) return
    try {
      await api.deleteAlbum(al.id)
      if (selectedAlbumId === al.id) setSelectedAlbumId(null)
      onRefreshAlbums()
      onNotify(`已删除图集「${al.name}」`, 'info')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const gridClass =
    density === 'compact'
      ? 'grid-cols-2 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-6'
      : density === 'large'
        ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
        : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5'

  return (
    <div
      className="h-full grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-3 p-3 overflow-y-auto lg:overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        if (e.dataTransfer.files?.length) handleUploadFiles(e.dataTransfer.files)
      }}
    >
      {/* LEFT SIDEBAR: Views, Albums, Zero-Copy Watched Folders */}
      <aside className="surface-card flex flex-col lg:h-full overflow-hidden">
        <div className="p-3 border-b space-y-1" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            onClick={() => {
              setViewMode('all')
              setSelectedAlbumId(null)
              setSelectedFolderId(null)
            }}
            className="w-full px-2.5 py-2 rounded-md text-xs flex items-center justify-between"
            style={{
              backgroundColor: viewMode === 'all' && !selectedAlbumId && !selectedFolderId ? 'var(--bg-surface-hover)' : 'transparent',
            }}
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Images size={15} style={{ color: 'var(--tok-cyan)' }} />
              全部产物
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setViewMode('favorites')
              setSelectedAlbumId(null)
            }}
            className="w-full px-2.5 py-2 rounded-md text-xs flex items-center justify-between"
            style={{
              backgroundColor: viewMode === 'favorites' ? 'var(--bg-surface-hover)' : 'transparent',
            }}
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Heart size={15} weight="fill" style={{ color: 'var(--tok-pink)' }} />
              我的收藏
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setViewMode('trash')
              setSelectedAlbumId(null)
              setSelectedFolderId(null)
            }}
            className="w-full px-2.5 py-2 rounded-md text-xs flex items-center justify-between"
            style={{
              backgroundColor: viewMode === 'trash' ? 'var(--bg-surface-hover)' : 'transparent',
            }}
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Trash size={15} style={{ color: 'var(--tok-red)' }} />
              回收站
            </span>
            {trashCount > 0 && (
              <span className="font-mono text-[11px]" style={{ color: 'var(--tok-red)' }}>
                {trashCount}
              </span>
            )}
          </button>
        </div>

        {/* Albums */}
        <div className="p-3 border-b space-y-1.5" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
              图集分组
            </span>
            <button
              type="button"
              onClick={() => setAlbumModalOpen(true)}
              className="text-[11px] inline-flex items-center gap-0.5"
              style={{ color: 'var(--tok-purple)' }}
            >
              <FolderPlus size={13} /> 新建
            </button>
          </div>
          <div className="space-y-0.5 max-h-40 overflow-y-auto">
            {albums.map((al) => (
              <div key={al.id} className="group flex items-center justify-between rounded px-2 py-1.5 text-xs"
                style={{
                  backgroundColor: selectedAlbumId === al.id ? 'var(--bg-surface-hover)' : 'transparent',
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('all')
                    setSelectedAlbumId(selectedAlbumId === al.id ? null : al.id)
                  }}
                  className="flex-1 text-left truncate"
                >
                  {al.name}
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="font-mono text-[10px] group-hover:hidden" style={{ color: 'var(--text-muted)' }}>
                    {al.artifact_count}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeAlbum(al)}
                    className="hidden group-hover:inline-flex p-0.5 opacity-70 hover:opacity-100"
                    title="删除图集（不删图片）"
                  >
                    <Trash size={12} style={{ color: 'var(--tok-red)' }} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Zero-copy Watched Folders */}
        <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            监听目录（零拷贝）
          </div>
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setViewMode('all')
                setSelectedFolderId(selectedFolderId === f.id ? null : f.id)
              }}
              className="w-full text-left px-2 py-1.5 rounded text-xs transition-colors"
              style={{
                backgroundColor: selectedFolderId === f.id ? 'var(--bg-surface-hover)' : 'transparent',
              }}
              title={f.path}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate font-medium">{f.name}</span>
                <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {f.artifact_count}
                </span>
              </div>
              <div className="text-[10px] font-mono truncate" style={{ color: 'var(--text-faint)' }}>
                {formatBytes(f.total_bytes)}
              </div>
            </button>
          ))}
        </div>
      </aside>

      {/* MAIN GALLERY AREA */}
      <section
        className="surface-card flex flex-col lg:h-full overflow-hidden relative"
        style={{
          outline: dragOver ? '2px dashed var(--tok-green)' : undefined,
          outlineOffset: '-4px',
        }}
      >
        {/* Filter & Action Toolbar */}
        <div className="p-3 border-b space-y-2.5" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
              <div className="relative flex-1 min-w-[180px] max-w-sm">
                <MagnifyingGlass
                  size={14}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-faint)' }}
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜提示词、底模、Seed、文件名、备注..."
                  className="input-control w-full pl-8 pr-3 py-1.5 text-xs"
                />
              </div>

              <select
                value={modelFilter}
                onChange={(e) => setModelFilter(e.target.value)}
                className="input-control px-2 py-1.5 text-xs max-w-[180px]"
              >
                <option value="">全部底模</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>

              <select
                value={minRating}
                onChange={(e) => setMinRating(Number(e.target.value))}
                className="input-control px-2 py-1.5 text-xs"
              >
                <option value={0}>全部评分</option>
                <option value={3}>3★ 及以上</option>
                <option value={4}>4★ 及以上</option>
                <option value={5}>仅 5★</option>
              </select>

              <select
                value={extFilter}
                onChange={(e) => setExtFilter(e.target.value)}
                className="input-control px-2 py-1.5 text-xs font-mono"
              >
                <option value="">全部格式</option>
                <option value="png">PNG</option>
                <option value="webp">WEBP</option>
                <option value="jpg">JPG</option>
              </select>

              <select
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                className="input-control px-2 py-1.5 text-xs"
              >
                <option value="newest">最新生成</option>
                <option value="oldest">最早生成</option>
                <option value="rating">评分最高</option>
                <option value="size_desc">体积最大（找占盘大图）</option>
                <option value="size_asc">体积最小</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const firstSelected = items.find((it) => selectedIds.has(it.id))
                    onOpenLightbox(firstSelected || items[0], items, { slideshow: true })
                  }}
                  className="btn-secondary px-2.5 py-1 text-xs inline-flex items-center gap-1"
                  title="全屏幻灯片浏览当前列表"
                >
                  <Play size={13} weight="fill" style={{ color: 'var(--tok-green)' }} />
                  <span>幻灯片</span>
                </button>
              )}
              {/* Density Switch */}
              <div
                className="inline-flex rounded-md border p-0.5 text-[11px]"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-input)' }}
              >
                {(['compact', 'normal', 'large'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDensity(d)}
                    className="px-2 py-0.5 rounded"
                    style={{
                      backgroundColor: density === d ? 'var(--bg-surface)' : 'transparent',
                      color: density === d ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {d === 'compact' ? '密' : d === 'normal' ? '中' : '大'}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleRescan}
                disabled={scanning}
                className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
                title="增量扫描本地监听目录（零拷贝，秒级跳过未变更文件）"
              >
                <ArrowsClockwise size={14} className={scanning ? 'animate-spin' : ''} />
                <span>{scanning ? '扫描中' : '扫描目录'}</span>
              </button>

              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
                title="导入外部 PNG/WebP（自动读取 ComfyUI / A1111 元数据）"
              >
                <FileArrowUp size={14} />
                <span>导入图片</span>
              </button>
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                accept="image/png,image/webp,image/jpeg"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) handleUploadFiles(e.target.files)
                  e.target.value = ''
                }}
              />

              {viewMode === 'trash' && trashCount > 0 && (
                <button
                  type="button"
                  onClick={handleEmptyTrash}
                  className="btn-danger px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
                >
                  <Trash size={14} />
                  <span>清空回收站</span>
                </button>
              )}
            </div>
          </div>

          {/* Batch Selection Bar */}
          {selectedIds.size > 0 && (
            <div
              className="px-3 py-2 rounded-md border flex flex-wrap items-center justify-between gap-2 text-xs"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--tok-cyan) 10%, var(--bg-input))',
                borderColor: 'color-mix(in srgb, var(--tok-cyan) 45%, var(--border))',
              }}
            >
              <div className="flex items-center gap-2">
                <CheckSquare size={15} style={{ color: 'var(--tok-cyan)' }} />
                <span>
                  已选 <strong className="font-mono">{selectedIds.size}</strong> 项
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set(items.map((i) => i.id)))}
                  className="underline text-[11px]"
                  style={{ color: 'var(--tok-cyan)' }}
                >
                  全选当前页
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="underline text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  取消
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {selectedIds.size === 2 && (
                  <button
                    type="button"
                    onClick={openCompareSelected}
                    className="btn-primary px-2.5 py-1 text-xs inline-flex items-center gap-1"
                  >
                    <ArrowsLeftRight size={13} />
                    <span>并排对比 A/B</span>
                  </button>
                )}
                {viewMode !== 'trash' ? (
                  <>
                    <button type="button" onClick={() => runBatch('favorite')} className="btn-secondary px-2 py-1 text-[11px]">
                      收藏
                    </button>
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) runBatch('set_album', { album_id: Number(e.target.value) })
                        e.target.value = ''
                      }}
                      className="input-control px-2 py-1 text-[11px]"
                    >
                      <option value="">加入图集...</option>
                      {albums.map((al) => (
                        <option key={al.id} value={al.id}>
                          {al.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => runBatch('convert_webp', { webp_lossless: false, webp_quality: 92 })}
                      className="btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
                      title="转换为高画质 WebP 节省磁盘空间，同时完整保留生成元数据"
                    >
                      <Package size={12} style={{ color: 'var(--tok-green)' }} />
                      <span>转 WebP 省空间</span>
                    </button>
                    <button type="button" onClick={() => runBatch('trash')} className="btn-danger px-2 py-1 text-[11px]">
                      移入回收站
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => runBatch('restore')}
                      className="btn-secondary px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                    >
                      <ArrowCounterClockwise size={12} /> 还原
                    </button>
                    <button
                      type="button"
                      onClick={() => runBatch('delete_permanent')}
                      className="btn-danger px-2.5 py-1 text-[11px]"
                    >
                      永久删除文件
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Gallery Grid */}
        <div className="flex-1 overflow-y-auto p-3">
          {items.length === 0 && !loading ? (
            <div className="py-20 text-center space-y-2">
              <Images size={34} weight="duotone" className="mx-auto" style={{ color: 'var(--text-faint)' }} />
              <div className="text-sm font-medium">
                {viewMode === 'trash' ? '回收站为空' : '当前筛选下暂无生图产物'}
              </div>
              <div className="text-xs max-w-md mx-auto" style={{ color: 'var(--text-muted)' }}>
                {viewMode === 'trash'
                  ? '被软删除的图片会暂存于此，避免误删。'
                  : '可以直接拖拽 PNG/WebP 到此窗口导入，或在「引擎与存储」页挂载你的本地 ComfyUI output 文件夹（零拷贝占用），也可以前往生图工作台直接出图。'}
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-[11px] mb-2.5" style={{ color: 'var(--text-muted)' }}>
                <span>
                  共 <strong className="font-mono" style={{ color: 'var(--text-primary)' }}>{total}</strong> 张产物（缩略图按需 WebP 缓存，极低内存占用）
                </span>
                <span>提示：勾选 2 张可开启并排参数 Diff 对比</span>
              </div>

              <div className={`grid ${gridClass} gap-3`}>
                {items.map((art) => {
                  const checked = selectedIds.has(art.id)
                  return (
                    <div
                      key={art.id}
                      className="group rounded-lg border overflow-hidden flex flex-col transition-all"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: checked ? 'var(--tok-cyan)' : 'var(--border)',
                        boxShadow: checked ? '0 0 0 1.5px var(--tok-cyan)' : undefined,
                      }}
                    >
                      {/* Thumbnail Container */}
                      <div
                        className="relative aspect-[3/4] overflow-hidden cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-sidebar)' }}
                        onClick={() => onOpenLightbox(art, items)}
                      >
                        <img
                          src={art.thumb_url}
                          alt={art.file_name}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                        />

                        {/* Top Overlay Controls */}
                        <div className="absolute top-2 inset-x-2 flex items-center justify-between">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleSelect(art.id)
                            }}
                            className={`w-6 h-6 rounded flex items-center justify-center border transition-opacity ${
                              checked ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                            }`}
                            style={{
                              backgroundColor: checked ? 'var(--tok-cyan)' : 'rgba(18, 19, 15, 0.72)',
                              borderColor: checked ? 'var(--tok-cyan)' : 'rgba(255,255,255,0.3)',
                              color: checked ? '#111' : '#fff',
                            }}
                            title="勾选（支持批量操作或双图对比）"
                          >
                            {checked ? '✓' : ''}
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              quickFavorite(art)
                            }}
                            className={`w-6 h-6 rounded flex items-center justify-center transition-opacity ${
                              art.is_favorite ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                            }`}
                            style={{ backgroundColor: 'rgba(18, 19, 15, 0.72)' }}
                            title="收藏"
                          >
                            <Heart
                              size={14}
                              weight={art.is_favorite ? 'fill' : 'regular'}
                              style={{ color: art.is_favorite ? '#f92672' : '#f8f8f2' }}
                            />
                          </button>
                        </div>

                        {/* Hover Quick Reuse Button */}
                        {!art.is_trashed && (
                          <div className="absolute bottom-2 inset-x-2 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-between gap-1">
                            <span
                              className="px-1.5 py-0.5 rounded font-mono text-[10px]"
                              style={{ backgroundColor: 'rgba(18, 19, 15, 0.78)', color: '#f8f8f2' }}
                            >
                              {art.width}×{art.height}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                onReuseInStudio(art)
                              }}
                              className="px-2 py-0.5 rounded text-[10px] font-semibold inline-flex items-center gap-1"
                              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                              title="一键复用该图提示词与参数到生图工作台"
                            >
                              <Sparkle size={11} weight="fill" />
                              复用
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Compact Footer Metadata */}
                      <div className="p-2 space-y-1">
                        <div className="flex items-center justify-between gap-1 text-[11px]">
                          <span className="truncate font-mono" style={{ color: 'var(--text-primary)' }} title={art.model_name || art.file_name}>
                            {art.model_name ? art.model_name.replace(/\.safetensors$/i, '') : art.file_name}
                          </span>
                          <span className="font-mono text-[10px] shrink-0" style={{ color: 'var(--text-faint)' }}>
                            {formatBytes(art.file_size)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          <span className="truncate">{art.prompt || '无嵌入式提示词'}</span>
                          {art.rating > 0 && (
                            <span className="inline-flex items-center gap-0.5 shrink-0 font-mono" style={{ color: 'var(--tok-yellow)' }}>
                              <Star size={10} weight="fill" />
                              {art.rating}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>

              {hasMore && (
                <div className="py-5 text-center">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => loadArtifacts(page + 1, true)}
                    className="btn-secondary px-5 py-2 text-xs"
                  >
                    {loading ? '加载中...' : `加载更多（当前已展示 ${items.length} / ${total}）`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* New Album Modal */}
      {albumModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={() => setAlbumModalOpen(false)}
        >
          <div className="surface-card w-full max-w-sm p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">新建产物流水线图集</span>
              <button type="button" onClick={() => setAlbumModalOpen(false)} className="btn-secondary p-1">
                <X size={14} />
              </button>
            </div>
            <input
              type="text"
              value={newAlbumName}
              onChange={(e) => setNewAlbumName(e.target.value)}
              placeholder="图集名称，如：桌面壁纸候选"
              className="input-control w-full px-3 py-1.5 text-xs"
            />
            <input
              type="text"
              value={newAlbumDesc}
              onChange={(e) => setNewAlbumDesc(e.target.value)}
              placeholder="简短说明（可选）"
              className="input-control w-full px-3 py-1.5 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAlbumModalOpen(false)} className="btn-secondary px-3 py-1.5 text-xs">
                取消
              </button>
              <button type="button" onClick={createNewAlbum} className="btn-primary px-4 py-1.5 text-xs">
                创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Side-by-Side Compare Modal */}
      <CompareModal
        left={comparePair?.[0] ?? null}
        right={comparePair?.[1] ?? null}
        onClose={() => setComparePair(null)}
      />
    </div>
  )
}
