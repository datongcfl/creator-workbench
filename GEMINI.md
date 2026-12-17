# Creator Workbench · 双面一体个人工作台规范

## 项目定位
- **正面（公开精品展厅）**：发布到 `datongcfl.github.io`（免备案、HTTPS、全球程序员可访问与直评），展示真正打磨完成的代表作、创作动机与踩坑实测。
- **背面（私人 AI 工坊）**：部署在腾讯云 `4C8G40G` VPS，单人登录保护，负责 GitHub 仓库自动同步、唯一“真身”项目认领、24h 云上 Agent 审片台、跨 AI 接力棒打包、多 AI 统一收件台，以及一键上架到正面展厅。
- **本机轻桥接**：Windows 本地轻助手，负责一键打开本地真身目录、编辑器或制作软件；手机端不依赖电脑开机。

## 5 步路线图
1. **第 1 步（当前）**：视觉定版真样页（方案 A「温纸书房」 & 方案 B「墨夜实验室」），在真实浏览器中对比拍板。
2. **第 2 步**：公开个人主页 & 博客先上线 `datongcfl.github.io`（含双模程序员评论区）。
3. **第 3 步**：私人后台工坊 + 本地一键开工（唯一真身认领、历史残留隐藏、前后台一键上架联动）。
4. **第 4 步**：24h 云上 Agent 审片台 + 跨 AI 接力棒。
5. **第 5 步**：多 AI 统一收件台（手机 PWA + AI 自动解析归类）。

## 已引入的 Google Labs `DESIGN.md` 设计系统底座
- **Linear 设计系统**（`VoltAgent/awesome-design-md`）：[design-systems/linear/DESIGN.md](file:///D:/creator-workbench/design-systems/linear/DESIGN.md)
- **Apple 设计系统**（`VoltAgent/awesome-design-md`）：[design-systems/apple/DESIGN.md](file:///D:/creator-workbench/design-systems/apple/DESIGN.md)

## 不可突破的视觉与交互红线（继承 `dev-ui-visual` & `dev-ui-check`）
- **样式令牌先行**：所有颜色、字号、间距、圆角必须通过 `tokens.css` 的 CSS 变量引用，禁止散写硬编码色值或非 4px 阶梯像素。
- **色彩克制**：全站 1 套中性灰阶 + 1 个主品牌色 + 3 个语义状态色；正文对比度 ≥ 4.5:1；暗色模式声明 `color-scheme: dark` 并显式设置表单控件配色。
- **字号与排版**：最多 2 套字体族，5 档字号阶梯（14 / 16 / 20 / 28 / 40px），正文 ≥ 14px，多行正文左对齐且 `max-width: 62ch`。
- **反 AI 味**：禁用紫蓝渐变、霓虹阴影、满屏 `backdrop-filter`、装饰性光斑；严禁 `transition: all`（仅允许 `transform` / `opacity`）；卡片嵌套 ≤ 2 层。
- **五态与防溢出**：正常/加载/空态/报错/极端长文五态齐全；异步按钮禁用并显示 `…`；破坏性操作支持二次确认或撤销；动作一律 `<button>`、导航一律 `<a>`；桌面 1440px 与手机 375px 零横向滚动条。
- **实看交付**：任何 UI 改动必须在真实浏览器宽窄双视口检查后方可交付。
