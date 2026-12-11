import { MagnifyingGlass, PlusCircle, Star } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import type { ColorToken, PromptTag, TagCategory } from '../types'

interface TagPaletteProps {
  categories: TagCategory[]
  tags: PromptTag[]
  activePositiveTexts: Set<string>
  activeNegativeTexts: Set<string>
  onToggleTag: (tag: PromptTag) => void
  onOpenTagManager: () => void
}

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

export function TagPalette({
  categories,
  tags,
  activePositiveTexts,
  activeNegativeTexts,
  onToggleTag,
  onOpenTagManager,
}: TagPaletteProps) {
  const [selectedCat, setSelectedCat] = useState<number | 'fav' | 'all'>('all')
  const [search, setSearch] = useState('')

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
            点选即插
          </span>
        </div>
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
                onClick={() => setSelectedCat(cat.id)}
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

      {/* Scrollable Tag Chips */}
      <div className="flex-1 overflow-y-auto p-2.5">
        {filtered.length === 0 ? (
          <div className="text-center py-8 text-xs" style={{ color: 'var(--text-muted)' }}>
            没有匹配的标签
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {filtered.map((tag) => {
              const isSelected =
                tag.polarity === 'negative'
                  ? activeNegativeTexts.has(tag.text.toLowerCase())
                  : activePositiveTexts.has(tag.text.toLowerCase())

              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => onToggleTag(tag)}
                  className={`tok-pill ${COLOR_CLASS[tag.color_token] || 'tok-cyan'} inline-flex items-center gap-1.5 px-2 py-1 rounded text-xs text-left transition-all`}
                  style={{
                    boxShadow: isSelected ? 'inset 0 0 0 1.5px var(--pill-color)' : undefined,
                    backgroundColor: isSelected
                      ? 'color-mix(in srgb, var(--pill-color) 28%, transparent)'
                      : undefined,
                  }}
                  title={
                    tag.notes
                      ? `${tag.text} (${tag.label_zh}) — ${tag.notes}`
                      : `${tag.text} ${tag.label_zh ? `(${tag.label_zh})` : ''}`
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
            })}
          </div>
        )}
      </div>
    </div>
  )
}
