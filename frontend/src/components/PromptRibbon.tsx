import {
  ArrowLeft,
  ArrowRight,
  Code,
  Copy,
  Eye,
  EyeSlash,
  Minus,
  Plus,
  Trash,
  X,
} from '@phosphor-icons/react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { api, composePromptString, lookupPromptTag, parseRawPromptToChips } from '../api/client'
import type { ColorToken, PromptTag, PromptTagChip } from '../types'

interface DictSuggestion {
  tag: string
  zh: string
  zh_all: string
  category?: number
  category_label?: string
  post_count?: number
  local_color?: ColorToken
  rank: number
}

const DICT_CATEGORY_STYLE: Record<number, { label: string; cls: string }> = {
  0: { label: '通用', cls: 'tok-cyan' },
  1: { label: '画师', cls: 'tok-red' },
  3: { label: '作品', cls: 'tok-purple' },
  4: { label: '角色', cls: 'tok-green' },
  5: { label: '元标签', cls: 'tok-orange' },
}

function formatPostCount(count?: number): string {
  if (!count || count <= 0) return ''
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 10_000) return `${Math.round(count / 1_000)}K`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`
  return String(count)
}

function normalizeTagDedupKey(text: string): string {
  // Normalize word-separating underscores to spaces (e.g. "long_hair" == "long hair",
  // "furina_(genshin_impact)" == "furina (genshin impact)"),
  // while preserving emoticon underscores like ">_<", "^_^", "o_o".
  return text
    .trim()
    .toLowerCase()
    .replace(/([a-z0-9)]{2,})_+(?=[a-z0-9(])/g, '$1 ')
    .replace(/([a-z0-9)])_+(?=[a-z0-9(]{2,})/g, '$1 ')
    .replace(/\s+/g, ' ')
}

interface PromptRibbonProps {
  title: string
  polarity: 'positive' | 'negative'
  chips: PromptTagChip[]
  onChange: (next: PromptTagChip[]) => void
  rawOverride?: string | null
  onRawOverrideChange?: (raw: string | null) => void
  tagLookup: Map<string, PromptTag>
  placeholder?: string
  onCopy?: (text: string) => void
  onSaveTagToLibrary?: (text: string, polarity: 'positive' | 'negative') => void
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

export function PromptRibbon({
  title,
  polarity,
  chips,
  onChange,
  rawOverride,
  onRawOverrideChange,
  tagLookup,
  placeholder,
  onCopy,
  onSaveTagToLibrary,
}: PromptRibbonProps) {
  const [inputValue, setInputValue] = useState('')
  const [internalRaw, setInternalRaw] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<DictSuggestion[]>([])
  const [activeSugIdx, setActiveSugIdx] = useState(-1)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)
  const [dictZhMap, setDictZhMap] = useState<Record<string, string>>({})
  const [dictVersion, setDictVersion] = useState(0)
  const dictCheckedRef = useRef<Set<string>>(new Set())
  const dictInFlightRef = useRef<Set<string>>(new Set())
  const mountedRef = useRef(true)
  const searchReqRef = useRef(0)
  const rawSnapshotRef = useRef<Map<string, PromptTagChip>>(new Map())

  const isControlledRaw = onRawOverrideChange !== undefined
  const activeRaw = isControlledRaw ? (rawOverride ?? null) : internalRaw
  const rawMode = activeRaw !== null

  const setRawValue = (val: string | null) => {
    if (isControlledRaw) onRawOverrideChange?.(val)
    else setInternalRaw(val)
  }

  const fallbackColor: ColorToken = polarity === 'negative' ? 'red' : 'cyan'

  useEffect(() => {
    mountedRef.current = true
    const onDictUpdated = () => {
      dictCheckedRef.current.clear()
      dictInFlightRef.current.clear()
      setDictZhMap({})
      setDictVersion((v) => v + 1)
    }
    window.addEventListener('koma:dict-updated', onDictUpdated)
    return () => {
      mountedRef.current = false
      window.removeEventListener('koma:dict-updated', onDictUpdated)
    }
  }, [])

  // Batch-backfill Chinese translations from the 342k offline dictionary for pasted/imported chips
  useEffect(() => {
    const missing: string[] = []
    for (const chip of chips) {
      if (chip.label_zh) continue
      const libMatch = lookupPromptTag(tagLookup, chip.text, polarity)
      if (libMatch?.label_zh) continue
      const key = chip.text.trim()
      if (!key || dictCheckedRef.current.has(key) || dictInFlightRef.current.has(key)) continue
      missing.push(key)
    }
    if (missing.length === 0) return

    const batch = missing.slice(0, 500)
    for (const k of batch) dictInFlightRef.current.add(k)

    api
      .lookupTagDict(batch)
      .then((res) => {
        // Mark as checked only after a real response arrives (safe under StrictMode & rapid chip edits)
        for (const k of batch) dictCheckedRef.current.add(k)
        if (!mountedRef.current) return
        const entries = Object.entries(res).filter(([, zh]) => Boolean(zh))
        if (entries.length === 0) return
        setDictZhMap((prev) => {
          const next = { ...prev }
          for (const [k, zh] of entries) next[k] = zh
          return next
        })
      })
      .catch(() => {
        // Transient error: leave unchecked so next render can retry
      })
      .finally(() => {
        for (const k of batch) dictInFlightRef.current.delete(k)
      })
  }, [chips, tagLookup, polarity, dictVersion])

  useEffect(() => {
    const q = inputValue.trim()
    if (!q || q.includes(',')) {
      setSuggestions([])
      setActiveSugIdx(-1)
      setDropdownOpen(false)
      return
    }
    const reqId = ++searchReqRef.current
    const qLower = q.toLowerCase()
    const qSpace = qLower.replace(/_/g, ' ')

    const scoreMatch = (tagLower: string, zhLower: string, isLocal: boolean): number => {
      if (tagLower === qSpace || (zhLower && zhLower === qLower)) return isLocal ? 0 : 1
      if (tagLower.startsWith(qSpace) || (zhLower && zhLower.startsWith(qLower))) return isLocal ? 2 : 3
      return isLocal ? 4 : 5
    }

    // Collect immediate matches from user's own curated tag library (strictly matching current polarity)
    const localHits: Array<DictSuggestion & { _score: number }> = []
    const localSeen = new Set<string>()
    for (const tag of tagLookup.values()) {
      if (tag.polarity !== polarity) continue
      const k = tag.text.toLowerCase()
      if (localSeen.has(k)) continue
      const zhLower = (tag.label_zh || '').toLowerCase()
      if (k.includes(qSpace) || (zhLower && zhLower.includes(qLower))) {
        localSeen.add(k)
        localHits.push({
          tag: tag.text,
          zh: tag.label_zh || '',
          zh_all: tag.label_zh || '',
          category_label: tag.category_name || '词库',
          local_color: tag.color_token,
          rank: -1,
          _score: scoreMatch(k, zhLower, true),
        })
      }
    }
    localHits.sort((a, b) => a._score - b._score || a.tag.length - b.tag.length)
    const topLocal = localHits.slice(0, 6)
    if (topLocal.length > 0) {
      setSuggestions(topLocal)
      setActiveSugIdx(0)
      setDropdownOpen(true)
    } else {
      setSuggestions([])
      setActiveSugIdx(-1)
      setDropdownOpen(false)
    }

    const timer = window.setTimeout(() => {
      api
        .searchTagDict(q, 12)
        .then((res) => {
          if (searchReqRef.current !== reqId) return
          // Preserve backend's exact -> prefix -> contains ranking (including Chinese synonyms in zh_all).
          // Prioritize exact & prefix hits from user's personal tag library, then keep backend order intact.
          const merged: DictSuggestion[] = []
          const seen = new Set<string>()
          const pushUnique = (item: DictSuggestion) => {
            const k = item.tag.toLowerCase()
            if (seen.has(k)) return
            seen.add(k)
            merged.push(item)
          }

          for (const item of topLocal) {
            if (item._score <= 2) pushUnique(item)
          }
          for (const item of res) {
            pushUnique(item)
          }
          for (const item of topLocal) {
            pushUnique(item)
          }

          const finalList = merged.slice(0, 12)
          setSuggestions(finalList)
          setActiveSugIdx(finalList.length > 0 ? 0 : -1)
          setDropdownOpen(finalList.length > 0)
        })
        .catch(() => {
          if (searchReqRef.current !== reqId) return
          setSuggestions(topLocal)
          setActiveSugIdx(topLocal.length > 0 ? 0 : -1)
          setDropdownOpen(topLocal.length > 0)
        })
    }, 90)
    return () => window.clearTimeout(timer)
  }, [inputValue, tagLookup, polarity])

  const insertSuggestion = (sug: DictSuggestion) => {
    const existingKeys = new Set(chips.map((c) => normalizeTagDedupKey(c.text)))
    if (!existingKeys.has(normalizeTagDedupKey(sug.tag))) {
      const libMatch = lookupPromptTag(tagLookup, sug.tag, polarity)
      onChange([
        ...chips,
        {
          text: sug.tag,
          weight: libMatch?.default_weight ?? 1.0,
          muted: false,
          label_zh: libMatch?.label_zh || sug.zh,
          color_token: libMatch?.color_token,
        },
      ])
    }
    setInputValue('')
    setSuggestions([])
    setActiveSugIdx(-1)
    setDropdownOpen(false)
  }

  const addFromInput = () => {
    const trimmed = inputValue.trim()
    if (!trimmed) return
    const parsed = parseRawPromptToChips(trimmed, tagLookup, polarity)
    if (!parsed.length) return
    const existingKeys = new Set(chips.map((c) => normalizeTagDedupKey(c.text)))
    const merged = [...chips]
    for (const item of parsed) {
      const k = normalizeTagDedupKey(item.text)
      if (!existingKeys.has(k)) {
        merged.push(item)
        existingKeys.add(k)
      }
    }
    onChange(merged)
    setInputValue('')
    setSuggestions([])
    setActiveSugIdx(-1)
    setDropdownOpen(false)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Ignore IME composition keys (e.g. Pinyin candidate selection with Enter / Arrow / Escape)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return

    if (dropdownOpen && suggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveSugIdx((prev) => (prev + 1) % suggestions.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveSugIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1))
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && activeSugIdx >= 0 && activeSugIdx < suggestions.length) {
        e.preventDefault()
        insertSuggestion(suggestions[activeSugIdx])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setDropdownOpen(false)
        setActiveSugIdx(-1)
        return
      }
    }
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      const trimmed = inputValue.trim()
      // If user hits Enter on a single CJK search word before the 90ms debounce finishes,
      // resolve via offline dictionary first instead of inserting raw Chinese text as an English tag.
      if (e.key === 'Enter' && trimmed && !trimmed.includes(',') && /[\u4e00-\u9fff]/.test(trimmed)) {
        const reqId = ++searchReqRef.current
        api
          .searchTagDict(trimmed, 1)
          .then((res) => {
            if (searchReqRef.current !== reqId) return
            if (res.length > 0) insertSuggestion(res[0])
            else addFromInput()
          })
          .catch(() => {
            if (searchReqRef.current !== reqId) return
            addFromInput()
          })
        return
      }
      addFromInput()
    } else if (e.key === 'Backspace' && !inputValue && chips.length > 0) {
      onChange(chips.slice(0, -1))
    }
  }

  const updateWeight = (idx: number, delta: number) => {
    const next = chips.map((c, i) => {
      if (i !== idx) return c
      const w = Math.max(0.2, Math.min(2.5, Math.round((c.weight + delta) * 10) / 10))
      return { ...c, weight: w }
    })
    onChange(next)
  }

  const toggleMute = (idx: number) => {
    onChange(chips.map((c, i) => (i === idx ? { ...c, muted: !c.muted } : c)))
  }

  const moveChip = (idx: number, dir: -1 | 1) => {
    const target = idx + dir
    if (target < 0 || target >= chips.length) return
    const next = [...chips]
    const [moved] = next.splice(idx, 1)
    next.splice(target, 0, moved)
    onChange(next)
  }

  const reorderChip = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= chips.length || toIdx >= chips.length) {
      return
    }
    const next = [...chips]
    const [moved] = next.splice(fromIdx, 1)
    next.splice(toIdx, 0, moved)
    onChange(next)
  }

  const removeChip = (idx: number) => {
    onChange(chips.filter((_, i) => i !== idx))
  }

  const toggleRawMode = () => {
    if (!rawMode) {
      const snap = new Map<string, PromptTagChip>()
      for (const c of chips) snap.set(c.text.toLowerCase(), c)
      rawSnapshotRef.current = snap
      setRawValue(composePromptString(chips))
    } else {
      const parsed = parseRawPromptToChips(activeRaw || '', tagLookup, polarity).map((item) => {
        const prev = rawSnapshotRef.current.get(item.text.toLowerCase())
        return prev
          ? {
              ...item,
              label_zh: item.label_zh || prev.label_zh,
              color_token: item.color_token || prev.color_token,
            }
          : item
      })
      // Preserve previously muted chips so round-tripping raw mode doesn't silently delete them
      const parsedKeys = new Set(parsed.map((c) => c.text.toLowerCase()))
      const mutedPreserved = Array.from(rawSnapshotRef.current.values()).filter(
        (c) => c.muted && !parsedKeys.has(c.text.toLowerCase()),
      )
      onChange([...parsed, ...mutedPreserved])
      setRawValue(null)
    }
  }

  const compiled = rawMode ? activeRaw || '' : composePromptString(chips)
  const activeCount = rawMode
    ? parseRawPromptToChips(activeRaw || '', tagLookup, polarity).length
    : chips.filter((c) => !c.muted).length

  return (
    <div
      className="rounded-lg border p-3"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border)',
      }}
    >
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-2">
          <span
            className="w-2 h-2 rounded-full"
            style={{ backgroundColor: polarity === 'positive' ? 'var(--tok-green)' : 'var(--tok-red)' }}
          />
          <span className="text-xs font-semibold tracking-wide" style={{ color: 'var(--text-primary)' }}>
            {title}
          </span>
          <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {rawMode ? `纯文本 · 约 ${activeCount} 项` : `${activeCount}/${chips.length} 标签`}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={toggleRawMode}
            className="btn-secondary px-2 py-0.5 text-[11px] flex items-center gap-1"
            title={rawMode ? '解析并切回标签积木视图' : '切换为纯文本直写模式（完整保留原样文本与换行）'}
          >
            <Code size={13} />
            <span>{rawMode ? '切回标签' : '纯文本'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (compiled) {
                navigator.clipboard?.writeText(compiled).catch(() => {})
                onCopy?.(compiled)
              }
            }}
            className="btn-secondary p-1"
            title="复制当前 Prompt 字符串"
          >
            <Copy size={13} />
          </button>
          {(rawMode ? Boolean(activeRaw) : chips.length > 0) && (
            <button
              type="button"
              onClick={() => {
                rawSnapshotRef.current.clear()
                onChange([])
                if (rawMode) setRawValue('')
              }}
              className="btn-secondary p-1"
              title="清空全部"
            >
              <Trash size={13} style={{ color: 'var(--tok-red)' }} />
            </button>
          )}
        </div>
      </div>

      {/* Main Content: Interactive Syntax Chips OR Raw Prompt Textarea */}
      {rawMode ? (
        <div className="space-y-2">
          <textarea
            value={activeRaw || ''}
            onChange={(e) => setRawValue(e.target.value)}
            rows={3}
            className="input-control w-full p-2.5 font-mono text-xs resize-y"
            placeholder="直接输入或粘贴任意 Booru Tag / 多行提示词，支持权重如 (silver hair:1.2)..."
          />
          <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span>直写模式：生图时按原样发送（无光标跳动），点击右上角「切回标签」可解析为积木微调。</span>
          </div>
        </div>
      ) : (
        <div
          className="relative rounded-md border p-2 min-h-[54px] flex flex-wrap items-center gap-1.5 content-start"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {chips.map((chip, idx) => {
            const libMatch = lookupPromptTag(tagLookup, chip.text, polarity)
            const tok = chip.color_token || libMatch?.color_token || fallbackColor
            const zh = chip.label_zh || libMatch?.label_zh || dictZhMap[chip.text.trim()]
            const hasWeight = Math.abs(chip.weight - 1.0) >= 0.01
            const isDragging = dragIndex === idx
            const isDropTarget = dragIndex !== null && dragOverIndex === idx && dragIndex !== idx
            const dropEdgeShadow = isDropTarget
              ? dragIndex > idx
                ? 'inset 2.5px 0 0 var(--tok-green)'
                : 'inset -2.5px 0 0 var(--tok-green)'
              : undefined

            return (
              <div
                key={`${chip.text}-${idx}`}
                draggable
                onDragStart={(e) => {
                  setDragIndex(idx)
                  setDragOverIndex(idx)
                  e.dataTransfer.effectAllowed = 'move'
                  try {
                    e.dataTransfer.setData('text/plain', String(idx))
                  } catch {
                    // ignore
                  }
                }}
                onDragOver={(e) => {
                  if (dragIndex === null) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  if (dragOverIndex !== idx) setDragOverIndex(idx)
                }}
                onDrop={(e) => {
                  if (dragIndex === null) return
                  e.preventDefault()
                  reorderChip(dragIndex, idx)
                  setDragIndex(null)
                  setDragOverIndex(null)
                }}
                onDragEnd={() => {
                  setDragIndex(null)
                  setDragOverIndex(null)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  removeChip(idx)
                }}
                className={`group relative tok-pill ${COLOR_CLASS[tok] || 'tok-cyan'} inline-flex items-center gap-1 rounded px-2 py-1 text-xs cursor-grab active:cursor-grabbing select-none`}
                style={{
                  ...(chip.muted
                    ? {
                        borderStyle: 'dashed',
                        backgroundColor: 'color-mix(in srgb, var(--pill-color) 6%, transparent)',
                      }
                    : undefined),
                  opacity: isDragging ? 0.4 : undefined,
                  boxShadow: dropEdgeShadow,
                }}
              >
                {/* Mute / Unmute toggle */}
                <button
                  type="button"
                  onClick={() => toggleMute(idx)}
                  className="inline-flex items-center gap-1 text-left focus:outline-none transition-opacity cursor-grab active:cursor-grabbing"
                  style={{ opacity: chip.muted ? 0.42 : 1 }}
                  title={
                    chip.muted
                      ? '左键重新启用 · 拖拽调整顺序 · 右键直接移除'
                      : '左键临时禁用 · 拖拽调整顺序 · 右键直接移除'
                  }
                >
                  <span
                    className={`font-mono mono-scaled font-medium ${chip.muted ? 'line-through' : ''}`}
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {chip.text}
                  </span>
                  {zh && (
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {zh}
                    </span>
                  )}
                </button>

                {/* Weight badge & stepper */}
                <span
                  className="inline-flex items-center rounded px-0.5 ml-0.5 transition-opacity"
                  style={{
                    opacity: chip.muted ? 0.42 : 1,
                    backgroundColor: hasWeight
                      ? 'color-mix(in srgb, var(--pill-color) 24%, transparent)'
                      : 'transparent',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => updateWeight(idx, -0.1)}
                    className="opacity-50 group-hover:opacity-100 p-0.5 hover:scale-110 transition-opacity"
                    title="降低权重 (-0.1)"
                    aria-label="降低权重"
                  >
                    <Minus size={10} />
                  </button>
                  {hasWeight && (
                    <span
                      className="font-mono text-[10px] font-semibold px-0.5"
                      style={{ color: 'var(--pill-color)' }}
                    >
                      {chip.weight.toFixed(1)}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => updateWeight(idx, 0.1)}
                    className="opacity-50 group-hover:opacity-100 p-0.5 hover:scale-110 transition-opacity"
                    title="提高权重 (+0.1)"
                    aria-label="提高权重"
                  >
                    <Plus size={10} />
                  </button>
                </span>

                {/* Floating hover utilities above chip: zero width change, never triggers flex-wrap flicker */}
                <div
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                  }}
                  className={`absolute bottom-full ${idx === chips.length - 1 && chips.length > 1 ? 'right-0' : 'left-0'} pb-1 z-30 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity`}
                >
                  <div
                    className="inline-flex items-center gap-0.5 rounded-md border px-1 py-0.5 shadow-lg whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                    }}
                  >
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => moveChip(idx, -1)}
                        className="p-0.5 rounded hover:bg-[var(--bg-surface-hover)] opacity-80 hover:opacity-100"
                        style={{ color: 'var(--text-primary)' }}
                        title="左移"
                      >
                        <ArrowLeft size={11} />
                      </button>
                    )}
                    {idx < chips.length - 1 && (
                      <button
                        type="button"
                        onClick={() => moveChip(idx, 1)}
                        className="p-0.5 rounded hover:bg-[var(--bg-surface-hover)] opacity-80 hover:opacity-100"
                        style={{ color: 'var(--text-primary)' }}
                        title="右移"
                      >
                        <ArrowRight size={11} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => toggleMute(idx)}
                      className="p-0.5 rounded hover:bg-[var(--bg-surface-hover)] opacity-80 hover:opacity-100"
                      style={{ color: 'var(--text-primary)' }}
                      title={chip.muted ? '启用' : '静音'}
                    >
                      {chip.muted ? <Eye size={11} /> : <EyeSlash size={11} />}
                    </button>
                    {!libMatch && onSaveTagToLibrary && (
                      <button
                        type="button"
                        onClick={() => onSaveTagToLibrary(chip.text, polarity)}
                        className="px-1.5 py-0.5 rounded text-[10px] font-medium hover:bg-[var(--bg-surface-hover)]"
                        style={{ color: 'var(--tok-green)' }}
                        title="将该新标签收录到标签库"
                      >
                        入库
                      </button>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => removeChip(idx)}
                  className="opacity-60 hover:opacity-100 p-0.5"
                  title="移除标签"
                  aria-label="移除标签"
                >
                  <X size={11} />
                </button>
              </div>
            )
          })}

          {/* Inline quick tag input with offline bilingual dictionary autocomplete */}
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={() => {
              if (suggestions.length > 0) setDropdownOpen(true)
            }}
            onBlur={() => {
              setDropdownOpen(false)
            }}
            placeholder={placeholder || '输入英文或中文搜词（如 逆光 / backli），回车添加...'}
            className="flex-1 min-w-[150px] bg-transparent border-0 outline-none text-xs font-mono px-1.5 py-0.5"
            style={{ color: 'var(--text-primary)' }}
          />
          {dropdownOpen && suggestions.length > 0 && (
            <div
              onMouseDown={(e) => e.preventDefault()}
              className="absolute left-0 right-0 top-full mt-1.5 z-50 max-h-64 overflow-y-auto rounded-md border shadow-xl py-1"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
              }}
            >
              {suggestions.map((sug, i) => {
                const isActive = i === activeSugIdx
                const catMeta = sug.category !== undefined ? DICT_CATEGORY_STYLE[sug.category] : undefined
                const badgeLabel = catMeta?.label || sug.category_label || ''
                const badgeCls = catMeta
                  ? catMeta.cls
                  : sug.local_color
                    ? COLOR_CLASS[sug.local_color]
                    : 'tok-cyan'
                const countStr = formatPostCount(sug.post_count)
                return (
                  <button
                    key={`${sug.tag}-${sug.rank}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      insertSuggestion(sug)
                    }}
                    onMouseEnter={() => setActiveSugIdx(i)}
                    className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2.5 text-xs transition-colors"
                    style={{
                      backgroundColor: isActive ? 'var(--bg-surface-hover)' : 'transparent',
                    }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {badgeLabel && (
                        <span
                          className={`tok-pill ${badgeCls} px-1.5 py-0.5 rounded text-[10px] leading-none shrink-0 font-medium`}
                        >
                          {badgeLabel}
                        </span>
                      )}
                      <span className="font-mono font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {sug.tag}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 max-w-[48%]">
                      {sug.zh && (
                        <span className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {sug.zh}
                        </span>
                      )}
                      {countStr && (
                        <span
                          className="text-[10px] font-mono shrink-0"
                          style={{ color: 'var(--text-faint)' }}
                          title={`Danbooru 图数：${sug.post_count?.toLocaleString()}`}
                        >
                          {countStr}
                        </span>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
