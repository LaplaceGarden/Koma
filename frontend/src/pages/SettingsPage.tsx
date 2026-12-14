import { useCallback, useEffect, useState } from 'react'
import {
  ArrowCounterClockwise,
  ArrowsClockwise,
  BookOpen,
  Check,
  CloudArrowDown,
  FlowArrow,
  FolderOpen,
  MoonStars,
  Palette,
  Sliders,
  Sparkle,
  Sun,
  TextAa,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react'
import { api, formatBytes } from '../api/client'
import {
  getThemeMeta,
  MONO_FONT_OPTIONS,
  SANS_FONT_OPTIONS,
  THEME_PRESETS,
} from '../styles/themes'
import type { ActiveTab, DictUpdateState, TagDictStatus, UserPreferences } from '../types'

interface SettingsPageProps {
  prefs: UserPreferences
  onUpdatePrefs: (patch: Partial<UserPreferences>) => void
  onResetPrefs: () => void
  onJumpTab: (tab: ActiveTab) => void
  onNotify: (msg: string, kind?: 'success' | 'info' | 'error') => void
}

const FONT_SIZE_PRESETS = [
  { size: 12, label: '12px 极紧凑' },
  { size: 13, label: '13px 紧凑' },
  { size: 14, label: '14px 标准' },
  { size: 15, label: '15px 舒适' },
  { size: 16, label: '16px 大号' },
  { size: 18, label: '18px 超大' },
]

type SettingsSectionId = 'appearance' | 'typography' | 'dictionary' | 'interaction' | 'workflow'

const DICT_MIRROR_STORAGE_KEY = 'koma.dict.mirrorPrefix.v1'

function formatUtcTime(iso: string | null | undefined): string {
  if (!iso) return '未单独更新'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('zh-CN', { hour12: false })
}

const SETTINGS_SECTIONS: Array<{
  id: SettingsSectionId
  label: string
  hint: string
  icon: typeof Palette
  color: string
}> = [
  { id: 'appearance', label: '配色方案', hint: '13 套深/浅主题', icon: Palette, color: 'var(--tok-pink)' },
  { id: 'typography', label: '字体与字号', hint: '字号、等宽与字体族', icon: TextAa, color: 'var(--tok-cyan)' },
  { id: 'dictionary', label: '词典与联想', hint: '多词典源与手动更新', icon: BookOpen, color: 'var(--tok-purple)' },
  { id: 'interaction', label: '交互与操作', hint: '右键菜单与习惯', icon: Sliders, color: 'var(--tok-orange)' },
  { id: 'workflow', label: 'ComfyUI 指南', hint: '工作流接入技巧', icon: FlowArrow, color: 'var(--tok-green)' },
]

export function SettingsPage({
  prefs,
  onUpdatePrefs,
  onResetPrefs,
  onJumpTab,
  onNotify,
}: SettingsPageProps) {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('appearance')
  const [dictStatus, setDictStatus] = useState<TagDictStatus | null>(null)
  const [dictLoading, setDictLoading] = useState(false)
  const [dictReloading, setDictReloading] = useState(false)
  const [updateState, setUpdateState] = useState<DictUpdateState | null>(null)
  const [mirrorPrefix, setMirrorPrefix] = useState<string>(() => {
    try {
      return window.localStorage.getItem(DICT_MIRROR_STORAGE_KEY) || ''
    } catch {
      return ''
    }
  })

  const fetchDictStatus = useCallback(async () => {
    setDictLoading(true)
    try {
      const st = await api.getTagDictStatus()
      setDictStatus(st)
      setUpdateState(st.update_state)
    } catch (err) {
      onNotify(`读取词典状态失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setDictLoading(false)
    }
  }, [onNotify])

  useEffect(() => {
    if (activeSection === 'dictionary' && !dictStatus && !dictLoading) {
      void fetchDictStatus()
    }
  }, [activeSection, dictStatus, dictLoading, fetchDictStatus])

  useEffect(() => {
    if (!updateState?.updating) return
    let cancelled = false
    let timerId: number | undefined

    const poll = async () => {
      if (cancelled) return
      try {
        const next = await api.getTagDictUpdateStatus()
        if (cancelled) return
        setUpdateState(next)
        if (!next.updating) {
          const fresh = await api.getTagDictStatus()
          if (cancelled) return
          setDictStatus(fresh)
          setUpdateState(fresh.update_state)
          const okCount = next.results.filter((r) => r.ok).length
          const failCount = next.results.filter((r) => !r.ok).length
          if (okCount > 0) {
            window.dispatchEvent(new Event('koma:dict-updated'))
          }
          if (failCount === 0 && okCount > 0) {
            onNotify(`词典更新完成：已更新 ${okCount} 个词典源，当前共 ${fresh.entry_count.toLocaleString()} 条标签`, 'success')
          } else if (okCount > 0 && failCount > 0) {
            onNotify(`部分词典更新完成（成功 ${okCount} 个，失败 ${failCount} 个）`, 'info')
          } else {
            onNotify(`词典更新失败：${next.error || '请检查网络或配置 GitHub 镜像前缀'}`, 'error')
          }
          return
        }
      } catch {
        // ignore transient polling errors
      }
      if (!cancelled) {
        timerId = window.setTimeout(poll, 600)
      }
    }

    timerId = window.setTimeout(poll, 600)
    return () => {
      cancelled = true
      if (timerId !== undefined) window.clearTimeout(timerId)
    }
  }, [updateState?.updating, onNotify])

  const handleSaveMirror = (val: string) => {
    setMirrorPrefix(val)
    try {
      window.localStorage.setItem(DICT_MIRROR_STORAGE_KEY, val)
    } catch {
      // ignore storage errors
    }
  }

  const handleTriggerUpdate = async (sourceIds?: string[]) => {
    try {
      const res = await api.updateTagDict({
        source_ids: sourceIds,
        mirror_prefix: mirrorPrefix.trim(),
      })
      setUpdateState(res.update_state)
      if (res.already_running) {
        onNotify('词典正在后台更新中，请稍候…', 'info')
      } else if (res.started) {
        onNotify('已开始下载并更新词典，请稍候…', 'info')
      } else {
        onNotify(res.error || '无法启动词典更新', 'error')
      }
    } catch (err) {
      onNotify(`启动更新失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    }
  }

  const handleReloadDict = async () => {
    setDictReloading(true)
    try {
      const st = await api.reloadTagDict()
      setDictStatus(st)
      setUpdateState(st.update_state)
      window.dispatchEvent(new Event('koma:dict-updated'))
      onNotify(`已重新加载本地词典，共 ${st.entry_count.toLocaleString()} 条标签`, 'success')
    } catch (err) {
      onNotify(`重载词典失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setDictReloading(false)
    }
  }

  const handleResetSource = async (sourceId: string, name: string) => {
    try {
      const st = await api.resetTagDictSource(sourceId)
      setDictStatus(st)
      setUpdateState(st.update_state)
      window.dispatchEvent(new Event('koma:dict-updated'))
      onNotify(`已移除「${name}」的手动更新文件，恢复使用内置离线词典`, 'info')
    } catch (err) {
      onNotify(`恢复失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    }
  }

  const darkThemes = THEME_PRESETS.filter((t) => t.mode === 'dark')
  const lightThemes = THEME_PRESETS.filter((t) => t.mode === 'light')
  const activeMeta = getThemeMeta(prefs.theme)
  const darkMeta = getThemeMeta(prefs.darkTheme)
  const lightMeta = getThemeMeta(prefs.lightTheme)

  return (
    <div className="h-full overflow-hidden flex flex-col md:flex-row">
      {/* Left Settings Index Sidebar */}
      <aside
        className="w-full md:w-56 shrink-0 border-b md:border-b-0 md:border-r p-3 flex flex-col justify-between gap-3 overflow-y-auto"
        style={{
          backgroundColor: 'var(--bg-sidebar)',
          borderColor: 'var(--border)',
        }}
      >
        <div className="space-y-3">
          <div className="px-2 pt-1">
            <h1 className="text-sm font-bold m-0 flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <Sliders size={16} style={{ color: 'var(--tok-cyan)' }} />
              <span>用户设置</span>
            </h1>
            <p className="text-[11px] m-0 mt-1" style={{ color: 'var(--text-muted)' }}>
              修改即时生效并自动保存
            </p>
          </div>

          <nav className="flex md:flex-col gap-1 overflow-x-auto md:overflow-visible" aria-label="设置索引">
            {SETTINGS_SECTIONS.map((sec) => {
              const Icon = sec.icon
              const isActive = activeSection === sec.id
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => setActiveSection(sec.id)}
                  className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left transition-colors shrink-0 border"
                  style={{
                    backgroundColor: isActive ? 'var(--bg-surface)' : 'transparent',
                    borderColor: isActive ? 'var(--border-strong)' : 'transparent',
                    color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  <Icon
                    size={16}
                    weight={isActive ? 'duotone' : 'regular'}
                    style={{ color: isActive ? sec.color : 'var(--text-muted)' }}
                    className="shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">{sec.label}</div>
                    <div className="text-[10px] truncate hidden md:block mt-0.5" style={{ color: 'var(--text-faint)' }}>
                      {sec.hint}
                    </div>
                  </div>
                </button>
              )
            })}
          </nav>
        </div>

        <div className="flex flex-row md:flex-col gap-1.5 pt-2 md:pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button
            type="button"
            onClick={() => {
              onResetPrefs()
              onNotify('已恢复默认外观设置（Monokai + Koma 默认字体 + 14px）', 'info')
            }}
            className="btn-secondary w-full px-3 py-1.5 text-xs inline-flex items-center justify-center gap-1.5"
          >
            <ArrowCounterClockwise size={14} />
            <span>恢复默认设置</span>
          </button>
          <button
            type="button"
            onClick={() => onJumpTab('studio')}
            className="btn-primary w-full px-3 py-1.5 text-xs inline-flex items-center justify-center gap-1.5"
          >
            <Sparkle size={14} weight="fill" />
            <span>回到工作台</span>
          </button>
        </div>
      </aside>

      {/* Right Content Area */}
      <div className="flex-1 overflow-y-auto p-4 md:p-5">
        <div className="max-w-[980px] mx-auto space-y-4 pb-8">
          {/* Compact Live Preview Bar (shown for appearance & typography) */}
          {(activeSection === 'appearance' || activeSection === 'typography') && (
            <div
              className="surface-card p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
            >
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold">实时预览</span>
                  <span className="tok-pill tok-cyan px-2 py-0.5 rounded font-mono mono-scaled text-[11px]">
                    {activeMeta.name}
                  </span>
                  <span className="font-mono mono-scaled text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {prefs.fontSize}px · 等宽 {prefs.monoScale}%
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="tok-pill tok-green px-2 py-0.5 rounded text-xs inline-flex items-center gap-1">
                    <span className="font-mono mono-scaled font-medium">masterpiece</span>
                    <span style={{ color: 'var(--text-muted)' }}>杰作</span>
                  </span>
                  <span className="tok-pill tok-cyan px-2 py-0.5 rounded text-xs inline-flex items-center gap-1">
                    <span className="font-mono mono-scaled font-medium">1girl</span>
                    <span style={{ color: 'var(--text-muted)' }}>1位女孩</span>
                  </span>
                  <span className="tok-pill tok-yellow px-2 py-0.5 rounded text-xs inline-flex items-center gap-1">
                    <span className="font-mono mono-scaled font-medium">silver hair</span>
                    <span className="font-mono mono-scaled font-semibold" style={{ color: 'var(--tok-yellow)' }}>
                      1.2
                    </span>
                  </span>
                  <span className="tok-pill tok-purple px-2 py-0.5 rounded text-xs inline-flex items-center gap-1">
                    <span className="font-mono mono-scaled font-medium">cherry blossoms</span>
                    <span style={{ color: 'var(--text-muted)' }}>樱花飘落</span>
                  </span>
                </div>
              </div>
              <div
                className="px-3 py-1.5 rounded-md border text-[11px] space-y-0.5 shrink-0"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
              >
                <div style={{ color: 'var(--text-muted)' }}>顶栏深浅配对</div>
                <div className="font-mono font-medium">
                  <span style={{ color: 'var(--tok-yellow)' }}>{darkMeta.name}</span>
                  <span className="mx-1.5" style={{ color: 'var(--text-faint)' }}>↔</span>
                  <span style={{ color: 'var(--tok-cyan)' }}>{lightMeta.name}</span>
                </div>
              </div>
            </div>
          )}

        {/* SECTION 1: Color Scheme Presets (7 Dark + 6 Light) */}
        {activeSection === 'appearance' && (
        <section className="surface-card p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold m-0 flex items-center gap-2">
                <Palette size={17} style={{ color: 'var(--tok-pink)' }} />
                <span>配色方案预设（13 套热门主题）</span>
              </h2>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                点选任意深色或浅色预设即可立即切换，系统会同时记住你最喜欢的「深色 + 浅色」组合供顶栏一键切换。
              </p>
            </div>
          </div>

          {/* Dark Themes Grid */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              <MoonStars size={14} weight="duotone" style={{ color: 'var(--tok-yellow)' }} />
              <span>深色配色（Dark · {darkThemes.length} 款）</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
              {darkThemes.map((t) => {
                const isActive = prefs.theme === t.id
                const isPaired = prefs.darkTheme === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onUpdatePrefs({ theme: t.id })}
                    className="rounded-lg border p-3 text-left transition-all flex flex-col gap-2"
                    style={{
                      backgroundColor: isActive ? 'var(--bg-surface-hover)' : 'var(--bg-input)',
                      borderColor: isActive ? 'var(--tok-green)' : 'var(--border)',
                      boxShadow: isActive ? '0 0 0 1.5px var(--tok-green)' : undefined,
                    }}
                  >
                    {/* Authentic Mini Swatch Preview */}
                    <div
                      className="h-9 rounded-md p-1.5 flex items-center justify-between border"
                      style={{ backgroundColor: t.swatches[0], borderColor: 'rgba(255,255,255,0.12)' }}
                    >
                      <div
                        className="h-full w-1/3 rounded-sm flex items-center px-1.5 gap-1"
                        style={{ backgroundColor: t.swatches[1] }}
                      >
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.swatches[3] }} />
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.swatches[4] }} />
                      </div>
                      <div className="flex items-center gap-1">
                        {t.swatches.slice(2).map((hex, idx) => (
                          <span
                            key={idx}
                            className="w-4 h-4 rounded-sm"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold truncate">{t.name}</span>
                      {isActive ? (
                        <span
                          className="px-1.5 py-0.2 rounded text-[10px] font-semibold inline-flex items-center gap-0.5 shrink-0"
                          style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                        >
                          <Check size={10} weight="bold" /> 使用中
                        </span>
                      ) : isPaired ? (
                        <span className="text-[10px] font-mono shrink-0" style={{ color: 'var(--tok-yellow)' }}>
                          深色默认
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] leading-snug line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                      {t.tagline}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Light Themes Grid */}
          <div className="space-y-2 pt-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              <Sun size={14} weight="duotone" style={{ color: 'var(--tok-orange)' }} />
              <span>浅色配色（Light · {lightThemes.length} 款）</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {lightThemes.map((t) => {
                const isActive = prefs.theme === t.id
                const isPaired = prefs.lightTheme === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onUpdatePrefs({ theme: t.id })}
                    className="rounded-lg border p-3 text-left transition-all flex flex-col gap-2"
                    style={{
                      backgroundColor: isActive ? 'var(--bg-surface-hover)' : 'var(--bg-input)',
                      borderColor: isActive ? 'var(--tok-green)' : 'var(--border)',
                      boxShadow: isActive ? '0 0 0 1.5px var(--tok-green)' : undefined,
                    }}
                  >
                    <div
                      className="h-9 rounded-md p-1.5 flex items-center justify-between border"
                      style={{ backgroundColor: t.swatches[0], borderColor: 'rgba(0,0,0,0.12)' }}
                    >
                      <div
                        className="h-full w-1/3 rounded-sm flex items-center px-1.5 gap-1 border"
                        style={{ backgroundColor: t.swatches[1], borderColor: 'rgba(0,0,0,0.08)' }}
                      >
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.swatches[3] }} />
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.swatches[4] }} />
                      </div>
                      <div className="flex items-center gap-1">
                        {t.swatches.slice(2).map((hex, idx) => (
                          <span
                            key={idx}
                            className="w-4 h-4 rounded-sm"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold truncate">{t.name}</span>
                      {isActive ? (
                        <span
                          className="px-1.5 py-0.2 rounded text-[10px] font-semibold inline-flex items-center gap-0.5 shrink-0"
                          style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
                        >
                          <Check size={10} weight="bold" /> 使用中
                        </span>
                      ) : isPaired ? (
                        <span className="text-[10px] font-mono shrink-0" style={{ color: 'var(--tok-cyan)' }}>
                          浅色默认
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] leading-snug line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                      {t.tagline}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        </section>
        )}

        {/* SECTION 2: Typography (Font Family + Size + Windows Fidelity Guarantee) */}
        {activeSection === 'typography' && (
        <section className="surface-card p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold m-0 flex items-center gap-2">
                <TextAa size={17} style={{ color: 'var(--tok-cyan)' }} />
                <span>字体与字号设置（Windows / macOS 跨平台完全一致）</span>
              </h2>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                内置自托管离线字体包（Plus Jakarta Sans、思源黑体 Noto Sans SC、JetBrains Mono、Inter、Fira Code），无需联网、无需在 Windows 手动安装字体，确保你在 Windows 上看到的字体风格与现在完全一致。
              </p>
            </div>
          </div>

          {/* Global Font Size + Mono Scale */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div
              className="p-3.5 rounded-lg border space-y-3"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">全局基础字号</span>
                <span className="font-mono text-xs font-semibold" style={{ color: 'var(--tok-green)' }}>
                  {prefs.fontSize}px
                </span>
              </div>
              <input
                type="range"
                min={12}
                max={18}
                step={1}
                value={prefs.fontSize}
                onChange={(e) => onUpdatePrefs({ fontSize: Number(e.target.value) })}
                className="w-full accent-[var(--tok-green)]"
              />
              <div className="flex flex-wrap gap-1.5">
                {FONT_SIZE_PRESETS.map((p) => {
                  const active = prefs.fontSize === p.size
                  return (
                    <button
                      key={p.size}
                      type="button"
                      onClick={() => onUpdatePrefs({ fontSize: p.size })}
                      className="px-2 py-1 rounded text-[11px] font-mono border transition-colors"
                      style={{
                        backgroundColor: active ? 'color-mix(in srgb, var(--tok-green) 16%, transparent)' : 'var(--bg-surface)',
                        borderColor: active ? 'var(--tok-green)' : 'var(--border)',
                        color: active ? 'var(--tok-green)' : 'var(--text-muted)',
                      }}
                    >
                      {p.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div
              className="p-3.5 rounded-lg border space-y-3"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">Booru 标签 / 等宽字号微调</span>
                <span className="font-mono text-xs font-semibold" style={{ color: 'var(--tok-cyan)' }}>
                  {prefs.monoScale}%
                </span>
              </div>
              <input
                type="range"
                min={85}
                max={125}
                step={5}
                value={prefs.monoScale}
                onChange={(e) => onUpdatePrefs({ monoScale: Number(e.target.value) })}
                className="w-full accent-[var(--tok-cyan)]"
              />
              <div className="flex flex-wrap gap-1.5">
                {[90, 100, 110, 120].map((sc) => {
                  const active = prefs.monoScale === sc
                  return (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => onUpdatePrefs({ monoScale: sc })}
                      className="px-2.5 py-1 rounded text-[11px] font-mono border transition-colors"
                      style={{
                        backgroundColor: active ? 'color-mix(in srgb, var(--tok-cyan) 16%, transparent)' : 'var(--bg-surface)',
                        borderColor: active ? 'var(--tok-cyan)' : 'var(--border)',
                        color: active ? 'var(--tok-cyan)' : 'var(--text-muted)',
                      }}
                    >
                      {sc}%{sc === 100 ? ' 默认' : ''}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>

          {/* UI Sans Font Selector */}
          <div className="space-y-2">
            <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              界面正文字体（中文 + 英文）
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {SANS_FONT_OPTIONS.map((opt) => {
                const active = prefs.fontSans === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdatePrefs({ fontSans: opt.id })}
                    className="rounded-lg border p-3 text-left transition-all space-y-1.5"
                    style={{
                      backgroundColor: active ? 'var(--bg-surface-hover)' : 'var(--bg-input)',
                      borderColor: active ? 'var(--tok-cyan)' : 'var(--border)',
                      boxShadow: active ? '0 0 0 1px var(--tok-cyan)' : undefined,
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold" style={{ fontFamily: opt.stack }}>
                        {opt.name}
                      </span>
                      <span className="tok-pill tok-cyan px-1.5 py-0.2 rounded text-[10px] shrink-0">
                        {opt.badge}
                      </span>
                    </div>
                    <div
                      className="text-xs py-1 px-2 rounded border"
                      style={{
                        fontFamily: opt.stack,
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      Koma 本地生图工作台 · Illustrious & Anima 0123456789
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {opt.description}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Monospace Font Selector */}
          <div className="space-y-2">
            <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              等宽字体（用于 Booru Tag、Seed、采样参数与 ComfyUI 工作流 JSON）
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {MONO_FONT_OPTIONS.map((opt) => {
                const active = prefs.fontMono === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdatePrefs({ fontMono: opt.id })}
                    className="rounded-lg border p-3 text-left transition-all space-y-1.5"
                    style={{
                      backgroundColor: active ? 'var(--bg-surface-hover)' : 'var(--bg-input)',
                      borderColor: active ? 'var(--tok-purple)' : 'var(--border)',
                      boxShadow: active ? '0 0 0 1px var(--tok-purple)' : undefined,
                    }}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold">{opt.name}</span>
                      <span className="tok-pill tok-purple px-1.5 py-0.2 rounded text-[10px] shrink-0">
                        {opt.badge}
                      </span>
                    </div>
                    <div
                      className="text-xs py-1.5 px-2 rounded border truncate"
                      style={{
                        fontFamily: opt.stack,
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--tok-green)',
                      }}
                    >
                      (silver hair:1.2), Seed=424242 -&gt; OK
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {opt.description}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        </section>
        )}

        {/* SECTION: Dictionary & Multi-source Updates */}
        {activeSection === 'dictionary' && (
        <section className="surface-card p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold m-0 flex items-center gap-2">
                <BookOpen size={17} style={{ color: 'var(--tok-purple)' }} />
                <span>离线大词典与多词源管理</span>
              </h2>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Koma 内置合并了多个热门二次元 Danbooru 中文词典与底模元标签，100% 离线毫秒级检索；你也可以随时手动拉取上游最新词库。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(updateState?.updating)}
                onClick={() => handleTriggerUpdate()}
                className="btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <CloudArrowDown size={15} className={updateState?.updating ? 'animate-pulse' : ''} />
                <span>{updateState?.updating ? '正在更新词典…' : '一键更新全部词典'}</span>
              </button>
              <button
                type="button"
                disabled={dictReloading || Boolean(updateState?.updating)}
                onClick={handleReloadDict}
                className="btn-secondary px-3 py-1.5 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <ArrowsClockwise size={14} className={dictReloading ? 'animate-spin' : ''} />
                <span>重载本地词典</span>
              </button>
            </div>
          </div>

          {/* Summary Stats */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="p-3 rounded-lg border" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>当前已加载词条总数</div>
              <div className="text-lg font-bold font-mono mt-0.5" style={{ color: 'var(--tok-cyan)' }}>
                {dictStatus ? dictStatus.entry_count.toLocaleString() : (dictLoading ? '加载中…' : '—')}
              </div>
              <div className="text-[10px] mt-0.5" style={{ color: 'var(--text-faint)' }}>
                含中英双语、同义词与画师原名
              </div>
            </div>
            <div className="p-3 rounded-lg border" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>含中文译名 / 同义词</div>
              <div className="text-lg font-bold font-mono mt-0.5" style={{ color: 'var(--tok-green)' }}>
                {dictStatus?.zh_entry_count != null ? dictStatus.zh_entry_count.toLocaleString() : '—'}
              </div>
              <div className="text-[10px] mt-0.5" style={{ color: 'var(--text-faint)' }}>
                {dictStatus && dictStatus.entry_count > 0 && dictStatus.zh_entry_count != null
                  ? `中文覆盖率 ${((dictStatus.zh_entry_count / dictStatus.entry_count) * 100).toFixed(1)}%`
                  : '其余主要为保留原名的画师标签'}
              </div>
            </div>
            <div className="p-3 rounded-lg border" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>已生效词典文件</div>
              <div className="text-lg font-bold font-mono mt-0.5" style={{ color: 'var(--tok-purple)' }}>
                {dictStatus ? `${dictStatus.files.length} 个` : '—'}
              </div>
              <div className="text-[10px] mt-0.5 truncate font-mono" style={{ color: 'var(--text-faint)' }} title={dictStatus?.files.join(', ')}>
                {dictStatus?.files.join(' · ') || '—'}
              </div>
            </div>
          </div>

          {/* Live Update Progress Bar */}
          {updateState?.updating && (
            <div
              className="p-3.5 rounded-lg border space-y-2"
              style={{ backgroundColor: 'var(--bg-surface-hover)', borderColor: 'var(--tok-purple)' }}
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {updateState.phase === 'downloading' && `正在下载：${updateState.current_source_name}`}
                  {updateState.phase === 'converting' && `正在解析并压缩：${updateState.current_source_name}`}
                  {updateState.phase === 'reloading' && '正在重载离线词典到内存…'}
                </span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--tok-cyan)' }}>
                  {updateState.phase === 'downloading' && updateState.total_bytes > 0
                    ? `${formatBytes(updateState.downloaded_bytes)} / ${formatBytes(updateState.total_bytes)} (${updateState.percent}%)`
                    : `${updateState.percent}%`}
                </span>
              </div>
              <div className="h-2 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-input)' }}>
                <div
                  className="h-full transition-all duration-300"
                  style={{
                    width: `${Math.max(4, Math.min(100, updateState.percent))}%`,
                    backgroundColor: 'var(--tok-purple)',
                  }}
                />
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                进度：第 {Math.min(updateState.completed_sources + 1, updateState.total_sources)} / {updateState.total_sources} 个词典源 · 更新期间可继续使用工作台
              </div>
            </div>
          )}

          {/* Optional GitHub Mirror Prefix */}
          <div
            className="p-3 rounded-lg border flex flex-col sm:flex-row sm:items-center gap-2.5"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-xs shrink-0">
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>GitHub 加速镜像（可选）</div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>直连慢时可填镜像前缀，留空走直连/系统代理</div>
            </div>
            <input
              type="text"
              value={mirrorPrefix}
              onChange={(e) => handleSaveMirror(e.target.value)}
              placeholder="例如 https://gh-proxy.com/ （留空默认直连 raw.githubusercontent.com）"
              className="input-base flex-1 px-2.5 py-1.5 text-xs font-mono"
            />
          </div>

          {/* Multi-source List */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              词典源列表（按优先级自动合并，高优先级覆盖译名，低优先级补全长尾）
            </div>
            {(dictStatus?.sources || []).map((src) => {
              const isThisUpdating = updateState?.updating && updateState.current_source_id === src.id
              return (
                <div
                  key={src.id}
                  className="p-3.5 rounded-lg border flex flex-col md:flex-row md:items-center justify-between gap-3"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {src.name}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded font-mono border" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                        {src.repo}
                      </span>
                      {src.kind === 'builtin' ? (
                        <span className="tok-pill tok-green px-1.5 py-0.5 rounded text-[10px]">内置优先</span>
                      ) : src.using_downloaded ? (
                        <span className="tok-pill tok-cyan px-1.5 py-0.5 rounded text-[10px]">已手动更新</span>
                      ) : (
                        <span className="tok-pill tok-purple px-1.5 py-0.5 rounded text-[10px]">已内置离线合并版</span>
                      )}
                    </div>
                    <p className="text-[11px] m-0 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      {src.description}
                    </p>
                    <div className="flex items-center gap-3 flex-wrap text-[10px] font-mono" style={{ color: 'var(--text-faint)' }}>
                      {src.entry_count != null && <span>词条: {src.entry_count.toLocaleString()}</span>}
                      {src.size_bytes > 0 && <span>体积: {formatBytes(src.size_bytes)}</span>}
                      {src.updatable && <span>上次更新: {formatUtcTime(src.updated_at)}</span>}
                    </div>
                    {src.last_error && (
                      <div className="text-[11px] flex items-center gap-1 mt-1" style={{ color: 'var(--tok-red)' }}>
                        <WarningCircle size={13} className="shrink-0" />
                        <span className="truncate" title={src.last_error}>上次更新失败：{src.last_error}</span>
                      </div>
                    )}
                  </div>

                  {src.updatable && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={Boolean(updateState?.updating)}
                        onClick={() => handleTriggerUpdate([src.id])}
                        className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <CloudArrowDown size={14} className={isThisUpdating ? 'animate-pulse' : ''} />
                        <span>{isThisUpdating ? '更新中…' : '更新此词典'}</span>
                      </button>
                      {src.using_downloaded && (
                        <button
                          type="button"
                          disabled={Boolean(updateState?.updating)}
                          onClick={() => handleResetSource(src.id, src.name)}
                          className="btn-secondary px-2 py-1.5 text-xs inline-flex items-center gap-1 disabled:opacity-50"
                          title="删除手动下载的覆盖文件，恢复使用内置离线词典"
                        >
                          <Trash size={13} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* Custom Local CSV Hint */}
          <div
            className="p-3 rounded-lg border flex items-start gap-2.5 text-[11px]"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          >
            <FolderOpen size={16} className="shrink-0 mt-0.5" style={{ color: 'var(--tok-yellow)' }} />
            <div className="space-y-0.5 min-w-0">
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                支持自定义扩展词典（最高优先级）
              </div>
              <div>
                可将任意 <code className="font-mono">.csv</code> 或 <code className="font-mono">.csv.gz</code> 词典（支持 2 列 / 4 列 / wangjue520 9 列格式）放入：
                <code className="font-mono ml-1 px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--tok-cyan)' }}>
                  {dictStatus?.user_dict_dir || 'data/dict'}
                </code>
                ，然后点击右上角「重载本地词典」即可立即生效。
              </div>
            </div>
          </div>
        </section>
        )}

        {/* SECTION 3: Interaction Preferences */}
        {activeSection === 'interaction' && (
        <section className="surface-card p-4 space-y-3">
          <div>
            <h2 className="text-sm font-semibold m-0 flex items-center gap-2">
              <Sliders size={17} style={{ color: 'var(--tok-orange)' }} />
              <span>交互与操作习惯</span>
            </h2>
            <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
              控制全局右键菜单等工作台交互行为。
            </p>
          </div>

          <div
            className="p-3.5 rounded-lg border flex flex-wrap items-center justify-between gap-3"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                禁用全局浏览器右键菜单
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                开启后在页面任意位置右键不会弹出浏览器默认菜单（不影响右键直接删除标签）；需要检查元素或右键复制/另存为时可临时关闭。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.disableContextMenu}
              onClick={() => {
                const next = !prefs.disableContextMenu
                onUpdatePrefs({ disableContextMenu: next })
                onNotify(next ? '已禁用全局浏览器右键菜单' : '已恢复浏览器默认右键菜单', 'info')
              }}
              className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors"
              style={{
                backgroundColor: prefs.disableContextMenu
                  ? 'var(--tok-green)'
                  : 'var(--bg-surface-hover)',
                borderColor: prefs.disableContextMenu ? 'var(--tok-green)' : 'var(--border-strong)',
              }}
            >
              <span
                className="inline-block h-4 w-4 rounded-full transition-transform"
                style={{
                  backgroundColor: '#ffffff',
                  transform: prefs.disableContextMenu ? 'translateX(22px)' : 'translateX(3px)',
                }}
              />
            </button>
          </div>
        </section>
        )}

        {/* SECTION 4: Windows ComfyUI Workflow Quick Guide */}
        {activeSection === 'workflow' && (
        <section className="surface-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold m-0 flex items-center gap-2">
                <FlowArrow size={17} style={{ color: 'var(--tok-green)' }} />
                <span>Windows 本地 ComfyUI 工作流快速接入指南</span>
              </h2>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                你在 Windows 上使用的任意复杂 ComfyUI 工作流（ControlNet / 高清修复 / 修脸 / Anima 子图）都可以无损接入本工作台。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => onJumpTab('studio')} className="btn-primary px-3 py-1.5 text-xs">
                前往工作台导入工作流
              </button>
              <button type="button" onClick={() => onJumpTab('system')} className="btn-secondary px-3 py-1.5 text-xs">
                配置 ComfyUI 路径与显存
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
              <div className="font-semibold" style={{ color: 'var(--tok-green)' }}>1. 两种方式一键导入工作流</div>
              <div style={{ color: 'var(--text-muted)' }}>
                最省事：直接把你用 ComfyUI 跑出来的<strong>任意一张原图 PNG</strong> 拖进工作台「我的 ComfyUI 工作流」，自动提取内置 API 节点图并识别提示词与采样器节点；也可导入 <code className="font-mono">Save (API Format)</code> 导出的 JSON。
              </div>
            </div>
            <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
              <div className="font-semibold" style={{ color: 'var(--tok-cyan)' }}>2. 保留完整节点，只注入标签与参数</div>
              <div style={{ color: 'var(--text-muted)' }}>
                运行自定义工作流时，Koma 会原样保留你的放大、修脸、LoRA 与自定义节点，仅将工作台拼装好的正/负向标签、Seed、步数、CFG 与尺寸精准注入已映射的节点。
              </div>
            </div>
            <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
              <div className="font-semibold" style={{ color: 'var(--tok-orange)' }}>3. Windows 省显存 &amp; 零拷贝技巧</div>
              <div style={{ color: 'var(--text-muted)' }}>
                在「引擎与存储」填写你的 <code className="font-mono">ComfyUI\output</code> 路径即可零拷贝原地建索引；如果显存紧张（8–12 GB），可在 ComfyUI 启动脚本加入 <code className="font-mono">--normalvram</code> 或随时点顶栏「释放显存」。
              </div>
            </div>
          </div>
        </section>
        )}
        </div>
      </div>
    </div>
  )
}
