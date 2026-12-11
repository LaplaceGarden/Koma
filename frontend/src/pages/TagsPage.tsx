import {
  DownloadSimple,
  FolderPlus,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Sparkle,
  Star,
  Tag,
  Trash,
  UploadSimple,
  X,
} from '@phosphor-icons/react'
import { useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import type { ColorToken, ModelHint, Polarity, PromptPreset, PromptTag, TagCategory } from '../types'

interface TagsPageProps {
  categories: TagCategory[]
  tags: PromptTag[]
  presets: PromptPreset[]
  onRefresh: () => void
  onSendTagsToStudio: (tagsToSend: PromptTag[]) => void
  onApplyPresetToStudio: (preset: PromptPreset) => void
  onNotify: (msg: string, kind?: 'success' | 'info' | 'error') => void
}

const COLOR_OPTIONS: Array<{ id: ColorToken; label: string }> = [
  { id: 'green', label: '绿 (画质/正向)' },
  { id: 'cyan', label: '青 (构图/自然语言)' },
  { id: 'yellow', label: '黄 (外貌/细节)' },
  { id: 'orange', label: '橙 (服装/配饰)' },
  { id: 'pink', label: '粉红 (神态/动作)' },
  { id: 'purple', label: '紫 (场景/光影)' },
  { id: 'blue', label: '蓝 (画风/渲染)' },
  { id: 'red', label: '红 (负向/避坑)' },
]

const COLOR_CLASS: Record<ColorToken, string> = {
  green: 'tok-green',
  cyan: 'tok-cyan',
  yellow: 'tok-yellow',
  orange: 'tok-orange',
  pink: 'tok-pink',
  purple: 'tok-purple',
  blue: 'tok-blue',
  red: 'tok-red',
}

export function TagsPage({
  categories,
  tags,
  presets,
  onRefresh,
  onSendTagsToStudio,
  onApplyPresetToStudio,
  onNotify,
}: TagsPageProps) {
  const [selectedCatId, setSelectedCatId] = useState<number | 'all' | 'fav'>('all')
  const [search, setSearch] = useState('')
  const [polarityFilter, setPolarityFilter] = useState<'all' | Polarity>('all')
  const [modelFilter, setModelFilter] = useState<'all' | ModelHint>('all')
  const [selectedTagIds, setSelectedTagIds] = useState<Set<number>>(new Set())

  // Modals
  const [catModal, setCatModal] = useState<{ open: boolean; editing: TagCategory | null }>({ open: false, editing: null })
  const [catName, setCatName] = useState('')
  const [catDesc, setCatDesc] = useState('')
  const [catColor, setCatColor] = useState<ColorToken>('cyan')
  const [catOrder, setCatOrder] = useState(100)

  const [tagModal, setTagModal] = useState<{ open: boolean; editing: PromptTag | null }>({ open: false, editing: null })
  const [tagText, setTagText] = useState('')
  const [tagZh, setTagZh] = useState('')
  const [tagCatId, setTagCatId] = useState<number>(categories[0]?.id ?? 1)
  const [tagPolarity, setTagPolarity] = useState<Polarity>('positive')
  const [tagWeight, setTagWeight] = useState(1.0)
  const [tagHint, setTagHint] = useState<ModelHint>('both')
  const [tagNotes, setTagNotes] = useState('')
  const [tagFav, setTagFav] = useState(false)

  const [batchModalOpen, setBatchModalOpen] = useState(false)
  const [batchRaw, setBatchRaw] = useState('')
  const [batchCatId, setBatchCatId] = useState<number>(categories[0]?.id ?? 1)
  const [batchPolarity, setBatchPolarity] = useState<Polarity>('positive')
  const [batchHint, setBatchHint] = useState<ModelHint>('both')

  const importFileRef = useRef<HTMLInputElement>(null)

  const filteredTags = useMemo(() => {
    const q = search.trim().toLowerCase()
    return tags.filter((t) => {
      if (selectedCatId === 'fav' && !t.is_favorite) return false
      if (typeof selectedCatId === 'number' && t.category_id !== selectedCatId) return false
      if (polarityFilter !== 'all' && t.polarity !== polarityFilter) return false
      if (modelFilter !== 'all' && t.model_hint !== modelFilter && t.model_hint !== 'both') return false
      if (q) {
        return (
          t.text.toLowerCase().includes(q) ||
          t.label_zh.toLowerCase().includes(q) ||
          t.notes.toLowerCase().includes(q) ||
          t.category_name.toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [tags, selectedCatId, search, polarityFilter, modelFilter])

  // Open Category modal
  const openCreateCat = () => {
    setCatName('')
    setCatDesc('')
    setCatColor('cyan')
    setCatOrder((categories.length + 1) * 10)
    setCatModal({ open: true, editing: null })
  }

  const openEditCat = (cat: TagCategory) => {
    setCatName(cat.name)
    setCatDesc(cat.description)
    setCatColor(cat.color_token)
    setCatOrder(cat.sort_order)
    setCatModal({ open: true, editing: cat })
  }

  const submitCategory = async () => {
    if (!catName.trim()) {
      onNotify('请输入分类名称', 'error')
      return
    }
    try {
      if (catModal.editing) {
        await api.updateCategory(catModal.editing.id, {
          name: catName.trim(),
          description: catDesc.trim(),
          color_token: catColor,
          sort_order: catOrder,
        })
        onNotify('分类已更新', 'success')
      } else {
        await api.createCategory({
          name: catName.trim(),
          description: catDesc.trim(),
          color_token: catColor,
          sort_order: catOrder,
        })
        onNotify('已新建分类', 'success')
      }
      setCatModal({ open: false, editing: null })
      onRefresh()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const removeCategory = async (cat: TagCategory) => {
    const other = categories.find((c) => c.id !== cat.id)
    const msg =
      cat.tag_count > 0 && other
        ? `分类「${cat.name}」下有 ${cat.tag_count} 个标签。确认删除？（其中的标签将安全迁移到「${other.name}」）`
        : cat.tag_count > 0 && !other
          ? `警告：「${cat.name}」是最后一个分类，其下有 ${cat.tag_count} 个标签。删除它将同时清空这 ${cat.tag_count} 个标签！确认继续？`
          : `确认删除分类「${cat.name}」？`
    if (!window.confirm(msg)) return
    try {
      await api.deleteCategory(cat.id, cat.tag_count > 0 ? other?.id : undefined)
      if (selectedCatId === cat.id) setSelectedCatId('all')
      onNotify(`已删除分类「${cat.name}」`, 'info')
      onRefresh()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  // Open Tag modal
  const openCreateTag = () => {
    const defaultCat = typeof selectedCatId === 'number' ? selectedCatId : categories[0]?.id ?? 1
    const catObj = categories.find((c) => c.id === defaultCat)
    setTagText('')
    setTagZh('')
    setTagCatId(defaultCat)
    setTagPolarity(catObj?.slug === 'negative' ? 'negative' : 'positive')
    setTagWeight(1.0)
    setTagHint('both')
    setTagNotes('')
    setTagFav(false)
    setTagModal({ open: true, editing: null })
  }

  const openEditTag = (t: PromptTag) => {
    setTagText(t.text)
    setTagZh(t.label_zh)
    setTagCatId(t.category_id)
    setTagPolarity(t.polarity)
    setTagWeight(t.default_weight)
    setTagHint(t.model_hint)
    setTagNotes(t.notes)
    setTagFav(t.is_favorite)
    setTagModal({ open: true, editing: t })
  }

  const submitTag = async () => {
    if (!tagText.trim()) {
      onNotify('请输入英文 Prompt 标签内容', 'error')
      return
    }
    try {
      if (tagModal.editing) {
        await api.updateTag(tagModal.editing.id, {
          category_id: tagCatId,
          text: tagText.trim(),
          label_zh: tagZh.trim(),
          polarity: tagPolarity,
          default_weight: tagWeight,
          model_hint: tagHint,
          notes: tagNotes.trim(),
          is_favorite: tagFav,
        })
        onNotify('标签已更新', 'success')
      } else {
        await api.createTag({
          category_id: tagCatId,
          text: tagText.trim(),
          label_zh: tagZh.trim(),
          polarity: tagPolarity,
          default_weight: tagWeight,
          model_hint: tagHint,
          notes: tagNotes.trim(),
          is_favorite: tagFav,
        })
        onNotify(`已添加标签 "${tagText.trim()}"`, 'success')
      }
      setTagModal({ open: false, editing: null })
      onRefresh()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const toggleTagFav = async (t: PromptTag) => {
    try {
      await api.updateTag(t.id, { is_favorite: !t.is_favorite })
      onRefresh()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const deleteTagItem = async (t: PromptTag) => {
    if (!window.confirm(`确定从标签库中永久删除标签「${t.text}」吗？`)) return
    try {
      await api.deleteTag(t.id)
      setSelectedTagIds((prev) => {
        const next = new Set(prev)
        next.delete(t.id)
        return next
      })
      onNotify(`已删除 "${t.text}"`, 'info')
      onRefresh()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const runBatchImport = async () => {
    if (!batchRaw.trim()) {
      onNotify('请粘贴待拆解的 Prompt 文本', 'error')
      return
    }
    try {
      const res = await api.batchImportTags({
        raw_prompt: batchRaw,
        category_id: batchCatId,
        polarity: batchPolarity,
        model_hint: batchHint,
      })
      setBatchModalOpen(false)
      setBatchRaw('')
      onRefresh()
      onNotify(`批量导入完成：新增 ${res.created} 个标签，跳过重复 ${res.skipped} 个`, 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const handleExportJson = async () => {
    try {
      const data = await api.exportTagLibrary()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `koma-prompt-tags-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      onNotify('已导出完整标签库 JSON 备份', 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const handleImportJson = async (file: File) => {
    try {
      const txt = await file.text()
      const parsed = JSON.parse(txt)
      const res = await api.importTagLibrary(parsed)
      onRefresh()
      onNotify(
        `导入成功：新增 ${res.categories_added} 分类、${res.tags_added} 标签、${res.presets_added} 配方`,
        'success',
      )
    } catch (err) {
      onNotify(`导入失败: ${(err as Error).message}`, 'error')
    }
  }

  const toggleSelect = (id: number) => {
    setSelectedTagIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const sendSelectedToStudio = () => {
    const chosen = tags.filter((t) => selectedTagIds.has(t.id))
    if (!chosen.length) return
    onSendTagsToStudio(chosen)
    setSelectedTagIds(new Set())
  }

  return (
    <div className="h-full grid grid-cols-1 lg:grid-cols-[270px_1fr] gap-3 p-3 overflow-y-auto lg:overflow-hidden">
      {/* LEFT SIDEBAR: Tag Categories CRUD */}
      <aside className="surface-card flex flex-col lg:h-full overflow-hidden">
        <div className="px-3.5 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
          <span className="text-xs font-semibold">标签分类管理</span>
          <button
            type="button"
            onClick={openCreateCat}
            className="btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
          >
            <FolderPlus size={13} style={{ color: 'var(--tok-green)' }} />
            <span>新建分类</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          <button
            type="button"
            onClick={() => setSelectedCatId('all')}
            className="w-full px-2.5 py-2 rounded-md text-xs flex items-center justify-between transition-colors"
            style={{
              backgroundColor: selectedCatId === 'all' ? 'var(--bg-surface-hover)' : 'transparent',
              color: selectedCatId === 'all' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <span className="font-medium">全部标签</span>
            <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {tags.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedCatId('fav')}
            className="w-full px-2.5 py-2 rounded-md text-xs flex items-center justify-between transition-colors"
            style={{
              backgroundColor: selectedCatId === 'fav' ? 'var(--bg-surface-hover)' : 'transparent',
              color: selectedCatId === 'fav' ? 'var(--tok-yellow)' : 'var(--text-secondary)',
            }}
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Star size={13} weight="fill" style={{ color: 'var(--tok-yellow)' }} />
              常用星标
            </span>
            <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {tags.filter((t) => t.is_favorite).length}
            </span>
          </button>

          <div className="my-2 border-t" style={{ borderColor: 'var(--border-subtle)' }} />

          {categories.map((cat) => {
            const active = selectedCatId === cat.id
            return (
              <div
                key={cat.id}
                className="group rounded-md px-2.5 py-2 flex items-center justify-between gap-2 transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-surface-hover)' : 'transparent',
                }}
              >
                <button
                  type="button"
                  onClick={() => setSelectedCatId(cat.id)}
                  className="flex-1 min-w-0 text-left flex items-center gap-2"
                >
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 tok-pill ${COLOR_CLASS[cat.color_token] || 'tok-cyan'}`}
                    style={{ backgroundColor: 'var(--pill-color)' }}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                      {cat.name}
                    </div>
                    {cat.description && (
                      <div className="text-[10px] truncate" style={{ color: 'var(--text-faint)' }}>
                        {cat.description}
                      </div>
                    )}
                  </div>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="font-mono text-[11px] group-hover:hidden" style={{ color: 'var(--text-muted)' }}>
                    {cat.tag_count}
                  </span>
                  <button
                    type="button"
                    onClick={() => openEditCat(cat)}
                    className="hidden group-hover:inline-flex p-1 rounded hover:opacity-100 opacity-75"
                    title="编辑分类"
                  >
                    <PencilSimple size={13} style={{ color: 'var(--tok-cyan)' }} />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeCategory(cat)}
                    className="hidden group-hover:inline-flex p-1 rounded hover:opacity-100 opacity-75"
                    title="删除分类"
                  >
                    <Trash size={13} style={{ color: 'var(--tok-red)' }} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>

        {/* Presets quick list at bottom of sidebar */}
        <div className="p-2.5 border-t space-y-1.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-sidebar)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            保存的配方 ({presets.length})
          </div>
          <div className="max-h-32 overflow-y-auto space-y-1">
            {presets.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-1 text-[11px] px-2 py-1 rounded border"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <button
                  type="button"
                  onClick={() => onApplyPresetToStudio(p)}
                  className="truncate text-left hover:underline flex-1"
                  title="点击直接载入工作台"
                >
                  {p.name}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!window.confirm(`删除配方「${p.name}」？`)) return
                    try {
                      await api.deletePreset(p.id)
                      onRefresh()
                      onNotify('已删除配方', 'info')
                    } catch (err) {
                      onNotify((err as Error).message, 'error')
                    }
                  }}
                  className="opacity-60 hover:opacity-100"
                >
                  <X size={11} style={{ color: 'var(--tok-red)' }} />
                </button>
              </div>
            ))}
          </div>
        </div>
      </aside>

      {/* MAIN AREA: Tag Toolbar + Card/Table Grid */}
      <section className="surface-card flex flex-col lg:h-full overflow-hidden">
        {/* Toolbar */}
        <div className="p-3 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <MagnifyingGlass
                size={14}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--text-faint)' }}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索标签英文、中文释义或备注..."
                className="input-control w-full pl-8 pr-3 py-1.5 text-xs"
              />
            </div>

            <select
              value={polarityFilter}
              onChange={(e) => setPolarityFilter(e.target.value as 'all' | Polarity)}
              className="input-control px-2 py-1.5 text-xs"
            >
              <option value="all">全部极性</option>
              <option value="positive">仅正向词</option>
              <option value="negative">仅负向词</option>
            </select>

            <select
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value as 'all' | ModelHint)}
              className="input-control px-2 py-1.5 text-xs"
            >
              <option value="all">全部底座</option>
              <option value="illustrious">适配 Illustrious</option>
              <option value="anima">适配 Anima</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {selectedTagIds.size > 0 && (
              <button
                type="button"
                onClick={sendSelectedToStudio}
                className="btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
              >
                <Sparkle size={14} weight="fill" />
                <span>送入工作台 ({selectedTagIds.size})</span>
              </button>
            )}
            <button
              type="button"
              onClick={openCreateTag}
              className="btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1"
            >
              <Plus size={14} weight="bold" />
              <span>新增标签</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBatchCatId(typeof selectedCatId === 'number' ? selectedCatId : categories[0]?.id ?? 1)
                setBatchModalOpen(true)
              }}
              className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
              title="粘贴整段 Civitai / Danbooru 提示词，一键拆分并去重入库"
            >
              <Tag size={14} />
              <span>批量解析导入</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="btn-secondary p-1.5"
              title="导出 JSON 备份"
            >
              <DownloadSimple size={15} />
            </button>
            <button
              type="button"
              onClick={() => importFileRef.current?.click()}
              className="btn-secondary p-1.5"
              title="导入 JSON 备份"
            >
              <UploadSimple size={15} />
            </button>
            <input
              ref={importFileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) handleImportJson(f)
                e.target.value = ''
              }}
            />
          </div>
        </div>

        {/* Tag Cards Grid */}
        <div className="flex-1 overflow-y-auto p-3">
          {filteredTags.length === 0 ? (
            <div className="py-16 text-center space-y-2">
              <div className="text-sm font-medium">没有找到符合条件的 Prompt 标签</div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                点击右上角「新增标签」手动录入，或使用「批量解析导入」直接导入整段 Booru 提示词。
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
              {filteredTags.map((t) => {
                const isChecked = selectedTagIds.has(t.id)
                return (
                  <div
                    key={t.id}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      deleteTagItem(t)
                    }}
                    title="右键删除该标签（需确认）"
                    className={`rounded-lg border p-3 flex flex-col justify-between gap-2 transition-colors ${
                      isChecked ? 'tok-pill ' + (COLOR_CLASS[t.color_token] || 'tok-cyan') : ''
                    }`}
                    style={
                      isChecked
                        ? undefined
                        : { backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }
                    }
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelect(t.id)}
                          className="mt-1 shrink-0"
                          aria-label={`选择 ${t.text}`}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono text-xs font-semibold break-all" style={{ color: 'var(--text-primary)' }}>
                              {t.text}
                            </span>
                            {Math.abs(t.default_weight - 1) >= 0.01 && (
                              <span className="font-mono text-[10px] px-1 rounded" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--tok-orange)' }}>
                                ×{t.default_weight.toFixed(1)}
                              </span>
                            )}
                          </div>
                          {t.label_zh && (
                            <div className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                              {t.label_zh}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleTagFav(t)}
                          className="p-1 rounded hover:opacity-100"
                          title={t.is_favorite ? '取消常用星标' : '设为常用星标'}
                        >
                          <Star
                            size={14}
                            weight={t.is_favorite ? 'fill' : 'regular'}
                            style={{ color: t.is_favorite ? 'var(--tok-yellow)' : 'var(--text-faint)' }}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditTag(t)}
                          className="p-1 rounded opacity-70 hover:opacity-100"
                          title="编辑标签"
                        >
                          <PencilSimple size={14} style={{ color: 'var(--tok-cyan)' }} />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteTagItem(t)}
                          className="p-1 rounded opacity-70 hover:opacity-100"
                          title="删除标签"
                        >
                          <Trash size={14} style={{ color: 'var(--tok-red)' }} />
                        </button>
                      </div>
                    </div>

                    {t.notes && (
                      <div className="text-[11px] pl-5 line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                        {t.notes}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pl-5 pt-1 text-[10px]">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`tok-pill ${COLOR_CLASS[t.color_token] || 'tok-cyan'} px-1.5 py-0.5 rounded`}>
                          {t.category_name}
                        </span>
                        <span
                          className="px-1.5 py-0.5 rounded font-mono"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            color: t.polarity === 'negative' ? 'var(--tok-red)' : 'var(--tok-green)',
                          }}
                        >
                          {t.polarity === 'negative' ? '负向' : '正向'}
                        </span>
                        {t.model_hint !== 'both' && (
                          <span className="px-1.5 py-0.5 rounded font-mono" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--tok-purple)' }}>
                            {t.model_hint}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono" style={{ color: 'var(--text-faint)' }}>
                          用 {t.use_count} 次
                        </span>
                        <button
                          type="button"
                          onClick={() => onSendTagsToStudio([t])}
                          className="font-medium hover:underline"
                          style={{ color: 'var(--tok-green)' }}
                        >
                          +工作台
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </section>

      {/* Category Create/Edit Modal */}
      {catModal.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={() => setCatModal({ open: false, editing: null })}
        >
          <div className="surface-card w-full max-w-md p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">{catModal.editing ? '编辑标签分类' : '新建标签分类'}</span>
              <button type="button" onClick={() => setCatModal({ open: false, editing: null })} className="btn-secondary p-1">
                <X size={14} />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">分类名称</label>
              <input
                type="text"
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="例如：画师风格 / 镜头构图"
                className="input-control w-full px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">分类说明</label>
              <input
                type="text"
                value={catDesc}
                onChange={(e) => setCatDesc(e.target.value)}
                placeholder="简短描述这一类标签的用途"
                className="input-control w-full px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">配色语义（自动适配 Monokai / Catppuccin Latte）</label>
              <div className="grid grid-cols-2 gap-1.5">
                {COLOR_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setCatColor(opt.id)}
                    className={`tok-pill ${COLOR_CLASS[opt.id]} px-2.5 py-1.5 rounded text-xs flex items-center gap-2 text-left`}
                    style={{
                      boxShadow: catColor === opt.id ? 'inset 0 0 0 1.5px var(--pill-color)' : undefined,
                    }}
                  >
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--pill-color)' }} />
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">排序权重（越小越靠前）</label>
              <input
                type="number"
                value={catOrder}
                onChange={(e) => setCatOrder(Number(e.target.value) || 0)}
                className="input-control w-28 px-2.5 py-1 text-xs font-mono"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setCatModal({ open: false, editing: null })} className="btn-secondary px-3 py-1.5 text-xs">
                取消
              </button>
              <button type="button" onClick={submitCategory} className="btn-primary px-4 py-1.5 text-xs">
                {catModal.editing ? '保存修改' : '创建分类'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tag Create/Edit Modal */}
      {tagModal.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={() => setTagModal({ open: false, editing: null })}
        >
          <div className="surface-card w-full max-w-lg p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">{tagModal.editing ? '编辑 Prompt 标签' : '新增 Prompt 标签'}</span>
              <button type="button" onClick={() => setTagModal({ open: false, editing: null })} className="btn-secondary p-1">
                <X size={14} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">英文 Booru Tag / 提示词 *</label>
                <input
                  type="text"
                  value={tagText}
                  onChange={(e) => setTagText(e.target.value)}
                  placeholder="例如：silver hair"
                  className="input-control w-full px-3 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">中文释义</label>
                <input
                  type="text"
                  value={tagZh}
                  onChange={(e) => setTagZh(e.target.value)}
                  placeholder="例如：银发"
                  className="input-control w-full px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-xs font-medium mb-1">所属分类</label>
                <select
                  value={tagCatId}
                  onChange={(e) => {
                    const nextId = Number(e.target.value)
                    setTagCatId(nextId)
                    const cat = categories.find((c) => c.id === nextId)
                    if (cat) {
                      const isNeg = cat.slug === 'negative' || cat.name.includes('负向')
                      setTagPolarity(isNeg ? 'negative' : 'positive')
                    }
                  }}
                  className="input-control w-full px-2 py-1.5 text-xs"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">极性</label>
                <select
                  value={tagPolarity}
                  onChange={(e) => setTagPolarity(e.target.value as Polarity)}
                  className="input-control w-full px-2 py-1.5 text-xs"
                >
                  <option value="positive">正向 (Positive)</option>
                  <option value="negative">负向 (Negative)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">推荐底座</label>
                <select
                  value={tagHint}
                  onChange={(e) => setTagHint(e.target.value as ModelHint)}
                  className="input-control w-full px-2 py-1.5 text-xs"
                >
                  <option value="both">通用 (Both)</option>
                  <option value="illustrious">Illustrious</option>
                  <option value="anima">Anima</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 items-center">
              <div>
                <label className="block text-xs font-medium mb-1">
                  默认权重: <span className="font-mono">{tagWeight.toFixed(2).replace(/\.00$/, '.0')}</span>
                </label>
                <input
                  type="range"
                  min={0.1}
                  max={3.0}
                  step={0.05}
                  value={tagWeight}
                  onChange={(e) => setTagWeight(Number(e.target.value))}
                  className="w-full accent-[var(--tok-cyan)]"
                />
              </div>
              <label className="flex items-center gap-2 text-xs cursor-pointer pt-4">
                <input type="checkbox" checked={tagFav} onChange={(e) => setTagFav(e.target.checked)} />
                <span>置顶为「常用星标」标签</span>
              </label>
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">使用备注</label>
              <input
                type="text"
                value={tagNotes}
                onChange={(e) => setTagNotes(e.target.value)}
                placeholder="例如：配合 backlighting 效果最佳，权重不建议超过 1.3"
                className="input-control w-full px-3 py-1.5 text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setTagModal({ open: false, editing: null })} className="btn-secondary px-3 py-1.5 text-xs">
                取消
              </button>
              <button type="button" onClick={submitTag} className="btn-primary px-4 py-1.5 text-xs">
                {tagModal.editing ? '保存修改' : '添加标签'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Parse Import Modal */}
      {batchModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={() => setBatchModalOpen(false)}
        >
          <div className="surface-card w-full max-w-lg p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">批量解析 Booru 提示词入库</span>
              <button type="button" onClick={() => setBatchModalOpen(false)} className="btn-secondary p-1">
                <X size={14} />
              </button>
            </div>
            <p className="text-xs m-0" style={{ color: 'var(--text-muted)' }}>
              直接粘贴从 Civitai 或例图复制的逗号分隔提示词，系统会自动拆解 <code className="font-mono">(tag:1.2)</code> 权重并跳过已有重复项。
            </p>
            <textarea
              rows={4}
              value={batchRaw}
              onChange={(e) => setBatchRaw(e.target.value)}
              placeholder="1girl, solo, (silver hair:1.2), glowing eyes, pleated skirt, sunset, lens flare"
              className="input-control w-full p-2.5 font-mono text-xs"
            />
            <div className="grid grid-cols-3 gap-2">
              <select
                value={batchCatId}
                onChange={(e) => {
                  const nextId = Number(e.target.value)
                  setBatchCatId(nextId)
                  const cat = categories.find((c) => c.id === nextId)
                  if (cat) {
                    const isNeg = cat.slug === 'negative' || cat.name.includes('负向')
                    setBatchPolarity(isNeg ? 'negative' : 'positive')
                  }
                }}
                className="input-control px-2 py-1.5 text-xs"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    存入：{c.name}
                  </option>
                ))}
              </select>
              <select
                value={batchPolarity}
                onChange={(e) => setBatchPolarity(e.target.value as Polarity)}
                className="input-control px-2 py-1.5 text-xs"
              >
                <option value="positive">正向词</option>
                <option value="negative">负向词</option>
              </select>
              <select
                value={batchHint}
                onChange={(e) => setBatchHint(e.target.value as ModelHint)}
                className="input-control px-2 py-1.5 text-xs"
              >
                <option value="both">通用底座</option>
                <option value="illustrious">Illustrious</option>
                <option value="anima">Anima</option>
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setBatchModalOpen(false)} className="btn-secondary px-3 py-1.5 text-xs">
                取消
              </button>
              <button type="button" onClick={runBatchImport} className="btn-primary px-4 py-1.5 text-xs">
                开始解析入库
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
