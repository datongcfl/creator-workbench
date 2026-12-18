# Windows x64 只读 Beta：安装与验收

候选是便携 ZIP，不是 MSI 或安装向导；未签名、未发布。不要为试用关闭安全策略或绕过拦截。可重复构建指同一提交和锁文件按同一流程生成产物，不承诺 ZIP 字节完全一致。

## 安装和登录

1. 安装 Node.js 24 LTS 和 GitHub CLI（`winget install --id GitHub.cli -e`）。在新开的 PowerShell 中运行 `node --version`、`gh --version`，确认 PATH 可见。Electron 已随 ZIP 提供。需能访问 GitHub，不要同时启用其他桥接实例。
2. 用自己的 Windows 账号运行 `gh auth login --hostname github.com`，再用 `gh auth status --hostname github.com` 确认 CLI 账号。内嵌网页的登录状态与 CLI 分开；ZIP 不包含账号或令牌。
3. 从可信构建来源同时取得 ZIP 和 `manifest.json`。用 `Get-FileHash -Algorithm SHA256 -LiteralPath '<包.zip>'` 比对清单的 `sha256`，确认版本和完整提交号符合预期。解压整个目录，核对包内 `build-info.json` 与外部 `manifest.json` 的 `version`、`commit`、`electronVersion`、`platform` 四个共有字段；外部清单另有 `archive` 和 `sha256`，两份 JSON 不应逐字节比较。四项和 ZIP 哈希都相符后，再运行其中的 `electron.exe`，不要直接从 ZIP 内打开。
4. GitHub 业务操作只读；本地数据保存在 `%APPDATA%\glance-github-workbench`。关闭应用再备份，不要外传备注、目录路径或旧配置。

首次启动如果提示找不到 Node.js 或 GitHub CLI，按提示安装，再从新的 PowerShell 确认命令可用后重开应用。只在明确判断 CLI 未登录时提示运行 `gh auth login --hostname github.com`；单纯的 HTTP 403 也可能是权限、限流或网络策略，不等同于没有登录。同步失败后可重试；失败、历史缓存和成功同步后确实为空会分别显示。

校验示例（先把路径替换为自己取得的文件，不要直接信任包内清单）：

```powershell
$manifest = Get-Content -Raw -LiteralPath '<外部 manifest.json>' | ConvertFrom-Json
$zip = '<包.zip>'
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
if ($actual -ne $manifest.sha256.ToLowerInvariant()) { throw 'ZIP 哈希不一致，停止启动' }
# 将 ZIP 完整解压后，填写包内 build-info.json 的真实位置。
$inside = Get-Content -Raw -LiteralPath '<解压目录>\build-info.json' | ConvertFrom-Json
foreach ($field in 'version', 'commit', 'electronVersion', 'platform') {
  if ($manifest.$field -ne $inside.$field) { throw "清单字段 $field 不一致，停止启动" }
}
```

故意不匹配的验收只在合成清单上做：复制清单后改变其中一个共有字段或 SHA，以上命令必须停止。不要改变真实分发包后仍继续启动。散列能核对文件一致性，不能取代可信来源和签名。

## 升级或移除

退出应用，备份数据目录，解压新版到新目录。确认可用再删除旧程序目录。回退前保留备份，避免旧版覆盖新版数据。移除时退出应用并删除解压目录和自行创建的快捷方式；默认保留个人数据和 GitHub CLI 登录。确需删除工作台个人数据时，备份并核对其数据目录后再手动删除。

## 从提交构建

在 Windows x64、Node.js 24 和 Git 下，从干净提交运行：

```powershell
cd glance-desktop
npm ci
npm run typecheck
npm test
npm run package:win -- "$env:TEMP\workbench-beta-output"
```

用未存在的输出目录。需要能下载锁定的 npm 依赖和 Electron。脚本重新构建前端，打包 ZIP 并写入带完整提交号和 SHA-256 的清单。Linux CI 在 Beta 候选、master 和目标为 master 的 PR 运行测试、类型检查和前端构建，不打包或上传工件。Windows 工作流仅有手动触发入口，不自动运行；不会因 push、PR 或合并而运行。若将来主动开始构建，认包以清单 SHA 为准。

## 发布前验收

本次修复的云端测试及既往隔离试装均不等于当前候选已通过 Windows 真实测试账号验收。需在 Windows 用测试账号和合成数据核查：解压、启动、退出、账号识别、两种桌面视图、规则搜索、故障状态、只读边界、升级后本地数据保留、卸载。签名及第三方许可告知也要在对外发放前核对。

若提示本地端口 4782 被占用，退出旧版工作台或关闭占用该端口的程序，再重试。Beta 不会复用未知服务。

## 本地只读 Beta 烟测（开发验收）

在源码目录 `glance-desktop` 运行 `npm ci`、`npm run build:renderer`、`npm run smoke:beta`。需要 Electron 可用。没有显示服务的 Linux 环境可运行 `npm run smoke:beta -- --linux-headless`，仍使用 Electron，但不是 Windows 桌面验收。烟测以临时应用数据和合成 GitHub 响应启动，不依赖真实 gh 登录，不访问真实账号：首次离线提示 → 界面重试并显示合成的 CLI 未登录提示 → 再重试进入真正无仓库的状态 → 检查 Beta 只读边界、旧备注单项恢复、作用范围变化时拒绝恢复，以及切换 CLI 账号自动清屏。成功标记为 `BETA_SMOKE_PASSED`；未见标记或退出非零均不是通过。旧 `npm run smoke` 为历史全功能测试，不是此 Beta 的验收入口。源码烟测不替代 Windows 便携包实机验收。

## 历史入口范围

`glance-github/docker-compose.yml`、该目录的 CMD 和 `prototypes/` 是早期 Glance/模拟界面资料，不属于只读 Beta 的启动、安装或验收路径。不要用它们判断当前包的只读保护或实时账号数据是否有效。当前入口只有本页的便携包与 `glance-desktop` 源码命令。

构建会访问锁文件中指定的 npm 镜像及 Electron 下载来源；可能受网络策略影响。前端字体有本地回退，但“启动可用”不等于不发起外部字体请求。未签名包若被系统安全策略拦截，停下处理，不关闭或绕过安全策略。
