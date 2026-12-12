import {
  BookOpenText,
  Broom,
  Cpu,
  GearSix,
  HardDrives,
  Images,
  MoonStars,
  Play,
  Sparkle,
  StopCircle,
  Sun,
  Tag,
} from '@phosphor-icons/react'
import { formatBytes } from '../api/client'
import type { ActiveTab, SystemStatus } from '../types'

interface TopBarProps {
  activeTab: ActiveTab
  onSelectTab: (tab: ActiveTab) => void
  isDark: boolean
  themeLabel: string
  onToggleTheme: () => void
  status: SystemStatus | null
  freeingVram: boolean
  onFreeVram: () => void
  startingComfy: boolean
  stoppingComfy: boolean
  onStartComfy: () => void
  onStopComfy: () => void
}

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: typeof Sparkle }> = [
  { id: 'studio', label: '生图工作台', icon: Sparkle },
  { id: 'tags', label: 'Prompt 标签库', icon: Tag },
  { id: 'artifacts', label: '产物管理', icon: Images },
  { id: 'system', label: '引擎与存储', icon: HardDrives },
]

export function TopBar({
  activeTab,
  onSelectTab,
  isDark,
  themeLabel,
  onToggleTheme,
  status,
  freeingVram,
  onFreeVram,
  startingComfy,
  stoppingComfy,
  onStartComfy,
  onStopComfy,
}: TopBarProps) {
  const gpu = status?.telemetry.gpus?.[0]
  const ram = status?.telemetry.ram
  const comfyConnected = Boolean(status?.comfyui.connected)
  const comfyStarting = startingComfy || Boolean(status?.comfyui.starting)
  const comfyManaged = Boolean(status?.comfyui.managed)
  const activeEngine = status?.active_engine ?? 'sandbox'
  const runningJobs = status?.counts.running_jobs ?? 0

  return (
    <header
      className="h-14 shrink-0 border-b flex items-center justify-between px-4 gap-3 select-none"
      style={{
        backgroundColor: 'var(--bg-sidebar)',
        borderColor: 'var(--border)',
      }}
    >
      {/* Left: Brand mark + Primary Navigation */}
      <div className="flex items-center gap-5 min-w-0">
        <button
          type="button"
          onClick={() => onSelectTab('studio')}
          className="flex items-center gap-2.5 shrink-0 group focus:outline-none"
          title="Koma 本地生图工作台"
        >
          <img
            src="/frieren-logo.png"
            alt="Koma"
            className="w-8 h-8 rounded-full object-cover shrink-0 transition-transform group-hover:scale-105"
          />
          <div className="flex flex-col items-start leading-tight">
            <span className="text-sm font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              Koma
            </span>
            <span className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
              Local AI Studio
            </span>
          </div>
        </button>

        <nav className="flex items-center gap-1 min-w-0 overflow-x-auto" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const isActive = activeTab === item.id
            const badge =
              item.id === 'tags'
                ? status?.counts.tags
                : item.id === 'artifacts'
                  ? status?.counts.artifacts
                  : item.id === 'studio' && runningJobs > 0
                    ? runningJobs
                    : undefined

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] font-medium whitespace-nowrap transition-colors"
                style={{
                  backgroundColor: isActive ? 'var(--bg-surface)' : 'transparent',
                  color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                  border: isActive ? '1px solid var(--border)' : '1px solid transparent',
                }}
              >
                <Icon
                  size={16}
                  weight={isActive ? 'duotone' : 'regular'}
                  style={{ color: isActive ? 'var(--tok-green)' : 'var(--text-muted)' }}
                />
                <span>{item.label}</span>
                {badge !== undefined && badge > 0 && (
                  <span
                    className="ml-0.5 px-1.5 py-0.2 rounded font-mono text-[11px]"
                    style={{
                      backgroundColor:
                        item.id === 'studio' && runningJobs > 0
                          ? 'color-mix(in srgb, var(--tok-orange) 22%, transparent)'
                          : 'var(--bg-input)',
                      color:
                        item.id === 'studio' && runningJobs > 0
                          ? 'var(--tok-orange)'
                          : 'var(--text-muted)',
                    }}
                  >
                    {badge}
                  </span>
                )}
              </button>
            )
          })}
        </nav>
      </div>

      {/* Right: Engine Pill, VRAM/RAM Telemetry, Free VRAM, Theme Switch */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Engine Status */}
        <button
          type="button"
          onClick={() => onSelectTab('system')}
          className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs border transition-colors"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border)',
            color: 'var(--text-secondary)',
          }}
          title={
            comfyConnected
              ? `已连接 ComfyUI (${status?.comfyui.url})`
              : 'ComfyUI 未运行，当前使用轻量 Sandbox 演示引擎（零显存占用）'
          }
        >
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{
              backgroundColor:
                activeEngine === 'comfyui' ? 'var(--tok-green)' : 'var(--tok-yellow)',
            }}
          />
          <span className="font-mono">
            {activeEngine === 'comfyui' ? 'ComfyUI' : 'Sandbox'}
          </span>
        </button>

        {/* VRAM / RAM Telemetry */}
        <div
          className="hidden xl:flex items-center gap-2.5 px-2.5 py-1 rounded-md text-xs font-mono border"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-muted)',
          }}
          title={`工作台后端自身占用内存: ${formatBytes(status?.telemetry.server_rss_bytes ?? 0)}`}
        >
          <Cpu size={14} style={{ color: 'var(--tok-cyan)' }} />
          {gpu ? (
            <span>
              VRAM{' '}
              <strong style={{ color: gpu.vram_percent > 85 ? 'var(--tok-red)' : 'var(--text-primary)' }}>
                {formatBytes(gpu.vram_used_bytes)}
              </strong>
              /{formatBytes(gpu.vram_total_bytes)}
            </span>
          ) : (
            <span>
              RAM{' '}
              <strong style={{ color: 'var(--text-primary)' }}>
                {ram ? `${ram.percent}%` : '--'}
              </strong>
              {status?.telemetry.server_rss_bytes ? (
                <span className="ml-1.5 opacity-80">
                  (工作台 {formatBytes(status.telemetry.server_rss_bytes)})
                </span>
              ) : null}
            </span>
          )}
        </div>

        {/* One-Click Start ComfyUI (when offline) OR Free VRAM / Stop (when online) */}
        {!comfyConnected ? (
          <button
            type="button"
            onClick={onStartComfy}
            disabled={comfyStarting}
            className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 text-xs whitespace-nowrap"
            style={{
              borderColor: comfyStarting ? 'var(--tok-yellow)' : 'color-mix(in srgb, var(--tok-green) 55%, var(--border))',
            }}
            title={
              comfyStarting
                ? 'ComfyUI 后台正在初始化加载中，就绪后自动切换 GPU 引擎'
                : status?.comfyui.resolved_root
                  ? `一键在后台静默启动 ComfyUI (${status.comfyui.resolved_root})`
                  : '一键在后台启动本地 ComfyUI（如未自动识别目录，可在「引擎与存储」填写）'
            }
          >
            <Play
              size={13}
              weight="fill"
              className={comfyStarting ? 'animate-pulse' : ''}
              style={{ color: comfyStarting ? 'var(--tok-yellow)' : 'var(--tok-green)' }}
            />
            <span>{comfyStarting ? '启动中...' : '启动 ComfyUI'}</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onFreeVram}
              disabled={freeingVram}
              className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 text-xs whitespace-nowrap"
              title="通知 ComfyUI 立即卸载显存中的模型缓存，释放显存与内存"
            >
              <Broom size={14} style={{ color: 'var(--tok-orange)' }} />
              <span>{freeingVram ? '释放中...' : '释放显存'}</span>
            </button>
            {comfyManaged && (
              <button
                type="button"
                onClick={onStopComfy}
                disabled={stoppingComfy}
                className="btn-secondary flex items-center gap-1 px-2 py-1 text-xs whitespace-nowrap"
                title={`停止由 Koma 启动的 ComfyUI 后台进程 (PID ${status?.comfyui.pid ?? ''})`}
              >
                <StopCircle size={14} style={{ color: 'var(--tok-red)' }} />
                <span>{stoppingComfy ? '停止中...' : '停止'}</span>
              </button>
            )}
          </>
        )}

        {/* Quick Dark <-> Light Theme Switcher */}
        <button
          type="button"
          onClick={onToggleTheme}
          className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 text-xs whitespace-nowrap"
          title={`一键深浅切换（当前：${themeLabel}；更多配色请前往「用户设置」）`}
          aria-label="切换深浅色主题"
        >
          {isDark ? (
            <MoonStars size={15} weight="duotone" style={{ color: 'var(--tok-yellow)' }} />
          ) : (
            <Sun size={15} weight="duotone" style={{ color: 'var(--tok-orange)' }} />
          )}
          <span className="font-mono text-[12px]">{themeLabel}</span>
        </button>

        {/* Compact Icon Buttons: User Guide & Settings */}
        <div
          className="flex items-center gap-1 pl-1 ml-0.5 border-l"
          style={{ borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={() => onSelectTab('guide')}
            className="w-8 h-8 rounded-md flex items-center justify-center border transition-colors"
            style={{
              backgroundColor: activeTab === 'guide' ? 'var(--bg-surface)' : 'transparent',
              borderColor: activeTab === 'guide' ? 'var(--border-strong)' : 'transparent',
              color: activeTab === 'guide' ? 'var(--tok-cyan)' : 'var(--text-secondary)',
            }}
            title="入门教程"
            aria-label="入门教程"
          >
            <BookOpenText size={17} weight={activeTab === 'guide' ? 'duotone' : 'regular'} />
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('settings')}
            className="w-8 h-8 rounded-md flex items-center justify-center border transition-colors"
            style={{
              backgroundColor: activeTab === 'settings' ? 'var(--bg-surface)' : 'transparent',
              borderColor: activeTab === 'settings' ? 'var(--border-strong)' : 'transparent',
              color: activeTab === 'settings' ? 'var(--tok-green)' : 'var(--text-secondary)',
            }}
            title="用户设置"
            aria-label="用户设置"
          >
            <GearSix size={17} weight={activeTab === 'settings' ? 'duotone' : 'regular'} />
          </button>
        </div>
      </div>
    </header>
  )
}
