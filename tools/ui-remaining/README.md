# tools/ui-remaining（阶段 4：全部 4 项测试）

面向 v0.3.0 computer use 剩余验收项的隔离自动化 harness。覆盖全部 4 个测试：

1. **测试 1「空区占位行」**：隔离 VS Code profile 安装 `release/opencode-wsl-vscode-sidebar.vsix`，连接本机 mock OpenCode 服务，打开 OpenCode 侧栏，通过 CDP 断言 Windows 分区显示 `没有 Windows 项目` / `No Windows projects`、项目 `ui-fixture` 可见、不出现 `没有 WSL 项目` / `No WSL projects`；截图 `01-empty-section.png`。
2. **测试 2「离线/降级不清理」**：关闭隔离窗口，用 Node 24 `node:sqlite` 读写隔离 profile `User/globalStorage/state.vscdb` 中 key `lobmag.opencode-wsl-vscode-sidebar` 的 JSON，保留/初始化 `opencodeProjects.prefs` 并写入失效 pins（项目 `/mnt/d/__stale_ui_fixture__`、会话 `ses_stalefixture000000000001`）；重启同一隔离窗口并打开 OpenCode 视图，断言 live 状态同时显示两条 stale 行且数据库 pins 未被自动清理（`02-stale-live.png`）；停止 mock（确认端口关闭），等待离线/降级文案出现且 stale 行隐藏、数据库 pins 仍保留两项（`03-offline-hidden.png`）；重启同端口 mock 并通过 UI 触发重试（优先点击离线/重试行，失败则命令面板 `Retry Connection` / `重试连接`），断言 stale 两行恢复显示、离线文案消失、数据库 pins 仍保留两项（`04-recovered.png`）。
3. **测试 3「stale 行右键菜单」**：在测试 2 恢复 live 的同一隔离窗口内（不额外重启），用 CDP 扫描 `.monaco-list-row` 找到 stale 项目行（含 `__stale_ui_fixture__` 或 `失效的置顶项目`/`Stale pinned project`），hover 后重新取坐标并右键打开原生上下文菜单；等待约 650ms，调用 `win.ps1 activate` 保持隔离窗口前台（`ForceForeground` 守卫避免菜单失焦），发送 `{ENTER}` 选择唯一菜单项“移除失效置顶”/“Remove Stale Pin”；若无效则回退 `{DOWN}{ENTER}`（同菜单或重开菜单），记录方式；轮询数据库 `opencodeProjects.pins` 变为 `version: 1, projects: [], sessions: []` 且 body 不再包含 stale 标签与 stale key；截图 `05-stale-removed.png`。
4. **测试 4「点击会话启动终端主行为」**：在测试 3 清空 stale pins 后同一隔离窗口 live 状态内，清空 `/tmp/opencode/ui-remaining/terminal-marker.log`；若 fixture 项目 `ui-fixture` 折叠则 CDP 左键点击项目行展开并等待会话行 `UI fixture session`；hover 后重取坐标左键点击会话行触发展开终端；轮询 marker 文件包含 `--session ses_uiremain0000000000000001`（stub 记录收到的参数），并轮询隔离 profile `User/workspaceStorage/*/state.vscdb` 的 key `lobmag.opencode-wsl-vscode-sidebar` JSON 中 `lastSessionID === "ses_uiremain0000000000000001"`；等待终端渲染后截图 `06-session-terminal.png`。清理时关闭隔离窗口、停止 mock、`pkill -f /tmp/opencode/ui-remaining/fake-opencode.sh` 并用 `pgrep -f` 确认 stub 进程退出（必要时对精确路径 SIGKILL）。

全部 4 项测试按“一个测试设计 → 执行 → 下一个”的串行流程叠加在同一次运行中；共享基础能力（mock 服务、`win.sh`/`win.ps1`、CDP 助手、隔离 profile/settings 准备、SQLite 读写、清理）已就位。

## 文件

- `mock-opencode.mjs`：Node 24 纯内置 HTTP/SSE mock OpenCode（`127.0.0.1:${PORT:-49831}`，Basic auth `opencode` / `fixture-secret-password`），固定 WSL 路径 fixture 项目/会话，支持 `/api/info`、`/api/session`、`/api/session/<id>`、`/api/project`、`/api/session/active`、`/api/event`（`server.connected` + 5s heartbeat），401 与 404，SIGTERM/SIGINT 销毁所有连接/定时器并退出。
- `win.sh`：WSLInterop 包装（`unshare -Urm` + 注册 `binfmt_misc` + `exec "$@"`），供 WSL 调用 Windows PowerShell/`code.cmd`/`Code.exe`。
- `win.ps1`：Windows PowerShell 驱动（`install`/`launch`/`activate`/`keys`/`paste`/`close`/`screenshot`）。`launch` 会在子进程环境设置 `WSLENV=XDG_STATE_HOME` 与 `XDG_STATE_HOME=<state dir>`，使用隔离 `--user-data-dir`/`--extensions-dir`/`--remote-debugging-port`/`--disable-workspace-trust`/`--remote wsl+<distro> <workspace>`。所有窗口操作按标题子串精确匹配，不触碰真实窗口。
- `run.mjs`：阶段 4 入口，自包含准备 `/tmp/opencode/ui-remaining/` 工作区、mock service.json、隔离 profile（Windows Temp）与截图证据，依次执行测试 1 → 测试 2 → 测试 3 → 测试 4 → `finally` 清理。
- `README.md`：本文件。

## 前置条件

- Node 24（当前位于 `~/.local/bin/node`；`/usr/bin/node` 为 v18；需要全局 `fetch`/`WebSocket` 与 `node:sqlite`）：
  ```bash
  export PATH="$HOME/.local/bin:$PATH"
  ```
- 已生成当前 VSIX：`release/opencode-wsl-vscode-sidebar.vsix`（若不存在先执行 `npm run package`；也可用环境变量 `UI_REMAINING_VSIX` 指向已有 VSIX）。
- Windows 侧已安装 VS Code（默认 `C:\Users\admin\AppData\Local\Programs\Microsoft VS Code\Code.exe` 与 `<同目录>\bin\code.cmd`，可用环境变量或 `win.ps1` 参数覆盖）。
- 默认 WSL 发行版/远程连接目标 `WSLU2404`（可用 `UI_REMAINING_DISTRO` 覆盖）。
- 当前 WSL 可运行 `win.sh`（`unshare -Urm` + WSLInterop）。

## 运行

```bash
export PATH="$HOME/.local/bin:$PATH"
node tools/ui-remaining/run.mjs
```

退出码：测试 1–4 均通过（`PASS 4/4`）为 `0`，任一失败为 `1`（失败时打印该步骤 body 文本片段、`.monaco-list-row` 行、globalState DB 内容；测试 3 另打印右键坐标、尝试全屏截图与 `failure-test3.png`/`failure-test3-screen.png`；测试 4 另打印 marker 内容与 workspaceStorage DB maps 并保留 `failure-test4.png`；保留证据目录）。CDP 目标等待最多 60s；视图/断言轮询 30s；离线/降级等待 20s；重试恢复轮询 15s/12s/30s；右键菜单等待 650ms，每次菜单选择后 DB/body 轮询 6s、最终确认 10s；测试 4 marker 与 workspaceStorage `lastSessionID` 各轮询最多 30s。

### 可选环境变量覆盖

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `UI_REMAINING_VSIX` | `<repo>/release/opencode-wsl-vscode-sidebar.vsix` | 待安装 VSIX |
| `UI_REMAINING_OPENCODE_PORT` | `49831` | mock 服务端口（同时写入隔离 `service.json`；停止/重启同端口验证离线与恢复） |
| `UI_REMAINING_CDP_PORT` | `9333` | 隔离窗口远程调试端口 |
| `UI_REMAINING_DISTRO` | `WSLU2404` | VS Code `--remote wsl+<distro>` 与设置 `opencodeProjects.distro` |
| `UI_REMAINING_WORKSPACE` | `/tmp/opencode/ui-remaining/ui-remaining-workspace` | 打开的 WSL 工作区（窗口标题取其 basename） |
| `UI_REMAINING_TITLE` | 工作区 basename（`ui-remaining-workspace`） | 窗口标题匹配子串 |
| `UI_REMAINING_WIN_TEMP` | `C:\Users\admin\AppData\Local\Temp` | Windows Temp（隔离 profile/ext/tools 所在目录） |
| `UI_REMAINING_CODE_EXE` | `C:\Users\admin\AppData\Local\Programs\Microsoft VS Code\Code.exe` | Windows VS Code 可执行文件 |
| `UI_REMAINING_CODE_CMD` | `<Code.exe 目录>\bin\code.cmd`（回退 `<目录>\code.cmd`） | Windows `code.cmd` |

## 隔离与副作用

- 创建 `/tmp/opencode/ui-remaining/{ui-remaining-workspace,state/opencode/service.json,evidence}` 与 stub `/tmp/opencode/ui-remaining/fake-opencode.sh`；只监听 `127.0.0.1:49831`（或覆盖端口）。
- 隔离 profile/extensions 位于 Windows Temp 的 `ui-remaining-profile` / `ui-remaining-ext`，每次运行前关闭标题含 `ui-remaining-workspace` 的遗留隔离窗口（等待窗口/PID 退出与 CDP 端口释放）并清理重建；CDP 端口占用检查在关闭遗留隔离窗口之后进行；预写 `User/settings.json`（`opencodeProjects.opencodePath` 指向 stub、`opencodeProjects.distro`、关闭欢迎页/信任提示等）。
- **保留已有 evidence 文件**：`prepare()` 不清空 `evidence/`，仅清理本阶段会覆盖的 `02/03/04/05/06-*.png` 与失败截图；`01-empty-section.png` 保留并在测试 1 重新截图时覆盖，其他既有文件不动。
- 测试 2 在隔离窗口关闭（`win.ps1 close` 等待匹配进程退出，`run.mjs` 再等待 CDP 端口关闭并延迟 1.2s）后，仅修改**隔离 profile** 的 `User/globalStorage/state.vscdb`：向 key `lobmag.opencode-wsl-vscode-sidebar` 的 JSON 写入 `opencodeProjects.prefs`（缺失/非法时初始化为 `{expanded:[],showAll:false}`，合法旧值保留）与 `opencodeProjects.pins`；不读写真实用户配置。SQLite 读写带 `busy_timeout=5000` 与 BUSY 重试。
- 运行时会将 `win.ps1` 与 VSIX 复制到 Windows Temp 的 `ui-remaining-tools` 以便 Windows PowerShell 访问。
- 只关闭标题含 `ui-remaining-workspace` 的窗口；不操作真实窗口 `opencode-wsl-vscode-sidebar [WSL: WSLU2404]`，不停止真实 OpenCode 服务，不读写真实 `~/.local/state/opencode`。
- `win.ps1` 的 `ForceForeground` 在目标窗口已前台/已最大化（或同进程原生菜单已获焦）时不再执行 `ShowWindow(9)`+`ShowWindow(3)`，避免菜单失焦；CDP 点击在 hover 前后有小间隔并可在悬停后刷新坐标。
- 测试 2 停止 mock 时通过 SIGTERM 关闭子进程（destroy 所有 SSE 连接并退出），并轮询确认 mock 端口关闭；随后在同一端口重启 mock 验证重试恢复。
- 测试 3 仅在同进程内右键隔离窗口的 stale 项目行并发送 `{ENTER}`/`{DOWN}{ENTER}` 选择菜单项；不点击其他窗口；清理仍只关闭标题含 `ui-remaining-workspace` 的隔离窗口。
- 测试 4 仅通过 CDP 点击隔离窗口内的项目/会话行；`fake-opencode.sh` stub 收到 `--session ses_uiremain0000000000000001` 后将参数追加到 `/tmp/opencode/ui-remaining/terminal-marker.log` 并打印 fixture 行、后台 `sleep 300`（带 `trap` 回收子进程）。workspaceStorage 只读扫描隔离 profile `User/workspaceStorage/*/state.vscdb`（兼容 `workspaceStorage/*/state.vscdb`），不改写真实用户状态。
- `finally` 关闭隔离窗口、停止 mock 服务、`pkill -f /tmp/opencode/ui-remaining/fake-opencode.sh`（仅精确 stub 路径）并用 `pgrep -f` 确认无残留 stub 进程（必要时对精确路径 SIGKILL）；保留 `/tmp/opencode/ui-remaining/evidence` 与隔离 profile 供排错。

## 证据路径

- 截图：`/tmp/opencode/ui-remaining/evidence/01-empty-section.png`、`02-stale-live.png`、`03-offline-hidden.png`、`04-recovered.png`、`05-stale-removed.png`、`06-session-terminal.png`（失败时另有 `failure-test1.png`/`failure-test2.png`/`failure-test3.png`/`failure-test4.png`，测试 3 失败时如能另存全屏 `failure-test3-screen.png`）。
- 运行日志：标准输出/错误（包含 `[win] ...` 调用、`DB pins preserved at ...`、测试 3 右键坐标与菜单选择方式、测试 4 marker/workspaceStorage 匹配与 `[cleanup] confirmed no fake-opencode.sh stub process remains`、`PASS/FAIL` 摘要与 `EVIDENCE:` 路径）。

## 已知限制

- **P1 未运行完整 GUI**：禁止启动/操作共享桌面，因此只做 `node --check`、`bash -n`、SQLite 临时库读写自测与 mock 服务 HTTP/SSE 本地自测；真实窗口流程由汇总者在合并后串行运行。
- `node:sqlite` 读取隔离 profile 的 `state.vscdb` 假定 VS Code 已按 extension memento 格式将扩展状态存于 key `lobmag.opencode-wsl-vscode-sidebar`；窗口关闭后需要等待进程释放数据库（脚本等待 CDP 端口关闭后再延迟 1.2s，并使用 SQLite busy_timeout=5000ms）。
- 依赖本机 Windows VS Code 与默认 WSL 发行版 `WSLU2404`（可用环境变量覆盖）；若真实 VS Code 窗口标题不含工作区 basename、或 Activity Bar/命令面板 DOM 结构变化，`ensureOpenCodeView` 可能需要调整。离线/降级文案兼容中英文（`已离线`/`Offline`/`OpenCode 不可用`）；重试支持点击离线/重试行或命令面板 `Retry Connection`/`重试连接`。
- 测试 3 依赖 Electron 原生右键菜单为唯一菜单项“移除失效置顶”/“Remove Stale Pin”；若 `{ENTER}` 未生效会回退 `{DOWN}{ENTER}`（同菜单及重开菜单）；真实菜单焦点/键盘选择行为由汇总者实机验证。
- 测试 4 依赖 stub 终端在 `wsl.exe --exec` 下执行并写 marker，以及隔离 profile 中 VS Code 的 `workspaceStorage` 路径/扩展 memento 格式（`User/workspaceStorage/*/state.vscdb` key `lobmag.opencode-wsl-vscode-sidebar` JSON）；真实终端创建、面板显示与截图由汇总者实机验证。当前未实现/验证点击会话后的其他终端行为或 `workspaceStorage` 之外的状态。
