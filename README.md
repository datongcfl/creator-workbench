# Creator Workbench · 通用 GitHub 桌面双栏工作台

基于 **Electron + React 19 + Meta Astryx（`@astryxdesign/core`）+ 官方 `github.com`** 打造的通用开源 GitHub 桌面工作台。**零个人硬编码**：任何人克隆代码后只要本机已登录 `gh auth login`，无需修改任何代码即可开箱管理自己的全部仓库、审片 PR、巡检健康度、搜索开源配件，并接入本机 AI CLI 与双向标准 MCP。

## 核心能力
- **零配置通用识别**：自动读取本机 `gh` CLI 当前登录账号（也支持环境变量 `GITHUB_OWNER` 覆盖），所有个人偏好、备注、置顶与密钥均物理隔离保存在系统用户目录（Windows `%APPDATA%` / macOS `Application Support` / Linux `.config`），绝不进入 Git 仓库。
- **双栏联动与三模式切换**：支持 `概览`（三栏/双栏全屏工作台，`Ctrl+1`）、`分屏`（左控制面 + 右官方 GitHub，`Ctrl+2`）、`GitHub`（全屏官方 GitHub，`Ctrl+3`），中线可自由拖动调整宽度。
- **审片收件箱 + 定期巡检 + 开源配件猎手**：
  - 自动汇总名下所有未关闭 PR / Issue，生成审片意见卡并支持二次确认合并/打回；
  - 定期巡检全部仓库并标出 `P0 / P1 / P2` 优化建议，可一键创建 GitHub Issue；
  - 主动去 GitHub 检索高星活跃、MIT/Apache 开源配件，一键看源码与 Star 收藏。
- **三合一「模型与 Agent 接入中心」**：
  - **云端 API**：预置主流 OpenAI 兼容接口（DeepSeek / 智谱 / 通义 / Kimi / 豆包 / Gemini / 自定义）与每日调用熔断；
  - **本机 CLI**：自动探测本机 `PATH` 中已安装的 `codex / claude / gemini / ollama / coze / aider`，可一键设为默认免 API 费驱动审片与巡检；
  - **双向标准 MCP**：
    - 对外提供 `glance-desktop/workbench-mcp.mjs`（`stdio` 标准协议，暴露 6 个工作台工具供外部 Agent 调用）；
    - 对内自动探测并可接入本机已安装的 `stdio` MCP Server（如 `mcp-server-github`、`playwright-mcp`、`chrome-devtools-mcp`、`firecrawl` 等）。
- **Meta Astryx 主题与完整中文排印**：5 套官方主题、暗色/浅色与右侧 `github.com` 同步切换、4 套字体（现代黑体 / 霞鹜文楷 / 思源宋体 / 极客等宽）、卡片/紧凑清单/分隔线表面风格与 3 档密度。

## 快速开始（任何人拉下来都能直接跑）
1. 确保本机已安装并登录 GitHub CLI：
   ```bash
   gh auth login
   ```
2. 安装依赖、构建前端并启动桌面工作台：
   ```bash
   cd glance-desktop
   npm install
   npm run build:renderer
   npm start
   ```
   > Windows 用户构建完成后也可直接双击根目录的 `启动GitHub桌面工作台.cmd`。
