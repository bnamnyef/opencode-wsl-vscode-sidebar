/**
 * Pure pinned-project/session persistence and validation helpers.
 *
 * Pins live in a dedicated `globalState` key (`opencodeProjects.pins`) with
 * schema `{ version: 1, projects: string[], sessions: string[] }`. Project
 * pins are matched by canonical path and session pins by session ID. This
 * module never imports VS Code, never mutates inputs, and never throws on
 * malformed persisted data.
 */
import { groupSessions, type ProjectLike, type SessionLike } from "./model.ts"
import { classifyTargetPath } from "./paths.ts"

export const PINS_STORAGE_KEY = "opencodeProjects.pins"
export const PINS_VERSION = 1 as const
export const MAX_PINNED_PROJECTS = 1000
export const MAX_PINNED_SESSIONS = 20000

export type Pins = {
  projects: string[]
  sessions: string[]
}

export type SerializedPins = {
  version: 1
  projects: string[]
  sessions: string[]
}

export type StalePins = {
  projects: string[]
  sessions: string[]
}

export type PinsSnapshotRef = {
  sessions: readonly SessionLike[]
  projects: readonly ProjectLike[]
}

// Controls, line/paragraph separators, BiDi format controls and zero-width
// characters are rejected so pinned strings cannot spoof UI text.
const UNSAFE_PIN_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/

function isValidPinItem(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.trim().length > 0 &&
    !UNSAFE_PIN_CHARS.test(value)
  )
}

function sanitizeList(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (result.length >= max) break
    if (!isValidPinItem(item) || seen.has(item)) continue
    seen.add(item)
    result.push(item)
  }
  return result
}

/** A fresh, mutable empty pin state. */
export function emptyPins(): Pins {
  return { projects: [], sessions: [] }
}

/**
 * Validate persisted pin data. Missing, damaged, non-object, non-array and
 * invalid entries are dropped; duplicates are removed preserving first-seen
 * order; each collection is capped at its frozen limit. Never throws.
 */
export function parsePins(raw: unknown): Pins {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return emptyPins()
  const record = raw as Record<string, unknown>
  return {
    projects: sanitizeList(record.projects, MAX_PINNED_PROJECTS),
    sessions: sanitizeList(record.sessions, MAX_PINNED_SESSIONS),
  }
}

/** Produce a clean versioned value safe to write to `globalState`. */
export function serializePins(pins: Pins): SerializedPins {
  const clean = parsePins(pins)
  return {
    version: PINS_VERSION,
    projects: clean.projects,
    sessions: clean.sessions,
  }
}

function sameCleanPins(input: Pins, current: Pins): boolean {
  const raw = input as unknown as
    | { projects?: unknown; sessions?: unknown }
    | null
    | undefined
  if (!raw || !Array.isArray(raw.projects) || !Array.isArray(raw.sessions)) {
    return false
  }
  if (
    raw.projects.length !== current.projects.length ||
    raw.sessions.length !== current.sessions.length
  ) {
    return false
  }
  return (
    raw.projects.every((item, index) => item === current.projects[index]) &&
    raw.sessions.every((item, index) => item === current.sessions[index])
  )
}

/** Return the same clean reference for clean input, or the normalized copy. */
function normalizedOrSame(pins: Pins, current: Pins = parsePins(pins)): Pins {
  return sameCleanPins(pins, current) ? pins : current
}

export function setProjectPinned(pins: Pins, key: string, pinned: boolean): Pins {
  const current = parsePins(pins)
  if (!isValidPinItem(key)) return normalizedOrSame(pins, current)
  const has = current.projects.includes(key)
  if (pinned === has) return normalizedOrSame(pins, current)
  if (pinned) {
    if (current.projects.length >= MAX_PINNED_PROJECTS) {
      return normalizedOrSame(pins, current)
    }
    return {
      projects: [...current.projects, key],
      sessions: current.sessions,
    }
  }
  return {
    projects: current.projects.filter((item) => item !== key),
    sessions: current.sessions,
  }
}

export function setSessionPinned(pins: Pins, sessionID: string, pinned: boolean): Pins {
  const current = parsePins(pins)
  if (!isValidPinItem(sessionID)) return normalizedOrSame(pins, current)
  const has = current.sessions.includes(sessionID)
  if (pinned === has) return normalizedOrSame(pins, current)
  if (pinned) {
    if (current.sessions.length >= MAX_PINNED_SESSIONS) {
      return normalizedOrSame(pins, current)
    }
    return {
      projects: current.projects,
      sessions: [...current.sessions, sessionID],
    }
  }
  return {
    projects: current.projects,
    sessions: current.sessions.filter((item) => item !== sessionID),
  }
}

export function toggleProjectPinned(pins: Pins, key: string): Pins {
  const current = parsePins(pins)
  if (!isValidPinItem(key)) return normalizedOrSame(pins, current)
  return setProjectPinned(pins, key, !current.projects.includes(key))
}

export function toggleSessionPinned(pins: Pins, sessionID: string): Pins {
  const current = parsePins(pins)
  if (!isValidPinItem(sessionID)) return normalizedOrSame(pins, current)
  return setSessionPinned(pins, sessionID, !current.sessions.includes(sessionID))
}

function eligibleKeys(snapshot: PinsSnapshotRef): {
  projects: Set<string>
  sessions: Set<string>
} {
  const projects = new Set<string>()
  const sessions = new Set<string>()
  const groups = groupSessions(snapshot.sessions, snapshot.projects)
  for (const group of groups) {
    if (classifyTargetPath(group.key).kind === "invalid") continue
    projects.add(group.key)
    for (const session of group.sessions) sessions.add(session.id)
  }
  return { projects, sessions }
}

/**
 * Pins that no longer match any eligible snapshot project or eligible root
 * session, preserving pin order. Archived/subagent/global sessions and
 * projects classified as invalid are stale.
 */
export function findStalePins(pins: Pins, snapshot: PinsSnapshotRef): StalePins {
  const clean = parsePins(pins)
  const eligible = eligibleKeys(snapshot)
  return {
    projects: clean.projects.filter((key) => !eligible.projects.has(key)),
    sessions: clean.sessions.filter((id) => !eligible.sessions.has(id)),
  }
}

/** Remove every pin that no longer matches the current snapshot. */
export function pruneStalePins(pins: Pins, snapshot: PinsSnapshotRef): Pins {
  const clean = parsePins(pins)
  const stale = findStalePins(clean, snapshot)
  const staleProjects = new Set(stale.projects)
  const staleSessions = new Set(stale.sessions)
  return {
    projects: clean.projects.filter((key) => !staleProjects.has(key)),
    sessions: clean.sessions.filter((id) => !staleSessions.has(id)),
  }
}
