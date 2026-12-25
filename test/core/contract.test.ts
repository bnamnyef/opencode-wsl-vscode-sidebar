// @spec:opencode-wsl-vscode-sidebar @ac:AC-1 @ac:AC-4
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  DEFAULT_MAX_SESSIONS,
  MAX_SESSION_ID_LENGTH,
  MAX_SESSION_TITLE_LENGTH,
  assembleSnapshot,
  normalizeActiveSessions,
  normalizeEvent,
  normalizeInfo,
  normalizeProjects,
  normalizeSession,
  normalizeSessionPage,
  type RawSession,
} from "../../src/core/contract.ts"
import { NOW, makeProject, makeSession } from "../support/builders.ts"

test("normalizeSession accepts realistic wire sessions and handles null/optional fields", () => {
  const raw: RawSession & Record<string, unknown> = {
    id: "ses_abc",
    projectID: "proj_1",
    agent: "build",
    cost: 0.09,
    outcome: "succeeded",
    parentID: null,
    title: "  Fix login  ",
    location: { directory: "/home/me/app" },
    time: { updated: NOW, archived: null },
  }
  assert.deepEqual(normalizeSession(raw), {
    id: "ses_abc",
    projectID: "proj_1",
    title: "  Fix login  ",
    location: { directory: "/home/me/app" },
    time: { updated: NOW },
  })

  const rootNoTitle = normalizeSession({
    id: "ses_root",
    projectID: "proj_1",
    parentID: "",
    location: null,
    time: { updated: 5 },
  })
  assert.deepEqual(rootNoTitle, {
    id: "ses_root",
    projectID: "proj_1",
    location: { directory: "" },
    time: { updated: 5 },
  })

  const childArchived = normalizeSession({
    id: "ses_child",
    parentID: "ses_abc",
    time: { updated: 0, archived: 0 },
  })
  assert.equal(childArchived?.parentID, "ses_abc")
  assert.equal(childArchived?.projectID, "")
  assert.deepEqual(childArchived?.time, { updated: 0, archived: 0 })
  assert.equal(childArchived?.title, undefined)

  const sparse = normalizeSession({
    id: "ses_sparse",
    projectID: 123,
    title: 42,
    location: null,
    time: { updated: "nope", archived: null },
  })
  assert.equal(sparse, undefined)
})

test("normalizeSession drops entries missing id or a finite updated timestamp", () => {
  assert.equal(normalizeSession(null), undefined)
  assert.equal(normalizeSession([]), undefined)
  assert.equal(normalizeSession({ time: { updated: 1 } }), undefined)
  assert.equal(normalizeSession({ id: "", time: { updated: 1 } }), undefined)
  assert.equal(normalizeSession({ id: "ses_1", time: {} }), undefined)
  assert.equal(normalizeSession({ id: "ses_1", time: { updated: "1" } }), undefined)
  assert.equal(normalizeSession({ id: "ses_1", time: { updated: Number.NaN } }), undefined)
  assert.equal(normalizeSession({ id: "ses_1", time: { updated: Number.POSITIVE_INFINITY } }), undefined)
  assert.equal(normalizeSession({ id: "ses_1" }), undefined)
})

test("normalizeSession rejects ids with control/invisible characters or over max length", () => {
  const raw = (id: string) => ({
    id,
    projectID: "p1",
    location: { directory: "/a" },
    time: { updated: 1 },
  })
  const invisible = [
    "ses_bad\u0000id",
    "ses_bad\nid",
    "ses_bad\u007fid",
    "ses_bad\u200Bid",
    "ses_bad\u202Eid",
    "ses_bad\u2066id",
    "ses_bad\uFEFFid",
    "ses_bad\u061Cid",
  ]
  for (const id of invisible) {
    assert.equal(normalizeSession(raw(id)), undefined, JSON.stringify(id))
  }
  const maxId = `ses_${"a".repeat(MAX_SESSION_ID_LENGTH - 4)}`
  assert.equal(maxId.length, MAX_SESSION_ID_LENGTH)
  assert.equal(normalizeSession(raw(maxId))?.id, maxId)
  assert.equal(normalizeSession(raw(`${maxId}a`)), undefined)
})

test("normalizeSession caps title length without trimming or altering stored paths", () => {
  const directory = "/mnt/d/中文 项目/with space "
  const shortTitle = `  Fix \u200B login  `
  const short = normalizeSession({
    id: "ses_short",
    projectID: "p1",
    title: shortTitle,
    location: { directory },
    time: { updated: 1 },
  })
  assert.equal(short?.title, shortTitle)
  assert.equal(short?.location.directory, directory)

  const exactTitle = `${"x".repeat(MAX_SESSION_TITLE_LENGTH - 1)}尾`
  assert.equal(Array.from(exactTitle).length, MAX_SESSION_TITLE_LENGTH)
  const exact = normalizeSession({
    id: "ses_exact",
    projectID: "p1",
    title: exactTitle,
    location: { directory: "/a" },
    time: { updated: 1 },
  })
  assert.equal(exact?.title, exactTitle)

  const oversizeTitle = `start-${"长".repeat(MAX_SESSION_TITLE_LENGTH + 500)}`
  const oversize = normalizeSession({
    id: "ses_long",
    projectID: "p1",
    title: oversizeTitle,
    location: { directory: "/a" },
    time: { updated: 1 },
  })
  assert.ok(oversize?.title)
  assert.ok(Array.from(oversize.title).length <= MAX_SESSION_TITLE_LENGTH)
  assert.ok(oversize.title.startsWith("start-"))
})

test("normalizeSessionPage parses data and cursor.next defensively", () => {
  const page = normalizeSessionPage({
    data: [
      { id: "ses_1", projectID: "p1", location: { directory: "/a" }, time: { updated: 10 } },
      { id: "", time: { updated: 1 } },
      { id: "ses_2", projectID: "p1", title: "Two", time: { updated: 20 } },
    ],
    cursor: { previous: "opaque-prev", next: "opaque-next" },
  })
  assert.deepEqual(page.sessions.map((s) => s.id), ["ses_1", "ses_2"])
  assert.equal(page.next, "opaque-next")

  assert.deepEqual(normalizeSessionPage(null), { sessions: [] })
  assert.deepEqual(normalizeSessionPage({ data: "nope", cursor: 5 }), { sessions: [] })
  assert.deepEqual(normalizeSessionPage({ data: [], cursor: { next: null } }), { sessions: [] })
  assert.deepEqual(normalizeSessionPage({ data: [], cursor: { next: "" } }), { sessions: [] })
})

test("normalizeProjects handles bare array, missing names, duplicates and malformed entries", () => {
  const projects = normalizeProjects([
    { id: "p1", canonical: "/home/me/a", name: "  Alpha  " },
    { id: "p2", canonical: "/home/me/b" },
    { id: "p2", canonical: "/home/me/b-upgraded", name: "Beta" },
    { id: "p3", canonical: "/home/me/c", name: "   " },
    { id: "", canonical: "/bad" },
    { id: "p4", canonical: "" },
    null,
    "junk",
    { id: "global", canonical: "/", name: null },
  ])
  assert.deepEqual(projects, [
    { id: "p1", canonical: "/home/me/a", name: "Alpha" },
    { id: "p2", canonical: "/home/me/b-upgraded", name: "Beta" },
    { id: "p3", canonical: "/home/me/c" },
    { id: "global", canonical: "/" },
  ])
  assert.deepEqual(normalizeProjects({ data: [{ id: "p1", canonical: "/a" }] }), [])
  assert.deepEqual(normalizeProjects(null), [])
  assert.deepEqual(normalizeProjects(undefined), [])
})

test("normalizeActiveSessions keeps only entries whose type is running", () => {
  const active = normalizeActiveSessions({
    data: {
      ses_root: { type: "running" },
      ses_child: { type: "running" },
      ses_other: { type: "paused" },
      ses_empty: {},
      ses_null: null,
      "": { type: "running" },
    },
  })
  assert.deepEqual([...active].sort(), ["ses_child", "ses_root"])
  assert.equal(normalizeActiveSessions({}).size, 0)
  assert.equal(normalizeActiveSessions({ data: [] }).size, 0)
  assert.equal(normalizeActiveSessions(null).size, 0)
})

test("normalizeInfo requires a non-empty version and extracts optional metadata", () => {
  const info = normalizeInfo({
    version: "2.6.7",
    pid: 686,
    hostname: "desktop",
    urls: ["http://127.0.0.1:49374", 42],
    paths: { tmp: "/tmp/opencode" },
  })
  assert.deepEqual(info, {
    version: "2.6.7",
    pid: 686,
    hostname: "desktop",
    urls: ["http://127.0.0.1:49374"],
  })
  assert.deepEqual(normalizeInfo({ version: "2.6.7" }), { version: "2.6.7", urls: [] })
  assert.equal(normalizeInfo({}), undefined)
  assert.equal(normalizeInfo({ version: "" }), undefined)
  assert.equal(normalizeInfo({ version: 7 }), undefined)
  assert.equal(normalizeInfo(null), undefined)
  assert.equal(normalizeInfo([]), undefined)
})

test("normalizeEvent handles full envelopes and minimal server.connected frames", () => {
  const raw = {
    id: "evt_1",
    created: NOW,
    type: "session.execution.started",
    location: "/home/me/a",
    data: { sessionID: "ses_1" },
    durable: true,
  }
  assert.deepEqual(normalizeEvent(raw), {
    id: "evt_1",
    created: NOW,
    type: "session.execution.started",
    location: "/home/me/a",
    data: { sessionID: "ses_1" },
    durable: true,
  })
  assert.deepEqual(
    normalizeEvent({ id: "evt_2", type: "server.connected", data: { stream: "abc" } }),
    { id: "evt_2", type: "server.connected", data: { stream: "abc" } },
  )
  assert.deepEqual(normalizeEvent({ type: "project.updated" }), {
    id: "",
    type: "project.updated",
  })
  assert.equal(normalizeEvent({ id: "x", data: {} }), undefined)
  assert.equal(normalizeEvent({ type: "" }), undefined)
  assert.equal(normalizeEvent({ type: 123 }), undefined)
  assert.equal(normalizeEvent("not an object"), undefined)
  assert.equal(normalizeEvent(null), undefined)
})

test("assembleSnapshot dedupes with updated-wins and filters ineligible sessions", () => {
  const projects = [
    makeProject("p1", "/home/me/a", "Alpha"),
    makeProject("p1_old", "/home/me/a"),
    makeProject("p2", "/home/me/b", "Beta"),
    makeProject("global", "/"),
  ]
  const page1 = [
    makeSession("ses_a", "p1", "/x", 110, { title: "new title" }),
    makeSession("ses_b", "p2", "/home/me/b", 90, { title: "tie old" }),
    makeSession("ses_child", "p1_old", "/x", 95, { parentID: "ses_a" }),
    makeSession("ses_arch", "p1", "/x", 80, { time: { updated: 80, archived: 50 } }),
  ]
  const page2 = [
    // Older duplicate on a later page must not overwrite the newer record.
    makeSession("ses_a", "p1_old", "/x", 100, { title: "stale older title" }),
    // Same timestamp on a later page: later wins.
    makeSession("ses_b", "p2", "/home/me/b", 90, { title: "tie new" }),
    makeSession("ses_global", "global", "/", 120),
    makeSession("ses_c", "p1", "/irrelevant", 70),
  ]

  const snapshot = assembleSnapshot({
    pages: [page1, page2],
    projects,
    activeIDs: new Set(),
    fetchedAt: 1234,
  })

  assert.deepEqual(snapshot.sessions.map((s) => s.id), ["ses_a", "ses_b", "ses_c"])
  assert.equal(snapshot.sessions[0].title, "new title")
  assert.equal(snapshot.sessions[0].time.updated, 110)
  assert.equal(snapshot.sessions[1].title, "tie new")
  assert.equal(snapshot.sessions[1].time.updated, 90)
  assert.deepEqual(snapshot.projects, projects.filter((p) => p.canonical !== "/"))
  assert.equal(snapshot.truncated, false)
  assert.equal(snapshot.fetchedAt, 1234)
  assert.equal("currentKey" in snapshot, false)
})

test("assembleSnapshot computes runningIDs as active running roots intersected with the snapshot", () => {
  const projects = [makeProject("p1", "/a"), makeProject("global", "/")]
  const snapshot = assembleSnapshot({
    pages: [
      [
        makeSession("ses_root", "p1", "/a", 3),
        makeSession("ses_child", "p1", "/a", 4, { parentID: "ses_root" }),
        makeSession("ses_arch", "p1", "/a", 5, { time: { updated: 5, archived: 1 } }),
        makeSession("ses_global", "global", "/", 6),
        makeSession("ses_idle", "p1", "/a", 2),
      ],
    ],
    projects,
    activeIDs: new Set(["ses_root", "ses_child", "ses_arch", "ses_global", "ses_gone"]),
  })
  assert.deepEqual([...snapshot.runningIDs], ["ses_root"])
  assert.deepEqual(snapshot.projects.map((p) => p.id), ["p1"])

  const withArray = assembleSnapshot({
    pages: [[makeSession("ses_root", "p1", "/a", 3)]],
    projects,
    activeIDs: ["ses_root", "ses_other"],
  })
  assert.deepEqual([...withArray.runningIDs], ["ses_root"])
})

test("assembleSnapshot enforces the safety cap before filtering and sets truncated", () => {
  const projects = [makeProject("p1", "/a")]
  const sessions = Array.from({ length: 6 }, (_, index) =>
    makeSession(`ses_${index}`, "p1", "/a", 100 - index),
  )
  const capped = assembleSnapshot({
    pages: [sessions.slice(0, 4), sessions.slice(4)],
    projects,
    activeIDs: new Set(),
    maxSessions: 3,
  })
  assert.deepEqual(capped.sessions.map((s) => s.id), ["ses_0", "ses_1", "ses_2"])
  assert.equal(capped.truncated, true)

  const mostlyChildren = assembleSnapshot({
    pages: [
      [
        makeSession("ses_0", "p1", "/a", 1),
        makeSession("ses_1", "p1", "/a", 2, { parentID: "ses_0" }),
        makeSession("ses_2", "p1", "/a", 3, { parentID: "ses_0" }),
      ],
    ],
    projects,
    activeIDs: new Set(),
    maxSessions: 2,
  })
  assert.deepEqual(mostlyChildren.sessions.map((s) => s.id), ["ses_0"])
  assert.equal(mostlyChildren.truncated, true)

  const upstream = assembleSnapshot({
    pages: [sessions.slice(0, 2)],
    projects,
    activeIDs: new Set(),
    truncated: true,
  })
  assert.equal(upstream.truncated, true)

  const exact = assembleSnapshot({
    pages: [sessions.slice(0, 3)],
    projects,
    activeIDs: new Set(),
    maxSessions: 3,
  })
  assert.equal(exact.truncated, false)

  const zero = assembleSnapshot({
    pages: [sessions.slice(0, 1)],
    projects,
    activeIDs: new Set(),
    maxSessions: 0,
  })
  assert.deepEqual(zero.sessions, [])
  assert.equal(zero.truncated, true)
  assert.equal(DEFAULT_MAX_SESSIONS, 10_000)
})

test("global project sessions stay ineligible even when their directory looks local", () => {
  const snapshot = assembleSnapshot({
    pages: [
      [
        makeSession("ses_hazard", "global", "/home/looks-local", 10),
        makeSession("ses_root", "p1", "/home/p1", 9),
        makeSession("ses_orphan", "missing", "/work/orphan", 8),
      ],
    ],
    projects: [makeProject("p1", "/home/p1", "P1"), makeProject("global", "/")],
    activeIDs: new Set(["ses_hazard", "ses_root", "ses_orphan"]),
  })
  assert.deepEqual(snapshot.sessions.map((s) => s.id), ["ses_root", "ses_orphan"])
  assert.deepEqual(snapshot.projects.map((p) => p.id), ["p1"])
  assert.deepEqual([...snapshot.runningIDs], ["ses_root", "ses_orphan"])
})

test("assembleSnapshot realistic multi-page fixture reproduces the sidebar data window", () => {
  const projects = [
    makeProject("p_alpha", "/home/me/alpha", "Alpha"),
    makeProject("p_alpha_legacy", "/home/me/alpha"),
    makeProject("p_beta", "/home/me/beta", "Beta"),
    makeProject("global", "/"),
  ]
  const pages = [
    [
      { id: "ses_a_new", projectID: "p_alpha", title: "Newest", location: { directory: "/home/me/alpha" }, time: { updated: NOW } },
      { id: "ses_sub", projectID: "p_alpha_legacy", parentID: "ses_a_new", location: { directory: "/home/me/alpha" }, time: { updated: NOW - 1 } },
      { id: "ses_a_old", projectID: "p_alpha_legacy", title: "", location: { directory: "/home/me/alpha" }, time: { updated: NOW - 200_000, archived: null } },
    ],
    [
      { id: "ses_b", projectID: "p_beta", title: "Beta work", location: { directory: "/home/me/beta" }, time: { updated: NOW - 100_000, archived: null } },
      { id: "ses_arch", projectID: "p_alpha", location: { directory: "/home/me/alpha" }, time: { updated: NOW - 50, archived: NOW - 50 } },
      { id: "ses_global", projectID: "global", location: { directory: "/" }, time: { updated: NOW - 10 } },
    ],
  ].map((raw) => normalizeSessionPage({ data: raw }).sessions)
  const projectsNorm = normalizeProjects([
    ...projects,
    { id: "p_empty", canonical: "/home/me/empty", name: "Empty" },
  ])
  const active = normalizeActiveSessions({
    data: {
      ses_a_new: { type: "running" },
      ses_sub: { type: "running" },
      ses_b: { type: "paused" },
    },
  })

  const snapshot = assembleSnapshot({
    pages,
    projects: projectsNorm,
    activeIDs: active,
    fetchedAt: NOW,
  })

  assert.deepEqual(snapshot.sessions.map((s) => s.id), ["ses_a_new", "ses_a_old", "ses_b"])
  assert.deepEqual([...snapshot.runningIDs], ["ses_a_new"])
  assert.equal(snapshot.sessions[1].time.archived, undefined)
  assert.equal(snapshot.sessions[1].title, "")
  assert.equal(snapshot.truncated, false)
  assert.deepEqual(snapshot.projects.map((p) => p.id), [
    "p_alpha",
    "p_alpha_legacy",
    "p_beta",
    "p_empty",
  ])
})
