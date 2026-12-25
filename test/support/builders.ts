import type { Prefs, ProjectLike, SessionLike } from "../../src/core/model.ts"
import type { Snapshot } from "../../src/core/contract.ts"

export const NOW = 1_800_000_000_000

export function makeSession(
  id: string,
  projectID: string,
  directory: string,
  updated: number,
  extra: Partial<SessionLike> = {},
): SessionLike {
  return {
    id,
    projectID,
    title: id,
    location: { directory },
    time: { updated },
    ...extra,
  }
}

export function makeProject(id: string, canonical: string, name?: string): ProjectLike {
  return name === undefined ? { id, canonical } : { id, canonical, name }
}

export function prefs(overrides: Partial<Prefs> = {}): Prefs {
  return { expanded: [], showAll: false, ...overrides }
}

export function makeSnapshot(
  input: {
    sessions?: SessionLike[]
    projects?: ProjectLike[]
    runningIDs?: Iterable<string>
    truncated?: boolean
    fetchedAt?: number
  } = {},
): Snapshot {
  return {
    sessions: input.sessions ?? [],
    projects: input.projects ?? [],
    runningIDs: new Set(input.runningIDs ?? []),
    truncated: input.truncated ?? false,
    fetchedAt: input.fetchedAt ?? NOW,
  }
}
