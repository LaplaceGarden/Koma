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
import { useState, type KeyboardEvent } from 'react'
import { composePromptString, lookupPromptTag, parseRawPromptToChips } from '../api/client'
import type { ColorToken, PromptTag, PromptTagChip } from '../types'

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

  const isControlledRaw = onRawOverrideChange !== undefined
  const activeRaw = isControlledRaw ? (rawOverride ?? null) : internalRaw
  const rawMode = activeRaw !== null

  const setRawValue = (val: string | null) => {
    if (isControlledRaw) onRawOverrideChange?.(val)
    else setInternalRaw(val)
  }

  const fallbackColor: ColorToken = polarity === 'negative' ? 'red' : 'cyan'

  const addFromInput = () => {
    const trimmed = inputValue.trim()
    if (!trimmed) return
    const parsed = parseRawPromptToChips(trimmed, tagLookup, polarity)
    if (!parsed.length) return
    const existingKeys = new Set(chips.map((c) => c.text.toLowerCase()))
    const merged = [...chips]
    for (const item of parsed) {
      if (!existingKeys.has(item.text.toLowerCase())) {
        merged.push(item)
        existingKeys.add(item.text.toLowerCase())
      }
    }
    onChange(merged)
    setInputValue('')
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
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

  const removeChip = (idx: number) => {
    onChange(chips.filter((_, i) => i !== idx))
  }

  const toggleRawMode = () => {
    if (!rawMode) {
      setRawValue(composePromptString(chips))
    } else {
      const parsed = parseRawPromptToChips(activeRaw || '', tagLookup, polarity)
      onChange(parsed)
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
          className="rounded-md border p-2 min-h-[54px] flex flex-wrap items-center gap-1.5 content-start"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {chips.map((chip, idx) => {
            const libMatch = lookupPromptTag(tagLookup, chip.text, polarity)
            const tok = chip.color_token || libMatch?.color_token || fallbackColor
            const zh = chip.label_zh || libMatch?.label_zh
            const hasWeight = Math.abs(chip.weight - 1.0) >= 0.01

            return (
              <div
                key={`${chip.text}-${idx}`}
                className={`group tok-pill ${COLOR_CLASS[tok] || 'tok-cyan'} inline-flex items-center gap-1 rounded px-2 py-1 text-xs transition-opacity`}
                style={{
                  opacity: chip.muted ? 0.42 : 1,
                }}
              >
                {/* Mute / Unmute toggle */}
                <button
                  type="button"
                  onClick={() => toggleMute(idx)}
                  className="inline-flex items-center gap-1 text-left focus:outline-none"
                  title={chip.muted ? '点击重新启用该标签' : '点击临时禁用（不删除，方便对比抽卡）'}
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
                  className="inline-flex items-center rounded px-0.5 ml-0.5"
                  style={{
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

                {/* Compact hover utilities: reorder, save if not in library, remove */}
                <span className="hidden group-hover:inline-flex items-center gap-0.5 ml-0.5">
                  {idx > 0 && (
                    <button
                      type="button"
                      onClick={() => moveChip(idx, -1)}
                      className="p-0.5 opacity-70 hover:opacity-100"
                      title="左移"
                    >
                      <ArrowLeft size={10} />
                    </button>
                  )}
                  {idx < chips.length - 1 && (
                    <button
                      type="button"
                      onClick={() => moveChip(idx, 1)}
                      className="p-0.5 opacity-70 hover:opacity-100"
                      title="右移"
                    >
                      <ArrowRight size={10} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => toggleMute(idx)}
                    className="p-0.5 opacity-70 hover:opacity-100"
                    title={chip.muted ? '启用' : '静音'}
                  >
                    {chip.muted ? <Eye size={10} /> : <EyeSlash size={10} />}
                  </button>
                  {!libMatch && onSaveTagToLibrary && (
                    <button
                      type="button"
                      onClick={() => onSaveTagToLibrary(chip.text, polarity)}
                      className="px-1 rounded text-[10px] font-medium"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--tok-green)' }}
                      title="将该新标签收录到标签库"
                    >
                      入库
                    </button>
                  )}
                </span>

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

          {/* Inline quick tag input */}
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={addFromInput}
            placeholder={placeholder || '输入标签按回车添加...'}
            className="flex-1 min-w-[130px] bg-transparent border-0 outline-none text-xs font-mono px-1.5 py-0.5"
            style={{ color: 'var(--text-primary)' }}
          />
        </div>
      )}
    </div>
  )
}
