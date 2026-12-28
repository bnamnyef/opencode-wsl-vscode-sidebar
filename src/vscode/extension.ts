/**
 * Extension entry / composition root. Must run in the local Windows UI
 * extension host (package.json sets extensionKind: ["ui"]).
 */
import * as vscode from "vscode"
import * as api from "../core/api.ts"
import { createCoordinator } from "../core/coordinator.ts"
import { createDiscovery } from "../core/wsl.ts"
import {
  consumePendingDirectoryOpen,
  consumePendingTerminalOpen,
  DIRECTORY_TERMINAL_NAME,
} from "../core/directory-actions.ts"
import { registerCommands } from "./commands.ts"
import { createDirectoryTargetPorts } from "./directory-targets.ts"
import { createTerminalLauncher } from "./terminal.ts"
import { createPinsStore } from "./pins-store.ts"
import { ProjectsTreeController } from "./tree.ts"

const CONFIG_SECTION = "opencodeProjects"

let activeRuntime: vscode.Disposable | undefined

function readStringSetting(key: "distro" | "opencodePath"): string {
  const value: unknown = vscode.workspace.getConfiguration(CONFIG_SECTION).get<unknown>(key)
  return typeof value === "string" ? value : ""
}

function fireAndForget(promise: Promise<void> | PromiseLike<void> | void): void {
  try {
    void Promise.resolve(promise).catch(() => undefined)
  } catch {
    // Ignore synchronous failures from best-effort triggers.
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const discovery = createDiscovery({
    getDistro: () => readStringSetting("distro"),
    getOpencodePath: () => readStringSetting("opencodePath"),
  })

  const coordinator = createCoordinator({
    discover: (force) => discovery.discover(force),
    fetchSnapshot: (connection, options) => api.fetchSnapshot(connection, options),
    sessionExists: (connection, id) => api.sessionExists(connection, id),
    openEventStream: (connection, types, handlers) =>
      api.openEventStream(connection, types, handlers),
  })

  const terminal = createTerminalLauncher()
  const directoryTargets = createDirectoryTargetPorts({
    globalState: context.globalState,
    getConfiguredDistro: () => readStringSetting("distro"),
    getConfiguredOpencodePath: () => readStringSetting("opencodePath"),
  })
  const pinsStore = createPinsStore(context.globalState)
  const tree = new ProjectsTreeController({
    coordinator,
    globalState: context.globalState,
    workspaceState: context.workspaceState,
    pins: pinsStore,
  })
  const commandsDisposable = registerCommands({
    coordinator,
    tree,
    terminal,
    workspaceState: context.workspaceState,
    directoryTargets,
    pins: pinsStore,
  })

  // Subscribe before start so the initial discovering/loading/live transitions
  // and every subsequent snapshot trigger a render.
  const coordinatorSub = coordinator.onDidChange(() => {
    tree.render()
  })
  tree.render()

  const configSub = vscode.workspace.onDidChangeConfiguration((event) => {
    if (!event.affectsConfiguration(CONFIG_SECTION)) return
    discovery.invalidate()
    fireAndForget(coordinator.refresh())
    tree.render()
  })

  const windowStateSub = vscode.window.onDidChangeWindowState((state) => {
    if (!state.focused) return
    // Focus is a real render trigger and may retry a pending reveal.
    tree.render()
    fireAndForget(coordinator.notifyFocus())
  })

  let runtime: vscode.Disposable | undefined
  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    coordinator.dispose()
    discovery.invalidate()
    const resources: vscode.Disposable[] = [
      commandsDisposable,
      windowStateSub,
      configSub,
      coordinatorSub,
      tree,
    ]
    for (const resource of resources) {
      try {
        resource.dispose()
      } catch {
        // ignore dispose errors
      }
    }
    if (activeRuntime === runtime) activeRuntime = undefined
  }
  const disposable = new vscode.Disposable(dispose)
  runtime = disposable
  activeRuntime = disposable
  context.subscriptions.push(disposable)

  const consumePendingOnActivation = (): void => {
    let raw: unknown
    try {
      raw = directoryTargets.readPending()
    } catch {
      return
    }
    const pendingPorts = {
      currentRemoteFolders: () => directoryTargets.currentRemoteFolders(),
      openRemoteTerminal: async (target: { authority: string; path: string }) => {
        await directoryTargets.createTerminal({
          cwd: {
            scheme: "vscode-remote",
            authority: target.authority,
            path: target.path,
          },
          name: DIRECTORY_TERMINAL_NAME,
        })
      },
      clearPending: () => directoryTargets.clearPending(),
      now: () => directoryTargets.now(),
      isTrusted: () => directoryTargets.isTrusted(),
      isVirtualWorkspace: () => directoryTargets.isVirtualWorkspace(),
      warn: (message: string) => directoryTargets.warn(message),
    }
    fireAndForget(
      consumePendingDirectoryOpen(raw, pendingPorts).then(() => undefined),
    )
  }
  consumePendingOnActivation()

  const consumePendingTerminalOnActivation = (): void => {
    let raw: unknown
    try {
      raw = directoryTargets.readTerminalPending()
    } catch {
      return
    }
    if (raw === undefined || raw === null) return
    const pendingPorts = {
      currentLocalFolders: () => directoryTargets.currentLocalFolders(),
      currentRemoteFolders: () => directoryTargets.currentRemoteFolders(),
      resolveDistro: () => directoryTargets.resolveDistroForTerminal(),
      resolveOpencodePath: (distro: string) =>
        directoryTargets.resolveOpencodeForTerminal(distro),
      createTerminal: (options: { name: string; args: string[] }) => {
        directoryTargets.createWslOpenCodeTerminal(options)
      },
      clearPending: () => directoryTargets.clearTerminalPending(),
      now: () => directoryTargets.now(),
      isTrusted: () => directoryTargets.isTrusted(),
      isVirtualWorkspace: () => directoryTargets.isVirtualWorkspace(),
      warn: (message: string) => directoryTargets.warn(message),
    }
    fireAndForget(
      consumePendingTerminalOpen(raw, pendingPorts).then(() => undefined),
    )
  }
  consumePendingTerminalOnActivation()

  fireAndForget(coordinator.start())
}

export function deactivate(): void {
  activeRuntime?.dispose()
}
