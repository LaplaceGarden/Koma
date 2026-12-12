import {
  CheckCircle,
  Code,
  FileArrowUp,
  FlowArrow,
  FloppyDisk,
  Plus,
  Trash,
  X,
} from '@phosphor-icons/react'
import { useRef, useState } from 'react'
import { api, normalizeLoraKey } from '../api/client'
import type { ComfyWorkflow, ComfyWorkflowBindings, LoraProfile } from '../types'
import { LoraInfoCard } from './LoraInfoCard'

interface ComfyWorkflowPanelProps {
  workflows: ComfyWorkflow[]
  selectedWorkflowId: number | null
  bindingsOverride: ComfyWorkflowBindings
  overrideModel: boolean
  loraProfiles?: Map<string, LoraProfile>
  onRequestApplyLora?: (profile: LoraProfile) => void
  onInjectTriggers?: (words: string[]) => void
  onInjectRecommended?: (tags: string[]) => void
  onEditLoraProfile?: (fileName: string) => void
  onSelectWorkflow: (wf: ComfyWorkflow | null, preserveParams?: boolean) => void
  onChangeBindings: (next: ComfyWorkflowBindings) => void
  onToggleOverrideModel: (next: boolean) => void
  onRefreshWorkflows: () => void
  onNotify: (msg: string, kind?: 'success' | 'info' | 'error') => void
}

export function ComfyWorkflowPanel({
  workflows,
  selectedWorkflowId,
  bindingsOverride,
  overrideModel,
  loraProfiles,
  onRequestApplyLora,
  onInjectTriggers,
  onInjectRecommended,
  onEditLoraProfile,
  onSelectWorkflow,
  onChangeBindings,
  onToggleOverrideModel,
  onRefreshWorkflows,
  onNotify,
}: ComfyWorkflowPanelProps) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [importing, setImporting] = useState(false)
  const [pasteModalOpen, setPasteModalOpen] = useState(false)
  const [pasteName, setPasteName] = useState('')
  const [pasteDesc, setPasteDesc] = useState('')
  const [pasteJson, setPasteJson] = useState('')
  const [inspectResult, setInspectResult] = useState<{
    node_count: number
    detected_arch: string
    bindings: ComfyWorkflowBindings
  } | null>(null)
  const [inspectError, setInspectError] = useState('')

  const activeWf = workflows.find((w) => w.id === selectedWorkflowId) || null
  const mergedBindings: ComfyWorkflowBindings = {
    ...(activeWf?.bindings || {}),
    ...bindingsOverride,
  }

  const handleFileImport = async (file: File) => {
    setImporting(true)
    try {
      const res = await api.importWorkflowFile(file, '', '', true)
      if (res.workflow) {
        onRefreshWorkflows()
        onSelectWorkflow(res.workflow)
        onNotify(
          `已导入 ComfyUI 工作流「${res.workflow.name}」（自动识别 ${res.workflow.node_count} 个节点）`,
          'success',
        )
      }
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setImporting(false)
    }
  }

  const handleInspectPaste = async () => {
    setInspectError('')
    setInspectResult(null)
    if (!pasteJson.trim()) return
    try {
      const res = await api.inspectWorkflow(pasteJson)
      setInspectResult({
        node_count: res.node_count,
        detected_arch: res.detected_arch,
        bindings: res.bindings,
      })
    } catch (err) {
      setInspectError((err as Error).message)
    }
  }

  const handleSavePasted = async () => {
    if (!pasteName.trim() || !pasteJson.trim()) {
      onNotify('请填写工作流名称与 API 格式 JSON', 'error')
      return
    }
    try {
      const created = await api.createWorkflow({
        name: pasteName.trim(),
        description: pasteDesc.trim(),
        workflow_json: pasteJson,
      })
      setPasteModalOpen(false)
      setPasteName('')
      setPasteDesc('')
      setPasteJson('')
      setInspectResult(null)
      setInspectError('')
      onRefreshWorkflows()
      onSelectWorkflow(created)
      onNotify(`已保存工作流「${created.name}」`, 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const saveBindingChanges = async () => {
    if (!activeWf) return
    try {
      const updated = await api.updateWorkflow(activeWf.id, { bindings: mergedBindings })
      onRefreshWorkflows()
      onSelectWorkflow(updated, true)
      onNotify('节点映射已保存', 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const handleDeleteWf = async (wf: ComfyWorkflow) => {
    if (!window.confirm(`确认删除已保存的工作流「${wf.name}」？`)) return
    try {
      await api.deleteWorkflow(wf.id)
      if (selectedWorkflowId === wf.id) onSelectWorkflow(null)
      onRefreshWorkflows()
      onNotify(`已删除工作流「${wf.name}」`, 'info')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  return (
    <div
      className="rounded-lg border p-3 space-y-3"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: dragOver ? 'var(--tok-green)' : 'color-mix(in srgb, var(--tok-purple) 55%, var(--border))',
      }}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        const file = e.dataTransfer.files?.[0]
        if (file) handleFileImport(file)
      }}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <FlowArrow size={16} style={{ color: 'var(--tok-purple)' }} />
          <span className="text-xs font-semibold">ComfyUI 自定义工作流执行器</span>
          {activeWf && (
            <span className="tok-pill tok-purple px-1.5 py-0.2 rounded font-mono text-[10px]">
              {activeWf.node_count} 节点
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={importing}
            onClick={() => fileRef.current?.click()}
            className="btn-primary px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
            title="支持直接导入 ComfyUI Save(API Format) JSON，或直接拖入任意 ComfyUI 生成的原图 PNG 自动提取工作流！"
          >
            <FileArrowUp size={13} />
            <span>{importing ? '解析中...' : '导入 .json / 原图 .png'}</span>
          </button>
          <button
            type="button"
            onClick={() => setPasteModalOpen(true)}
            className="btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
          >
            <Plus size={12} />
            <span>粘贴 JSON</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,.png,application/json,image/png"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) handleFileImport(f)
              e.target.value = ''
            }}
          />
        </div>
      </div>

      {/* Workflow Selector Row */}
      <div className="flex items-center gap-2">
        <select
          value={selectedWorkflowId ?? ''}
          onChange={(e) => {
            const id = Number(e.target.value)
            const found = workflows.find((w) => w.id === id) || null
            onSelectWorkflow(found)
          }}
          className="input-control flex-1 min-w-0 px-2.5 py-1.5 text-xs font-medium truncate"
        >
          <option value="">-- 请选择已保存的 ComfyUI 工作流，或拖入 .json / .png 导入 --</option>
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.is_builtin ? '[模板] ' : '[我的] '}
              {w.name} ({w.node_count} 节点)
            </option>
          ))}
        </select>

        {activeWf && !activeWf.is_builtin && (
          <button
            type="button"
            onClick={() => handleDeleteWf(activeWf)}
            className="btn-danger p-1.5"
            title="删除该工作流"
          >
            <Trash size={14} />
          </button>
        )}
      </div>

      {/* Smart Node Auto-Binding Summary */}
      {activeWf ? (
        <div
          className="p-2.5 rounded-md border space-y-2.5"
          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--tok-green)' }}>
              <CheckCircle size={14} weight="fill" />
              <span>已自动识别参数注入节点（保留原工作流中的放大/修脸/ControlNet 等其余节点不变）</span>
            </span>
            <button
              type="button"
              onClick={saveBindingChanges}
              className="text-[11px] inline-flex items-center gap-1 hover:underline"
              style={{ color: 'var(--tok-cyan)' }}
            >
              <FloppyDisk size={12} />
              <span>保存节点映射</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2 text-[11px]">
            <div className="min-w-0">
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                正向 Prompt 节点
              </label>
              <select
                value={mergedBindings.positive_node || ''}
                onChange={(e) => {
                  const cand = activeWf.text_candidates.find((c) => c.id === e.target.value)
                  onChangeBindings({
                    ...mergedBindings,
                    positive_node: e.target.value,
                    positive_field: cand?.field || 'text',
                  })
                }}
                className="input-control w-full min-w-0 px-2 py-1 text-[11px] font-mono truncate"
              >
                <option value="">不覆盖</option>
                {activeWf.text_candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.id} {c.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                负向 Negative 节点
              </label>
              <select
                value={mergedBindings.negative_node || ''}
                onChange={(e) => {
                  const cand = activeWf.text_candidates.find((c) => c.id === e.target.value)
                  onChangeBindings({
                    ...mergedBindings,
                    negative_node: e.target.value,
                    negative_field: cand?.field || 'text',
                  })
                }}
                className="input-control w-full min-w-0 px-2 py-1 text-[11px] font-mono truncate"
              >
                <option value="">不覆盖</option>
                {activeWf.text_candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.id} {c.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                采样器 KSampler 节点
              </label>
              <select
                value={mergedBindings.sampler_node || ''}
                onChange={(e) =>
                  onChangeBindings({ ...mergedBindings, sampler_node: e.target.value })
                }
                className="input-control w-full min-w-0 px-2 py-1 text-[11px] font-mono truncate"
              >
                <option value="">不覆盖</option>
                {activeWf.sampler_candidates.map((nid) => {
                  const n = activeWf.nodes.find((x) => x.id === nid)
                  return (
                    <option key={nid} value={nid}>
                      #{nid} {n?.title || 'KSampler'}
                    </option>
                  )
                })}
              </select>
            </div>

            <div className="min-w-0">
              <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                分辨率 Latent 节点
              </label>
              <select
                value={mergedBindings.latent_node || ''}
                onChange={(e) =>
                  onChangeBindings({ ...mergedBindings, latent_node: e.target.value })
                }
                className="input-control w-full min-w-0 px-2 py-1 text-[11px] font-mono truncate"
              >
                <option value="">不覆盖</option>
                {activeWf.latent_candidates.map((nid) => {
                  const n = activeWf.nodes.find((x) => x.id === nid)
                  return (
                    <option key={nid} value={nid}>
                      #{nid} {n?.title || 'Latent'}
                    </option>
                  )
                })}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={overrideModel}
                onChange={(e) => onToggleOverrideModel(e.target.checked)}
              />
              <span>同时用右侧选中的底模覆盖工作流内置模型（默认关闭，保留原工作流底模/LoRA）</span>
            </label>
            {activeWf.detected_params.model_name && (
              <span className="font-mono text-[10px] truncate max-w-[260px]" style={{ color: 'var(--text-faint)' }}>
                内置底模: {activeWf.detected_params.model_name}
              </span>
            )}
          </div>

          {/* Detected Workflow LoRAs: Live Description & Quick Trigger Injection */}
          {activeWf.detected_loras && activeWf.detected_loras.length > 0 && onInjectTriggers && onInjectRecommended && onEditLoraProfile && (
            <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                工作流内置 LoRA 实时说明与触发词
              </div>
              <div className="space-y-1.5">
                {activeWf.detected_loras.map((lname) => {
                  const normKey = normalizeLoraKey(lname)
                  const prof = loraProfiles?.get(normKey)
                  return (
                    <LoraInfoCard
                      key={normKey}
                      fileName={normKey}
                      profile={prof}
                      onRequestApplyAll={onRequestApplyLora}
                      onInjectTriggers={onInjectTriggers}
                      onInjectRecommended={onInjectRecommended}
                      onEdit={onEditLoraProfile}
                      compact
                    />
                  )
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          className="p-3 rounded-md border border-dashed text-center text-xs space-y-1"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-input)', color: 'var(--text-muted)' }}
        >
          <div>
            直接将 Windows 上的 <strong>ComfyUI API 格式 .json</strong> 或 <strong>任意 ComfyUI 生成的原图 .png</strong> 拖放到此处即可入库！
          </div>
          <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
            提示：从原图 PNG 提取工作流无需在 ComfyUI 开启 Dev Mode，零门槛复现整套节点图。
          </div>
        </div>
      )}

      {/* Paste JSON Modal */}
      {pasteModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          onClick={() => setPasteModalOpen(false)}
        >
          <div className="surface-card w-full max-w-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold flex items-center gap-1.5">
                <Code size={16} style={{ color: 'var(--tok-purple)' }} />
                <span>粘贴 ComfyUI API 格式工作流 JSON</span>
              </span>
              <button type="button" onClick={() => setPasteModalOpen(false)} className="btn-secondary p-1">
                <X size={14} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-medium mb-1">工作流名称 *</label>
                <input
                  type="text"
                  value={pasteName}
                  onChange={(e) => setPasteName(e.target.value)}
                  placeholder="例如：我的 Illustrious 高清修脸流"
                  className="input-control w-full px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">简短说明</label>
                <input
                  type="text"
                  value={pasteDesc}
                  onChange={(e) => setPasteDesc(e.target.value)}
                  placeholder="例如：含 FaceDetailer + 2x Upscale"
                  className="input-control w-full px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium">API 格式 JSON（ComfyUI → Save API Format）</label>
                <button
                  type="button"
                  onClick={handleInspectPaste}
                  className="text-[11px] hover:underline"
                  style={{ color: 'var(--tok-cyan)' }}
                >
                  预检节点映射
                </button>
              </div>
              <textarea
                rows={8}
                value={pasteJson}
                onChange={(e) => setPasteJson(e.target.value)}
                placeholder='{"3": {"class_type": "KSampler", "inputs": {...}}, ...}'
                className="input-control w-full p-2.5 font-mono text-[11px]"
              />
            </div>

            {inspectError && (
              <div
                className="p-2.5 rounded border text-xs whitespace-pre-line"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--tok-red) 12%, transparent)',
                  borderColor: 'var(--tok-red)',
                  color: 'var(--tok-red)',
                }}
              >
                {inspectError}
              </div>
            )}

            {inspectResult && (
              <div
                className="p-2.5 rounded border text-xs font-mono"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--tok-green) 12%, transparent)',
                  borderColor: 'var(--tok-green)',
                  color: 'var(--tok-green)',
                }}
              >
                校验通过！共 {inspectResult.node_count} 个节点 · 识别架构: {inspectResult.detected_arch} · 正向节点 #{inspectResult.bindings.positive_node || '未检出'} · 采样器 #{inspectResult.bindings.sampler_node || '未检出'}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPasteModalOpen(false)} className="btn-secondary px-3 py-1.5 text-xs">
                取消
              </button>
              <button type="button" onClick={handleSavePasted} className="btn-primary px-4 py-1.5 text-xs">
                保存并启用工作流
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
