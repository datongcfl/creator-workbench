# Creator Workbench · GitHub 桌面双栏工作台

基于 **Electron + React 19 + Meta Astryx（`@astryxdesign/core`）+ 官方 `github.com`** 打造的桌面双栏 GitHub 工作台。左侧是高密度中文控制面板，右侧直接嵌入官方 `github.com` 暗色/浅色交互页面，留在同一窗口内即可完成检索、备注、本地目录/VS Code 联动与全部 GitHub 日常操作。

## 核心能力
- **双栏联动与三模式切换**：支持 `概览`（三栏/双栏全屏工作台，`Ctrl+1`）、`分屏`（左控制面 + 右官方 GitHub，`Ctrl+2`）、`GitHub`（全屏官方 GitHub，`Ctrl+3`），中线可自由拖动调整宽度。
- **Meta Astryx 官方主题与明暗同步**：内置 `极简灰 (Neutral)`、`暖石板 (Stone)`、`暖可可 (Chocolate)`、`深蓝灰 (Gothic)`、`森系抹茶 (Matcha)` 5 套官方主题，并支持暗色/浅色与右侧 `github.com` 同步切换。
- **完整中文排印与布局系统**：
  - 4 套字体风格：**现代黑体**、**霞鹜文楷（内置离线）**、**思源宋体**、**极客等宽**，支持紧凑/标准/舒适 3 档字号；
  - 支持 **卡片视图 ↔ 紧凑清单**、**实底卡片 ↔ 极简分隔线**、3 档界面密度切换，以及实时「外观与布局」设置面板（`Ctrl+,`）。
- **真正干活的仓库管理**：
  - 秒搜仓库、Stars 开源零件、语言、动态与中文备注（`Ctrl+K`），支持 `↑↓` 键盘切换与 `Enter` 打开；
  - 支持 **置顶常用仓库（Pin）**、多维排序、行内中文备注、项目状态灯，以及绑定本地文件夹并一键打开资源管理器或 **VS Code**。

## 目录结构
- `glance-desktop/`：Electron 主进程、React 19 + Vite + Meta Astryx 渲染层源码
- `glance-github/`：本地 `gh` CLI 数据桥接服务（`github-bridge.mjs`）与 Glance 独立网页配置
- `GEMINI.md`：项目工程与视觉排版总规范

## 本地运行
```bash
cd glance-desktop
npm install
npm run build:renderer
npm start
```

> 或直接双击根目录的 `启动GitHub桌面工作台.cmd` 启动。
