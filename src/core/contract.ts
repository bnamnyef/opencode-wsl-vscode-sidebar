/**
 * Wire contract: the only module that understands raw OpenCode HTTP JSON.
 *
 * All parsers accept `unknown` and never throw on malformed payloads: invalid
 * entries are dropped. Normalized results use the domain types from `model.ts`;
 * raw wire objects do not leave this module. Public API: raw wire types,
 * `SessionPage`, `ServiceInfo`, `WireEvent`, `Snapshot`, `normalizeSession`,
 * `normalizeSessionPage`, `normalizeProjects`, `normalizeActiveSessions`,
 * `normalizeInfo`, `normalizeEvent`, and `assembleSnapshot`.
 *
 * `assembleSnapshot({ pages, projects, activeIDs, maxSessions?, truncated?,
 * fetchedAt? })` merges fetched pages, dedupes by session id with
 * updated-wins semantics (ties go to the later entry), applies the safety cap
 * after dedupe and before eligibility filtering, filters ineligible sessions
 * using the full pre-filter project map, computes `runningIDs` as active ids
 * intersected with retained eligible root sessions, and returns a `Snapshot`
 * without any current-project state (that is derived at view time).
 */
import {
  isEligibleSession,
  type ProjectLike,
  type SessionLike,
} from "./model.ts"

export type RawSession = {
  id?: string
  projectID?: string
  parentID?: string | null
  title?: string | null
  location?: { directory?: string } | null
  time?: { updated?: number; archived?: number | null } | null
}

export type RawSessionPage = {
  data?: RawSession[]
  cursor?: { previous?: string | null; next?: string | null } | null
}

export type RawProject = {
  id?: string
  canonical?: string
  name?: string | null
}

export type RawActiveSessions = {
  data?: Record<string, { type?: string } | null>
}

export type RawInfo = {
  version?: string
  [key: string]: unknown
}

export type RawEvent = {
  id?: string
  created?: number
  type?: string
  location?: unknown
  data?: unknown
  durable?: boolean
}

/** Normalized `/api/session` page: sessions plus optional opaque next cursor. */
export type SessionPage = {
  sessions: SessionLike[]
  next?: string
}

/** Normalized `/api/info` response; a non-empty version is required. */
export type ServiceInfo = {
  version: string
  pid?: number
  hostname?: string
  urls: string[]
}

/** Normalized SSE event envelope; optional fields are omitted when absent. */
export type WireEvent = {
  id: string
  type: string
  created?: number
  data?: unknown
  location?: string
  durable?: boolean
}

export const DEFAULT_MAX_SESSIONS = 10_000
export const MAX_SESSION_ID_LENGTH = 256
export const MAX_SESSION_TITLE_LENGTH = 4_000

const ID_FORBIDDEN_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/

function capTitle(title: string): string {
  const chars = Array.from(title)
  if (chars.length <= MAX_SESSION_TITLE_LENGTH) return title
  return `${chars.slice(0, MAX_SESSION_TITLE_LENGTH - 1).join("")}…`
}

/**
 * Normalized snapshot consumed by the presenter and coordinator.
 * `sessions` contains eligible root sessions only; `projects` excludes the
 * global project (`/`); `runningIDs` is the intersection of active running
 * IDs with those root session IDs.
 */
export type Snapshot = {
  sessions: SessionLike[]
  projects: ProjectLike[]
  runningIDs: ReadonlySet<string>
  truncated: boolean
  fetchedAt: number
}

export type AssembleSnapshotInput = {
  /** Normalized session pages in fetch order (newest window first). */
  pages: readonly (readonly SessionLike[])[]
  projects: readonly ProjectLike[]
  /** Active session IDs, already normalized by `normalizeActiveSessions`. */
  activeIDs: ReadonlySet<string> | readonly string[]
  /** Safety cap on deduplicated sessions before eligibility filtering. */
  maxSessions?: number
  /** Set by the caller when paging itself stopped early. */
  truncated?: boolean
  fetchedAt?: number
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * Normalize one session. Requires a non-empty `id` (max 256 chars, no
 * control/invisible/BiDi characters) and a finite `time.updated`; otherwise
 * returns `undefined`. Titles are capped at 4000 code points; directories and
 * shorter titles are preserved verbatim so terminal arguments are not altered.
 * - `parentID: null/""` → absent (root)
 * - `time.archived: null` / missing → unarchived
 * - missing `title` → absent; missing `projectID` → `""` (directory fallback)
 */
export function normalizeSession(raw: unknown): SessionLike | undefined {
  const record = asRecord(raw)
  if (!record) return undefined

  const id = nonEmptyString(record.id)
  if (
    !id ||
    id.length > MAX_SESSION_ID_LENGTH ||
    ID_FORBIDDEN_CHARS.test(id)
  ) {
    return undefined
  }

  const timeRecord = asRecord(record.time)
  const updated = finiteNumber(timeRecord?.updated)
  if (updated === undefined) return undefined

  const archived = finiteNumber(timeRecord?.archived)
  const parentID = nonEmptyString(record.parentID)
  const title = typeof record.title === "string" ? capTitle(record.title) : undefined
  const projectID = typeof record.projectID === "string" ? record.projectID : ""
  const locationRecord = asRecord(record.location)
  const directory = typeof locationRecord?.directory === "string" ? locationRecord.directory : ""

  const time: SessionLike["time"] = archived === undefined ? { updated } : { updated, archived }
  return {
    id,
    projectID,
    ...(parentID === undefined ? {} : { parentID }),
    ...(title === undefined ? {} : { title }),
    location: { directory },
    time,
  }
}

/**
 * Normalize `/api/session`: `{ data, cursor: { previous, next } }`.
 * A malformed payload yields an empty page, never a throw.
 */
export function normalizeSessionPage(raw: unknown): SessionPage {
  const record = asRecord(raw)
  const sessions: SessionLike[] = []
  if (Array.isArray(record?.data)) {
    for (const item of record.data) {
      const session = normalizeSession(item)
      if (session) sessions.push(session)
    }
  }
  const cursor = asRecord(record?.cursor)
  const next = nonEmptyString(cursor?.next)
  return next === undefined ? { sessions } : { sessions, next }
}

function mergeProjectList(rawProjects: readonly ProjectLike[]): ProjectLike[] {
  const byID = new Map<string, ProjectLike>()
  for (const item of rawProjects) {
    if (!item || typeof item.id !== "string" || typeof item.canonical !== "string") continue
    const id = item.id
    const canonical = item.canonical
    if (!id || !canonical) continue
    const trimmedName = typeof item.name === "string" ? item.name.trim() : ""
    const candidate: ProjectLike =
      trimmedName.length > 0 ? { id, canonical, name: trimmedName } : { id, canonical }
    const existing = byID.get(id)
    if (!existing || (!existing.name && candidate.name)) byID.set(id, candidate)
  }
  return [...byID.values()]
}

/**
 * Normalize `/api/project` (a bare array). Invalid entries are dropped.
 * Missing/blank names are omitted so the model can fall back to basename.
 * Duplicate ids are collapsed; a later named entry upgrades an existing
 * nameless one.
 */
export function normalizeProjects(raw: unknown): ProjectLike[] {
  if (!Array.isArray(raw)) return []
  const projects: ProjectLike[] = []
  for (const item of raw) {
    const record = asRecord(item)
    if (!record) continue
    const id = nonEmptyString(record.id)
    const canonical = nonEmptyString(record.canonical)
    if (!id || !canonical) continue
    const trimmedName = typeof record.name === "string" ? record.name.trim() : ""
    const name = trimmedName.length > 0 ? trimmedName : undefined
    projects.push(name === undefined ? { id, canonical } : { id, canonical, name })
  }
  return mergeProjectList(projects)
}

/**
 * Normalize `/api/session/active` (`{data: {<id>: {type: "running"}}}`).
 * Only entries whose `type` is exactly `"running"` are returned.
 */
export function normalizeActiveSessions(raw: unknown): Set<string> {
  const record = asRecord(raw)
  const data = asRecord(record?.data)
  const ids = new Set<string>()
  if (!data) return ids
  for (const [id, value] of Object.entries(data)) {
    if (!id) continue
    const entry = asRecord(value)
    if (entry?.type === "running") ids.add(id)
  }
  return ids
}

/** Validate `/api/info`; requires a non-empty version string. */
export function normalizeInfo(raw: unknown): ServiceInfo | undefined {
  const record = asRecord(raw)
  if (!record) return undefined
  const version = nonEmptyString(record.version)
  if (!version) return undefined
  const info: ServiceInfo = { version, urls: [] }
  const pid = finiteNumber(record.pid)
  if (pid !== undefined) info.pid = pid
  if (typeof record.hostname === "string") info.hostname = record.hostname
  if (Array.isArray(record.urls)) {
    info.urls = record.urls.filter(
      (item): item is string => typeof item === "string",
    )
  }
  return info
}

/**
 * Normalize an SSE event envelope. Requires a non-empty `type` string;
 * `created`, `data`, `location` and `durable` are optional. `data` is kept as
 * `unknown` so consumers must narrow it themselves.
 */
export function normalizeEvent(raw: unknown): WireEvent | undefined {
  const record = asRecord(raw)
  if (!record) return undefined
  const type = nonEmptyString(record.type)
  if (!type) return undefined
  const event: WireEvent = {
    id: typeof record.id === "string" ? record.id : "",
    type,
  }
  const created = finiteNumber(record.created)
  if (created !== undefined) event.created = created
  if (Object.prototype.hasOwnProperty.call(record, "data")) event.data = record.data
  if (typeof record.location === "string") event.location = record.location
  if (typeof record.durable === "boolean") event.durable = record.durable
  return event
}

/**
 * Merge fetched pages into a normalized snapshot.
 *
 * - Sessions are deduplicated by id: the record with newer `time.updated`
 *   wins regardless of page order; ties go to the later record.
 * - The safety cap (`maxSessions`, default 10000) is applied to the
 *   deduplicated list before eligibility filtering; exceeding it (or an
 *   upstream `truncated` flag) sets `truncated: true`.
 * - Eligibility uses the full pre-filter project map (so a session pointing at
 *   the global project stays ineligible even if its directory looks local).
 * - `snapshot.projects` excludes duplicate ids, blank canonicals and `/`.
 * - `runningIDs` = active IDs ∩ retained eligible root session IDs.
 */
export function assembleSnapshot(input: AssembleSnapshotInput): Snapshot {
  const requestedMax = input.maxSessions
  const maxSessions =
    typeof requestedMax === "number" && Number.isFinite(requestedMax)
      ? Math.max(0, Math.floor(requestedMax))
      : DEFAULT_MAX_SESSIONS

  const byID = new Map<string, SessionLike>()
  for (const page of input.pages) {
    for (const session of page) {
      if (!session || typeof session.id !== "string" || !session.id) continue
      const existing = byID.get(session.id)
      if (!existing || session.time.updated >= existing.time.updated) {
        byID.set(session.id, session)
      }
    }
  }

  let deduped = [...byID.values()]
  let truncated = input.truncated === true
  if (deduped.length > maxSessions) {
    deduped = deduped.slice(0, maxSessions)
    truncated = true
  }

  // Eligibility must use the pre-filter projects, including the global `/`
  // record: a session with projectID "global" and directory "/home/x" must
  // stay ineligible rather than falling back to its directory.
  const allProjects = input.projects
  const sessions = deduped.filter((session) => isEligibleSession(session, allProjects))
  const projects = mergeProjectList(allProjects).filter(
    (project) => Boolean(project.canonical) && project.canonical !== "/",
  )

  const activeSet =
    input.activeIDs instanceof Set ? input.activeIDs : new Set<string>(input.activeIDs)
  const runningIDs = new Set<string>()
  for (const session of sessions) {
    if (activeSet.has(session.id)) runningIDs.add(session.id)
  }

  return {
    sessions,
    projects,
    runningIDs,
    truncated,
    fetchedAt: input.fetchedAt ?? 0,
  }
}
