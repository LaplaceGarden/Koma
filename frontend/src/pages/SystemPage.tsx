import {
  ArrowsClockwise,
  Broom,
  Check,
  Copy,
  Cpu,
  DownloadSimple,
  FolderPlus,
  HardDrives,
  LinkSimple,
  Package,
  Play,
  StopCircle,
  Trash,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useState } from 'react'
import { api, formatBytes } from '../api/client'
import type { DuplicateGroup, StorageStats, SystemStatus, WatchedFolder } from '../types'

interface SystemPageProps {
  status: SystemStatus | null
  onRefreshStatus: () => void
  onSettingsSaved?: () => void
  onFreeVram: () => void
  freeingVram: boolean
  startingComfy: boolean
  stoppingComfy: boolean
  onStartComfy: () => void
  onStopComfy: () => void
  onNotify: (msg: string, kind?: 'success' | 'info' | 'error') => void
}

export function SystemPage({
  status,
  onRefreshStatus,
  onSettingsSaved,
  onFreeVram,
  freeingVram,
  startingComfy,
  stoppingComfy,
  onStartComfy,
  onStopComfy,
  onNotify,
}: SystemPageProps) {
  const [settings, setSettings] = useState<Record<string, string>>({})
  const [folders, setFolders] = useState<WatchedFolder[]>([])
  const [storage, setStorage] = useState<StorageStats | null>(null)
  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([])
  const [savingSettings, setSavingSettings] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [deduping, setDeduping] = useState(false)
  const [optimizingWebp, setOptimizingWebp] = useState(false)

  // New Watched Folder Form
  const [newFolderName, setNewFolderName] = useState('')
  const [newFolderPath, setNewFolderPath] = useState('')

  // extra_model_paths.yaml Generator
  const [sharedRoot, setSharedRoot] = useState('D:\\AI-Models')
  const [includeA1111, setIncludeA1111] = useState(true)
  const [generatedYaml, setGeneratedYaml] = useState('')
  const [copiedYaml, setCopiedYaml] = useState(false)

  // WebP Optimization Options
  const [webpLossless, setWebpLossless] = useState(false)
  const [webpQuality, setWebpQuality] = useState(92)

  const loadAll = useCallback(async () => {
    try {
      const [s, f, st, dup] = await Promise.all([
        api.getSettings(),
        api.getFolders(),
        api.getStorageStats(),
        api.getDuplicates(),
      ])
      setSettings(s)
      setFolders(f)
      setStorage(st)
      setDuplicates(dup)
      if (s.shared_models_root) setSharedRoot(s.shared_models_root)
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }, [onNotify])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  const saveSettings = async () => {
    setSavingSettings(true)
    try {
      const updated = await api.updateSettings({
        comfyui_url: settings.comfyui_url || 'http://127.0.0.1:8188',
        comfyui_output_dir: settings.comfyui_output_dir || '',
        comfyui_root_dir: settings.comfyui_root_dir || '',
        comfyui_launch_args: settings.comfyui_launch_args ?? '--windows-standalone-build --disable-auto-launch',
        engine_mode: settings.engine_mode || 'auto',
        thumb_cache_max_mb: settings.thumb_cache_max_mb || '256',
      })
      setSettings(updated)
      onRefreshStatus()
      onSettingsSaved?.()
      await loadAll()
      onNotify('引擎与缓存配置已保存，监听目录已同步完成扫描', 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setSavingSettings(false)
    }
  }

  const addWatchedFolder = async () => {
    if (!newFolderName.trim() || !newFolderPath.trim()) {
      onNotify('请填写目录名称与本地绝对路径', 'error')
      return
    }
    try {
      await api.addFolder({ name: newFolderName.trim(), path: newFolderPath.trim() })
      setNewFolderName('')
      setNewFolderPath('')
      await loadAll()
      onRefreshStatus()
      onNotify('已添加零拷贝监听目录并完成首次扫描', 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const removeWatchedFolder = async (folder: WatchedFolder) => {
    if (
      !window.confirm(
        `移除目录「${folder.name}」的监听索引？\n· 硬盘原图文件完好保留\n· 已收藏/评分/加备注/归图集的产物记录会自动保留`,
      )
    )
      return
    try {
      const res = await api.removeFolder(folder.id)
      await loadAll()
      onRefreshStatus()
      const preservedNote = res.preserved_curated ? `（已保留 ${res.preserved_curated} 条含收藏/评分/备注的记录）` : ''
      onNotify(`已移除监听索引，本地文件完好保留${preservedNote}`, 'info')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const scanAllFolders = async () => {
    setScanning(true)
    try {
      const res = await api.scanFolders()
      await loadAll()
      onRefreshStatus()
      onNotify(`扫描完成：新增 ${res.indexed}、更新 ${res.updated}、跳过 ${res.unchanged}`, 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setScanning(false)
    }
  }

  const executeDedupe = async (mode: 'hardlink' | 'trash') => {
    const label =
      mode === 'hardlink'
        ? '使用 NTFS/APFS 硬链接合并重复文件（路径全部保留，零感知释放重复磁盘空间）'
        : '将多余重复副本移入回收站'
    if (!window.confirm(`确认对所有重复文件组执行：${label}？`)) return
    setDeduping(true)
    try {
      const res = await api.runDedupe({ mode, keep_strategy: 'favorited_or_oldest' })
      if (res.errors?.length) {
        onNotify(`完成 ${res.processed_files} 个，部分提示：${res.errors[0]}`, 'info')
      } else if (mode === 'trash') {
        onNotify(
          `已将 ${res.processed_files} 个重复副本移入回收站（清空回收站后可释放 ${formatBytes(res.trashed_bytes || 0)}）`,
          'success',
        )
      } else {
        onNotify(`去重完成：处理 ${res.processed_files} 个副本，已释放 ${formatBytes(res.freed_bytes)}`, 'success')
      }
      await loadAll()
      onRefreshStatus()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setDeduping(false)
    }
  }

  const runWebpBatch = async () => {
    if (!window.confirm('确认将较大的 PNG 产物批量转换为 WebP（转换后自动把 Prompt/Seed 等元数据写入 EXIF 和数据库，并替换原 PNG）？')) {
      return
    }
    setOptimizingWebp(true)
    try {
      const res = await api.optimizeWebp({
        lossless: webpLossless,
        quality: webpQuality,
        min_size_kb: 200,
        limit: 100,
      })
      onNotify(
        `批量优化完成：转换 ${res.converted} 张，跳过 ${res.skipped} 张，净省磁盘 ${formatBytes(res.saved_bytes)}`,
        'success',
      )
      await loadAll()
      onRefreshStatus()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    } finally {
      setOptimizingWebp(false)
    }
  }

  const handlePurgeThumbs = async () => {
    try {
      const res = await api.purgeThumbs()
      onNotify(`已清理 ${res.deleted_files} 个缩略图缓存，释放 ${formatBytes(res.freed_bytes)}`, 'success')
      loadAll()
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const buildYaml = async () => {
    try {
      const res = await api.generateExtraModelPaths({
        base_path: sharedRoot,
        include_a1111_style: includeA1111,
      })
      setGeneratedYaml(res.yaml)
      onNotify('已生成 ComfyUI extra_model_paths.yaml', 'success')
    } catch (err) {
      onNotify((err as Error).message, 'error')
    }
  }

  const downloadYaml = () => {
    if (!generatedYaml) return
    const blob = new Blob([generatedYaml], { type: 'text/yaml' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'extra_model_paths.yaml'
    a.click()
    URL.revokeObjectURL(url)
  }

  const gpu = status?.telemetry.gpus?.[0]
  const ram = status?.telemetry.ram

  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="max-w-[1280px] mx-auto space-y-4">
        {/* TOP ROW: Live Performance & Memory Telemetry */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="surface-card p-3.5 space-y-1">
            <div className="text-[11px] flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
              <span>后端引擎状态</span>
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: status?.comfyui.connected ? 'var(--tok-green)' : 'var(--tok-yellow)' }}
              />
            </div>
            <div className="text-base font-bold font-mono">
              {status?.comfyui.connected ? 'ComfyUI 已连接' : 'Sandbox 演示模式'}
            </div>
            <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              {status?.comfyui.connected
                ? status.comfyui.url
                : '启动本地 ComfyUI 后自动切换 GPU 出图'}
            </div>
          </div>

          <div className="surface-card p-3.5 space-y-1">
            <div className="text-[11px] flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
              <span>工作台自身内存占用</span>
              <Cpu size={14} style={{ color: 'var(--tok-green)' }} />
            </div>
            <div className="text-base font-bold font-mono" style={{ color: 'var(--tok-green)' }}>
              {formatBytes(status?.telemetry.server_rss_bytes ?? 0)}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              0 MB 显存占用 · 非 Electron 纯原生服务
            </div>
          </div>

          <div className="surface-card p-3.5 space-y-1">
            <div className="text-[11px] flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
              <span>{gpu ? 'GPU 显存 (VRAM)' : '宿主机内存 (RAM)'}</span>
              <span className="font-mono">{gpu ? `${gpu.vram_percent}%` : `${ram?.percent ?? 0}%`}</span>
            </div>
            <div className="text-base font-bold font-mono">
              {gpu
                ? `${formatBytes(gpu.vram_used_bytes)} / ${formatBytes(gpu.vram_total_bytes)}`
                : `${formatBytes(ram?.used_bytes ?? 0)} / ${formatBytes(ram?.total_bytes ?? 0)}`}
            </div>
            <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              {gpu ? gpu.name : `可用内存 ${formatBytes(ram?.available_bytes ?? 0)}`}
            </div>
          </div>

          <div className="surface-card p-3.5 space-y-1">
            <div className="text-[11px] flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
              <span>产物总占盘 / 可回收</span>
              <HardDrives size={14} style={{ color: 'var(--tok-cyan)' }} />
            </div>
            <div className="text-base font-bold font-mono">
              {formatBytes(storage?.active_bytes ?? 0)}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--tok-orange)' }}>
              重复副本可回收 {formatBytes(storage?.duplicate_reclaimable_bytes ?? 0)} · 硬盘剩余 {formatBytes(storage?.disk_free_bytes ?? 0)}
            </div>
          </div>
        </div>

        {/* ROW 2: ComfyUI Engine Config + Zero-Copy Watched Folders */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* ComfyUI Connection & VRAM Control */}
          <div className="surface-card p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold m-0">ComfyUI 后台启动与连接</h2>
                <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  工作台自身不加载 PyTorch，支持一键在后台静默拉起本地 ComfyUI 并复用显存缓存。
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!status?.comfyui.connected ? (
                  <button
                    type="button"
                    onClick={onStartComfy}
                    disabled={startingComfy || Boolean(status?.comfyui.starting)}
                    className="btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                  >
                    <Play size={13} weight="fill" />
                    <span>{startingComfy || status?.comfyui.starting ? '正在启动后台...' : '启动 ComfyUI 后台'}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={onFreeVram}
                      disabled={freeingVram}
                      className="btn-secondary px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                    >
                      <Broom size={14} style={{ color: 'var(--tok-orange)' }} />
                      <span>{freeingVram ? '释放中...' : '一键释放显存'}</span>
                    </button>
                    {status?.comfyui.managed && (
                      <button
                        type="button"
                        onClick={onStopComfy}
                        disabled={stoppingComfy}
                        className="btn-danger px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                      >
                        <StopCircle size={14} />
                        <span>{stoppingComfy ? '停止中...' : '停止后台'}</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="space-y-2.5">
              <div>
                <label className="block text-xs font-medium mb-1">ComfyUI API 地址</label>
                <input
                  type="text"
                  value={settings.comfyui_url || ''}
                  onChange={(e) => setSettings((s) => ({ ...s, comfyui_url: e.target.value }))}
                  placeholder="http://127.0.0.1:8188"
                  className="input-control w-full px-3 py-1.5 text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-medium mb-1">
                  ComfyUI 安装根目录（留空将自动从输出目录推断）
                </label>
                <input
                  type="text"
                  value={settings.comfyui_root_dir || ''}
                  onChange={(e) => setSettings((s) => ({ ...s, comfyui_root_dir: e.target.value }))}
                  placeholder={status?.comfyui.resolved_root || '例如：C:\\AI\\ComfyUI_windows_portable'}
                  className="input-control w-full px-3 py-1.5 text-xs font-mono"
                />
                {status?.comfyui.resolved_root && (
                  <div className="text-[11px] mt-1 font-mono truncate" style={{ color: 'var(--tok-green)' }}>
                    当前识别目录：{status.comfyui.resolved_root}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium mb-1">ComfyUI 后台启动附加参数</label>
                <input
                  type="text"
                  value={settings.comfyui_launch_args ?? ''}
                  onChange={(e) => setSettings((s) => ({ ...s, comfyui_launch_args: e.target.value }))}
                  placeholder="--windows-standalone-build --disable-auto-launch"
                  className="input-control w-full px-3 py-1.5 text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-medium mb-1">
                  ComfyUI 本地 output 目录（推荐填写，实现 100% 零拷贝出图索引）
                </label>
                <input
                  type="text"
                  value={settings.comfyui_output_dir || ''}
                  onChange={(e) => setSettings((s) => ({ ...s, comfyui_output_dir: e.target.value }))}
                  placeholder="例如 Windows：D:\ComfyUI\output"
                  className="input-control w-full px-3 py-1.5 text-xs font-mono"
                />
                <div className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
                  填写后，ComfyUI 生成的新图将直接原地索引入库，不会复制第二份 PNG 浪费 SSD 空间。
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1">默认执行模式</label>
                  <select
                    value={settings.engine_mode || 'auto'}
                    onChange={(e) => setSettings((s) => ({ ...s, engine_mode: e.target.value }))}
                    className="input-control w-full px-2.5 py-1.5 text-xs"
                  >
                    <option value="auto">自动（优先 ComfyUI，离线回退 Sandbox）</option>
                    <option value="comfyui">仅使用本地 ComfyUI</option>
                    <option value="sandbox">仅使用 Sandbox 演示引擎</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">缩略图缓存磁盘上限 (MB)</label>
                  <input
                    type="number"
                    min={32}
                    max={4096}
                    value={settings.thumb_cache_max_mb || '256'}
                    onChange={(e) => setSettings((s) => ({ ...s, thumb_cache_max_mb: e.target.value }))}
                    className="input-control w-full px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button type="button" disabled={savingSettings} onClick={saveSettings} className="btn-primary px-4 py-1.5 text-xs">
                  {savingSettings ? '保存中...' : '保存并检测连接'}
                </button>
              </div>
            </div>
          </div>

          {/* Zero-Copy Watched Folders */}
          <div className="surface-card p-4 flex flex-col justify-between gap-3">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold m-0">零拷贝监听目录</h2>
                  <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    直接索引你硬盘上已有的生图目录（ComfyUI / Forge / WebUI），不复制任何原图文件。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={scanAllFolders}
                  disabled={scanning}
                  className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
                >
                  <ArrowsClockwise size={13} className={scanning ? 'animate-spin' : ''} />
                  <span>{scanning ? '扫描中' : '全量增量扫描'}</span>
                </button>
              </div>

              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {folders.map((f) => (
                  <div
                    key={f.id}
                    className="p-2.5 rounded-md border flex items-center justify-between gap-2 text-xs"
                    style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-medium flex items-center gap-1.5">
                        <span>{f.name}</span>
                        {f.is_default && (
                          <span className="tok-pill tok-green px-1.5 py-0.2 rounded text-[10px]">默认</span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {f.path}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        {f.artifact_count} 张 · {formatBytes(f.total_bytes)}
                      </span>
                      {!f.is_default && (
                        <button
                          type="button"
                          onClick={() => removeWatchedFolder(f)}
                          className="p-1 opacity-70 hover:opacity-100"
                          title="取消监听（不删除原文件）"
                        >
                          <Trash size={14} style={{ color: 'var(--tok-red)' }} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Add new folder */}
            <div className="pt-2 border-t grid grid-cols-1 sm:grid-cols-[120px_1fr_auto] gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
              <input
                type="text"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="目录别名"
                className="input-control px-2.5 py-1.5 text-xs"
              />
              <input
                type="text"
                value={newFolderPath}
                onChange={(e) => setNewFolderPath(e.target.value)}
                placeholder="本机绝对路径，如 D:\ComfyUI\output"
                className="input-control px-2.5 py-1.5 text-xs font-mono"
              />
              <button
                type="button"
                onClick={addWatchedFolder}
                className="btn-secondary px-3 py-1.5 text-xs inline-flex items-center gap-1 whitespace-nowrap"
              >
                <FolderPlus size={14} style={{ color: 'var(--tok-green)' }} />
                <span>挂载目录</span>
              </button>
            </div>
          </div>
        </div>

        {/* ROW 3: Disk Space Reuse Toolkit (Duplicates Hardlink, PNG->WebP, Thumb Cache) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* SHA-256 Duplicate Finder & NTFS Hardlink Deduplication */}
          <div className="surface-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold m-0 flex items-center gap-1.5">
                  <LinkSimple size={16} style={{ color: 'var(--tok-cyan)' }} />
                  <span>SHA-256 重复图检测与硬链接去重</span>
                </h2>
                <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Windows NTFS 原生支持硬链接：多目录完全相同的图片只占一份物理空间，且所有路径照常可用。
                </p>
              </div>
            </div>

            {duplicates.length === 0 ? (
              <div
                className="p-4 rounded-md border text-xs flex items-center justify-between"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
              >
                <span style={{ color: 'var(--tok-green)' }}>当前没有物理重复的图片副本，磁盘复用率良好！</span>
                {storage && storage.hardlinked_saved_bytes > 0 && (
                  <span className="font-mono" style={{ color: 'var(--tok-cyan)' }}>
                    已通过硬链接节省 {formatBytes(storage.hardlinked_saved_bytes)}
                  </span>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>
                    发现 <strong className="font-mono">{duplicates.length}</strong> 组重复图片，可回收{' '}
                    <strong className="font-mono" style={{ color: 'var(--tok-orange)' }}>
                      {formatBytes(storage?.duplicate_reclaimable_bytes ?? 0)}
                    </strong>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={deduping}
                      onClick={() => executeDedupe('hardlink')}
                      className="btn-primary px-3 py-1 text-xs inline-flex items-center gap-1"
                    >
                      <LinkSimple size={13} />
                      <span>硬链接去重（推荐）</span>
                    </button>
                    <button
                      type="button"
                      disabled={deduping}
                      onClick={() => executeDedupe('trash')}
                      className="btn-secondary px-2.5 py-1 text-xs"
                    >
                      副本移回收站
                    </button>
                  </div>
                </div>

                <div className="max-h-48 overflow-y-auto space-y-2">
                  {duplicates.map((grp) => (
                    <div
                      key={grp.sha256}
                      className="p-2 rounded border text-[11px] space-y-1"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between font-mono">
                        <span style={{ color: 'var(--tok-cyan)' }}>SHA {grp.sha256.slice(0, 12)}</span>
                        <span style={{ color: 'var(--tok-orange)' }}>
                          {grp.physical_copies} 份物理副本 · 可省 {formatBytes(grp.reclaimable_bytes)}
                        </span>
                      </div>
                      {grp.items.map((it) => (
                        <div key={it.id} className="truncate font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {it.already_hardlinked ? '[已硬链] ' : '[物理副本] '}
                          {it.file_path}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* PNG -> WebP Metadata-Preserving Optimizer & Cache Control */}
          <div className="surface-card p-4 space-y-3">
            <div>
              <h2 className="text-sm font-semibold m-0 flex items-center gap-1.5">
                <Package size={16} style={{ color: 'var(--tok-green)' }} />
                <span>PNG → WebP 无损/高画质压缩与缓存清理</span>
              </h2>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                ComfyUI 默认 PNG 单张 3~6 MB；转 WebP 可省 40%~85% 硬盘空间，同时自动将提示词与参数写入 EXIF。
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-2.5 rounded border" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>当前未压缩 PNG</div>
                <div className="font-mono font-semibold mt-0.5">
                  {storage?.png_count ?? 0} 张 · {formatBytes(storage?.png_bytes ?? 0)}
                </div>
              </div>
              <div className="p-2.5 rounded border" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>缩略图缓存 / SQLite 库</div>
                <div className="font-mono font-semibold mt-0.5">
                  {formatBytes(storage?.thumb_bytes ?? 0)} / {formatBytes(storage?.db_bytes ?? 0)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={webpLossless}
                    onChange={(e) => setWebpLossless(e.target.checked)}
                  />
                  <span>完全无损 (Lossless)</span>
                </label>
                {!webpLossless && (
                  <label className="inline-flex items-center gap-1.5 font-mono">
                    <span>质量 {webpQuality}</span>
                    <input
                      type="range"
                      min={80}
                      max={98}
                      value={webpQuality}
                      onChange={(e) => setWebpQuality(Number(e.target.value))}
                      className="w-20 accent-[var(--tok-green)]"
                    />
                  </label>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={optimizingWebp || (storage?.png_count ?? 0) === 0}
                  onClick={runWebpBatch}
                  className="btn-primary px-3 py-1.5 text-xs"
                >
                  {optimizingWebp ? '压缩中...' : '批量转 WebP'}
                </button>
                <button type="button" onClick={handlePurgeThumbs} className="btn-secondary px-2.5 py-1.5 text-xs">
                  清空缩略图缓存
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* ROW 4: ComfyUI Shared Model Disk Reuse (extra_model_paths.yaml) */}
        <div className="surface-card p-4 space-y-3">
          <div>
            <h2 className="text-sm font-semibold m-0">底模与 LoRA 跨工具磁盘复用向导（extra_model_paths.yaml）</h2>
            <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--text-muted)' }}>
              单个 Illustrious-XL / Anima <code className="font-mono">.safetensors</code> 底模动辄 4~10 GB。把所有模型统一放在一个独立盘符目录（如 <code className="font-mono">D:\AI-Models</code>），用此配置让 ComfyUI / Forge / WebUI 共享同一份物理文件，彻底杜绝重复占用几十 GB SSD。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={sharedRoot}
              onChange={(e) => setSharedRoot(e.target.value)}
              placeholder="D:\AI-Models"
              className="input-control flex-1 min-w-[220px] px-3 py-1.5 text-xs font-mono"
            />
            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer px-2">
              <input type="checkbox" checked={includeA1111} onChange={(e) => setIncludeA1111(e.target.checked)} />
              <span>附带 Forge / WebUI 兼容段</span>
            </label>
            <button type="button" onClick={buildYaml} className="btn-primary px-3.5 py-1.5 text-xs">
              生成配置
            </button>
            {generatedYaml && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(generatedYaml).catch(() => {})
                    setCopiedYaml(true)
                    window.setTimeout(() => setCopiedYaml(false), 1500)
                  }}
                  className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
                >
                  {copiedYaml ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedYaml ? '已复制' : '复制'}</span>
                </button>
                <button
                  type="button"
                  onClick={downloadYaml}
                  className="btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
                >
                  <DownloadSimple size={13} />
                  <span>下载 yaml</span>
                </button>
              </>
            )}
          </div>

          {generatedYaml && (
            <pre
              className="p-3 rounded-md border font-mono text-[11px] overflow-x-auto m-0 leading-relaxed"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              {generatedYaml}
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}
