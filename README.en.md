[简体中文](README.md) | English

# OpenCode WSL Sidebar

A native VS Code sidebar that lists the projects and sessions of an OpenCode 2.x service running in WSL; clicking a session opens only a new integrated terminal attached to that session, with no chat transcript and no session modification.

## Features

- **Native tree view**: `Projects → Windows / WSL sections → project → session` in the Activity Bar, with no webview.
- **Windows / WSL dual tree**: the top Windows section contains only Windows-path projects and the bottom WSL section contains only WSL-path projects, in a fixed order; an empty section shows `No Windows projects` / `No WSL projects`; both sections share the same snapshot, refresh, expansion preferences, `showAll`, pins, and status rows.
- **Click to open a session**: every click opens a new integrated terminal running `opencode --session <id>` via `wsl.exe`; the session is checked for existence first so a missing ID cannot silently create a new session.
- **Display defaults**: each section shows all user-pinned projects, the current project, and up to 6 other non-pinned non-current projects ordered by update time (pinned and current projects do not consume the 6 slots); a collapsed project shows all pinned sessions plus up to 3 non-pinned sessions, and an expanded project shows all pinned sessions plus up to 10 non-pinned sessions; extra sessions appear as `… N more` (counting only truncated non-pinned sessions; a QuickPick of all sessions in that project; QuickPick items use only stable VS Code API fields and show the project path in the `detail` line), plus a global `Open Session...` action in the view title.
- **Project and session pins**: project/session hover and context menus can pin/unpin with a `Pinned` marker persisted in the separate `opencodeProjects.pins` key; projects match by canonical path and sessions by ID; missing pinned targets are safely hidden and, while `live` with an untruncated snapshot, appear as individual stale rows with a `×` (`Remove Stale Pin`) action instead of being silently pruned on every refresh.
- **Current project**: the project of the last session launched from this sidebar in the current window is marked current and auto-expanded; if also pinned it comes first in the pinned block, otherwise it follows all user-pinned projects and precedes the rest; if you collapse it manually it stays collapsed until the current project changes.
- **Running state**: derived from `/api/session/active` and reconciled with the event stream (SSE); when the service goes offline the last snapshot is kept with a retryable offline state.
- **Other actions**: `Show all N projects` / `Show recent 6` toggle project scope, `Refresh Sessions` refreshes manually, and `Retry Connection` retries the connection.
- **Chinese UI localization**: When VS Code uses Chinese (`zh-cn`), the extension name/description, view name, command titles, setting descriptions, notifications, tree labels, and QuickPick placeholders are shown in Chinese; complete English defaults remain (command IDs, view IDs, and persistence are unchanged).
- **Hover/context quick actions**: Project and session rows expose "Open Target in Current Window Terminal" and "Connect Target in New Window" in the hover toolbar and context menu without changing the primary click behavior (projects expand/collapse, sessions open a session terminal).
  - **Windows path semantics**: `/mnt/<single ASCII letter>` maps to the matching drive (for example `/mnt/c` → `C:\`), and native `X:\...` / `X:/...` paths normalize to an uppercase drive with `\` separators; spaces, Unicode, and `%?#` are passed verbatim through URIs. The current-window action only creates a local terminal (`cwd` is the local path), and the new-window action opens a local folder without triggering Remote-WSL; before opening it writes a one-shot `pendingTerminalOpen` record so the new window automatically starts OpenCode in that directory through a `wsl.exe` argument-array terminal.
  - **WSL path semantics**: `/home/...`, `/`, `~`, `~/...`, `/mnt/wsl*`, `/mnt/cc`, and `/mnt/foo` are WSL paths. The target distro is `opencodeProjects.distro` when set; otherwise it comes from the read-only `wsl.exe --list --verbose` default `*` or the only installed distro. When the current window is already connected to that distro, the current-window action opens a terminal in that distro; otherwise it calls `openFolder(..., { forceReuseWindow: true })` and, on activation within 30 seconds with the same authority and exact path, opens the remote terminal. The new-window action writes `pendingTerminalOpen` (keeping the authority and expanded path for WSL targets) before `openFolder(..., { forceNewWindow: true })`; on activation the new window automatically opens a `wsl.exe` integrated terminal running OpenCode in the target directory without `--session` and without writing `lastSessionID`. `~` and `~/...` expand inside the target distro, and a failed expansion opens nothing.
  - **Failures and limits**: If the Remote-WSL extension (`ms-vscode-remote.remote-wsl`) is missing, the target distro is missing or cannot be resolved, `~` expansion fails, or `vscode.openFolder` fails, the extension shows a warning containing the failure category instead of silently opening a wrong folder; Windows targets are unaffected by a missing Remote-WSL extension. Target distro names containing whitespace or URI delimiters are rejected as invalid configuration (`distro-unavailable`); a pending record blocked by an untrusted/virtual workspace guard or a failed remote terminal open is warned about, cleared, and never opened.
  - **Action boundaries**: Actions only open directories: they never start a session, never write `lastSessionID`, and never change expansion or `showAll`. Empty paths, relative paths, any `..` path segment, `~user`, UNC paths, drive-relative paths, and paths containing control characters, BiDi characters, or zero-width characters are rejected with a warning.
  - **Workspace guards**: Untrusted workspaces and virtual workspaces (`untitled`, `vscode-vfs`, `memfs`, and other non-`file`/non-`vscode-remote` schemes) block open actions at runtime with a warning; Remote-WSL `vscode-remote` windows are not treated as virtual.

## Requirements

- Windows 10/11 with VS Code `^1.100`; the extension declares `extensionKind: ["ui"]` and runs in the local Windows extension host.
- OpenCode 2.x installed in WSL with its background service running (`~/.local/state/opencode/service.json` provides the URL and password).
- Service details can be read through `wsl.exe`, and the Windows side can reach the service's loopback address (for example `networkingMode=mirrored`).
- The window must be a **trusted workspace** (untrusted and virtual workspaces are not supported).
- Hover/context open actions for WSL targets require the Remote-WSL extension `ms-vscode-remote.remote-wsl`; Windows target actions do not require Remote-WSL.
- This extension is distributed only as a VSIX and is not published to the Marketplace.

## Quick Start

1. Download `opencode-wsl-vscode-sidebar.vsix` from [Releases](https://github.com/bnamnyef/opencode-wsl-vscode-sidebar/releases). Alternatively, build from source with `npm run package` in the project root; the artifact is `release/opencode-wsl-vscode-sidebar.vsix`.

2. Copy the VSIX to a path accessible from Windows and install it with **Windows** `code.cmd` (do not use the `code` wrapper inside WSL, which points to Remote-WSL / VS Code Server):

   ```powershell
   code.cmd --install-extension C:\path\to\opencode-wsl-vscode-sidebar.vsix --force
   ```

3. In VS Code, run **Developer: Reload Window**, then click the OpenCode icon in the Activity Bar to open the `Projects` view.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `opencodeProjects.distro` | `""` | WSL distribution used for service discovery and terminals; leave empty to use the default distribution. |
| `opencodeProjects.opencodePath` | `""` | Absolute path to the `opencode` executable inside WSL; leave empty to resolve it through a WSL login shell. |

## Development

Requires Node 24; there are no runtime npm dependencies — only Node built-in modules and the VS Code API.

```bash
npm test            # node --test
npm run typecheck   # tsc --noEmit
npm run bundle      # esbuild -> dist/extension.js
npm run package     # tests + typecheck + bundle + VSIX
```

Source is split into `src/core/*` (pure logic and Node capabilities, must not import `vscode`) and `src/vscode/*` (VS Code adapters).

## Documentation

- [PLAN.md](PLAN.md): design decisions, implementation plan, and acceptance criteria.
- [Spec and acceptance criteria](docs/specs/opencode-wsl-vscode-sidebar.md): current specification, ACs, and acceptance records; path classification and quick actions are specified in [target-path-actions](docs/specs/target-path-actions.md); the dual tree is specified in [dual-tree-sidebar](docs/specs/dual-tree-sidebar.md); pins and recent 6 are specified in [pinning-and-recent-projects](docs/specs/pinning-and-recent-projects.md); the v0.2.2 QuickPick fix is specified in [v022-more-sessions-fix](docs/specs/v022-more-sessions-fix.md); the v0.2.3 new-window auto terminal is specified in [v023-new-window-terminal](docs/specs/v023-new-window-terminal.md).
- [Development conventions](docs/doc-tdd.md): doc-tdd workflow, test commands, and commit rules.

## License

This project is licensed under the [MIT + No Capture License (MITNC-1.1)](LICENSE): source-available, **not** an OSI open-source license. See `LICENSE` for the full terms that apply to use, distribution, and derivatives.

## Acknowledgements

The following projects were referenced only for design and implementation ideas; **no code was copied**. Copyright in each project belongs to its respective authors under their own licenses.

- [opencode-v2-maker/opencode-v2-vscode](https://github.com/opencode-v2-maker/opencode-v2-vscode) — Sessions tree, event refresh, and `--session` launch mechanics.
- [ascendlin/opencode-session-explorer](https://github.com/ascendlin/opencode-session-explorer) — Pure path helpers, request generations, and single-flight refresh.
- [Great-us/opencode-history-sidebar](https://github.com/Great-us/opencode-history-sidebar) — Grouped tree model, stable node IDs, and pagination termination.
- [amr-elzoghby/OpenCode-Native](https://github.com/amr-elzoghby/OpenCode-Native) — Input validation, request generations, and security boundaries.
- [bmpenuelas/opencode-web-sidebar](https://github.com/bmpenuelas/opencode-web-sidebar) — `/api/info` probing and SSE timeout handling.
- [Here-is-Daiyu/OpenCode-in-VSCode](https://github.com/Here-is-Daiyu/OpenCode-in-VSCode) — Tree item presentation and stale-response handling.
- [anomalyco/opencode](https://github.com/anomalyco/opencode) — Official `sdks/vscode` terminal launch and bundling setup.
- [sergwei/open-vs-code](https://github.com/sergwei/open-vs-code) — OpenCode Station: SSE reconnect backoff and state reconciliation ideas (PolyForm Shield, non-OSI; ideas only).
- [Davide-Aristipini/opencode-v2-vscode](https://github.com/Davide-Aristipini/opencode-v2-vscode) — Executable resolution and `service.json` validation.
- [ThinkDonk/vscode-opencode-v2](https://github.com/ThinkDonk/vscode-opencode-v2) — Terminal identity re-checks and control-character sanitization.
