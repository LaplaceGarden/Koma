import { ArrowRight, CheckCircle, SlidersHorizontal, X } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import type { LoraProfile, LoraRecommendedParams } from '../types'

export interface CurrentStudioParams {
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  width: number
  height: number
  clipType: string
  loraWeight?: number
}

export interface LoraApplySelection {
  applyWeight: boolean
  applyTriggers: boolean
  applyRecommendedTags: boolean
  applySamplingParams: boolean
}

interface LoraApplyConfirmModalProps {
  profile: LoraProfile
  currentParams: CurrentStudioParams
  existingPositiveLower: Set<string>
  canSetWeight: boolean
  onCancel: () => void
  onConfirm: (selection: LoraApplySelection) => void
}

export function LoraApplyConfirmModal({
  profile,
  currentParams,
  existingPositiveLower,
  canSetWeight,
  onCancel,
  onConfirm,
}: LoraApplyConfirmModalProps) {
  const recParams: LoraRecommendedParams = profile.recommended_params || {}

  const triggerPreview = useMemo(
    () =>
      (profile.trigger_words || []).map((t) => ({
        text: t,
        exists: existingPositiveLower.has(t.toLowerCase()),
      })),
    [profile.trigger_words, existingPositiveLower],
  )
  const newTriggerCount = triggerPreview.filter((x) => !x.exists).length

  const recTagPreview = useMemo(
    () =>
      (profile.recommended_tags || []).map((t) => ({
        text: t,
        exists: existingPositiveLower.has(t.toLowerCase()),
      })),
    [profile.recommended_tags, existingPositiveLower],
  )
  const newRecTagCount = recTagPreview.filter((x) => !x.exists).length

  const weightChanged =
    canSetWeight &&
    currentParams.loraWeight !== undefined &&
    Math.abs(currentParams.loraWeight - profile.recommended_weight) >= 0.01

  const paramDiffs = useMemo(() => {
    const rows: Array<{ label: string; before: string; after: string; changed: boolean }> = []
    if (recParams.steps !== undefined) {
      rows.push({
        label: '采样步数 (Steps)',
        before: String(currentParams.steps),
        after: String(recParams.steps),
        changed: currentParams.steps !== recParams.steps,
      })
    }
    if (recParams.cfg !== undefined) {
      rows.push({
        label: '引导系数 (CFG)',
        before: String(currentParams.cfg),
        after: String(recParams.cfg),
        changed: Math.abs(currentParams.cfg - recParams.cfg) >= 0.05,
      })
    }
    if (recParams.sampler) {
      rows.push({
        label: '采样器 (Sampler)',
        before: currentParams.sampler,
        after: recParams.sampler,
        changed: currentParams.sampler !== recParams.sampler,
      })
    }
    if (recParams.scheduler) {
      rows.push({
        label: '调度器 (Scheduler)',
        before: currentParams.scheduler,
        after: recParams.scheduler,
        changed: currentParams.scheduler !== recParams.scheduler,
      })
    }
    if (recParams.width !== undefined && recParams.height !== undefined) {
      const beforeRes = `${currentParams.width}×${currentParams.height}`
      const afterRes = `${recParams.width}×${recParams.height}`
      rows.push({
        label: '画布分辨率',
        before: beforeRes,
        after: afterRes,
        changed: beforeRes !== afterRes,
      })
    }
    if (recParams.clip_type && (profile.model_arch === 'anima' || profile.model_arch === 'anima_turbo')) {
      rows.push({
        label: 'CLIP 类型 (Anima)',
        before: currentParams.clipType,
        after: recParams.clip_type,
        changed: currentParams.clipType !== recParams.clip_type,
      })
    }
    return rows
  }, [recParams, currentParams, profile.model_arch])

  const [applyWeight, setApplyWeight] = useState(weightChanged)
  const [applyTriggers, setApplyTriggers] = useState(newTriggerCount > 0)
  const [applyRecommendedTags, setApplyRecommendedTags] = useState(false)
  const [applySamplingParams, setApplySamplingParams] = useState(paramDiffs.some((r) => r.changed))

  const nothingSelected = !applyWeight && !applyTriggers && !applyRecommendedTags && !applySamplingParams

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--bg-overlay)' }}
      onClick={onCancel}
    >
      <div
        className="surface-card w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="min-w-0">
            <div className="text-sm font-semibold flex items-center gap-1.5">
              <SlidersHorizontal size={15} style={{ color: 'var(--tok-green)' }} />
              <span>确认应用 LoRA 推荐配置</span>
            </div>
            <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {profile.display_name}（<span className="font-mono">{profile.file_name}</span>）
            </div>
          </div>
          <button type="button" onClick={onCancel} className="btn-secondary p-1 shrink-0">
            <X size={14} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            请确认以下将要写入工作台的项目（可自由勾选或取消单项，已存在的提示词会自动去重跳过）：
          </div>

          {/* 1. LoRA Weight */}
          {canSetWeight && (
            <label
              className="flex items-start gap-2.5 p-2.5 rounded-md border cursor-pointer"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
            >
              <input
                type="checkbox"
                checked={applyWeight}
                onChange={(e) => setApplyWeight(e.target.checked)}
                className="mt-0.5"
              />
              <div className="flex-1 min-w-0">
                <div className="font-medium flex items-center justify-between gap-2">
                  <span>调整 LoRA 权重</span>
                  {weightChanged ? (
                    <span className="font-mono text-[11px] inline-flex items-center gap-1">
                      <span style={{ color: 'var(--text-muted)' }}>{currentParams.loraWeight?.toFixed(2)}</span>
                      <ArrowRight size={11} style={{ color: 'var(--text-faint)' }} />
                      <strong style={{ color: 'var(--tok-orange)' }}>{profile.recommended_weight.toFixed(2)}</strong>
                    </span>
                  ) : (
                    <span className="text-[10px]" style={{ color: 'var(--tok-green)' }}>
                      已是推荐值 ({profile.recommended_weight.toFixed(2)})
                    </span>
                  )}
                </div>
              </div>
            </label>
          )}

          {/* 2. Trigger Words */}
          {triggerPreview.length > 0 && (
            <label
              className="flex items-start gap-2.5 p-2.5 rounded-md border cursor-pointer"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
            >
              <input
                type="checkbox"
                checked={applyTriggers}
                onChange={(e) => setApplyTriggers(e.target.checked)}
                className="mt-0.5"
              />
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="font-medium flex items-center justify-between gap-2">
                  <span>插入核心触发词（正向提示词开头）</span>
                  <span className="text-[10px] font-mono" style={{ color: 'var(--tok-cyan)' }}>
                    新增 {newTriggerCount} 项
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {triggerPreview.map((item) => (
                    <span
                      key={item.text}
                      className="px-1.5 py-0.5 rounded font-mono text-[10px] border"
                      style={{
                        backgroundColor: item.exists
                          ? 'transparent'
                          : 'color-mix(in srgb, var(--tok-cyan) 14%, transparent)',
                        borderColor: item.exists
                          ? 'var(--border-subtle)'
                          : 'color-mix(in srgb, var(--tok-cyan) 40%, transparent)',
                        color: item.exists ? 'var(--text-faint)' : 'var(--tok-cyan)',
                        textDecoration: item.exists ? 'line-through' : 'none',
                      }}
                    >
                      {item.exists ? `${item.text} (已有)` : `+ ${item.text}`}
                    </span>
                  ))}
                </div>
              </div>
            </label>
          )}

          {/* 3. Recommended Sampling Parameters */}
          {paramDiffs.length > 0 && (
            <label
              className="flex items-start gap-2.5 p-2.5 rounded-md border cursor-pointer"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
            >
              <input
                type="checkbox"
                checked={applySamplingParams}
                onChange={(e) => setApplySamplingParams(e.target.checked)}
                className="mt-0.5"
              />
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="font-medium flex items-center justify-between gap-2">
                  <span>应用推荐采样与画布参数</span>
                  <span className="text-[10px] font-mono" style={{ color: 'var(--tok-green)' }}>
                    {paramDiffs.filter((r) => r.changed).length} 项变更
                  </span>
                </div>
                <div className="space-y-1">
                  {paramDiffs.map((row) => (
                    <div
                      key={row.label}
                      className="flex items-center justify-between gap-2 text-[11px] font-mono"
                    >
                      <span className="font-sans" style={{ color: 'var(--text-muted)' }}>
                        {row.label}
                      </span>
                      {row.changed ? (
                        <span className="inline-flex items-center gap-1">
                          <span style={{ color: 'var(--text-faint)' }}>{row.before}</span>
                          <ArrowRight size={10} style={{ color: 'var(--text-faint)' }} />
                          <strong style={{ color: 'var(--tok-green)' }}>{row.after}</strong>
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-faint)' }}>{row.after} (不变)</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </label>
          )}

          {/* 4. Optional Recommended Tags */}
          {recTagPreview.length > 0 && (
            <label
              className="flex items-start gap-2.5 p-2.5 rounded-md border cursor-pointer"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
            >
              <input
                type="checkbox"
                checked={applyRecommendedTags}
                onChange={(e) => setApplyRecommendedTags(e.target.checked)}
                className="mt-0.5"
              />
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="font-medium flex items-center justify-between gap-2">
                  <span>同时追加推荐搭配词（正向提示词末尾，可选）</span>
                  <span className="text-[10px] font-mono" style={{ color: 'var(--tok-purple)' }}>
                    新增 {newRecTagCount} 项
                  </span>
                </div>
                <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                  {recTagPreview.map((item) => (
                    <span
                      key={item.text}
                      className="px-1.5 py-0.5 rounded font-mono text-[10px] border"
                      style={{
                        backgroundColor: item.exists
                          ? 'transparent'
                          : 'color-mix(in srgb, var(--tok-purple) 14%, transparent)',
                        borderColor: item.exists
                          ? 'var(--border-subtle)'
                          : 'color-mix(in srgb, var(--tok-purple) 35%, transparent)',
                        color: item.exists ? 'var(--text-faint)' : 'var(--tok-purple)',
                      }}
                    >
                      {item.exists ? `${item.text} (已有)` : `+ ${item.text}`}
                    </span>
                  ))}
                </div>
              </div>
            </label>
          )}

          {profile.notes && (
            <div
              className="p-2 rounded text-[11px] leading-relaxed border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              备注参考：{profile.notes}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-4 py-3 border-t flex items-center justify-end gap-2 shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <button type="button" onClick={onCancel} className="btn-secondary px-3 py-1.5 text-xs">
            取消
          </button>
          <button
            type="button"
            disabled={nothingSelected}
            onClick={() =>
              onConfirm({
                applyWeight,
                applyTriggers,
                applyRecommendedTags,
                applySamplingParams,
              })
            }
            className="btn-primary px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <CheckCircle size={14} weight="fill" />
            <span>确认应用所选项</span>
          </button>
        </div>
      </div>
    </div>
  )
}
