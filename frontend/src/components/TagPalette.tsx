import { CaretDown, CaretRight, MagnifyingGlass, PlusCircle, Star } from '@phosphor-icons/react'
import { useEffect, useMemo, useState } from 'react'
import type { ColorToken, PromptTag, TagCategory } from '../types'

interface TagPaletteProps {
  categories: TagCategory[]
  tags: PromptTag[]
  activePositiveTexts: Set<string>
  activeNegativeTexts: Set<string>
  onToggleTag: (tag: PromptTag) => void
  onDeleteTag?: (tag: PromptTag) => void
  onOpenTagManager: () => void
}

const COLLAPSED_STORAGE_KEY = 'koma.tagPalette.collapsedCategories.v1'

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

function loadCollapsedIds(): Set<number> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((v): v is number => typeof v === 'number'))
    }
  } catch {
    // ignore storage errors
  }
  return new Set()
}

export function TagPalette({
  categories,
  tags,
  activePositiveTexts,
  activeNegativeTexts,
  onToggleTag,
  onDeleteTag,
  onOpenTagManager,
}: TagPaletteProps) {
  const [selectedCat, setSelectedCat] = useState<number | 'fav' | 'all'>('all')
  const [search, setSearch] = useState('')
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(() => loadCollapsedIds())

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(Array.from(collapsedIds)))
    } catch {
      // ignore storage errors
    }
  }, [collapsedIds])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return tags.filter((t) => {
      if (selectedCat === 'fav' && !t.is_favorite) return false
      if (typeof selectedCat === 'number' && t.category_id !== selectedCat) return false
      if (q) {
        return (
          t.text.toLowerCase().includes(q) ||
          t.label_zh.toLowerCase().includes(q) ||
          t.category_name.toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [tags, selectedCat, search])

  const grouped = useMemo(() => {
    const byCat = new Map<number, PromptTag[]>()
    for (const tag of filtered) {
      const list = byCat.get(tag.category_id)
      if (list) list.push(tag)
      else byCat.set(tag.category_id, [tag])
    }

    const result: Array<{ category: TagCategory; tags: PromptTag[] }> = []
    for (const cat of categories) {
      const list = byCat.get(cat.id)
      if (list && list.length > 0) {
        result.push({ category: cat, tags: list })
        byCat.delete(cat.id)
      }
    }
    // Fallback for any tags whose category isn't in categories list yet
    for (const [catId, list] of byCat.entries()) {
      const first = list[0]
      result.push({
        category: {
          id: catId,
          name: first.category_name || '未分类',
          slug: 'other',
          description: '',
          color_token: first.color_token || 'cyan',
          sort_order: 999,
          tag_count: list.length,
          created_at: '',
          updated_at: '',
        },
        tags: list,
      })
    }
    return result
  }, [filtered, categories])

  const isSearching = search.trim().length > 0
  const isSingleCategoryMode = typeof selectedCat === 'number'
  const showGroupControls = !isSearching && !isSingleCategoryMode && grouped.length > 1

  const allCollapsed = useMemo(() => {
    if (grouped.length === 0) return false
    return grouped.every((g) => collapsedIds.has(g.category.id))
  }, [grouped, collapsedIds])

  const toggleCategoryCollapse = (catId: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(catId)) next.delete(catId)
      else next.add(catId)
      return next
    })
  }

  const handleToggleAllCollapse = () => {
    if (allCollapsed) {
      setCollapsedIds((prev) => {
        const next = new Set(prev)
        for (const g of grouped) next.delete(g.category.id)
        return next
      })
    } else {
      setCollapsedIds((prev) => {
        const next = new Set(prev)
        for (const g of grouped) next.add(g.category.id)
        return next
      })
    }
  }

  const renderTagChip = (tag: PromptTag) => {
    const isSelected =
      tag.polarity === 'negative'
        ? activeNegativeTexts.has(tag.text.toLowerCase())
        : activePositiveTexts.has(tag.text.toLowerCase())

    return (
      <button
        key={tag.id}
        type="button"
        onClick={() => onToggleTag(tag)}
        onContextMenu={(e) => {
          if (!onDeleteTag) return
          e.preventDefault()
          if (window.confirm(`确定从标签库中永久删除标签「${tag.text}」吗？`)) {
            onDeleteTag(tag)
          }
        }}
        className={`tok-pill ${COLOR_CLASS[tag.color_token] || 'tok-cyan'} inline-flex items-center gap-1.5 px-2 py-1 rounded text-xs text-left transition-all`}
        style={{
          boxShadow: isSelected ? 'inset 0 0 0 1.5px var(--pill-color)' : undefined,
          backgroundColor: isSelected
            ? 'color-mix(in srgb, var(--pill-color) 28%, transparent)'
            : undefined,
        }}
        title={
          (tag.notes
            ? `${tag.text} (${tag.label_zh}) — ${tag.notes}`
            : `${tag.text} ${tag.label_zh ? `(${tag.label_zh})` : ''}`) +
          (onDeleteTag ? ' | 右键删除（需确认）' : '')
        }
      >
        <span
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{ backgroundColor: 'var(--pill-color)' }}
        />
        <span className="font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
          {tag.text}
        </span>
        {tag.label_zh && (
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {tag.label_zh}
          </span>
        )}
      </button>
    )
  }

  return (
    <div
      className="flex flex-col h-full rounded-lg border overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border)',
      }}
    >
      {/* Header */}
      <div
        className="px-3 py-2.5 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            快捷标签抽屉
          </span>
          <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
            左键点选 · 右键删除
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          {showGroupControls && (
            <button
              type="button"
              onClick={handleToggleAllCollapse}
              className="text-[11px] font-medium hover:underline transition-colors"
              style={{ color: 'var(--text-muted)' }}
              title={allCollapsed ? '展开所有分类' : '折叠所有分类'}
            >
              {allCollapsed ? '全部展开' : '全部收起'}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenTagManager}
            className="text-[11px] font-medium flex items-center gap-1 hover:underline"
            style={{ color: 'var(--tok-cyan)' }}
          >
            <PlusCircle size={13} />
            <span>管理标签库</span>
          </button>
        </div>
      </div>

      {/* Search */}
      <div className="p-2.5 border-b space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="relative">
          <MagnifyingGlass
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--text-faint)' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索英文 Booru Tag 或中文释义..."
            className="input-control w-full pl-8 pr-2.5 py-1.5 text-xs"
          />
        </div>

        {/* Category Pills */}
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => setSelectedCat('all')}
            className="px-2 py-0.5 rounded text-[11px] font-medium border transition-colors"
            style={{
              backgroundColor: selectedCat === 'all' ? 'var(--bg-surface-hover)' : 'transparent',
              borderColor: selectedCat === 'all' ? 'var(--border-strong)' : 'var(--border-subtle)',
              color: selectedCat === 'all' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            全部
          </button>
          <button
            type="button"
            onClick={() => setSelectedCat('fav')}
            className="px-2 py-0.5 rounded text-[11px] font-medium border inline-flex items-center gap-1 transition-colors"
            style={{
              backgroundColor:
                selectedCat === 'fav'
                  ? 'color-mix(in srgb, var(--tok-yellow) 16%, transparent)'
                  : 'transparent',
              borderColor:
                selectedCat === 'fav' ? 'var(--tok-yellow)' : 'var(--border-subtle)',
              color: selectedCat === 'fav' ? 'var(--tok-yellow)' : 'var(--text-muted)',
            }}
          >
            <Star size={11} weight="fill" />
            常用
          </button>
          {categories.map((cat) => {
            const active = selectedCat === cat.id
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCat(active ? 'all' : cat.id)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
                  active ? `tok-pill ${COLOR_CLASS[cat.color_token] || 'tok-cyan'}` : ''
                }`}
                style={
                  active
                    ? undefined
                    : {
                        backgroundColor: 'transparent',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-muted)',
                      }
                }
              >
                {cat.name}
              </button>
            )
          })}
        </div>
      </div>

      {/* Scrollable Collapsible Category Groups */}
      <div className="flex-1 overflow-y-auto p-2.5">
        {grouped.length === 0 ? (
          <div className="text-center py-8 text-xs" style={{ color: 'var(--text-muted)' }}>
            没有匹配的标签
          </div>
        ) : isSingleCategoryMode ? (
          <div className="flex flex-wrap gap-1.5">
            {filtered.map(renderTagChip)}
          </div>
        ) : (
          <div className="space-y-2">
            {grouped.map(({ category, tags: groupTags }) => {
              const isCollapsed = !isSearching && collapsedIds.has(category.id)
              const selectedCount = groupTags.reduce((acc, t) => {
                const active =
                  t.polarity === 'negative'
                    ? activeNegativeTexts.has(t.text.toLowerCase())
                    : activePositiveTexts.has(t.text.toLowerCase())
                return acc + (active ? 1 : 0)
              }, 0)

              return (
                <section
                  key={category.id}
                  className="rounded-md border overflow-hidden"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 45%, transparent)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => toggleCategoryCollapse(category.id)}
                    aria-expanded={!isCollapsed}
                    className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left transition-colors hover:bg-white/[0.03] ${COLOR_CLASS[category.color_token] || 'tok-cyan'}`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isCollapsed ? (
                        <CaretRight size={12} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
                      ) : (
                        <CaretDown size={12} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
                      )}
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: `var(--tok-${category.color_token || 'cyan'})` }}
                      />
                      <span
                        className="text-xs font-medium truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {category.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {selectedCount > 0 && (
                        <span
                          className="px-1.5 py-0.2 rounded font-mono text-[10px] font-medium"
                          style={{
                            backgroundColor: `color-mix(in srgb, var(--tok-${category.color_token || 'cyan'}) 18%, transparent)`,
                            color: `var(--tok-${category.color_token || 'cyan'})`,
                          }}
                        >
                          已选 {selectedCount}
                        </span>
                      )}
                      <span className="font-mono text-[11px]" style={{ color: 'var(--text-faint)' }}>
                        {groupTags.length}
                      </span>
                    </div>
                  </button>

                  {!isCollapsed && (
                    <div
                      className="px-2 pb-2 pt-1.5 border-t flex flex-wrap gap-1.5"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {groupTags.map(renderTagChip)}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
