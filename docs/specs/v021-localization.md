---
id: v021-localization
title: v0.2.1 中文界面本地化
status: active
created: 2026-12-27
updated: 2026-12-27
owner: lobmag
---

# v0.2.1 中文界面本地化

## 背景与目标

v0.2.0 在中文 VS Code 环境中的扩展视图名、命令标题、设置说明、通知、树标签与 QuickPick 占位文案仍显示英文。本规格覆盖 v0.2.1 的中文界面本地化：VS Code 显示语言为 `zh-cn` 时展示中文，英文默认资源完整保留，命令 ID、视图 ID、设置键与既有行为不变。

## 非目标

- 不修改新窗口目录动作行为或 pending 记录。
- 不修改项目/会话分组、排序、6/3/10、展开或 QuickPick 选择逻辑。
- 不实现 v0.3.0–v0.5.0 的双树、置顶、终端检测或自动恢复。
- 不翻译会话标题、项目 canonical 路径等用户数据。

## 术语

| 术语 | 定义 | 备注 |
| --- | --- | --- |
| 清单本地化 | `package.nls.json` 与 `package.nls.zh-cn.json` 中由 `package.json` `%key%` 占位符引用的字符串 | 扩展名、描述、视图容器的标题/view 名、命令标题、设置说明 |
| 运行时本地化 | `l10n/bundle.l10n.json` 与 `l10n/bundle.l10n.zh-cn.json` 中由 `vscode.l10n.t` 查找的字符串 | 通知、树标签、tooltip 片段、QuickPick 占位文案 |
| 回退 | 缺少中文翻译时返回英文默认文案且不抛出异常 | `src/vscode/l10n.ts` |

## 用户故事

- 作为中文 VS Code 用户，我希望 OpenCode 侧栏的视图名、悬停/右键命令标题、设置说明、通知、树标签和 QuickPick 占位文案显示中文。
- 作为英文用户，我希望默认英文资源保持完整，扩展行为与 v0.2.0 一致。

## 验收标准

- [x] **AC-56**：Given VS Code 显示语言为 `zh-cn`，When 用户查看扩展清单与界面，Then 扩展显示名、描述、视图容器与视图名、全部命令标题、设置说明通过 `package.nls.zh-cn.json` 显示中文，运行时通知、树视图状态/底部/更多会话标签、会话 tooltip 片段与 QuickPick 占位文案通过 `l10n/bundle.l10n.zh-cn.json` 显示中文，英文默认资源 `package.nls.json` 与 `l10n/bundle.l10n.json` 保持完整；所有命令 ID、视图 ID、设置键、持久化键与既有行为不变，`src/core` 仍不导入 `vscode`。

## 边界与错误

- `package.json` 中所有 `%key%` 占位符必须同时存在于 `package.nls.json` 与 `package.nls.zh-cn.json`；两文件键集合相同。
- `l10n/bundle.l10n.json` 与 `l10n/bundle.l10n.zh-cn.json` 键集合相同；中文值均为非空字符串。
- `package.json` 声明 `"l10n": "./l10n"`，VSIX 包含 `package.nls*.json` 与 `l10n/bundle.l10n*.json`。
- 动态用户数据（会话标题、项目路径、错误原因细节）不送入翻译查找，避免缺失键告警；缺翻译或 l10n API 异常时回退原文且不抛出。
- 命令执行失败时保留既有安全提示；本地化文案不包含密码、认证信息、原始 `service.json` 或 stderr。

## 接口与数据

- `package.json`：`version = 0.2.1`，`displayName`/`description`/视图容器标题/视图名/命令标题/设置说明使用 `%key%` 占位符并新增 `"l10n": "./l10n"`；命令 ID、视图 ID、设置键、capabilities、菜单与激活事件不变。
- `package.nls.json`、`package.nls.zh-cn.json`：15 个清单本地化键一一对应。
- `l10n/bundle.l10n.json`、`l10n/bundle.l10n.zh-cn.json`：运行时本地化键一一对应。
- `src/vscode/l10n.ts`：`t(message, ...args)`、`localizeMessage(message)`、`localizeTreeLabel(label)`、`localizeTooltip(tooltip)`，仅映射已知固定文案与模板，动态数据原样返回。
- `src/vscode/{tree,pickers,commands,directory-targets,terminal}.ts`：仅把用户可见文案交给本地化辅助函数，不改变控制流。
- `src/core/*`：不改动，不导入 `vscode`。

## 可观测性

- 自动化测试校验版本号、占位符/NLS 键集合、中英文差异、`l10n` 字段与适配层调用点。
- 真实 Windows VS Code 中通过界面截图核对中文视图名、命令标题与通知。

## 开放问题

- 若 VS Code 语言包与 VS Code 版本不匹配导致部分内置字符串为英文，扩展本地化仍按 `vscode.env.language`/locale 资源生效。

## 实现与验证记录

- 2026-12-27 实现中文界面本地化：`package.json` 版本升至 `0.2.1`，清单文案改为 `%key%` 占位符并新增 `"l10n": "./l10n"`；新增 `package.nls.json`/`package.nls.zh-cn.json` 与 `l10n/bundle.l10n.json`/`l10n/bundle.l10n.zh-cn.json`（16 个清单键与完整运行时键集合）；新增 `src/vscode/l10n.ts`，在 tree/pickers/commands/directory-targets/terminal 中仅对已知固定文案与模板做本地化，动态会话标题与路径原样返回。
- 自动化验证：`npm run check` 通过（207/207 测试，0 skipped）；`check.py --git --language` 0 error / 0 warning；`npm run bundle` 生成 `dist/extension.js`（134.3 KB）；`npm run package` 生成包含 `package.nls.json`、`package.nls.zh-cn.json`、`l10n/bundle.l10n.json`、`l10n/bundle.l10n.zh-cn.json` 的 VSIX（12 个条目，49.52 KB）。
- 真实 Windows 界面验收（2026-12-27，提交 `5b42600` 重新打包为 `opencode-wsl-vscode-sidebar-021.vsix`，安装至 `lobmag.opencode-wsl-vscode-sidebar-0.2.1`，执行 Reload Window 后核对）：侧栏视图标题显示“OpenCode: 项目”，项目/会话树标签显示“… 还有 2 个”等中文文案；命令面板输入 `>OpenCode: ` 显示“选择并打开会话...”“刷新会话”“重试连接”；设置 UI 搜索 `opencode` 显示扩展名“OpenCode WSL 侧栏”及设置项 `OpenCode Projects: Distro` / `OpenCode Projects: Opencode Path` 与中文说明；exthost 日志在本次重载激活后无本扩展已知固定 key 的 `no string found in i18n bundle` 告警（仅剩 VS Code 内置扩展的英文告警）；renderer 日志确认点击 `… 2 more` 时的失败原因为 `Extension 'lobmag.opencode-wsl-vscode-sidebar' CANNOT use API proposal: quickPickItemTooltip`，该问题已在 v0.2.2 修复（`docs/specs/v022-more-sessions-fix.md` AC-57）。

## 变更记录

- 2026-12-27 初始版本，新增 AC-56，版本目标 `0.2.1`。
- 2026-12-27 实现清单与运行时中文资源、`l10n` 声明与适配层本地化调用，207 个测试通过并打包验证。
- 2026-12-27 使用 `5b42600` 重新打包、安装并在真实 Windows VS Code 中重载验收中文界面与日志，AC-56 勾选。
- 2026-12-27 renderer 日志暴露的 `quickPickItemTooltip` 提案失败随 v0.2.2 修复（`v022-more-sessions-fix` AC-57）；本规格中文资源与本地化行为不变。
