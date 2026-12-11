import type { FontMonoId, FontSansId, ThemeId } from '../types'

export interface ThemePresetMeta {
  id: ThemeId
  name: string
  mode: 'dark' | 'light'
  tagline: string
  swatches: [string, string, string, string, string] // canvas, surface, primary CTA, pink/accent, cyan
}

export const THEME_PRESETS: ThemePresetMeta[] = [
  // Dark themes (7)
  {
    id: 'monokai',
    name: 'Monokai Classic',
    mode: 'dark',
    tagline: '经典编辑器暗色，暖灰基底配高辨识度语法色',
    swatches: ['#272822', '#2e2f29', '#a6e22e', '#f92672', '#66d9ef'],
  },
  {
    id: 'dracula',
    name: 'Dracula',
    mode: 'dark',
    tagline: '人气最高的暗紫霓虹主题，夜间看图柔和舒适',
    swatches: ['#282a36', '#313444', '#50fa7b', '#ff79c6', '#8be9fd'],
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    mode: 'dark',
    tagline: '东京夜色深蓝基底，清冷通透，二次元氛围绝配',
    swatches: ['#1a1b26', '#24283b', '#9ece6a', '#f7768e', '#7aa2f7'],
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    mode: 'dark',
    tagline: '柔和可可暗色与低刺激奶油粉彩，久看不累',
    swatches: ['#1e1e2e', '#262639', '#a6e3a1', '#f38ba8', '#89b4fa'],
  },
  {
    id: 'one-dark',
    name: 'One Dark Pro',
    mode: 'dark',
    tagline: 'VS Code 装机量第一的平衡暗灰蓝经典配色',
    swatches: ['#282c34', '#2f343e', '#98c379', '#e06c75', '#61afef'],
  },
  {
    id: 'nord',
    name: 'Nord',
    mode: 'dark',
    tagline: '北欧极光冷灰蓝，克制沉稳、注意力聚焦画面',
    swatches: ['#2e3440', '#3b4252', '#a3be8c', '#bf616a', '#88c0d0'],
  },
  {
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    mode: 'dark',
    tagline: '温暖复古暗棕与琥珀暖色，护眼低蓝光取向',
    swatches: ['#282828', '#32302f', '#b8bb26', '#fb4934', '#83a598'],
  },

  // Light themes (6)
  {
    id: 'latte',
    name: 'Catppuccin Latte',
    mode: 'light',
    tagline: '最热门的现代柔和浅色，不刺眼的冷灰纸面',
    swatches: ['#eff1f5', '#ffffff', '#2e8b20', '#d20f39', '#1e66f5'],
  },
  {
    id: 'github-light',
    name: 'GitHub Light',
    mode: 'light',
    tagline: '极简高对比白纸风格，标签层次清晰明快',
    swatches: ['#f6f8fa', '#ffffff', '#1a7f37', '#cf222e', '#0969da'],
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    mode: 'light',
    tagline: '经典暖米黄纸感配色，长时间白天工作最护眼',
    swatches: ['#fdf6e3', '#f5eed8', '#5b7300', '#d33682', '#2aa198'],
  },
  {
    id: 'tokyo-day',
    name: 'Tokyo Night Day',
    mode: 'light',
    tagline: 'Tokyo Night 日间版，清透蓝灰配深邃钴蓝',
    swatches: ['#e1e2e7', '#f0f1f5', '#387068', '#c64343', '#2e7de9'],
  },
  {
    id: 'gruvbox-light',
    name: 'Gruvbox Light',
    mode: 'light',
    tagline: '温润牛皮纸暖浅色，深棕文字搭配暖橙复古感',
    swatches: ['#fbf1c7', '#fff8dc', '#79740e', '#cc241d', '#076678'],
  },
  {
    id: 'rose-pine-dawn',
    name: 'Rosé Pine Dawn',
    mode: 'light',
    tagline: '柔和玫瑰晨曦米白，插画工作室质感温润优雅',
    swatches: ['#faf4ed', '#fffaf3', '#286983', '#b4637a', '#56949f'],
  },
]

export interface FontOptionMeta<T extends string> {
  id: T
  name: string
  description: string
  badge: string
  stack: string
}

export const SANS_FONT_OPTIONS: Array<FontOptionMeta<FontSansId>> = [
  {
    id: 'koma',
    name: 'Koma 默认（Plus Jakarta Sans + 思源黑体）',
    description: '内置离线打包，确保 Windows 与 macOS 渲染出完全一致的现代无衬线观感，告别 Windows 默认宋体/锯齿微软雅黑。',
    badge: 'Win/Mac 一致 · 推荐',
    stack: '"Plus Jakarta Sans Variable", "Noto Sans SC Variable", "PingFang SC", "Segoe UI Variable", "Microsoft YaHei UI", sans-serif',
  },
  {
    id: 'inter',
    name: 'Inter 现代极简（Inter + 思源黑体）',
    description: '高辨识度屏幕 UI 字体，字距均衡，适合密集的标签库与元数据表格浏览。',
    badge: 'Win/Mac 一致',
    stack: '"Inter Variable", "Noto Sans SC Variable", "PingFang SC", "Segoe UI", sans-serif',
  },
  {
    id: 'mono-ui',
    name: '全等宽工作台（JetBrains Mono + 思源黑体）',
    description: '整站界面采用 JetBrains Mono 英文数字搭配思源黑体中文，极客/编辑器质感拉满。',
    badge: 'Win/Mac 一致',
    stack: '"JetBrains Mono Variable", "Noto Sans SC Variable", "PingFang SC", monospace',
  },
  {
    id: 'system',
    name: '操作系统原生字体',
    description: '直接使用当前系统默认字体（macOS 苹方 / Windows Segoe UI + 微软雅黑），零字体文件开销。',
    badge: '系统默认',
    stack: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", sans-serif',
  },
]

export const MONO_FONT_OPTIONS: Array<FontOptionMeta<FontMonoId>> = [
  {
    id: 'jetbrains',
    name: 'JetBrains Mono（当前默认）',
    description: '已内置离线打包进前端，Booru Tag、Seed、CFG 与 ComfyUI JSON 在 Windows 上保持同样锐利精致的字形。',
    badge: 'Win/Mac 一致 · 推荐',
    stack: '"JetBrains Mono Variable", "JetBrains Mono", "Cascadia Code", "Consolas", ui-monospace, monospace',
  },
  {
    id: 'fira',
    name: 'Fira Code',
    description: '人气极高的编程等宽字体，支持优雅的符号连字，数字与标点清晰易读。',
    badge: 'Win/Mac 一致',
    stack: '"Fira Code Variable", "Fira Code", "Cascadia Code", "Consolas", ui-monospace, monospace',
  },
  {
    id: 'system-mono',
    name: '系统默认等宽',
    description: 'Windows 下优先使用 Cascadia Code / Consolas，macOS 使用 SF Mono。',
    badge: '系统默认',
    stack: '"Cascadia Code", "Cascadia Mono", "SF Mono", "Consolas", ui-monospace, monospace',
  },
]

export function getThemeMeta(id: string): ThemePresetMeta {
  return THEME_PRESETS.find((t) => t.id === id) || THEME_PRESETS[0]
}

export function getSansStack(id: FontSansId): string {
  return (SANS_FONT_OPTIONS.find((f) => f.id === id) || SANS_FONT_OPTIONS[0]).stack
}

export function getMonoStack(id: FontMonoId): string {
  return (MONO_FONT_OPTIONS.find((f) => f.id === id) || MONO_FONT_OPTIONS[0]).stack
}
