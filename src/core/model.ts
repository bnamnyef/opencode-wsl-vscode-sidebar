/**
 * Pure domain model for the OpenCode projects tree.
 *
 * This module is independent of VS Code and of the wire format. Wire DTOs are
 * normalized in `contract.ts`; view rows and labels live in `presenter.ts`.
 * No imports are needed so the module can run under `node --test` directly.
 *
 * Public API: domain types, `DEFAULT_SIDEBAR_LIMITS`, `basename`, `timeAgo`,
 * `mergeSessions`, `projectKeyForSession`, `isEligibleSession`,
 * `currentProjectKey`, `groupSessions`, `buildSidebarModel`.
 */

export type SessionLike = {
  id: string
  projectID: string
  parentID?: string
  title?: string
  location: { directory: string }
  time: { updated: number; archived?: number }
}

export type ProjectLike = {
  id: string
  canonical: string
  name?: string
}

export type Prefs = {
  expanded: string[]
  showAll: boolean
}

export type SidebarSession = {
  id: string
  title: string
  time: string
  running: boolean
}

export type SidebarGroup = {
  key: string
  name: string
  updated: number
  expanded: boolean
  sessions: SidebarSession[]
  hidden: number
}

export type SidebarModel = {
  groups: SidebarGroup[]
  totalProjects: number
  hiddenProjects: number
  showAll: boolean
}

export type SidebarLimits = {
  projects: number
  collapsed: number
  expanded: number
}

export const DEFAULT_SIDEBAR_LIMITS: Readonly<SidebarLimits> = Object.freeze({
  projects: 6,
  collapsed: 3,
  expanded: 10,
})

export type RawGroup = {
  key: string
  name: string
  updated: number
  sessions: SessionLike[]
}

/** Minimal snapshot shape needed to resolve the current project. */
export type SnapshotRef = {
  sessions: readonly SessionLike[]
  projects: readonly ProjectLike[]
}

/** Return the last path segment, ignoring trailing slashes. */
export function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, "")
  if (!trimmed) return "/"
  const index = trimmed.lastIndexOf("/")
  return index === -1 ? trimmed : trimmed.slice(index + 1)
}

/** Compact relative time, matching OpenCode's built-in session picker. */
export function timeAgo(timestamp: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo`
  return `${Math.floor(days / 365)}y`
}

export function mergeSessions<T extends { id: string }>(...lists: T[][]): T[] {
  const map = new Map<string, T>()
  for (const list of lists) {
    for (const item of list) map.set(item.id, item)
  }
  return [...map.values()]
}

/**
 * Resolve the grouping key for a session: the canonical path of its project,
 * falling back to the session directory when the project is unknown.
 * Returns `undefined` for missing keys and the global project (`/`).
 */
export function projectKeyForSession(
  session: SessionLike,
  projects: readonly ProjectLike[],
): string | undefined {
  return keyForSession(session, projectMap(projects))
}

/**
 * Filter predicate shared by grouping and snapshot assembly.
 * Only non-archived root sessions belonging to a non-global project qualify.
 */
export function isEligibleSession(
  session: SessionLike,
  projects: readonly ProjectLike[],
): boolean {
  if (!session.id) return false
  if (session.parentID) return false
  if (session.time.archived !== undefined) return false
  return projectKeyForSession(session, projects) !== undefined
}

function projectMap(projects: readonly ProjectLike[]): Map<string, ProjectLike> {
  const byID = new Map<string, ProjectLike>()
  for (const project of projects) {
    const existing = byID.get(project.id)
    if (!existing || (!existing.name && project.name)) byID.set(project.id, project)
  }
  return byID
}

function keyForSession(
  session: SessionLike,
  byID: ReadonlyMap<string, ProjectLike>,
): string | undefined {
  const key = byID.get(session.projectID)?.canonical ?? session.location.directory
  if (!key || key === "/") return undefined
  return key
}

/**
 * Derive the current project key from the persisted last-opened session ID
 * and a snapshot of eligible sessions/projects.
 *
 * Returns `undefined` when there is no recorded session, the session is no
 * longer present, or it is not an eligible root session. There is deliberately
 * no fallback to the most recent project: "no current project" is a distinct
 * state from "the newest project is current". When duplicate session ids are
 * supplied, the last occurrence wins.
 */
export function currentProjectKey(
  lastSessionID: string | undefined,
  snapshot: SnapshotRef,
): string | undefined {
  if (!lastSessionID) return undefined
  let found: SessionLike | undefined
  for (let index = snapshot.sessions.length - 1; index >= 0; index -= 1) {
    if (snapshot.sessions[index].id === lastSessionID) {
      found = snapshot.sessions[index]
      break
    }
  }
  if (!found) return undefined
  if (found.parentID || found.time.archived !== undefined) return undefined
  return keyForSession(found, projectMap(snapshot.projects))
}

/**
 * Filter sessions and group them by canonical project path.
 *
 * Project IDs can be recreated for the same checkout, so grouping is by
 * canonical path rather than by project ID. Subagent sessions, archived
 * sessions and the global project (`/`) are excluded. Sessions inside a group
 * are ordered only by `time.updated` descending (ties deterministic by id);
 * `currentKey` pins the group, never a session.
 */
export function groupSessions(
  sessions: readonly SessionLike[],
  projects: readonly ProjectLike[],
  currentKey?: string,
): RawGroup[] {
  const byID = projectMap(projects)
  const nameByKey = new Map<string, string>()

  for (const project of projects) {
    const name = project.name?.trim()
    if (name && !nameByKey.get(project.canonical)) nameByKey.set(project.canonical, name)
    if (!nameByKey.has(project.canonical)) nameByKey.set(project.canonical, "")
  }

  const groups = new Map<string, RawGroup>()

  for (const session of sessions) {
    if (session.parentID) continue
    if (session.time.archived !== undefined) continue

    const project = byID.get(session.projectID)
    const key = keyForSession(session, byID)
    if (!key) continue

    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        name: project?.name?.trim() || nameByKey.get(key) || basename(key),
        updated: session.time.updated,
        sessions: [],
      }
      groups.set(key, group)
    }

    group.sessions.push(session)
    if (session.time.updated > group.updated) group.updated = session.time.updated
  }

  const result = [...groups.values()]
  for (const group of result) {
    group.sessions.sort(
      (left, right) =>
        right.time.updated - left.time.updated || left.id.localeCompare(right.id),
    )
  }
  result.sort((left, right) => {
    if (left.key === currentKey) return -1
    if (right.key === currentKey) return 1
    if (left.updated !== right.updated) return right.updated - left.updated
    return left.key.localeCompare(right.key)
  })

  return result
}

export type BuildSidebarModelInput = {
  sessions: readonly SessionLike[]
  projects: readonly ProjectLike[]
  currentKey?: string
  runningIDs: ReadonlySet<string>
  prefs: Prefs
  now: number
  limits?: Partial<SidebarLimits>
}

/**
 * Build the view-ready sidebar model. Callers pass effective `prefs.expanded`
 * (see `effectiveExpandedForTarget`); sessions are never pinned by a current
 * session id, only the current project is pinned first.
 */
export function buildSidebarModel(input: BuildSidebarModelInput): SidebarModel {
  const limits: SidebarLimits = { ...DEFAULT_SIDEBAR_LIMITS, ...input.limits }
  const groups = groupSessions(input.sessions, input.projects, input.currentKey)
  const expanded = new Set(input.prefs.expanded)
  const selected = input.prefs.showAll ? groups : groups.slice(0, limits.projects)

  return {
    groups: selected.map((group) => {
      const isExpanded = expanded.has(group.key)
      const ordered = [...group.sessions].sort(
        (left, right) =>
          right.time.updated - left.time.updated || left.id.localeCompare(right.id),
      )
      const visible = ordered.slice(0, isExpanded ? limits.expanded : limits.collapsed)

      return {
        key: group.key,
        name: group.name,
        updated: group.updated,
        expanded: isExpanded,
        sessions: visible.map((session) => ({
          id: session.id,
          title: session.title?.trim() || "(untitled)",
          time: timeAgo(session.time.updated, input.now),
          running: input.runningIDs.has(session.id),
        })),
        hidden: Math.max(0, ordered.length - visible.length),
      }
    }),
    totalProjects: groups.length,
    hiddenProjects: Math.max(0, groups.length - selected.length),
    showAll: input.prefs.showAll,
  }
}
