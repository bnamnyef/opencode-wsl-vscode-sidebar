---
id: target-path-actions
title: 目标路径分类与悬停快捷动作
status: active
created: 2026-12-26
updated: 2026-12-27
owner: lobmag
---

# 目标路径分类与悬停快捷动作

## 背景与目标

在 Windows 侧 VS Code 的 OpenCode WSL Sidebar 中，项目行与会话行需要提供“在当前窗口终端中打开”和“在新窗口中连接”两个快捷动作，并同时支持悬停图标与右键菜单。动作目标按路径分为 Windows 本地目录与 WSL 内部目录：Windows 目录只在本地打开，WSL 目录通过 Remote-WSL 在目标发行版中打开；动作只打开目录，不启动会话、不写入 `lastSessionID`、不改变树展开或 `showAll` 状态。本规格覆盖需求 2.3 与约束，编号为 AC-27 至 AC-35。

## 非目标

- 不实现 Windows/WSL 上下双树、项目或会话置顶、最近 6 个项目规则（属 v0.3.0）。
- 不实现当前窗口终端会话检测、项目高亮或终端标记（属 v0.4.0）。
- 不实现启动失败自动恢复、发行版启动或 OpenCode 服务启动（属 v0.5.0）。
- 不实现路径规范化白名单、路径存在性检查或目录创建；目录不存在由打开动作的失败提示暴露。
- 不展示会话内容、不修改会话、不自动启动会话。
- 不在本版本实现 `matchProjectKeysByWorkPaths` 与 `normalizePathForMatch`。
- 不新增运行时依赖，不调用 shell 拼接命令，不执行真实 `wsl.exe -d`、发行版启动或服务启停实验。

## 术语

| 术语 | 定义 | 备注 |
| --- | --- | --- |
| 目标路径 | 项目行使用项目 canonical 路径 P，会话行使用非空字符串 `session.location.directory` D，D 缺失或为空字符串时回退 P | 动作只接受通过分类器的路径 |
| 路径分类 | 将目标路径判定为 `windows`、`wsl` 或 `invalid` 的纯函数结果 | 由 `classifyTargetPath` 唯一决定 |
| Windows 路径 | `/mnt/&lt;单个 ASCII 字母&gt;(/...)?` 或原生 `X:\...`、`X:/...` 形式的目标路径 | 映射为盘符大写、分隔符 `\` |
| WSL 路径 | `/`、`~`、`~/...` 及除 Windows 映射外的绝对 POSIX 路径 | `/mnt/wsl*`、`/mnt/cc`、`/mnt/foo` 归 WSL |
| 当前窗口动作 | `opencodeProjects.openTargetCurrentWindow`，在当前窗口创建目标目录终端 | 已连接目标发行版时直接创建远端终端 |
| 新窗口动作 | `opencodeProjects.openTargetNewWindow`，在新窗口打开目标目录 | WSL 目标不写 pending 记录 |
| pending 记录 | `globalState` 键 `opencodeProjects.pendingDirectoryOpen` 中的一次性 WSL 目录打开记录 | 形状 `{ version: 1, authority, path, createdAt }`，TTL 30000 ms |
| 目标发行版 | 执行 WSL 目录动作的发行版 D | 配置值优先；否则只读列表的默认 `*` 或唯一发行版 |
| 虚拟工作区 | 非空窗口且工作区 URI scheme 不属于 `file`、`vscode-remote`，或 `untitled` workspaceFile，或形状无法确认 | `vscode-remote://wsl+...` 不判虚拟 |

## 用户故事

- 作为在 Windows 与 WSL 间工作的 VS Code 用户，我希望悬停或右键项目行时能直接在当前窗口终端打开该项目目录，或在新窗口连接该目录，而不改变点击项目行的展开/折叠行为。
- 作为使用会话目录的用户，我希望悬停或右键会话行时优先打开该会话的 `location.directory`，目录缺失时回退项目目录；会话目录非法时得到提示而不是错误回退到项目目录。
- 作为 Remote-WSL 用户，我希望 `/mnt/c/...` 与原生 Windows 路径只在本地打开，不触发 Remote-WSL；`/home/...`、`~` 与 `/mnt/wsl*` 目标在目标发行版中打开，`~` 在目标发行版内展开。
- 作为在不受信任或虚拟工作区中的用户，我希望打开动作被运行期守卫阻止并提示，且不产生终端、打开文件夹或 `wsl.exe` 副作用。
- 作为当前窗口尚未连接目标发行版的用户，我希望当前窗口动作通过 `openFolder(... forceReuseWindow)` 连接目录，并在 30000 ms 内以同一 authority 与路径激活后自动打开远端终端，过期或不匹配的记录被清除且不打开终端。

## 验收标准

- [x] **AC-27**：Given 路径表包含 `/mnt/c`、`/mnt/c/Users/a b/项目`、`C:\Users\a b\项目`、`C:/Users/x`、`/home/lobmag/work`、`~`、`~/x`、`/mnt/wsl`、`/mnt/wslg/foo`、`/mnt/cc/x`、`/mnt/foo`、`/mnt/c/a/../b`、`/mnt/c/../../Windows`、`C:\..\x`、空串、`relative/path`、`~user`、UNC `\\server\share`、含 C0/C1/U+2028/U+2029/BiDi/零宽字符的路径，When 调用纯路径分类函数，Then /mnt/&lt;单个 ASCII 字母&gt;(/...)? 与原生盘符路径归 Windows（`/mnt/c`→`C:\`、盘符大写、分隔符 `\`、保留空格/Unicode/`%?#`，`X:/` 规范为 `X:\`）；`/home/...`、`~`、`~/x`、`/mnt/wsl*`、`/mnt/cc`、`/mnt/foo` 等绝对 POSIX 路径归 WSL 且 `~`/`~/` 标记需在目标发行版展开；含任意 `..` 路径段、空/全空白/相对/`~user`/UNC/盘符相对/控制/BiDi/零宽均为 invalid，不打开任何目标。
- [x] **AC-28**：Given 项目行动作目标为项目 canonical P，会话行目标为 `session.location.directory` D，When 构建行并触发动作，Then 项目目标必须为 P；会话 D 为非空字符串时目标必须为 D（即使 D 非法也原样交给动作拒绝，不回退项目 P），D 缺失或为空字符串时回退 P；当 D 为非空但相对路径/含任意 `..` 段/控制字符/BiDi/零宽或非法时拒绝并提示且不回退；动作不调用会话预检、不创建会话终端、不写 `lastSessionID`。
- [x] **AC-29**：Given 目标分类为 Windows 路径 W 且工作区受信任非虚拟，When 触发“在当前窗口终端中打开”，Then 适配器调用 `window.createTerminal` 传入本地 `cwd: Uri.file(W)` 并调用 `show()`，不调用 `wsl.exe`、Remote-WSL 或 `vscode.openFolder`；When 触发“在新窗口中连接”，Then 在 `vscode.openFolder(Uri.file(W), { forceNewWindow: true })` 前写入 `opencodeProjects.pendingTerminalOpen` 记录并在打开失败时清除该记录（不写入 `opencodeProjects.pendingDirectoryOpen`），不触发 Remote-WSL；含空格/非 ASCII/`%?#` 路径经 Uri 安全传递，不拼 shell 字符串。
- [x] **AC-30**：Given 目标分类为 WSL 路径 P，目标发行版 D 为配置值或只读解析的默认发行版，Remote-WSL 已安装且工作区受信任非虚拟，若为 `~`/`~/` 先在 D 内以参数数组静态脚本（路径作为位置参数，不插入脚本文本）展开并校验绝对 POSIX/无控制字符，When 触发动作，Then 适配器用 `Uri.from({ scheme: "vscode-remote", authority: "wsl+" + D, path: P' })` 构造目标 URI；当前窗口已连接同一发行版时调用 `createTerminal` 并以该远端 Uri 为 cwd 打开集成终端；当前窗口未连接或连接其他发行版时调用 `vscode.openFolder(uri, { forceReuseWindow: true })` 连接并打开目录，并通过 `globalState` 单键 `opencodeProjects.pendingDirectoryOpen` 写入一次性的 `{ version: 1, authority, path, createdAt }` 记录（TTL 30000 ms，单条覆盖旧值）；窗口在 30000 ms 内以同一 authority 激活且路径精确匹配时调用远端终端打开并清除记录，过期/不匹配/失败清除且不打开；新窗口调用 `vscode.openFolder(uri, { forceNewWindow: true })` 且在打开前写入 `opencodeProjects.pendingTerminalOpen` 记录并在打开失败时清除该记录（不写 `opencodeProjects.pendingDirectoryOpen`），新窗口激活后按 `docs/specs/v023-new-window-terminal.md` AC-59 自动打开 WSL 与 OpenCode 终端；`~` 展开失败提示且零打开调用；动作不启动会话、不写 `lastSessionID`。
- [x] **AC-31**：Given Remote-WSL 扩展 `ms-vscode-remote.remote-wsl` 未安装、目标发行版不存在/无法解析、`~` 展开失败或返回非法路径、`vscode.openFolder` 被拒绝或抛出错误，When 对 WSL 目标触发任一打开动作，Then 适配器显示包含失败类别的明确警告，不静默打开本地错误目录或继续后续动作；Windows 目标动作不受影响。
- [x] **AC-32**：Given 项目/会话目标路径为空、全空白、相对路径、含任意 `..` 路径段、C0/C1/U+2028/U+2029/BiDi/零宽或非法 Windows 形式，When 触发任一打开动作，Then 显示提示且不创建终端、不调用 `vscode.openFolder`、不执行 `wsl.exe`；合法但含空格/非 ASCII/`%?#` 的路径经 Uri/参数数组原样安全传递，不拼接 shell 字符串。
- [x] **AC-33**：Given 扩展清单与项目/会话/stale 行，When 用户悬停或右键这些行，Then 打开动作命令 `openTargetCurrentWindow`/`openTargetNewWindow` 的 `view/item/context` inline 与右键条目对 `contextValue` 为 `opencode.project`、`opencode.project.pinned`、`opencode.session`、`opencode.session.pinned` 的行均命中（正则 `^opencode\.(project|session)(\.pinned)?$`）；置顶/取消置顶命令按精确 contextValue 命中；`opencode.stalePin` 行命中 `removePinnedItem`/`$(close)`；全部新命令 `commandPalette when:false`；命令从 `TreeNode.row` 或直接对象/字符串提取 targetDirectory/sessionID/projectKey 并校验类型；项目行主点击仍只展开/折叠，会话行主点击仍只调用 `opencodeProjects.openSession`；`opencodeProjects.projects` 视图 ID、既有 6 命令 ID 与 2 设置保留。
- [x] **AC-34**：Given 工作区未受信任或为虚拟工作区，When 用户触发任一打开/连接动作，Then 运行期 guard 阻止 `createTerminal`/`vscode.openFolder`/`wsl.exe` 并提示；Remote-WSL 的 `vscode-remote` 窗口不误判为虚拟；`package.json` capabilities 仍声明 `untrustedWorkspaces.supported=false`、`virtualWorkspaces=false`。
- [ ] **AC-35**（手工验收）：Given 真实 Windows VS Code 安装 Remote-WSL，When 分别对 `/mnt/c` 项目、原生 Windows 路径、`/home` 项目、`~` 路径项目、含空格与中文路径触发当前窗口与新窗口动作，覆盖本地窗口与 Remote-WSL 窗口、已连接同发行版与未连接目标发行版、禁用/卸载 Remote-WSL 与不存在发行版，Then Windows 路径仅本地终端/本地文件夹且不触发 Remote-WSL；WSL 路径符合 AC-30 终端/连接语义且 `~` 在目标发行版展开；失败有明确提示不静默打开错误目录；动作不启动会话、不写 `lastSessionID`。

### v0.2.0 版本范围说明

- AC-33 的置顶/取消置顶命令与 `opencode.stalePin`/`removePinnedItem` 条目在 v0.3.0 引入；本版本只验证打开动作命令菜单、`contextValue` 正则、参数提取、主点击与既有命令设置兼容。
- AC-27 中终端的 `matchProjectKeysByWorkPaths`/`normalizePathForMatch` 属 v0.4.0，本版本不实现。
- AC-27 定义行中的 `/mnt/&lt;单个 ASCII 字母&gt;(/...)?` 使用代码 span 之外的 Markdown 实体，避免 `doc-tdd` 占位符检查把尖括号形式误判为占位符；渲染结果为 `/mnt/<单个 ASCII 字母>(/...)?`，语义与冻结文本一致。

## 边界与错误

- 空字符串、全空白、非字符串、相对路径、任意 `..` 路径段、`~user`、UNC `\\server\share` 或 `//server/share`、盘符相对 `C:foo`、C0/C1 控制字符、U+2028/U+2029、BiDi 格式字符与零宽字符一律判为 invalid；动作显示包含 `invalid` 与原因的警告且不调用终端、`openFolder`、`wsl.exe` 或 pending 接口。
- `/mnt/&lt;单个 ASCII 字母&gt;` 只匹配盘符形式；`/mnt/wsl`、`/mnt/wslg/...`、`/mnt/cc/...`、`/mnt/foo` 等按 WSL 路径处理。Windows 路径保留空格、Unicode 与 `%?#` 字面字符，盘符大写、分隔符统一为 `\`。
- trust/virtual guard 在任何 `wsl.exe`、终端、`openFolder` 或 pending 副作用之前执行，guard 端口抛出异常时按不受信任或虚拟工作区 fail-closed 处理；不受信任返回 `untrusted`，虚拟工作区返回 `virtual-workspace`。`vscode-remote` 工作区不判虚拟，`untitled` workspaceFile 与 `vscode-vfs`、`memfs` 等 scheme 判虚拟；形状异常保守判虚拟。
- 目标发行版解析先检查 Remote-WSL 扩展是否安装，再读取 `wsl.exe --list --verbose`，绝不执行 `-d` 或启动发行版；发行版名称经 `normalizeDistroName` 校验（拒绝空白、`/`、`\`、`@`、`?`、`#`、`:`、`.`/`..`、控制/BiDi/零宽字符）；配置值必须通过校验并存在于只读列表，配置为空时选择唯一默认 `*` 发行版或唯一发行版；空列表、多个默认、多发行版无默认、配置不存在、列表失败均返回 `distro-unavailable` 并警告。
- 只读列表输出由 `src/core/directory-actions.ts` 的纯函数 `decodeWslListOutput`/`parseWslDistroList` 解码解析：支持 UTF-16LE（含/不含 BOM）、NUL 判定与 UTF-8 回退，按尾部 state+version 列识别行，跳过任意位置的本地化表头，保留名称中的空格与 Unicode，去重并过滤含控制/BiDi/零宽或路径分隔符的名称。
- Remote-WSL 扩展未安装时 WSL 目标在调用 `wsl.exe` 前返回 `remote-wsl-missing` 并警告；Windows 目标不检查 Remote-WSL，不受其影响。
- `~` 与 `~/...` 使用静态脚本与位置参数在目标发行版内展开；展开失败、超时、非绝对 POSIX、含控制/BiDi/零宽字符、`..` 路径段或 `//` 时返回 `tilde-failed` 并警告，零打开调用；路径不得插入脚本文本。
- `openFolder` 拒绝、返回 `false` 或抛出错误时返回 `failed` 并清除 pending 记录，警告包含失败类别且不泄露 stderr；终端创建失败返回 `failed` 并警告。
- pending 记录只有 `version === 1`、非空合法 `wsl+` authority、合法绝对 POSIX 路径与非负有限 `createdAt` 时有效；年龄为负或大于等于 30000 ms 视为过期。同 authority 与路径精确匹配且未过期时调用远端终端打开并清除，过期、不匹配、无效或打开失败一律清除且不打开；单键覆盖旧值。pending 消费在核心端口内执行 trust/virtual guard（端口异常 fail-closed）：被阻断时显示含 `untrusted`/`virtual-workspace` 类别的安全警告并清除记录且不打开终端；远端终端打开失败时显示含 `failed` 类别的安全警告并清除记录且不打开。
- 动作只打开目录，不调用会话预检、会话终端、`openSession`、不写 `lastSessionID`、不改变 `showAll`、不触发展开或折叠。
- 所有警告文案只包含固定安全类别与简短说明，不包含服务密码、认证信息、原始 `service.json` 或子进程 stderr。

## 接口与数据

- `src/core/paths.ts`：`classifyTargetPath(raw)` 返回 `{ kind: "windows", path }`、`{ kind: "wsl", path, needsTildeExpansion }` 或 `{ kind: "invalid", reason }`；`isVirtualWorkspace(input)`；`normalizeDistroName(distro)`；`buildTildeExpandArgs(path, distro?)` 返回不含 `wsl.exe` 自身的参数数组并包含静态脚本常量与独立位置参数，拒绝 `..` 与非法发行版名；`parseTildeExpandOutput(stdout)`；`remoteAuthorityForDistro(distro)` 返回 `wsl+<distro>` 或 `undefined`；`buildRemoteUriParts(distro, path)` 返回 `{ scheme: "vscode-remote", authority, path }` 或 `undefined`。
- `src/core/directory-actions.ts`：`DirectoryActionPorts`、`resolveDirectoryTarget(input)`、`openDirectoryTarget(input, ports)`、`resolveTargetDistro(configured, distros)`、`decodeWslListOutput(raw)`、`parseWslDistroList(raw)`、`extractDirectoryActionArgument(arg)`、`directoryTargetWarning(result)`、`openDirectoryTarget` 返回类型化结果 `opened`、`connected-pending`、`invalid`、`untrusted`、`virtual-workspace`、`remote-wsl-missing`、`distro-unavailable`、`tilde-failed`、`failed`；pending 纯函数 `parsePendingDirectoryOpen`、`isPendingDirectoryOpenFresh`、`pendingDirectoryOpenMatches`、`consumePendingDirectoryOpen`；常量 `PENDING_DIRECTORY_OPEN_KEY = "opencodeProjects.pendingDirectoryOpen"`、`PENDING_DIRECTORY_OPEN_TTL_MS = 30000`、`PENDING_DIRECTORY_OPEN_VERSION = 1`。
- `src/vscode/directory-targets.ts`：实现 `DirectoryActionPorts` 薄适配，使用 `vscode.Uri.file`、`vscode.Uri.from`、`window.createTerminal`、`vscode.openFolder` 命令、`extensions.getExtension("ms-vscode-remote.remote-wsl")`、当前 WSL authority 解析（去 `@host`）、只读 `wsl.exe --list --verbose` 并调用核心 `parseWslDistroList`、`~` 展开 `execFile` 参数数组、`globalState` pending 读写与安全警告。
- `src/core/presenter.ts`：项目行 `targetDirectory = canonical P`、`contextValue = "opencode.project"`；会话行 `targetDirectory = 非空 location.directory D 否则 P`、`contextValue = "opencode.session"`；既有排序、展开、6/3/10 与 QuickPick 行为不变。
- `src/vscode/tree.ts`：`getTreeItem` 设置 `item.contextValue = row.contextValue`；项目行无主点击命令，会话行主点击仍为 `opencodeProjects.openSession`。
- `src/vscode/commands.ts`：注册 `opencodeProjects.openTargetCurrentWindow` 与 `opencodeProjects.openTargetNewWindow`，提取并校验参数后调用 `openDirectoryTarget`，非 `opened` 结果给出警告；既有 6 命令行为不变。
- `src/vscode/extension.ts`：注入 `directory-targets` 端口，激活时消费 `opencodeProjects.pendingDirectoryOpen`（TTL、authority 与路径精确匹配，失败/过期/不匹配清除）。
- `package.json`：`version = 0.2.0`，新命令 `opencodeProjects.openTargetCurrentWindow`（`$(terminal)`）与 `opencodeProjects.openTargetNewWindow`（`$(link-external)`），`menus.commandPalette` 两项 `when: "false"`，`menus["view/item/context"]` 两项命令各有 `inline` 与右键 `1_open` 条目，`when` 为 `view == opencodeProjects.projects && viewItem =~ /^opencode\.(project|session)(\.pinned)?$/`；保留视图 ID `opencodeProjects.projects`、既有 6 命令、2 设置、`extensionKind: ["ui"]`、`capabilities.untrustedWorkspaces.supported=false` 与 `capabilities.virtualWorkspaces=false`。
- 持久化：`globalState` 键 `opencodeProjects.pendingDirectoryOpen` 保存单条 `{ version: 1, authority, path, createdAt }`，TTL 30000 ms；不写入 `lastSessionID`，不修改 `opencodeProjects.prefs`。

## 可观测性

- 打开动作失败通过安全 warning 提示，文案包含固定类别：`untrusted`、`virtual-workspace`、`remote-wsl-missing`、`distro-unavailable`、`tilde-failed`、`invalid` 或 `failed`（终端、文件夹或 pending 子类别）。
- 不记录服务密码、Authorization 值、原始 `service.json` 内容或子进程 stderr；不向终端发送文本，不读取会话内容。
- 测试只使用 fake ports/runner 与静态源码检查，不执行真实 `wsl.exe -d`、发行版启动或服务启停。

## 开放问题

- Remote-WSL 0.104.3 要求 VS Code `^1.104`，本项目 `engines.vscode` 为 `^1.100`；真实 Remote-WSL 窗口与 VS Code 1.100 附近版本的兼容性需要在 AC-35 手工验收中记录。
- 未连接 WSL 当前窗口动作采用 `openFolder(... forceReuseWindow)` + `pendingDirectoryOpen` 30 秒 TTL 方案；`createTerminal({ cwd: remoteUri })` 若在真实 Remote-WSL 窗口可直接满足，可在后续版本评估简化，但本版本不改动作语义。
- `~` 展开使用目标发行版内静态 `sh` 脚本与位置参数；极端 shell 配置下 `HOME` 与登录 shell 的差异需要在 AC-35 中记录实际结果。
- 目标发行版名称若包含空白或 `/`、`\`、`@`、`?`、`#`、`:` 等字符，会被 `normalizeDistroName` 判为无效配置并返回 `distro-unavailable`；真实环境若存在此类发行版名，需要重新评估 authority 编码策略并记录到 AC-35。
- AC-35 需要在真实 Windows VS Code 与 Remote-WSL 环境中手工验收；在验收前 AC-35 保持未勾选，本规格状态保持 `active`。

## 实现与验证记录

- 阶段 0：规格与文档切片建立 AC-27 至 AC-35 冻结文本与版本范围说明（commit `5644583`）；实现与验证记录待后续自动化测试补充。
- 阶段 1：`test/core/paths.test.ts` 以 `npm run check` 先红（缺少 `src/core/paths.ts`，TS2307 / 退出码 2），实现 `src/core/paths.ts` 后全绿（171 个测试通过）；AC-27 覆盖 Windows/WSL/invalid 表、`isVirtualWorkspace`、`buildTildeExpandArgs` 静态脚本与位置参数、`parseTildeExpandOutput` 与远程 URI 构造。
- 阶段 2：`test/core/directory-actions.test.ts` 以 `npm run check` 先红（缺少 `src/core/directory-actions.ts`，TS2307 / 退出码 2），实现 `src/core/directory-actions.ts` 后全绿（192 个测试通过）；覆盖 AC-28 目标解析与回退、AC-29 Windows 本地动作、AC-30 WSL 发行版/`~`/终端/复用窗口 pending/新窗口、AC-31 失败类别警告、AC-32 非法路径零副作用、AC-34 运行期 trust/virtual guard，以及 AC-33 纯参数提取与 pending 29999/30000+ ms 边界。
- 阶段 3：在 `test/core/presenter.test.ts` 增加行字段断言、新增 `test/core/manifest.test.ts` 静态断言，先观察到 `npm run check` 红（presenter 行缺 `targetDirectory`/`contextValue` 的 TS2339 与清单/源码断言失败）；实现 presenter 行字段、tree `contextValue`、commands 新命令与参数提取、`src/vscode/directory-targets.ts` 薄适配、extension pending 消费、`package.json`/`package-lock.json` 版本 `0.2.0` 与菜单后全绿（B 基线 200 个测试通过）。
- 阶段 5 合并后最终验证（2026-12-27）：`npm run check` 通过（类型检查 + 206 个测试，206 通过 / 0 失败）；`python3 "$HOME/.config/opencode/skills/doc-tdd/scripts/check.py" --git --language` 输出 2 spec(s), 0 error(s), 0 warning(s)；`npm run bundle` 生成单个 `dist/extension.js`（130.7kb）；`npm run package` 生成 `release/opencode-wsl-vscode-sidebar.vsix`（8 个条目，44.44 KB），仅包含 `[Content_Types].xml`、`extension.vsixmanifest`、`LICENSE.txt`、`README.en.md`、`package.json`、`readme.md`、`dist/extension.js` 与 `media/opencode.svg`，不含 `src/`、`test/`、`docs/`、`.swarm/`、`.worktrees/`、sourcemap、`node_modules/` 或未跟踪的 `RequirementDocument.md`。
- 2026-12-27 汇总者合并 B 基线（`11098ac`，合并提交 `e0d5af6`）并吸收 A 强项与 C/A/B 评审修复（fix 提交 `6ce6d3c`；`.vscodeignore` 排除 `RequirementDocument.md` 提交 `01d07f5`）：统一 `normalizeDistroName` 严格校验（拒绝空白与 `/`、`\`、`@`、`?`、`#`、`:`，以及 `.`/`..`、控制/BiDi/零宽）并贯穿 authority/`buildTildeExpandArgs`/`resolveTargetDistro`/pending；`buildTildeExpandArgs` 拒绝 `..`；将 `decodeWslListOutput`/`parseWslDistroList` 抽入核心并补 UTF-16LE BOM/无 BOM/UTF-8 回退、本地化表头、空格/Unicode 名、重复/坏输出表驱动测试；Remote-WSL 检查前置到只读发行版列表之前；pending 消费 guard 与失败 warning 下沉核心（fail-closed、warning+clear、零打开），extension 仅注入端口；`ports.now()` 失败回退 `failed:pending`；多默认返回 `ambiguous-default`；参数提取拒绝空串/空身份字段。测试总数由 200 增至 206（新增 guard 抛错、pending guard、时钟失败、解码/解析、严格发行版校验用例），既有断言保持不变。
- 2026-12-27 AC-27 定义行的 `/mnt/&lt;单个 ASCII 字母&gt;(/...)?` 采用代码 span 外 Markdown 实体，渲染为 `/mnt/<单个 ASCII 字母>(/...)?` 且通过 `check.py` 占位符检查；语义与冻结文本一致。
- AC-35 需真实 Windows VS Code 与 Remote-WSL 手工验收，保持未勾选；本规格状态保持 `active`。

## 变更记录

- 2026-12-26 初始版本，冻结 AC-27 至 AC-35（status=draft，commit `5644583`）
- 2026-12-26 实现路径分类、虚拟工作区判定、`~` 展开参数/输出解析与远程 URI 构造（AC-27，status=active，commit `8649f02`）
- 2026-12-26 实现目录动作决策、发行版解析、参数提取、pending 纯函数与消费流程（AC-28 至 AC-32，AC-33 参数提取，AC-34 核心 guard，commit `22c3cfc`）
- 2026-12-26 接入 presenter 行字段、tree contextValue、commands 打开动作、VS Code 目录动作适配器、extension pending 消费与 0.2.0 清单菜单（AC-33、AC-34，commit `bb03216`）
- 2026-12-26 完成 v0.2.0 全量检查、doc-tdd 检查、bundle 与 VSIX 打包验证；AC-27 至 AC-34 自动化通过，AC-35 手工待验
- 2026-12-27 合并到 `main`（`e0d5af6`）并完成评审修复（`6ce6d3c`，严格路径/发行版校验、核心列表解码解析、pending guard/失败提示、Remote-WSL 前置、AC-27 排版规范化）；206 个测试全部通过，AC-27 至 AC-34 自动化通过，AC-35 保持手工待验；`.vscodeignore` 排除 `RequirementDocument.md`（`01d07f5`）
- 2026-12-27 v0.2.3 新窗口自动打开 WSL 与 OpenCode 终端（`docs/specs/v023-new-window-terminal.md` AC-58/AC-59/AC-60）：新窗口动作写入并清理 `pendingTerminalOpen`，激活时消费记录并创建参数数组终端
