// @spec:pinning-and-recent-projects @ac:AC-42 @ac:AC-43 @ac:AC-44 @ac:AC-45 @ac:AC-46 @ac:AC-47 @ac:AC-48 @ac:AC-49 @ac:AC-50 @ac:AC-51 @ac:AC-53
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  MAX_PINNED_PROJECTS,
  MAX_PINNED_SESSIONS,
  PINS_STORAGE_KEY,
  PINS_VERSION,
  findStalePins,
  parsePins,
  pruneStalePins,
  serializePins,
  setProjectPinned,
  setSessionPinned,
  toggleProjectPinned,
  toggleSessionPinned,
} from "../../src/core/pins.ts"
import { NOW, makeProject, makeSession, makeSnapshot } from "../support/builders.ts"

test("pins constants match the frozen persistence contract", () => {
  assert.equal(PINS_STORAGE_KEY, "opencodeProjects.pins")
  assert.equal(PINS_VERSION, 1)
  assert.equal(MAX_PINNED_PROJECTS, 1000)
  assert.equal(MAX_PINNED_SESSIONS, 20000)
})

test("parsePins accepts missing, damaged, non-array and invalid values without throwing", () => {
  assert.deepEqual(parsePins(undefined), { projects: [], sessions: [] })
  assert.deepEqual(parsePins(null), { projects: [], sessions: [] })
  assert.deepEqual(parsePins([]), { projects: [], sessions: [] })
  assert.deepEqual(parsePins("garbage"), { projects: [], sessions: [] })
  assert.deepEqual(parsePins(42), { projects: [], sessions: [] })
  assert.deepEqual(parsePins({ projects: "nope", sessions: { x: 1 } }), {
    projects: [],
    sessions: [],
  })
  assert.deepEqual(parsePins({}), { projects: [], sessions: [] })
  assert.deepEqual(
    parsePins({
      version: 1,
      projects: ["/b", 3, null, "", "   ", "/a", "/b", { x: 1 }, "/bad\u0000key", "/bad\u202Ekey", "/zero\u200Bwidth"],
      sessions: ["ses_b", "ses_a", "ses_b", "", "ses_\u0007bad", "ses_\u200Bzero"],
      extra: "ignored",
    }),
    { projects: ["/b", "/a"], sessions: ["ses_b", "ses_a"] },
  )
})

test("parsePins filters BiDi, zero-width and control characters in both collections", () => {
  const parsed = parsePins({
    projects: [
      "/home/ok",
      "/home/bad\u202E",
      "/home/bad\u200B",
      "/home/bad\u0085",
      "/home/bad\u2028",
    ],
    sessions: [
      "ses_ok",
      "ses_bad\u202E",
      "ses_bad\u200B",
      "ses_bad\u0000",
      "ses_bad\u2029",
    ],
  })
  assert.deepEqual(parsed.projects, ["/home/ok"])
  assert.deepEqual(parsed.sessions, ["ses_ok"])
})

test("parsePins truncates oversized collections to the first valid deduped entries", () => {
  const projects = [
    ...Array.from({ length: 1005 }, (_, index) => `/p${index}`),
    "/p0",
    "",
  ]
  const sessions = [
    ...Array.from({ length: 20005 }, (_, index) => `ses_${index}`),
    "ses_0",
  ]
  const parsed = parsePins({ projects, sessions })
  assert.equal(parsed.projects.length, 1000)
  assert.equal(parsed.projects[0], "/p0")
  assert.equal(parsed.projects[999], "/p999")
  assert.equal(parsed.sessions.length, 20000)
  assert.equal(parsed.sessions[0], "ses_0")
  assert.equal(parsed.sessions[19999], "ses_19999")
})

test("serializePins returns a clean versioned plain object and never mutates input", () => {
  const input = { projects: ["/a", "/a", ""], sessions: ["ses_1", "ses_1"] }
  const stored = serializePins(input)
  assert.deepEqual(stored, {
    version: 1,
    projects: ["/a"],
    sessions: ["ses_1"],
  })
  stored.projects.push("/b")
  assert.deepEqual(input.projects, ["/a", "/a", ""])
  assert.deepEqual(serializePins(parsePins(undefined)), {
    version: 1,
    projects: [],
    sessions: [],
  })
})

test("set/toggle project pins persist canonical keys and ignore invalid keys", () => {
  const empty = parsePins(undefined)
  const pinned = setProjectPinned(empty, "/home/a", true)
  assert.deepEqual(pinned, { projects: ["/home/a"], sessions: [] })
  assert.deepEqual(empty, { projects: [], sessions: [] })
  assert.equal(setProjectPinned(pinned, "/home/a", true), pinned)
  const withSession = setSessionPinned(pinned, "ses_1", true)
  assert.deepEqual(withSession, { projects: ["/home/a"], sessions: ["ses_1"] })

  const unpinned = setProjectPinned(withSession, "/home/a", false)
  assert.deepEqual(unpinned, { projects: [], sessions: ["ses_1"] })
  assert.equal(setProjectPinned(unpinned, "/missing", false), unpinned)

  assert.deepEqual(toggleProjectPinned(empty, "/x"), { projects: ["/x"], sessions: [] })
  assert.deepEqual(toggleProjectPinned({ projects: ["/x"], sessions: [] }, "/x"), {
    projects: [],
    sessions: [],
  })
  for (const invalid of ["", "   ", 3, null, undefined, "/bad\nkey", "/bad\u202Ekey"]) {
    assert.equal(setProjectPinned(empty, invalid as string, true), empty)
    assert.equal(toggleProjectPinned(empty, invalid as string), empty)
  }
})

test("set/toggle session pins persist session IDs and ignore invalid IDs", () => {
  const empty = parsePins(undefined)
  const pinned = setSessionPinned(empty, "ses_abc", true)
  assert.deepEqual(pinned, { projects: [], sessions: ["ses_abc"] })
  assert.equal(setSessionPinned(pinned, "ses_abc", true), pinned)
  assert.deepEqual(setSessionPinned(pinned, "ses_abc", false), {
    projects: [],
    sessions: [],
  })
  const toggled = toggleSessionPinned(empty, "ses_abc")
  assert.deepEqual(toggled, { projects: [], sessions: ["ses_abc"] })
  assert.deepEqual(toggleSessionPinned(toggled, "ses_abc"), {
    projects: [],
    sessions: [],
  })
  for (const invalid of ["", "  ", 7, null, undefined, "ses_\u0000", "ses_\u2066bidi"]) {
    assert.equal(setSessionPinned(empty, invalid as string, true), empty)
    assert.equal(toggleSessionPinned(empty, invalid as string), empty)
  }
})

test("set/toggle normalize dirty input on no-change while preserving identity for clean pins", () => {
  const dirty = {
    projects: ["/a", "/a", "", "/bad\u0000key"],
    sessions: ["ses_1", "ses_1", "ses_\u0000bad"],
  } as unknown as { projects: string[]; sessions: string[] }
  const normalized = setProjectPinned(dirty, "/a", true)
  assert.deepEqual(normalized, { projects: ["/a"], sessions: ["ses_1"] })
  assert.notEqual(normalized, dirty)
  const clean = normalized
  assert.equal(setProjectPinned(clean, "/a", true), clean)
  assert.equal(setProjectPinned(clean, "", true), clean)
  assert.equal(setSessionPinned(clean, "ses_1", true), clean)
  assert.equal(setSessionPinned(clean, "ses_\u0000bad", true), clean)
  assert.equal(toggleProjectPinned(clean, "/a").projects.length, 0)
  assert.equal(toggleSessionPinned(clean, "ses_1").sessions.length, 0)
  // Invalid key with dirty input still returns a normalized copy.
  const invalidOnDirty = setProjectPinned(dirty, "", true)
  assert.deepEqual(invalidOnDirty, { projects: ["/a"], sessions: ["ses_1"] })
  assert.notEqual(invalidOnDirty, dirty)
})

test("set pins never exceeds frozen capacity limits", () => {
  const projects = Array.from({ length: MAX_PINNED_PROJECTS }, (_, index) => `/p${index}`)
  const atLimit = parsePins({ projects, sessions: [] })
  assert.equal(setProjectPinned(atLimit, "/overflow", true), atLimit)
  assert.deepEqual(setProjectPinned(atLimit, "/p0", false).projects.length, MAX_PINNED_PROJECTS - 1)

  const sessions = Array.from({ length: MAX_PINNED_SESSIONS }, (_, index) => `ses_${index}`)
  const sessionsAtLimit = parsePins({ sessions })
  assert.equal(setSessionPinned(sessionsAtLimit, "ses_overflow", true), sessionsAtLimit)
  assert.deepEqual(
    setSessionPinned(sessionsAtLimit, "ses_0", false).sessions.length,
    MAX_PINNED_SESSIONS - 1,
  )
})

test("findStalePins reports only pins missing from eligible snapshot projects and root sessions", () => {
  const snapshot = makeSnapshot({
    projects: [
      makeProject("p1", "/home/a", "A"),
      makeProject("p1_alias", "/home/a", "A"),
      makeProject("p2", "/mnt/c/work", "Win"),
      makeProject("global", "/"),
    ],
    sessions: [
      makeSession("ses_a", "p1", "/home/a", NOW, { title: "A" }),
      makeSession("ses_a_alias", "p1_alias", "/home/a", NOW - 1000, { title: "A2" }),
      makeSession("ses_win", "p2", "/mnt/c/work", NOW - 2000),
      makeSession("ses_arch", "p1", "/home/a", NOW, {
        time: { updated: NOW, archived: NOW },
      }),
      makeSession("ses_child", "p1", "/home/a", NOW, { parentID: "ses_a" }),
      makeSession("ses_global", "global", "/home", NOW),
    ],
  })
  const pins = parsePins({
    projects: ["/home/a", "/mnt/c/work", "/removed/project"],
    sessions: ["ses_a", "ses_a_alias", "ses_win", "ses_arch", "ses_child", "ses_global", "ses_gone"],
  })
  const stale = findStalePins(pins, snapshot)
  assert.deepEqual(stale.projects, ["/removed/project"])
  assert.deepEqual(stale.sessions, ["ses_arch", "ses_child", "ses_global", "ses_gone"])
})

test("findStalePins treats invalid canonical projects as stale and ignores duplicates", () => {
  const snapshot = makeSnapshot({
    projects: [makeProject("p1", "/home/a"), makeProject("p2", "relative/path")],
    sessions: [
      makeSession("ses_a", "p1", "/home/a", NOW),
      makeSession("ses_rel", "p2", "relative/path", NOW),
    ],
  })
  const pins = parsePins({
    projects: ["/home/a", "relative/path"],
    sessions: ["ses_a", "ses_rel"],
  })
  const stale = findStalePins(pins, snapshot)
  assert.deepEqual(stale.projects, ["relative/path"])
  assert.deepEqual(stale.sessions, ["ses_rel"])
})

test("pruneStalePins keeps live pins and removes stale ones without mutating input", () => {
  const snapshot = makeSnapshot({
    projects: [makeProject("p1", "/home/a")],
    sessions: [makeSession("ses_a", "p1", "/home/a", NOW)],
  })
  const pins = parsePins({
    projects: ["/home/a", "/gone"],
    sessions: ["ses_a", "ses_gone"],
  })
  const pruned = pruneStalePins(pins, snapshot)
  assert.deepEqual(pruned, { projects: ["/home/a"], sessions: ["ses_a"] })
  assert.deepEqual(pins.projects, ["/home/a", "/gone"])
  assert.deepEqual(pins.sessions, ["ses_a", "ses_gone"])

  const clean = pruneStalePins(pruned, snapshot)
  assert.deepEqual(clean, pruned)
  assert.deepEqual(pruneStalePins(parsePins(undefined), snapshot), {
    projects: [],
    sessions: [],
  })
})

test("empty snapshot keeps every stored pin as stale", () => {
  const empty = makeSnapshot()
  const pins = parsePins({ projects: ["/a"], sessions: ["ses_a"] })
  assert.deepEqual(findStalePins(pins, empty), {
    projects: ["/a"],
    sessions: ["ses_a"],
  })
  assert.deepEqual(pruneStalePins(pins, empty), { projects: [], sessions: [] })
})
