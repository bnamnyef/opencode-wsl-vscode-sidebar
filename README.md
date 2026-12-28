简体中文 | [English][en]

# OpenCode WSL Sidebar

在 Windows 侧 VS Code 的原生侧栏中列出 WSL 内 OpenCode 2.x 服务的项目与会话；点击会话只打开一个新的集成终端并直接进入该会话，不展示聊天记录、不修改会话。

## 特性

- **原生树视图**：Activity Bar 中的 `Projects → Windows 区 / WSL 区 → 项目 → 会话`，不使用 webview。
- **Windows / WSL 上下双树**：上方 Windows 区只含 Windows 路径项目，下方 WSL 区只含 WSL 路径项目，顺序固定；某区没有合格项目时显示 `No Windows projects` / `No WSL projects` 占位；两区共享同一快照、刷新、展开偏好、`showAll`、置顶与状态行。
- **点击即进会话**：每次点击都新建一个集成终端，通过 `wsl.exe` 执行 `opencode --session <id>`，不打开内容页、不修改会话；启动前预检会话 ID 是否仍存在，避免误建新会话。
- **默认展示规则**：每区显示全部用户置顶项目 + 当前项目 + 其余按更新时间最新的至多 6 个非置顶非当前项目（置顶与当前不占 6 名额）；项目折叠时显示全部置顶会话 + 至多 3 条非置顶会话，展开时显示全部置顶会话 + 至多 10 条非置顶会话；超出时出现 `… N more`（只统计被截断的非置顶会话；打开该项目全部会话的 QuickPick；QuickPick 项只使用 VS Code 稳定 API 字段，项目路径显示在 `detail` 行），视图标题栏提供全局 `Open Session...`。
- **项目与会话置顶**：项目/会话行悬停与右键可置顶/取消置顶并显示 `Pinned` 标记，状态持久化到独立 `opencodeProjects.pins`；项目按 canonical 匹配，会话按 ID 匹配；置顶对象从快照消失时安全隐藏，`live` 且未截断快照下在树底部显示逐项失效行与 `×`（`Remove Stale Pin`）清理入口，不在每次刷新自动静默清理。
- **当前项目**：本窗口最后一次从侧栏启动的会话所在项目标记为当前并自动展开；同时被置顶时排在置顶块首位，否则排在用户置顶项目之后、其余项目之前；用户手动折叠后保持折叠，直到当前项目变化。
- **运行状态**：来自 `/api/session/active` 与事件流（SSE）的实时对账；服务离线时保留旧快照并显示可重试的离线状态。
- **其他入口**：`Show all N projects` / `Show recent 6` 切换项目范围，`Refresh Sessions` 手动刷新，`Retry Connection` 重试连接。
- **中文界面**：VS Code 显示语言为中文时，扩展名称/描述、视图名、命令标题、设置说明、通知、树标签与 QuickPick 占位文案显示中文；英文默认资源完整保留（命令 ID、视图 ID 与持久化不变）。
- **悬停/右键快捷动作**：项目行与会话行在悬停与右键菜单中提供“在当前窗口终端中打开”（`Open Target in Current Window Terminal`）与“在新窗口中连接”（`Connect Target in New Window`），不改变项目行点击展开/折叠、会话行点击打开会话终端的主行为。
  - **Windows 路径语义**：`/mnt/<单个 ASCII 字母>` 映射为对应盘符（如 `/mnt/c` → `C:\`），原生 `X:\...` 与 `X:/...` 规范为盘符大写的 `X:\...`；空格、Unicode 与 `%?#` 按原文经 URI 传递。当前窗口动作只创建本地终端（`cwd` 为本地路径），新窗口动作打开本地文件夹（不触发 Remote-WSL），并在打开前写入一次性 `pendingTerminalOpen` 记录，新窗口激活后自动在终端中以 `wsl.exe` 参数数组启动该目录的 OpenCode 界面。
  - **WSL 路径语义**：`/home/...`、`/`、`~`、`~/...`、`/mnt/wsl*`、`/mnt/cc`、`/mnt/foo` 归 WSL；目标发行版优先取 `opencodeProjects.distro`，否则从只读 `wsl.exe --list --verbose` 取默认 `*` 或唯一发行版。当前窗口已连接同一发行版时直接在该发行版创建终端；未连接或连接其他发行版时调用 `openFolder(..., { forceReuseWindow: true })` 连接，并在 30 秒内以同一 authority 与精确路径激活时打开远端终端；新窗口动作在 `openFolder(..., { forceNewWindow: true })` 前写入 `pendingTerminalOpen`（WSL 记录保留 authority 与展开后的路径），新窗口激活后自动打开 `wsl.exe` 集成终端并在目标目录启动 OpenCode 界面（无 `--session`，不写 `lastSessionID`）。`~` 与 `~/...` 在目标发行版内展开，展开失败不打开任何目录。
  - **失败与限制**：Remote-WSL 扩展（`ms-vscode-remote.remote-wsl`）未安装、目标发行版不存在或无法解析、`~` 展开失败、`vscode.openFolder` 失败时给出包含失败类别的提示，不静默打开错误目录；Windows 目标不受 Remote-WSL 缺失影响。目标发行版名称含空白或 URI 分隔字符时按无效配置拒绝（`distro-unavailable`）；pending 记录在不受信任/虚拟工作区被阻止或远端终端打开失败时提示并清除且不打开。
  - **动作边界**：动作只打开目录，不启动会话、不写 `lastSessionID`、不改变展开或 `showAll` 状态；空路径、相对路径、任意 `..` 路径段、`~user`、UNC、盘符相对路径与含控制字符/BiDi/零宽字符的路径被拒绝并提示。
  - **工作区守卫**：不受信任工作区与虚拟工作区（`untitled`、`vscode-vfs`、`memfs` 等非 `file`/`vscode-remote` scheme）在运行期阻止打开动作并提示；Remote-WSL 的 `vscode-remote` 窗口不判为虚拟。

## 环境要求

- Windows 10/11 上的 VS Code `^1.100`；扩展声明 `extensionKind: ["ui"]`，需在 Windows 本地扩展宿主运行。
- WSL 内已安装 OpenCode 2.x 并运行后台服务（`~/.local/state/opencode/service.json` 提供地址与密码）。
- 可通过 `wsl.exe` 读取服务信息并从 Windows 访问其回环地址（如 `networkingMode=mirrored`）。
- 当前窗口必须是 VS Code **受信任工作区**（扩展不支持不受信任或虚拟工作区）。
- WSL 目标的悬停/右键打开动作需要安装 Remote-WSL 扩展 `ms-vscode-remote.remote-wsl`；Windows 目标动作不需要 Remote-WSL。
- 本扩展仅通过 VSIX 分发，不发布到 Marketplace。

## 快速开始

1. 从 [Releases](https://github.com/bnamnyef/opencode-wsl-vscode-sidebar/releases) 下载 `opencode-wsl-vscode-sidebar.vsix`。也可以从源码构建：在项目根目录执行 `npm run package`，产物为 `release/opencode-wsl-vscode-sidebar.vsix`。

2. 将 VSIX 放到 Windows 可访问的路径，使用 **Windows 的** `code.cmd` 安装（不要使用 WSL 里的 `code` 包装器，它会指向 Remote-WSL / VS Code Server）：

   ```powershell
   code.cmd --install-extension C:\path\to\opencode-wsl-vscode-sidebar.vsix --force
   ```

3. 在 VS Code 中执行 **Developer: Reload Window**，然后点击 Activity Bar 的 OpenCode 图标打开 `Projects` 视图。

## 设置

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `opencodeProjects.distro` | `""` | 用于发现服务和启动终端的 WSL 发行版；留空使用默认发行版。 |
| `opencodeProjects.opencodePath` | `""` | WSL 内 `opencode` 可执行文件的绝对路径；留空时通过 WSL 登录 shell 解析。 |

## 开发

要求 Node 24；运行时没有 npm 依赖，只使用 Node 内置模块与 VS Code API。

```bash
npm test            # node --test
npm run typecheck   # tsc --noEmit
npm run bundle      # esbuild -> dist/extension.js
npm run package     # 测试 + 类型检查 + bundle + 生成 VSIX
```

源码分为 `src/core/*`（纯逻辑与 Node 能力，禁止导入 `vscode`）和 `src/vscode/*`（VS Code 适配层）。

## 文档

- [PLAN.md][plan]：设计决策、实施计划与验收标准。
- [规格与验收标准][spec]：当前规格、AC 与验收记录；路径分类与悬停快捷动作见 [target-path-actions 规格][target-spec]；上下双树见 [dual-tree-sidebar 规格][dual-tree-spec]；置顶与最近 6 见 [pinning-and-recent-projects 规格][pinning-spec]；v0.2.2 QuickPick 修复见 [v022-more-sessions-fix 规格][more-sessions-spec]；v0.2.3 新窗口自动终端见 [v023-new-window-terminal 规格][new-window-terminal-spec]。
- [开发约定][doc-tdd]：doc-tdd 流程、测试命令与提交规范。

## 许可证

本项目采用 [MIT + No Capture License (MITNC-1.1)][license]：source-available，**不是** OSI 开源许可证。使用、分发或派生时请遵守 `LICENSE` 中的全部条款。

## 参考项目

以下项目仅用于参考设计与实现思路，**未复制任何代码**；各项目版权归其原作者所有，并遵循各自许可证。

- [opencode-v2-maker/opencode-v2-vscode](https://github.com/opencode-v2-maker/opencode-v2-vscode) — Sessions 树、事件刷新与 `--session` 启动机制参考。
- [ascendlin/opencode-session-explorer](https://github.com/ascendlin/opencode-session-explorer) — 路径纯函数、请求代号与单飞刷新思路。
- [Great-us/opencode-history-sidebar](https://github.com/Great-us/opencode-history-sidebar) — 分组树模型、稳定节点 id 与分页终止思路。
- [amr-elzoghby/OpenCode-Native](https://github.com/amr-elzoghby/OpenCode-Native) — 输入校验与请求代号/安全边界思路。
- [bmpenuelas/opencode-web-sidebar](https://github.com/bmpenuelas/opencode-web-sidebar) — `/api/info` 判定与 SSE 超时处理思路。
- [Here-is-Daiyu/OpenCode-in-VSCode](https://github.com/Here-is-Daiyu/OpenCode-in-VSCode) — 树节点呈现与过期响应处理思路。
- [anomalyco/opencode](https://github.com/anomalyco/opencode) — 官方 `sdks/vscode` 的终端启动与打包配置参考。
- [sergwei/open-vs-code](https://github.com/sergwei/open-vs-code) — OpenCode Station：SSE 重连退避与状态对账思路（PolyForm Shield，非 OSI，仅参考思路）。
- [Davide-Aristipini/opencode-v2-vscode](https://github.com/Davide-Aristipini/opencode-v2-vscode) — 可执行文件解析与 `service.json` 校验思路。
- [ThinkDonk/vscode-opencode-v2](https://github.com/ThinkDonk/vscode-opencode-v2) — 终端身份重验与控制字符清洗思路。

[en]: README.en.md
[plan]: PLAN.md
[spec]: docs/specs/opencode-wsl-vscode-sidebar.md
[target-spec]: docs/specs/target-path-actions.md
[dual-tree-spec]: docs/specs/dual-tree-sidebar.md
[pinning-spec]: docs/specs/pinning-and-recent-projects.md
[more-sessions-spec]: docs/specs/v022-more-sessions-fix.md
[new-window-terminal-spec]: docs/specs/v023-new-window-terminal.md
[doc-tdd]: docs/doc-tdd.md
[license]: LICENSE
