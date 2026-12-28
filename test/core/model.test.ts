// @spec:opencode-wsl-vscode-sidebar @ac:AC-1 @ac:AC-2 @ac:AC-3 @ac:AC-4
// @spec:dual-tree-sidebar @ac:AC-36 @ac:AC-39 @ac:AC-40
// @spec:pinning-and-recent-projects @ac:AC-43 @ac:AC-44 @ac:AC-46 @ac:AC-47 @ac:AC-50 @ac:AC-51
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
  projectSectionForPath,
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

test("buildSidebarModel keeps the current project outside the 6 recent quota, so 8 projects show 7 and hide 1", () => {
  // AC-2/AC-44: pinned and current projects do not consume the 6-project quota.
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

  assert.equal(model.groups.length, 7)
  assert.equal(model.groups[0].key, "/project-7")
  assert.equal(model.groups[0].expanded, false)
  assert.equal(model.groups[0].current, true)
  assert.equal(model.totalProjects, 8)
  assert.equal(model.hiddenProjects, 1)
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

// @spec:dual-tree-sidebar @ac:AC-36
test("projectSectionForPath classifies Windows/WSL/invalid and the model partitions fixed sections", () => {
  assert.equal(projectSectionForPath("/mnt/c/work"), "windows")
  assert.equal(projectSectionForPath("C:\\work"), "windows")
  assert.equal(projectSectionForPath("/home/me/work"), "wsl")
  assert.equal(projectSectionForPath("/mnt/wsl/data"), "wsl")
  assert.equal(projectSectionForPath("relative/path"), undefined)
  assert.equal(projectSectionForPath("/bad/../escape"), undefined)

  const sessions = [
    session("ses_win_c", "pwc", "/mnt/c/work", NOW - 3_000),
    session("ses_win_d", "pwd", "D:\\data", NOW - 1_000),
    session("ses_wsl", "pwsl", "/home/me/work", NOW - 2_000),
    session("ses_invalid", "pinv", "relative/path", NOW),
  ]
  const projects = [
    project("pwc", "/mnt/c/work", "Win C"),
    project("pwd", "D:\\data", "Win D"),
    project("pwsl", "/home/me/work", "WSL Home"),
    project("pinv", "relative/path", "Invalid"),
  ]
  const model = buildSidebarModel({
    sessions,
    projects,
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
  })
  assert.deepEqual(model.sections.windows.groups.map((g) => g.key), ["D:\\data", "/mnt/c/work"])
  assert.deepEqual(model.sections.wsl.groups.map((g) => g.key), ["/home/me/work"])
  assert.equal(model.sections.windows.totalProjects, 2)
  assert.equal(model.sections.wsl.totalProjects, 1)
  assert.equal(model.totalProjects, 3)
  assert.deepEqual(
    model.groups.map((g) => [g.key, g.section]),
    [
      ["D:\\data", "windows"],
      ["/mnt/c/work", "windows"],
      ["/home/me/work", "wsl"],
    ],
  )
})

// @spec:pinning-and-recent-projects @ac:AC-43 @ac:AC-50
test("buildSidebarModel orders pinned-current, other pinned, current and rest with deterministic ties", () => {
  const make = (key: string, updated: number, projectID?: string) =>
    session(`s_${key}`, projectID ?? `p_${key}`, key, updated)
  const sessions = [
    make("/mnt/c/cur", NOW - 50_000),
    make("/mnt/c/p_new", NOW - 10_000),
    make("/mnt/c/p_a", NOW - 10_000),
    make("/mnt/c/p_b", NOW - 10_000),
    make("/mnt/c/plain_new", NOW - 1_000),
    make("/mnt/c/plain_old", NOW - 100_000),
  ]
  const projects = sessions.map((item) => project(item.projectID, item.location.directory))
  const pinned = { projects: ["/mnt/c/cur", "/mnt/c/p_new", "/mnt/c/p_a", "/mnt/c/p_b"], sessions: [] }

  const currentPinned = buildSidebarModel({
    sessions,
    projects,
    currentKey: "/mnt/c/cur",
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
    pins: pinned,
  })
  assert.deepEqual(
    currentPinned.sections.windows.groups.map((g) => [g.key, g.pinned, g.current]),
    [
      ["/mnt/c/cur", true, true],
      ["/mnt/c/p_a", true, false],
      ["/mnt/c/p_b", true, false],
      ["/mnt/c/p_new", true, false],
      ["/mnt/c/plain_new", false, false],
      ["/mnt/c/plain_old", false, false],
    ],
  )
  assert.equal(currentPinned.sections.windows.groups[0].section, "windows")

  const currentUnpinned = buildSidebarModel({
    sessions,
    projects,
    currentKey: "/mnt/c/plain_old",
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
    pins: pinned,
  })
  assert.deepEqual(
    currentUnpinned.sections.windows.groups.map((g) => [g.key, g.pinned, g.current]),
    [
      ["/mnt/c/p_a", true, false],
      ["/mnt/c/p_b", true, false],
      ["/mnt/c/p_new", true, false],
      ["/mnt/c/cur", true, false],
      ["/mnt/c/plain_old", false, true],
      ["/mnt/c/plain_new", false, false],
    ],
  )

  const duplicateCanonical = buildSidebarModel({
    sessions: [
      session("ses_new_id", "p_new_id", "/mnt/c/cur", NOW),
      session("ses_old_id", "p_old_id", "/mnt/c/cur", NOW - 1_000),
    ],
    projects: [
      project("p_new_id", "/mnt/c/cur"),
      project("p_old_id", "/mnt/c/cur"),
    ],
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
    pins: { projects: ["/mnt/c/cur"], sessions: [] },
  })
  assert.equal(duplicateCanonical.sections.windows.groups.length, 1)
  assert.equal(duplicateCanonical.sections.windows.groups[0].pinned, true)
})

// @spec:pinning-and-recent-projects @ac:AC-44 @ac:AC-51
test("per-section recent 6 keeps pinned and current projects outside the quota", () => {
  const windowsSessions = [
    session("s_p", "p_p", "/mnt/c/pinned", NOW - 50_000),
    session("s_c", "p_c", "/mnt/c/current", NOW - 60_000),
    ...Array.from({ length: 8 }, (_, index) =>
      session(`s_r${index}`, `p_r${index}`, `/mnt/c/r${index}`, NOW - index * 1_000),
    ),
  ]
  const wslSessions = Array.from({ length: 7 }, (_, index) =>
    session(`w${index}`, `pw${index}`, `/home/w${index}`, NOW - index * 1_000),
  )
  const projects = [...windowsSessions, ...wslSessions].map((item) =>
    project(item.projectID, item.location.directory),
  )
  const pins = { projects: ["/mnt/c/pinned"], sessions: [] }

  const model = buildSidebarModel({
    sessions: [...windowsSessions, ...wslSessions],
    projects,
    currentKey: "/mnt/c/current",
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: false },
    now: NOW,
    pins,
  })
  assert.equal(model.sections.windows.totalProjects, 10)
  assert.equal(model.sections.windows.groups.length, 8)
  assert.equal(model.sections.windows.hiddenProjects, 2)
  assert.deepEqual(
    model.sections.windows.groups.map((g) => g.key),
    [
      "/mnt/c/pinned",
      "/mnt/c/current",
      "/mnt/c/r0",
      "/mnt/c/r1",
      "/mnt/c/r2",
      "/mnt/c/r3",
      "/mnt/c/r4",
      "/mnt/c/r5",
    ],
  )
  assert.equal(model.sections.wsl.totalProjects, 7)
  assert.equal(model.sections.wsl.groups.length, 6)
  assert.equal(model.sections.wsl.hiddenProjects, 1)
  assert.equal(model.totalProjects, 17)
  assert.equal(model.hiddenProjects, 3)

  const all = buildSidebarModel({
    sessions: [...windowsSessions, ...wslSessions],
    projects,
    currentKey: "/mnt/c/current",
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
    pins,
  })
  assert.equal(all.sections.windows.groups.length, 10)
  assert.equal(all.sections.wsl.groups.length, 7)
  assert.equal(all.hiddenProjects, 0)
  assert.equal(all.sections.windows.hiddenProjects, 0)

  const back = buildSidebarModel({
    sessions: [...windowsSessions, ...wslSessions],
    projects,
    currentKey: "/mnt/c/current",
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: false },
    now: NOW,
    pins,
  })
  assert.deepEqual(
    back.sections.windows.groups.map((g) => g.key),
    model.sections.windows.groups.map((g) => g.key),
  )
})

// @spec:pinning-and-recent-projects @ac:AC-44
test("project recent-6 table covers 0/1/6/7/8 and independent per-section quotas", () => {
  for (const count of [0, 1, 6, 7, 8]) {
    const sessions = Array.from({ length: count }, (_, index) =>
      session(`s${index}`, `p${index}`, `/home/p${index}`, NOW - index * 1_000),
    )
    const projects = sessions.map((item) =>
      project(item.projectID, item.location.directory),
    )
    const model = buildSidebarModel({
      sessions,
      projects,
      runningIDs: new Set(),
      prefs: { expanded: [], showAll: false },
      now: NOW,
    })
    assert.equal(model.sections.windows.totalProjects, 0, `windows ${count}`)
    assert.equal(model.sections.windows.groups.length, 0, `windows ${count}`)
    assert.equal(model.sections.wsl.totalProjects, count, `wsl ${count}`)
    assert.equal(
      model.sections.wsl.groups.length,
      Math.min(count, 6),
      `wsl visible ${count}`,
    )
    assert.equal(
      model.sections.wsl.hiddenProjects,
      Math.max(0, count - 6),
      `wsl hidden ${count}`,
    )
  }

  // Independent sections: 8 Windows and 8 WSL projects yield 6+6 visible and 2+2 hidden.
  const sessions = [
    ...Array.from({ length: 8 }, (_, index) =>
      session(`w${index}`, `pw${index}`, `/mnt/c/p${index}`, NOW - index * 1_000),
    ),
    ...Array.from({ length: 8 }, (_, index) =>
      session(`l${index}`, `pl${index}`, `/home/p${index}`, NOW - index * 1_000),
    ),
  ]
  const projects = sessions.map((item) => project(item.projectID, item.location.directory))
  const model = buildSidebarModel({
    sessions,
    projects,
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: false },
    now: NOW,
  })
  assert.equal(model.sections.windows.groups.length, 6)
  assert.equal(model.sections.wsl.groups.length, 6)
  assert.equal(model.totalProjects, 16)
  assert.equal(model.hiddenProjects, 4)
})

// @spec:pinning-and-recent-projects @ac:AC-46 @ac:AC-47 @ac:AC-51
test("pinned sessions sort first, do not consume 3/10 quotas, and hidden counts only unpinned", () => {
  const sessions = [
    session("ses_pin_old", "p1", "/a", NOW - 30_000),
    session("ses_pin_new", "p1", "/a", NOW - 20_000),
    ...Array.from({ length: 12 }, (_, index) =>
      session(`ses_n${index}`, "p1", "/a", NOW - index * 1_000),
    ),
    session("ses_b", "p2", "/b", NOW - 500),
  ]
  const projects = [project("p1", "/a", "Alpha"), project("p2", "/b", "Beta")]
  const pins = { projects: [], sessions: ["ses_pin_old", "ses_pin_new"] }

  const collapsed = buildSidebarModel({
    sessions,
    projects,
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
    pins,
  })
  const groupA = collapsed.groups.find((g) => g.key === "/a")
  assert.ok(groupA)
  assert.deepEqual(
    groupA.sessions.map((item) => [item.id, item.pinned]),
    [
      ["ses_pin_new", true],
      ["ses_pin_old", true],
      ["ses_n0", false],
      ["ses_n1", false],
      ["ses_n2", false],
    ],
  )
  assert.equal(groupA.hidden, 9)
  assert.equal(groupA.updated, NOW)
  assert.equal(groupA.pinned, false)

  const expanded = buildSidebarModel({
    sessions,
    projects,
    runningIDs: new Set(),
    prefs: { expanded: ["/a"], showAll: true },
    now: NOW,
    pins,
  })
  const expandedA = expanded.groups.find((g) => g.key === "/a")
  assert.ok(expandedA)
  assert.equal(expandedA.sessions.length, 12)
  assert.deepEqual(
    expandedA.sessions.slice(0, 2).map((item) => item.id),
    ["ses_pin_new", "ses_pin_old"],
  )
  assert.equal(expandedA.hidden, 2)
  assert.deepEqual(
    expandedA.sessions.slice(2).map((item) => item.id),
    Array.from({ length: 10 }, (_, index) => `ses_n${index}`),
  )

  // Session pins do not alter project ordering or updated times.
  const withoutSessionPins = buildSidebarModel({
    sessions,
    projects,
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
  })
  assert.deepEqual(
    collapsed.groups.map((g) => g.key),
    withoutSessionPins.groups.map((g) => g.key),
  )
  assert.deepEqual(
    collapsed.groups.map((g) => g.updated),
    withoutSessionPins.groups.map((g) => g.updated),
  )
  assert.equal(
    withoutSessionPins.groups.every((g) =>
      g.sessions.every((item) => item.pinned === false),
    ),
    true,
  )

  // Current session is never auto-pinned.
  const current = buildSidebarModel({
    sessions,
    projects,
    currentKey: "/a",
    runningIDs: new Set(),
    prefs: { expanded: [], showAll: true },
    now: NOW,
  })
  assert.equal(
    current.groups[0].sessions.every((item) => item.pinned === false),
    true,
  )
  assert.equal(current.groups[0].current, true)
})

// @spec:pinning-and-recent-projects @ac:AC-43 @ac:AC-46 @ac:AC-50
test("buildSidebarModel defensively ignores malformed pins input", () => {
  const sessions = [
    session("ses_a", "p1", "/home/a", NOW),
    session("ses_b", "p1", "/home/a", NOW - 1_000),
  ]
  const projects = [project("p1", "/home/a", "A")]
  const cases = [
    {
      pins: { projects: "not-an-array", sessions: "not-an-array" },
      pinnedProject: false,
      pinnedSession: false,
    },
    {
      pins: { projects: [42, null, "", "/home/a"], sessions: [null, "ses_a"] },
      pinnedProject: true,
      pinnedSession: true,
    },
  ]
  for (const entry of cases) {
    const model = buildSidebarModel({
      sessions,
      projects,
      runningIDs: new Set(),
      prefs: { expanded: ["/home/a"], showAll: false },
      now: NOW,
      pins: entry.pins as unknown as { projects: string[]; sessions: string[] },
    })
    assert.equal(model.groups.length, 1)
    assert.equal(model.groups[0].pinned, entry.pinnedProject)
    assert.equal(model.groups[0].sessions[0].id, "ses_a")
    assert.equal(model.groups[0].sessions[0].pinned, entry.pinnedSession)
    assert.equal(model.groups[0].sessions[1].id, "ses_b")
    assert.equal(model.groups[0].sessions[1].pinned, false)
  }
})
