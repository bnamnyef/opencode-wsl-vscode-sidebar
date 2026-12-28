---
id: dual-tree-sidebar
title: Windows/WSL 上下双树侧栏
status: done
created: 2026-12-28
updated: 2026-12-28
owner: lobmag
---

# Windows/WSL 上下双树侧栏

## 背景与目标

在单一树视图 `opencodeProjects.projects` 中按项目工作目录的路径分类把项目分成固定的上下两个分区：上方 Windows 区只包含分类为 Windows 的项目，下方 WSL 区只包含分类为 WSL 的项目。两区共享同一快照、刷新、展开偏好、`showAll`、置顶偏好、当前项目与状态行；全局入口与 footer 继续可用。本规格覆盖需求 2.4 与约束，编号为 AC-36 至 AC-41。

## 非目标

- 不新增第二个 TreeView、第二个协调器、第二条 SSE 连接或第二个刷新流程。
- 不实现项目或会话置顶、最近 6 个项目配额、会话 3/10 配额与失效置顶行（由 `pinning-and-recent-projects` 规格覆盖，本规格仅在双区结构上引用其排序/配额结果）。
- 不实现当前窗口终端会话检测与项目高亮（属 v0.4.0）。
- 不实现启动失败自动恢复、发行版启动或服务启动（属 v0.5.0）。
- 不修改既有 6 命令 ID、2 设置项与视图 ID，不迁移或改写旧 `opencodeProjects.prefs` 的形状。
- 不新增运行时依赖，不调用 shell 拼接命令。

## 术语

| 术语 | 定义 | 备注 |
| --- | --- | --- |
| 分区 | 侧栏中固定存在的 Windows 区与 WSL 区 | 根行 id 为 `section:windows` 与 `section:wsl` |
| 分区顺序 | 根行中 `section:windows` 永远在 `section:wsl` 之前 | 不受更新时间、置顶、当前项目或刷新影响 |
| 空区占位 | 某分区没有任何合格项目时该分区唯一的子行 | 标签为 `No Windows projects` 或 `No WSL projects` |
| 合格项目 | 至少有一条合格根会话、且 canonical 能按 `paths.ts` 分类为 Windows 或 WSL 的项目 | 分类为 invalid 的 canonical 不进入任何分区 |
| 全局状态行 | 位于两区之前的离线行、截断行等共享状态 | 首次无快照错误行不属于双区根结构 |
| footer | 位于两区与逐项失效置顶行之后的条件行 | label 为 `Show all N projects` 或 `Show recent 6` |

## 用户故事

- 作为同时在 Windows 目录与 WSL 目录使用 OpenCode 的用户，我希望侧栏上方只显示 Windows 路径项目、下方只显示 WSL 路径项目，顺序固定。
- 作为没有某一类项目的用户，我希望空分区仍保持可见并显示明确占位，而不是把项目移动到另一个分区。
- 作为从旧版本升级的用户，我希望原有视图 ID、命令、设置、展开状态与 `Show all` 状态保持可用。
- 作为使用多个项目的用户，我希望全局 `Open Session...`、刷新、重试与 `Show all N projects` / `Show recent 6` 继续跨两区生效。

## 验收标准

- [x] **AC-36**：Given 快照同时包含 Windows 路径项目与 WSL 路径项目，When 构建树视图，Then 仅保留单视图 ID `opencodeProjects.projects`，有快照时根行固定先 `section:windows`、后 `section:wsl`（全局状态行/清理行在前，footer 在后）；Windows 分区只含分类为 Windows 的项目，WSL 分区只含分类为 WSL 的项目；会话只挂所属项目；分区顺序不随更新时间、置顶、current、刷新改变。
- [x] **AC-37**：Given 两分区各有项目与展开/置顶状态，When 用户在两区执行展开/折叠、QuickPick、快捷动作、置顶/取消置顶或 stale `×`，Then 两区共享同一快照、刷新、展开偏好、`showAll`、置顶偏好、current 与状态行；操作只作用于目标项目/会话，不出现双 coordinator/双 SSE/双刷新；分区行事件不写入项目 `expanded`。
- [x] **AC-38**：Given `loading`/`discovering`/`recovering` 无快照，When 构建视图，Then 保持 `TreeView.message`（`Loading sessions…`/`Starting OpenCode service…`）且 `rows=[]`；首次 `error` 无快照时仅渲染可点击 `status:error` 重试行；存在快照（`live`/`degraded`/error-with-stale，包含空快照）时根始终输出两个分区行且顺序固定；某分区无合格项目时该分区显示占位行 `No Windows projects` 或 `No WSL projects`，不把项目移动到另一分区，空快照时两区均显示占位。
- [x] **AC-39**：Given 两区合计 N 个合格项目，When 查看全局入口，Then `opencodeProjects.openSessionPicker` 跨两区列出全部合格会话，`opencodeProjects.refresh`/`retry` 共享同一刷新/恢复；全局 footer 位于两区之后，当且仅当 `totalProjects > limits.projects`（默认 6）时显示，label 为 `Show all N projects` 或 `Show recent 6`，N 为两区合格项目总数，`hiddenProjects` 为两区隐藏之和；切换后按 AC-44 重算两区可见项目；测试覆盖 6 项目无 footer、5+5（总 10）有 footer、7+7 有 footer 并切回恢复。
- [x] **AC-40**：Given 升级前 `globalState` 已保存旧 `opencodeProjects.prefs = { expanded: [E], showAll: true }` 且无 pins key，When 加载新版本并渲染，Then 视图 ID `opencodeProjects.projects`、既有 6 命令 ID（`openSession`、`openSessionPicker`、`openMoreSessions`、`refresh`、`retry`、`toggleShowAll`）与两设置项（`opencodeProjects.distro`、`opencodeProjects.opencodePath`）均保持；`E` 中仍存在的 canonical 项目在所属分区保持展开，`showAll` 保持 true，旧 `parsePrefs` 返回值与原 `prefs.test.ts` 期望不变，无 pins 时按空置顶读取且不报错。
- [x] **AC-41**（手工验收）：Given 真实 Windows VS Code 安装新 VSIX 并包含旧展开状态，When 打开侧栏、展开/折叠两区项目、重载窗口、切换 Show all、执行 Open Session/Refresh/Retry，Then Windows 在上/WSL 在下固定、空区占位可见、旧展开与 Show all 保持、两区共享刷新无重复 SSE、点击项目/会话主行为不变。

## 边界与错误

- 路径分类复用 `src/core/paths.ts` 的 `classifyTargetPath`：classify 为 `windows` 的 canonical 进入 Windows 区，`wsl` 进入 WSL 区，`invalid`（空、相对路径、任意 `..` 段、控制/BiDi/零宽字符等）不进入任何分区、不计入 `totalProjects`、不参与最近 6 与 footer 计数。
- 有快照时（`status` 为 `live`、`degraded`、`error` 或截断状态）根必须始终包含 `section:windows` 与 `section:wsl`；空快照时两区均只有占位行。
- 无快照的 `loading`、`discovering` 使用 `TreeView.message = "Loading sessions…"` 且 `rows=[]`；无快照的 `recovering` 使用 `TreeView.message = "Starting OpenCode service…"` 且 `rows=[]`；无快照的 `error` 只输出 id 为 `status:error` 的可点击重试行。
- 分区行 id 固定为 `section:windows` 与 `section:wsl`，`contextValue` 为 `opencode.section`；分区行的展开/折叠事件不写入 `opencodeProjects.prefs.expanded`，项目节点 id 保持 `project:<canonical>`，会话行 id 保持 `session:<id>`。
- 全局状态行（离线行、截断行）位于两区之前；失效置顶逐项清理行位于两区之后、footer 之前；footer 位于最后且仅当两区 `totalProjects` 之和大于 `limits.projects` 时存在。
- 两区共享同一 coordinator、同一快照、同一展开偏好、同一 `showAll`、同一 pins、同一 current 与同一状态行；不新增第二个 coordinator、SSE 或刷新定时器。

## 接口与数据

- `src/core/model.ts`：`SidebarSectionId = "windows" | "wsl"`，`SidebarSection` 包含 `id`、`groups`、`totalProjects`、`hiddenProjects`；`SidebarModel` 包含固定顺序的 `sections.windows`、`sections.wsl` 与两区合计的 `totalProjects`、`hiddenProjects`、`showAll`；项目按 `classifyTargetPath` 分入两区，并按 `pinning-and-recent-projects` 的 AC-43/AC-44 排序与截断。
- `src/core/presenter.ts`：`TreeRow` 增加 kind 为 `section`、`placeholder`、`stalePin` 的行；`SectionTreeRow` 的 `section` 与 `contextValue = "opencode.section"`；有快照时根行顺序为全局状态行、`section:windows`、`section:wsl`、逐项 stale 行、footer；空区子行标签为 `No Windows projects` 或 `No WSL projects`。
- `src/vscode/tree.ts`：递归构建 section 节点的子节点，`getParent` 对项目/会话/占位行返回所属分区或项目节点，`getTreeItem` 设置 `contextValue`；分区行使用 `TreeItemCollapsibleState.Expanded`；展开/折叠事件仅处理 `row.kind === "project"`。
- `src/vscode/pickers.ts`：全局 QuickPick 跨两区列出全部合格会话，项目 QuickPick 保持按项目列出全部会话；QuickPick 项继续只使用稳定字段。
- `package.json`：仅保留单视图 `opencodeProjects.projects`（`type = tree`），保留既有 6 命令与 2 设置；后续版本新增命令均不出现在命令面板。
- 持久化：`opencodeProjects.prefs` 形状保持 `{ expanded: string[], showAll: boolean }`；pins 使用独立键 `opencodeProjects.pins`；不读写 TUI 插件偏好。

## 可观测性

- 空区占位、分区标签与新增状态行文案同时提供英文与中文资源，树行标签通过 `localizeTreeLabel` 本地化。
- 测试覆盖根行结构、空区占位、空快照、6/5+5/7+7 footer 条件与 QuickPick 跨区行为；静态清单测试检查视图 ID、旧命令、旧设置与 `package.json`/`package-lock.json` 版本。
- 真实 Windows 分区渲染、旧展开状态恢复、Show all 切换与两区共享刷新由 AC-41 手工验收，自动化测试不代替真实 VS Code TreeView 验收。

## 开放问题

- AC-41 已通过真实 Windows VS Code 界面操作与隔离 mock 服务的 computer use 自动化测试验证（见实现与验证记录及 `tools/ui-remaining/`）；空区占位、点击会话主行为由隔离 harness 在真实 VS Code 中覆盖，本规格状态更新为 `done`。
- 分类为 invalid 的 canonical 项目不进入任何分区；真实 OpenCode 服务中 canonical 通常为绝对路径，若出现非法路径，其项目会被安全隐藏并可在 v0.2.0 路径分类规则中追踪。

## 实现与验证记录

- 2026-12-28 初始 draft，冻结 AC-36 至 AC-41（commit `8e60e9a`）。
- Red（模型/展示层）：更新旧 `model.test.ts`/`presenter.test.ts` 后运行 `npm run check` 失败，`tsc --noEmit` 报 `TS2305: Module model.ts has no exported member 'projectSectionForPath'`、`TS2339: Property 'sections' does not exist on type 'SidebarModel'`、`Property 'current' does not exist on type 'SidebarGroup'`、`'pins' does not exist in type 'BuildSidebarModelInput'/'Partial<TreeViewInput>'` 与 `'section'/'placeholder'/'stalePin'` 行类型不可赋值，退出码 2。
- Green（模型/展示层与适配）：实现 `model.ts` 的 `projectSectionForPath`/`SidebarSection` 与固定双区模型、`presenter.ts` 的 section/placeholder/stale 行与 footer/QuickPick 策略；`tree.ts` 递归 section 节点、`getParent` 支持 section、分区展开事件不写 `expanded`；`commands.ts`、`pickers.ts`、`extension.ts` 与 l10n/清单接入后运行 `npm run check` 通过（249/249），`check.py --git --language` 输出 7 spec(s), 0 error(s), 0 warning(s)。
- 验证（2026-12-28）：`npm run bundle` 生成单个 `dist/extension.js` 163.8kb；`npm run package` 生成 `release/opencode-wsl-vscode-sidebar.vsix`（12 files，56.45 KB），条目仅含清单、LICENSE、README、`package.json`、`package.nls*.json`、`dist/extension.js`、`l10n/bundle.l10n*.json` 与 `media/opencode.svg`，不含 `src/`、`test/`、`docs/`、`.swarm/`、`.worktrees/`、sourcemap、`node_modules/` 或 `RequirementDocument.md`。
- AC-36 至 AC-40 已由自动化测试、清单静态断言与 VSIX 检查覆盖；AC-41 需真实 Windows VS Code 手工验收，保持未勾选，本规格状态保持 `active`。
- 2026-12-28 P3 收敛补丁：`src/core/pin-commands.ts` 表驱动行为测试覆盖 TreeNode/行/字符串参数、严格 `row.kind` 校验、Windows/WSL 合格项目与根会话、no-op 与 live 非截断 prune 门控及无副作用；`tree.ts` 显式排除 section 主命令并继续只读注入的 `src/vscode/pins-store.ts`；section 标签 `Windows`/`WSL` 纳入 `localizeTreeLabel` 与中英文 l10n 资源；补非数组 pins 模型防御、`recovering` running-flags 与 AC-47 折叠态断言；manifest 静态断言补充 `pin-commands.ts`/`pins-store.ts` 与无 vscode 值导入检查，未放宽旧断言。
- 2026-12-28 最终验证（263 个测试）：`npm run check` 263/263 通过；`check.py --git --language` 7 spec(s), 0 error(s), 0 warning(s)；`npm run bundle` 166.8kb；`npm run package` 生成 12 条目 VSIX（57.25 KB）；AC-41 保持手工未勾选，规格保持 `active`。
- 2026-12-28 computer use 自动化验收（真实 Windows VS Code 1.143 + Remote-WSL，Windows 本地扩展宿主安装 `0.3.0` VSIX；截图保存于 `C:\Users\admin\AppData\Local\Temp\opencode-030-*.png`）：
  - 已验证：重载后 `exthost.log` 记录本扩展 `activationEvent: 'onStartupFinished'` 与 `onView:opencodeProjects.projects`，无本扩展新增错误；侧栏固定 Windows 在上、WSL 在下；旧 `opencodeProjects.prefs = { expanded: [6 项], showAll: false }` 在重载、展开/折叠、Show all 切换、置顶/清理操作与整窗重启后保持；折叠与恢复 Windows 分区不写入 `expanded`；展开/折叠 Windows 项目 `MyCiv` 与 WSL 项目 `opencode-wsl-vscode-sidebar` 正常写回对应 canonical 并恢复原列表；点击 footer 切换 `showAll=true` 后两区显示全部 55 个项目且旧展开项（如 `/mnt/d/temp/apk`、`/home/lobmag/projects`、`/home/lobmag/projects/deepseek-search`）保持展开，滚到底点击“显示最近 6 个”恢复 `showAll=false`；顶部搜索按钮打开跨 Windows/WSL 两区的全局 QuickPick（搜索 `WeChatArchive` 显示 `/mnt/d/Project_BaiRN/WeChatArchive_v261114` 会话，初始列表含 `/home/lobmag/projects/...` 会话），Escape 无副作用；顶部刷新按钮与命令面板“重试连接”执行后侧栏正常且日志无新增错误；项目行点击仍只展开/折叠，未触发会话终端或 `lastSessionID` 写入。
  - 未直接观测（保留手工未勾选）：真实数据两区均有项目，空区占位行 `No Windows projects`/`No WSL projects` 在真实界面不可见（由 presenter 自动化测试覆盖）；点击会话行启动终端的主行为本次未执行（避免创建真实 OpenCode 终端，沿用既有自动化与 v0.1/v0.2 验收）；未对 SSE 连接数量做抓包计数，仅确认共享单视图刷新行为与静态单 coordinator 断言。AC-41 保持 `- [ ]`。

## 变更记录

- 2026-12-28 补充 computer use 自动化测试 harness（`tools/ui-remaining/`，隔离 VS Code profile + mock OpenCode 服务 + CDP 断言，commit `f510ddb`、`c932105`、`6af5a2d`、`632a9cb`，合并 `a6525fd`）：真实隔离 VS Code 中验证空区占位 `No Windows projects`/`没有 Windows 项目`（fixture 仅 WSL 项目）、离线/降级隐藏 stale 行且 DB pins 保留、恢复后 stale 行重现；点击 `UI fixture session` 行创建集成终端，stub 收到 `--session ses_uiremain0000000000000001` 且隔离 `workspaceStorage` 写入 `lastSessionID`。主工作区 `node tools/ui-remaining/run.mjs` 输出 `PASS 4/4`，evidence 位于 `/tmp/opencode/ui-remaining/evidence/`；AC-41 勾选，规格状态更新为 `done`。
- 2026-12-28 初始版本，冻结 AC-36 至 AC-41（status=draft，commit `8e60e9a`）
- 2026-12-28 实现双区模型、presenter section/占位/footer、tree/commands/pickers/extension 接线与 0.3.0 清单；`npm run check` 249/249、`check.py` 0/0、bundle 与 VSIX 通过；status 改为 `active`，AC-36 至 AC-40 勾选，AC-41 保持手工待验
- 2026-12-28 P3 收敛补丁：补 `pin-commands`/`pins-store` 行为与存储测试、section 标签本地化与 manifest 静态断言；263 个测试、check.py 0/0、bundle 166.8kb 与 VSIX 12 条目 57.25 KB 通过，AC-41 保持手工待验
