# tools/ui-remaining（阶段 1：仅测试 1「空区占位行」）

面向 v0.3.0 computer use 剩余验收项的隔离自动化 harness。当前阶段**只交付并运行第 1 个测试「空区占位行」**：在隔离 VS Code profile 中安装 `release/opencode-wsl-vscode-sidebar.vsix`，连接本机 mock OpenCode 服务，打开 OpenCode 侧栏并通过 CDP 断言：

- Windows 分区显示空区占位 `没有 Windows 项目` 或 `No Windows projects`；
- 项目 `ui-fixture` 可见（位于 WSL 分区）；
- 不出现 `没有 WSL 项目` / `No WSL projects`；
- 保存证据截图 `01-empty-section.png`。

其余 3 个场景（离线/降级不清理、stale 行右键菜单、点击会话启动终端）按“完成一个测试的设计 → 执行 → 再继续下一个测试”的串行方式留待后续阶段，本阶段**不实现、不执行**。共享基础能力（mock 服务、`win.sh`/`win.ps1`、CDP 助手、隔离 profile/settings 准备、清理）已就位。

## 文件

- `mock-opencode.mjs`：Node 24 纯内置 HTTP/SSE mock OpenCode（`127.0.0.1:${PORT:-49831}`，Basic auth `opencode` / `fixture-secret-password`），固定 WSL 路径 fixture 项目/会话，支持 `/api/info`、`/api/session`、`/api/session/<id>`、`/api/project`、`/api/session/active`、`/api/event`（`server.connected` + 5s heartbeat），401 与 404，SIGTERM/SIGINT 干净关闭连接/定时器。
- `win.sh`：WSLInterop 包装（`unshare -Urm` + 注册 `binfmt_misc` + `exec "$@"`），供 WSL 调用 Windows PowerShell/`code.cmd`/`Code.exe`。
- `win.ps1`：Windows PowerShell 驱动（`install`/`launch`/`activate`/`keys`/`paste`/`close`/`screenshot`）。`launch` 会在子进程环境设置 `WSLENV=XDG_STATE_HOME` 与 `XDG_STATE_HOME=<state dir>`，使用隔离 `--user-data-dir`/`--extensions-dir`/`--remote-debugging-port`/`--disable-workspace-trust`/`--remote wsl+<distro> <workspace>`。所有窗口操作按标题子串精确匹配，不触碰真实窗口。
- `run.mjs`：阶段 1 入口，自包含准备 `/tmp/opencode/ui-remaining/` 工作区、mock service.json、隔离 profile（Windows Temp）与截图证据，启动 mock → 安装 VSIX → 启动隔离窗口 → 打开 OpenCode 视图 → CDP 断言测试 1 → 清理。
- `README.md`：本文件。

## 前置条件

- Node 24（当前位于 `~/.local/bin/node`；`/usr/bin/node` 为 v18）：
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

退出码：测试 1 通过为 `0`，失败为 `1`（失败时打印 body 文本片段、`.monaco-list-row` 行与 `failure-test1.png`，保留证据目录）。脚本会等待 VS Code 启动与 OpenCode 视图渲染（CDP 目标等待最多 60s，断言轮询 30s）。

### 可选环境变量覆盖

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `UI_REMAINING_VSIX` | `<repo>/release/opencode-wsl-vscode-sidebar.vsix` | 待安装 VSIX |
| `UI_REMAINING_OPENCODE_PORT` | `49831` | mock 服务端口（同时写入隔离 `service.json`） |
| `UI_REMAINING_CDP_PORT` | `9333` | 隔离窗口远程调试端口 |
| `UI_REMAINING_DISTRO` | `WSLU2404` | VS Code `--remote wsl+<distro>` 与设置 `opencodeProjects.distro` |
| `UI_REMAINING_WORKSPACE` | `/tmp/opencode/ui-remaining/ui-remaining-workspace` | 打开的 WSL 工作区（窗口标题取其 basename） |
| `UI_REMAINING_TITLE` | 工作区 basename（`ui-remaining-workspace`） | 窗口标题匹配子串 |
| `UI_REMAINING_WIN_TEMP` | `C:\Users\admin\AppData\Local\Temp` | Windows Temp（隔离 profile/ext/tools 所在目录） |
| `UI_REMAINING_CODE_EXE` | `C:\Users\admin\AppData\Local\Programs\Microsoft VS Code\Code.exe` | Windows VS Code 可执行文件 |
| `UI_REMAINING_CODE_CMD` | `<Code.exe 目录>\bin\code.cmd`（回退 `<目录>\code.cmd`） | Windows `code.cmd` |

## 隔离与副作用

- 创建 `/tmp/opencode/ui-remaining/{ui-remaining-workspace,state/opencode/service.json,evidence}` 与 stub `/tmp/opencode/ui-remaining/fake-opencode.sh`；只监听 `127.0.0.1:49831`（或覆盖端口）。
- 隔离 profile/extensions 位于 Windows Temp 的 `ui-remaining-profile` / `ui-remaining-ext`，每次运行前关闭标题含 `ui-remaining-workspace` 的遗留隔离窗口并清理重建；预写 `User/settings.json`（`opencodeProjects.opencodePath` 指向 stub、`opencodeProjects.distro`、关闭欢迎页/信任提示等）。
- 运行时会将 `win.ps1` 与 VSIX 复制到 Windows Temp 的 `ui-remaining-tools` 以便 Windows PowerShell 访问。
- 只关闭标题含 `ui-remaining-workspace` 的窗口；不操作真实窗口 `opencode-wsl-vscode-sidebar [WSL: WSLU2404]`，不停止真实 OpenCode 服务，不读写真实 `~/.local/state/opencode`。
- `finally` 关闭隔离窗口、停止 mock 服务、`pkill -f /tmp/opencode/ui-remaining/fake-opencode.sh`（仅精确 stub 路径）；保留 `/tmp/opencode/ui-remaining/evidence` 与隔离 profile 供排错。

## 证据路径

- 截图：`/tmp/opencode/ui-remaining/evidence/01-empty-section.png`（失败时另有 `failure-test1.png`）。
- 运行日志：标准输出/错误（包含 `[win] ...` 调用、`PASS/FAIL` 摘要与 `EVIDENCE:` 路径）。

## 已知限制

- **阶段 1 未运行完整 GUI**：P1 阶段禁止启动/操作共享桌面，因此只做了 `node --check`、`bash -n`、PowerShell 静态审阅与 mock 服务 HTTP/SSE 本地自测；真实窗口流程由汇总者在合并后串行运行。
- 依赖本机 Windows VS Code 与默认 WSL 发行版 `WSLU2404`（可用环境变量覆盖）；若真实 VS Code 窗口标题不含工作区 basename、或 Activity Bar/命令面板 DOM 结构变化，`ensureOpenCodeView` 可能需要调整。
- 当前阶段不覆盖离线/降级不清理、stale 行右键菜单、点击会话启动终端与 `state.vscdb` 读写；这些按后续阶段逐个设计、执行、验证后再加入。
