import { useState } from 'react'
import {
  ArrowCounterClockwise,
  Check,
  FlowArrow,
  MoonStars,
  Palette,
  Sliders,
  Sparkle,
  Sun,
  TextAa,
} from '@phosphor-icons/react'
import {
  getThemeMeta,
  MONO_FONT_OPTIONS,
  SANS_FONT_OPTIONS,
  THEME_PRESETS,
} from '../styles/themes'
import type { ActiveTab, UserPreferences } from '../types'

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

type SettingsSectionId = 'appearance' | 'typography' | 'interaction' | 'workflow'

const SETTINGS_SECTIONS: Array<{
  id: SettingsSectionId
  label: string
  hint: string
  icon: typeof Palette
  color: string
}> = [
  { id: 'appearance', label: '配色方案', hint: '13 套深/浅主题', icon: Palette, color: 'var(--tok-pink)' },
  { id: 'typography', label: '字体与字号', hint: '字号、等宽与字体族', icon: TextAa, color: 'var(--tok-cyan)' },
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
