/**
 * VS Code integrated terminal adapter for OpenCode session launches.
 *
 * Always creates a new local terminal per accepted click (S1 passed). The
 * executable and argv come from core/launch.buildLaunchSpec; no shell string
 * or sendText is ever used. The local Windows cwd keeps terminals local even
 * in Remote-WSL windows.
 */
import * as os from "node:os"
import * as vscode from "vscode"
import type { LaunchSpec } from "../core/launch.ts"
import { DiscoveryError, resolveWslExecutable } from "../core/wsl.ts"
import { localizeMessage } from "./l10n.ts"

export const UNTRUSTED_WORKSPACE_MESSAGE =
  "OpenCode: workspace is not trusted; terminal launch is disabled."

export type TerminalLaunchErrorCode = "untrusted" | "wsl" | "terminal"

export class TerminalLaunchError extends Error {
  readonly code: TerminalLaunchErrorCode

  constructor(code: TerminalLaunchErrorCode, message: string) {
    super(message)
    this.name = "TerminalLaunchError"
    this.code = code
  }
}

export type TerminalLauncher = {
  openTerminal(spec: LaunchSpec): Promise<void>
}

export type TerminalLauncherOptions = {
  isTrusted?: () => boolean
  resolveWslExe?: () => string
  homedir?: () => string
  createTerminal?: (options: vscode.TerminalOptions) => vscode.Terminal
}

function showUntrustedWarning(): void {
  try {
    void Promise.resolve(
      vscode.window.showWarningMessage(localizeMessage(UNTRUSTED_WORKSPACE_MESSAGE)),
    ).catch(() => undefined)
  } catch {
    // UI warnings are best-effort.
  }
}

/**
 * Build the terminal port. Dependencies are injectable for tests; production
 * defaults use the workspace trust state, core's validated wsl.exe resolution,
 * and the local user's homedir.
 */
export function createTerminalLauncher(
  options: TerminalLauncherOptions = {},
): TerminalLauncher {
  const isTrusted = options.isTrusted ?? (() => vscode.workspace.isTrusted)
  const resolveWslExe = options.resolveWslExe ?? (() => resolveWslExecutable())
  const homedir = options.homedir ?? (() => os.homedir())
  const createTerminal =
    options.createTerminal ??
    ((terminalOptions) => vscode.window.createTerminal(terminalOptions))

  return {
    async openTerminal(spec: LaunchSpec): Promise<void> {
      if (!isTrusted()) {
        // Commands also guard early; keep the port safe for any other caller.
        showUntrustedWarning()
        throw new TerminalLaunchError("untrusted", UNTRUSTED_WORKSPACE_MESSAGE)
      }

      let wslExe: string
      try {
        wslExe = resolveWslExe()
      } catch (error) {
        const message =
          error instanceof DiscoveryError && error.message.length > 0
            ? error.message
            : "Could not resolve wsl.exe"
        throw new TerminalLaunchError("wsl", message)
      }

      try {
        const terminal = createTerminal({
          name: spec.name,
          shellPath: wslExe,
          shellArgs: [...spec.args],
          cwd: vscode.Uri.file(homedir()),
          isTransient: true,
          iconPath: new vscode.ThemeIcon("terminal"),
        })
        terminal.show()
      } catch {
        throw new TerminalLaunchError("terminal", "Could not create terminal")
      }
    },
  }
}
