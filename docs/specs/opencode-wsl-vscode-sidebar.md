---
id: opencode-wsl-vscode-sidebar
title: OpenCode WSL Sidebar 扩展
status: active
created: 2026-12-25
updated: 2026-12-28
owner: lobmag
---

# OpenCode WSL Sidebar 扩展

## 背景与目标

在 Windows 侧 VS Code 中提供一个原生侧栏，展示 WSL 内 OpenCode 后台服务的项目与会话，并在点击会话时只打开一个新的 VS Code 集成终端进入该会话。完整设计见项目根目录 `PLAN.md`。

## 非目标

- 不展示会话内容，不提供 webview、发消息、审批、会话增删改。
- 不推断终端 TUI 内部的会话切换，不做工作区到 WSL 的路径映射。
- 不安装 WSL 或 OpenCode，不修改系统或 WSL 配置；不在后台循环自动启动或重启服务；仅在受信任且非虚拟工作区的首次激活与用户手动刷新/重试时按需启动已安装的 WSL 发行版与 OpenCode 后台服务；不重启或终止健康运行的已有服务；不发布 Marketplace。

## 术语

| 术语 | 定义 | 备注 |
| --- | --- | --- |
| 合格项目 | 至少有一条合格根会话的项目 | 不含 global `/` 和零会话项目；按 canonical 分类进入 Windows 或 WSL 分区 |
| 合格根会话 | `parentID` 不存在、未归档、且所属项目 canonical 不是 `/` 或空的会话 | 子会话和归档会话被排除 |
| 当前项目 | 本窗口最后一次从侧栏启动的会话所在项目 | 按工作区保存 `lastSessionID` 后推导；不占最近 6 配额 |
| Windows 分区 / WSL 分区 | 侧栏中固定存在的上下两个分区 | 顺序固定为 `section:windows` 后 `section:wsl`，共享同一快照与刷新 |
| 用户置顶项目 / 置顶会话 | canonical 或会话 ID 保存在 `opencodeProjects.pins` 且当前快照中合格的项 | 不占最近 6 与 3/10 配额；见 `pinning-and-recent-projects` 规格 |
| 一活动终端策略 | 每个会话最多一个由扩展创建的存活终端，重复点击聚焦已有终端 | S1 未证明双 TUI 安全时的备用策略 |

## 用户故事

作为在 Windows 上使用 VS Code、在 WSL 中运行 OpenCode 的用户，我希望在原生侧栏看到全部项目和最近会话，并点击会话直接进入终端，以便不离开编辑器就能继续工作。作为用户，我还希望在启动前发现会话已不存在或服务离线，避免误建空会话。

## 验收标准

- [x] **AC-1**：Given 服务返回跨多页的根会话，When 扩展加载快照，Then 合并所有页、按 id 去重、排除子会话/归档会话/`/` 项目和空 key，并按项目 canonical 分组；“Show all” 的项目数为全部合格项目数。
- [x] **AC-2**：Given 已分组合格项目的快照，When 默认展示 `showAll=false`，Then Windows 与 WSL 两区各自显示全部用户置顶项目、当前项目与其余项目中按更新时间最新的至多 6 个非置顶非当前项目；项目折叠时显示全部置顶会话与至多 3 条非置顶会话，展开时显示全部置顶会话与至多 10 条非置顶会话；存在隐藏非置顶会话时给出隐藏条数；置顶与当前不占 6 名额，置顶会话不占 3/10 配额；项目排序按 AC-43、会话排序按 AC-46、footer 按 AC-39。
- [x] **AC-3**：Given 存在 `lastSessionID` 且对应项目仍在快照中，When 构建视图，Then 该项目在所属分区标记为当前项目并自动展开；当前项目同时被用户置顶时排在置顶块首位，否则排在全部用户置顶项目之后、其余项目之前；用户手动折叠当前项目后，后续刷新不重新展开，直到当前项目变化（保留既有 transient 语义）。
- [x] **AC-4**：Given 服务响应 JSON，When 归一化为领域对象，Then `/api/project` 的裸数组、缺失的 `name`、缺失的 `title`、运行中 ID 集合中的子会话与不存在的 ID 都按规则处理：不崩溃、名称回退为 canonical 的 basename、空标题回退为 `(untitled)`、`runningIDs` 只包含快照中的根会话。
- [x] **AC-5**：Given 事件流字节按任意分块到达，When SSE 解析器处理，Then 注释/心跳行被忽略、多行 `data:` 合并、空行触发一帧、CRLF 与 LF 均可解析，单个 JSON 帧输出事件对象。
- [x] **AC-6**：Given 服务 URL 与 Basic 凭据，When 客户端列会话、项目与活动会话，Then 请求携带 Basic 头、会话请求携带 `parentID=null`/`archived=false`/`order=desc` 并跟随 `cursor.next` 翻页，活动会话来自 `/api/session/active`；单条会话查询返回是否存在。
- [x] **AC-7**：Given 最近启动的会话 ID，When 执行共享 `openSession` 用例，Then 校验 ID 格式与去抖，先查会话是否存在；ID 非法返回 `invalid`，会话缺失返回 `missing` 并触发刷新，服务离线返回 `offline`，成功创建并显示终端后返回 `opened` 且才调用 `recordOpened`。
- [x] **AC-8**：Given 发行版、会话目录与 `opencode` 绝对路径，When 构造终端启动规格，Then 参数以数组形式给出 `wsl.exe [-d distro] --cd 会话目录路径 --exec opencode 可执行路径 --session 会话 ID`，标题去除控制字符并截断；缺省发行版时不带 `-d`。
- [x] **AC-9**：Given 协调器已连接事件流，When 收到相关事件，Then 500 ms 去抖后执行一次单飞刷新；刷新期间的新事件只置脏并在当前刷新完成后补一次；只有最新请求代号的快照可以提交；旧快照在失败时保留并进入离线/降级状态。
- [x] **AC-10**：Given 事件流断开或超过看门狗时间没有数据，When 协调器检测到，Then 按指数退避（上限 30 秒、带抖动）重新发现凭据并重连，连接恢复后全量对账；401/连接失败时强制重新发现。
- [x] **AC-11**：Given 组合根与 VS Code 适配层，When 运行类型检查与打包，Then `src/core` 中不存在对 `vscode` 的导入（包括 v0.2.0 的 `paths.ts`/`directory-actions.ts` 与 v0.3.0 的 `pins.ts`），扩展清单保留 `extensionKind: ["ui"]`、视图 ID `opencodeProjects.projects`、既有 6 命令与 2 设置，并声明新增 7 命令与行菜单，esbuild 产出单个 `dist/extension.js`，`vsce package` 产出 VSIX。
- [ ] **AC-12**：Given 真实 Windows VS Code 与 WSL 服务，When 用户安装并重载扩展，Then 侧栏显示项目/会话/运行状态，点击会话打开一个进入该会话的集成终端；服务不可用或会话不存在时不启动终端并给出可重试提示。

## 边界与错误处理

- 会话 ID 必须匹配 `^ses_[A-Za-z0-9_-]+$`；不存在或服务离线时不启动终端。
- 客户端过滤与 API 查询共同排除归档、子会话和 global 项目。
- 翻页有安全上限（默认 10000 条）；超过上限时保留已取数据并显示截断提示。
- 密码仅保存在 `wsl.ts` 的发现缓存/内存中，不写日志、设置或状态。
- 打开终端后写 `lastSessionID`；关闭终端不改变当前项目。
- 路径分类与悬停快捷动作遵循 `docs/specs/target-path-actions.md` 的 AC-27 至 AC-35：`/mnt/<单个 ASCII 字母>(/...)?` 与原生盘符路径归 Windows；绝对 POSIX、`~`、`~/...`、`/mnt/wsl*`、`/mnt/cc`、`/mnt/foo` 归 WSL；空、全空白、相对、任意 `..` 路径段、`~user`、UNC、盘符相对、C0/C1/U+2028/U+2029/BiDi/零宽字符判为 invalid 并拒绝且不打开任何目标。
- 打开动作在运行期检查工作区信任与虚拟工作区：未受信任返回 `untrusted`，虚拟工作区返回 `virtual-workspace`，两者在任何终端、`openFolder` 或 `wsl.exe` 副作用之前提示并停止；`vscode-remote` 窗口不判虚拟，`untitled` workspaceFile 与 `vscode-vfs`、`memfs` 等 scheme 判虚拟，形状异常保守判虚拟。
- WSL 目标动作只读解析目标发行版（配置值优先，否则默认 `*` 或唯一发行版；空列表、多发行版无默认、配置不存在或列表失败返回 `distro-unavailable`）；Remote-WSL 未安装返回 `remote-wsl-missing`；`~` 在目标发行版内用静态脚本与位置参数展开，失败返回 `tilde-failed` 且零打开调用；`openFolder` 拒绝或抛出返回 `failed` 并清除 pending 记录；警告包含失败类别且不泄露 stderr。
- 当前窗口未连接目标发行版时，WSL 当前窗口动作调用 `openFolder(..., { forceReuseWindow: true })` 并向 `globalState` 键 `opencodeProjects.pendingDirectoryOpen` 写入单条 `{ version: 1, authority, path, createdAt }` 记录（TTL 30000 ms，单条覆盖旧值）；窗口在 30000 ms 内以同一 authority 激活且路径精确匹配时调用远端终端打开并清除，过期、不匹配、无效或打开失败一律清除且不打开。
- 双树侧栏遵循 `docs/specs/dual-tree-sidebar.md` 的 AC-36 至 AC-41：单视图 `opencodeProjects.projects` 内有快照时根行固定先 `section:windows` 后 `section:wsl`，空区显示 `No Windows projects` / `No WSL projects` 占位；无快照 `loading`/`discovering`/`recovering` 仅设置 `TreeView.message` 且 `rows=[]`，首次 `error` 仅显示 `status:error` 重试行；全局 footer 位于两区之后且仅当两区合格项目总数大于 `limits.projects` 时显示。
- 置顶与最近 6 遵循 `docs/specs/pinning-and-recent-projects.md` 的 AC-42 至 AC-51 与 AC-53：pins 独立存于 `globalState` 键 `opencodeProjects.pins` 的 `{ version: 1, projects: string[], sessions: string[] }`；项目按 canonical 匹配、会话按 ID 匹配；每区可见为全部置顶 + 当前 + 至多 6 个其余非置顶非当前项目；置顶与当前不占 6 名额；会话置顶不占 3/10 配额；失效置顶项在 `live` 且未截断快照下逐项显示 `stalePin:project:<key>` / `stalePin:session:<id>` 清理行与 `×`，其他状态安全隐藏且不静默 prune；旧 `opencodeProjects.prefs` 形状保持不变。

## 接口与数据

- OpenCode 服务：`GET /api/info`、`GET /api/project`、`GET /api/session`、`GET /api/session/active`、`GET /api/session/{id}`、`GET /api/event?types=...`（重复 `types`）。
- 核心模块：`model.ts`、`prefs.ts`、`presenter.ts`、`contract.ts`、`sse.ts`、`api.ts`、`wsl.ts`、`launch.ts`、`coordinator.ts`，v0.2.0 新增的 `paths.ts`（路径分类、虚拟工作区判定、`~` 展开参数与输出解析、远程 URI 构造）与 `directory-actions.ts`（目录动作端口、目标解析、发行版解析、pending 记录纯函数与消费流程），以及 v0.3.0 新增的 `pins.ts`（`PINS_STORAGE_KEY`、`PINS_VERSION`、上限常量、`parsePins`/`serializePins`/`setProjectPinned`/`setSessionPinned`/`toggleProjectPinned`/`toggleSessionPinned`/`findStalePins`/`pruneStalePins`）；适配层：`extension.ts`、`commands.ts`、`tree.ts`、`pickers.ts`、`terminal.ts`，v0.2.0 新增的 `directory-targets.ts`（VS Code Uri/终端/openFolder/Remote-WSL/只读发行版列表/`~` 展开/pending 读写/安全警告薄适配）；v0.3.0 在 `tree.ts` 内提供 `createPinsStore(globalState)` 薄适配并由 `extension.ts` 注入 tree 与 commands。详见 `PLAN.md` 第 6 节。
- 命令：既有 6 命令 `opencodeProjects.openSession`、`opencodeProjects.openSessionPicker`、`opencodeProjects.openMoreSessions`、`opencodeProjects.refresh`、`opencodeProjects.retry`、`opencodeProjects.toggleShowAll` 保持；新增 7 命令为 `opencodeProjects.openTargetCurrentWindow`、`opencodeProjects.openTargetNewWindow`、`opencodeProjects.pinProject`、`opencodeProjects.unpinProject`、`opencodeProjects.pinSession`、`opencodeProjects.unpinSession`、`opencodeProjects.removePinnedItem`，均不在命令面板显示；打开动作在 `view/item/context` inline 与右键菜单命中 `contextValue` 正则 `^opencode\.(project|session)(\.pinned)?$`；置顶/取消置顶命令按精确 `contextValue`（`opencode.project`、`opencode.project.pinned`、`opencode.session`、`opencode.session.pinned`）命中；`opencode.stalePin` 命中 `removePinnedItem` 且图标为 `$(close)`。
- 持久化：`globalState` 键 `opencodeProjects.pendingDirectoryOpen` 保存单条 `{ version: 1, authority, path, createdAt }`，TTL 30000 ms；展开与 `showAll` 仍存于 `opencodeProjects.prefs`；v0.3.0 的 pins 存于独立键 `opencodeProjects.pins` 的 `{ version: 1, projects: string[], sessions: string[] }`（缺失视为空集合）；`workspaceState.lastSessionID` 仅由 `recordOpened` 写入，打开动作与置顶/清理动作不写该键；不读写 TUI 插件偏好。

## 可观测性

- 不记录认证信息。错误在侧栏以可重试状态行呈现，启动失败使用短提示。
- 双树分区行、空区占位、置顶标记与失效置顶行标签提供中英文 l10n 资源；置顶/清理操作仅持久化并重绘，不弹成功通知；参数无效时提示本地化安全文案且不泄露秘密。

## 开放问题

- S1 双 TUI 安全性已于 2026-12-25 用一次性测试会话验证通过，第一版采用“每次点击新开终端”；若真实 VS Code 终端出现异常，再回退到备用的一活动终端策略。
- v0.3.0 双树与置顶的真实 Windows VS Code 渲染、旧展开状态升级、Reload/新窗口持久化与逐项 `×` 体验由 AC-41、AC-53 手工验收；验收前保持 `[ ]`，AC-12 与 AC-35 仍待真实 Windows 手工验收。
- 分类为 invalid 的项目 canonical 不进入任何分区与计数；该保守行为与 v0.2.0 路径分类器一致，真实服务若出现非法 canonical 需要在手工验收中记录。

## 实现与验证记录

- 核心层（`src/core/*`）与运行层（`api/wsl/launch/coordinator`）共 164 个测试通过；`npm run typecheck` 通过；`npm run bundle` 生成 `dist/extension.js`；`npm run package` 生成 `release/opencode-wsl-vscode-sidebar.vsix`（仅含清单、README、LICENSE、`dist/extension.js`、`media/opencode.svg`）。
- AC-1 至 AC-11 已由自动化测试、架构测试、bundle/VSIX 检查或真实服务只读冒烟覆盖。
- v0.2.0 路径分类与悬停快捷动作（`target-path-actions` AC-27 至 AC-35）已合并到 `main`（B 基线 `11098ac`，汇总者合并后吸收 A 强项并完成评审修复）：全量 206 个测试通过（既有 164 + 新增路径/目录动作/清单与 presenter 断言及评审修复用例 42），`npm run check`、`check.py --git --language`（0 error / 0 warning）、`npm run bundle`（单个 `dist/extension.js`）与 `npm run package`（VSIX 8 个条目，不含 `src/`、`test/`、`docs/`、`.swarm/`、`.worktrees/`、sourcemap、`node_modules/`）通过；清单保留视图 ID、既有 6 命令、2 设置、`extensionKind: ["ui"]`、`untrustedWorkspaces.supported=false`、`virtualWorkspaces=false`，新增 2 个打开动作命令与 `view/item/context` inline/右键菜单；AC-35 保持真实 Windows 手工待验，旧 AC-12 仍待手工验收。
- 验收记录（AC-12）：VSIX 在更名前已通过 Windows `code.cmd --install-extension` 安装为 `lobmag.opencode-projects@0.1.0`；真实 Windows VS Code 窗口中的重载、点击会话、当前项目自动展开、运行状态刷新和远程窗口本地终端仍需手工验收，验收通过后再勾选 AC-12 并将状态改为 done。
- S1 已用一次性测试会话验证通过（两个 TUI 同时接入同一会话、提示互相同步、关闭其中一个不影响另一个、服务 PID 不变，测试会话已删除）。
- 参考审阅采纳项：BiDi/不可见字符清洗、id/标题上限、离线不信 running、项目展开幂等、分页短页/空页终止与 cursor-only 续页、`service.json` 与 `/api/info` 的版本/pid 校验、`discover(true)` 取代旧 in-flight、SSE 以 `server.connected` 确认订阅、预检 offline 触发重新发现、`opencode` 可执行性验证、受信任工作区检查、dispose 清空凭据。

## 变更记录

- 2026-12-25 初始版本，由 PLAN.md 收敛而来
- 2026-12-25 实现核心层、运行层、VS Code 适配层并通过 164 个测试；打包 VSIX 并安装到 Windows VS Code；AC-12 待真实窗口手工验收
- 2026-12-25 项目更名为 `opencode-wsl-vscode-sidebar`（包名、显示名、产物文件名与规格文件名同步更新）
- 2026-12-26 恢复 Git 跟踪并按 doc-tdd 约定同步文档与规格格式
- 2026-12-26 v0.2.0 补充 AC-11 路径分类/目录动作/新增命令与行菜单要求，同步边界、接口与持久化记录；非目标与 AC-2/AC-3 保持不变
- 2026-12-26 v0.2.0 实现并通过 200 个测试、doc-tdd 检查、bundle 与 VSIX 打包；AC-27 至 AC-34 自动化通过，AC-35 待真实 Windows 手工验收
- 2026-12-27 合并 v0.2.0（`e0d5af6`）并完成评审修复（`6ce6d3c`，严格发行版/authority 校验、核心 WSL 列表解码解析与测试、pending 消费 guard/失败提示、Remote-WSL 前置检查、AC-27 排版规范化）；206 个测试通过，AC-35 保持手工待验；VSIX 排除本地需求文档（`01d07f5`）
- 2026-12-27 v0.2.1 中文界面本地化（`docs/specs/v021-localization.md` AC-56）：清单 `%key%` NLS 与运行时 l10n 资源、`"l10n": "./l10n"`、207 个测试通过；命令/视图/设置/持久化不变；`5b42600` 重新打包安装并在真实 Windows VS Code 重载验收中文界面与日志
- 2026-12-27 v0.2.2 修复 `… N more` / 全局 QuickPick 使用未批准 `quickPickItemTooltip` 提案字段导致 `showQuickPick` 抛错（`docs/specs/v022-more-sessions-fix.md` AC-57）：移除 `toQuickPickItems` 的 `tooltip` 字段，保留树 tooltip 本地化与 QuickPick 选择/取消语义，版本升至 `0.2.2`，209 个测试通过；合并 `00c1951`、吸收提交 `dc0a430`，真实 Windows 重载后点击 `… N more`、取消与选中会话进入终端验收通过
- 2026-12-27 v0.2.3 新窗口自动打开 WSL 与 OpenCode 终端（`docs/specs/v023-new-window-terminal.md` AC-58 至 AC-60）：新窗口动作写入/清理 `opencodeProjects.pendingTerminalOpen`，激活时消费记录并通过 `wsl.exe` 参数数组自动打开目标目录的 OpenCode 终端，版本升至 `0.2.3`，221 个测试通过；真实 Windows 新窗口动作对 WSL `/home/lobmag/projects/literature-reading` 与 Windows `/mnt/d/Project_BaiRN/WeChatArchive_v261114` 目标均自动打开 OpenCode 终端并清除 `pendingTerminalOpen`，`lastSessionID` 不变
- 2026-12-28 v0.3.0 Windows/WSL 上下双树、项目/会话置顶与最近 6（`docs/specs/dual-tree-sidebar.md` AC-36 至 AC-41、`docs/specs/pinning-and-recent-projects.md` AC-42 至 AC-51 与 AC-53）：单视图根结构固定 `section:windows` → `section:wsl`，空区占位与条件 footer；新增 `src/core/pins.ts` 与独立 `opencodeProjects.pins`；重写 AC-2/AC-3、补充 AC-11；版本升至 `0.3.0`，`npm run check` 249/249、`check.py --git --language` 0 error/0 warning、bundle 与 VSIX 12 条目通过，AC-41/AC-53 与旧 AC-12/AC-35 保持手工待验
- 2026-12-28 v0.3.0 文档同步：更新非目标、术语、边界、接口与持久化、可观测性与开放问题；旧 `opencodeProjects.prefs` 形状与旧 `prefs.test.ts` 断言保持不变
- 2026-12-28 v0.3.0 P3 收敛补丁：新增 `src/core/pin-commands.ts`（命令参数提取、合格性与写入/prune 决策纯逻辑，不导入 `vscode`）与 `src/vscode/pins-store.ts`（`opencodeProjects.pins` 读写容错薄适配，不自动 prune），将 `commands.ts` 置顶/清理收窄为薄适配并吸收严格 `row.kind` 校验；`pins.ts` 无变化分支返回规范化 pins；补 `test/core/pin-commands.test.ts`、`test/core/pins-store.test.ts` 及 section 标签 `Windows`/`WSL` 本地化；`npm run check` 263/263、`check.py --git --language` 0 error/0 warning、bundle（166.8kb）与 VSIX（12 条目，57.25 KB）通过；AC-41/AC-53 与旧 AC-12/AC-35 保持手工未勾选
