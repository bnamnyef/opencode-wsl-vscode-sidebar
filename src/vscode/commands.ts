/**
 * Command wiring: registers the manifest commands and delegates to the
 * coordinator, tree controller, pickers and the shared openSession use case.
 * Launch ports are created once per activation so the core's per-ports
 * debounce state survives repeated clicks.
 */
import * as vscode from "vscode"
import type { Coordinator } from "../core/coordinator.ts"
import {
  createOpenSession,
  type OpenSessionPorts,
  type OpenSessionResult,
} from "../core/launch.ts"
import {
  extractDirectoryActionArgument,
  openDirectoryTarget,
  type DirectoryActionMode,
  type DirectoryActionPorts,
} from "../core/directory-actions.ts"
import {
  planPinCommand,
  type PinCommandOperation,
} from "../core/pin-commands.ts"
import { serializePins } from "../core/pins.ts"
import { pickGlobalSession, pickProjectSession } from "./pickers.ts"
import type { TerminalLauncher } from "./terminal.ts"
import { UNTRUSTED_WORKSPACE_MESSAGE } from "./terminal.ts"
import { LAST_SESSION_KEY } from "./tree.ts"
import type { PinsStore } from "./pins-store.ts"
import { localizeMessage } from "./l10n.ts"

export const COMMAND_IDS = {
  openSession: "opencodeProjects.openSession",
  openSessionPicker: "opencodeProjects.openSessionPicker",
  openMoreSessions: "opencodeProjects.openMoreSessions",
  refresh: "opencodeProjects.refresh",
  retry: "opencodeProjects.retry",
  toggleShowAll: "opencodeProjects.toggleShowAll",
  openTargetCurrentWindow: "opencodeProjects.openTargetCurrentWindow",
  openTargetNewWindow: "opencodeProjects.openTargetNewWindow",
  pinProject: "opencodeProjects.pinProject",
  unpinProject: "opencodeProjects.unpinProject",
  pinSession: "opencodeProjects.pinSession",
  unpinSession: "opencodeProjects.unpinSession",
  removePinnedItem: "opencodeProjects.removePinnedItem",
} as const

export type CommandsCoordinator = Pick<
  Coordinator,
  "getState" | "getSnapshot" | "getLaunchConfig" | "sessionExists" | "refresh" | "retry"
>

export type CommandsTree = {
  render(): void
  toggleShowAll(): Promise<void>
}

export type CommandHost = {
  coordinator: CommandsCoordinator
  tree: CommandsTree
  terminal: TerminalLauncher
  workspaceState: Pick<vscode.Memento, "update">
  directoryTargets: DirectoryActionPorts
  pins: PinsStore
}

function fireAndForget(promise: Promise<void> | PromiseLike<void> | void): void {
  try {
    void Promise.resolve(promise).catch(() => undefined)
  } catch {
    // Best-effort triggers must never escape.
  }
}

function warn(message: string): void {
  try {
    void Promise.resolve(
      vscode.window.showWarningMessage(localizeMessage(message)),
    ).catch(() => undefined)
  } catch {
    // UI warnings are best-effort.
  }
}

function info(message: string): void {
  try {
    void Promise.resolve(
      vscode.window.showInformationMessage(localizeMessage(message)),
    ).catch(() => undefined)
  } catch {
    // UI notifications are best-effort.
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function extractSessionID(arg: unknown): string | undefined {
  if (typeof arg === "string") return arg.length > 0 ? arg : undefined
  const value = asRecord(arg)?.sessionID
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function extractProjectKey(arg: unknown): string | undefined {
  if (typeof arg === "string") return arg.length > 0 ? arg : undefined
  const value = asRecord(arg)?.projectKey
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function ensureTrusted(): boolean {
  if (vscode.workspace.isTrusted) return true
  warn(UNTRUSTED_WORKSPACE_MESSAGE)
  return false
}

function handleLaunchResult(result: OpenSessionResult): void {
  switch (result.kind) {
    case "opened":
    case "debounced":
      return
    case "missing":
      warn("OpenCode: session no longer exists.")
      return
    case "offline":
      // Coordinator already schedules a coalesced background recovery on offline.
      warn("OpenCode: service unavailable; try Retry when the service is back.")
      return
    case "invalid":
      warn(
        result.reason === "invalid-id"
          ? "OpenCode: invalid session."
          : `OpenCode: invalid launch configuration (${result.message}).`,
      )
      return
    case "failed":
      warn(
        result.reason === "preflight-failed"
          ? "OpenCode: could not verify the session."
          : "OpenCode: could not open terminal.",
      )
      return
  }
}

function safe<Args extends unknown[]>(
  handler: (...args: Args) => Promise<void> | void,
): (...args: Args) => Promise<void> {
  return async (...args: Args) => {
    try {
      await handler(...args)
    } catch {
      warn("OpenCode: command failed. Try refreshing.")
    }
  }
}

/**
 * Build the launch ports. The object identity is what core/launch's WeakMap
 * debounce is keyed on, so callers must reuse this one object per activation.
 */
export function createLaunchPorts(host: CommandHost): OpenSessionPorts {
  return {
    sessionExists: (sessionID) => host.coordinator.sessionExists(sessionID),
    openTerminal: (spec) => host.terminal.openTerminal(spec),
    recordOpened: async (sessionID) => {
      try {
        await host.workspaceState.update(LAST_SESSION_KEY, sessionID)
      } catch {
        // Persistence is non-fatal; still render and verify against the snapshot.
      }
      host.tree.render()
      const snapshot = host.coordinator.getSnapshot()
      const exists =
        snapshot?.sessions.some((session) => session.id === sessionID) ?? false
      if (!exists) {
        fireAndForget(host.coordinator.refresh())
      }
    },
    now: () => Date.now(),
    requestRefresh: () => {
      fireAndForget(host.coordinator.refresh())
    },
  }
}

export function registerCommands(host: CommandHost): vscode.Disposable {
  // Build launch ports ONCE per activation; debounce is keyed by this object.
  const launch = createOpenSession(createLaunchPorts(host))

  async function launchSession(sessionID: string): Promise<void> {
    if (!ensureTrusted()) return

    const snapshot = host.coordinator.getSnapshot()
    if (!snapshot) {
      warn("OpenCode: session no longer exists.")
      fireAndForget(host.coordinator.refresh())
      return
    }
    const session = snapshot.sessions.find((item) => item.id === sessionID)
    if (!session) {
      warn("OpenCode: session no longer exists.")
      fireAndForget(host.coordinator.refresh())
      return
    }

    const launchConfig = host.coordinator.getLaunchConfig()
    if (!launchConfig) {
      warn("OpenCode: service unavailable; cannot open session.")
      return
    }

    let result: OpenSessionResult
    try {
      result = await launch({
        session,
        distro: launchConfig.distro,
        opencodePath: launchConfig.opencodePath,
      })
    } catch {
      warn("OpenCode: could not open terminal.")
      return
    }
    handleLaunchResult(result)
  }

  async function openSessionCommand(arg?: unknown): Promise<void> {
    const sessionID = extractSessionID(arg)
    if (!sessionID) {
      warn("OpenCode: invalid session.")
      return
    }
    await launchSession(sessionID)
  }

  async function openSessionPickerCommand(): Promise<void> {
    const snapshot = host.coordinator.getSnapshot()
    if (!snapshot) {
      info("OpenCode: sessions are not loaded yet.")
      return
    }
    const selection = await pickGlobalSession(snapshot, Date.now(), host.pins.read())
    if (selection.kind === "cancelled") return
    if (selection.kind === "unavailable") {
      info("OpenCode: no sessions available.")
      return
    }
    await launchSession(selection.row.sessionID)
  }

  async function openMoreSessionsCommand(arg?: unknown): Promise<void> {
    const projectKey = extractProjectKey(arg)
    if (!projectKey) {
      warn("OpenCode: invalid project.")
      return
    }
    const snapshot = host.coordinator.getSnapshot()
    if (!snapshot) {
      info("OpenCode: sessions are not loaded yet.")
      return
    }
    const selection = await pickProjectSession(
      snapshot,
      projectKey,
      Date.now(),
      host.pins.read(),
    )
    if (selection.kind === "cancelled") return
    if (selection.kind === "unavailable") {
      info("OpenCode: no sessions available for this project.")
      return
    }
    await launchSession(selection.row.sessionID)
  }

  async function refreshCommand(): Promise<void> {
    try {
      await host.coordinator.refresh()
    } catch {
      // Coordinator already maps failures into its state; keep the command silent.
    }
  }

  async function retryCommand(): Promise<void> {
    try {
      await host.coordinator.retry()
    } catch {
      // Coordinator already maps failures into its state; keep the command silent.
    }
  }

  async function toggleShowAllCommand(): Promise<void> {
    await host.tree.toggleShowAll()
  }

  function pinInvalidWarning(operation: PinCommandOperation): string {
    switch (operation) {
      case "pinProject":
      case "unpinProject":
        return "OpenCode: invalid project."
      case "pinSession":
      case "unpinSession":
        return "OpenCode: invalid session."
      case "removePinnedItem":
        return "OpenCode: invalid pin."
    }
  }

  async function applyPinOperation(
    operation: PinCommandOperation,
    arg?: unknown,
  ): Promise<void> {
    const state = host.coordinator.getState()
    const snapshot = state.snapshot ?? host.coordinator.getSnapshot()
    const plan = planPinCommand({
      operation,
      arg,
      pins: host.pins.read(),
      snapshot,
      status: state.status,
    })
    if (plan.kind === "invalid") {
      warn(pinInvalidWarning(operation))
      return
    }
    if (plan.kind === "noop") return
    await host.pins.write(serializePins(plan.pins))
    host.tree.render()
  }

  async function pinProjectCommand(arg?: unknown): Promise<void> {
    await applyPinOperation("pinProject", arg)
  }

  async function unpinProjectCommand(arg?: unknown): Promise<void> {
    await applyPinOperation("unpinProject", arg)
  }

  async function pinSessionCommand(arg?: unknown): Promise<void> {
    await applyPinOperation("pinSession", arg)
  }

  async function unpinSessionCommand(arg?: unknown): Promise<void> {
    await applyPinOperation("unpinSession", arg)
  }

  async function removePinnedItemCommand(arg?: unknown): Promise<void> {
    await applyPinOperation("removePinnedItem", arg)
  }

  async function openTargetCommand(
    mode: DirectoryActionMode,
    arg?: unknown,
  ): Promise<void> {
    const extracted = extractDirectoryActionArgument(arg)
    if (extracted.kind !== "valid") {
      warn("OpenCode: invalid open target.")
      return
    }
    await openDirectoryTarget(
      { target: extracted.targetDirectory, mode },
      host.directoryTargets,
    )
  }

  const registrations = [
    vscode.commands.registerCommand(
      COMMAND_IDS.openSession,
      safe(openSessionCommand),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.openSessionPicker,
      safe(openSessionPickerCommand),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.openMoreSessions,
      safe(openMoreSessionsCommand),
    ),
    vscode.commands.registerCommand(COMMAND_IDS.refresh, safe(refreshCommand)),
    vscode.commands.registerCommand(COMMAND_IDS.retry, safe(retryCommand)),
    vscode.commands.registerCommand(
      COMMAND_IDS.toggleShowAll,
      safe(toggleShowAllCommand),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.openTargetCurrentWindow,
      safe((arg?: unknown) => openTargetCommand("current-window", arg)),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.openTargetNewWindow,
      safe((arg?: unknown) => openTargetCommand("new-window", arg)),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.pinProject,
      safe(pinProjectCommand),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.unpinProject,
      safe(unpinProjectCommand),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.pinSession,
      safe(pinSessionCommand),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.unpinSession,
      safe(unpinSessionCommand),
    ),
    vscode.commands.registerCommand(
      COMMAND_IDS.removePinnedItem,
      safe(removePinnedItemCommand),
    ),
  ]
  return vscode.Disposable.from(...registrations)
}
