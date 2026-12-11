import {
  ArrowRight,
  BookOpenText,
  FlowArrow,
  HardDrives,
  Images,
  Lightbulb,
  Question,
  SlidersHorizontal,
  Sparkle,
  Tag,
} from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import type { ActiveTab } from '../types'

interface GuidePageProps {
  onJumpTab: (tab: ActiveTab) => void
}

interface SectionMeta {
  id: string
  title: string
  short: string
}

const SECTIONS: SectionMeta[] = [
  { id: 'overview', title: '1. 先看懂：Koma 和 ComfyUI 是什么关系', short: '1. 快速上手' },
  { id: 'prompt', title: '2. 怎么写提示词：标签、顺序与权重', short: '2. 提示词与权重' },
  { id: 'models', title: '3. 主模型、LoRA 怎么选，去哪下载', short: '3. 模型与下载' },
  { id: 'params', title: '4. 右侧参数怎么调（附推荐数值）', short: '4. 常用参数' },
  { id: 'workflow', title: '5. 导入你在 Windows 上的 ComfyUI 工作流', short: '5. ComfyUI 工作流' },
  { id: 'artifacts', title: '6. 怎么管理、复用和对比画好的图', short: '6. 管理与对比' },
  { id: 'storage', title: '7. 省显存、省硬盘的实用办法', short: '7. 省显存与硬盘' },
  { id: 'faq', title: '8. 常见问题速查', short: '8. 常见问题' },
]

export function GuidePage({ onJumpTab }: GuidePageProps) {
  const [activeId, setActiveId] = useState<string>('overview')
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = scrollContainerRef.current
    if (!root || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible.length > 0) {
          const id = visible[0].target.id.replace(/^guide-/, '')
          if (id) setActiveId(id)
        }
      },
      { root, rootMargin: '-12% 0px -65% 0px', threshold: 0.01 },
    )
    for (const s of SECTIONS) {
      const el = document.getElementById(`guide-${s.id}`)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [])

  const scrollTo = (id: string) => {
    setActiveId(id)
    const el = document.getElementById(`guide-${id}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className="h-full grid grid-cols-1 lg:grid-cols-[230px_1fr] overflow-hidden">
      {/* Left Sticky Outline */}
      <aside
        className="hidden lg:flex flex-col border-r p-3 overflow-y-auto shrink-0"
        style={{
          backgroundColor: 'var(--bg-sidebar)',
          borderColor: 'var(--border)',
        }}
      >
        <div className="px-2 py-1.5 mb-2">
          <div className="text-xs font-semibold flex items-center gap-1.5">
            <BookOpenText size={15} style={{ color: 'var(--tok-green)' }} />
            <span>目录</span>
          </div>
          <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
            大约 3 分钟看完，随时可查阅
          </div>
        </div>

        <nav className="space-y-0.5" aria-label="教程目录">
          {SECTIONS.map((s) => {
            const active = activeId === s.id
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => scrollTo(s.id)}
                className="w-full text-left px-2.5 py-2 rounded-md text-xs transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                {s.short}
              </button>
            )
          })}
        </nav>

        <div
          className="mt-auto pt-3 border-t space-y-1.5 text-[11px]"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
        >
          <div>小提示：工作台里带「?」图标的参数都可以把鼠标放上去看中文解释。</div>
          <button
            type="button"
            onClick={() => onJumpTab('studio')}
            className="btn-primary w-full py-1.5 px-3 text-xs inline-flex items-center justify-center gap-1.5 mt-1"
          >
            <Sparkle size={14} weight="fill" />
            <span>去试着画一张</span>
          </button>
        </div>
      </aside>

      {/* Main Comfortable Reading Column */}
      <div ref={scrollContainerRef} className="h-full overflow-y-auto p-4 md:p-6">
        <article className="max-w-[820px] mx-auto space-y-6 pb-12">
          {/* Intro Header */}
          <header className="surface-card p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-bold m-0 flex items-center gap-2">
                  <BookOpenText size={20} style={{ color: 'var(--tok-green)' }} />
                  <span>Koma 新手使用说明与入门教程</span>
                </h1>
                <p className="text-xs m-0 mt-1.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  写给完全没有 AI 绘画基础的朋友。不需要懂代码或数学，看完下面这几节，就能在本机顺手出图、整理标签和管理成品。
                </p>
              </div>
              <button
                type="button"
                onClick={() => onJumpTab('studio')}
                className="btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5 shrink-0"
              >
                <span>打开生图工作台</span>
                <ArrowRight size={14} />
              </button>
            </div>

            {/* Mobile quick jump */}
            <div className="flex flex-wrap gap-1.5 lg:hidden pt-1">
              {SECTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => scrollTo(s.id)}
                  className="btn-secondary px-2 py-1 text-[11px]"
                >
                  {s.short}
                </button>
              ))}
            </div>
          </header>

          {/* 1. Overview & Quick Start */}
          <section id="guide-overview" className="surface-card p-5 space-y-4 scroll-mt-4">
            <h2 className="text-sm font-bold m-0 flex items-center gap-2">
              <Sparkle size={16} style={{ color: 'var(--tok-green)' }} />
              <span>1. 先看懂：Koma 和 ComfyUI 是什么关系？</span>
            </h2>

            <div className="space-y-2 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              <p className="m-0">
                你可以把电脑上本地画图分成两部分：
              </p>
              <ul className="m-0 pl-5 space-y-1.5">
                <li>
                  <strong style={{ color: 'var(--text-primary)' }}>ComfyUI</strong> 负责真正的显卡计算与画图，相当于后台的“画室和发动机”。
                </li>
                <li>
                  <strong style={{ color: 'var(--text-primary)' }}>Koma（本工作台）</strong> 是你面前的控制台和相册，帮你整理提示词、调参数、看成图和省硬盘。点「立即生成」后，Koma 会把任务自动交给 ComfyUI 来画。
                </li>
                <li>
                  <strong style={{ color: 'var(--text-primary)' }}>还没开 ComfyUI 也能先用</strong>：如果本地 ComfyUI 没启动，顶栏会显示黄色的 <code className="font-mono">Sandbox</code>（演示模式）。这时不占显卡，点生成会出一张演示图，方便你先练手熟悉界面。
                </li>
              </ul>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
              <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold" style={{ color: 'var(--tok-green)' }}>第一步：启动 ComfyUI</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  在 Windows 上运行 ComfyUI，保持窗口开着（默认地址是 <code className="font-mono">127.0.0.1:8188</code>）。Koma 顶栏变绿显示 <code className="font-mono">ComfyUI</code> 就连上了。
                </div>
              </div>
              <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold" style={{ color: 'var(--tok-cyan)' }}>第二步：关联输出目录</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  到「引擎与存储」填入 ComfyUI 的 <code className="font-mono">output</code> 文件夹路径并保存，之后画好的图会自动出现在「产物管理」里，不会多占硬盘。
                </div>
              </div>
              <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold" style={{ color: 'var(--tok-pink)' }}>第三步：挑标签出图</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  回到「生图工作台」，从左侧点选想要的标签（或者直接选一个预置配方），按「立即生成」或 <code className="font-mono">Ctrl+Enter</code>。
                </div>
              </div>
            </div>
          </section>

          {/* 2. Prompt Tags, Order & Weights */}
          <section id="guide-prompt" className="surface-card p-5 space-y-4 scroll-mt-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold m-0 flex items-center gap-2">
                <Tag size={16} style={{ color: 'var(--tok-cyan)' }} />
                <span>2. 怎么写提示词：标签、顺序与权重</span>
              </h2>
              <button
                type="button"
                onClick={() => onJumpTab('tags')}
                className="text-xs hover:underline"
                style={{ color: 'var(--tok-cyan)' }}
              >
                去管理我的标签库 →
              </button>
            </div>

            <div className="space-y-2.5 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              <p className="m-0">
                <strong style={{ color: 'var(--text-primary)' }}>正向提示词</strong>用来告诉 AI “画面里要有啥”，
                <strong style={{ color: 'var(--text-primary)' }}>反向提示词</strong>用来告诉 AI “尽量别出现哪些毛病”（比如画崩的手、模糊、水印）。
                二次元模型大多用英文短词配合英文逗号来写，这种标准短词圈内常叫 <code className="font-mono">Booru Tag</code>（标签）。
              </p>

              {/* Visual Tag Chip Example */}
              <div
                className="p-3 rounded-lg border space-y-2"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  看懂工作台里的标签卡片：
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="tok-pill tok-green px-2 py-1 rounded text-xs inline-flex items-center gap-1.5">
                    <span className="font-mono font-medium">masterpiece</span>
                    <span style={{ color: 'var(--text-muted)' }}>杰作</span>
                  </span>
                  <span className="tok-pill tok-yellow px-2 py-1 rounded text-xs inline-flex items-center gap-1.5">
                    <span className="font-mono font-medium">silver hair</span>
                    <span style={{ color: 'var(--text-muted)' }}>银发</span>
                    <span className="font-mono font-semibold px-1 rounded" style={{ backgroundColor: 'color-mix(in srgb, var(--tok-yellow) 24%, transparent)', color: 'var(--tok-yellow)' }}>
                      1.2
                    </span>
                  </span>
                  <span className="tok-pill tok-purple px-2 py-1 rounded text-xs inline-flex items-center gap-1.5 opacity-45">
                    <span className="font-mono font-medium line-through">sunset</span>
                    <span style={{ color: 'var(--text-muted)' }}>日落（已临时关闭）</span>
                  </span>
                </div>
                <ul className="m-0 pl-5 space-y-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <li>
                    <strong style={{ color: 'var(--text-primary)' }}>旁边的数字（如 1.2）是权重</strong>：默认是 <code className="font-mono">1.0</code>（平时不显示）。点 <code className="font-mono">+</code> 调到 <code className="font-mono">1.1 ～ 1.3</code> 会加强这个元素；点 <code className="font-mono">-</code> 调到 <code className="font-mono">0.7 ～ 0.9</code> 会减弱。一般不要超过 <code className="font-mono">1.4</code>，容易画崩。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--text-primary)' }}>单击标签文字可以临时关闭</strong>：变灰带删除线表示这次生图先不用它，但不会删掉，方便反复对比加不加这个词的效果。
                  </li>
                  <li>
                    <strong style={{ color: 'var(--text-primary)' }}>悬浮可调顺序</strong>：鼠标放上去点 <code className="font-mono">←</code> / <code className="font-mono">→</code> 能把标签往前或往后挪；右上角点「纯文本」可以直接粘贴别人分享的整段提示词。
                  </li>
                </ul>
              </div>

              {/* Order guideline */}
              <div className="space-y-2 pt-1">
                <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  标签顺序有讲究：越靠前的词，AI 越重视
                </div>
                <p className="m-0" style={{ color: 'var(--text-muted)' }}>
                  建议按「先定画质和主角，再写外貌穿着，最后补动作和背景」的顺序排列。如果觉得某个背景或光影不明显，先把它往前挪，还不够再把权重加到 <code className="font-mono">1.1 ～ 1.2</code>：
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                  {[
                    ['1. 画质', 'masterpiece, best quality, newest'],
                    ['2. 人数与角色', '1girl, solo（或具体角色英文名）'],
                    ['3. 画风与景别', 'anime coloring, cowboy shot, upper body'],
                    ['4. 外貌特征', 'silver hair, long hair, red eyes'],
                    ['5. 服装配饰', 'serafuku, school uniform, glasses'],
                    ['6. 表情与动作', 'looking at viewer, gentle smile, sitting'],
                    ['7. 场景与光影', 'cherry blossoms, sunset, backlighting'],
                    ['8. 反向排除', 'worst quality, low quality, bad hands, watermark'],
                  ].map(([k, v]) => (
                    <div
                      key={k}
                      className="px-2.5 py-1.5 rounded border flex items-baseline gap-2"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                    >
                      <span className="font-semibold shrink-0" style={{ color: 'var(--text-primary)' }}>{k}</span>
                      <span className="font-mono truncate" style={{ color: 'var(--text-muted)' }}>{v}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* 3. Models & Downloads */}
          <section id="guide-models" className="surface-card p-5 space-y-4 scroll-mt-4">
            <h2 className="text-sm font-bold m-0 flex items-center gap-2">
              <Lightbulb size={16} style={{ color: 'var(--tok-yellow)' }} />
              <span>3. 主模型、LoRA 怎么选，去哪下载？</span>
            </h2>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr style={{ backgroundColor: 'var(--bg-sidebar)' }}>
                    <th className="text-left px-3 py-2 border-b font-semibold w-32" style={{ borderColor: 'var(--border)' }}>名词</th>
                    <th className="text-left px-3 py-2 border-b font-semibold" style={{ borderColor: 'var(--border)' }}>白话解释与用法</th>
                  </tr>
                </thead>
                <tbody style={{ color: 'var(--text-secondary)' }}>
                  <tr>
                    <td className="px-3 py-2.5 border-b font-semibold align-top" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                      Illustrious-XL
                    </td>
                    <td className="px-3 py-2.5 border-b leading-relaxed" style={{ borderColor: 'var(--border-subtle)' }}>
                      基于 SDXL 的主流二次元主模型系列。现成的角色、服装、画风 LoRA 最多，最适合用一个个英文标签精细调整画面。
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2.5 border-b font-semibold align-top" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                      Anima / Turbo
                    </td>
                    <td className="px-3 py-2.5 border-b leading-relaxed" style={{ borderColor: 'var(--border-subtle)' }}>
                      新一代二次元模型，在 ComfyUI 里支持很好。不仅认标签，还能直接看懂<strong>完整的英文句子</strong>（填在工作台的「自然语言场景描述」框里），光影和环境氛围很自然。<code className="font-mono">Anima Turbo</code> 是加速版，只需 6 步左右就能快速出草图看构图。
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2.5 border-b font-semibold align-top" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                      LoRA
                    </td>
                    <td className="px-3 py-2.5 border-b leading-relaxed" style={{ borderColor: 'var(--border-subtle)' }}>
                      体积几十到几百 MB 的补充模型，挂在主模型上用来画特定动漫角色、衣服或画师风格。一般权重设 <code className="font-mono">0.6 ～ 0.9</code>，并且记得把作者页面写的「触发词」加到正向提示词里。
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="p-3 rounded-lg border text-xs space-y-1.5" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>常用下载网站（下载文件只认准 <code className="font-mono">.safetensors</code> 后缀，更安全）：</div>
              <div>· <strong>Civitai（C 站）</strong>：二次元主模型和角色/画风 LoRA 最全，每张例图都能直接抄提示词和参数。</div>
              <div>· <strong>Hugging Face</strong>：官方原版主模型、VAE、文本编码器（如 Qwen）等基础文件的首发仓库。</div>
              <div>· <strong>国内直连替代</strong>：找中文或热门搬运模型可以用 <strong>LiblibAI（哩布哩布）</strong>，下官方原版基础文件可以用 <strong>魔搭社区（ModelScope）</strong>。</div>
            </div>
          </section>

          {/* 4. Parameters Cheat Sheet */}
          <section id="guide-params" className="surface-card p-5 space-y-4 scroll-mt-4">
            <h2 className="text-sm font-bold m-0 flex items-center gap-2">
              <SlidersHorizontal size={16} style={{ color: 'var(--tok-orange)' }} />
              <span>4. 右侧参数怎么调？（新手直接照抄这一张表）</span>
            </h2>

            <p className="text-xs m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              可以把 AI 画图想象成：你给画师提要求，画师对着一张满是雪花噪点的纸，一遍遍把画面擦清楚、画精细。
            </p>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr style={{ backgroundColor: 'var(--bg-sidebar)' }}>
                    <th className="text-left px-3 py-2 border-b font-semibold w-28" style={{ borderColor: 'var(--border)' }}>参数</th>
                    <th className="text-left px-3 py-2 border-b font-semibold" style={{ borderColor: 'var(--border)' }}>它管什么</th>
                    <th className="text-left px-3 py-2 border-b font-semibold w-48" style={{ borderColor: 'var(--border)' }}>推荐取值</th>
                  </tr>
                </thead>
                <tbody style={{ color: 'var(--text-secondary)' }}>
                  <tr>
                    <td className="px-3 py-2 border-b font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>步数 Steps</td>
                    <td className="px-3 py-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>一共细化画几遍。太低会模糊，太高只是变慢。</td>
                    <td className="px-3 py-2 border-b font-mono" style={{ borderColor: 'var(--border-subtle)', color: 'var(--tok-green)' }}>普通 20~30 / Turbo 4~8</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 border-b font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>引导系数 CFG</td>
                    <td className="px-3 py-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>有多严格听提示词。太低容易跑偏，超过 10 容易发焦变脏。</td>
                    <td className="px-3 py-2 border-b font-mono" style={{ borderColor: 'var(--border-subtle)', color: 'var(--tok-cyan)' }}>Illustrious 5~7 / Anima 4~6 / Turbo 1~2</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 border-b font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>种子 Seed</td>
                    <td className="px-3 py-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>随机起点编号。参数和种子都一样就能画出几乎相同的图。</td>
                    <td className="px-3 py-2 border-b font-mono" style={{ borderColor: 'var(--border-subtle)' }}>-1 随机 / 固定数字微调</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 border-b font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>分辨率</td>
                    <td className="px-3 py-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>图片宽和高。过大容易显存不足或出现重影。</td>
                    <td className="px-3 py-2 border-b font-mono" style={{ borderColor: 'var(--border-subtle)' }}>832×1216 / 1024×1024 / 1216×832</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 border-b font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>采样器/调度器</td>
                    <td className="px-3 py-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>每一步细化画面的计算方式，新手直接照抄模型作者推荐即可。</td>
                    <td className="px-3 py-2 border-b font-mono" style={{ borderColor: 'var(--border-subtle)' }}>euler_ancestral + normal</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 font-semibold" style={{ color: 'var(--text-primary)' }}>批量张数</td>
                    <td className="px-3 py-2">一次连续生成几张图。显存 8~12 GB 建议设为 1。</td>
                    <td className="px-3 py-2 font-mono">1（或 2~4 批量挑图）</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 5. Windows ComfyUI Workflow */}
          <section id="guide-workflow" className="surface-card p-5 space-y-3.5 scroll-mt-4">
            <h2 className="text-sm font-bold m-0 flex items-center gap-2">
              <FlowArrow size={16} style={{ color: 'var(--tok-purple)' }} />
              <span>5. 怎么直接用你在 Windows 上的 ComfyUI 工作流？</span>
            </h2>

            <div className="space-y-2.5 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              <p className="m-0">
                如果你平时在 ComfyUI 里已经搭好了自己的工作流（比如带高清放大、修脸、姿势控制），不需要在 Koma 里重新连线，直接导进来就能用：
              </p>
              <ol className="m-0 pl-5 space-y-2">
                <li>
                  <strong style={{ color: 'var(--text-primary)' }}>最简单的方法（推荐）</strong>：切到「生图工作台」，点顶部第 4 张卡片「ComfyUI 工作流」，把你用那个工作流画出来的<strong>任意一张原图 PNG</strong> 拖进面板。ComfyUI 原图里自带完整工作流，Koma 会自动提取出来。
                </li>
                <li>
                  <strong style={{ color: 'var(--text-primary)' }}>用 JSON 文件导入</strong>：在 ComfyUI 设置里开启开发者模式，点菜单里的 <code className="font-mono">Save (API Format)</code> 保存成 JSON，再导入 Koma。（注意：平时直接点「保存」导出的普通画布 JSON 不能用来调用接口，导入时系统会提醒你。）
                </li>
                <li>
                  <strong style={{ color: 'var(--text-primary)' }}>保留其余节点，只改提示词和参数</strong>：导入后 Koma 会自动认出里面的正向提示词、反向提示词、采样器和分辨率节点，你工作流里的其他节点会原样保留。如果不想让 Koma 改动某个节点，把它对应的下拉框改成「不覆盖」即可。
                </li>
              </ol>
            </div>
          </section>

          {/* 6. Artifacts Management */}
          <section id="guide-artifacts" className="surface-card p-5 space-y-3.5 scroll-mt-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold m-0 flex items-center gap-2">
                <Images size={16} style={{ color: 'var(--tok-pink)' }} />
                <span>6. 怎么管理、复用和对比画好的图？</span>
              </h2>
              <button
                type="button"
                onClick={() => onJumpTab('artifacts')}
                className="text-xs hover:underline"
                style={{ color: 'var(--tok-cyan)' }}
              >
                打开产物管理 →
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold">收藏与 1–5★ 评分</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  爱心用来随手收藏；5 颗星用来分档（比如 5 星留成品，4 星待微调，低星以后清理）。顶部筛选栏可以按星级或模型快速找图。
                </div>
              </div>
              <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold">一键复用参数</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  点开任意图片，按「一键复用参数到工作台」，整套提示词、种子、步数、CFG 会自动填回工作台，马上就能在原图基础上微调。
                </div>
              </div>
              <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold">两张图并排对比（A / B）</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  在图片列表里勾选任意 2 张图，点「并排对比 A/B」，就能并排看效果，并自动标出两张图在提示词和参数上的每一处差异。
                </div>
              </div>
              <div className="p-3 rounded-lg border space-y-1" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold">提取标签与定位原文件</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  点开图片详情后，可以把好图的提示词一键存进标签库、把工作流存进工作流库，也可以点「定位文件」直接在 Windows 文件夹里打开它。
                </div>
              </div>
            </div>
          </section>

          {/* 7. Memory & Disk Reuse */}
          <section id="guide-storage" className="surface-card p-5 space-y-3.5 scroll-mt-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold m-0 flex items-center gap-2">
                <HardDrives size={16} style={{ color: 'var(--tok-green)' }} />
                <span>7. 省显存、省硬盘的实用办法</span>
              </h2>
              <button
                type="button"
                onClick={() => onJumpTab('system')}
                className="text-xs hover:underline"
                style={{ color: 'var(--tok-cyan)' }}
              >
                打开引擎与存储 →
              </button>
            </div>

            <ul className="m-0 pl-5 space-y-2 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>随时释放显存</strong>：画完图要玩游戏或开别的软件时，点顶栏右上角「释放显存」，会让 ComfyUI 立刻清空显卡里缓存的模型。
              </li>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>直接读原目录，不复制图片</strong>：在「引擎与存储」把 ComfyUI 的 <code className="font-mono">output</code> 文件夹添加进来后，Koma 只记录路径并生成小体积缩略图，不会把大原图复制一份。
              </li>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>重复图用硬链接合并</strong>：同一张图在多个文件夹存了多份时，用「SHA-256 重复图检测 → 硬链接去重」，Windows 会让它们共用同一份硬盘空间，原来的路径照样能正常打开。
              </li>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>PNG 批量转 WebP</strong>：ComfyUI 默认 PNG 单张常有 3～6 MB，转成高画质 WebP 通常能省一半以上空间，而且提示词和参数依然保留在文件里。
              </li>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>多个工具共用一份模型</strong>：一个模型文件动辄几个 GB，在「引擎与存储」最下面生成 <code className="font-mono">extra_model_paths.yaml</code> 放进 ComfyUI 根目录，所有工具就能共用同一个模型文件夹。
              </li>
            </ul>
          </section>

          {/* 8. FAQ */}
          <section id="guide-faq" className="surface-card p-5 space-y-3.5 scroll-mt-4">
            <h2 className="text-sm font-bold m-0 flex items-center gap-2">
              <Question size={16} style={{ color: 'var(--tok-cyan)' }} />
              <span>8. 常见问题速查</span>
            </h2>

            <div className="space-y-2.5 text-xs">
              {[
                {
                  q: '手画歪了、多手指或少手指怎么办？',
                  a: '先确认反向提示词里加上了 bad hands, missing fingers, extra digits；同时别把 CFG 拉太高。单张构图很好但只有手有问题时，可以固定种子微调，或在 ComfyUI 里用局部重绘 / 修手节点补救。',
                },
                {
                  q: '画面颜色发焦、对比度刺眼、线条很脏？',
                  a: '最常见的原因是 CFG 太高，或某个标签权重拉超过了 1.4。把 CFG 降到 5~6（Turbo 模型降到 1.5），把过高权重调回 1.0~1.2 再试。',
                },
                {
                  q: '改了标签但画出来的图几乎没变化？',
                  a: '检查三件事：① 这个标签是不是不小心点灰（临时关闭）了；② 如果种子固定成了某个数字，变化幅度会很小，可改成 -1 重新随机；③ 如果标签排在最后面，把它往前移或权重调到 1.2。',
                },
                {
                  q: '点生成时提示 ComfyUI 未连接怎么办？',
                  a: '先确认本地 ComfyUI 的黑色命令行窗口开着且没有报错，再到「引擎与存储」核对地址是否为 http://127.0.0.1:8188。想先离线练习操作，可以把执行模式切到「自动」或「Sandbox 演示」。',
                },
                {
                  q: '配色太刺眼，或者字太小看不清？',
                  a: '点顶栏右上角的主题按钮可以一键切换深浅色；进入「用户设置」可以任选 13 套热门配色，还能自由调节字体和全局字号（12px~18px）。',
                },
              ].map((item) => (
                <div
                  key={item.q}
                  className="p-3 rounded-lg border space-y-1"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    问：{item.q}
                  </div>
                  <div className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    答：{item.a}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </article>
      </div>
    </div>
  )
}
