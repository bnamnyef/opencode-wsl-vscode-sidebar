---
id: v023-new-window-terminal
title: v0.2.3 新窗口自动打开 WSL 与 OpenCode 终端
status: active
created: 2026-12-27
updated: 2026-12-27
owner: lobmag
---

# v0.2.3 新窗口自动打开 WSL 与 OpenCode 终端

## 背景与目标

v0.2.2 中，通过“在新窗口中连接目标”打开新窗口后，新窗口只打开目标目录，不会在集成终端中启动 WSL 与 OpenCode 界面。本规格覆盖 v0.2.3：新窗口动作打开目标目录前写入一次性 `opencodeProjects.pendingTerminalOpen` 记录；新窗口激活时扩展消费记录，在新窗口的集成终端中通过 `wsl.exe` 参数数组启动目标发行版与目标目录下的 OpenCode TUI（无 `--session`，不做会话预检，不写 `lastSessionID`），随后清除记录。当前窗口动作与既有目录 pending 记录语义保持不变。

## 非目标

- 不传 `--session`，不做会话存在性预检，不写 `lastSessionID`，不调用会话启动流程。
- 不修改当前窗口动作的终端或 `pendingDirectoryOpen` 行为。
- 不新增运行时依赖，不申请 VS Code API 提案，不拼接 shell 命令字符串，不调用 `terminal.sendText`。
- 不实现 v0.3.0 及以后的双树、置顶、终端检测、自动恢复。
- 不修改既有 AC-12、AC-35 的手工验收状态。

## 术语

| 术语 | 定义 | 备注 |
| --- | --- | --- |
| 新窗口终端记录 | `globalState` 单键 `opencodeProjects.pendingTerminalOpen` 中的 `{ version: 1, target, createdAt }` | TTL 30000 ms，单条覆盖旧值 |
| Windows 目标 | `target = { scheme: "file", path: W }`，`W` 为 `classifyTargetPath` 生成的规范 Windows 路径 | 新窗口激活后转换到 `/mnt/<小写盘符>/<相对路径>` |
| WSL 目标 | `target = { scheme: "vscode-remote", authority: "wsl+" + D, path: P' }`，`~` 已展开 | 目标发行版由 authority 得出 |
| 启动参数数组 | `["-d", D, "--cd", 目标 WSL 目录, "--exec", opencodePath]` | 作为 `wsl.exe` 的参数数组传递，不拼接 shell |
| 消费 | 扩展激活时调用 `consumePendingTerminalOpen(raw, ports)` 并在成功或失败后清除记录 | 单次有效，不重复触发 |

## 用户故事

- 作为 OpenCode 用户，我希望在新窗口打开项目或会话目标目录后，新窗口自动弹出集成终端并直接显示该目录的 OpenCode 界面。
- 作为维护者，我希望 pending 记录有 TTL、结构校验、路径/authority 匹配与 trust/virtual fail-closed 守卫，失败时只提示安全类别并清理记录，不影响新窗口已打开的目录。

## 验收标准

- [x] **AC-58**：Given 受信任非虚拟工作区且目标为合法 Windows 或 WSL 路径，When 触发“在新窗口中连接目标”，Then `openDirectoryTarget` 在调用 `openFolder(..., { forceNewWindow: true })` 前通过 `writeTerminalPending` 写入单条 `{ version: 1, target, createdAt }` 记录（Windows 记录 `{ scheme: "file", path: W }`，WSL 记录 `{ scheme: "vscode-remote", authority: "wsl+" + D, path: P' }`，`createdAt` 取自安全读取的 `now()`）；新窗口动作不写入 `opencodeProjects.pendingDirectoryOpen`；当 `now()` 异常、`writeTerminalPending` 失败、`openFolder` 返回 `false` 或抛出时，结果分别为 `failed:pending` 或 `failed:open-folder`，且通过 `clearTerminalPending` 清除记录、不打开错误目录；当前窗口动作的既有行为保持不变。
- [x] **AC-59**：Given 新窗口激活时存在 `opencodeProjects.pendingTerminalOpen` 记录，When 调用 `consumePendingTerminalOpen(raw, ports)`，Then 无记录返回 `ignored` 且零副作用；非法/过期（TTL 30000 ms，边界 `age >= 30000` 过期）/authority 或路径与当前文件夹不匹配的记录被清除且不打开；trust/virtual 守卫端口异常或返回阻断值时 fail-closed，输出含类别的安全 warning 并清除且不打开；WSL 记录的发行版由 authority 得出，Windows 记录通过 `resolveDistro()` 解析且 Windows 路径经纯函数 `windowsPathToWslPath` 映射到 `/mnt/&lt;小写盘符&gt;/&lt;相对路径&gt;`；`resolveOpencodePath(distro)` 解析出绝对 POSIX 可执行路径后，使用参数数组 `["-d", D, "--cd", 目标WSL目录, "--exec", opencodePath]` 创建集成终端并调用 `show()`（`shellPath` 为 `wsl.exe`、本地 cwd、不使用 shell 字符串或 `sendText`）；成功时清除记录并返回 `opened`，发行版解析、`opencode` 解析、参数构造或终端创建失败时输出安全类别 warning、清除记录且不打开。
- [x] **AC-60**：Given 扩展清单、激活入口、本地化资源与适配层，When 检查 v0.2.3 变更，Then `package.json` 与 `package-lock.json` 版本为 `0.2.3`，`activationEvents` 包含 `"onStartupFinished"` 且保留 `"onView:opencodeProjects.projects"`；`src/vscode/directory-targets.ts` 实现新记录读写/清除、`currentLocalFolders`、`resolveDistroForTerminal`、`resolveOpencodeForTerminal`、`createWslOpenCodeTerminal`（`wsl.exe` 作为 `shellPath`、参数数组作为 `shellArgs`、本地 cwd、`show()`、不拼接 shell、不 `sendText`）；`src/vscode/extension.ts` 激活时同时消费目录 pending 与终端 pending；新 warning 键在 `l10n/bundle.l10n.json` 与 `l10n/bundle.l10n.zh-cn.json` 中完整且动态 blocked 文案经 `localizeMessage` 模板本地化；既有 209 个测试保持通过且新增 AC 回归测试通过。

## 边界与错误

- 新窗口终端记录非法（版本、schema、authority、路径或 `createdAt` 不合法）时直接清除，不打开终端、不调用 `resolveDistro`/`resolveOpencodePath`。
- 新窗口终端记录过期（`now - createdAt >= 30000` 或时钟读取异常）时清除，不打开终端。
- 当前窗口文件夹的 authority 与路径或本地文件夹路径与记录不匹配时清除，不打开终端；路径比较对 Windows 路径忽略盘符大小写与末尾反斜杠差异。
- trust/virtual 守卫端口抛出异常、返回非布尔值或阻断时按阻断处理，输出警告并清除，不打开终端。
- Windows 记录解析发行版失败（列表为空、无默认、配置不存在/非法、端口异常）或 WSL 记录 authority 非法时输出 `distro-unavailable` 安全类别 warning 并清除。
- `resolveOpencodePath` 抛出、返回非字符串、相对路径、根路径或含不安全字符的路径时输出 `opencode-missing` 安全类别 warning 并清除。
- 构建参数失败输出 `failed:pending` 安全类别 warning 并清除；创建终端失败输出 `failed:terminal` 安全类别 warning 并清除。
- 成功或失败后的清除操作失败不抛出；清除失败不覆盖已返回的 `opened` 结果。
- 所有 warning 文案只包含固定类别或 guard 名称，不包含 stderr、密码、认证信息、原始 `service.json` 或会话内容。

## 接口与数据

- `src/core/directory-actions.ts`：新增常量 `PENDING_TERMINAL_OPEN_KEY`、`PENDING_TERMINAL_OPEN_TTL_MS = 30000`、`PENDING_TERMINAL_OPEN_VERSION = 1`；类型 `PendingTerminalTarget`、`PendingTerminalOpen`；`DirectoryActionPorts` 增加 `readTerminalPending`、`writeTerminalPending`、`clearTerminalPending`；导出纯函数 `buildOpenCodeTerminalArgs`、`parsePendingTerminalOpen`、`isPendingTerminalOpenFresh`、`consumePendingTerminalOpen`、`openCodeTerminalName`；`openDirectoryTarget` 新窗口分支写入并清理新记录。
- `src/core/paths.ts`：新增纯函数 `windowsPathToWslPath(windowsPath)`，接受可分类为 Windows 的路径并映射到 `/mnt/&lt;小写盘符&gt;/&lt;相对路径&gt;`，非法路径返回 `undefined`。
- `src/vscode/directory-targets.ts`：`DirectoryTargetPortOptions` 增加 `getConfiguredOpencodePath`；`DirectoryTargetPorts` 返回新增的端口与终端创建方法；使用核心 `resolveTargetDistro` 与 `resolveOpencodePath`，`wsl.exe` 通过 `resolveWslExecutable` 解析，终端 `shellPath` 为 `wsl.exe`、`shellArgs` 为参数数组、`cwd` 为本地 `Uri.file(os.homedir())` 且调用 `show()`。
- `src/vscode/extension.ts`：激活时在既有 `consumePendingOnActivation` 之外新增 `consumePendingTerminalOnActivation`，向 `consumePendingTerminalOpen` 注入适配层端口。
- `src/vscode/l10n.ts`：`localizeMessage` 增加动态 blocked 模板规则，把 `pending OpenCode terminal blocked (untrusted|virtual-workspace)` 映射到 `OpenCode: pending OpenCode terminal blocked ({0}).`。
- `package.json`：版本 `0.2.3`，`activationEvents` 增加 `"onStartupFinished"`；`package-lock.json` 同步版本。
- `src/core/*` 仍不导入 `vscode`。

## 可观测性

- 核心 `consumePendingTerminalOpen`、`parsePendingTerminalOpen`、`isPendingTerminalOpenFresh`、`buildOpenCodeTerminalArgs`、`windowsPathToWslPath` 用 fake ports 与表驱动测试验证全部成功/边界/失败分支。
- 适配层与清单通过静态断言测试验证端口方法、`onStartupFinished`、版本号、参数数组与无 shell 拼接/`sendText`。
- 真实 Windows VS Code 中触发新窗口动作后，用截图与日志核对新窗口自动终端、`pendingTerminalOpen` 清除、`lastSessionID` 不变与无错误提示。

## 开放问题

- 自动终端解析 `opencode` 可能耗时或失败；失败时只显示安全类别 warning，新窗口目录已经打开且不受影响。真实 Windows 新窗口与 Remote-WSL 终端启动顺序由合并后的界面验收记录。

## 实现与验证记录

- 2026-12-27 初始版本，新增 AC-58、AC-59、AC-60，版本目标 `0.2.3`。
- 2026-12-27 实现 v0.2.3：先写失败测试（`node --test test/core/pending-terminal.test.ts` Red：缺少 `PENDING_TERMINAL_OPEN_KEY` 等新导出；`manifest.test.ts` 版本/激活事件/适配层断言失败），再实现核心纯函数、适配层、激活入口、本地化与清单版本；`npm run check` 通过（221/221），AC-58 至 AC-60 勾选。
- 2026-12-27 打包安装与真实 Windows 界面验收（`0.2.3` 打包为 `opencode-wsl-vscode-sidebar-023.vsix`，安装至 `lobmag.opencode-wsl-vscode-sidebar-0.2.3` 并 Reload Window 后）：
  - WSL 目标：对项目 `literature-reading` 触发“在新窗口中连接目标”，新窗口 `literature-reading [WSL: WSLU2404]` 打开；`exthost.log` 记录 `activationEvent: 'onStartupFinished'`；新窗口自动弹出终端“OpenCode · literature-reading ...”并显示 OpenCode 界面（无 `--session`）；`state.vscdb` 中 `opencodeProjects.pendingTerminalOpen` 已清除；新窗口 workspaceStorage 无 `lastSessionID`，主窗口 `lastSessionID` 保持 `ses_d4cf6a1c0ffe1WQJSrl77Jp4qi` 不变；日志无本扩展新增错误。
  - Windows 目标：对项目 `WeChatArchive_v261114`（`/mnt/d/Project_BaiRN/WeChatArchive_v261114`）触发“在新窗口中连接目标”，新窗口打开该本地 Windows 文件夹；自动终端的 OpenCode 界面工作目录显示 `.../Project_/WeChatArchive_v261114:main`，验证 Windows 路径转换为 `/mnt/d/...` 并以参数数组启动成功；`pendingTerminalOpen` 已清除，新窗口未写 `lastSessionID`。
  - 同时确认点击当前项目行“在新窗口中连接目标”在目标与当前窗口相同时仅聚焦当前窗口（VS Code `openFolder` 行为），随后测试不同项目目录成功；当前窗口动作仍创建“OpenCode · Directory ...”终端。
  - 限制：真实 Windows 下 AC-35 其余子场景（`~` 路径、空格/中文项目、未连接其他发行版、Remote-WSL 缺失/发行版不存在）与旧 AC-12 仍保持 `[ ]`，不伪造通过。

## 变更记录

- 2026-12-27 初始版本，新增 AC-58、AC-59、AC-60。
- 2026-12-27 完成实现、221 测试通过、VSIX 打包与真实 Windows WSL/Windows 目标新窗口自动终端验收。
