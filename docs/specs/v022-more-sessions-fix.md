---
id: v022-more-sessions-fix
title: v0.2.2 修复更多会话 QuickPick 未批准 API 失败
status: active
created: 2026-12-27
updated: 2026-12-27
owner: lobmag
---

# v0.2.2 修复更多会话 QuickPick 未批准 API 失败

## 背景与目标

v0.2.1 在 Windows VS Code 中点击项目展开行末尾的 `… 1 more` / `… N more` 时，扩展提示 `OpenCode: command failed. Try refreshing.`，项目会话 QuickPick 无法打开。本规格是 bugfix，记录复现、根因、修复与验证，编号为 AC-57；修复范围仅限 QuickPick 项构造与版本同步，不改变项目会话 QuickPick 的会话集合、排序、标签、图标、本地化、选择与取消行为，不改变树节点 tooltip 的本地化能力。

## 复现

1. Windows VS Code 使用中文界面安装 v0.2.1 扩展并重载窗口。
2. 展开一个会话数超过 10 条的项目，项目子节点末尾显示 `… 1 more` 或 `… N more`。
3. 点击 `… N more` 行，扩展弹出 `OpenCode: command failed. Try refreshing.`，项目会话 QuickPick 未出现。
4. Windows VS Code `renderer.log` 记录真实异常：`[opencode-wsl-vscode-sidebar] command failed: Error: Extension 'lobmag.opencode-wsl-vscode-sidebar' CANNOT use API proposal: quickPickItemTooltip.` 与 `Its package.json#enabledApiProposals-property declares: [] but NOT quickPickItemTooltip.`。

## 期望行为

点击 `… N more` 行打开该项目全部合格会话的 QuickPick；选择会话后进入原有启动流程，按 Escape 取消不启动会话，无可用会话时提示没有可用会话。

## 实际行为

点击 `… N more` 行后 QuickPick 不打开，界面显示 `OpenCode: command failed. Try refreshing.`。

## 根因

`src/vscode/pickers.ts` 的 `toQuickPickItems` 在返回的 QuickPick 项对象中写入 `tooltip` 字段。VS Code 稳定版 `QuickPickItem` 接口只包含 `label`、`kind`、`iconPath`、`description`、`detail`、`picked`、`alwaysShow`、`buttons`，`QuickPickItem.tooltip` 属于未获批准的 `quickPickItemTooltip` API 提案。`openMoreSessions` 与 `openSessionPicker` 最终都调用 `vscode.window.showQuickPick(toQuickPickItems(rows), ...)`，VS Code 运行时校验该项属性时抛出 `CANNOT use API proposal: quickPickItemTooltip`，异常被 `src/vscode/commands.ts` 的 `safe()` 捕获后显示统一失败提示。类型检查未拦截该缺陷的原因是 `.map()` 回调返回对象类型与 `SessionQuickPickItem[]` 仅做结构赋值，多余属性不触发对象字面量多余属性检查。

## 非目标

- 不修改 `src/core/presenter.ts` 的 QuickPick 行字段、项目内会话集合、排序与 `detail` 内容。
- 不修改树节点 `TreeItem.tooltip`、`localizeTooltip` 与本地化资源键。
- 不引入新的运行时依赖，不使用任何 VS Code API 提案。
- 不实现 v0.2.3 的新窗口自动终端行为，不进入 v0.3.0 及以后范围。

## 术语

| 术语 | 定义 | 备注 |
| --- | --- | --- |
| QuickPick 项 | `toQuickPickItems` 返回、传给 `vscode.window.showQuickPick` 的对象 | 字段集合必须落在 VS Code 稳定 `QuickPickItem` 接口与本扩展附加的 `row` 字段内 |
| 稳定字段 | VS Code 稳定 API 声明的 `QuickPickItem` 字段 | `label`、`description`、`detail`、`iconPath`、`row` 为本修复实际使用字段 |
| 未批准提案字段 | 需要 API proposal 才可使用的字段 | `QuickPickItem.tooltip` 对应 `quickPickItemTooltip` |

## 验收标准

- [x] **AC-57**：Given 项目展开且存在隐藏会话、`buildProjectPickerRows` 生成项目内全部会话行，When `toQuickPickItems` 构造 QuickPick 项并由 `pickProjectSession` 打开项目会话 QuickPick，Then 每个 QuickPick 项仅包含 VS Code 稳定 `QuickPickItem` 字段 `label`、`description`、`detail`、`iconPath` 与本扩展附加字段 `row` 且不包含 `tooltip` 字段，`… N more` 命令不触发 `quickPickItemTooltip` 异常，标签、项目路径 `detail`、运行状态图标、`Running` 与占位文案本地化、选中返回对应 `row` 及取消返回 `cancelled` 的语义保持不变，树节点 `tooltip` 仍经 `localizeTooltip` 本地化。

## 边界与错误

- QuickPick 项移除 `tooltip` 字段后，项目路径仍通过稳定字段 `detail` 展示，会话完整标题与 tooltip 仍保留在 `src/core/presenter.ts` 的行数据中，树节点使用 `TreeItem.tooltip` 展示。
- 无可用会话时 `pickProjectSession` 返回 `{ kind: "unavailable" }`，不调用 `showQuickPick`。
- 用户取消 QuickPick 时返回 `{ kind: "cancelled" }`，不调用会话启动流程。
- 本地化缺失时 `t()` 回退英文原文，不抛出异常。

## 接口与数据

- `src/vscode/pickers.ts`：`toQuickPickItems` 返回项字段固定为 `label`、`description`、`detail`、`iconPath`、`row`；移除 `tooltip` 字段与 `localizeTooltip` 导入；继续使用 `t()` 本地化 `Running` 后缀与 QuickPick 占位文案。
- `src/vscode/l10n.ts`：`localizeTooltip` 保留，供 `src/vscode/tree.ts` 的 `TreeItem.tooltip` 使用。
- `package.json`、`package-lock.json`：版本从 `0.2.1` 升至 `0.2.2`。
- `test/core/pickers.test.ts`：使用 VS Code 桩模块加载真实 `src/vscode/pickers.ts`，校验 QuickPick 项字段集合、字段语义与选择/取消行为；静态用例同时断言 `package.json` 不声明 `enabledApiProposals`。

## 可观测性

- 自动化测试校验 QuickPick 项不包含 `tooltip` 字段，且 `src/vscode/pickers.ts` 不引用 `quickPickItemTooltip` 或未批准字段。
- 真实 Windows VS Code 界面验证由主会话在合并后执行；本规格不将未执行的真实界面步骤记为已验证。

## 开放问题

- 无。

## 实现与验证记录

- Red：新增 `test/core/pickers.test.ts`（`@spec:v022-more-sessions-fix @ac:AC-57`），在未修改实现前运行 `node --test test/core/pickers.test.ts`，2 个用例均失败：`project QuickPick items use only stable fields and preserve selection and cancellation` 报告 `QuickPick item must not use proposed tooltip`（`Object.hasOwn(item, "tooltip")` 为 `true`），`picker adapter avoids proposed tooltip API while tree tooltip localization remains wired` 报告 `pickers.ts` 源码含 `quickPickItemTooltip`。
- Green：从 `src/vscode/pickers.ts` 的 `toQuickPickItems` 返回对象移除 `tooltip` 字段并移除未使用的 `localizeTooltip` 导入，QuickPick 项字段固定为 `label`、`description`、`detail`、`iconPath`、`row`；`toQuickPickItems` 继续用 `t()` 本地化 `Running` 后缀，占位文案继续用 `t()` 本地化；`src/vscode/tree.ts` 的 `item.tooltip = localizeTooltip(row.tooltip)` 与 `src/vscode/l10n.ts` 的 `localizeTooltip` 保持不变。
- 验证：`node --test test/core/pickers.test.ts` 通过 2/2；`npm run check` 通过（209/209 测试，0 失败，0 跳过）；`python3 "$HOME/.config/opencode/skills/doc-tdd/scripts/check.py" --git --language` 0 error / 0 warning；`npm run bundle` 生成 `dist/extension.js`。真实 Windows VS Code 界面点击 `… N more` 的验收由主会话在合并后执行，本子任务未运行 Windows GUI。
- 合并后交叉审阅吸收（2026-12-27）：子代理 A 与 B 一致选择 B 基线；主代理在 `test/core/pickers.test.ts` 静态用例补充 `enabledApiProposals` 缺失断言，并补充 `renderer.log` 完整证据行与期望/实际行为章节。
- 真实 Windows 界面验收（2026-12-27，`0.2.2` 重新打包为 `opencode-wsl-vscode-sidebar-022.vsix`，安装至 `lobmag.opencode-wsl-vscode-sidebar-0.2.2` 并 Reload Window 后）：点击项目下“... 还有 2 个”行，QuickPick 正常打开并列出该项目全部 11 条会话（占位文案“选择 opencode-wsl-vscode-sidebar 中的会话”，每项含标题、时间/运行状态、`detail` 项目路径）；按 Escape 取消后 QuickPick 关闭、无错误提示、无终端打开；再次点击并选中“Swarm 开发 v0.2.0”后新建终端“OpenCode · Swarm 开发 v0.2.0 ...”并进入 OpenCode 界面，侧栏无失败提示；`renderer.log` 在本次重载后无 `quickPickItemTooltip` 或 `command failed` 新错误，`exthost.log` 无本扩展新增错误或缺失本地化告警。
- 版本：`package.json`、`package-lock.json` 版本升至 `0.2.2`，`test/core/manifest.test.ts` 版本期望同步更新。

## 变更记录

- 2026-12-27 初始版本，新增 AC-57，版本目标 `0.2.2`。
- 2026-12-27 完成 Red 测试、移除 `QuickPickItem.tooltip` 字段、版本升至 `0.2.2` 并同步文档；209 个测试与 `check.py` 通过，AC-57 勾选；实现提交 `da36856192227e376437e73e13e17595b9f72852`。
