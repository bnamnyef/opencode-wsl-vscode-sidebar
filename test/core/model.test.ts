// @spec:opencode-wsl-vscode-sidebar @ac:AC-1 @ac:AC-2 @ac:AC-3 @ac:AC-4
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  DEFAULT_SIDEBAR_LIMITS,
  basename,
  buildSidebarModel,
  currentProjectKey,
  groupSessions,
  isEligibleSession,
  mergeSessions,
  projectKeyForSession,
  timeAgo,
  type ProjectLike,
  type SessionLike,
} from "../../src/core/model.ts"
import { NOW, makeProject as project, makeSession as session } from "../support/builders.ts"

test("timeAgo uses compact units matching the TUI picker", () => {
  assert.equal(timeAgo(NOW, NOW), "now")
  assert.equal(timeAgo(NOW - 59_000, NOW), "now")
  assert.equal(timeAgo(NOW + 60_000, NOW), "now")
  assert.equal(timeAgo(NOW - 60_000, NOW), "1m")
  assert.equal(timeAgo(NOW - 3_599_000, NOW), "59m")
  assert.equal(timeAgo(NOW - 3_600_000, NOW), "1h")
  assert.equal(timeAgo(NOW - 86_400_000, NOW), "1d")
  assert.equal(timeAgo(NOW - 30 * 86_400_000, NOW), "1mo")
  assert.equal(timeAgo(NOW - 365 * 86_400_000, NOW), "1y")
})

test("basename handles root, trailing slashes, and non-ASCII paths", () => {
  assert.equal(basename("/home/lobmag"), "lobmag")
  assert.equal(basename("/home/lobmag/"), "lobmag")
  assert.equal(basename("/"), "/")
  assert.equal(basename(""), "/")
  assert.equal(basename("/mnt/d/中文 项目"), "中文 项目")
  assert.equal(basename("relative"), "relative")
})

test("mergeSessions dedupes by id with last-wins", () => {
  const merged = mergeSessions(
    [session("a", "p", "/a", 1, { title: "old" }), session("b", "p", "/a", 2)],
    [session("a", "p", "/a", 3, { title: "new" })],
  )
  assert.deepEqual(merged.map((item) => item.id), ["a", "b"])
  assert.equal(merged[0].title, "new")
  assert.equal(merged[0].time.updated, 3)
  assert.deepEqual(merged[0].time, { updated: 3 })
})

test("groupSessions filters children, archived sessions, global and empty keys", () => {
  const groups = groupSessions(
    [
      session("root", "p1", "/a", NOW),
      session("child", "p1", "/a", NOW, { parentID: "root" }),
      session("archived", "p1", "/a", NOW, { time: { updated: NOW, archived: NOW } }),
      session("archived-old", "p1", "/a", NOW, { time: { updated: NOW, archived: 0 } }),
      session("global", "global", "/home/looks-local", NOW),
      session("empty", "missing", "", NOW),
    ],
    [project("p1", "/a", "Alpha"), project("global", "/")],
  )

  assert.deepEqual(groups.map((group) => group.key), ["/a"])
  assert.deepEqual(groups[0].sessions.map((item) => item.id), ["root"])
})

test("groupSessions merges duplicate projectIDs by canonical path and picks a name", () => {
  const groups = groupSessions(
    [
      session("newer", "p1", "/a", NOW),
      session("older", "p2", "/a", NOW - 1_000),
    ],
    [project("p1", "/a"), project("p2", "/a", "  Alpha  ")],
  )

  assert.equal(groups.length, 1)
  assert.equal(groups[0].name, "Alpha")
  assert.deepEqual(groups[0].sessions.map((item) => item.id), ["newer", "older"])
  assert.equal(groups[0].updated, NOW)
})

test("groupSessions falls back to location.directory and basename names", () => {
  const groups = groupSessions(
    [
      session("s1", "unknown", "/home/me/work tree", NOW),
      session("s2", "p1", "/ignored", NOW - 1),
      session("s3", "p2", "/x", NOW - 2),
    ],
    [project("p1", "/home/me/alpha", "   "), project("p2", "/deep/path/beta")],
  )

  const byKey = new Map(groups.map((group) => [group.key, group]))
  assert.equal(byKey.get("/home/me/work tree")?.name, "work tree")
  assert.equal(byKey.get("/home/me/alpha")?.name, "alpha")
  assert.equal(byKey.get("/deep/path/beta")?.name, "beta")
  assert.equal(groups.length, 3)
})

test("groupSessions orders sessions by time.updated only and pins current project first", () => {
  const groups = groupSessions(
    [
      session("old", "p1", "/a", NOW - 10_000),
      session("new", "p1", "/a", NOW),
      session("mid", "p1", "/a", NOW - 1_000),
      session("other", "p2", "/b", NOW + 5_000),
      session("third", "p3", "/c", NOW - 20_000),
    ],
    [project("p1", "/a", "A"), project("p2", "/b", "B"), project("p3", "/c", "C")],
    "/a",
  )

  assert.deepEqual(groups.map((group) => group.key), ["/a", "/b", "/c"])
  assert.deepEqual(groups[0].sessions.map((item) => item.id), ["new", "mid", "old"])

  const unpinned = groupSessions(
    [
      session("old", "p1", "/a", NOW - 10_000),
      session("new", "p1", "/a", NOW),
      session("mid", "p1", "/a", NOW - 1_000),
      session("other", "p2", "/b", NOW + 5_000),
    ],
    [project("p1", "/a"), project("p2", "/b")],
  )
  assert.deepEqual(unpinned.map((group) => group.key), ["/b", "/a"])
  assert.deepEqual(unpinned[1].sessions.map((item) => item.id), ["new", "mid", "old"])
})

test("groupSessions ties are deterministic and projects without sessions vanish", () => {
  const groups = groupSessions(
    [session("b", "p1", "/a", NOW), session("a", "p1", "/a", NOW)],
    [project("p1", "/a"), project("empty", "/empty")],
  )
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].sessions.map((item) => item.id), ["a", "b"])
})

test("buildSidebarModel pins current project, limits to 6 projects, and counts hidden projects", () => {
  const sessions = Array.from({ length: 8 }, (_, index) =>
    session(`s${index}`, `p${index}`, `/project-${index}`, NOW - index * 1_000),
  )
  const projects = sessions.map((item, index) =>
    project(`p${index}`, `/project-${index}`, `Project ${index}`),
  )

  const model = buildSidebarModel({
    sessions,
    projects,
    currentKey: "/project-7",
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: false },
    now: NOW,
  })

  assert.equal(model.groups.length, 6)
  assert.equal(model.groups[0].key, "/project-7")
  assert.equal(model.groups[0].expanded, false)
  assert.equal(model.totalProjects, 8)
  assert.equal(model.hiddenProjects, 2)
  assert.equal(model.showAll, false)
  assert.deepEqual(DEFAULT_SIDEBAR_LIMITS, { projects: 6, collapsed: 3, expanded: 10 })
})

test("buildSidebarModel shows 3 sessions collapsed and 10 expanded with hidden counts", () => {
  const sessions = Array.from({ length: 12 }, (_, index) =>
    session(`s${index}`, "p1", "/a", NOW - index * 1_000),
  )
  const projects = [project("p1", "/a", "Alpha")]

  const collapsed = buildSidebarModel({
    sessions,
    projects,
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: false },
    now: NOW,
  })
  assert.equal(collapsed.groups[0].sessions.length, 3)
  assert.equal(collapsed.groups[0].hidden, 9)
  assert.equal(collapsed.groups[0].expanded, false)

  const expanded = buildSidebarModel({
    sessions,
    projects,
    runningIDs: new Set(),
    prefs: { expanded: ["/a"], showAll: false },
    now: NOW,
  })
  assert.equal(expanded.groups[0].expanded, true)
  assert.equal(expanded.groups[0].sessions.length, 10)
  assert.equal(expanded.groups[0].hidden, 2)
})

test("buildSidebarModel showAll displays every project with sessions", () => {
  const sessions = Array.from({ length: 8 }, (_, index) =>
    session(`s${index}`, `p${index}`, `/project-${index}`, NOW - index * 1_000),
  )
  const projects = sessions.map((item, index) =>
    project(`p${index}`, `/project-${index}`, `Project ${index}`),
  )

  const model = buildSidebarModel({
    sessions,
    projects,
    currentKey: "/project-0",
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
  })

  assert.equal(model.groups.length, 8)
  assert.equal(model.hiddenProjects, 0)
  assert.equal(model.showAll, true)
})

test("buildSidebarModel marks running, relative time, empty titles, and never pins sessions", () => {
  const model = buildSidebarModel({
    sessions: [
      session("older", "p1", "/a", NOW - 60_000, { title: "  " }),
      session("newer", "p1", "/a", NOW, { title: "Running" }),
    ],
    projects: [project("p1", "/a", "Alpha")],
    currentKey: "/a",
    runningIDs: new Set(["older"]),
    prefs: { expanded: ["/a"], showAll: false },
    now: NOW,
  })

  assert.equal(model.groups[0].sessions.length, 2)
  assert.equal(model.groups[0].sessions[0].id, "newer")
  assert.equal(model.groups[0].sessions[0].running, false)
  assert.equal(model.groups[0].sessions[1].id, "older")
  assert.equal(model.groups[0].sessions[1].title, "(untitled)")
  assert.equal(model.groups[0].sessions[1].running, true)
  assert.equal(model.groups[0].sessions[1].time, "1m")
  assert.equal("active" in model.groups[0].sessions[0], false)
})

test("buildSidebarModel supports custom limits", () => {
  const sessions = Array.from({ length: 5 }, (_, index) =>
    session(`s${index}`, "p1", "/a", NOW - index),
  )
  const model = buildSidebarModel({
    sessions,
    projects: [project("p1", "/a")],
    runningIDs: new Set(),
    prefs: { expanded: ["/a"], showAll: false },
    now: NOW,
    limits: { expanded: 2 },
  })
  assert.equal(model.groups[0].sessions.length, 2)
  assert.equal(model.groups[0].hidden, 3)
})

test("currentProjectKey maps lastSessionID through canonical and falls back to directory", () => {
  const sessions = [
    session("s1", "p1", "/irrelevant", NOW),
    session("s2", "missing-project", "/dir/fallback", NOW),
    session("s3", "p3", "/home/looks-local", NOW),
    session("s4", "p1", "/a", NOW, { parentID: "s1" }),
    session("s5", "p1", "/a", NOW, { time: { updated: NOW, archived: NOW } }),
  ]
  const projects: ProjectLike[] = [
    project("p1", "/home/me/alpha", "Alpha"),
    project("p3", "/"),
  ]
  const snapshot = { sessions, projects }

  assert.equal(currentProjectKey("s1", snapshot), "/home/me/alpha")
  assert.equal(currentProjectKey("s2", snapshot), "/dir/fallback")
  assert.equal(currentProjectKey("s3", snapshot), undefined)
  assert.equal(currentProjectKey("s4", snapshot), undefined)
  assert.equal(currentProjectKey("s5", snapshot), undefined)
  assert.equal(currentProjectKey("missing", snapshot), undefined)
  assert.equal(currentProjectKey(undefined, snapshot), undefined)
  assert.equal(currentProjectKey("", snapshot), undefined)
})

test("currentProjectKey uses the last occurrence of a duplicated session id", () => {
  const sessions = [
    session("s1", "p1", "/old", 1),
    session("s1", "p2", "/old", 2),
  ]
  const projects = [project("p1", "/one"), project("p2", "/two")]
  assert.equal(
    currentProjectKey("s1", { sessions, projects }),
    "/two",
  )
})

test("eligibility and projectKeyForSession share the same rules", () => {
  const projects = [project("p1", "/a", "Alpha"), project("global", "/")]
  const good = session("good", "p1", "/x", NOW)
  assert.equal(isEligibleSession(good, projects), true)
  assert.equal(projectKeyForSession(good, projects), "/a")
  assert.equal(
    isEligibleSession(session("child", "p1", "/x", NOW, { parentID: "good" }), projects),
    false,
  )
  assert.equal(
    isEligibleSession(
      session("arch", "p1", "/x", NOW, { time: { updated: NOW, archived: 1 } }),
      projects,
    ),
    false,
  )
  assert.equal(isEligibleSession(session("global", "global", "/home/x", NOW), projects), false)
  assert.equal(isEligibleSession(session("empty", "none", "", NOW), projects), false)
  assert.equal(projectKeyForSession(session("fallback", "none", "/dir", NOW), projects), "/dir")
})

test("a realistic mixed snapshot groups by canonical and keeps global out", () => {
  const sessions: SessionLike[] = [
    session("ses_a1", "proj_1", "/x", NOW - 500, { title: "Fix login" }),
    session("ses_child", "proj_1", "/x", NOW - 100, { parentID: "ses_a1" }),
    session("ses_a2", "proj_1_old_id", "/x", NOW - 1_000, { title: "Docs" }),
    session("ses_arch", "proj_1", "/x", NOW, { time: { updated: NOW, archived: NOW } }),
    session("ses_global", "global", "/", NOW),
    session("ses_b", "proj_2", "/work/b", NOW - 2_000, { title: "  " }),
  ]
  const projects: ProjectLike[] = [
    project("proj_1", "/home/me/a", "Project A"),
    project("proj_1", "/home/me/a"),
    project("proj_1_old_id", "/home/me/a"),
    project("proj_2", "/work/b"),
    project("global", "/"),
    project("zero", "/work/zero", "Zero"),
  ]
  const model = buildSidebarModel({
    sessions,
    projects,
    runningIDs: new Set(["ses_a1", "ses_child"]),
    prefs: { expanded: ["/home/me/a"], showAll: true },
    now: NOW,
  })
  assert.deepEqual(model.groups.map((g) => g.key), ["/home/me/a", "/work/b"])
  assert.equal(model.totalProjects, 2)
  assert.deepEqual(
    model.groups[0].sessions.map((s) => [s.id, s.title, s.running]),
    [
      ["ses_a1", "Fix login", true],
      ["ses_a2", "Docs", false],
    ],
  )
  assert.equal(model.groups[1].name, "b")
  assert.equal(model.groups[1].sessions[0].title, "(untitled)")
})
