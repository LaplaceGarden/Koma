import { Lightning, MagicWand, PencilSimple, Plus, SlidersHorizontal, Warning } from '@phosphor-icons/react'
import type { LoraProfile, ModelArch } from '../types'

interface LoraInfoCardProps {
  fileName: string
  profile?: LoraProfile
  currentArch?: ModelArch
  currentWeight?: number
  onApplyWeight?: (w: number) => void
  onRequestApplyAll?: (profile: LoraProfile) => void
  onInjectTriggers: (words: string[]) => void
  onInjectRecommended: (tags: string[]) => void
  onEdit: (fileName: string) => void
  compact?: boolean
}

function archLabel(arch: string): string {
  if (arch === 'illustrious') return 'Illustrious'
  if (arch === 'anima' || arch === 'anima_turbo') return 'Anima'
  if (arch === 'sd15') return 'SD 1.5'
  return '未标架构'
}

function isArchMismatch(loraArch: string | undefined, currentArch: ModelArch | undefined): boolean {
  if (!loraArch || loraArch === 'unknown' || !currentArch || currentArch === 'custom') return false
  if (currentArch === 'anima' || currentArch === 'anima_turbo') {
    return loraArch !== 'anima' && loraArch !== 'anima_turbo'
  }
  return loraArch !== currentArch
}

export function LoraInfoCard({
  fileName,
  profile,
  currentArch,
  currentWeight,
  onApplyWeight,
  onRequestApplyAll,
  onInjectTriggers,
  onInjectRecommended,
  onEdit,
  compact = false,
}: LoraInfoCardProps) {
  const mismatch = isArchMismatch(profile?.model_arch, currentArch)
  const triggers = profile?.trigger_words || []
  const recTags = profile?.recommended_tags || []
  const recParams = profile?.recommended_params || {}
  const recParamChips: string[] = []
  if (recParams.steps) recParamChips.push(`${recParams.steps}步`)
  if (recParams.cfg !== undefined) recParamChips.push(`CFG ${recParams.cfg}`)
  if (recParams.sampler) recParamChips.push(recParams.sampler)
  if (recParams.width && recParams.height) recParamChips.push(`${recParams.width}×${recParams.height}`)
  const recWeight = profile?.recommended_weight
  const weightDiffers =
    onApplyWeight !== undefined &&
    recWeight !== undefined &&
    currentWeight !== undefined &&
    Math.abs(currentWeight - recWeight) >= 0.04

  if (!profile) {
    return (
      <div
        className="rounded px-2 py-1.5 text-[11px] flex items-center justify-between gap-2 border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        <span className="truncate">暂无此 LoRA 说明与触发词档案</span>
        <button
          type="button"
          onClick={() => onEdit(fileName)}
          className="inline-flex items-center gap-1 shrink-0 font-medium hover:underline"
          style={{ color: 'var(--tok-cyan)' }}
        >
          <PencilSimple size={11} />
          <span>配置 / 识别</span>
        </button>
      </div>
    )
  }

  return (
    <div
      className={`rounded border ${compact ? 'px-2 py-1.5 space-y-1.5' : 'px-2.5 py-2 space-y-1.5'}`}
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: mismatch
          ? 'color-mix(in srgb, var(--tok-red) 60%, var(--border))'
          : 'color-mix(in srgb, var(--tok-cyan) 35%, var(--border-subtle))',
      }}
    >
      {/* Header: Display Name + Arch Badge + Edit */}
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--text-primary)' }} title={profile.display_name}>
            {profile.display_name}
          </span>
          <span
            className="px-1.5 py-0.2 rounded font-mono text-[10px] shrink-0"
            style={{
              backgroundColor: mismatch
                ? 'color-mix(in srgb, var(--tok-red) 18%, transparent)'
                : profile.model_arch === 'anima'
                  ? 'color-mix(in srgb, var(--tok-purple) 18%, transparent)'
                  : 'color-mix(in srgb, var(--tok-cyan) 18%, transparent)',
              color: mismatch
                ? 'var(--tok-red)'
                : profile.model_arch === 'anima'
                  ? 'var(--tok-purple)'
                  : 'var(--tok-cyan)',
            }}
          >
            {archLabel(profile.model_arch)}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onEdit(fileName)}
          className="p-0.5 rounded opacity-75 hover:opacity-100 shrink-0"
          title="编辑此 LoRA 说明与触发词"
        >
          <PencilSimple size={12} style={{ color: 'var(--text-muted)' }} />
        </button>
      </div>

      {/* Arch Mismatch Warning */}
      {mismatch && (
        <div
          className="flex items-center gap-1 text-[10px] leading-snug"
          style={{ color: 'var(--tok-red)' }}
        >
          <Warning size={12} weight="fill" className="shrink-0" />
          <span>架构不匹配：此 LoRA 适用于 {archLabel(profile.model_arch)}，挂载到当前底模可能无效</span>
        </div>
      )}

      {/* Live Notes */}
      {profile.notes && (
        <p
          className="text-[11px] leading-relaxed m-0 line-clamp-2"
          style={{ color: 'var(--text-muted)' }}
          title={profile.notes}
        >
          {profile.notes}
        </p>
      )}

      {/* Recommended Params Summary */}
      {recParamChips.length > 0 && (
        <div className="text-[10px] font-mono truncate" style={{ color: 'var(--text-faint)' }}>
          推荐参数：{recParamChips.join(' · ')}
        </div>
      )}

      {/* Trigger Words Pills + Action Bar */}
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {onRequestApplyAll && (
          <button
            type="button"
            onClick={() => onRequestApplyAll(profile)}
            className="px-1.5 py-0.5 rounded text-[10px] font-medium inline-flex items-center gap-1 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--tok-green) 16%, transparent)',
              borderColor: 'color-mix(in srgb, var(--tok-green) 45%, transparent)',
              color: 'var(--tok-green)',
            }}
            title="弹窗预览并一键应用该 LoRA 的推荐权重、触发词与采样参数"
          >
            <SlidersHorizontal size={10} />
            <span>一键应用推荐</span>
          </button>
        )}
        {triggers.map((tw) => (
          <button
            key={tw}
            type="button"
            onClick={() => onInjectTriggers([tw])}
            className="px-1.5 py-0.5 rounded font-mono text-[10px] border transition-opacity hover:opacity-85"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--tok-cyan) 14%, transparent)',
              borderColor: 'color-mix(in srgb, var(--tok-cyan) 40%, transparent)',
              color: 'var(--tok-cyan)',
            }}
            title={`点击将触发词 "${tw}" 插入正向提示词开头`}
          >
            + {tw}
          </button>
        ))}

        {triggers.length > 1 && (
          <button
            type="button"
            onClick={() => onInjectTriggers(triggers)}
            className="px-1.5 py-0.5 rounded text-[10px] font-medium inline-flex items-center gap-0.5 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--tok-green) 14%, transparent)',
              borderColor: 'color-mix(in srgb, var(--tok-green) 40%, transparent)',
              color: 'var(--tok-green)',
            }}
            title="一键将全部触发词插入正向提示词开头"
          >
            <Lightning size={10} weight="fill" />
            <span>全触发词</span>
          </button>
        )}

        {recTags.length > 0 && (
          <button
            type="button"
            onClick={() => onInjectRecommended(recTags)}
            className="px-1.5 py-0.5 rounded text-[10px] font-medium inline-flex items-center gap-0.5 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--tok-purple) 14%, transparent)',
              borderColor: 'color-mix(in srgb, var(--tok-purple) 35%, transparent)',
              color: 'var(--tok-purple)',
            }}
            title={`追加推荐词：${recTags.join(', ')}`}
          >
            <Plus size={10} />
            <span>推荐词 ({recTags.length})</span>
          </button>
        )}

        {weightDiffers && recWeight !== undefined && onApplyWeight && (
          <button
            type="button"
            onClick={() => onApplyWeight(recWeight)}
            className="px-1.5 py-0.5 rounded text-[10px] font-mono inline-flex items-center gap-0.5 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--tok-orange) 14%, transparent)',
              borderColor: 'color-mix(in srgb, var(--tok-orange) 35%, transparent)',
              color: 'var(--tok-orange)',
            }}
            title={`将权重一键设为推荐值 ${recWeight.toFixed(2)}`}
          >
            <MagicWand size={10} />
            <span>推荐权重 {recWeight.toFixed(2)}</span>
          </button>
        )}
      </div>
    </div>
  )
}
