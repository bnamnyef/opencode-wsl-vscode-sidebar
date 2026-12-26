简体中文 | [English][en]

# OpenCode WSL Sidebar

在 Windows 侧 VS Code 的原生侧栏中列出 WSL 内 OpenCode 2.x 服务的项目与会话；点击会话只打开一个新的集成终端并直接进入该会话，不展示聊天记录、不修改会话。

## 特性

- **原生树视图**：Activity Bar 中的 `Projects → 项目 → 会话`，不使用 webview。
- **点击即进会话**：每次点击都新建一个集成终端，通过 `wsl.exe` 执行 `opencode --session <id>`，不打开内容页、不修改会话；启动前预检会话 ID 是否仍存在，避免误建新会话。
- **默认展示规则**：显示最近 6 个项目；项目折叠时最多 3 条会话，展开时最多 10 条；超出时出现 `… N more`（打开该项目全部会话的 QuickPick），视图标题栏提供全局 `Open Session...`。
- **当前项目**：本窗口最后一次从侧栏启动的会话所在项目会置顶并自动展开；用户手动折叠后保持折叠，直到当前项目变化。
- **运行状态**：来自 `/api/session/active` 与事件流（SSE）的实时对账；服务离线时保留旧快照并显示可重试的离线状态。
- **其他入口**：`Show all N projects` / `Show recent 6` 切换项目范围，`Refresh Sessions` 手动刷新，`Retry Connection` 重试连接。

## 环境要求

- Windows 10/11 上的 VS Code `^1.100`；扩展声明 `extensionKind: ["ui"]`，需在 Windows 本地扩展宿主运行。
- WSL 内已安装 OpenCode 2.x 并运行后台服务（`~/.local/state/opencode/service.json` 提供地址与密码）。
- 可通过 `wsl.exe` 读取服务信息并从 Windows 访问其回环地址（如 `networkingMode=mirrored`）。
- 当前窗口必须是 VS Code **受信任工作区**（扩展不支持不受信任或虚拟工作区）。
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
- [规格与验收标准][spec]：当前规格、AC 与验收记录。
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
[doc-tdd]: docs/doc-tdd.md
[license]: LICENSE
