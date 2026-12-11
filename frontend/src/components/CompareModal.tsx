import { ArrowsLeftRight, X } from '@phosphor-icons/react'
import { formatBytes, parseRawPromptToChips } from '../api/client'
import type { Artifact } from '../types'

interface CompareModalProps {
  left: Artifact | null
  right: Artifact | null
  onClose: () => void
}

export function CompareModal({ left, right, onClose }: CompareModalProps) {
  if (!left || !right) return null

  const rows: Array<{ label: string; a: string; b: string }> = [
    { label: '底模', a: left.model_name || '--', b: right.model_name || '--' },
    { label: '架构', a: left.model_arch || '--', b: right.model_arch || '--' },
    { label: '分辨率', a: `${left.width}×${left.height}`, b: `${right.width}×${right.height}` },
    { label: '步数 Steps', a: String(left.steps ?? '--'), b: String(right.steps ?? '--') },
    { label: '引导系数 CFG', a: String(left.cfg ?? '--'), b: String(right.cfg ?? '--') },
    { label: '采样器 / 调度器', a: `${left.sampler || '--'} / ${left.scheduler || '--'}`, b: `${right.sampler || '--'} / ${right.scheduler || '--'}` },
    { label: '种子 Seed', a: left.seed || '--', b: right.seed || '--' },
    { label: '体积 / 格式', a: `${formatBytes(left.file_size)} (${left.file_ext})`, b: `${formatBytes(right.file_size)} (${right.file_ext})` },
  ]

  const fmtChip = (c: { text: string; weight: number }) =>
    Math.abs(c.weight - 1) >= 0.01 ? `(${c.text}:${c.weight})` : c.text
  const tagsA = new Set(parseRawPromptToChips(left.prompt).map(fmtChip))
  const tagsB = new Set(parseRawPromptToChips(right.prompt).map(fmtChip))
  const onlyA = Array.from(tagsA).filter((t) => !tagsB.has(t))
  const onlyB = Array.from(tagsB).filter((t) => !tagsA.has(t))

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--bg-overlay)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[1320px] max-h-[92vh] rounded-xl border overflow-hidden flex flex-col"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-lg)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-4 py-3 border-b flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <ArrowsLeftRight size={18} style={{ color: 'var(--tok-cyan)' }} />
            <span className="text-sm font-semibold">并排参数对比 (A / B)</span>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              高亮标出影响画面变化的差异项
            </span>
          </div>
          <button type="button" onClick={onClose} className="btn-secondary p-1.5">
            <X size={16} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Images side by side */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[
              { tag: 'A', item: left, color: 'var(--tok-cyan)' },
              { tag: 'B', item: right, color: 'var(--tok-pink)' },
            ].map(({ tag, item, color }) => (
              <div
                key={tag}
                className="rounded-lg border overflow-hidden flex flex-col"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border)' }}
              >
                <div
                  className="px-3 py-1.5 border-b flex items-center justify-between text-xs font-mono"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                >
                  <span style={{ color }}>
                    <strong>{tag}</strong> · {item.file_name}
                  </span>
                  <span style={{ color: 'var(--text-muted)' }}>
                    {item.width}×{item.height}
                  </span>
                </div>
                <div className="h-[360px] flex items-center justify-center p-2">
                  <img
                    src={item.image_url}
                    alt={item.file_name}
                    className="max-h-full max-w-full object-contain rounded"
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Parameter Diff Table */}
          <div className="surface-card overflow-hidden">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr style={{ backgroundColor: 'var(--bg-sidebar)' }}>
                  <th className="text-left px-3 py-2 border-b font-semibold w-48 whitespace-nowrap" style={{ borderColor: 'var(--border)' }}>
                    参数项
                  </th>
                  <th className="text-left px-3 py-2 border-b font-mono" style={{ borderColor: 'var(--border)', color: 'var(--tok-cyan)' }}>
                    图 A
                  </th>
                  <th className="text-left px-3 py-2 border-b font-mono" style={{ borderColor: 'var(--border)', color: 'var(--tok-pink)' }}>
                    图 B
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const diff = r.a !== r.b
                  return (
                    <tr
                      key={r.label}
                      style={{
                        backgroundColor: diff
                          ? 'color-mix(in srgb, var(--tok-yellow) 10%, transparent)'
                          : 'transparent',
                      }}
                    >
                      <td className="px-3 py-2 border-b font-medium whitespace-nowrap" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                        <span>{r.label}</span>
                        {diff && (
                          <span
                            className="ml-1.5 px-1.5 py-0.2 rounded text-[10px] inline-block whitespace-nowrap"
                            style={{
                              backgroundColor: 'color-mix(in srgb, var(--tok-orange) 16%, transparent)',
                              color: 'var(--tok-orange)',
                            }}
                          >
                            差异
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 border-b font-mono break-all" style={{ borderColor: 'var(--border-subtle)' }}>
                        {r.a}
                      </td>
                      <td className="px-3 py-2 border-b font-mono break-all" style={{ borderColor: 'var(--border-subtle)' }}>
                        {r.b}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Prompt Tag Diff */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="surface-card p-3 space-y-2">
              <div className="text-xs font-semibold" style={{ color: 'var(--tok-cyan)' }}>
                仅 图 A 包含的提示词 ({onlyA.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {onlyA.length ? (
                  onlyA.map((t) => (
                    <span key={t} className="tok-pill tok-cyan px-2 py-0.5 rounded font-mono text-[11px]">
                      {t}
                    </span>
                  ))
                ) : (
                  <span className="text-xs" style={{ color: 'var(--text-faint)' }}>
                    两者提示词完全一致
                  </span>
                )}
              </div>
            </div>
            <div className="surface-card p-3 space-y-2">
              <div className="text-xs font-semibold" style={{ color: 'var(--tok-pink)' }}>
                仅 图 B 包含的提示词 ({onlyB.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {onlyB.length ? (
                  onlyB.map((t) => (
                    <span key={t} className="tok-pill tok-pink px-2 py-0.5 rounded font-mono text-[11px]">
                      {t}
                    </span>
                  ))
                ) : (
                  <span className="text-xs" style={{ color: 'var(--text-faint)' }}>
                    两者提示词完全一致
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
