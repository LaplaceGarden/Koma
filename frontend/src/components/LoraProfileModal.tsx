import { MagicWand, Sparkle, X } from '@phosphor-icons/react'
import { useState } from 'react'
import { api } from '../api/client'
import type { LoraProfile } from '../types'

interface LoraProfileModalProps {
  fileName: string
  initial?: LoraProfile
  onClose: () => void
  onSaved: (profile: LoraProfile) => void
  onNotify: (msg: string, kind?: 'success' | 'info' | 'error') => void
}

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,\n，]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function LoraProfileModal({
  fileName,
  initial,
  onClose,
  onSaved,
  onNotify,
}: LoraProfileModalProps) {
  const defaultDisplay = (fileName.split(/[/\\]/).pop() || fileName).replace(/\.safetensors$/i, '')
  const [displayName, setDisplayName] = useState(initial?.display_name || defaultDisplay)
  const [modelArch, setModelArch] = useState(initial?.model_arch || 'illustrious')
  const [recWeight, setRecWeight] = useState(initial?.recommended_weight ?? 0.8)
  const [triggersText, setTriggersText] = useState((initial?.trigger_words || []).join(', '))
  const [recTagsText, setRecTagsText] = useState((initial?.recommended_tags || []).join(', '))
  const [recSteps, setRecSteps] = useState(initial?.recommended_params?.steps ? String(initial.recommended_params.steps) : '')
  const [recCfg, setRecCfg] = useState(initial?.recommended_params?.cfg !== undefined ? String(initial.recommended_params.cfg) : '')
  const [recSampler, setRecSampler] = useState(initial?.recommended_params?.sampler || '')
  const [recScheduler, setRecScheduler] = useState(initial?.recommended_params?.scheduler || '')
  const [recWidth, setRecWidth] = useState(initial?.recommended_params?.width ? String(initial.recommended_params.width) : '')
  const [recHeight, setRecHeight] = useState(initial?.recommended_params?.height ? String(initial.recommended_params.height) : '')
  const [notes, setNotes] = useState(initial?.notes || '')
  const [saving, setSaving] = useState(false)
  const [detecting, setDetecting] = useState(false)

  const handleAutoDetect = async () => {
    setDetecting(true)
    try {
      const res = await api.autoDetectLoraProfiles({
        file_name: fileName,
        fetch_civitai: true,
        overwrite: true,
        dry_run: true,
      })
      const p = res.profiles?.[0]
      if (p) {
        setDisplayName(p.display_name)
        setModelArch(p.model_arch)
        setRecWeight(p.recommended_weight)
        setTriggersText(p.trigger_words.join(', '))
        setRecTagsText(p.recommended_tags.join(', '))
        if (p.recommended_params?.steps) setRecSteps(String(p.recommended_params.steps))
        if (p.recommended_params?.cfg !== undefined) setRecCfg(String(p.recommended_params.cfg))
        if (p.recommended_params?.sampler) setRecSampler(p.recommended_params.sampler)
        if (p.recommended_params?.scheduler) setRecScheduler(p.recommended_params.scheduler)
        if (p.recommended_params?.width) setRecWidth(String(p.recommended_params.width))
        if (p.recommended_params?.height) setRecHeight(String(p.recommended_params.height))
        if (p.notes) setNotes(p.notes)
        onNotify('已识别并填入表单（未写入数据库），请确认后点击「保存档案」生效', 'info')
      }
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setDetecting(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const recParams: Record<string, string | number> = {}
      if (recSteps.trim() && Number.isFinite(Number(recSteps))) recParams.steps = Math.round(Number(recSteps))
      if (recCfg.trim() && Number.isFinite(Number(recCfg))) recParams.cfg = Number(recCfg)
      if (recSampler.trim()) recParams.sampler = recSampler.trim()
      if (recScheduler.trim()) recParams.scheduler = recScheduler.trim()
      if (recWidth.trim() && Number.isFinite(Number(recWidth))) recParams.width = Math.round(Number(recWidth))
      if (recHeight.trim() && Number.isFinite(Number(recHeight))) recParams.height = Math.round(Number(recHeight))
      if (initial?.recommended_params?.clip_type) recParams.clip_type = initial.recommended_params.clip_type

      const saved = await api.upsertLoraProfile(fileName, {
        display_name: displayName.trim() || fileName.replace(/\.safetensors$/i, ''),
        model_arch: modelArch,
        recommended_weight: Number(recWeight) || 0.8,
        trigger_words: splitCsv(triggersText),
        recommended_tags: splitCsv(recTagsText),
        recommended_params: recParams,
        notes: notes.trim(),
      })
      onSaved(saved)
      onNotify(`已保存 LoRA 档案「${saved.display_name}」`, 'success')
      onClose()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--bg-overlay)' }}
      onClick={onClose}
    >
      <div className="surface-card w-full max-w-lg p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold flex items-center gap-1.5">
              <Sparkle size={15} style={{ color: 'var(--tok-cyan)' }} />
              <span>配置 LoRA 实时说明与触发词</span>
            </div>
            <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {fileName}
            </div>
          </div>
          <button type="button" onClick={onClose} className="btn-secondary p-1 shrink-0">
            <X size={14} />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium mb-1">显示名称 / 别名</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="input-control w-full px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">适用架构</label>
            <select
              value={modelArch}
              onChange={(e) => setModelArch(e.target.value)}
              className="input-control w-full px-2 py-1.5 text-xs"
            >
              <option value="illustrious">Illustrious / SDXL</option>
              <option value="anima">Anima 2B</option>
              <option value="sd15">SD 1.5</option>
              <option value="unknown">未指定</option>
            </select>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="font-medium">推荐权重</span>
            <span className="font-mono" style={{ color: 'var(--tok-cyan)' }}>
              {recWeight.toFixed(2)}
            </span>
          </div>
          <input
            type="range"
            min={-1}
            max={2}
            step={0.05}
            value={recWeight}
            onChange={(e) => setRecWeight(Number(e.target.value))}
            className="w-full accent-[var(--tok-cyan)]"
          />
        </div>

        <div>
          <label className="block text-xs font-medium mb-1">核心触发词（逗号分隔，一键插入正向开头）</label>
          <input
            type="text"
            value={triggersText}
            onChange={(e) => setTriggersText(e.target.value)}
            placeholder="例如：@dopo2 或 jiaran, fuzhuang02"
            className="input-control w-full px-2.5 py-1.5 text-xs font-mono"
          />
        </div>

        <div>
          <label className="block text-xs font-medium mb-1">推荐搭配提示词（逗号分隔，一键追加）</label>
          <textarea
            rows={2}
            value={recTagsText}
            onChange={(e) => setRecTagsText(e.target.value)}
            placeholder="例如：score 9, score 8, fox ears, red nails"
            className="input-control w-full px-2.5 py-1.5 text-xs font-mono"
          />
        </div>

        <div>
          <label className="block text-xs font-medium mb-1">推荐采样参数（可选，用于「一键应用推荐」）</label>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
            <input
              type="number"
              value={recSteps}
              onChange={(e) => setRecSteps(e.target.value)}
              placeholder="步数 28"
              title="推荐步数 (Steps)"
              className="input-control px-2 py-1 text-[11px] font-mono"
            />
            <input
              type="number"
              step={0.5}
              value={recCfg}
              onChange={(e) => setRecCfg(e.target.value)}
              placeholder="CFG 5.5"
              title="推荐 CFG"
              className="input-control px-2 py-1 text-[11px] font-mono"
            />
            <input
              type="text"
              value={recSampler}
              onChange={(e) => setRecSampler(e.target.value)}
              placeholder="采样器"
              title="推荐采样器（如 euler_ancestral / er_sde）"
              className="input-control px-2 py-1 text-[11px] font-mono"
            />
            <input
              type="text"
              value={recScheduler}
              onChange={(e) => setRecScheduler(e.target.value)}
              placeholder="调度器"
              title="推荐调度器（如 normal / simple）"
              className="input-control px-2 py-1 text-[11px] font-mono"
            />
            <input
              type="number"
              step={64}
              value={recWidth}
              onChange={(e) => setRecWidth(e.target.value)}
              placeholder="宽 832"
              title="推荐宽度"
              className="input-control px-2 py-1 text-[11px] font-mono"
            />
            <input
              type="number"
              step={64}
              value={recHeight}
              onChange={(e) => setRecHeight(e.target.value)}
              placeholder="高 1216"
              title="推荐高度"
              className="input-control px-2 py-1 text-[11px] font-mono"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium mb-1">实时使用说明 / 注意事项</label>
          <textarea
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="记录推荐采样器、步数、权重范围或踩坑提示…"
            className="input-control w-full px-2.5 py-1.5 text-xs"
          />
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={handleAutoDetect}
            disabled={detecting}
            className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5"
            title="读取本地 safetensors 元数据并尝试按哈希匹配 Civitai 官方触发词"
          >
            <MagicWand size={13} style={{ color: 'var(--tok-purple)' }} />
            <span>{detecting ? '识别中...' : '自动识别 (本地/Civitai)'}</span>
          </button>

          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn-secondary px-3 py-1.5 text-xs">
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="btn-primary px-3.5 py-1.5 text-xs"
            >
              {saving ? '保存中...' : '保存档案'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
