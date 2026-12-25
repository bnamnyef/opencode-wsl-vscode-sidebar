# OpenCode Projects

在 Windows 侧 VS Code 的活动栏中显示一个原生侧栏，列出 WSL 内 OpenCode 服务的项目和会话；点击会话时**只打开一个新的 VS Code 集成终端**进入该会话，不打开 webview、不展示聊天记录、不修改会话。

- 目标环境：Windows 侧 VS Code（扩展在本地 UI 扩展宿主运行，`extensionKind: ["ui"]`）+ WSL 内的 OpenCode 2.x 后台服务（`service.json` 位于 `~/.local/state/opencode/service.json`，可用 `XDG_STATE_HOME` 覆盖 `~/.local/state`；Basic 鉴权）。
- 侧栏树：`Projects → 项目 → 会话`；默认显示最近 6 个项目，折叠时最多 3 条会话、展开时最多 10 条，超出时显示 `… N more`；底部 `Show all N projects` / `Show recent 6` 可切换全部合格项目。
- 当前项目：本窗口最后一次从侧栏启动的会话所在项目（按工作区保存 `lastSessionID`）；当前项目置顶并自动展开，用户手动折叠后保持折叠直到当前项目变化。
- 运行状态点来自 `/api/session/active` 与可见根会话的交集；只有事件流健康（`live`）时才显示为运行中，离线/降级时旧快照中的会话显示为空闲。

## 环境要求

- Windows 10/11 上的 VS Code 1.100 或更高版本（在 Windows 本地运行扩展，而不是只在 Remote-WSL 远端扩展宿主中运行）。
- 默认 WSL 发行版（或通过设置指定）中已安装 OpenCode 2.x 并启动后台服务；`opencode` 可在 WSL 登录 shell 的 PATH 中找到（例如 `~/.local/bin/opencode`），或通过设置 `opencodeProjects.opencodePath` 指定 WSL 内的绝对路径。
- 扩展通过 `wsl.exe` 发现服务地址和密码，再由 Windows 扩展宿主直连回环地址（`127.0.0.1` / `localhost` / `[::1]`）；要求 WSL 网络可从 Windows 访问回环端口（如 `networkingMode=mirrored`）。
- 工作区必须是 VS Code 的**受信任工作区**。扩展清单声明了不支持不受信任工作区和虚拟工作区，因此 VS Code 会在这类窗口中禁用扩展；命令入口与终端端口另外保留受信任检查作为纵深防御。

## 安装（私有 VSIX）

本扩展只产出私有 VSIX，不发布到 Marketplace。

1. 在项目根目录构建：

   ```bash
   npm run package
   ```

   产物为 `release/opencode-projects.vsix`。

2. 将 VSIX 复制到 Windows 侧可访问的路径，然后用 **Windows 的** `code.cmd` 安装（不要使用 WSL 里的 `code` 包装器，它会指向 Remote-WSL / VS Code Server）：

   ```powershell
   code.cmd --install-extension C:\path\to\opencode-projects.vsix --force
   ```

3. 在 VS Code 中执行 **Developer: Reload Window**。Activity Bar 出现 OpenCode 图标后，点击打开 `Projects` 视图。

## 设置

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `opencodeProjects.distro` | `""` | 用于发现服务和启动终端的 WSL 发行版名称；留空表示使用 WSL 默认发行版。 |
| `opencodeProjects.opencodePath` | `""` | WSL 内 `opencode` 可执行文件的绝对路径；留空时通过 WSL 登录 shell 解析一次。 |

修改任一设置会清除发现缓存并触发重新发现/刷新。

## 使用

- **点击会话**：先校验会话 ID 格式并调用 `GET /api/session/{id}` 预检存在性，再通过 `wsl.exe` 打开新的集成终端并进入该会话（`--session <id>`）。每次点击都会新建终端，不复用旧终端。
- **`… N more` 行**：仅在项目展开且还有被截断的会话时出现；点击打开该项目的 QuickPick（列出该项目全部会话，最新在前），选择后走同一套预检 + 启动流程；Esc 无副作用。
- **全局 `Open Session...`**（视图标题栏放大镜按钮 / 命令面板）：QuickPick 列出所有已加载会话（项目、相对时间、运行状态），选择后启动终端；等价于 TUI 插件里的会话切换入口。
- **`Refresh Sessions`**：手动强制重新发现并刷新快照。
- **`Retry Connection`**：首次连接失败/离线状态行上的重试按钮；重置重连退避、强制重新发现并重新连接。
- **`Show all N projects` / `Show recent 6`**：切换全部项目与最近 6 个项目；展开状态和 Show all 状态按全局持久化。
- 树内项目行只负责展开/折叠（原生 disclosure），点击项目不会启动终端；展开/折叠偏好通过 `setProjectExpansion` 幂等更新并持久化。
- 相对时间每 60 秒本地重绘一次，不触发网络请求。

## 终端与安全

- **每次点击新开终端**：S1 已用一次性测试会话验证两个 TUI 同时接入同一会话：两边显示同一会话、输入互不干扰、关闭其中一个不影响另一个或后台服务，因此采用“每次点击新建终端”，不设复用表。重复点击有 500 ms 去抖。
- 启动前预检避免 `opencode --session <缺失ID>` 误建新会话；服务离线或预检失败时不启动终端，仅给出短提示。
- 终端参数以数组形式传给 `wsl.exe`（不拼 shell 字符串、不调用 `sendText`）；终端本地 `cwd` 使用 Windows 用户主目录，使 Remote-WSL 窗口中的终端仍创建在 Windows 本地。
- 服务密码只保存在扩展内存中，不写入设置、日志、状态文件或通知；发现阶段只允许 `http(s)` 回环地址与无内嵌凭据的 URL，并校验 `service.json` 的 `version`/`pid` 与 `/api/info` 一致。错误只暴露安全错误码/短消息。
- 受信任工作区检查同时存在于命令入口和终端端口。

## 持久化

- `globalState`：`opencodeProjects.prefs`（`{ expanded: string[], showAll: boolean }`，经 `parsePrefs`/`serializePrefs` 校验）。
- `workspaceState`：`lastSessionID`（按工作区保存最后从侧栏成功打开的会话 ID；关闭终端不改变当前项目）。

## 故障排查

侧栏状态行会显示 `OpenCode unavailable · Retry` 或 `Offline — showing last loaded sessions · Retry`，tooltip 中有简短原因；常见错误码：

| 错误码 | 含义 / 处理 |
| --- | --- |
| `config` | `distro` 或 `opencodePath` 设置非法（如控制字符、非字符串）；修正设置。 |
| `wsl` | 无法执行 `wsl.exe` 或 Windows `SystemRoot` 无效；确认在 Windows 本地 VS Code 中运行并检查 WSL 安装。 |
| `timeout` | WSL 命令、服务请求或事件流订阅超时；检查 WSL/服务响应后 Retry。 |
| `service-file` | 无法读取 `~/.local/state/opencode/service.json` 或它不是合法 JSON；确认 OpenCode 服务已启动。 |
| `invalid-service` | `service.json` 内容非法（缺少密码、非回环 URL、版本/pid 非法等）；确认 OpenCode 版本与运行状态。 |
| `incompatible` | `service.json` 与 `/api/info` 的版本/pid 不一致，或服务接口不兼容（需要 OpenCode 2.x）。 |
| `auth` | Basic 鉴权失败（密码可能已变化）；Retry 会重新读取 `service.json`。 |
| `info` | `/api/info` 校验失败或服务返回错误；检查服务日志。 |
| `opencode-path` | 无法解析或验证 `opencode` 绝对路径；在设置中填写 WSL 内绝对路径并确认可执行。 |
| `network` / `http` / `aborted` | 无法连接服务、HTTP 错误或请求被取消；事件流断开也归为 `network`（鉴权失败为 `auth`，订阅/心跳超时为 `timeout`）。扩展会按 1s→2s→…→30s 退避重连并强制重新发现，服务恢复后通常自动恢复，也可点 Retry。 |
| `discovery` / `snapshot` | 发现阶段或会话快照加载出现未细分的错误；查看服务状态后点 Retry。 |

常见问题：

- **侧栏一直离线/首次失败**：确认是从 Windows 侧 VS Code 打开本扩展（不是仅 Remote-WSL 远端）；确认 WSL 中 OpenCode 正在运行、`service.json` 存在；检查设置中的发行版是否需要填写。
- **找不到 opencode / 终端秒退**：非登录 shell PATH 可能不包含 `~/.local/bin`；扩展通过登录 shell 解析绝对路径，也可显式设置 `opencodeProjects.opencodePath`。
- **点击提示会话不存在**：会话可能已在别处删除/归档；扩展会触发刷新并拦截启动。
- **点击提示服务不可用**：预检失败/离线，不会启动终端；等待恢复后 Retry。
- **工作区不受信任**：在 VS Code 中信任工作区后重试。

扩展会自动保留旧数据并显示离线状态；服务重启换端口/密码后会重新读取 `service.json`。安全上限默认 10,000 条会话，超过时会在侧栏显示截断提示行（`Session list truncated`）。

## 非目标与限制

- 不展示会话内容/聊天记录，不提供 webview、发消息、权限审批、中断执行。
- 不新建、重命名、归档、删除会话；不修改会话。
- 不做工作区文件夹到 WSL 路径的映射；不推断终端 TUI 内的会话切换。
- 不自动启动或重启 OpenCode 服务；不发布 Marketplace。
- 当前项目只由“本窗口最后从侧栏启动的会话”决定，不跟踪编辑器焦点、终端焦点或终端内导航。
- 仅支持回环地址上的单个 WSL 发行版/WSL 内服务；不支持远程服务器、SSH、隧道。

## 开发

```bash
npm test            # node --test，运行 core / runtime 测试
npm run typecheck   # tsc --noEmit
npm run bundle      # esbuild -> dist/extension.js
npm run package     # 测试 + 类型检查 + bundle + 打包 -> release/opencode-projects.vsix
```

> `release/` 已被 `.gitignore` 忽略；`npm run package` 会自动创建该目录。

- 要求 Node 24（测试直接运行 `.ts`）；运行时无 npm 依赖，只使用 Node 内置模块与 `vscode` API。
- 源码结构：`src/core/*` 为纯逻辑/Node 运行时（禁止导入 `vscode`，由 architecture 测试约束）；`src/vscode/*` 为 VS Code 适配层。
- 本项目自有代码采用 MIT 许可证（见 `LICENSE`）；参考实现、规划文档、测试与变体目录不会进入 VSIX。
