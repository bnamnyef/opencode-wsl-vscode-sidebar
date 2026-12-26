// @spec:opencode-wsl-vscode-sidebar @ac:AC-2 @ac:AC-3 @ac:AC-4 @ac:AC-12
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  buildGlobalPickerRows,
  buildProjectPickerRows,
  buildTreeView,
  sanitizeSingleLine,
  sanitizeTitle,
  type ProjectTreeRow,
  type TreeRow,
  type TreeViewInput,
} from "../../src/core/presenter.ts"
import { toggleProjectExpansion } from "../../src/core/prefs.ts"
import {
  NOW,
  makeProject,
  makeSession,
  makeSnapshot,
  prefs,
} from "../support/builders.ts"

const PREFS = { expanded: [] as string[], showAll: false }

function treeInput(overrides: Partial<TreeViewInput>): TreeViewInput {
  return {
    status: "live",
    prefs: PREFS,
    now: NOW,
    ...overrides,
  }
}

function projects(count: number, sessionsPerProject = 1) {
  const sessions = []
  const projectList = []
  for (let p = 0; p < count; p += 1) {
    const key = `/project-${p}`
    const projectID = `p${p}`
    projectList.push(makeProject(projectID, key, `Project ${p}`))
    for (let s = 0; s < sessionsPerProject; s += 1) {
      sessions.push(
        makeSession(
          `ses_${p}_${s}`,
          projectID,
          key,
          NOW - p * 10_000 - s * 60_000,
          { title: `Session ${p}-${s}` },
        ),
      )
    }
  }
  return { sessions, projects: projectList }
}

function ofKind<K extends TreeRow["kind"]>(
  rows: TreeRow[],
  kind: K,
): Extract<TreeRow, { kind: K }>[] {
  return rows.filter((row): row is Extract<TreeRow, { kind: K }> => row.kind === kind)
}

function projectRowsOf(view: { rows: TreeRow[] }): ProjectTreeRow[] {
  return ofKind(view.rows, "project")
}

function allTreeRows(rows: TreeRow[]): TreeRow[] {
  const result: TreeRow[] = []
  for (const row of rows) {
    result.push(row)
    if (row.kind === "project") result.push(...allTreeRows(row.children))
  }
  return result
}

test("loading and discovering use TreeView.message only, with no loading row", () => {
  for (const status of ["loading", "discovering"] as const) {
    const view = buildTreeView(treeInput({ status }))
    assert.deepEqual(view.rows, [])
    assert.equal(view.message, "Loading sessions…")
    assert.deepEqual(view.expandedKeys, [])
    assert.deepEqual(view.transient, {})
    assert.equal(view.currentKey, undefined)
    assert.equal(view.autoExpandKey, undefined)
    assert.equal(view.targetKey, undefined)
  }
})

test("first-load failure shows a clickable retry row with a sanitized error reason", () => {
  const view = buildTreeView(
    treeInput({
      status: "error",
      errorMessage: "connection refused\nAuthorization: Basic secret",
    }),
  )
  assert.equal(view.rows.length, 1)
  const row = view.rows[0]
  assert.equal(row.kind, "status")
  if (row.kind !== "status") return
  assert.equal(row.id, "status:error")
  assert.equal(row.reason, "firstError")
  assert.equal(row.label, "OpenCode unavailable · Retry")
  assert.equal(row.icon, "statusError")
  assert.deepEqual(row.action, { type: "retry" })
  assert.equal(row.tooltip, "connection refused Authorization: Basic secret")
  assert.equal(view.message, undefined)
  assert.deepEqual(view.transient, {})
})

test("empty live snapshot shows the empty row", () => {
  const view = buildTreeView(
    treeInput({ snapshot: makeSnapshot(), status: "live" }),
  )
  assert.deepEqual(view.rows.map((row) => row.id), ["status:empty"])
  const row = view.rows[0]
  assert.equal(row.kind, "status")
  if (row.kind === "status") assert.equal(row.reason, "empty")
  assert.equal(row.label, "No recent sessions")
  assert.equal(view.currentKey, undefined)
  assert.equal(view.autoExpandKey, undefined)
  assert.equal(view.message, undefined)
})

test("offline state keeps the old nested tree and puts an offline row on top", () => {
  const { sessions, projects: projectList } = projects(2)
  const snapshot = makeSnapshot({ sessions, projects: projectList })
  const view = buildTreeView(
    treeInput({ snapshot, status: "degraded", errorMessage: "fetch failed\nat retry" }),
  )
  assert.equal(view.rows[0].kind, "status")
  if (view.rows[0].kind === "status") {
    assert.equal(view.rows[0].id, "status:offline")
    assert.equal(view.rows[0].reason, "offline")
    assert.equal(
      view.rows[0].label,
      "Offline — showing last loaded sessions · Retry",
    )
    assert.equal(view.rows[0].icon, "statusOffline")
    assert.deepEqual(view.rows[0].action, { type: "retry" })
    assert.match(view.rows[0].tooltip, /fetch failed at retry/)
  }
  assert.deepEqual(view.rows.map((row) => row.kind), ["status", "project", "project"])
  const projectRows = projectRowsOf(view)
  assert.equal(projectRows[0].expanded, true)
  assert.equal(projectRows[0].children.length, 1)
  assert.equal(projectRows[1].expanded, false)
  assert.deepEqual(projectRows[1].children, [])

  const emptyOffline = buildTreeView(
    treeInput({ snapshot: makeSnapshot(), status: "error" }),
  )
  assert.deepEqual(emptyOffline.rows.map((row) => row.id), ["status:offline"])
})

test("error with a stale snapshot preserves old rows and uses status:offline, not status:error", () => {
  const { sessions, projects: projectList } = projects(1)
  const snapshot = makeSnapshot({ sessions, projects: projectList })
  const view = buildTreeView(
    treeInput({ snapshot, status: "error", errorMessage: "boom\nsecret" }),
  )
  assert.equal(view.rows[0].kind, "status")
  if (view.rows[0].kind === "status") {
    assert.equal(view.rows[0].id, "status:offline")
    assert.equal(view.rows[0].reason, "offline")
    assert.equal(view.rows[0].action.type, "retry")
    assert.match(view.rows[0].tooltip, /boom secret/)
  }
  assert.equal(view.rows.some((row) => row.id === "status:error"), false)
  assert.equal(projectRowsOf(view).length, 1)
  assert.equal(projectRowsOf(view)[0].children.length, 1)
})

test("truncated snapshot shows a truncation notice after offline when both apply", () => {
  const { sessions, projects: projectList } = projects(1)
  const snapshot = makeSnapshot({ sessions, projects: projectList, truncated: true })
  const live = buildTreeView(treeInput({ snapshot, status: "live" }))
  assert.equal(live.rows[0].id, "status:truncated")
  assert.equal(live.rows[0].icon, "statusTruncated")
  assert.deepEqual(live.rows[0].action, { type: "none" })
  if (live.rows[0].kind === "status") assert.equal(live.rows[0].reason, "truncated")

  const offline = buildTreeView(treeInput({ snapshot, status: "degraded" }))
  assert.deepEqual(
    offline.rows.slice(0, 2).map((row) => row.id),
    ["status:offline", "status:truncated"],
  )
})

test("tree rows have stable ids, nested children, canonical tooltips, and footer toggle", () => {
  const { sessions, projects: projectList } = projects(8)
  const snapshot = makeSnapshot({ sessions, projects: projectList })
  const view = buildTreeView(treeInput({ snapshot, status: "live" }))
  const projectRows = projectRowsOf(view)
  assert.equal(projectRows.length, 6)
  assert.deepEqual(projectRows.map((row) => row.id), [
    "project:/project-0",
    "project:/project-1",
    "project:/project-2",
    "project:/project-3",
    "project:/project-4",
    "project:/project-5",
  ])
  assert.equal(projectRows[0].label, "Project 0")
  assert.equal(projectRows[0].description, "now")
  assert.equal(projectRows[0].tooltip, "/project-0")
  assert.deepEqual(projectRows[0].action, { type: "none" })
  assert.equal(projectRows[0].current, false)
  assert.equal(projectRows[0].icon, "project")
  // Without a current project the top row is auto-expanded; others have no children.
  assert.equal(projectRows[0].expanded, true)
  assert.equal(projectRows[0].children.length, 1)
  assert.equal(projectRows[1].expanded, false)
  assert.deepEqual(projectRows[1].children, [])
  assert.equal(view.model?.totalProjects, 8)
  assert.equal(view.model?.hiddenProjects, 2)

  const footer = ofKind(view.rows, "footer")
  assert.deepEqual(footer, [
    {
      kind: "footer",
      id: "footer:showAll",
      showAll: false,
      label: "Show all 8 projects",
      tooltip: "Show all 8 projects with sessions",
      icon: "footer",
      action: { type: "toggleShowAll" },
    },
  ])
  assert.equal(view.rows[view.rows.length - 1].id, "footer:showAll")

  const allView = buildTreeView(
    treeInput({ snapshot, status: "live", prefs: { expanded: [], showAll: true } }),
  )
  assert.equal(projectRowsOf(allView).length, 8)
  const allFooter = ofKind(allView.rows, "footer")[0]
  assert.equal(allFooter.label, "Show recent 6")
  assert.equal(allFooter.showAll, true)
})

test("footer appears at 7 projects but not at 6", () => {
  const six = projects(6)
  const sixView = buildTreeView(
    treeInput({ snapshot: makeSnapshot(six), status: "live" }),
  )
  assert.equal(ofKind(sixView.rows, "footer").length, 0)

  const seven = projects(7)
  const sevenView = buildTreeView(
    treeInput({ snapshot: makeSnapshot(seven), status: "live" }),
  )
  const footer = ofKind(sevenView.rows, "footer")
  assert.equal(footer.length, 1)
  assert.equal(footer[0].label, "Show all 7 projects")
  assert.equal(footer[0].showAll, false)

  const sevenAll = buildTreeView(
    treeInput({
      snapshot: makeSnapshot(seven),
      status: "live",
      prefs: { expanded: [], showAll: true },
    }),
  )
  assert.equal(ofKind(sevenAll.rows, "footer")[0].label, "Show recent 6")
})

test("collapsed project rows have no children; expanded rows show 10 sessions plus more beyond that", () => {
  const { sessions, projects: projectList } = projects(2, 12)
  const snapshot = makeSnapshot({
    sessions,
    projects: projectList,
    runningIDs: ["ses_0_0"],
  })

  const defaultView = buildTreeView(treeInput({ snapshot }))
  const p0 = projectRowsOf(defaultView)[0]
  const p1 = projectRowsOf(defaultView)[1]
  assert.equal(p0.expanded, true)
  assert.equal(p0.children.length, 11)
  assert.equal(p1.expanded, false)
  assert.deepEqual(p1.children, [])
  assert.equal(defaultView.model?.groups[1].sessions.length, 3)
  assert.equal(defaultView.model?.groups[1].hidden, 9)

  const p0Sessions = ofKind(p0.children, "session")
  assert.equal(p0Sessions.length, 10)
  assert.deepEqual(p0Sessions.slice(0, 3).map((row) => row.id), [
    "session:ses_0_0",
    "session:ses_0_1",
    "session:ses_0_2",
  ])
  assert.equal(p0Sessions[0].label, "Session 0-0")
  assert.equal(p0Sessions[0].description, "now")
  assert.equal(p0Sessions[0].running, true)
  assert.equal(p0Sessions[0].icon, "sessionRunning")
  assert.equal(p0Sessions[0].action.type, "openSession")
  assert.deepEqual(p0Sessions[0].action, { type: "openSession", sessionID: "ses_0_0" })
  assert.equal(p0Sessions[1].running, false)
  assert.equal(p0Sessions[1].icon, "sessionIdle")
  assert.equal(p0Sessions[1].description, "1m")
  assert.equal(
    p0Sessions[0].tooltip,
    "Session 0-0\nProject: /project-0\nStatus: Running\nClick to open in a new terminal",
  )

  const p0More = ofKind(p0.children, "more")
  assert.deepEqual(p0More, [
    {
      kind: "more",
      id: "more:/project-0",
      projectKey: "/project-0",
      label: "… 2 more",
      tooltip: "Show all sessions in Project 0",
      icon: "more",
      action: { type: "openProjectPicker", projectKey: "/project-0" },
      hidden: 2,
    },
  ])

  const expanded = buildTreeView(
    treeInput({
      snapshot,
      prefs: { expanded: ["/project-0", "/project-1"], showAll: false },
    }),
  )
  const expandedP0 = projectRowsOf(expanded)[0]
  const expandedP1 = projectRowsOf(expanded)[1]
  assert.equal(expandedP0.children.length, 11)
  assert.equal(expandedP1.expanded, true)
  // Project 1 has 12 sessions at 10min spacing: 10 visible + 2 hidden beyond 10.
  assert.equal(ofKind(expandedP1.children, "session").length, 10)
  assert.equal(ofKind(expandedP1.children, "more")[0].hidden, 2)
})

test("current project is pinned, marked current, and auto-expanded; sessions are not pinned", () => {
  const sessions = [
    makeSession("ses_alpha_new", "pa", "/alpha", NOW, { title: "Alpha new" }),
    makeSession("ses_alpha_old", "pa", "/alpha", NOW - 60_000, { title: "Alpha old" }),
    makeSession("ses_beta", "pb", "/beta", NOW - 1_000, { title: "Beta" }),
    makeSession("ses_gamma", "pg", "/gamma", NOW + 5_000, { title: "Gamma" }),
  ]
  const projectList = [
    makeProject("pa", "/alpha", "Alpha"),
    makeProject("pb", "/beta", "Beta"),
    makeProject("pg", "/gamma", "Gamma"),
  ]
  const snapshot = makeSnapshot({ sessions, projects: projectList })

  const view = buildTreeView(
    treeInput({ snapshot, lastSessionID: "ses_alpha_old" }),
  )
  assert.equal(view.currentKey, "/alpha")
  assert.equal(view.autoExpandKey, undefined)
  assert.equal(view.targetKey, "/alpha")
  assert.deepEqual(view.transient, { targetKey: "/alpha", collapsedKey: undefined })
  assert.deepEqual(view.expandedKeys, ["/alpha"])

  const projectRows = projectRowsOf(view)
  assert.deepEqual(projectRows.map((row) => row.id), [
    "project:/alpha",
    "project:/gamma",
    "project:/beta",
  ])
  assert.equal(projectRows[0].current, true)
  assert.equal(projectRows[0].icon, "projectCurrent")
  assert.equal(projectRows[0].expanded, true)
  assert.equal(projectRows[1].current, false)
  assert.equal(projectRows[1].expanded, false)
  assert.deepEqual(projectRows[1].children, [])

  const alphaSessions = ofKind(projectRows[0].children, "session")
  assert.deepEqual(alphaSessions.map((row) => row.id), [
    "session:ses_alpha_new",
    "session:ses_alpha_old",
  ])
})

test("without lastSessionID the top project auto-expands but is not marked current", () => {
  const { sessions, projects: projectList } = projects(2)
  const snapshot = makeSnapshot({ sessions, projects: projectList })

  const view = buildTreeView(treeInput({ snapshot, status: "live" }))
  assert.equal(view.currentKey, undefined)
  assert.equal(view.autoExpandKey, "/project-0")
  assert.equal(view.targetKey, "/project-0")
  assert.deepEqual(view.transient, { targetKey: "/project-0", collapsedKey: undefined })
  assert.deepEqual(view.expandedKeys, ["/project-0"])

  const projectRows = projectRowsOf(view)
  assert.equal(projectRows[0].expanded, true)
  assert.equal(projectRows[0].current, false)
  assert.equal(projectRows[0].icon, "project")
  assert.equal(projectRows[0].children.length, 1)
  assert.equal(projectRows[1].expanded, false)
  assert.deepEqual(projectRows[1].children, [])
})

test("missing, child, or global lastSessionID falls back to auto-expanding the top project", () => {
  const { sessions, projects: projectList } = projects(2)
  const extra = [
    makeSession("ses_child", "p0", "/project-0", NOW, { parentID: "ses_0_0" }),
    makeSession("ses_global", "global", "/home/looks-local", NOW),
  ]
  const snapshot = makeSnapshot({
    sessions: [...sessions, ...extra],
    projects: [...projectList, makeProject("global", "/")],
  })
  for (const lastSessionID of ["ses_missing", "ses_child", "ses_global"]) {
    const view = buildTreeView(treeInput({ snapshot, lastSessionID }))
    assert.equal(view.currentKey, undefined, lastSessionID)
    assert.equal(view.autoExpandKey, "/project-0")
    assert.equal(projectRowsOf(view)[0].current, false)
  }
})

test("a manually collapsed current project stays collapsed across refresh even with stale persisted prefs", () => {
  const { sessions, projects: projectList } = projects(2)
  const snapshot = makeSnapshot({ sessions, projects: projectList })
  // Simulate a stale persisted expanded key for the target plus transient collapse.
  const stalePrefs = { expanded: ["/project-1"], showAll: false }
  const transient = { targetKey: "/project-1", collapsedKey: "/project-1" }

  const collapsed = buildTreeView(
    treeInput({
      snapshot,
      lastSessionID: "ses_1_0",
      transient,
      prefs: stalePrefs,
    }),
  )
  assert.equal(collapsed.currentKey, "/project-1")
  assert.deepEqual(collapsed.expandedKeys, [])
  assert.deepEqual(collapsed.transient, transient)
  const rowsCollapsed = projectRowsOf(collapsed)
  assert.equal(rowsCollapsed[0].id, "project:/project-1")
  assert.equal(rowsCollapsed[0].current, true)
  assert.equal(rowsCollapsed[0].expanded, false)
  assert.deepEqual(rowsCollapsed[0].children, [])

  const refreshed = buildTreeView(
    treeInput({
      snapshot: { ...snapshot, fetchedAt: NOW + 5_000 },
      lastSessionID: "ses_1_0",
      transient: collapsed.transient,
      prefs: stalePrefs,
    }),
  )
  assert.equal(projectRowsOf(refreshed)[0].expanded, false)

  // Switching the current project reconciles the stale transient state.
  const changed = buildTreeView(
    treeInput({
      snapshot,
      lastSessionID: "ses_0_0",
      transient: collapsed.transient,
      prefs: stalePrefs,
    }),
  )
  assert.equal(changed.currentKey, "/project-0")
  assert.deepEqual(changed.transient, {
    targetKey: "/project-0",
    collapsedKey: undefined,
  })
  assert.equal(projectRowsOf(changed)[0].expanded, true)
  assert.equal(projectRowsOf(changed)[0].children.length, 1)
})

test("transient round-trip A -> B -> A does not resurrect the stale collapse", () => {
  const projects = [
    makeProject("pa", "/a", "Alpha"),
    makeProject("pb", "/b", "Beta"),
  ]
  const snapshot = makeSnapshot({
    sessions: [
      makeSession("ses_a", "pa", "/a", NOW - 1_000, { title: "A" }),
      makeSession("ses_b", "pb", "/b", NOW, { title: "B" }),
    ],
    projects,
  })
  let userPrefs = prefs()

  const initial = buildTreeView(
    treeInput({
      snapshot,
      lastSessionID: "ses_a",
      prefs: userPrefs,
      transient: undefined,
    }),
  )
  assert.equal(initial.currentKey, "/a")

  // User collapses current project A.
  const collapsed = toggleProjectExpansion({
    prefs: userPrefs,
    key: "/a",
    targetKey: initial.targetKey,
    collapsedKey: initial.transient.collapsedKey,
  })
  userPrefs = collapsed.prefs
  const collapsedTransient = {
    targetKey: initial.targetKey,
    collapsedKey: collapsed.collapsedKey,
  }
  const viewA1 = buildTreeView(
    treeInput({
      snapshot,
      lastSessionID: "ses_a",
      prefs: userPrefs,
      transient: collapsedTransient,
    }),
  )
  assert.equal(projectRowsOf(viewA1)[0].expanded, false)

  // Launch a session in B: returned transient reconciles to target B.
  const viewB = buildTreeView(
    treeInput({
      snapshot,
      lastSessionID: "ses_b",
      prefs: userPrefs,
      transient: viewA1.transient,
    }),
  )
  assert.equal(viewB.currentKey, "/b")
  assert.deepEqual(viewB.transient, { targetKey: "/b", collapsedKey: undefined })
  assert.equal(projectRowsOf(viewB)[0].current, true)
  assert.equal(projectRowsOf(viewB)[0].expanded, true)

  // Return to A with the reconciled transient stored from the B render.
  const viewA2 = buildTreeView(
    treeInput({
      snapshot,
      lastSessionID: "ses_a",
      prefs: userPrefs,
      transient: viewB.transient,
    }),
  )
  assert.equal(viewA2.currentKey, "/a")
  assert.deepEqual(viewA2.transient, { targetKey: "/a", collapsedKey: undefined })
  assert.equal(projectRowsOf(viewA2)[0].current, true)
  assert.equal(projectRowsOf(viewA2)[0].expanded, true)
  assert.equal(projectRowsOf(viewA2)[0].children.length, 1)
})

test("a collapsed top project without a current project stays collapsed on refresh", () => {
  const { sessions, projects: projectList } = projects(2)
  const snapshot = makeSnapshot({ sessions, projects: projectList })
  const transient = { targetKey: "/project-0", collapsedKey: "/project-0" }
  // Stale persisted expansion must not re-open a collapsed auto-expanded top project.
  const stalePrefs = { expanded: ["/project-0"], showAll: false }
  const view = buildTreeView(
    treeInput({ snapshot, transient, prefs: stalePrefs }),
  )
  assert.equal(view.autoExpandKey, "/project-0")
  assert.equal(view.currentKey, undefined)
  assert.equal(projectRowsOf(view)[0].expanded, false)
  assert.deepEqual(projectRowsOf(view)[0].children, [])
  assert.deepEqual(view.transient, transient)

  // A stale target from before is ignored and reconciled.
  const stale = buildTreeView(
    treeInput({
      snapshot,
      transient: { targetKey: "/other", collapsedKey: "/other" },
      prefs: stalePrefs,
    }),
  )
  assert.deepEqual(stale.transient, {
    targetKey: "/project-0",
    collapsedKey: undefined,
  })
  assert.equal(projectRowsOf(stale)[0].expanded, true)
})

test("session and project titles are sanitized/truncated with full title preserved in tooltip", () => {
  const longTitle = `${"长".repeat(520)}\n\t${"x".repeat(20)}`
  const snapshot = makeSnapshot({
    sessions: [
      makeSession("ses_1", "p1", "/a", NOW, { title: "  hello\n\tworld  " }),
      makeSession("ses_2", "p1", "/a", NOW - 1_000, { title: "   \n " }),
      makeSession("ses_3", "p1", "/a", NOW - 2_000, { title: longTitle }),
    ],
    projects: [makeProject("p1", "/a", "  Al\npha  ")],
  })
  const view = buildTreeView(
    treeInput({ snapshot, prefs: { expanded: ["/a"], showAll: false } }),
  )
  const project = projectRowsOf(view)[0]
  assert.equal(project.label, "Al pha")
  assert.equal(project.tooltip, "/a")

  const rows = ofKind(project.children, "session")
  assert.deepEqual(rows.map((row) => row.label), [
    "hello world",
    "(untitled)",
    `${"长".repeat(79)}…`,
  ])
  assert.match(rows[0].tooltip, /^hello world\nProject: \/a\nStatus: Idle\n/)
  assert.match(rows[1].tooltip, /^\(untitled\)\nProject: \/a\n/)
  const expectedFull = `${"长".repeat(520)} ${"x".repeat(20)}`
  assert.ok(rows[2].tooltip.startsWith(expectedFull), "tooltip keeps full sanitized title")
  assert.ok(rows[2].tooltip.length > 500)
})

test("canonical paths and project keys are sanitized in tooltips and QuickPick details", () => {
  const rawKey = "/tmp/weird\u0000path\nwith\tcontrols"
  const snapshot = makeSnapshot({
    sessions: [makeSession("ses_1", "p1", rawKey, NOW, { title: "Task" })],
    projects: [makeProject("p1", rawKey, "Weird")],
  })
  const view = buildTreeView(
    treeInput({ snapshot, prefs: { expanded: [rawKey], showAll: false } }),
  )
  const project = projectRowsOf(view)[0]
  assert.equal(project.projectKey, rawKey)
  assert.equal(project.tooltip, "/tmp/weird path with controls")
  const session = ofKind(project.children, "session")[0]
  assert.match(session.tooltip, /Project: \/tmp\/weird path with controls/)

  const quickPick = buildProjectPickerRows({ snapshot, projectKey: rawKey, now: NOW })
  assert.equal(quickPick.length, 1)
  assert.equal(quickPick[0].projectKey, rawKey)
  assert.equal(quickPick[0].detail, "/tmp/weird path with controls")
  assert.equal(quickPick[0].projectName, "Weird")
  assert.match(quickPick[0].tooltip, /Project: \/tmp\/weird path with controls/)

  const forbidden = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/
  for (const row of allTreeRows(view.rows)) {
    assert.doesNotMatch(row.label, forbidden)
    assert.doesNotMatch(row.tooltip, forbidden)
  }
  assert.doesNotMatch(quickPick[0].label, forbidden)
  assert.doesNotMatch(quickPick[0].detail, forbidden)
  assert.doesNotMatch(quickPick[0].tooltip, forbidden)
})

test("sanitize helpers clean controls, collapse whitespace, and truncate by code point", () => {
  assert.equal(sanitizeSingleLine(" a\u0000b\nc\td  e "), "a b c d e")
  assert.equal(sanitizeSingleLine(" \n ", 10, "fallback"), "fallback")
  assert.equal(sanitizeSingleLine("abcdef", 4), "abc…")
  assert.equal(sanitizeSingleLine("abcdef", 1), "…")
  assert.equal(sanitizeSingleLine("ab", 1), "…")
  assert.equal(sanitizeSingleLine("😀😀😀", 2), "😀…")
  assert.equal(sanitizeTitle(undefined), "(untitled)")
  assert.equal(sanitizeTitle("  \n"), "(untitled)")
  assert.equal(sanitizeTitle("ok"), "ok")
  // BiDi and zero-width/invisible characters are stripped, not left as artifacts.
  assert.equal(
    sanitizeSingleLine(" a\u200Bb\u202Ec\u2066d\uFEFF e\u061Cf\u2060g "),
    "abcd efg",
  )
  assert.equal(
    sanitizeSingleLine("a\u200B b\u202E \u2066c\u2069"),
    "a b c",
  )
})

test("BiDi and zero-width characters are stripped from labels, tooltips and QuickPick fields", () => {
  const rawKey = "/tmp/pro\u202Eject\u200B"
  const rawTitle = "Repo\u202Egnp.exe\u200B\u2066 hidden\uFEFF"
  const rawProjectName = "Pro\u200Bject\u202E A"
  const snapshot = makeSnapshot({
    sessions: [makeSession("ses_1", "p1", rawKey, NOW, { title: rawTitle })],
    projects: [makeProject("p1", rawKey, rawProjectName)],
    runningIDs: ["ses_1"],
  })
  const view = buildTreeView(
    treeInput({ snapshot, prefs: { expanded: [rawKey], showAll: false } }),
  )
  const project = projectRowsOf(view)[0]
  assert.equal(project.label, "Project A")
  assert.equal(project.tooltip, "/tmp/project")
  const session = ofKind(project.children, "session")[0]
  assert.equal(session.label, "Repognp.exe hidden")

  const forbidden = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/
  const forbiddenInTooltip = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/
  for (const row of allTreeRows(view.rows)) {
    assert.doesNotMatch(row.label, forbidden)
    assert.doesNotMatch(row.tooltip, forbiddenInTooltip)
  }
  assert.match(session.tooltip, /^Repognp\.exe hidden\n/)
  assert.match(session.tooltip, /Project: \/tmp\/project/)

  const quickPick = buildProjectPickerRows({ snapshot, projectKey: rawKey, now: NOW })
  assert.equal(quickPick[0].label, "Repognp.exe hidden")
  assert.equal(quickPick[0].projectName, "Project A")
  assert.equal(quickPick[0].detail, "/tmp/project")
  assert.doesNotMatch(quickPick[0].label, forbidden)
  assert.doesNotMatch(quickPick[0].description, forbidden)
  assert.doesNotMatch(quickPick[0].detail, forbidden)
  assert.doesNotMatch(quickPick[0].tooltip, forbiddenInTooltip)

  const global = buildGlobalPickerRows({ snapshot, now: NOW })
  assert.equal(global[0].label, "Repognp.exe hidden")
  assert.equal(global[0].projectName, "Project A")
  assert.doesNotMatch(global[0].description, forbidden)
  assert.doesNotMatch(global[0].tooltip, forbiddenInTooltip)
})

test("running flags are only shown in live state; degraded/error snapshots stay idle", () => {
  const snapshot = makeSnapshot({
    sessions: [makeSession("ses_running", "p1", "/a", NOW, { title: "Busy task" })],
    projects: [makeProject("p1", "/a", "Alpha")],
    runningIDs: ["ses_running"],
  })
  const live = buildTreeView(treeInput({ snapshot, status: "live" }))
  const liveProject = projectRowsOf(live)[0]
  const liveSession = ofKind(liveProject.children, "session")[0]
  assert.equal(liveSession.running, true)
  assert.equal(liveSession.icon, "sessionRunning")
  assert.match(liveSession.tooltip, /Status: Running/)

  for (const status of ["degraded", "error", "loading", "discovering"] as const) {
    const view = buildTreeView(
      treeInput({ snapshot, status, errorMessage: "offline" }),
    )
    const project = projectRowsOf(view)[0]
    assert.equal(project.expanded, true, status)
    const session = ofKind(project.children, "session")[0]
    assert.equal(session.running, false, status)
    assert.equal(session.icon, "sessionIdle", status)
    assert.match(session.tooltip, /Status: Idle/, status)
    assert.doesNotMatch(session.tooltip, /Running/, status)
    // Snapshot running data is not mutated.
    assert.equal(snapshot.runningIDs.has("ses_running"), true, status)
  }
})

test("project QuickPick lists all sessions newest first, including hidden projects beyond the 6 limit", () => {
  const sessions = Array.from({ length: 15 }, (_, index) =>
    makeSession(`ses_${index}`, "p_alpha", "/a", NOW - index * 60_000, {
      title: index === 14 ? "   " : `Title ${index}`,
    }),
  )
  sessions.push(makeSession("ses_child", "p_alpha", "/a", NOW, { parentID: "ses_0" }))
  sessions.push(makeSession("ses_arch", "p_alpha", "/a", NOW, { time: { updated: NOW, archived: NOW } }))
  const another = Array.from({ length: 8 }, (_, index) =>
    makeSession(`other_${index}`, `q${index}`, `/project-${index}`, NOW - 100_000 - index),
  )
  const snapshot = makeSnapshot({
    sessions: [...sessions, ...another],
    projects: [
      ...Array.from({ length: 8 }, (_, index) =>
        makeProject(`q${index}`, `/project-${index}`, `Project ${index}`),
      ),
      makeProject("p_alpha", "/a", "Alpha"),
    ],
    runningIDs: ["ses_0"],
  })

  const rows = buildProjectPickerRows({ snapshot, projectKey: "/a", now: NOW })
  assert.equal(rows.length, 15)
  assert.deepEqual(rows.slice(0, 3).map((row) => row.sessionID), ["ses_0", "ses_1", "ses_2"])
  assert.deepEqual(rows.map((row) => row.id), rows.map((row) => `session:${row.sessionID}`))
  assert.equal(rows[0].label, "Title 0")
  assert.equal(rows[0].description, "now · Running")
  assert.equal(rows[0].time, "now")
  assert.equal(rows[0].icon, "sessionRunning")
  assert.equal(rows[1].description, "1m")
  assert.equal(rows[1].icon, "sessionIdle")
  assert.deepEqual(rows[0].action, { type: "openSession", sessionID: "ses_0" })
  assert.equal(rows[0].detail, "/a")
  assert.equal(rows[0].projectKey, "/a")
  assert.equal(rows[0].projectName, "Alpha")
  assert.equal(rows[14].label, "(untitled)")

  // Project /project-7 is hidden by the default six-project tree, yet the
  // project QuickPick still exposes its sessions.
  const tree = buildTreeView(treeInput({ snapshot }))
  assert.equal(
    projectRowsOf(tree).some((row) => row.id === "project:/project-7"),
    false,
  )
  const hiddenProjectRows = buildProjectPickerRows({
    snapshot,
    projectKey: "/project-7",
    now: NOW,
  })
  assert.equal(hiddenProjectRows.length, 1)
  assert.equal(hiddenProjectRows[0].sessionID, "other_7")

  assert.deepEqual(buildProjectPickerRows({ snapshot, projectKey: "/missing", now: NOW }), [])
  assert.deepEqual(buildProjectPickerRows({ projectKey: "/a", now: NOW }), [])
})

test("global QuickPick lists every eligible session across projects newest first", () => {
  const snapshot = makeSnapshot({
    sessions: [
      makeSession("ses_b", "p2", "/b", NOW - 60_000, { title: "B" }),
      makeSession("ses_a", "p1", "/a", NOW - 60_000, { title: "A" }),
      makeSession("ses_new", "p9", "/z", NOW, { title: "Newest" }),
      makeSession("ses_child", "p1", "/a", NOW + 10, { parentID: "ses_a" }),
      makeSession("ses_arch", "p1", "/a", NOW + 10, { time: { updated: NOW, archived: NOW } }),
      makeSession("ses_global", "global", "/home/looks-local", NOW + 10),
      makeSession("ses_blank", "p2", "/b", NOW - 5 * 60_000, { title: " " }),
    ],
    projects: [
      makeProject("p1", "/a", "Alpha"),
      makeProject("p2", "/b", "  Beta\nTeam "),
      makeProject("p9", "/z"),
      makeProject("global", "/"),
    ],
    runningIDs: ["ses_new", "ses_child"],
  })

  const rows = buildGlobalPickerRows({ snapshot, now: NOW })
  assert.deepEqual(rows.map((row) => row.sessionID), [
    "ses_new",
    "ses_a",
    "ses_b",
    "ses_blank",
  ])
  assert.equal(rows[0].description, "z · now · Running")
  assert.equal(rows[0].time, "now")
  assert.equal(rows[0].icon, "sessionRunning")
  assert.equal(rows[0].detail, "/z")
  assert.equal(rows[0].projectKey, "/z")
  assert.equal(rows[0].projectName, "z")
  assert.deepEqual(rows[0].action, { type: "openSession", sessionID: "ses_new" })
  assert.equal(rows[1].description, "Alpha · 1m")
  assert.equal(rows[2].description, "Beta Team · 1m")
  assert.equal(rows[2].projectName, "Beta Team")
  assert.equal(rows[3].label, "(untitled)")
  assert.equal(rows[1].icon, "sessionIdle")
  assert.equal(rows.some((row) => row.sessionID === "ses_global"), false)
  assert.deepEqual(buildGlobalPickerRows({ now: NOW }), [])
})

test("global QuickPick tie-break orders by projectKey before session id", () => {
  const snapshot = makeSnapshot({
    sessions: [
      makeSession("ses_a_id_in_b", "pb", "/b", NOW),
      makeSession("ses_z_id_in_a", "pa", "/a", NOW),
    ],
    projects: [makeProject("pa", "/a", "Alpha"), makeProject("pb", "/b", "Beta")],
  })
  const rows = buildGlobalPickerRows({ snapshot, now: NOW })
  assert.deepEqual(rows.map((row) => row.sessionID), ["ses_z_id_in_a", "ses_a_id_in_b"])
})

test("project rows with only ineligible sessions are not shown", () => {
  const snapshot = makeSnapshot({
    sessions: [
      makeSession("ses_child", "p1", "/a", NOW, { parentID: "root" }),
      makeSession("ses_arch", "p1", "/a", NOW, { time: { updated: NOW, archived: NOW } }),
      makeSession("ses_global", "global", "/home/looks-local", NOW),
    ],
    projects: [makeProject("p1", "/a", "Alpha"), makeProject("global", "/")],
  })
  const view = buildTreeView(treeInput({ snapshot }))
  assert.deepEqual(view.rows.map((row) => row.id), ["status:empty"])
})

// @spec:target-path-actions @ac:AC-28 @ac:AC-33
test("project and session rows expose targetDirectory and contextValue without changing primary actions", () => {
  const snapshot = makeSnapshot({
    projects: [makeProject("p1", "/home/proj", "Proj")],
    sessions: [
      makeSession("ses_dir", "p1", "/home/proj/worktree", NOW, { title: "Dir" }),
      makeSession("ses_empty", "p1", "", NOW - 1_000, { title: "Empty" }),
      makeSession("ses_bad", "p1", "relative/path", NOW - 2_000, { title: "Bad" }),
      makeSession("ses_dotdot", "p1", "/home/proj/../escape", NOW - 3_000, { title: "Escape" }),
    ],
  })
  const view = buildTreeView(
    treeInput({
      snapshot,
      prefs: { expanded: ["/home/proj"], showAll: false },
    }),
  )
  const project = projectRowsOf(view)[0]
  assert.equal(project.projectKey, "/home/proj")
  assert.equal(project.targetDirectory, "/home/proj")
  assert.equal(project.contextValue, "opencode.project")
  assert.deepEqual(project.action, { type: "none" })

  const sessions = ofKind(project.children, "session")
  const byID = new Map(sessions.map((row) => [row.sessionID, row]))
  assert.equal(byID.get("ses_dir")?.targetDirectory, "/home/proj/worktree")
  assert.equal(byID.get("ses_empty")?.targetDirectory, "/home/proj")
  assert.equal(byID.get("ses_bad")?.targetDirectory, "relative/path")
  assert.equal(byID.get("ses_dotdot")?.targetDirectory, "/home/proj/../escape")
  for (const session of sessions) {
    assert.equal(session.contextValue, "opencode.session")
    assert.equal(session.action.type, "openSession")
  }
  assert.deepEqual(
    sessions.map((row) => row.sessionID),
    ["ses_dir", "ses_empty", "ses_bad", "ses_dotdot"],
  )
})
