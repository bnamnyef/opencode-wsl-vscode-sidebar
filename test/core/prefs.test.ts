// @spec:opencode-wsl-vscode-sidebar @ac:AC-3
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  activeCollapsedKey,
  defaultPrefs,
  effectiveExpandedForTarget,
  parsePrefs,
  reconcileTransient,
  serializePrefs,
  setExpanded,
  setProjectExpansion,
  setShowAll,
  toggleExpanded,
  toggleProjectExpansion,
  toggleShowAll,
} from "../../src/core/prefs.ts"

test("toggleExpanded expands then collapses without mutating the input", () => {
  const initial = { expanded: [] as string[], showAll: false }
  const expanded = toggleExpanded(initial, "/a")
  assert.deepEqual(expanded.expanded, ["/a"])
  assert.deepEqual(initial.expanded, [])

  const collapsed = toggleExpanded(expanded, "/a")
  assert.deepEqual(collapsed.expanded, [])
  assert.deepEqual(expanded.expanded, ["/a"])
  assert.equal(collapsed.showAll, false)
})

test("setExpanded is idempotent and ignores empty keys", () => {
  const initial = { expanded: ["/a"], showAll: true }
  assert.equal(setExpanded(initial, "/a", true), initial)
  assert.equal(setExpanded(initial, "/b", false), initial)
  assert.equal(setExpanded(initial, "", true), initial)
  const added = setExpanded(initial, "/b", true)
  assert.deepEqual(added.expanded, ["/a", "/b"])
  assert.equal(added.showAll, true)
})

test("setShowAll and toggleShowAll return new objects and keep expanded", () => {
  const initial = { expanded: ["/a"], showAll: false }
  const next = setShowAll(initial, true)
  assert.equal(next.showAll, true)
  assert.equal(initial.showAll, false)
  assert.deepEqual(next.expanded, ["/a"])
  assert.equal(setShowAll(next, true), next)
  assert.equal(toggleShowAll(initial).showAll, true)
  assert.equal(toggleShowAll(next).showAll, false)
})

test("effectiveExpandedForTarget auto-expands target and respects transient collapse", () => {
  const prefs = { expanded: ["/b"], showAll: false }
  assert.deepEqual(effectiveExpandedForTarget(prefs, "/a"), ["/b", "/a"])
  assert.deepEqual(effectiveExpandedForTarget(prefs, "/a", "/a"), ["/b"])
  assert.deepEqual(effectiveExpandedForTarget(prefs, undefined), ["/b"])
  assert.deepEqual(effectiveExpandedForTarget({ expanded: [], showAll: false }, undefined), [])
})

test("effectiveExpandedForTarget excludes a collapsed target even if stale prefs include it", () => {
  const prefs = { expanded: ["/a", "/b"], showAll: false }
  assert.deepEqual(effectiveExpandedForTarget(prefs, "/a", "/a"), ["/b"])
  // The exported target helper also protects no-current auto-expanded top projects.
  assert.deepEqual(effectiveExpandedForTarget(prefs, "/b", "/b"), ["/a"])
})

test("parsePrefs validates persisted values and falls back safely", () => {
  assert.deepEqual(parsePrefs(undefined), { expanded: [], showAll: false })
  assert.deepEqual(parsePrefs(null), { expanded: [], showAll: false })
  assert.deepEqual(parsePrefs([]), { expanded: [], showAll: false })
  assert.deepEqual(parsePrefs("garbage"), { expanded: [], showAll: false })
  assert.deepEqual(parsePrefs({}), { expanded: [], showAll: false })
  assert.deepEqual(parsePrefs({ expanded: "nope", showAll: "yes" }), {
    expanded: [],
    showAll: false,
  })
  assert.deepEqual(
    parsePrefs({
      expanded: ["/b", 3, null, "", "/a", "/b", { x: 1 }],
      showAll: true,
      extra: "ignored",
    }),
    { expanded: ["/b", "/a"], showAll: true },
  )
})

test("serializePrefs produces a clean mutable copy", () => {
  const prefs = { expanded: ["/a", "/a", ""], showAll: true }
  const stored = serializePrefs(prefs)
  assert.deepEqual(stored, { expanded: ["/a"], showAll: true })
  stored.expanded.push("/b")
  assert.deepEqual(prefs.expanded, ["/a", "/a", ""])
  assert.notEqual(defaultPrefs(), defaultPrefs())
})

test("reconcileTransient clears collapse only when the auto-expanded target changes", () => {
  const collapsed = { targetKey: "/a", collapsedKey: "/a" }
  assert.equal(reconcileTransient(collapsed, "/a"), collapsed)
  assert.deepEqual(reconcileTransient(collapsed, "/b"), {
    targetKey: "/b",
    collapsedKey: undefined,
  })
  assert.deepEqual(reconcileTransient(collapsed, undefined), {
    targetKey: undefined,
    collapsedKey: undefined,
  })
  assert.deepEqual(reconcileTransient({ targetKey: undefined }, "/a"), {
    targetKey: "/a",
    collapsedKey: undefined,
  })
})

test("activeCollapsedKey ignores stale transient state from a previous target", () => {
  assert.equal(activeCollapsedKey({ targetKey: "/a", collapsedKey: "/a" }, "/a"), "/a")
  assert.equal(activeCollapsedKey({ targetKey: "/a", collapsedKey: "/a" }, "/b"), undefined)
  assert.equal(activeCollapsedKey(undefined, "/a"), undefined)
  assert.equal(activeCollapsedKey({ targetKey: "/a", collapsedKey: "/a" }, undefined), undefined)
})

test("toggleProjectExpansion persists non-target projects", () => {
  const initial = { expanded: ["/b"], showAll: false }
  const opened = toggleProjectExpansion({ prefs: initial, key: "/a", targetKey: "/c" })
  assert.deepEqual(opened.prefs.expanded, ["/b", "/a"])
  assert.equal(opened.collapsedKey, undefined)
  assert.deepEqual(initial.expanded, ["/b"])

  const closed = toggleProjectExpansion({
    prefs: opened.prefs,
    key: "/a",
    targetKey: "/c",
  })
  assert.deepEqual(closed.prefs.expanded, ["/b"])
})

test("collapse of the target is transient and keeps the project collapsed across refreshes", () => {
  const prefs = { expanded: ["/a", "/b"], showAll: false }
  const collapsed = toggleProjectExpansion({ prefs, key: "/a", targetKey: "/a" })
  assert.deepEqual(collapsed.prefs.expanded, ["/b"])
  assert.equal(collapsed.collapsedKey, "/a")
  assert.deepEqual(
    effectiveExpandedForTarget(collapsed.prefs, "/a", collapsed.collapsedKey),
    ["/b"],
  )

  const transient = reconcileTransient(
    { targetKey: "/a", collapsedKey: collapsed.collapsedKey },
    "/a",
  )
  assert.deepEqual(
    effectiveExpandedForTarget(collapsed.prefs, "/a", activeCollapsedKey(transient, "/a")),
    ["/b"],
  )

  const reopened = toggleProjectExpansion({
    prefs: collapsed.prefs,
    key: "/a",
    targetKey: "/a",
    collapsedKey: collapsed.collapsedKey,
  })
  // Expanding the target persists it and clears the transient collapse.
  assert.deepEqual(reopened.prefs.expanded, ["/b", "/a"])
  assert.equal(reopened.collapsedKey, undefined)
  assert.deepEqual(
    effectiveExpandedForTarget(reopened.prefs, "/a", reopened.collapsedKey),
    ["/b", "/a"],
  )
})

test("changing the current project clears the old transient collapse and auto-expands the new one", () => {
  const nextPrefs = { expanded: ["/b"], showAll: false }
  const oldTransient = { targetKey: "/a", collapsedKey: "/a" }
  const transient = reconcileTransient(oldTransient, "/c")
  assert.deepEqual(transient, { targetKey: "/c", collapsedKey: undefined })
  assert.deepEqual(
    effectiveExpandedForTarget(nextPrefs, "/c", activeCollapsedKey(transient, "/c")),
    ["/b", "/c"],
  )
})

test("without a current project the top project behaves as the transient target", () => {
  const prefs = { expanded: [], showAll: false }
  const collapsed = toggleProjectExpansion({ prefs, key: "/top", targetKey: "/top" })
  assert.deepEqual(collapsed.prefs.expanded, [])
  assert.equal(collapsed.collapsedKey, "/top")
  assert.deepEqual(
    effectiveExpandedForTarget(collapsed.prefs, "/top", collapsed.collapsedKey),
    [],
  )

  const transient = reconcileTransient(
    { targetKey: "/top", collapsedKey: collapsed.collapsedKey },
    "/newer",
  )
  assert.deepEqual(transient, { targetKey: "/newer", collapsedKey: undefined })
  assert.deepEqual(
    effectiveExpandedForTarget(collapsed.prefs, "/newer", activeCollapsedKey(transient, "/newer")),
    ["/newer"],
  )
})

test("setProjectExpansion is idempotent and handles target collapse/expand boundaries", () => {
  const stalePrefs = { expanded: ["/a", "/b"], showAll: false }
  const collapsed = setProjectExpansion({
    prefs: stalePrefs,
    key: "/a",
    expanded: false,
    targetKey: "/a",
  })
  assert.deepEqual(collapsed.prefs.expanded, ["/b"])
  assert.equal(collapsed.collapsedKey, "/a")
  assert.deepEqual(stalePrefs.expanded, ["/a", "/b"])

  // Same desired state twice: no mutation, same state references.
  const collapsedAgain = setProjectExpansion({
    prefs: collapsed.prefs,
    key: "/a",
    expanded: false,
    targetKey: "/a",
    collapsedKey: collapsed.collapsedKey,
  })
  assert.equal(collapsedAgain.prefs, collapsed.prefs)
  assert.equal(collapsedAgain.collapsedKey, "/a")

  const expanded = setProjectExpansion({
    prefs: collapsed.prefs,
    key: "/a",
    expanded: true,
    targetKey: "/a",
    collapsedKey: collapsed.collapsedKey,
  })
  assert.deepEqual(expanded.prefs.expanded, ["/b", "/a"])
  assert.equal(expanded.collapsedKey, undefined)

  const expandedAgain = setProjectExpansion({
    prefs: expanded.prefs,
    key: "/a",
    expanded: true,
    targetKey: "/a",
    collapsedKey: expanded.collapsedKey,
  })
  assert.equal(expandedAgain.prefs, expanded.prefs)
  assert.equal(expandedAgain.collapsedKey, undefined)

  // Non-target keys persist normally and preserve transient target collapse.
  const nonTargetOpen = setProjectExpansion({
    prefs: collapsed.prefs,
    key: "/c",
    expanded: true,
    targetKey: "/a",
    collapsedKey: collapsed.collapsedKey,
  })
  assert.deepEqual(nonTargetOpen.prefs.expanded, ["/b", "/c"])
  assert.equal(nonTargetOpen.collapsedKey, "/a")
  const nonTargetOpenAgain = setProjectExpansion({
    prefs: nonTargetOpen.prefs,
    key: "/c",
    expanded: true,
    targetKey: "/a",
    collapsedKey: nonTargetOpen.collapsedKey,
  })
  assert.equal(nonTargetOpenAgain.prefs, nonTargetOpen.prefs)
  const nonTargetClosed = setProjectExpansion({
    prefs: nonTargetOpenAgain.prefs,
    key: "/c",
    expanded: false,
    targetKey: "/a",
    collapsedKey: nonTargetOpenAgain.collapsedKey,
  })
  assert.deepEqual(nonTargetClosed.prefs.expanded, ["/b"])
  assert.equal(nonTargetClosed.collapsedKey, "/a")
})

test("transient collapse state survives A -> B -> A without resurrecting the old collapse", () => {
  const initialPrefs = { expanded: [], showAll: false }
  const collapsedA = setProjectExpansion({
    prefs: initialPrefs,
    key: "/a",
    expanded: false,
    targetKey: "/a",
  })
  assert.equal(collapsedA.collapsedKey, "/a")
  assert.deepEqual(collapsedA.prefs.expanded, [])

  const transientA = reconcileTransient(
    { targetKey: "/a", collapsedKey: collapsedA.collapsedKey },
    "/a",
  )
  assert.equal(activeCollapsedKey(transientA, "/a"), "/a")
  assert.deepEqual(
    effectiveExpandedForTarget(collapsedA.prefs, "/a", activeCollapsedKey(transientA, "/a")),
    [],
  )

  const transientB = reconcileTransient(transientA, "/b")
  assert.deepEqual(transientB, { targetKey: "/b", collapsedKey: undefined })
  assert.deepEqual(
    effectiveExpandedForTarget(collapsedA.prefs, "/b", activeCollapsedKey(transientB, "/b")),
    ["/b"],
  )

  const transientA2 = reconcileTransient(transientB, "/a")
  assert.deepEqual(transientA2, { targetKey: "/a", collapsedKey: undefined })
  assert.deepEqual(
    effectiveExpandedForTarget(collapsedA.prefs, "/a", activeCollapsedKey(transientA2, "/a")),
    ["/a"],
  )
})
