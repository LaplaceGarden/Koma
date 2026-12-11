# Koma — 本地 AI 生图工作台

面向 **Illustrious-XL (SDXL)** 与 **Anima (2B + Qwen)** 的轻量级本地 AI 生图工作台，专为 Windows 本地环境设计：**0 MB 显存额外开销、极低内存占用、零拷贝磁盘复用**。

---

## 核心特性

### 1. 生图工作台（Studio）
- **双世代底座原生支持**：
  - **Illustrious-XL (SDXL)**：Checkpoint + 多 LoRA 串联工作流，搭配 Danbooru 标签积木。
  - **Anima / Anima Turbo**：`UNETLoader` + `CLIPLoader (Qwen)` + `VAELoader` + LoRA 节点图，支持 **Booru 标签 + 自然语言场景描述** 混合编写。
  - **自定义 ComfyUI API JSON**：粘贴任意 ComfyUI 导出的 API 工作流，支持 `{{positive}}` / `{{negative}}` / `{{seed}}` / `{{steps}}` / `{{cfg}}` 等占位符。
- **新手友好的参数引导**：内置步数（Steps）、引导系数（CFG）、采样器、种子与分辨率悬停说明及一键推荐预设（832×1216 / 1024×1024 / 1216×832）。
- **开箱即用双引擎**：检测到本地 ComfyUI（默认 `http://127.0.0.1:8188`）自动走 GPU 真机推理；未启动 ComfyUI 时自动切换轻量 **Sandbox 演示引擎**（生成带真实 ComfyUI + A1111 PNG 元数据的预览图），方便随时调试提示词与工作流。

### 2. Prompt 标签管理（Tags & Presets）
- **标签分类与语法配色**：支持分类与标签的完整增删改查（英文 Booru Tag、中文释义、默认权重、正/负向极性、适配底模提示、星标置顶、使用次数统计）。
- **交互式标签积木条**：在工作台直接调整单个标签权重（自动编译为 `(silver hair:1.2)`）、单击临时静音对比效果、左右调序、与纯文本一键互转。
- **批量解析 & JSON 备份**：粘贴从 Civitai 复制的一整段提示词，一键拆解权重并去重入库；支持整库 JSON 导出/导入与常用配方预设保存。

### 3. 产物管理（Artifacts）
- **自动解析嵌入元数据**：原生读取 ComfyUI `prompt`/`workflow` JSON、A1111/Forge `parameters`、NovelAI 以及转换后 WebP 的 EXIF 元数据。
- **全维检索与筛选**：按提示词、底模、Seed、评分（1–5★）、收藏、图集、监听目录、格式、体积排序快速筛选；支持回收站防误删与批量操作。
- **一键复用 & 双图 A/B Diff 对比**：在详情弹窗一键将参数与提示词送回工作台，或将成品提示词提取入标签库；勾选任意两张图可并排对比画面与参数/提示词差异。

### 4. 用户设置：13 套热门配色 & 跨平台自托管字体
- **7 套热门深色配色**：`Monokai Classic`（默认）、`Dracula`、`Tokyo Night`、`Catppuccin Mocha`、`One Dark Pro`、`Nord`、`Gruvbox Dark`。
- **6 套热门浅色配色**：`Catppuccin Latte`（默认）、`GitHub Light`、`Solarized Light`、`Tokyo Night Day`、`Gruvbox Light`、`Rosé Pine Dawn`。顶栏一键深浅切换自动记忆你最喜欢的深/浅配色组合。
- **Windows / macOS 一致字体渲染**：前端已离线内置 `Plus Jakarta Sans`、`Noto Sans SC（思源黑体可变字体）`、`JetBrains Mono`、`Inter`、`Fira Code` 自托管字体包，支持自由调节字体族、全局字号（12px–18px）与标签等宽缩放比例，在 Windows 上无需联网或手工装字体即可获得同样锐利精致的排版效果。

### 5. Windows ComfyUI 工作流一等支持
- **两种方式零门槛导入**：在「生图工作台 → ComfyUI 工作流」中可直接拖入 **ComfyUI 原图 PNG**（自动解析内置 API 工作流，无需开启 Dev Mode）或 **Save (API Format) 导出的 JSON**，也可在产物详情中一键提取任意 ComfyUI 成图的工作流。
- **智能节点参数映射**：自动识别 `CLIPTextEncode`（正/负向）、`KSampler`、`EmptyLatentImage` 与模型节点；生成时原样保留你工作流里的 ControlNet、高清放大、修脸等全部节点，仅将工作台拼装好的标签和参数精准注入。
- **实时节点进度 & 资源管理器定位**：执行中实时显示 ComfyUI 当前运行节点名与步数；详情弹窗支持一键在 Windows 资源管理器定位原图文件。

---

## 性能与磁盘空间复用设计

1. **零额外显存、极低内存**：摒弃 Electron（避免额外吃掉 500MB–1.5GB 内存与 GPU 合成显存），日常运行仅需 **1 个轻量 Python 服务（约 40–60 MB RAM，0 MB VRAM）**，由系统浏览器访问。
2. **一键释放显存**：顶栏内置「释放显存」按钮，直接调用 ComfyUI `/free` 接口卸载常驻显存的模型缓存。
3. **零拷贝目录挂载**：在「引擎与存储」填入你的 ComfyUI `output` 路径（如 `D:\ComfyUI\output`），直接原地增量扫描建索引，绝不复制原图。
4. **按内容哈希共享的 WebP 缩略图缓存**：画廊分页加载 15–35 KB 的 WebP 缩略图并设置 LRU 磁盘上限，轻松浏览上万张 4K PNG 不卡顿。
5. **Windows NTFS 硬链接去重**：按 SHA-256 揪出跨目录重复图片，一键用硬链接合并为同一份物理存储，所有原路径保持有效且 100% 回收重复空间。
6. **保留元数据的 PNG → WebP 压缩**：将 3–6 MB 的 ComfyUI PNG 转为高画质或无损 WebP（省 40%–85% 硬盘），同时完整保存提示词与生成参数。
7. **底模跨工具复用生成器**：一键生成 ComfyUI `extra_model_paths.yaml`，让 Illustrious / Anima 的大体积 `.safetensors` 权重只需在硬盘存一份。

---

## 快速启动

### Windows（推荐）
直接双击根目录的 **`start.bat`**。脚本会自动创建轻量 `.venv`、安装后端依赖，并打开 `http://127.0.0.1:17890`（避开 Clash 默认 `7890` 端口；若 `17890` 已被占用，会自动顺延探测 `17891–17899` 中的可用端口）。也可以通过环境变量 `KOMA_PORT` 手动指定端口。

> 提示：已预编译 `frontend/dist` 静态产物，日常启动仅需 Python，无需常驻 Node.js 进程。

### macOS / Linux
```bash
chmod +x start.sh
./start.sh
```

### 前端二次开发模式
如需修改前端代码并启用 Vite 热更新：
```bash
# Windows 可直接双击 dev.bat，或分别执行：
.venv/bin/python backend/server.py --reload
cd frontend && npm install && npm run dev
```

### 对接本地 ComfyUI（推荐步骤）
1. 启动本地 ComfyUI（默认监听 `http://127.0.0.1:8188`）。
2. 在 Koma 顶部进入「引擎与存储」：
   - 填写你的 ComfyUI 本地输出目录（如 `D:\ComfyUI\output`）以启用**零拷贝原地索引**。
   - 如需统一管理底模与 LoRA，在页面底部生成并保存 `extra_model_paths.yaml` 到 ComfyUI 根目录。
3. 回到「生图工作台」，顶栏状态指示灯变为绿色 `ComfyUI` 后即可开始 GPU 实时生图。
