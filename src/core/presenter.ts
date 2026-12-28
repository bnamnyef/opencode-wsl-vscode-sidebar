/**
 * Pure view-model layer: turns a snapshot + preferences + pins + connection
 * status into stable rows for the native tree and both QuickPicks.
 *
 * This module never imports VS Code or any transport code. Icons are abstract
 * kinds; the adapter maps them to ThemeIcons and commands.
 *
 * Public API: `ViewStatus`, `TreeIconKind`, `RowAction`, nested `TreeRow`
 * types, `TreeView`, `TreeViewInput`, `buildTreeView`, `QuickPickRow`,
 * `buildProjectPickerRows`, `buildGlobalPickerRows`, `sanitizeSingleLine`,
 * `sanitizeTitle`, `UNTITLED`, `TITLE_MAX_LENGTH`.
 *
 * TreeView contract:
 * - Loading/discovering (no snapshot yet): `message = "Loading sessions…"`,
 *   `rows = []`; recovering without snapshot uses
 *   `message = "Starting OpenCode service…"`. First error without snapshot
 *   renders only the clickable `status:error` retry row.
 * - With any snapshot (including empty) the root always contains fixed
 *   `section:windows` followed by `section:wsl`; status rows precede sections,
 *   live untruncated stale-pin rows follow sections, and the global footer is
 *   last. An empty section contains a placeholder row.
 * - `transient` in the result is the reconciled transient state; the adapter
 *   must store it after every render and pass it back on the next call.
 * - Project rows carry nested `children` only when expanded; collapsed rows
 *   have `children: []`. `more` appears only for expanded projects with
 *   hidden non-pinned sessions beyond the expanded limit.
 * - `currentKey` semantics: only the actual current project is marked
 *   current. With no current project the first visible project is
 *   auto-expanded via `autoExpandKey`/`targetKey` but is never marked current.
 * - Running flags are only trusted when `status === "live"`; degraded/error/
 *   loading/discovering snapshots render sessions as idle (unverified).
 * - Project rows have `action: { type: "none" }`; tree adapters use native
 *   collapsible state rather than attaching a command to collapsible rows.
 */
import {
  DEFAULT_SIDEBAR_LIMITS,
  SIDEBAR_SECTION_ORDER,
  buildSidebarModel,
  currentProjectKey,
  groupSessions,
  projectSectionForPath,
  timeAgo,
  type Prefs,
  type SessionLike,
  type SidebarGroup,
  type SidebarLimits,
  type SidebarModel,
  type SidebarSectionId,
} from "./model.ts"
import {
  activeCollapsedKey,
  effectiveExpandedForTarget,
  reconcileTransient,
  type TransientExpansion,
} from "./prefs.ts"
import type { Snapshot } from "./contract.ts"
import { resolveDirectoryTarget } from "./directory-actions.ts"
import { findStalePins, parsePins, type Pins } from "./pins.ts"

export type ViewStatus =
  | "discovering"
  | "loading"
  | "recovering"
  | "live"
  | "degraded"
  | "error"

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
  | "sectionWindows"
  | "sectionWsl"
  | "placeholder"
  | "stalePin"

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
  contextValue: "opencode.project" | "opencode.project.pinned"
  pinned: boolean
  current: boolean
  expanded: boolean
  children: TreeRow[]
}

export type SessionTreeRow = BaseTreeRow & {
  kind: "session"
  sessionID: string
  projectKey: string
  running: boolean
  pinned: boolean
  targetDirectory: string
  contextValue: "opencode.session" | "opencode.session.pinned"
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

export type SectionTreeRow = BaseTreeRow & {
  kind: "section"
  section: SidebarSectionId
  contextValue: "opencode.section"
  children: TreeRow[]
}

export type PlaceholderTreeRow = BaseTreeRow & {
  kind: "placeholder"
  section: SidebarSectionId
}

export type StalePinTreeRow = BaseTreeRow & {
  kind: "stalePin"
  pinKind: "project" | "session"
  key: string
  projectKey?: string
  sessionID?: string
  contextValue: "opencode.stalePin"
}

export type TreeRow =
  | SectionTreeRow
  | PlaceholderTreeRow
  | ProjectTreeRow
  | SessionTreeRow
  | MoreTreeRow
  | FooterTreeRow
  | StatusTreeRow
  | StalePinTreeRow

export type TreeView = {
  rows: TreeRow[]
  /** Value for `TreeView.message` (only set for initial loading). */
  message?: string
  currentKey?: string
  /** First visible project when there is no current project; never current. */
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
  pins?: Pins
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

function sessionTooltip(
  fullTitle: string,
  projectKey: string,
  running: boolean,
  pinned = false,
): string {
  const lines = [
    fullTitle,
    `Project: ${cleanText(projectKey)}`,
    `Status: ${running ? "Running" : "Idle"}`,
  ]
  if (pinned) lines.push("Pinned")
  lines.push("Click to open in a new terminal")
  return lines.join("\n")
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

function placeholderRow(section: SidebarSectionId): PlaceholderTreeRow {
  const label = section === "windows" ? "No Windows projects" : "No WSL projects"
  return {
    kind: "placeholder",
    id: `placeholder:${section}`,
    section,
    label,
    tooltip: label,
    icon: "placeholder",
    action: { type: "none" },
  }
}

function sectionRow(section: SidebarSectionId, children: TreeRow[]): SectionTreeRow {
  return {
    kind: "section",
    id: `section:${section}`,
    section,
    label: section === "windows" ? "Windows" : "WSL",
    tooltip: section === "windows" ? "Windows projects" : "WSL projects",
    icon: section === "windows" ? "sectionWindows" : "sectionWsl",
    action: { type: "none" },
    contextValue: "opencode.section",
    children,
  }
}

function stalePinRow(kind: "project" | "session", key: string): StalePinTreeRow {
  const label = kind === "project" ? "Stale pinned project" : "Stale pinned session"
  const tooltip =
    kind === "project"
      ? `Stale pinned project: ${cleanText(key)}`
      : `Stale pinned session: ${cleanText(key)}`
  const row: StalePinTreeRow = {
    kind: "stalePin",
    id: `stalePin:${kind}:${key}`,
    pinKind: kind,
    key,
    label,
    description: sanitizeSingleLine(key, TITLE_MAX_LENGTH, key),
    tooltip,
    icon: "stalePin",
    action: { type: "none" },
    contextValue: "opencode.stalePin",
  }
  if (kind === "project") row.projectKey = key
  else row.sessionID = key
  return row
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
 * expanded set, reconciled transient state, and dual-section sidebar model
 * from the snapshot/preferences/pins in one call.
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
      message:
        input.status === "recovering"
          ? "Starting OpenCode service…"
          : "Loading sessions…",
      transient,
      expandedKeys: [],
    }
  }

  const pins = parsePins(input.pins)
  const currentKey = currentProjectKey(input.lastSessionID, {
    sessions: snapshot.sessions,
    projects: snapshot.projects,
  })
  const limits: SidebarLimits = { ...DEFAULT_SIDEBAR_LIMITS, ...input.limits }

  // Running state is only authoritative while the live stream is healthy.
  // Offline/degraded/stale snapshots render sessions as idle and never mutate
  // the snapshot itself.
  const runningIDs: ReadonlySet<string> =
    input.status === "live" ? snapshot.runningIDs : UNVERIFIED_RUNNING_IDS

  const preliminary = buildSidebarModel({
    sessions: snapshot.sessions,
    projects: snapshot.projects,
    currentKey,
    runningIDs,
    prefs: input.prefs,
    now: input.now,
    limits,
    pins,
  })
  const autoExpandKey = currentKey === undefined ? preliminary.groups[0]?.key : undefined
  const targetKey = currentKey ?? autoExpandKey
  const transient = reconcileTransient(input.transient ?? {}, targetKey)
  const collapsedKey = activeCollapsedKey(transient, targetKey)
  const expandedKeys = effectiveExpandedForTarget(
    input.prefs,
    targetKey,
    collapsedKey,
  )

  const model = buildSidebarModel({
    sessions: snapshot.sessions,
    projects: snapshot.projects,
    currentKey,
    runningIDs,
    prefs: { expanded: expandedKeys, showAll: input.prefs.showAll },
    now: input.now,
    limits,
    pins,
  })

  const sessionByID = new Map<string, SessionLike>()
  for (const session of snapshot.sessions) sessionByID.set(session.id, session)

  const offline = input.status === "degraded" || input.status === "error"
  const reason = errorReason(input)

  const rows: TreeRow[] = []
  if (offline) rows.push(offlineRow(reason))
  if (snapshot.truncated) rows.push(truncatedRow())

  const buildProjectRow = (group: SidebarGroup): ProjectTreeRow => {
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
        const baseTooltip = sessionTooltip(
          titles.full,
          group.key,
          session.running,
          session.pinned,
        )
        children.push({
          kind: "session",
          id: `session:${session.id}`,
          sessionID: session.id,
          projectKey: group.key,
          label: titles.label,
          description: session.pinned ? `${session.time} · Pinned` : session.time,
          tooltip: baseTooltip,
          icon: session.running ? "sessionRunning" : "sessionIdle",
          action: { type: "openSession", sessionID: session.id },
          running: session.running,
          pinned: session.pinned,
          targetDirectory,
          contextValue: session.pinned
            ? "opencode.session.pinned"
            : "opencode.session",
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

    const relative = timeAgo(group.updated, input.now)
    const tooltip = group.pinned
      ? `${cleanText(group.key)}\nPinned`
      : cleanText(group.key)
    return {
      kind: "project",
      id: `project:${group.key}`,
      projectKey: group.key,
      targetDirectory: group.key,
      contextValue: group.pinned ? "opencode.project.pinned" : "opencode.project",
      pinned: group.pinned,
      label: projectName,
      description: group.pinned ? `${relative} · Pinned` : relative,
      tooltip,
      icon: group.key === currentKey ? "projectCurrent" : "project",
      action: { type: "none" },
      current: group.key === currentKey,
      expanded,
      children,
    }
  }

  for (const section of SIDEBAR_SECTION_ORDER) {
    const sectionModel = model.sections[section]
    const children: TreeRow[] =
      sectionModel.groups.length === 0
        ? [placeholderRow(section)]
        : sectionModel.groups.map(buildProjectRow)
    rows.push(sectionRow(section, children))
  }

  if (input.status === "live" && !snapshot.truncated) {
    const stale = findStalePins(pins, snapshot)
    for (const key of stale.projects) rows.push(stalePinRow("project", key))
    for (const id of stale.sessions) rows.push(stalePinRow("session", id))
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
  pinned: boolean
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
  pinned: boolean,
  now: number,
  includeProject: boolean,
): QuickPickRow {
  const titles = sessionTitles(session.title)
  const relative = timeAgo(session.time.updated, now)
  const safeProject = sanitizeSingleLine(projectName, TITLE_MAX_LENGTH, "(unnamed)")
  const markers: string[] = []
  if (running) markers.push("Running")
  if (pinned) markers.push("Pinned")
  const suffix = markers.length > 0 ? ` · ${markers.join(" · ")}` : ""
  const description = includeProject
    ? `${safeProject} · ${relative}${suffix}`
    : `${relative}${suffix}`
  return {
    id: `session:${session.id}`,
    sessionID: session.id,
    label: titles.label,
    description,
    detail: cleanText(projectKey),
    tooltip: sessionTooltip(titles.full, projectKey, running, pinned),
    icon: running ? "sessionRunning" : "sessionIdle",
    running,
    pinned,
    time: relative,
    projectKey,
    projectName: safeProject,
    action: { type: "openSession", sessionID: session.id },
  }
}

/**
 * Rows for one project's QuickPick: all pinned sessions first, then all
 * unpinned sessions (each newest first, id ascending on ties), regardless of
 * the 3/10 tree limits or whether the project is among the visible recent
 * projects.
 */
export function buildProjectPickerRows(input: {
  snapshot?: Snapshot
  projectKey: string
  now: number
  pins?: Pins
}): QuickPickRow[] {
  const snapshot = input.snapshot
  if (!snapshot) return []
  const pins = parsePins(input.pins)
  const pinnedIDs = new Set(pins.sessions)
  const groups = groupSessions(snapshot.sessions, snapshot.projects).filter(
    (group) => projectSectionForPath(group.key) !== undefined,
  )
  const group = groups.find((candidate) => candidate.key === input.projectKey)
  if (!group) return []
  const ordered = [
    ...group.sessions.filter((session) => pinnedIDs.has(session.id)),
    ...group.sessions.filter((session) => !pinnedIDs.has(session.id)),
  ]
  return ordered.map((session) =>
    pickerRow(
      session,
      group.key,
      group.name,
      snapshot.runningIDs.has(session.id),
      pinnedIDs.has(session.id),
      input.now,
      false,
    ),
  )
}

/**
 * Rows for the global QuickPick: all eligible sessions across all projects,
 * newest `time.updated` first; ties break by project key then session id.
 * Pinned sessions are marked but never reorder this list.
 */
export function buildGlobalPickerRows(input: {
  snapshot?: Snapshot
  now: number
  pins?: Pins
}): QuickPickRow[] {
  const snapshot = input.snapshot
  if (!snapshot) return []
  const pins = parsePins(input.pins)
  const pinnedIDs = new Set(pins.sessions)
  const groups = groupSessions(snapshot.sessions, snapshot.projects).filter(
    (group) => projectSectionForPath(group.key) !== undefined,
  )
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
      pinnedIDs.has(session.id),
      input.now,
      true,
    ),
  )
}
