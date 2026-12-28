// @spec:pinning-and-recent-projects @ac:AC-42 @ac:AC-45 @ac:AC-48 @ac:AC-49 @ac:AC-50
// @spec:target-path-actions @ac:AC-33
// @spec:dual-tree-sidebar @ac:AC-36 @ac:AC-39
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  eligiblePinIdentity,
  extractPinProjectKey,
  extractPinSessionID,
  extractRemovePinTarget,
  extractStalePinTarget,
  planPinCommand,
  shouldPrunePins,
  unwrapPinRow,
  type PinCommandOperation,
  type PinCommandSnapshot,
} from "../../src/core/pin-commands.ts"
import { parsePins, type Pins } from "../../src/core/pins.ts"
import { NOW, makeProject, makeSession, makeSnapshot } from "../support/builders.ts"

const projectRow = {
  kind: "project",
  projectKey: "/home/a",
  pinned: false,
  current: false,
  expanded: true,
  targetDirectory: "/home/a",
  contextValue: "opencode.project",
}
const sessionRow = {
  kind: "session",
  sessionID: "ses_live",
  projectKey: "/home/a",
  running: false,
  pinned: false,
  targetDirectory: "/home/a",
  contextValue: "opencode.session",
}
const staleProjectRow = {
  kind: "stalePin",
  pinKind: "project",
  key: "/gone",
  projectKey: "/gone",
  contextValue: "opencode.stalePin",
}
const staleSessionRow = {
  kind: "stalePin",
  pinKind: "session",
  key: "ses_gone",
  sessionID: "ses_gone",
  contextValue: "opencode.stalePin",
}

function treeNode(row: unknown): Record<string, unknown> {
  return { id: "node", row, parent: { id: "parent" }, children: [] }
}

function fixtureSnapshot(): PinCommandSnapshot {
  return makeSnapshot({
    projects: [
      makeProject("p1", "/home/a", "A"),
      makeProject("p1_alias", "/home/a", "A alias"),
      makeProject("pwin", "/mnt/c/work", "Win"),
      makeProject("pinvalid", "relative/path", "Invalid"),
      makeProject("parch", "/home/arch", "Arch only"),
      makeProject("empty", "/home/empty", "Zero"),
      makeProject("global", "/"),
    ],
    sessions: [
      makeSession("ses_live", "p1", "/home/a", NOW),
      makeSession("ses_alias", "p1_alias", "/home/a", NOW - 1_000),
      makeSession("ses_win", "pwin", "/mnt/c/work", NOW - 2_000),
      makeSession("ses_arch", "p1", "/home/a", NOW, {
        time: { updated: NOW, archived: NOW },
      }),
      makeSession("ses_child", "p1", "/home/a", NOW, { parentID: "ses_live" }),
      makeSession("ses_global", "global", "/", NOW),
      makeSession("ses_bad", "pinvalid", "relative/path", NOW),
      makeSession("ses_archonly", "parch", "/home/arch", NOW, {
        time: { updated: NOW, archived: NOW },
      }),
    ],
  })
}

function basePins(): Pins {
  return parsePins({
    projects: ["/mnt/c/work", "/gone"],
    sessions: ["ses_win", "ses_gone"],
  })
}

function plan(
  operation: PinCommandOperation,
  arg: unknown,
  overrides: {
    pins?: Pins
    snapshot?: PinCommandSnapshot
    status?: string
  } = {},
) {
  return planPinCommand({
    operation,
    arg,
    pins: overrides.pins ?? basePins(),
    snapshot: "snapshot" in overrides ? overrides.snapshot : fixtureSnapshot(),
    status: overrides.status ?? "live",
  })
}

// @spec:pinning-and-recent-projects @ac:AC-48
test("extraction supports TreeNode row, direct row and bare strings while rejecting wrong kinds and bad shapes", () => {
  assert.equal(unwrapPinRow(treeNode(projectRow)), projectRow)
  assert.equal(unwrapPinRow(projectRow), projectRow)
  assert.equal(unwrapPinRow("x"), "x")
  assert.equal(unwrapPinRow(null), null)

  for (const arg of [
    projectRow,
    treeNode(projectRow),
    { row: projectRow, id: "x", parent: undefined, children: [] },
    "/home/a",
    "/mnt/c/work",
  ]) {
    assert.equal(extractPinProjectKey(arg), arg === "/mnt/c/work" ? "/mnt/c/work" : "/home/a")
  }
  for (const arg of [
    undefined,
    null,
    3,
    [],
    {},
    "",
    "   ",
    "/bad\u0000key",
    { kind: "project" },
    { kind: "project", projectKey: "" },
    { kind: "session", projectKey: "/home/a" },
    { kind: "stalePin", pinKind: "project", key: "/gone", projectKey: "/gone" },
    { kind: "section", projectKey: "/home/a" },
    treeNode(sessionRow),
    treeNode(staleProjectRow),
  ]) {
    assert.equal(extractPinProjectKey(arg), undefined, JSON.stringify(arg))
  }

  for (const arg of [sessionRow, treeNode(sessionRow), "ses_live"]) {
    assert.equal(extractPinSessionID(arg), "ses_live")
  }
  for (const arg of [
    undefined,
    null,
    7,
    [],
    "",
    "  ",
    "ses_\u0000bad",
    { kind: "session" },
    { kind: "session", sessionID: "" },
    { kind: "project", sessionID: "ses_live" },
    { kind: "project", projectKey: "/home/a" },
    { kind: "stalePin", pinKind: "session", key: "ses_gone", sessionID: "ses_gone" },
    treeNode(projectRow),
    treeNode(staleSessionRow),
  ]) {
    assert.equal(extractPinSessionID(arg), undefined, JSON.stringify(arg))
  }

  for (const [arg, expected] of [
    [staleProjectRow, { pinKind: "project", value: "/gone" }],
    [treeNode(staleProjectRow), { pinKind: "project", value: "/gone" }],
    [{ pinKind: "project", key: "/gone" }, { pinKind: "project", value: "/gone" }],
    [{ staleKind: "project", value: "/gone" }, { pinKind: "project", value: "/gone" }],
    [staleSessionRow, { pinKind: "session", value: "ses_gone" }],
    [treeNode(staleSessionRow), { pinKind: "session", value: "ses_gone" }],
    [{ pinKind: "session", key: "ses_gone" }, { pinKind: "session", value: "ses_gone" }],
    [{ staleKind: "session", value: "ses_gone" }, { pinKind: "session", value: "ses_gone" }],
    ["project:/gone", { pinKind: "project", value: "/gone" }],
    ["session:ses_gone", { pinKind: "session", value: "ses_gone" }],
  ] as const) {
    assert.deepEqual(extractStalePinTarget(arg), expected)
  }
  for (const arg of [
    undefined,
    null,
    5,
    [],
    "",
    "   ",
    "/gone",
    "ses_gone",
    "project:",
    "session:",
    "project:   ",
    "project:/bad\u0000",
    projectRow,
    sessionRow,
    { kind: "project", projectKey: "/home/a" },
    { kind: "stalePin", pinKind: "other", key: "/gone" },
    { kind: "stalePin", pinKind: "project" },
    { kind: "stalePin", pinKind: "project", sessionID: "ses_gone" },
    { pinKind: "project", key: "" },
  ]) {
    assert.equal(extractStalePinTarget(arg), undefined, JSON.stringify(arg))
  }

  assert.deepEqual(extractRemovePinTarget("project:/gone"), {
    pinKind: "project",
    value: "/gone",
  })
  assert.deepEqual(extractRemovePinTarget("session:ses_gone"), {
    pinKind: "session",
    value: "ses_gone",
  })
  assert.deepEqual(extractRemovePinTarget("/gone"), {
    pinKind: "unknown",
    value: "/gone",
  })
  assert.deepEqual(extractRemovePinTarget(staleProjectRow), {
    pinKind: "project",
    value: "/gone",
  })
  for (const arg of [
    undefined,
    null,
    "",
    "   ",
    "project:",
    "session:",
    projectRow,
    sessionRow,
    treeNode(projectRow),
    { projectKey: "/home/a" },
    { kind: "project", projectKey: "/home/a" },
  ]) {
    assert.equal(extractRemovePinTarget(arg), undefined, JSON.stringify(arg))
  }
})

// @spec:pinning-and-recent-projects @ac:AC-45 @ac:AC-48
test("eligiblePinIdentity accepts classified projects, root sessions and alias projectIDs only", () => {
  const snapshot = fixtureSnapshot()
  const identity = eligiblePinIdentity(snapshot)
  assert.deepEqual([...identity.projectKeys].sort(), ["/home/a", "/mnt/c/work"])
  assert.deepEqual([...identity.sessionIDs].sort(), ["ses_alias", "ses_live", "ses_win"])
  for (const rejected of [
    "ses_arch",
    "ses_child",
    "ses_global",
    "ses_bad",
    "ses_archonly",
    "ses_missing",
  ]) {
    assert.equal(identity.sessionIDs.has(rejected), false, rejected)
  }

  const invalidIdSnapshot = makeSnapshot({
    projects: [makeProject("p1", "/home/a")],
    sessions: [makeSession("not-a-session-id", "p1", "/home/a", NOW)],
  })
  assert.equal(eligiblePinIdentity(invalidIdSnapshot).sessionIDs.has("not-a-session-id"), false)
})

// @spec:pinning-and-recent-projects @ac:AC-42 @ac:AC-45 @ac:AC-48
test("pin project/session writes only eligible targets and never mutates the input pins", () => {
  const snapshot = fixtureSnapshot()
  const pins = basePins()
  const snapshotBefore = structuredClone(snapshot)
  const pinsBefore = structuredClone(pins)

  for (const arg of [projectRow, treeNode(projectRow), "/home/a"]) {
    const result = plan("pinProject", arg)
    assert.equal(result.kind, "write")
    if (result.kind !== "write") continue
    assert.equal(result.shouldPersist, true)
    assert.equal(result.shouldPrune, true)
    assert.deepEqual(result.pins.projects, ["/mnt/c/work", "/home/a"])
    assert.deepEqual(result.pins.sessions, ["ses_win"])
  }
  const alias = plan("pinProject", { ...projectRow, projectKey: "/home/a" })
  assert.equal(alias.kind, "write")

  for (const arg of [sessionRow, treeNode(sessionRow), "ses_live"]) {
    const result = plan("pinSession", arg)
    assert.equal(result.kind, "write")
    if (result.kind !== "write") continue
    assert.equal(result.shouldPersist, true)
    assert.equal(result.shouldPrune, true)
    assert.deepEqual(result.pins.projects, ["/mnt/c/work"])
    assert.deepEqual(result.pins.sessions, ["ses_win", "ses_live"])
  }
  const aliasSession = plan("pinSession", "ses_alias")
  assert.equal(aliasSession.kind, "write")
  assert.deepEqual(plan("pinSession", "ses_win"), {
    kind: "noop",
    shouldPersist: false,
    shouldPrune: false,
  })

  for (const key of ["relative/path", "/gone", "/home/empty", "/home/arch", "/missing"]) {
    const result = plan("pinProject", key)
    assert.deepEqual(result, {
      kind: "invalid",
      reason: "ineligible",
      shouldPersist: false,
      shouldPrune: false,
    })
  }
  for (const id of [
    "ses_arch",
    "ses_child",
    "ses_global",
    "ses_bad",
    "ses_archonly",
    "ses_missing",
    "not-a-session-id",
  ]) {
    const result = plan("pinSession", id)
    assert.deepEqual(result, {
      kind: "invalid",
      reason: "ineligible",
      shouldPersist: false,
      shouldPrune: false,
    })
  }
  assert.deepEqual(plan("pinProject", sessionRow), {
    kind: "invalid",
    reason: "argument",
    shouldPersist: false,
    shouldPrune: false,
  })
  assert.deepEqual(plan("pinSession", projectRow), {
    kind: "invalid",
    reason: "argument",
    shouldPersist: false,
    shouldPrune: false,
  })
  assert.deepEqual(plan("pinProject", "   "), {
    kind: "invalid",
    reason: "argument",
    shouldPersist: false,
    shouldPrune: false,
  })
  assert.deepEqual(plan("pinProject", "/home/a", { snapshot: undefined }), {
    kind: "invalid",
    reason: "no-snapshot",
    shouldPersist: false,
    shouldPrune: false,
  })
  assert.deepEqual(plan("pinSession", "ses_live", { snapshot: undefined }), {
    kind: "invalid",
    reason: "no-snapshot",
    shouldPersist: false,
    shouldPrune: false,
  })

  assert.deepEqual(snapshot, snapshotBefore)
  assert.deepEqual(pins, pinsBefore)
})

// @spec:pinning-and-recent-projects @ac:AC-42 @ac:AC-49
test("unpin and remove commands return noop without persist/prune when nothing changes", () => {
  const staleNoopPins = parsePins({
    projects: ["/mnt/c/work", "/gone"],
    sessions: ["ses_win", "ses_gone"],
  })
  for (const [operation, arg] of [
    ["unpinProject", "/home/a"],
    ["unpinSession", "ses_live"],
    ["removePinnedItem", "project:/not-pinned"],
    ["removePinnedItem", "not-in-pins"],
    ["removePinnedItem", staleProjectRow],
  ] as const) {
    const result = plan(operation, arg, { pins: staleNoopPins })
    if (operation === "removePinnedItem" && arg === staleProjectRow) {
      // /gone IS pinned, so this case is not a no-op; verify below.
      continue
    }
    assert.deepEqual(result, {
      kind: "noop",
      shouldPersist: false,
      shouldPrune: false,
    }, `${operation} ${JSON.stringify(arg)}`)
  }

  const unpinned = plan("unpinProject", "/home/a", {
    pins: parsePins({
      projects: ["/home/a", "/gone"],
      sessions: ["ses_live", "ses_gone"],
    }),
  })
  assert.equal(unpinned.kind, "write")
  if (unpinned.kind === "write") {
    assert.deepEqual(unpinned.pins.projects, [])
    assert.deepEqual(unpinned.pins.sessions, ["ses_live"])
    assert.equal(unpinned.shouldPrune, true)
  }
  const unpinnedSession = plan("unpinSession", "ses_live", {
    pins: parsePins({
      projects: ["/home/a", "/gone"],
      sessions: ["ses_live", "ses_gone"],
    }),
  })
  assert.equal(unpinnedSession.kind, "write")
  if (unpinnedSession.kind === "write") {
    assert.deepEqual(unpinnedSession.pins.projects, ["/home/a"])
    assert.deepEqual(unpinnedSession.pins.sessions, [])
  }
  assert.deepEqual(plan("unpinProject", "relative/path"), {
    kind: "invalid",
    reason: "ineligible",
    shouldPersist: false,
    shouldPrune: false,
  })
  assert.deepEqual(plan("unpinProject", "/home/a", { snapshot: undefined }), {
    kind: "invalid",
    reason: "no-snapshot",
    shouldPersist: false,
    shouldPrune: false,
  })
})

// @spec:pinning-and-recent-projects @ac:AC-48 @ac:AC-49
test("removePinnedItem accepts stale rows and explicit forms, but rejects ordinary project/session rows", () => {
  for (const arg of [
    staleProjectRow,
    treeNode(staleProjectRow),
    staleSessionRow,
    treeNode(staleSessionRow),
    "project:/gone",
    "session:ses_gone",
    "/gone",
    "ses_gone",
    { staleKind: "project", value: "/gone" },
    { pinKind: "session", key: "ses_gone" },
  ]) {
    const result = plan("removePinnedItem", arg)
    assert.equal(result.kind, "write", JSON.stringify(arg))
    if (result.kind !== "write") continue
    assert.equal(result.shouldPersist, true)
    assert.equal(result.shouldPrune, true)
    assert.deepEqual(result.pins, { projects: ["/mnt/c/work"], sessions: ["ses_win"] })
  }

  for (const arg of [
    projectRow,
    sessionRow,
    treeNode(projectRow),
    treeNode(sessionRow),
    { projectKey: "/mnt/c/work" },
    { sessionID: "ses_win" },
    null,
    undefined,
    "",
    "   ",
    "project:",
  ]) {
    assert.deepEqual(plan("removePinnedItem", arg), {
      kind: "invalid",
      reason: "argument",
      shouldPersist: false,
      shouldPrune: false,
    }, JSON.stringify(arg))
  }

  // Removing a live pinned project via an explicit stale row still removes it.
  const explicitLive = plan("removePinnedItem", {
    kind: "stalePin",
    pinKind: "project",
    key: "/mnt/c/work",
    projectKey: "/mnt/c/work",
  })
  assert.equal(explicitLive.kind, "write")
  if (explicitLive.kind === "write") {
    assert.deepEqual(explicitLive.pins.projects, [])
    assert.deepEqual(explicitLive.pins.sessions, ["ses_win"])
  }
})

// @spec:pinning-and-recent-projects @ac:AC-49
test("prune gating runs only for live non-truncated snapshots across all statuses", () => {
  const statuses = [
    "loading",
    "discovering",
    "recovering",
    "degraded",
    "error",
  ] as const
  for (const status of statuses) {
    const result = plan("removePinnedItem", staleSessionRow, { status })
    assert.equal(result.kind, "write", status)
    if (result.kind !== "write") continue
    assert.equal(result.shouldPrune, false, status)
    assert.equal(result.shouldPersist, true, status)
    assert.deepEqual(result.pins.projects, ["/mnt/c/work", "/gone"], status)
    assert.deepEqual(result.pins.sessions, ["ses_win"], status)
  }

  const truncatedSnapshot = { ...fixtureSnapshot(), truncated: true }
  const truncated = plan("removePinnedItem", staleSessionRow, {
    snapshot: truncatedSnapshot,
  })
  assert.equal(truncated.kind, "write")
  if (truncated.kind === "write") {
    assert.equal(truncated.shouldPrune, false)
    assert.deepEqual(truncated.pins.projects, ["/mnt/c/work", "/gone"])
    assert.deepEqual(truncated.pins.sessions, ["ses_win"])
  }

  const live = plan("removePinnedItem", staleSessionRow)
  assert.equal(live.kind, "write")
  if (live.kind === "write") {
    assert.equal(live.shouldPrune, true)
    assert.deepEqual(live.pins.projects, ["/mnt/c/work"])
    assert.deepEqual(live.pins.sessions, ["ses_win"])
  }

  const noSnapshot = plan("removePinnedItem", staleSessionRow, {
    snapshot: undefined,
    status: "degraded",
  })
  assert.equal(noSnapshot.kind, "write")
  if (noSnapshot.kind === "write") {
    assert.equal(noSnapshot.shouldPrune, false)
    assert.deepEqual(noSnapshot.pins.projects, ["/mnt/c/work", "/gone"])
  }

  assert.equal(shouldPrunePins("live", fixtureSnapshot()), true)
  assert.equal(shouldPrunePins("live", undefined), false)
  assert.equal(shouldPrunePins("live", truncatedSnapshot), false)
  for (const status of statuses) {
    assert.equal(shouldPrunePins(status, fixtureSnapshot()), false, status)
  }
})

// @spec:pinning-and-recent-projects @ac:AC-48 @ac:AC-49
test("write plans expose only pins decisions and deterministic operation metadata", () => {
  const result = plan("pinProject", "/home/a")
  assert.deepEqual(Object.keys(result).sort(), [
    "kind",
    "pins",
    "shouldPersist",
    "shouldPrune",
  ])
  const noop = plan("pinProject", "/mnt/c/work")
  assert.deepEqual(noop, {
    kind: "noop",
    shouldPersist: false,
    shouldPrune: false,
  })
  const invalid = plan("pinSession", projectRow)
  assert.deepEqual(invalid, {
    kind: "invalid",
    reason: "argument",
    shouldPersist: false,
    shouldPrune: false,
  })
})
