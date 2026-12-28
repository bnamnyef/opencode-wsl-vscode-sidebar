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
  groupSessions,
  projectSectionForPath,
  type ProjectLike,
  type SessionLike,
} from "../core/model.ts"
import {
  pruneStalePins,
  serializePins,
  setProjectPinned,
  setSessionPinned,
  type Pins,
} from "../core/pins.ts"
import { pickGlobalSession, pickProjectSession } from "./pickers.ts"
import type { TerminalLauncher } from "./terminal.ts"
import { UNTRUSTED_WORKSPACE_MESSAGE } from "./terminal.ts"
import { LAST_SESSION_KEY, type PinsStore } from "./tree.ts"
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

function unwrapRowArgument(arg: unknown): unknown {
  if (typeof arg === "string") return arg
  const outer = asRecord(arg)
  if (outer && Object.prototype.hasOwnProperty.call(outer, "row")) return outer.row
  return arg
}

function extractPinProjectKey(arg: unknown): string | undefined {
  const value = unwrapRowArgument(arg)
  if (typeof value === "string") return value.length > 0 ? value : undefined
  const record = asRecord(value)
  if (!record) return undefined
  const projectKey = record.projectKey
  return typeof projectKey === "string" && projectKey.length > 0
    ? projectKey
    : undefined
}

function extractPinSessionID(arg: unknown): string | undefined {
  const value = unwrapRowArgument(arg)
  if (typeof value === "string") return value.length > 0 ? value : undefined
  const record = asRecord(value)
  if (!record) return undefined
  const sessionID = record.sessionID
  return typeof sessionID === "string" && sessionID.length > 0
    ? sessionID
    : undefined
}

type RemovePinTarget =
  | { kind: "project"; value: string }
  | { kind: "session"; value: string }
  | { kind: "unknown"; value: string }

function extractRemovePinTarget(arg: unknown): RemovePinTarget | undefined {
  const value = unwrapRowArgument(arg)
  if (typeof value === "string") {
    return value.length > 0 ? { kind: "unknown", value } : undefined
  }
  const record = asRecord(value)
  if (!record) return undefined
  if (record.pinKind === "project") {
    const key = record.projectKey ?? record.key
    if (typeof key === "string" && key.length > 0) return { kind: "project", value: key }
  }
  if (record.pinKind === "session") {
    const id = record.sessionID ?? record.key
    if (typeof id === "string" && id.length > 0) return { kind: "session", value: id }
  }
  if (typeof record.projectKey === "string" && record.projectKey.length > 0) {
    return { kind: "project", value: record.projectKey }
  }
  if (typeof record.sessionID === "string" && record.sessionID.length > 0) {
    return { kind: "session", value: record.sessionID }
  }
  return undefined
}

function eligiblePinSets(snapshot: {
  sessions: readonly SessionLike[]
  projects: readonly ProjectLike[]
}): { projects: Set<string>; sessions: Set<string> } {
  const projects = new Set<string>()
  const sessions = new Set<string>()
  for (const group of groupSessions(snapshot.sessions, snapshot.projects)) {
    if (projectSectionForPath(group.key) === undefined) continue
    projects.add(group.key)
    for (const session of group.sessions) sessions.add(session.id)
  }
  return { projects, sessions }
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

  async function writePins(mutator: (current: Pins) => Pins): Promise<void> {
    const current = host.pins.read()
    const next = mutator(current)
    if (next === current) return
    const snapshot = host.coordinator.getSnapshot()
    const state = host.coordinator.getState()
    const finalPins =
      snapshot && state.status === "live" && snapshot.truncated === false
        ? pruneStalePins(next, snapshot)
        : next
    await host.pins.write(serializePins(finalPins))
    host.tree.render()
  }

  async function pinProjectCommand(arg?: unknown): Promise<void> {
    const projectKey = extractPinProjectKey(arg)
    const snapshot = host.coordinator.getSnapshot()
    if (
      !projectKey ||
      !snapshot ||
      !eligiblePinSets(snapshot).projects.has(projectKey)
    ) {
      warn("OpenCode: invalid project.")
      return
    }
    await writePins((pins) => setProjectPinned(pins, projectKey, true))
  }

  async function unpinProjectCommand(arg?: unknown): Promise<void> {
    const projectKey = extractPinProjectKey(arg)
    const snapshot = host.coordinator.getSnapshot()
    if (
      !projectKey ||
      !snapshot ||
      !eligiblePinSets(snapshot).projects.has(projectKey)
    ) {
      warn("OpenCode: invalid project.")
      return
    }
    await writePins((pins) => setProjectPinned(pins, projectKey, false))
  }

  async function pinSessionCommand(arg?: unknown): Promise<void> {
    const sessionID = extractPinSessionID(arg)
    const snapshot = host.coordinator.getSnapshot()
    if (
      !sessionID ||
      !snapshot ||
      !eligiblePinSets(snapshot).sessions.has(sessionID)
    ) {
      warn("OpenCode: invalid session.")
      return
    }
    await writePins((pins) => setSessionPinned(pins, sessionID, true))
  }

  async function unpinSessionCommand(arg?: unknown): Promise<void> {
    const sessionID = extractPinSessionID(arg)
    const snapshot = host.coordinator.getSnapshot()
    if (
      !sessionID ||
      !snapshot ||
      !eligiblePinSets(snapshot).sessions.has(sessionID)
    ) {
      warn("OpenCode: invalid session.")
      return
    }
    await writePins((pins) => setSessionPinned(pins, sessionID, false))
  }

  async function removePinnedItemCommand(arg?: unknown): Promise<void> {
    const target = extractRemovePinTarget(arg)
    if (!target) {
      warn("OpenCode: invalid pin.")
      return
    }
    const current = host.pins.read()
    if (target.kind === "project") {
      await writePins((pins) => setProjectPinned(pins, target.value, false))
      return
    }
    if (target.kind === "session") {
      await writePins((pins) => setSessionPinned(pins, target.value, false))
      return
    }
    if (current.projects.includes(target.value)) {
      await writePins((pins) => setProjectPinned(pins, target.value, false))
      return
    }
    if (current.sessions.includes(target.value)) {
      await writePins((pins) => setSessionPinned(pins, target.value, false))
      return
    }
    host.tree.render()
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
