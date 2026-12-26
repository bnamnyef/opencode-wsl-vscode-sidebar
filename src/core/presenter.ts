/**
 * Pure view-model layer: turns a snapshot + preferences + connection status
 * into stable rows for the native tree and both QuickPicks.
 *
 * This module never imports VS Code or any transport code. Icons are abstract
 * kinds; the adapter maps them to ThemeIcons and commands.
 *
 * Public API: `ViewStatus`, `TreeIconKind`, `RowAction`, nested `TreeRow`
 * types (project rows carry `children: TreeRow[]`), `TreeView`,
 * `TreeViewInput`, `buildTreeView`, `QuickPickRow`, `buildProjectPickerRows`,
 * `buildGlobalPickerRows`, `sanitizeSingleLine`, `sanitizeTitle`, `UNTITLED`,
 * `TITLE_MAX_LENGTH`.
 *
 * TreeView contract:
 * - Loading (no snapshot yet): `message = "Loading sessions…"`, `rows = []`.
 *   Empty, first-error, offline and truncated states are status rows.
 * - Error with a stale snapshot: old snapshot rows are retained and a
 *   `status:offline` row is prepended; `status:error` appears only when there
 *   is no snapshot.
 * - `transient` in the result is the reconciled transient state; the adapter
 *   must store it after every render and pass it back on the next call.
 * - Project rows carry nested `children` only when expanded; collapsed rows
 *   have `children: []`. `more` appears only for expanded projects with
 *   hidden sessions beyond the expanded limit.
 * - `currentKey` semantics: only the actual current project is marked
 *   current. With no current project the top project is auto-expanded via
 *   `autoExpandKey`/`targetKey` but is never marked current.
 * - Running flags are only trusted when `status === "live"`; degraded/error/
 *   loading/discovering snapshots render sessions as idle (unverified).
 * - Project rows have `action: { type: "none" }`; tree adapters use native
 *   collapsible state rather than attaching a command to collapsible rows.
 */
import {
  DEFAULT_SIDEBAR_LIMITS,
  buildSidebarModel,
  currentProjectKey,
  groupSessions,
  timeAgo,
  type Prefs,
  type SessionLike,
  type SidebarLimits,
  type SidebarModel,
} from "./model.ts"
import {
  activeCollapsedKey,
  effectiveExpandedForTarget,
  reconcileTransient,
  type TransientExpansion,
} from "./prefs.ts"
import type { Snapshot } from "./contract.ts"
import { resolveDirectoryTarget } from "./directory-actions.ts"

export type ViewStatus = "discovering" | "loading" | "live" | "degraded" | "error"

export type TreeIconKind =
  | "project"
  | "projectCurrent"
  | "sessionIdle"
  | "sessionRunning"
  | "more"
  | "footer"
  | "statusEmpty"
  | "statusError"
  | "statusOffline"
  | "statusTruncated"

export type RowAction =
  | { type: "openSession"; sessionID: string }
  | { type: "openProjectPicker"; projectKey: string }
  | { type: "toggleShowAll" }
  | { type: "retry" }
  | { type: "none" }

type BaseTreeRow = {
  id: string
  label: string
  description?: string
  tooltip: string
  icon: TreeIconKind
  action: RowAction
}

export type ProjectTreeRow = BaseTreeRow & {
  kind: "project"
  projectKey: string
  targetDirectory: string
  contextValue: "opencode.project"
  current: boolean
  expanded: boolean
  children: TreeRow[]
}

export type SessionTreeRow = BaseTreeRow & {
  kind: "session"
  sessionID: string
  projectKey: string
  running: boolean
  targetDirectory: string
  contextValue: "opencode.session"
}

export type MoreTreeRow = BaseTreeRow & {
  kind: "more"
  projectKey: string
  hidden: number
}

export type FooterTreeRow = BaseTreeRow & {
  kind: "footer"
  showAll: boolean
}

export type StatusReason = "empty" | "firstError" | "offline" | "truncated"

export type StatusTreeRow = BaseTreeRow & {
  kind: "status"
  reason: StatusReason
}

export type TreeRow =
  | ProjectTreeRow
  | SessionTreeRow
  | MoreTreeRow
  | FooterTreeRow
  | StatusTreeRow

export type TreeView = {
  rows: TreeRow[]
  /** Value for `TreeView.message` (only set for initial loading). */
  message?: string
  currentKey?: string
  /** Top project when there is no current project; never marked current. */
  autoExpandKey?: string
  /** `currentKey ?? autoExpandKey`: the transient-collapse target. */
  targetKey?: string
  /** Reconciled transient state; adapter must store and pass back. */
  transient: TransientExpansion
  expandedKeys: string[]
  model?: SidebarModel
}

export type TreeViewInput = {
  snapshot?: Snapshot
  status: ViewStatus
  lastSessionID?: string
  prefs: Prefs
  transient?: TransientExpansion
  now: number
  limits?: Partial<SidebarLimits>
  /** Short, already-safe error reason shown in status-row tooltips. */
  errorMessage?: string
}

export const UNTITLED = "(untitled)"
export const TITLE_MAX_LENGTH = 80

const UNVERIFIED_RUNNING_IDS: ReadonlySet<string> = new Set()

// C0/C1 controls and line/paragraph separators become spaces; zero-width and
// BiDi formatting characters are stripped entirely so they cannot spoof text.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g
const INVISIBLE_CHARS = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

function cleanText(raw: string | undefined): string {
  return (raw ?? "")
    .replace(INVISIBLE_CHARS, "")
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Clean a single-line label: control characters/newlines become spaces,
 * whitespace is collapsed, and the result is trimmed and truncated by code
 * point with `…`.
 */
export function sanitizeSingleLine(
  raw: string | undefined,
  maxLength: number = TITLE_MAX_LENGTH,
  fallback = "",
): string {
  const cleaned = cleanText(raw)
  if (!cleaned) return fallback
  const limit = Math.max(1, Math.floor(maxLength))
  const chars = Array.from(cleaned)
  if (chars.length <= limit) return cleaned
  if (limit === 1) return "…"
  return `${chars.slice(0, limit - 1).join("")}…`
}

/** Sanitize and truncate a session title; blank titles become `(untitled)`. */
export function sanitizeTitle(
  raw: string | undefined,
  maxLength: number = TITLE_MAX_LENGTH,
): string {
  return sanitizeSingleLine(raw, maxLength, UNTITLED)
}

function sessionTitles(title: string | undefined): { label: string; full: string } {
  const full = cleanText(title) || UNTITLED
  const label = sanitizeSingleLine(title, TITLE_MAX_LENGTH, UNTITLED)
  return { label, full }
}

function sessionTooltip(fullTitle: string, projectKey: string, running: boolean): string {
  return [
    fullTitle,
    `Project: ${cleanText(projectKey)}`,
    `Status: ${running ? "Running" : "Idle"}`,
    "Click to open in a new terminal",
  ].join("\n")
}

function emptyRow(): StatusTreeRow {
  return {
    kind: "status",
    reason: "empty",
    id: "status:empty",
    label: "No recent sessions",
    tooltip: "No OpenCode sessions found in the loaded projects.",
    icon: "statusEmpty",
    action: { type: "none" },
  }
}

function firstErrorRow(reason: string): StatusTreeRow {
  return {
    kind: "status",
    reason: "firstError",
    id: "status:error",
    label: "OpenCode unavailable · Retry",
    tooltip: reason,
    icon: "statusError",
    action: { type: "retry" },
  }
}

function offlineRow(reason: string): StatusTreeRow {
  return {
    kind: "status",
    reason: "offline",
    id: "status:offline",
    label: "Offline — showing last loaded sessions · Retry",
    tooltip: `${reason}\nShowing the last loaded sessions.`,
    icon: "statusOffline",
    action: { type: "retry" },
  }
}

function truncatedRow(): StatusTreeRow {
  return {
    kind: "status",
    reason: "truncated",
    id: "status:truncated",
    label: "Session list truncated",
    tooltip: "Only the most recent sessions were loaded; some older projects may be missing.",
    icon: "statusTruncated",
    action: { type: "none" },
  }
}

function errorReason(input: TreeViewInput): string {
  return sanitizeSingleLine(
    input.errorMessage,
    160,
    "Could not reach the OpenCode service",
  )
}

/**
 * Build the nested tree rows for one render pass.
 *
 * The presenter derives the current project, auto-expand target, effective
 * expanded set, reconciled transient state, and sidebar model from the
 * snapshot/preferences in one call. Project rows own nested child rows.
 */
export function buildTreeView(input: TreeViewInput): TreeView {
  const snapshot = input.snapshot

  if (!snapshot) {
    const transient = reconcileTransient(input.transient ?? {}, undefined)
    if (input.status === "error") {
      return {
        rows: [firstErrorRow(errorReason(input))],
        transient,
        expandedKeys: [],
      }
    }
    return {
      rows: [],
      message: "Loading sessions…",
      transient,
      expandedKeys: [],
    }
  }

  const currentKey = currentProjectKey(input.lastSessionID, {
    sessions: snapshot.sessions,
    projects: snapshot.projects,
  })
  const orderedGroups = groupSessions(snapshot.sessions, snapshot.projects, currentKey)
  const autoExpandKey = currentKey === undefined ? orderedGroups[0]?.key : undefined
  const targetKey = currentKey ?? autoExpandKey
  const transient = reconcileTransient(input.transient ?? {}, targetKey)
  const collapsedKey = activeCollapsedKey(transient, targetKey)
  const expandedKeys = effectiveExpandedForTarget(input.prefs, targetKey, collapsedKey)
  const limits: SidebarLimits = { ...DEFAULT_SIDEBAR_LIMITS, ...input.limits }

  // Running state is only authoritative while the live stream is healthy.
  // Offline/degraded/stale snapshots render sessions as idle and never mutate
  // the snapshot itself.
  const runningIDs: ReadonlySet<string> =
    input.status === "live" ? snapshot.runningIDs : UNVERIFIED_RUNNING_IDS
  const model = buildSidebarModel({
    sessions: snapshot.sessions,
    projects: snapshot.projects,
    currentKey,
    runningIDs,
    prefs: { expanded: expandedKeys, showAll: input.prefs.showAll },
    now: input.now,
    limits,
  })

  const sessionByID = new Map<string, SessionLike>()
  for (const session of snapshot.sessions) sessionByID.set(session.id, session)

  const offline = input.status === "degraded" || input.status === "error"
  const reason = errorReason(input)

  const rows: TreeRow[] = []
  if (offline) rows.push(offlineRow(reason))
  if (snapshot.truncated) rows.push(truncatedRow())

  if (model.groups.length === 0) {
    if (!offline) rows.push(emptyRow())
  } else {
    for (const group of model.groups) {
      const expanded = expandedKeys.includes(group.key)
      const projectName = sanitizeSingleLine(group.name, TITLE_MAX_LENGTH, "(unnamed)")
      const children: TreeRow[] = []

      if (expanded) {
        for (const session of group.sessions) {
          const titles = sessionTitles(session.title)
          const source = sessionByID.get(session.id)
          const targetDirectory =
            resolveDirectoryTarget({
              kind: "session",
              projectKey: group.key,
              location: source?.location,
            }) ?? group.key
          children.push({
            kind: "session",
            id: `session:${session.id}`,
            sessionID: session.id,
            projectKey: group.key,
            label: titles.label,
            description: session.time,
            tooltip: sessionTooltip(titles.full, group.key, session.running),
            icon: session.running ? "sessionRunning" : "sessionIdle",
            action: { type: "openSession", sessionID: session.id },
            running: session.running,
            targetDirectory,
            contextValue: "opencode.session",
          })
        }

        if (group.hidden > 0) {
          children.push({
            kind: "more",
            id: `more:${group.key}`,
            projectKey: group.key,
            label: `… ${group.hidden} more`,
            tooltip: `Show all sessions in ${projectName}`,
            icon: "more",
            action: { type: "openProjectPicker", projectKey: group.key },
            hidden: group.hidden,
          })
        }
      }

      rows.push({
        kind: "project",
        id: `project:${group.key}`,
        projectKey: group.key,
        targetDirectory: group.key,
        contextValue: "opencode.project",
        label: projectName,
        description: timeAgo(group.updated, input.now),
        tooltip: cleanText(group.key),
        icon: group.key === currentKey ? "projectCurrent" : "project",
        action: { type: "none" },
        current: group.key === currentKey,
        expanded,
        children,
      })
    }

    if (model.totalProjects > limits.projects) {
      rows.push({
        kind: "footer",
        id: "footer:showAll",
        showAll: model.showAll,
        label: model.showAll
          ? `Show recent ${limits.projects}`
          : `Show all ${model.totalProjects} projects`,
        tooltip: model.showAll
          ? `Show only the ${limits.projects} most recent projects`
          : `Show all ${model.totalProjects} projects with sessions`,
        icon: "footer",
        action: { type: "toggleShowAll" },
      })
    }
  }

  return {
    rows,
    currentKey,
    autoExpandKey,
    targetKey,
    transient,
    expandedKeys,
    model,
  }
}

export type QuickPickIconKind = "sessionIdle" | "sessionRunning"

export type QuickPickRow = {
  id: string
  sessionID: string
  label: string
  description: string
  detail: string
  tooltip: string
  icon: QuickPickIconKind
  running: boolean
  time: string
  /** Raw canonical identity used for project lookups/actions. */
  projectKey: string
  /** Sanitized project display name. */
  projectName: string
  action: { type: "openSession"; sessionID: string }
}

function pickerRow(
  session: SessionLike,
  projectKey: string,
  projectName: string,
  running: boolean,
  now: number,
  includeProject: boolean,
): QuickPickRow {
  const titles = sessionTitles(session.title)
  const relative = timeAgo(session.time.updated, now)
  const safeProject = sanitizeSingleLine(projectName, TITLE_MAX_LENGTH, "(unnamed)")
  const description = includeProject
    ? `${safeProject} · ${relative}${running ? " · Running" : ""}`
    : `${relative}${running ? " · Running" : ""}`
  return {
    id: `session:${session.id}`,
    sessionID: session.id,
    label: titles.label,
    description,
    detail: cleanText(projectKey),
    tooltip: sessionTooltip(titles.full, projectKey, running),
    icon: running ? "sessionRunning" : "sessionIdle",
    running,
    time: relative,
    projectKey,
    projectName: safeProject,
    action: { type: "openSession", sessionID: session.id },
  }
}

/**
 * Rows for one project's QuickPick: every session in that project, newest
 * first, regardless of the 3/10 tree limits or whether the project is among
 * the visible six.
 */
export function buildProjectPickerRows(input: {
  snapshot?: Snapshot
  projectKey: string
  now: number
}): QuickPickRow[] {
  const snapshot = input.snapshot
  if (!snapshot) return []
  const groups = groupSessions(snapshot.sessions, snapshot.projects)
  const group = groups.find((candidate) => candidate.key === input.projectKey)
  if (!group) return []
  return group.sessions.map((session) =>
    pickerRow(
      session,
      group.key,
      group.name,
      snapshot.runningIDs.has(session.id),
      input.now,
      false,
    ),
  )
}

/**
 * Rows for the global QuickPick: all eligible sessions across all projects,
 * newest `time.updated` first; ties break by project key then session id.
 */
export function buildGlobalPickerRows(input: {
  snapshot?: Snapshot
  now: number
}): QuickPickRow[] {
  const snapshot = input.snapshot
  if (!snapshot) return []
  const groups = groupSessions(snapshot.sessions, snapshot.projects)
  const entries: Array<{ session: SessionLike; projectKey: string; projectName: string }> = []
  for (const group of groups) {
    for (const session of group.sessions) {
      entries.push({ session, projectKey: group.key, projectName: group.name })
    }
  }
  entries.sort(
    (left, right) =>
      right.session.time.updated - left.session.time.updated ||
      left.projectKey.localeCompare(right.projectKey) ||
      left.session.id.localeCompare(right.session.id),
  )
  return entries.map(({ session, projectKey, projectName }) =>
    pickerRow(
      session,
      projectKey,
      projectName,
      snapshot.runningIDs.has(session.id),
      input.now,
      true,
    ),
  )
}
