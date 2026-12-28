/**
 * Pure command-boundary logic for project/session pinning and stale-pin cleanup.
 *
 * This module contains no VS Code imports and performs no I/O: it normalizes
 * command arguments (including real `TreeNode` wrappers), checks eligibility
 * against the latest snapshot, and computes the next pins together with
 * persist/prune decisions. The VS Code adapter only registers commands,
 * applies the resulting write, shows safe warnings and renders the tree.
 */
import { isValidSessionId } from "./launch.ts"
import {
  groupSessions,
  projectSectionForPath,
  type ProjectLike,
  type SessionLike,
} from "./model.ts"
import {
  parsePins,
  pruneStalePins,
  setProjectPinned,
  setSessionPinned,
  type Pins,
} from "./pins.ts"

export type PinCommandOperation =
  | "pinProject"
  | "unpinProject"
  | "pinSession"
  | "unpinSession"
  | "removePinnedItem"

export type PinCommandStatus =
  | "discovering"
  | "loading"
  | "recovering"
  | "live"
  | "degraded"
  | "error"

export type PinCommandSnapshot = {
  sessions: readonly SessionLike[]
  projects: readonly ProjectLike[]
  truncated?: boolean
}

export type StalePinTarget = {
  pinKind: "project" | "session"
  value: string
}

export type RemovePinTarget =
  | StalePinTarget
  | { pinKind: "unknown"; value: string }

export type PinWritePlan =
  | {
      kind: "invalid"
      reason: "argument" | "ineligible" | "no-snapshot"
      shouldPersist: false
      shouldPrune: false
    }
  | { kind: "noop"; shouldPersist: false; shouldPrune: false }
  | { kind: "write"; pins: Pins; shouldPersist: true; shouldPrune: boolean }

const UNSAFE_PIN_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function asSafeString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  if (value.length === 0 || value.trim().length === 0) return undefined
  if (UNSAFE_PIN_CHARS.test(value)) return undefined
  return value
}

/** Unwrap a VS Code `TreeNode`-shaped argument `{ row, ... }` once. */
export function unwrapPinRow(arg: unknown): unknown {
  const record = asRecord(arg)
  if (record && Object.prototype.hasOwnProperty.call(record, "row")) {
    return record.row
  }
  return arg
}

/**
 * Extract a project canonical key for pin/unpin. Accepts a bare string, a
 * direct project row or a `TreeNode` wrapper. Any other row kind (especially
 * a session row, which also carries `projectKey`) is rejected.
 */
export function extractPinProjectKey(arg: unknown): string | undefined {
  const value = unwrapPinRow(arg)
  if (typeof value === "string") return asSafeString(value)
  const row = asRecord(value)
  if (!row) return undefined
  if (row.kind !== undefined && row.kind !== "project") return undefined
  return asSafeString(row.projectKey)
}

/**
 * Extract a session ID for pin/unpin. Accepts a bare string, a direct session
 * row or a `TreeNode` wrapper; rejects project/stale/other row kinds.
 */
export function extractPinSessionID(arg: unknown): string | undefined {
  const value = unwrapPinRow(arg)
  if (typeof value === "string") return asSafeString(value)
  const row = asRecord(value)
  if (!row) return undefined
  if (row.kind !== undefined && row.kind !== "session") return undefined
  return asSafeString(row.sessionID)
}

function parseExplicitTargetString(value: string): StalePinTarget | undefined {
  if (value.startsWith("project:")) {
    const target = asSafeString(value.slice("project:".length))
    return target === undefined ? undefined : { pinKind: "project", value: target }
  }
  if (value.startsWith("session:")) {
    const target = asSafeString(value.slice("session:".length))
    return target === undefined ? undefined : { pinKind: "session", value: target }
  }
  return undefined
}

/**
 * Extract an explicitly typed stale-pin target. Object arguments must be a
 * stale row (`kind === "stalePin"`, or an explicit `pinKind`/`staleKind`
 * payload without a conflicting kind) carrying the matching project key or
 * session ID. Bare unprefixed strings are rejected here.
 */
export function extractStalePinTarget(arg: unknown): StalePinTarget | undefined {
  const value = unwrapPinRow(arg)
  if (typeof value === "string") {
    const safe = asSafeString(value)
    return safe === undefined ? undefined : parseExplicitTargetString(safe)
  }
  const row = asRecord(value)
  if (!row) return undefined
  if (row.kind !== undefined && row.kind !== "stalePin") return undefined
  const rawKind = row.pinKind ?? row.staleKind
  if (rawKind !== "project" && rawKind !== "session") return undefined
  const rawValue =
    rawKind === "project"
      ? row.projectKey ?? row.key ?? row.value
      : row.sessionID ?? row.key ?? row.value
  const target = asSafeString(rawValue)
  if (target === undefined) return undefined
  return { pinKind: rawKind, value: target }
}

/**
 * Extract a removePinnedItem target. Supports stale rows/TreeNodes, explicit
 * `project:`/`session:` strings and bare strings (returned as `unknown` so
 * the planner can resolve them against the current pins).
 */
export function extractRemovePinTarget(arg: unknown): RemovePinTarget | undefined {
  const value = unwrapPinRow(arg)
  if (typeof value === "string") {
    const safe = asSafeString(value)
    if (safe === undefined) return undefined
    if (safe.startsWith("project:") || safe.startsWith("session:")) {
      return parseExplicitTargetString(safe)
    }
    return { pinKind: "unknown", value: safe }
  }
  return extractStalePinTarget(value)
}

/**
 * Eligible project canonical keys and root session IDs for the current
 * snapshot. Projects must be classified Windows/WSL; sessions must belong to
 * an eligible group and have a valid session ID.
 */
export function eligiblePinIdentity(snapshot: PinCommandSnapshot): {
  projectKeys: Set<string>
  sessionIDs: Set<string>
} {
  const projectKeys = new Set<string>()
  const sessionIDs = new Set<string>()
  for (const group of groupSessions(snapshot.sessions, snapshot.projects)) {
    if (projectSectionForPath(group.key) === undefined) continue
    projectKeys.add(group.key)
    for (const session of group.sessions) {
      if (isValidSessionId(session.id)) sessionIDs.add(session.id)
    }
  }
  return { projectKeys, sessionIDs }
}

/** Prune only when the latest state is live and backed by an untruncated snapshot. */
export function shouldPrunePins(
  status: string,
  snapshot: PinCommandSnapshot | undefined,
): boolean {
  return status === "live" && snapshot !== undefined && snapshot.truncated !== true
}

function invalidPlan(
  reason: "argument" | "ineligible" | "no-snapshot",
): PinWritePlan {
  return {
    kind: "invalid",
    reason,
    shouldPersist: false,
    shouldPrune: false,
  }
}

function noopPlan(): PinWritePlan {
  return { kind: "noop", shouldPersist: false, shouldPrune: false }
}

/**
 * Plan one pin command against the latest pins/snapshot/status.
 *
 * - Invalid arguments, ineligible objects and missing snapshots return
 *   `invalid` without persisted side effects.
 * - State-preserving operations return `noop` (no persist, no prune).
 * - Actual changes return `write` with pruned pins only when the latest state
 *   is `live` and the snapshot exists and is not truncated.
 */
export function planPinCommand(input: {
  operation: PinCommandOperation
  arg: unknown
  pins: Pins
  snapshot?: PinCommandSnapshot
  status: string
}): PinWritePlan {
  const current = parsePins(input.pins)
  let next: Pins

  switch (input.operation) {
    case "pinProject":
    case "unpinProject": {
      const projectKey = extractPinProjectKey(input.arg)
      if (projectKey === undefined) return invalidPlan("argument")
      if (input.snapshot === undefined) return invalidPlan("no-snapshot")
      if (!eligiblePinIdentity(input.snapshot).projectKeys.has(projectKey)) {
        return invalidPlan("ineligible")
      }
      next = setProjectPinned(
        current,
        projectKey,
        input.operation === "pinProject",
      )
      break
    }
    case "pinSession":
    case "unpinSession": {
      const sessionID = extractPinSessionID(input.arg)
      if (sessionID === undefined) return invalidPlan("argument")
      if (input.snapshot === undefined) return invalidPlan("no-snapshot")
      if (!eligiblePinIdentity(input.snapshot).sessionIDs.has(sessionID)) {
        return invalidPlan("ineligible")
      }
      next = setSessionPinned(
        current,
        sessionID,
        input.operation === "pinSession",
      )
      break
    }
    case "removePinnedItem": {
      const target = extractRemovePinTarget(input.arg)
      if (target === undefined) return invalidPlan("argument")
      let resolved: StalePinTarget
      if (target.pinKind === "unknown") {
        if (current.projects.includes(target.value)) {
          resolved = { pinKind: "project", value: target.value }
        } else if (current.sessions.includes(target.value)) {
          resolved = { pinKind: "session", value: target.value }
        } else {
          return noopPlan()
        }
      } else {
        resolved = target
      }
      next =
        resolved.pinKind === "project"
          ? setProjectPinned(current, resolved.value, false)
          : setSessionPinned(current, resolved.value, false)
      break
    }
  }

  if (next === current) return noopPlan()
  const shouldPrune = shouldPrunePins(input.status, input.snapshot)
  const pins =
    shouldPrune && input.snapshot !== undefined
      ? pruneStalePins(next, input.snapshot)
      : next
  return { kind: "write", pins, shouldPersist: true, shouldPrune }
}
