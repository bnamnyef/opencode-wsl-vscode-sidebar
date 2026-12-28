# opencode-wsl-vscode-sidebar 实施计划

- 状态：v0.1.0、v0.2.0（路径分类与悬停快捷动作）、v0.2.1（中文界面本地化）、v0.2.2（修复更多会话 QuickPick 未批准 API）、v0.2.3（新窗口自动打开 WSL 与 OpenCode 终端）与 v0.3.0（Windows/WSL 上下双树、项目/会话置顶与最近 6）已实现（AC-12、AC-35 待验收；v0.2.1 中文界面已验收；v0.2.2 真实界面验收已完成；v0.2.3 真实新窗口验收已完成；v0.3.0 的 AC-41、AC-53 已通过真实 Windows VS Code computer use 自动化测试验收；v0.4.0–v0.5.0 尚未实现；原方案经 11 份独立方案 + 5 份交叉审阅收敛）
- 日期：2026-12-28
- 项目目录：`/home/lobmag/projects/opencode-wsl-vscode-sidebar`
- 行为参考：OpenCode TUI 插件 `opencode-projects-sidebar`（本机历史参考，不随仓库分发）
- 目标环境：Windows 侧 VS Code（本地 UI 扩展宿主）+ WSL 内的 OpenCode 2.6.7

## 1. 目标

做一个 VS Code 扩展，在 Activity Bar 的原生树里展示 OpenCode 的

```text
Projects
  项目 A                       2h
    会话 1                     2h
    会话 2                     5h
  项目 B                       1d
  …
  Show all 59 projects
```

点击会话时，**只打开一个新的 VS Code 集成终端，并直接进入该会话**。不打开会话内容页，不修改会话，不弹出 webview。

主链路：

```text
Windows VS Code 侧栏
  → 通过 wsl.exe 读取 WSL 内的 OpenCode 服务地址/密码
  → Windows 扩展宿主直连 127.0.0.1 的 OpenCode HTTP/SSE 服务
  → 点击会话 → wsl.exe 在指定目录启动 opencode --session <id> 的新终端
```

## 2. 范围

### 2.1 第一版要做

- 原生 `TreeView`：Projects → sessions，放在 Activity Bar 的 OpenCode 容器中。
- 默认显示最近 6 个项目；项目折叠时最多 3 条会话，展开时最多 10 条。
- 拉取全部非归档根会话，保证 `Show all` 名副其实。
- 当前项目置顶并自动展开；用户手动折叠后保持折叠，直到当前项目变化。
- 展开/折叠状态、`Show all` 状态持久化。
- 会话运行状态点、相对时间、tooltip。
- `… N more` 用 QuickPick 列出该项目会话（QuickPick 项只使用 VS Code 稳定 API 字段，项目路径显示在 `detail` 行），选择后启动终端。
- 点击会话：启动前校验会话存在；打开新的 WSL 集成终端进入该会话。
- 加载、空、首次连接失败、离线保留旧数据等状态与 Retry 入口。
- 两个设置：WSL 发行版、WSL 内 `opencode` 路径覆盖。
- 打包为 VSIX，安装到 Windows VS Code。

### 2.2 第一版不做

- 会话内容/聊天记录展示、webview、Markdown 渲染。
- 发消息、权限审批、中断执行。
- 新建、重命名、归档、删除会话。
- 工作区文件夹 → WSL 路径映射。
- 推断用户在终端 TUI 里切换到了哪个会话（扩展只看得到自己启动/聚焦的终端，不能可靠知道 TUI 内部导航）。
- 自动启动/重启 OpenCode 服务。
- 多发行版聚合同一会话、远程服务器、SSH、隧道/中继。
- 目录树搜索框、自定义快捷键、通知中心、状态栏。
- Windows UI 自动化测试、CI、Marketplace 发布。

### 2.3 v0.2.0 增量范围（路径分类与悬停快捷动作）

- 实现项目行与会话行的悬停/右键快捷动作：在当前窗口终端中打开、在新窗口中连接；动作只打开目录，不启动会话、不写 `lastSessionID`、不改变展开与 `showAll`。
- 实现路径分类器：`/mnt/<单个 ASCII 字母>` 与原生盘符路径映射为 Windows 路径；绝对 POSIX、`~`、`~/...`、`/mnt/wsl*`、`/mnt/cc`、`/mnt/foo` 归 WSL；空、全空白、相对、任意 `..` 段、`~user`、UNC、盘符相对、C0/C1/U+2028/U+2029/BiDi/零宽为 invalid。
- 实现目录动作核心决策与 VS Code 薄适配：Windows 本地终端/本地文件夹；WSL 目标发行版只读解析、Remote-WSL 检测、`~` 目标发行版内静态脚本展开、已连接同发行版远端终端、未连接当前窗口 `openFolder(forceReuseWindow)` + `opencodeProjects.pendingDirectoryOpen`（30000 ms TTL）、新窗口 `openFolder(forceNewWindow)`。
- 运行期检查工作区信任与虚拟工作区（`vscode-remote` 不判虚拟）；保留既有视图 ID、6 命令、2 设置与主点击行为。
- 本版本不实现：双树（v0.3.0）、项目/会话置顶与最近 6（v0.3.0）、终端会话检测与高亮（v0.4.0）、启动失败自动恢复（v0.5.0）。

### 2.4 v0.3.0 增量范围（上下双树 + 置顶与最近 6）

- 单树视图 `opencodeProjects.projects` 固定根分区 `section:windows` → `section:wsl`，空区显示 `No Windows projects` / `No WSL projects`，全局状态行在前、逐项 stale 清理行与 footer 在后，两区共享同一快照/刷新/展开/`showAll`/pins/current/状态。
- 独立持久化 `opencodeProjects.pins = { version: 1, projects, sessions }`（`src/core/pins.ts`）：项目按 canonical、会话按 ID 匹配；解析去重过滤非法项并防御上限 1000/20000；旧 `opencodeProjects.prefs` 形状与解析不变。
- 项目排序：置顶当前 → 其余置顶（updated 倒序、同值 canonical 升序）→ 非置顶当前 → 其余（updated 倒序、同值 canonical 升序）；每区最近 6 仅统计非置顶非当前，置顶与当前不占额；会话置顶块在前、不占折叠 3/展开 10 配额，`hidden` 只计被截断非置顶会话；全局 QuickPick 不因置顶重排。
- 失效置顶仅在 `live` 且非截断快照逐项输出 `stalePin:project:<key>`/`stalePin:session:<id>` 行与 `×`（`opencodeProjects.removePinnedItem`）；loading/discovering/recovering/degraded/error 或截断只安全隐藏；render/live 不自动静默 prune，仅用户 `×` 或置顶/取消置顶写入时 prune 并持久化。
- 新命令 `pinProject`/`unpinProject`/`pinSession`/`unpinSession`/`removePinnedItem`：inline 与右键菜单、精确 contextValue、`commandPalette when:false`、取消置顶 `$(close)`；打开动作正则继续覆盖 pinned/unpinned；纯逻辑 `src/core/pin-commands.ts` 统一参数（TreeNode/row/字符串，严格 `row.kind` 校验与 stale kind+标识）、合格性、no-op 与 live 非截断 prune 决策，操作不触发展开、不调 `openSession`、不写 `lastSessionID`、不改 `showAll`。
- 规格：新增 `docs/specs/dual-tree-sidebar.md`（AC-36..AC-41）、`docs/specs/pinning-and-recent-projects.md`（AC-42..AC-51、AC-53）；重写旧 spec AC-2/AC-3、补充 AC-11/非目标/边界/接口/可观测性/开放问题/验证记录/变更记录。
- 本版本不实现：终端会话检测与高亮（v0.4.0）、启动失败自动恢复（v0.5.0）。

## 3. 已验证事实（OpenCode 2.6.7）

这些事实来自本轮实测与文档核对，实现时以此为准：

- 服务注册文件：`~/.local/state/opencode/service.json`，包含 `{id, version, url, pid, password}`。当前 URL 为 `http://127.0.0.1:49374`，端口可能随重启变化，不能硬编码。
- 鉴权：HTTP Basic，用户名固定 `opencode`，密码来自 `service.json`。
- 当前 WSL 使用 `networkingMode=mirrored`；Windows 的 `curl.exe` 已验证可访问 WSL 服务，SSE `/api/event` 也可从 Windows 接收。
- 会话列表：
  ```http
  GET /api/session?limit=200&order=desc&parentID=null&archived=false
  ```
  - 返回 `{ data: Session[], cursor: { previous, next } }`，跨所有项目返回。
  - `parentID=null` 只返回根会话；不传会包含子会话。
  - 当前库约有 545 条会话、473 个根会话；`limit=10000` 可一次返回全部，且游标可继续翻页。
  - 200 条窗口会隐藏更老的项目，因此第一版必须翻页拉全量根会话。
- 项目列表：`GET /api/project` 返回裸数组（不是 `{data}`）。当前约 69 个 project ID、59 个 canonical 路径，其中包含 `{id:"global", canonical:"/"}`。很多项目没有 `name`，名称回退到 canonical 的 basename。
- 分组必须在 canonical 路径上，而不是 projectID 上：同一 checkout 可能对应多个 projectID。会话的项目取 `session.projectID → project.canonical`，缺失时回退 `session.location.directory`。
- 运行状态：`GET /api/session/active` 返回 `{data: {<sessionID>: {type: "running"}}}`。
  - 这是运行状态的唯一权威来源。
  - 它包含子会话，必须与可见的根会话 ID 取交集。
  - 不能用 `outcome`、`time.idle`、`time.busy` 推断“正在运行”。
- 事件流：`GET /api/event`
  - 只订阅需要的类型，使用**重复的** `types=` 查询参数；逗号分隔会返回 400。
  - 不订阅时约 75 事件/秒，主要是 `session.text.delta` / `reasoning.delta`，会淹没慢消费者。
  - 已验证可用的事件类型：`session.created`、`session.renamed`、`session.deleted`、`session.archived`、`session.unarchived`、`session.moved`、`session.execution.started`、`session.execution.succeeded`、`session.execution.failed`、`session.execution.interrupted`、`project.updated`。
  - 帧格式为 `data: <JSON>\n\n` 加 `: heartbeat` 注释；没有 `event:` 行。事件对象为 `{id, created, type, location?, data, durable?}`。
  - 事件流是 live-only，不重放；重连后必须全量对账。
- 终端命令：
  - `wsl.exe -d <distro> --cd <dir> -- opencode --version` 在非登录环境下会失败：`opencode` 位于 `~/.local/bin/opencode`，不在非交互 PATH 中。
  - 绝对路径 `/home/lobmag/.local/bin/opencode` 已验证可用（`--` 和 `--exec` 均可）。
  - `opencode --help` 明确说明：`--session <id>` 会继续已有会话，**ID 不存在时会新建会话**。所以点击时必须先校验 ID 仍存在。
  - 同一会话同时开两个 TUI 客户端是否安全尚未验证，必须在写 UI 前做限时验证。
- 工具链：WSL 内有 Node 24、npm、pnpm；`node --test` 可直接运行 `.ts` 测试（现有插件 11 个测试可零依赖运行）。Windows 侧已安装 VS Code 1.143，Windows 扩展目录为 `/mnt/c/Users/admin/.vscode/extensions`，Windows `code.cmd` 可安装 VSIX。

## 4. 关键决策

### 4.1 点击会话：每次新开终端，但先验证安全性

用户选择 B：“只打开一个新终端并进入该会话”。默认实现为**每次点击创建一个新终端**，不复用。

但同一会话是否允许多个 TUI 同时接入尚未证明，所以设一个前置验证（见第 8 节 S1）：

- 验证通过：保持“每次点击新开终端”。
- 验证失败（出现输入争抢、重复执行、消息丢失、退出一个影响另一个等）：改为**每个会话只保留一个由扩展管理的活动终端**，再次点击聚焦已有终端；关闭后再点才新建。并向用户明确说明这是基于安全性对 B 的收窄。

无论哪种情况，都加一个很短的重复点击防抖（例如同一会话 500 ms 内只响应一次）。

### 4.2 启动前校验会话存在

- 点击时先 `GET /api/session/{id}`（并在本地校验 `id` 格式，例如 `^ses_[A-Za-z0-9_-]+$`）。
- 返回 404/不存在：不启动，提示“会话已不存在”，并触发刷新。
- 服务离线：也不启动终端（无法确认 ID 是否仍然存在，可能误建新会话），提示先恢复连接。
- 校验与启动之间仍有一个很小的竞态窗口，接受此限制。

### 4.3 数据窗口：翻页拉全量

- 会话列表使用 `limit=1000`（或类似合理页大小）并跟随 `cursor.next` 翻页直到为空，带一个安全上限（例如总条数上限，超过则在侧栏显示截断提示）。
- 保留客户端过滤：丢弃 `parentID` 为真的会话、`time.archived !== undefined` 的会话、空 key 和 `/`。
- `Show all N projects` 的 N = 至少有一条合格根会话的项目数，不包含零会话项目和 global。
- 仍保留 6/3/10 的显示限制；这些是展示规则，不影响全量数据。

### 4.4 “当前项目”的唯一定义

- 当前项目 = **本次 VS Code 窗口中最后从该侧栏启动的会话所在项目**。
- 按工作区持久化（记录 lastSessionID，项目由快照推导；会话消失则回退）。
- 当前项目置顶并自动展开；没有记录时按最近更新时间排序，自动展开最上面的项目，但不标记为“当前”。
- 不跟踪编辑器焦点，不跟踪终端焦点，不推断终端内导航，不做 Windows/WSL 路径匹配。
- 会话在项目内只按 `time.updated` 倒序；不给会话做“当前”置顶/高亮。
- 当前项目变化时树可以重排（这是 TUI 插件的置顶语义）；焦点切换、选中、定时刷新不引起重排。

### 4.5 `… N more`

- 只在项目展开且 `hidden > 0` 时出现。
- 点击打开 QuickPick，列出该项目的全部会话（最新在前，显示相对时间和运行状态），不限于被截断的几条；选中后走同一套“校验 + 启动终端”逻辑。
- 不在树内联展开全部会话：会突破 10 条限制，项目会话很多时树会变得不可用。

## 5. 技术设计

### 5.1 扩展形态

- 暂定标识：publisher `lobmag`，extension name `opencode-wsl-vscode-sidebar`，显示名 “OpenCode WSL Sidebar”。
- `extensionKind: ["ui"]`：必须在 Windows 本地扩展宿主运行，即使当前窗口是 Remote-WSL 也优先本地执行。
- `main: "./dist/extension.js"`；`engines.vscode: "^1.100.0"`（以本机 VS Code 1.143 为准，`@types/vscode` 与 `engines` 对齐）。
- 视图容器放 Activity Bar，视图类型为 `tree`，视图名 `Projects`；通过 `onView:opencodeProjects.projects` 激活，不打开侧栏就不调用 `wsl.exe`。
- 不使用 webview，不引入运行时 npm 依赖。

### 5.2 连接与发现（`wsl.ts` + `api.ts`）

- 设置 `opencodeProjects.distro`：空字符串表示使用 WSL 默认发行版；显式设置时所有调用都带 `-d <distro>`。
- 读取服务信息：
  ```text
  wsl.exe [-d <distro>] --exec sh -c 'cat "${XDG_STATE_HOME:-$HOME/.local/state}/opencode/service.json"'
  ```
  解析 JSON 后调用 `GET /api/info` 校验服务身份/连通性；缓存到内存。
- 解析 `opencode`：
  - 设置 `opencodeProjects.opencodePath` 非空时直接使用，并校验为 WSL 内绝对路径。
  - 否则用登录 shell 解析一次：
    ```text
    wsl.exe [-d <distro>] --exec bash -lc 'command -v opencode'
    ```
    返回 `/home/lobmag/.local/bin/opencode` 之类的绝对路径。
- 读取服务文件、解析二进制路径都用 `child_process.execFile`，传参数数组；设置 10–15 秒超时；不要拼接 shell 字符串。
- HTTP 用 Node 内置 `http`/`https` 模块（避免代理与流式响应意外），放在 `api.ts`；Basic auth header 为 `Authorization: Basic base64("opencode:<password>")`。
- `wsl.ts` 负责“如何发现”（进程执行、读 `service.json`、解析 `opencode` 路径、用 `GET /api/info` 校验并缓存 + `invalidate`）；`api.ts` 只做传输（单次请求/翻页/预检/打开单条 SSE 连接，不做重连）。
- 不在日志、通知、错误对象、tooltip、设置中输出密码或 Authorization 值。
- 需要重新发现的时机：激活、手动刷新、401、连接被拒、SSE 断开、`service.json` 指向的服务不可达；这些时机由 `coordinator.ts` 调度，重新发现失败时保留旧快照并显示离线状态。

### 5.3 快照与刷新状态机（`coordinator.ts`）

状态：`discovering → loading → live ⇄ degraded`，另有 `error`（首次加载失败）。

- 定时器归属：本节所有网络/连接/刷新定时器（事件去抖、重连退避、心跳看门狗、周期对账）都由 `coordinator.ts` 统一持有；`api.ts` 只做单次连接和单请求超时，不含退避/看门狗。相对时间的本地 60 秒重绘是 `tree.ts` 的 UI 定时器，不触发任何请求。
- 一次快照并发请求：会话（翻页合并）、项目、`/api/session/active`。
- 仅当请求代号仍是最新时才原子提交；旧请求结果直接丢弃。
- `runningIDs = active IDs ∩ 快照中的可见根会话 IDs`。
- 单飞刷新：刷新中再来事件只标脏，当前刷新完成后再补一次；SSE 事件去抖 500 ms。
- 事件处理：
  - 只订阅 3 节列出的事件；`session.execution.*` 等所有相关事件都视为“需要重新对账”，不做本地乐观 running 更新。
  - 连接建立/重连收到 `server.connected` → 全量对账并清除重连退避。
  - 断流：1s → 2s → 4s … 上限 30s 的指数退避 + 抖动；重连成功后重新订阅并全量对账。
  - 心跳看门狗：约 60–90 秒没有任何字节则主动断开重连。
  - 兜底对账：`live` 时每 60 秒一次；`degraded` 时每 15 秒一次；窗口重新获得焦点时也可触发一次。
  - 相对时间用本地 60 秒定时器重绘，不请求服务。
- 不订阅 `session.text.delta` / `reasoning.delta` 等高频内容事件。
- 页面加载期间保留旧树；新快照成功后一次性替换，不闪空、不重置滚动位置。

### 5.4 数据归一与行模型（`contract.ts` + `model.ts` + `presenter.ts`）

- `contract.ts` 是唯一理解线上 JSON 的地方（`/api/session`、`/api/project`、`/api/session/active`、`/api/event`、`/api/info`），负责归一化：
  - `SessionLike` 至少需要：`id`、`projectID`、`parentID?`、`title?`、`location.directory`、`time.updated`、`time.archived?`。
  - `ProjectLike`：`id`、`canonical`、`name?`。
  - 过滤 `parentID` 为真、`time.archived !== undefined`、空 key 与 `/`。
  - `assembleSnapshot` 纯函数：跨页按 session id 去重、安全上限/截断标记、`runningIDs = active IDs ∩ 快照中的根会话 IDs`。裸线上响应不离开 `contract.ts`。
- `model.ts` 保留现有插件的纯函数语义，尽量少改：
  - `basename`、`timeAgo`、`mergeSessions`、`groupSessions`、`buildSidebarModel` 尽量原样移植。
  - 分组 key 用 canonical 路径，不用 projectID。
  - 每个项目内会话按 `time.updated` 倒序；项目按 `updated` 倒序；当前项目置顶。
  - `timeAgo` 保持原格式：`now`、`Nm`、`Nh`、`Nd`、`Nmo`、`Ny`。
  - 只增加领域类型与少量纯函数：`lastSessionID → 当前项目 key`、全量数据下的 hidden 计数。
  - 不把树行标签、图标、tooltip、QuickPick 结构或线上 DTO 塞进 `model.ts`。
- `presenter.ts` 负责纯视图行（不导入 `vscode`）：
  - 项目行、会话行、`… N more` 行、底部切换行、状态行（首次失败/离线/重试）的稳定 id、标签、相对时间、图标种类与动作 ID。
  - 项目内“全部会话”与全局 QuickPick 的行数据。
  - 运行状态仅影响图标和 tooltip，不影响排序。

### 5.5 侧栏（`tree.ts`）

使用 `window.createTreeView`（不是只注册 `TreeDataProvider`），以便设置 `message`、`description`/`badge` 并调用 `reveal`。`presenter.ts` 决定“有哪些行、id 和动作是什么”，`tree.ts` 只负责把行描述映射成 `TreeItem`、维护视图状态、处理用户展开/折叠回写和 `reveal`。

- 项目行：
  - `label` = 项目名称（`project.name?.trim()` 优先，否则 `basename(canonical)`；同名项目用 tooltip 中的 canonical 区分）。
  - `description` = `timeAgo(group.updated)`。
  - `tooltip` = canonical 路径。
  - `collapsibleState` = 按本项目的展开状态；点击/Enter 只做展开或折叠，不启动终端。
  - 当前项目：名称前/行内加轻量标记（如 `●` 或 `ThemeIcon` 强调色），并在排序中置顶。
- 会话行：
  - `label` = 清理控制字符后的标题，空标题显示 `(untitled)`。
  - `description` = 相对时间。
  - `iconPath`：运行中 `ThemeIcon("circle-filled", "charts.green")`（或等效强调色）；空闲用更淡的圆点图标。
  - `tooltip`：完整标题、项目路径、运行状态、操作提示。
  - `command` = 内部命令 `opencodeProjects.openSession`，参数包含 session ID。
  - 不要用 `onDidChangeSelection` 启动终端：键盘上下移动选中行不能开终端。
- 合成行：
  - `… N more`：仅在项目展开且 `hidden > 0` 时作为项目子节点；点击打开该项目 QuickPick。
  - 底部 `Show all N projects` / `Show recent 6`：仅当 `totalProjects > 6`；点击切换 `showAll` 并持久化。
- 运行状态、相对时间、选中/展开的刷新均保持节点 `id` 稳定（例如 `project:<canonical>`、`session:<id>`、`more:<canonical>`、`footer:showAll`），避免树状态丢失。
- 加载/错误/空：
  - 首次加载：`TreeView.message = "Loading sessions…"`（或等价文案）。
  - 首次失败：树里显示可点击的 `OpenCode unavailable · Retry` 行，tooltip 放简短错误原因；不弹模态框。
  - 空：`No recent sessions`。
  - 已有数据后失败：保留旧树，在顶部加 `Offline — showing last loaded sessions · Retry` 行。
- 展开/折叠实现注意点：
  - 监听 `TreeView.onDidExpandElement` / `onDidCollapseElement`，把**用户操作**写入持久化展开集合。
  - 用 `reveal(currentProjectNode, { expand: true, focus: false, select: false })` 在初始加载或当前项目变化时展开当前项目；给程序触发的展开/折叠加标记，避免覆盖用户偏好。
  - 当前项目被用户手动折叠后，后续刷新和定时重绘不得再次展开；当前项目变化后再自动展开。
  - 这个交互在 VS Code 原生树里最容易出问题，必须作为手工验收项。

### 5.6 终端启动（`launch.ts` + `terminal.ts`）

启动流程拆成两层：

- `core/launch.ts`：纯函数 `buildLaunchSpec(session, distro, opencodePath)` 生成终端名与 argv；共享用例 `openSession` 负责 ID 校验、点击去抖、存在性预检、构造启动规格、调用端口 `{ sessionExists, openTerminal, recordOpened, now }`，返回 `opened | invalid | missing | offline | failed` 等类型化结果。树、项目 QuickPick、全局 QuickPick 都只调用它。
- `vscode/terminal.ts`：实现 `openTerminal(spec)`（`createTerminal` + `show`，以及 S1 失败时的聚焦复用映射）；不读 API、不写持久化。
- `vscode/commands.ts`：注册/委托命令入口，把结果转成用户提示；实现 `recordOpened`，仅当终端成功创建并 `show()` 后写 `workspaceState.lastSessionID`。

默认策略（通过 S1 后）：

```ts
const terminal = window.createTerminal({
  name: `OpenCode · ${sanitizedTitle}`,
  shellPath: wslExePath, // path.join(process.env.SystemRoot!, "System32", "wsl.exe")
  shellArgs: [
    ...(distro ? ["-d", distro] : []),
    "--cd", session.location.directory,
    "--exec", opencodePath,
    "--session", session.id,
  ],
  cwd: Uri.file(os.homedir()), // 本地 Windows 路径，避免 Remote-WSL 把终端建到远端
  isTransient: true,
  iconPath: new ThemeIcon("terminal"),
});
terminal.show();
```

- `opencodePath` 必须是 WSL 内绝对路径；`session.id` 已通过正则与存在性校验；目录来自会话的 `location.directory`（会话可能位于 worktree，不一定是项目根）。
- 所有参数分别传递，不拼 shell 命令、不调用 `sendText`、不把标题/密码放入命令。
- `cwd` 传本地 `Uri.file(...)` 是让 Remote-WSL 窗口也把终端建在 Windows 侧的关键；本机默认窗口也应验证不出现多余行为。
- 终端名称中的标题要去除换行/控制字符并截断；重名由 VS Code 自行处理即可。
- 启动失败（`createTerminal` 抛错、二进制/目录不存在由终端退出码暴露）给短提示，不自动重试。
- 若 S1 失败，启用备用策略：`Map<sessionID, Terminal>` 记录扩展创建的终端；`onDidCloseTerminal` 清理；再次点击时 `show()` 已有终端，不新建；发行版或 `opencodePath` 改变时清空映射。

### 5.7 命令、配置与持久化

命令（名称可微调，ID 固定下来后写入 README）：

- `opencodeProjects.openSession`（内部命令，树节点调用；不出现在命令面板也可）
- `opencodeProjects.openSessionPicker`：全局 QuickPick，列出所有已加载会话（可搜索，显示项目/时间/运行状态），选择后启动终端；作为 TUI 插件 `Ctrl+O` / `open.menu` 在 VS Code 里的轻量等价物。
- `opencodeProjects.openMoreSessions`（内部命令，`… N more` 行调用）
- `opencodeProjects.refresh`
- `opencodeProjects.retry`
- `opencodeProjects.toggleShowAll`
- v0.2.0 新增 `opencodeProjects.openTargetCurrentWindow`（title `Open Target in Current Window Terminal`，icon `$(terminal)`）与 `opencodeProjects.openTargetNewWindow`（title `Connect Target in New Window`，icon `$(link-external)`）：不在命令面板显示；在 `view/item/context` 同时提供 inline 与右键条目，`when` 为 `view == opencodeProjects.projects && viewItem =~ /^opencode\.(project|session)(\.pinned)?$/`；项目行与会话行 `contextValue` 分别为 `opencode.project` 与 `opencode.session`；既有 6 命令 ID 保持。

设置：

- `opencodeProjects.distro`：string，默认 `""`；空 = WSL 默认发行版。
- `opencodeProjects.opencodePath`：string，默认 `""`；空 = 自动解析；非空必须是 WSL 内绝对路径。

持久化：

- `globalState`：`expanded`（canonical key 数组）、`showAll`（存于 `opencodeProjects.prefs`）。
- `globalState`：`opencodeProjects.pendingDirectoryOpen`（v0.2.0）：单条 `{ version: 1, authority, path, createdAt }`，TTL 30000 ms，单条覆盖旧值；当前窗口未连接目标发行版时写入，激活且同 authority、路径精确匹配且未过期时消费并清除，过期/不匹配/失败/无效清除且不打开。
- `workspaceState`：`lastSessionID`（用于推导当前项目）。只由 `commands.ts` 的 `recordOpened` 适配器在终端成功创建并 `show()` 后写入；当前项目每次由 `model.ts` 从它 + 当前快照推导，不单独落盘；悬停/右键目录动作不写该键。
- 设置与 Memento 由 `extension.ts` 读取并注入；`src/core/*` 不直接接触 `vscode` 或 `Memento`。
- 不读写 TUI 插件的 `lobmag.projects-sidebar.prefs`。
- 服务密码只存在内存，绝不进设置/状态/日志。

## 6. 项目结构

经 3 个子代理独立提案 + 交叉讨论后收敛为以下结构。

```text
opencode-wsl-vscode-sidebar/
├── package.json             扩展清单、命令、视图、设置、scripts
├── tsconfig.json
├── esbuild.mjs              单文件扩展打包脚本
├── .vscodeignore
├── .gitignore
├── README.md                安装、使用、限制、故障排查
├── PLAN.md                  本文件
├── media/
│   └── opencode.svg         Activity Bar 图标
├── src/
│   ├── core/                纯逻辑与 Node-only 能力：禁止导入 vscode
│   │   ├── model.ts         领域类型 + 移植的分组/排序/限制/timeAgo + 当前项目推导
│   │   ├── prefs.ts         展开/Show all/折叠当前项目 的状态迁移与存储值校验
│   │   ├── presenter.ts     纯行模型：树与 QuickPick 的 id/标签/图标种类/动作/合成行
│   │   ├── contract.ts      线上 DTO、字段归一化、assembleSnapshot（过滤/去重/上限/running 交集）
│   │   ├── sse.ts           纯增量 SSE 解析（分块、CRLF、心跳、多行 data）
│   │   ├── api.ts           单次请求：Basic HTTP、游标翻页、会话预检、打开单条 SSE 连接（不重连）
│   │   ├── wsl.ts           wsl.exe 执行、service.json/opencode 路径解析、/api/info 校验与缓存
│   │   ├── launch.ts        纯启动规格 + 共享 openSession 用例（校验、去抖、预检、启动、记录）
│   │   ├── paths.ts         v0.2.0：目标路径分类、虚拟工作区判定、~ 展开参数/输出、远程 URI
│   │   ├── directory-actions.ts v0.2.0：目录动作决策端口、发行版解析、pending 记录纯函数
│   │   ├── pins.ts          v0.3.0：独立 pins 解析/序列化/置顶切换/失效查找与清理（1000/20000 上限）
│   │   ├── pin-commands.ts  v0.3.0：置顶/清理参数提取、合格性与 no-op/prune 写入决策纯逻辑
│   │   └── coordinator.ts   唯一网络/连接/刷新定时器所有者：单飞、去抖、重连、看门狗、对账
│   └── vscode/              唯一允许导入 vscode 的目录
│       ├── extension.ts     组合根：读设置、构造并注入适配器、消费 pending、dispose
│       ├── commands.ts      命令注册/委托、消息提示、recordOpened 写入 workspaceState（置顶/清理薄适配）
│       ├── tree.ts          TreeDataProvider/TreeView：渲染、展开回写、reveal、message、contextValue、相对时间重绘
│       ├── pickers.ts       项目内与全局 QuickPick 适配；只返回选择，不直接启动；不使用 QuickPickItem.tooltip 提案字段
│       ├── terminal.ts      openTerminal：createTerminal/show、本地 cwd、S1 备用复用表
│       ├── directory-targets.ts v0.2.0：Uri/终端/openFolder/Remote-WSL/只读发行版/~/pending/警告薄适配
│       └── pins-store.ts    v0.3.0：opencodeProjects.pins 的 globalState 读写薄适配（读取校验/写异常容错、从不自动 prune）
├── test/
│   ├── architecture.test.ts 扫描 src/core，禁止 vscode 导入
│   ├── core/
│   │   ├── model.test.ts
│   │   ├── prefs.test.ts
│   │   ├── presenter.test.ts
│   │   ├── contract.test.ts
│   │   ├── sse.test.ts
│   │   ├── api.test.ts
│   │   ├── wsl.test.ts
│   │   ├── launch.test.ts
│   │   ├── paths.test.ts    v0.2.0：AC-27 路径分类/虚拟工作区/~ 展开/远程 URI
│   │   ├── directory-actions.test.ts v0.2.0：AC-28..AC-32、AC-34 与 pending
│   │   ├── manifest.test.ts v0.2.0/v0.3.0：AC-33/AC-34/AC-36..40/AC-48..50 清单与源码静态断言
│   │   ├── pins.test.ts     v0.3.0：AC-42/45/49/50 pins 解析/上限/置顶/失效清理
│   │   ├── pin-commands.test.ts v0.3.0：AC-33/42/45/48/49 参数提取/合格性/prune 门控行为
│   │   ├── pins-store.test.ts v0.3.0：AC-42/49/50 fake Memento 读写容错与序列化
│   │   └── coordinator.test.ts
│   └── support/
│       ├── builders.ts      session/project/snapshot/prefs 构造器
│       └── fakes.ts         可控时钟/定时器、假 API/SSE/发现/终端端口
├── tools/
│   └── ui-remaining/        v0.3.0 computer use 隔离自动化测试（mock-opencode.mjs、run.mjs、win.sh、win.ps1、README.md）
├── dist/extension.js        构建产物（gitignore）
└── release/                 VSIX 产物（gitignore）
```

### 6.1 依赖方向与职责边界

- `src/vscode/*` 可以导入 `src/core/*`；`src/core/*` 永远不导入 `vscode`、`src/vscode/*` 或 `extension.ts`。由 `test/architecture.test.ts` 扫描强制。
- `src/core` 全部可以在 Node 24 下用 `node --test` 运行；Node-only 的 `api.ts` / `wsl.ts` 也不接触 VS Code API。
- `model.ts` 尽量保持与 TUI 插件一致：领域类型、分组/排序/显示限制/`timeAgo` 和“lastSessionID → 当前项目”。线上 DTO 不进 `model.ts`，行标签/图标不进 `model.ts`。
- `contract.ts` 是唯一理解线上 JSON 的地方，输出归一化后的领域对象与 `assembleSnapshot` 的纯函数结果；`api.ts` 只做传输与翻页，裸线上响应不离开 `contract.ts`。
- `sse.ts` 只做字节流 → 帧（含心跳/注释标记），不做重连；`api.ts` 的 `openEventStream` 只发起单次连接并转发 open/frame/activity/closed，不含退避或看门狗。
- `coordinator.ts` 是唯一状态与网络定时器所有者：SSE 建立/断线重连退避、心跳看门狗、事件去抖、单飞快照刷新、请求代号、重连/周期对账、重新发现都由它调度。它只依赖注入的端口：`discover(force)`、`fetchSnapshot`、`sessionExists`、`openEventStream`、时钟/定时器。`wsl.ts` 只提供发现能力和缓存，不决定何时重新发现。
- `launch.ts` 是共享启动用例的唯一实现：树、项目 QuickPick、全局 QuickPick 都走它。端口为 `{ sessionExists, openTerminal, recordOpened, now }`，返回类型化结果（`opened | invalid | missing | offline | failed`），不弹 UI、不导入 `vscode`。
- `commands.ts` 是 VS Code 外壳：注册/委托命令、把启动结果转成提示；`recordOpened` 适配器只在终端成功创建并 `show()` 后写 `workspaceState.lastSessionID`。当前项目每次从它和快照推导，不另存。v0.3.0 的置顶/清理命令参数提取、合格性与 no-op/prune 决策位于纯逻辑 `core/pin-commands.ts`，`commands.ts` 只调用计划函数、写 `pins-store.ts` 并 render。
- `pins-store.ts` 是 `opencodeProjects.pins` 的薄存储适配：读取经 `parsePins` 校验且异常返回空 pins，写入经 `serializePins` 且吞掉 Memento 更新异常；读取/render 不自动 prune。
- `terminal.ts` 只实现 `openTerminal` 与 S1 备用复用映射；`tree.ts` 和 `pickers.ts` 不直接创建终端、不取数、不写持久化。
- `presenter.ts` 输出纯行描述（项目/会话/`… N more`/底部切换/状态行 + QuickPick 行）；`tree.ts` 和 `pickers.ts` 只把图标种类、命令 ID、文本映射成 VS Code 对象。
- `prefs.ts` 保持纯状态迁移；树适配器只上报用户展开/折叠事件，程序触发的 `reveal` 不写入用户偏好。
- 不设 `types.ts`（领域类型随 `model.ts` 导出）、`snapshot.ts`（并入 `contract.ts`）、`discovery.ts`（并入 `wsl.ts`）、`open-session.ts`（并入 `launch.ts`）、`utils.ts` 或桶文件（barrel）。
- 测试只覆盖 core 与纯逻辑；`src/vscode/*` 保持足够薄，由 S2 和 Windows 手工验收覆盖。所有测试共享的只有 `builders.ts` 和 `fakes.ts`，不等同于一个万能假世界。

### 6.2 关键取舍（交叉讨论结论）

| 议题 | 结论 |
| --- | --- |
| 目录扁平 vs 分层 | 采用 `src/core` + `src/vscode`，让“核心不依赖 VS Code”可被目录和测试直接约束 |
| SSE 重连/看门狗归谁 | 全部归 `coordinator.ts`；`api.ts` 只有单条连接和单次请求超时，避免连接与对账各有一套定时器 |
| 重新发现归谁 | `coordinator.ts` 决定何时 `discover(force)`；`wsl.ts` 提供机制和缓存 |
| 共享启动流程放哪 | `core/launch.ts` 的 `openSession` 用例 + 端口；不在 `tree.ts`、`pickers.ts` 里重复预检和计时 |
| 行文案/图标归谁 | `presenter.ts` 决定行模型与图标种类；`tree.ts` / `pickers.ts` 只映射成 `ThemeIcon`/命令 |
| `model.ts` 是否大改 | 不大改；新增展示规则放 `presenter.ts`，新增线上字段归 `contract.ts` |
| `commands.ts` 是否值得 | 保留；否则 `extension.ts` 会变成命令、提示和状态写入的杂项集合 |

## 7. 工具链、构建与打包

- 运行时依赖：无（只用 Node 内置模块 + `vscode` API）。
- 开发依赖：`typescript`、`@types/vscode`（与 `engines.vscode` 对齐）、`@types/node`、`esbuild`、`@vscode/vsce`。
- 测试：`node --test` 直接运行 `test/core/*.test.ts` 与 `test/architecture.test.ts`（Node 24 类型剥离；`test/support/*.ts` 不匹配 `*.test.ts` 通配；被测纯模块保持无 enum/namespace 等不兼容语法，相对导入可带 `.ts` 后缀）；不引入 `@vscode/test-cli`（它跑 Linux 扩展宿主，无法测试 `wsl.exe` 和 Windows 集成终端）。
- 类型检查：`tsc --noEmit`。
- 打包：esbuild `platform=node`、`format=cjs`、`target=node20`、`external:vscode`，输出单文件 `dist/extension.js`；`vsce package --no-dependencies`，`.vscodeignore` 排除 `src/`、`test/`、`node_modules/`、`*.map`、`dist/` 以外的源码等，只保留运行所需文件。
- npm scripts 至少包含：`test`、`typecheck`、`bundle`、`package`。`package` 先跑测试和类型检查再打包。
- 构建产物放 `release/` 并 gitignore。
- 安装：把 VSIX 复制到 Windows 本地路径，用 Windows 侧 `code.cmd --install-extension <Windows路径> --force` 安装，再在 VS Code 里 Reload Window。不要用 WSL 里的 `code` 包装器（会指向 Remote-WSL/VS Code Server）。
- 版本从 `0.1.0` 开始，只出私有 VSIX，不发布 Marketplace；`CHANGELOG.md` 可选，不阻塞第一版。

## 8. 实施顺序与限时验证

### S1：同一会话双 TUI 安全性（限时约 30 分钟，编码前必须做）

用一次性测试会话（不发无意义消息到用户真实会话），通过最终终端命令在两个终端打开同一会话：

- 两边是否显示同一会话、同一内容；
- 在一边输入是否干扰另一边；是否出现重复执行、排队提示、消息丢失；
- 关闭其中一个终端是否影响另一个或后台服务（服务 PID 不变）。

通过 → 采用每次点击新开终端。失败 → 采用一会话一活动终端（聚焦复用），并把结论和偏差写入 README/本计划。

**S1 结果（2026-12-25，通过）**：用一次性测试会话 `ses_d52822771ffeg56x7049JS2b9R` 在 tmux 中启动两个 TUI 客户端并接入同一后台服务：两边显示同一会话；分别从 A、B 发送一条短提示，两条提示与回复都同时出现在两边，没有重复执行或新会话；关闭 B 后 A 仍可用，后台服务 PID 保持 686 不变。测试会话已删除。结论：采用“每次点击新开终端”。

### S2：真实 Windows 扩展宿主中的终端启动（限时约 30 分钟）

用最小骨架（或 F5 Extension Development Host）从 Windows 侧调用 `createTerminal`，使用最终 argv 进入一个已知会话：

- 确认进入的是原会话，不是新建会话；TUI 可交互；`--cd` 生效。
- 验证路径含空格/非 ASCII、ID 不存在时预检返回 404 并被拦截。
- 验证 `--exec` + 绝对路径的最终参数顺序。若 `--exec` 有兼容问题，回退到已验证的 `--` 形式，但保持参数数组、绝对路径、不拼 shell。
- 若本机有 Remote-WSL 窗口，顺带验证终端仍创建在 Windows 本地（`cwd: Uri.file(...)`）；否则记为已知限制，不阻塞。

### 实施步骤

1. **骨架 + 纯模型**：`package.json`、`tsconfig`、`esbuild`、复制并跑通 `model.ts` / `prefs.ts` 与原有测试。
2. **连接层**：`wsl.ts`（发现服务、解析二进制、校验 `/api/info`、缓存）、`sse.ts` / `contract.ts` / `api.ts`（纯解析、归一化、单次 HTTP + 游标翻页 + 单条 SSE 连接）；先让只读冒烟测试对真实服务跑通。
3. **纵向主链路**：`coordinator.ts` 初始化快照 → `presenter.ts` + `tree.ts` 渲染项目/会话 → `launch.ts` 用例 + `terminal.ts` + `commands.ts` 点击启动终端。此时应已可在 Windows VS Code 中完成核心任务。
4. **实时与降级**：在 `coordinator.ts` 中补齐 SSE 过滤订阅、去抖单飞刷新、运行状态点、重连退避、心跳看门狗、保底对账、重新发现、离线保留旧树、错误行/Retry。
5. **交互补齐**：当前项目规则、展开持久化与自动展开、`Show all`、`… N more` QuickPick、全局 Open Session QuickPick、相对时间定时重绘。
6. **打包与验收**：`vsce package` → `code.cmd` 安装 → 按第 9 节手工验收；修完问题后更新 README 并产出最终 VSIX。

每一步都保持可运行；不要先做大型状态机或测试基础设施而推迟主链路。若某一步受阻超过约 30–45 分钟，先记录问题并优先保住“侧栏显示 + 点击进会话”的核心可交付。

## 9. 验收标准

### 自动化与静态检查

- `npm test` 全部通过，覆盖：
  - 移植的 11 个 model/prefs 测试；
  - 分组、过滤、全量 hidden 计算、当前项目排序（`model.test.ts`、`presenter.test.ts`）；
  - 线上 JSON 归一化、快照组装与 running 交集（`contract.test.ts`）；
  - SSE 分块/心跳/多行 data 解析（`sse.test.ts`），本地 `node:http` 服务器上的 Basic 鉴权、游标翻页、单条 SSE 连接（`api.test.ts`）；
  - 发现参数与失败路径（`wsl.test.ts`）；启动 argv 构造（含空格/Unicode/缺省 distro）、ID 校验与 `openSession` 结果（`launch.test.ts`）；
  - 快照单飞、事件去抖、重连/看门狗、最新代号、过期响应丢弃、重新发现与离线保留（`coordinator.test.ts`）；
  - `test/architecture.test.ts` 确认 `src/core` 没有导入 `vscode`。
- `npm run typecheck` 通过。
- `vsce package` 成功，VSIX 内不含 `src/`、`test/`、`node_modules/`、sourcemap。

### Windows VS Code 手工验收（必过）

1. 安装 VSIX 后 Reload Window，Activity Bar 出现 OpenCode 图标；首次加载有加载提示，随后出现 Projects 树。
2. 默认只显示 6 个项目；项目行显示名称和相对时间；折叠项目最多 3 条会话，展开最多 10 条。
3. `Show all N projects` 能显示全部有会话的项目，N 与真实项目数一致（不是 200 条窗口下的错误数字）；可切回 `Show recent 6`。
4. `… N more` 打开该项目 QuickPick，列出全部会话；选择后进入对应终端；Esc 不产生副作用。
5. 点击会话：只打开一个 VS Code 集成终端，不打开编辑器页/webview；终端进入原会话且带历史；不会新建会话。
6. 删除/失效的会话 ID 不会启动终端（被预检拦截并刷新列表）；服务离线时点击不启动并提示。
7. 当前项目在启动会话后置顶并自动展开；用户手动折叠当前项目后，后续刷新/计时不自动展开；切换到另一个项目后新当前项目自动展开；重载窗口后恢复。
8. 在 WSL 中触发一个有执行状态的会话：对应会话出现运行中图标，结束后消失，无需手动刷新；子会话运行不会误亮父会话。
9. 重启 OpenCode 服务（端口/密码变化）后，侧栏自动重新发现并恢复；杀死 SSE 连接后自动重连并对账；服务停止时保留旧树并显示离线/重试状态，启动服务后 Retry 可恢复。
10. 路径含空格、非 ASCII 字符的会话能正常开终端；终端命令中各参数未被 shell 重新解释。
11. 日志、通知、tooltip、设置中不出现服务密码；卸载/禁用扩展后无残留进程。
12. 若 S1 判定双 TUI 不安全：同一会话重复点击只聚焦已有终端，不产生第二个；关闭该终端后再点击才新建。

## 10. 主要风险与防护

| 风险 | 防护 |
| --- | --- |
| 非登录 PATH 找不到 `opencode`，终端秒退 | 登录 shell 解析绝对路径一次 + `--exec`/`--` 直接执行；保留 `opencodePath` 覆盖 |
| `--session` 会新建缺失会话 | 启动前 `GET /api/session/{id}` + ID 正则；离线拒绝启动 |
| 双 TUI 互相干扰 | 编码前 S1 验证；失败则退回复用终端并写明限制 |
| SSE 文本增量洪水 / 断流丢事件 | 只订阅白名单类型；去抖单飞；重连全量对账；定时保底 |
| 服务重启换端口/密码 | 发现结果只做缓存；401/断连/刷新时重读 `service.json`；不硬编码端口 |
| 200 条窗口隐藏项目 | 游标翻页拉全量根会话；设置安全上限并提示截断 |
| 树展开状态被刷新/定时器破坏 | 稳定节点 id；只 reveal 当前项目且仅在变化时；程序展开/折叠不写用户偏好 |
| 运行状态误判 | 只信 `/api/session/active` 与可见根会话交集；不用 outcome/time 推断 |
| 密码泄漏或命令注入 | 密码仅内存；参数数组；ID/路径校验；日志脱敏；不拼 shell 字符串 |
| 范围蔓延 | 不做 transcript/webview/会话管理/工作区路径映射；当前项目只由“最后启动”决定 |

## 11. 完成定义（DoD）

- 产出可安装的 Windows VS Code VSIX，并能按 README 安装。
- 第 9 节手工验收全部通过（S1 失败时按已声明的备用终端策略验收）。
- 代码、测试、README 已就位；没有未声明的运行时依赖或遗留调试输出。

## 12. 实施记录（2026-12-25）

- 代码结构按第 6 节落地：`src/core/*` 9 个模块、`src/vscode/*` 5 个模块、`test/core/*` 9 个测试文件与 `test/architecture.test.ts`。
- 核心层、运行层分别做了两份独立实现 + 第三评审 + 两份主写互审 + 合并；适配层由 C、A 各写一份，B 对比评审，C 主写合并、A 复核。
- 验证：`npm test` 164/164 通过；`npm run typecheck` 通过；`npm run bundle` 生成 `dist/extension.js`；`npm run package` 生成 `release/opencode-wsl-vscode-sidebar.vsix`（8 个条目：6 个扩展内容文件 + 2 个清单文件；无 `src/`、`test/`、`docs/`、`_ref/`、`.swarm/`、`_history/`、`PLAN.md`、sourcemap 或 `node_modules/`）。
- 更名前 VSIX 已安装到 Windows VS Code：`lobmag.opencode-projects@0.1.0`（`code.cmd --install-extension ... --force` 成功）。
- S1 通过：同一测试会话两个 TUI 客户端同时接入，分别发送提示后两边内容一致、无重复或新会话；关闭一个后另一个仍可用，服务 PID 不变；测试会话已删除。因此采用“每次点击新开终端”。
- S2 部分完成：PowerShell 经 `C:\Windows\System32\wsl.exe --cd /tmp/opencode --exec /home/lobmag/.local/bin/opencode --version` 返回 `opencode v2.6.7`；`GET /api/session/<不存在 ID>` 返回 404。真实 VS Code 窗口里的重载、树显示、点击会话开终端、自动展开、运行状态刷新与 Remote-WSL 本地终端仍需手工验收。
- 参考审阅（`_ref/` 10 个候选插件，3 个子代理各自全量审阅）采纳项：BiDi/不可见字符清洗、id/标题上限、离线不信 running、项目展开幂等、分页短页/空页终止与 cursor-only 续页、`service.json` 与 `/api/info` 的版本/pid 校验、`discover(true)` 取代旧 in-flight、SSE 以 `server.connected` 确认订阅、预检 offline 触发重新发现、`opencode` 可执行性验证、受信任工作区检查、dispose 清空凭据、补 `LICENSE`、`.vscodeignore` 排除 `_ref/**`、`.swarm/**`、`.worktrees/**`、`_history/**`、`docs/**`、`PLAN.md` 与 `QUESTIONS.md` 等。
- 参考审阅未采纳项：乐观 running/事件 stamp、持久化离线快照、终端复用/回执、double-read 稳定性、lazy tooltip、`sendText` 字符串启动、按终端名复用、旧协议/全量 SSE、自起服务等；理由是与当前“原生树 + 点击新终端”的目标无关或会引入更大风险。
- 参考实现未复制任何代码；`variants/` 已归档到 `.swarm/archive/variants-20261226.tar.gz`，保留为历史 swarm 记录，不进入仓库根或 VSIX。

## 13.1 v0.2.1 实施与验证记录（中文界面本地化）

- 规格：新增 `docs/specs/v021-localization.md`（AC-56）。
- 实现：`package.json` 版本 `0.2.1`、清单文案改用 `%key%` 占位符并声明 `"l10n": "./l10n"`；新增 `package.nls.json`/`package.nls.zh-cn.json`、`l10n/bundle.l10n.json`/`l10n/bundle.l10n.zh-cn.json` 与 `src/vscode/l10n.ts`；tree/pickers/commands/directory-targets/terminal 接入本地化辅助函数，动态会话标题与路径不进入翻译查找。
- 验证：`npm run check` 通过（207/207）；`check.py --git --language` 0 error / 0 warning；`npm run bundle`、`npm run package` 通过（VSIX 12 个条目、49.52 KB，包含 `package.nls*.json` 与 `l10n/bundle.l10n*.json`）；2026-12-27 将 `5b42600` 打包安装至 Windows VS Code 并 Reload Window 后，经截图/日志核对中文视图名“OpenCode: 项目”、中文命令标题、中文设置说明与树标签，exthost 日志无本扩展已知固定 key 的缺失本地化告警。

## 13.2 v0.2.2 实施与验证记录（修复更多会话 QuickPick 未批准 API）

- 规格：新增 `docs/specs/v022-more-sessions-fix.md`（AC-57）。
- 根因：`src/vscode/pickers.ts` 的 `toQuickPickItems` 在 QuickPick 项写入 `tooltip` 字段，该字段属于 VS Code 未批准的 `quickPickItemTooltip` API 提案；运行时 `showQuickPick` 校验失败抛错，被 `commands.ts` 的 `safe()` 转为 `OpenCode: command failed. Try refreshing.`。
- 修复：移除 QuickPick 项的 `tooltip` 字段及 `localizeTooltip` 导入；QuickPick 项仅保留稳定字段 `label`、`description`、`detail`、`iconPath` 与扩展字段 `row`；树节点 tooltip 的 `localizeTooltip` 保持不变；`package.json`、`package-lock.json` 与清单测试期望版本升至 `0.2.2`。
- 测试：新增 `test/core/pickers.test.ts`（2 个用例，使用 VS Code 桩模块加载真实适配层），先红后绿；全量 209 个测试通过。
- 验证：`npm run check`、`check.py --git --language`、`npm run bundle`、`npm run package`（12 个条目，49.67 KB）通过；真实 Windows VS Code 安装 `0.2.2` 并 Reload Window 后点击 `… N more` 打开 QuickPick、Escape 取消无副作用、选中会话进入终端，`renderer.log` 无 `quickPickItemTooltip`/`command failed` 新错误。

## 13.3 v0.2.3 实施与验证记录（新窗口自动打开 WSL 与 OpenCode 终端）

- 规格：新增 `docs/specs/v023-new-window-terminal.md`（AC-58、AC-59、AC-60）。
- 核心：`src/core/paths.ts` 新增 `windowsPathToWslPath`；`src/core/directory-actions.ts` 新增 `PENDING_TERMINAL_OPEN_KEY`/TTL/版本、`PendingTerminalOpen`、`buildOpenCodeTerminalArgs`、`parsePendingTerminalOpen`、`isPendingTerminalOpenFresh`、`consumePendingTerminalOpen` 与终端名称纯函数；新窗口分支在 `openFolder` 前写入记录，`now()`/写入/`openFolder` 失败时清除记录，当前窗口动作保持不变。
- 适配与激活：`src/vscode/directory-targets.ts` 实现新记录读写清除、`currentLocalFolders`、`resolveDistroForTerminal`、`resolveOpencodeForTerminal`、`createWslOpenCodeTerminal`（`wsl.exe` 为 `shellPath`、参数数组为 `shellArgs`、本地 cwd、`show()`）；`src/vscode/extension.ts` 激活时消费目录与终端 pending；`src/vscode/l10n.ts` 增加动态 blocked 模板本地化；`package.json` 版本 `0.2.3` 且 `activationEvents` 增加 `onStartupFinished`。
- 测试：新增 `test/core/pending-terminal.test.ts` 与目录动作/清单/路径测试，先 Red 后 Green；221 个测试通过。
- 验证：`check.py --git --language` 5 spec(s), 0 error / 0 warning；`npm run bundle` 生成 `dist/extension.js` 146.87 KB；`npm run package` 生成 VSIX（12 个条目，51.73 KB）；真实 Windows 安装 `0.2.3` 并 Reload Window 后，对 WSL 项目 `literature-reading` 与 Windows 项目 `WeChatArchive_v261114` 触发“在新窗口中连接目标”，新窗口分别打开远程/本地目录并通过 `onStartupFinished` 自动弹出 OpenCode 终端（无 `--session`），`pendingTerminalOpen` 清除、`lastSessionID` 不变、无本扩展新增错误。

## 13.4 v0.3.0 实施与验证记录（Windows/WSL 上下双树 + 项目/会话置顶与最近 6）

- 规格：新增 `docs/specs/dual-tree-sidebar.md`（AC-36 至 AC-41）与 `docs/specs/pinning-and-recent-projects.md`（AC-42 至 AC-51、AC-53）；重写旧规格 AC-2/AC-3、补充 AC-11、非目标、术语、边界、接口、可观测性与开放问题；初始 `draft`，实现与验证通过后转 `active`，AC-41/AC-53 保持手工未勾选。
- 范围：单 TreeView `opencodeProjects.projects` 固定 `section:windows` → `section:wsl`，空区占位 `No Windows projects` / `No WSL projects`，全局 footer 仅当两区合格项目总数大于 6；新增 `src/core/pins.ts` 与独立 `opencodeProjects.pins`（`{ version: 1, projects, sessions }`），项目/会话置顶排序、每区最近 6（置顶与当前不占额）、会话 3/10 配额（置顶不占、hidden 只计非置顶截断）、QuickPick 策略、逐项失效行 `stalePin:*` 与 `×`、不自动静默 prune、写入时按最新 `live` 非截断快照 prune；旧 `opencodeProjects.prefs` 形状不变。
- 适配与清单：`tree.ts` 支持 section/占位/stale 行、`getParent`、`extension.ts` 注入独立 `src/vscode/pins-store.ts`（读写容错、不自动 prune）；`commands.ts` 新命令 `pinProject`/`unpinProject`/`pinSession`/`unpinSession`/`removePinnedItem` 改为调用纯逻辑 `src/core/pin-commands.ts`（TreeNode/row/字符串参数、严格 `row.kind` 校验与 stale kind+标识、合格性、no-op 与 live 非截断 prune 门控）；`pins.ts` 无变化/无效/上限 set/toggle 返回规范化状态（干净输入保引用）；`pickers.ts` 置顶排序与标记；`l10n`/NLS 中英文完整（含 section `Windows`/`WSL` 标签）；`package.json`/`package-lock.json` 版本 `0.3.0` 与 `view/item/context` inline/右键菜单；保留视图 ID、既有 6 命令、2 设置、`capabilities`、`extensionKind` 与 `activationEvents`。
- 测试：新增 `test/core/pins.test.ts`、`test/core/pin-commands.test.ts`、`test/core/pins-store.test.ts`；更新 `model.test.ts`（当前不占 6、分区排序与配额矩阵、非数组 pins 防御）、`presenter.test.ts`（section 根结构/占位/footer 6/7/5+5/逐项 stale ×/contextValue/QuickPick、AC-47 折叠态约定与 `recovering` running flags）、`manifest.test.ts`（新命令/菜单/contextValue/版本/适配与 `pin-commands`/`pins-store` 静态断言，未放宽旧断言）；`prefs.test.ts` 旧断言不变。
- 验证（P3 收敛补丁后）：`npm run check`（Node 24）263/263 通过（263 tests / 263 pass / 0 fail）；`check.py --git --language` 7 spec(s), 0 error(s), 0 warning(s)；`npm run bundle` 生成 `dist/extension.js` 166.8kb；`npm run package` 生成 VSIX 12 个条目（57.25 KB），无 `src/`、`test/`、`docs/`、`.swarm/`、`.worktrees/`、sourcemap、`node_modules/` 或 `RequirementDocument.md`；详见 `docs/specs/pinning-and-recent-projects.md` 实现与验证记录。
- computer use 自动化验收（2026-12-28，真实 Windows VS Code 1.143 + Remote-WSL，安装 `0.3.0` VSIX 后使用 PowerShell/user32 + 截图 + `state.vscdb` 核对）：
  - AC-41 相关：重载激活记录 `onStartupFinished`/`onView:opencodeProjects.projects`；Windows 在上、WSL 在下固定；旧 `opencodeProjects.prefs` 6 项 `expanded` 与 `showAll=false` 在重载、展开/折叠两区项目、分区折叠/恢复、Show all 切换与整窗重启后保持；`Show all` 后显示 55 个项目且旧展开项保持，再切回最近 6；全局 QuickPick 跨 Windows/WSL 两区且 Escape 无副作用；刷新与重试命令执行正常、无本扩展新增日志错误；项目行点击仍只展开/折叠。
  - AC-53 相关：悬停内联 `$(pin)` 置顶/`$(close)` 取消置顶项目与会话，右键菜单“取消置顶项目/取消置顶会话”可用；pins 以 `{ version: 1, projects, sessions }` 持久化，整窗重载保持；置顶项目不占每区最近 6 名额；13 条会话项目折叠/展开配额与 2 条置顶会话验证置顶不占 10 条配额、`… N more` 只计非置顶（隐藏数 3→2→1）；注入失效 pins 后真实界面在 WSL 分区后/footer 前显示逐项 `stalePin` 行且不自动清理，点击内联 `$(close)` 后全部清除并持久化空 pins；测试结束恢复原始 prefs/showAll/pins。
  - 未直接观测：空区占位行（真实两区均有项目，自动化测试覆盖）、点击会话主行为（本次未创建真实会话终端）、离线/降级不清理（未停止用户 OpenCode 服务，自动化测试覆盖）、失效行右键菜单（内联 `×` 已验）；因此本次真实 profile 验收后 **AC-41、AC-53 继续保持 `[ ]`**；上述 4 项随后由下一条隔离 harness 自动化测试补齐并勾选。证据截图位于 `C:\Users\admin\AppData\Local\Temp\opencode-030-*.png`。
- computer use 剩余 4 项隔离自动化测试（2026-12-28，`tools/ui-remaining/`，轻量 swarm A/B：A `9b9c772` 保留为落选基线；B `f510ddb`、`c932105`、`b939ead`、`6af5a2d`、`632a9cb` 合并为 `a6525fd`）：
  - 隔离 VS Code profile/extensions（Windows Temp）+ mock OpenCode HTTP/SSE 服务（`127.0.0.1:49831`）+ CDP 断言，不触碰真实窗口与真实 OpenCode 服务；运行命令 `export PATH="$HOME/.local/bin:$PATH" && node tools/ui-remaining/run.mjs`，主工作区实测输出 `PASS 4/4`，证据截图位于 `/tmp/opencode/ui-remaining/evidence/`。
  - 测试 1 空区占位：fixture 仅 WSL 项目时真实隔离 VS Code 显示 `No Windows projects`/`没有 Windows 项目` 与 `ui-fixture`，无 WSL 占位（`01-empty-section.png`）。
  - 测试 2 离线/降级不清理：注入 stale pins 后 live 显示两条失效行且 DB 保留；停 mock 服务进入 `Offline — showing last loaded sessions · Retry` 后失效行隐藏且 DB pins 保留；重启 mock 并点击离线行重试后恢复失效行（`02-stale-live.png`、`03-offline-hidden.png`、`04-recovered.png`）。
  - 测试 3 stale 行右键菜单：CDP 右键 stale 项目行后原生菜单 `{DOWN}{ENTER}` 选择“移除失效置顶/Remove Stale Pin”，DB pins 清空为 `projects:[]`、`sessions:[]` 且失效行消失（`05-stale-removed.png`）。
  - 测试 4 点击会话启动终端：点击 `UI fixture session` 行创建集成终端，stub 收到 `--session ses_uiremain0000000000000001`，隔离 `workspaceStorage` 写入 `lastSessionID`（`06-session-terminal.png`）。
  - 结论：AC-41、AC-53 已获得真实 Windows VS Code 界面自动化验收证据并勾选，`dual-tree-sidebar` 与 `pinning-and-recent-projects` 规格状态更新为 `done`；旧 AC-12、AC-35 仍保持手工未勾选；不实现终端检测与自动恢复（留待 v0.4.0/v0.5.0）。

## 13. v0.2.0 实施与验证记录

- 规格：新增 `docs/specs/target-path-actions.md`（AC-27 至 AC-35 冻结文本，初始 `draft`；实现后 `active` 并勾选 AC-27 至 AC-34；AC-35 保持手工未勾选）；修订旧规格 AC-11 与边界/接口/变更记录；更新 README（中文/英文）与 PLAN。
- 范围：路径分类（`src/core/paths.ts`）、目录动作决策与 pending（`src/core/directory-actions.ts`）、VS Code 薄适配（`src/vscode/directory-targets.ts`）、presenter `targetDirectory`/`contextValue`、tree `contextValue`、commands 两个打开动作、extension pending 消费、`package.json`/`package-lock.json` 版本 `0.2.0` 与菜单。
- 测试：新增 `test/core/paths.test.ts`、`test/core/directory-actions.test.ts`、`test/core/manifest.test.ts`，并在 `test/core/presenter.test.ts` 补充行字段断言；既有 164 个测试保持通过。合并 B 基线并完成评审修复后总计 206 个测试通过、0 失败；评审修复补充严格发行版名/authority/`~` 参数校验、核心 `decodeWslListOutput`/`parseWslDistroList`（UTF-16LE BOM/无 BOM/UTF-8 回退、本地化表头、空格/Unicode 名称）表驱动测试、pending 消费 trust/virtual guard 与失败 warning、guard 端口异常 fail-closed、`ports.now()` 异常保护、Remote-WSL 前置检查、多默认发行版不可用与参数提取空值拒绝测试。
- 验证：`npm run check` 通过；`python3 "$HOME/.config/opencode/skills/doc-tdd/scripts/check.py" --git --language` 输出 2 spec(s), 0 error(s), 0 warning(s)；`npm run bundle` 生成 `dist/extension.js`；`npm run package` 生成 `release/opencode-wsl-vscode-sidebar.vsix`（8 个条目），VSIX 仅含清单、README、LICENSE、`dist/extension.js` 与 `media/opencode.svg`，不含 `src/`、`test/`、`docs/`、`.swarm/`、`.worktrees/`、sourcemap 或 `node_modules/`。
- 待验：AC-35 需真实 Windows VS Code + Remote-WSL 手工验收；不实现双树、置顶、终端检测与自动恢复（分别留待 v0.3.0、v0.4.0、v0.5.0）。
