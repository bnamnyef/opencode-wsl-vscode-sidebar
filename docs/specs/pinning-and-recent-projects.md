---
id: pinning-and-recent-projects
title: 项目/会话置顶与最近 6 个项目
status: done
created: 2026-12-28
updated: 2026-12-28
owner: lobmag
---

# 项目/会话置顶与最近 6 个项目

## 背景与目标

用户可以将任意合格项目与合格根会话置顶/取消置顶，状态持久化到独立 `globalState` 键 `opencodeProjects.pins`。置顶项目在所属分区内排在非置顶项目之前、显示置顶标记、始终可见且不占最近 6 个项目名额；置顶会话排在项目内非置顶会话之前、不占折叠 3 条与展开 10 条配额，`… N more` 只统计被截断的非置顶会话。失效置顶项安全隐藏，并在 `live` 且未截断快照下逐项显示清理行与 `×` 按钮。本规格覆盖需求 2.5 与约束，编号为 AC-42 至 AC-51 与手工验收 AC-53。

## 非目标

- 不实现仓库级或工作区级置顶，不读写 TUI 插件偏好。
- 不改变项目 `time.updated` 与会话 `time.updated` 的原始值来完成置顶排序。
- 不引入“当前会话自动置顶”，不因置顶改变 current/transient 自动展开语义。
- 不实现终端会话检测与项目高亮（属 v0.4.0），不实现启动失败自动恢复（属 v0.5.0）。
- 不在每次 render 或 live 刷新时自动静默 prune 失效置顶；不新增运行时依赖或 shell 拼接。
- 不修改旧 `opencodeProjects.prefs` 形状，不修改既有 6 命令 ID、2 设置与视图 ID。

## 术语

| 术语 | 定义 | 备注 |
| --- | --- | --- |
| pins | `globalState` 键 `opencodeProjects.pins` 的 `{ version: 1, projects: string[], sessions: string[] }` | 项目键为 canonical，会话键为会话 ID |
| 合格项目 | 至少有一条合格根会话且 canonical 可分类的项目 | 见 `dual-tree-sidebar` 与 `model.ts` |
| 合格根会话 | `parentID` 不存在、未归档且所属项目 canonical 不是 `/` 或空的根会话 | 子会话、归档会话与 global 会话不合格 |
| 用户置顶项目 | canonical 出现在 pins.projects 且存在于当前快照合格项目集合中的项目 | 失效项不显示为项目行 |
| 当前项目 | 本窗口最后一次从侧栏启动的会话所在项目 | 由 `lastSessionID` 与快照推导 |
| 失效置顶项 | pins 中存在但当前快照合格集合中不存在的项目 canonical 或会话 ID | 仅在 `live` 且 `snapshot.truncated === false` 时输出清理行 |
| 非置顶会话配额 | 折叠 3 条与展开 10 条的展示配额，仅计非置顶会话 | 置顶会话全部显示且不占额 |

## 用户故事

- 作为有多个 Windows 与 WSL 项目的用户，我希望置顶常用项目，使其始终显示在所属分区顶部且不占最近 6 个项目名额。
- 作为项目内会话较多的用户，我希望置顶关键会话，使其不因折叠 3 条或展开 10 条配额被截断。
- 作为经常开关 VS Code 窗口的用户，我希望置顶状态持久化并在重建控制器、新窗口与重载后保持。
- 作为删除项目或归档会话的用户，我希望失效置顶被安全隐藏并可通过逐项 `×` 清理，而不是自动静默丢失。
- 作为维护者，我希望 pins 解析对缺失、损坏、重复、非法与超大输入安全去重与截断，不抛出错误。

## 验收标准

- [x] **AC-42**：Given 合格项目 P（canonical key），When 用户置顶/取消置顶，Then 置顶集合持久化到独立 `globalState` 键 `opencodeProjects.pins` 的 `projects` 含/移除 canonical key，schema 为 `{ version: 1, projects: string[], sessions: string[] }`；重建控制器/新窗口/重启后保持；行 `pinned=true` 且显示置顶标记；旧 `opencodeProjects.prefs` 不被修改。
- [x] **AC-43**：Given 同一分区内项目含用户置顶项目与当前项目，When 构建项目顺序，Then 顺序为用户置顶项目中当前项目（若已置顶）第一、其余置顶按项目 `updated` 倒序且同值 canonical 升序 → 当前项目（若未置顶）→ 其余非置顶非当前按 `updated` 倒序、同值 canonical 升序；置顶行显示 `Pinned`；置顶不改变项目分区；无 pins/current 时旧排序兼容。
- [x] **AC-44**：Given Windows 分区含 1 个用户置顶项目 P、未置顶当前项目 C 与 8 个其余非置顶非当前项目 R，WSL 分区另有独立项目，且 `showAll=false`，When 构建两区可见项目，Then 每区可见为该区全部用户置顶 + 该区当前项目（若存在且未置顶）+ 该区其余非置顶非当前按 `updated` 倒序（同值 canonical 升序）最多 6 个；该例 Windows 可见 P+C+6R=8、分区总 10、hidden=2；`showAll=true` 两区显示全部合格项目，切回 `showAll=false` 恢复；`hiddenProjects` 为两区之和；项目总数/可见/hidden 按表驱动用例覆盖 0/1/6/7/8 及两区独立配额。
- [x] **AC-45**：Given 合格根会话 S1 属于项目 P，When 用户置顶/取消置顶 S1，Then 独立 pins 的 `sessions` 保存/移除 S1 ID，重建/重开窗口保持，`pinned=true`；归档会话、子会话、global `/` 会话、非快照 ID 即使出现在旧 pins 也不得显示为置顶/项目行；会话键按 ID 而非 projectID。
- [x] **AC-46**：Given 项目内同时有置顶与非置顶会话，When 构建顺序与 QuickPick 行，Then 项目树与项目 QuickPick 先输出全部置顶会话按 `time.updated` 倒序（同值 id 升序）再输出全部非置顶会话同排序，置顶会话带置顶标记；全局 QuickPick 保持 `time.updated` 倒序不因置顶重排；会话置顶不改变项目 `updated`、项目排序、项目置顶或当前项目，不产生当前会话自动置顶。
- [x] **AC-47**：Given 项目有 2 个置顶会话与 12 个非置顶会话，When 折叠，Then 显示 2 个置顶 + 最新 3 个非置顶，`… 9 more`；When 展开，Then 显示 2 个置顶 + 最新 10 个非置顶，`… 2 more`；无置顶时旧 3/10 行为保持；`hidden` 与 `… N more` 只统计被截断非置顶会话。
- [x] **AC-48**：Given 项目/会话行与扩展清单，When 用户悬停或右键执行置顶/取消置顶，Then 操作不触发展开/折叠、不调用 `openSession`、不创建终端、不写 `lastSessionID`、不改 `showAll`；仅合格项目/合格根会话可修改 pins；`view/item/context` 同时有 `inline` 与右键分组，contextValue 为 `opencode.project`/`opencode.project.pinned`/`opencode.session`/`opencode.session.pinned` 并命中对应 pin/unpin 命令；已置顶行提供 `×`（`$(close)`）取消置顶入口；静态 manifest 测试覆盖 pinned/unpinned 两类上下文。
- [x] **AC-49**：Given `opencodeProjects.pins` 含当前快照不存在的项目 key 或会话 ID，When 构建视图与刷新，Then 失效对象不作为项目/会话行出现在任一项目分区、不占最近 6 或会话配额或 footer 隐藏计数；在 `status === "live"` 且 `snapshot.truncated === false` 时为每个失效项输出独立清理行 `stalePin:project:&lt;key&gt;` 或 `stalePin:session:&lt;id&gt;`，每行提供 `×` 命令 `opencodeProjects.removePinnedItem` 删除对应单项，可另提供全部清理入口；在 `loading`/`discovering`/`recovering`/`degraded`/`error` 或 `snapshot.truncated === true` 时保留存储仅安全隐藏且不输出清理行；不得在每次 render/live 自动静默 prune；仅用户点击 `×` 或任何置顶/取消置顶写入时按最新 live 非截断快照 `pruneStalePins` 并持久化；刷新后稳定不崩溃。
- [x] **AC-50**：Given 同一 canonical 对应多个 projectID、旧版无 pins key 的偏好、缺失/损坏/非数组/重复/空串/含控制字符的 pins 数据，When 解析/序列化/匹配，Then 项目置顶按 canonical 匹配、会话按会话 ID；`parsePins` 返回去重且过滤非法项的 `{ projects, sessions }` 不抛错，`serializePins` 输出 `{ version: 1, projects, sessions }`；`projects` 超过 1000 条或 `sessions` 超过 20000 条时保留前 1000/20000 条有效去重项；旧 `opencodeProjects.prefs` 读取不变，`pins` 缺失为空；不读写 TUI 插件偏好。
- [x] **AC-51**：Given `lastSessionID` 指向当前项目 C（用户未置顶 C），When 构建视图并在刷新、定时重绘、置顶/取消置顶或会话置顶后重建，Then C 仍标记 current 并按 AC-43/AC-44 显示与自动展开；用户手动折叠 C 后后续刷新/重绘不自动重新展开，直到 current 变化；会话置顶不改变 current/transient 语义。
- [x] **AC-53**（手工验收）：Given 真实 Windows VS Code，When 置顶/取消置顶项目与会话、跨 Reload/重开窗口验证持久化、每区最近 6/置顶不占额、会话置顶不占 3/10 与 `… N more`、归档/删除会话或移除项目后失效隐藏与逐项 `×` 删除、离线/降级不清理、旧偏好升级后展开状态保持，Then 排序/标记/配额/清理/持久化符合 AC-42..AC-51，置顶与 `×` 不触发展开或会话终端，UI 菜单 hover/右键均可见可用。

## 边界与错误

- `parsePins` 对非对象、数组、`projects`/`sessions` 非数组、缺失字段返回空集合；逐项只保留非空字符串且不含 C0/C1 控制字符、U+2028/U+2029、BiDi 或零宽字符的项，去重保留首次出现顺序；`projects` 最多保留前 1000 条有效去重项，`sessions` 最多保留前 20000 条有效去重项；不抛出异常。
- `serializePins` 通过 `parsePins` 清洗后输出 `{ version: 1, projects, sessions }`；旧 `opencodeProjects.prefs` 解析与序列化形状不变，`pins` 缺失视为空集合。
- pins 匹配项目按 canonical 路径、会话按会话 ID；同一 canonical 对应多个 projectID 时共享同一置顶状态；子会话、归档会话、global `/` 会话与非快照会话即使出现在 pins 中也不得作为置顶会话或项目行显示。
- 项目排序与最近 6 配额按 AC-43/AC-44：每区可见为全部用户置顶 + 该区当前项目（若未置顶）+ 其余非置顶非当前中按 `updated` 倒序（同值 canonical 升序）最多 `limits.projects`（默认 6）个；`showAll=true` 显示两区全部合格项目；`hiddenProjects` 为两区隐藏之和；`totalProjects` 为两区合格项目总数。
- 会话排序与配额按 AC-46/AC-47：项目树与项目 QuickPick 先全部置顶会话（`time.updated` 倒序、同值 id 升序）再全部非置顶会话同排序；折叠配额为 3 条非置顶会话，展开配额为 10 条非置顶会话；`hidden` 与 `… N more` 只统计被截断非置顶会话；全局 QuickPick 保持 `time.updated` 倒序（同值 projectKey、id 升序），不因置顶重排。
- AC-47 折叠态呈现约定：模型在项目折叠时按非置顶配额 limit=3 计算可见会话与 `hidden`（2 个置顶会话 + 12 个非置顶会话时折叠模型可见 2 个置顶 + 最新 3 个非置顶、`hidden=9`，展开模型可见 2 个置顶 + 最新 10 个非置顶、`hidden=2`），`… N more` 文案由模型 `hidden` 计数提供；原生 TreeView 折叠项目节点沿用既有基线行为不加载/渲染子节点（`children=[]`），展开时渲染置顶会话、非置顶会话与 `… N more` 子行；不伪造不可见的折叠子节点。
- 失效置顶项仅在 `status === "live"` 且 `snapshot.truncated === false` 时输出逐项清理行，行 id 为 `stalePin:project:` 加项目 canonical 或 `stalePin:session:` 加会话 ID，`contextValue = "opencode.stalePin"`，内联与右键菜单命中 `opencodeProjects.removePinnedItem` 且图标为 `$(close)`；在 `loading`、`discovering`、`recovering`、`degraded`、`error` 或截断快照下保留存储且不输出清理行。
- 不得在每次 render 或 live 快照时自动静默 prune；仅用户点击 `×` 或执行任意置顶/取消置顶写入时，按最新 `live` 且未截断快照执行 `pruneStalePins` 并持久化；快照缺失、非 `live` 或截断时写入只应用本次操作而不 prune。
- 置顶/取消置顶/移除失效项命令仅接受合格项目 canonical 或合格根会话 ID 修改 pins；命令不触发展开/折叠、不调用 `openSession`、不创建终端、不写 `lastSessionID`、不改 `showAll`；参数支持 `TreeNode.row`、row 对象或字符串并校验类型；无效参数与不合格对象不修改 pins。`removePinnedItem` 可在非 `live` 或截断快照下仅移除对应项而不 prune 其他项。
- 当前项目按 AC-51：`lastSessionID` 指向的项目若未置顶仍标记 current、按排序规则显示并自动展开；用户手动折叠后 transient 语义保持不变，直到 current 变化；会话置顶不改变 current 或 transient。

## 接口与数据

- `src/core/pins.ts`：`PINS_STORAGE_KEY = "opencodeProjects.pins"`、`PINS_VERSION = 1`、`MAX_PINNED_PROJECTS = 1000`、`MAX_PINNED_SESSIONS = 20000`；类型 `Pins = { projects: string[]; sessions: string[] }`、`SerializedPins = { version: 1; projects: string[]; sessions: string[] }`、`StalePins`；纯函数 `parsePins`、`serializePins`、`setProjectPinned`、`setSessionPinned`、`toggleProjectPinned`、`toggleSessionPinned`、`findStalePins`、`pruneStalePins`。
- `src/core/model.ts`：`SidebarSession` 增加 `pinned`；`SidebarGroup` 增加 `pinned`、`current`、`section`；`buildSidebarModel` 接受 `pins` 输入并按 AC-43/AC-44/AC-46/AC-47 排序与配额；`currentKey` 与 transient 语义保持。
- `src/core/presenter.ts`：`TreeViewInput` 增加 `pins`；项目/会话行增加 `pinned`；项目行 `contextValue` 为 `opencode.project` 或 `opencode.project.pinned`，会话行为 `opencode.session` 或 `opencode.session.pinned`；`StalePinTreeRow` id 为 `stalePin:project:<canonical>` 或 `stalePin:session:<id>`、`contextValue = "opencode.stalePin"`；`QuickPickRow` 增加 `pinned`，项目 QuickPick 置顶优先，全局 QuickPick 保持 updated 倒序；逐项清理行仅在 `status === "live"` 且 `snapshot.truncated === false` 时输出。
- `src/vscode/tree.ts`：从注入的 pins 存储读取 `opencodeProjects.pins`（缺失为空，不修改/不 prune），传入 `buildTreeView`；渲染 section/placeholder/stale 行；新增 `createPinsStore(globalState)` 薄适配读写 `globalState` 的 `opencodeProjects.pins`。
- `src/vscode/commands.ts`：注册 `opencodeProjects.pinProject`、`opencodeProjects.unpinProject`、`opencodeProjects.pinSession`、`opencodeProjects.unpinSession`、`opencodeProjects.removePinnedItem`；安全提取 `TreeNode.row`/row/字符串参数并校验；仅合格对象修改 pins；写入时在最新 `live` 且未截断快照下 `pruneStalePins` 后调用 `pins.write`（`serializePins` 持久化）并 `tree.render()`；不调用 `openSession`、不写 `lastSessionID`、不改变展开或 `showAll`。
- `src/vscode/pickers.ts`：`pickGlobalSession`/`pickProjectSession` 接收 pins 并传入 presenter；QuickPick 稳定字段不变，置顶标记通过现有 `description` 字段显示。
- `src/vscode/extension.ts`：创建 `createPinsStore(context.globalState)` 并注入 tree 与 commands；不创建第二个协调器或 SSE；不自动 prune pins。
- `package.json`：版本 `0.3.0`；新增 5 个置顶/清理命令（`$(pin)` / `$(close)` 图标）与 `view/item/context` inline 及右键条目：`pinProject` 命中 `opencode.project`、`unpinProject` 命中 `opencode.project.pinned`、`pinSession` 命中 `opencode.session`、`unpinSession` 命中 `opencode.session.pinned`、`removePinnedItem` 命中 `opencode.stalePin`；打开动作既有 `when` 正则保持 `^opencode\.(project|session)(\.pinned)?$`；全部新命令在 `commandPalette` 中 `when: "false"`。
- 持久化：`opencodeProjects.pins` 保存 `{ version: 1, projects: string[], sessions: string[] }`；`opencodeProjects.prefs` 保持 `{ expanded, showAll }`；`workspaceState.lastSessionID` 仅由 `recordOpened` 写入；不读写 TUI 插件偏好。

## 可观测性

- 置顶项目与会话行显示本地化 `Pinned` 标记；项目/会话行 tooltip 标注置顶状态；失效置顶行标签与 tooltip 同时提供中英文资源。
- 置顶/取消/清理操作成功不弹通知，仅持久化并重绘；无效参数提示本地化 `OpenCode: invalid project.`、`OpenCode: invalid session.` 或 `OpenCode: invalid pin.`。
- 测试覆盖 pins 解析/序列化/上限/去重/非法项、排序/配额/hidden 计数、QuickPick 置顶排序、失效行与 prune 触发、清单菜单精确 contextValue、旧偏好兼容与静态架构；真实窗口行为由 AC-53 手工验收。
- 不记录服务密码、Authorization 值或原始 `service.json`。

## 开放问题

- AC-53 已通过真实 Windows VS Code 界面操作与隔离 mock 服务的 computer use 自动化测试验证（见实现与验证记录及 `tools/ui-remaining/`）；离线/降级不清理与 stale 行右键菜单由隔离 harness 在真实 VS Code 中覆盖，本规格状态更新为 `done`。
- 逐项 `×` 在 `live` 且未截断快照下按 AC-49 同时执行 `pruneStalePins`，因此一次点击会清理所有当前快照下的失效项；非 `live` 或截断快照不显示清理行，仅保留存储。
- 可选的全部清理入口 `opencodeProjects.clearStalePins` 未实现；用户可通过逐项 `×` 删除失效项。

## 实现与验证记录

- 2026-12-28 初始 draft，冻结 AC-42 至 AC-51 与 AC-53（commit `8e60e9a`）。
- Red（pins）：新增 `test/core/pins.test.ts` 后运行 `npm run check`，`tsc --noEmit` 报 `TS2307: Cannot find module '../../src/core/pins.ts'`，退出码 2。
- Green（pins）：实现 `src/core/pins.ts`（常量、`parsePins`/`serializePins`、置顶 set/toggle、`findStalePins`/`pruneStalePins`）后 `npm run check` 通过（233 个测试）。
- Red（排序/配额/presenter）：更新 `model.test.ts`/`presenter.test.ts` 后 `npm run check` 报 `TS2305`（缺少 `projectSectionForPath`）、`TS2339`（`sections`/`current`/`pinned` 字段缺失）、`TS2353`（`pins` 输入缺失）与行类型不可赋值，退出码 2。Green 后新增当前项目不占 6 配额（8 项目可见 7/hidden 1）、AC-44 表驱动 0/1/6/7/8、两区独立配额、2 置顶 + 12 非置顶折叠/展开与 QuickPick 排序/标记/失效行断言通过。
- Red（适配/清单）：更新 `manifest.test.ts` 后 `node --test test/core/manifest.test.ts` 5 项失败（版本非 0.3.0、缺少 5 个置顶/清理命令与精确 contextValue 菜单、NLS/l10n 新键缺失、pins 注入/树/命令静态断言失败）。
- Green（适配/清单）：实现 `createPinsStore(globalState)` 注入 tree 与 commands、commands 置顶/清理参数提取与写入时 `pruneStalePins` 持久化、pickers 置顶标记、l10n/NLS 中英文资源、`package.json`/`package-lock.json` 版本 `0.3.0`、`view/item/context` inline 与右键菜单及全部新命令 `commandPalette when:false`；`npm run check` 通过（249/249）。
- 验证（2026-12-28）：`python3 "$HOME/.config/opencode/skills/doc-tdd/scripts/check.py" --git --language` 输出 7 spec(s), 0 error(s), 0 warning(s)；`npm run bundle` 生成 `dist/extension.js` 163.8kb；`npm run package` 生成 `release/opencode-wsl-vscode-sidebar.vsix`（12 个条目，56.45 KB），仅含清单、LICENSE、README、`package.json`、`package.nls*.json`、`dist/extension.js`、`l10n/bundle.l10n*.json` 与 `media/opencode.svg`，不含 `src/`、`test/`、`docs/`、`.swarm/`、`.worktrees/`、sourcemap、`node_modules/` 或 `RequirementDocument.md`。
- AC-42 至 AC-51 已由自动化测试与静态断言覆盖；AC-53 需真实 Windows VS Code 手工验收，保持未勾选，本规格状态保持 `active`。
- 2026-12-28 P3 收敛补丁（基于 B 底稿吸收互审意见）：新增纯逻辑 `src/core/pin-commands.ts` 承载参数提取（TreeNode/row/字符串、严格 `row.kind` 校验、stale 目标 kind+标识形式）、合格性判断、no-op 与 `live` 非截断 prune 写入决策；`commands.ts` 改为薄适配，置顶/清理不触发展开、不调用 `openSession`、不写 `lastSessionID`、不改 `showAll`。新增 `test/core/pin-commands.test.ts` 表驱动覆盖 TreeNode/直接行/裸字符串/错误 kind/缺失字段、合格与不合格项目/会话（invalid canonical、archived、child、global `/`、非快照/非法 session ID）、no-op 不 persist 不 prune、各状态及截断快照 prune 门控与无副作用。`src/core/pins.ts` 的无变化/无效/上限 set/toggle 返回规范化 pins（干净输入保持引用），并补 dirty 输入回归测试。吸收独立 `src/vscode/pins-store.ts`（读写 try/catch、缺失/损坏返回空、不自动 prune）与 `test/core/pins-store.test.ts` fake Memento 测试；`tree.ts` render 只读、`extension.ts` 注入 store。补齐 section 标签 `Windows`/`WSL` 本地化键与入口、非数组 pins 模型防御与 `recovering` running-flags/AC-47 折叠态断言。AC-47 折叠态约定与 AC-49 反引号实体格式已同步。
- 2026-12-28 最终验证（263 个测试）：`npm run check` 通过（263 tests / 263 pass / 0 fail）；`check.py --git --language` 输出 7 spec(s), 0 error(s), 0 warning(s)；`npm run bundle` 生成 `dist/extension.js` 166.8kb；`npm run package` 生成 `release/opencode-wsl-vscode-sidebar.vsix`（12 files，57.25 KB），条目仍仅含清单、LICENSE、README、`package.json`、`package.nls*.json`、`dist/extension.js`、`l10n/bundle.l10n*.json` 与 `media/opencode.svg`，不含 `src/`、`test/`、`docs/`、`.swarm/`、`.worktrees/`、sourcemap、`node_modules/` 或 `RequirementDocument.md`；AC-53 保持手工未勾选，规格保持 `active`。
- 2026-12-28 computer use 自动化验收（真实 Windows VS Code 1.143 + Remote-WSL，Windows 本地扩展宿主安装 `0.3.0` VSIX；截图保存于 `C:\Users\admin\AppData\Local\Temp\opencode-030-*.png`，`state.vscdb` 为 `C:\Users\admin\AppData\Roaming\Code\User\globalStorage\state.vscdb`）：
  - 项目置顶/取消置顶：悬停 Windows 项目 `Sticky_Fiber_v241113` 点击内联 `$(pin)`，行移动到 Windows 分区顶部并显示 `已置顶`，`opencodeProjects.pins = { version: 1, projects: ["/mnt/d/Research_BaiRN/MD_Fiber/Sticky_Fiber_v241113"], sessions: [] }`，Windows 分区可见从 6 个项目变为置顶项目 + 6 个其余项目（置顶不占最近 6 名额），旧 `prefs` 不变；整窗重载后置顶行仍在顶部且持久化保持；右键菜单显示“在当前窗口终端中打开目标”“在新窗口中连接目标”“取消置顶项目”，点击“取消置顶项目”后 pins 项目清空、行恢复原顺序。
  - 会话置顶/取消置顶：悬停 WSL 项目 `bmg-remote-access` 下会话 `03 节点状态` 点击内联 `$(pin)`，行保持在该项目会话区首位并显示 `已置顶`，pins `sessions` 记录会话 ID `ses_dd8351458ffekfJKqBiwgl74bn`；整窗重载后置顶仍保持，内联 `$(close)` 取消后 pins 清空；右键菜单显示“取消置顶会话”并可取消。在 13 条根会话的项目 `opencode-wsl-vscode-sidebar` 展开态（10 条非置顶 + “…… 还有 3 个”）逐条置顶会话：置顶会话移动到项目会话置顶块顶部并显示 `已置顶`，非置顶仍显示 10 条，隐藏计数随置顶移出非置顶集合依次从 3 变为 2、1，验证置顶不占 10 条配额且 `… N more` 只统计非置顶截断。
  - 失效置顶清理：关闭窗口后备份 `state.vscdb`，向扩展 globalState 的 `opencodeProjects.pins` 注入不存在的项目 canonical 与会话 ID，重新打开同一 WSL 工作区后侧栏在 WSL 分区之后、footer 之前显示两条独立失效行 `失效的置顶项目 /mnt/d/__opencode_stale_test__` 与 `失效的置顶会话 ses_stale000000000000000000A`，加载与渲染未自动 prune（数据库仍保留两项）；悬停首条显示内联 `$(close)` 与 tooltip“移除失效置顶”，点击后两条失效行消失且数据库 pins 变为 `{ version: 1, projects: [], sessions: [] }`，旧 `prefs` 不变。
  - 清理与未直接观测：测试结束后展开列表恢复为原始 6 项 `expanded`、`showAll=false`、pins 为空数组；未停止或重启用户 OpenCode 服务，离线/降级状态下不清理与不输出失效行未在真实界面执行（由 `model`/`presenter`/`pin-commands` 自动化测试覆盖）；失效行右键菜单未单独点击（内联 `×` 已验证）；会话折叠态下基线不渲染子节点，3 条折叠配额由自动化测试覆盖。AC-53 保持 `- [ ]`。

## 变更记录

- 2026-12-28 补充 computer use 自动化测试 harness（`tools/ui-remaining/`，隔离 VS Code profile + mock OpenCode 服务 + CDP 断言，commit `f510ddb`、`c932105`、`6af5a2d`、`632a9cb`，合并 `a6525fd`）：真实隔离 VS Code 中验证注入 stale pins 后 live 显示两条失效行且 DB 不自动清理；停止 mock 服务进入 offline/degraded 时失效行隐藏且 DB pins 保留；重启 mock 服务并点击离线行重试后失效行恢复；右键 stale 项目行后原生菜单 `{DOWN}{ENTER}` 选择“移除失效置顶/Remove Stale Pin”，DB pins 清空且失效行消失。主工作区 `node tools/ui-remaining/run.mjs` 输出 `PASS 4/4`，evidence 位于 `/tmp/opencode/ui-remaining/evidence/`；AC-53 勾选，规格状态更新为 `done`。
- 2026-12-28 初始版本，冻结 AC-42 至 AC-51 与 AC-53（status=draft，commit `8e60e9a`）
- 2026-12-28 实现 pins 核心、模型排序/配额、presenter 置顶/失效行/QuickPick、tree/commands/pickers/extension/l10n/清单接线与 0.3.0 版本；`npm run check` 249/249、`check.py` 0/0、bundle 与 VSIX 通过；status 改为 `active`，AC-42 至 AC-51 勾选，AC-53 保持手工待验
- 2026-12-28 P3 收敛补丁：抽出 `pin-commands.ts` 纯逻辑与行为测试（`285d4d3`）、抽取容错 `pins-store.ts` 与 fake Memento 测试（`9ae2b6e`）、补 section 本地化与边界断言（`418abc9`）；修正 AC-49 实体格式与 AC-47 折叠约定；263 个测试、check.py 0/0、bundle 166.8kb 与 VSIX 12 条目 57.25 KB 通过，AC-53 保持手工待验
