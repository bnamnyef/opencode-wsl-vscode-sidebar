// @spec:v022-more-sessions-fix @ac:AC-57
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { buildProjectPickerRows } from "../../src/core/presenter.ts"
import {
  NOW,
  makeProject,
  makeSession,
  makeSnapshot,
} from "../support/builders.ts"

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..")

const vscodeStubSource = `
export class ThemeColor {
  constructor(id) {
    this.id = id
  }
}
export class ThemeIcon {
  constructor(id, color) {
    this.id = id
    this.color = color
  }
}
export const l10n = {
  t(message, ...args) {
    let output = "zh:" + message
    args.forEach((arg, index) => {
      output = output.split("{" + index + "}").join(String(arg))
    })
    return output
  },
}
export const state = { cancel: false, calls: [] }
export const window = {
  async showQuickPick(items, options) {
    state.calls.push({ items, options })
    return state.cancel ? undefined : items[0]
  },
}
`

const vscodeStubUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(vscodeStubSource)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") {
      return { url: vscodeStubUrl, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

type StubState = {
  cancel: boolean
  calls: Array<{ items: Record<string, unknown>[]; options: Record<string, unknown> }>
}

const STABLE_ITEM_KEYS = ["description", "detail", "iconPath", "label", "row"]

function snapshot() {
  return makeSnapshot({
    sessions: [
      makeSession("ses_0", "p_alpha", "/a", NOW, { title: "Title 0" }),
      makeSession("ses_1", "p_alpha", "/a", NOW - 60_000, { title: "Title 1" }),
      makeSession("ses_2", "p_alpha", "/a", NOW - 120_000, { title: "   " }),
    ],
    projects: [makeProject("p_alpha", "/a", "Alpha")],
    runningIDs: ["ses_0"],
  })
}

test("project QuickPick items use only stable fields and preserve selection and cancellation", async () => {
  const pickers = await import("../../src/vscode/pickers.ts")
  const stub = (await import(vscodeStubUrl)) as { state: StubState }
  const state = stub.state
  state.cancel = false
  state.calls.length = 0

  const data = snapshot()
  const rows = buildProjectPickerRows({ snapshot: data, projectKey: "/a", now: NOW })
  const items = pickers.toQuickPickItems(rows)

  for (const item of items) {
    assert.equal(Object.hasOwn(item, "tooltip"), false, "QuickPick item must not use proposed tooltip")
    assert.deepEqual(Object.keys(item).sort(), STABLE_ITEM_KEYS)
  }
  assert.equal(items.length, 3)
  assert.equal(items[0].label, "Title 0")
  assert.equal(items[0].description, "now · zh:Running")
  assert.equal(items[0].detail, "/a")
  assert.equal(items[0].row, rows[0])
  assert.deepEqual(items[2].label, "(untitled)")
  const runningIcon = items[0].iconPath as unknown as { id: string; color: { id: string } }
  assert.equal(runningIcon.id, "circle-filled")
  assert.equal(runningIcon.color.id, "charts.green")
  const idleIcon = items[1].iconPath as unknown as { id: string; color: { id: string } }
  assert.equal(idleIcon.id, "circle-outline")
  assert.equal(idleIcon.color.id, "descriptionForeground")

  const selected = await pickers.pickProjectSession(data, "/a", NOW)
  assert.equal(selected.kind, "selected")
  if (selected.kind === "selected") {
    assert.equal(selected.row.sessionID, "ses_0")
  }
  const projectCall = state.calls.at(-1)
  assert.ok(projectCall, "project QuickPick must call showQuickPick")
  assert.equal(projectCall.options.placeHolder, "zh:Select a session in Alpha")
  assert.equal(projectCall.options.matchOnDescription, true)
  assert.equal(projectCall.options.matchOnDetail, true)
  for (const item of projectCall.items) {
    assert.equal(Object.hasOwn(item, "tooltip"), false)
  }

  const callsBeforeUnavailable = state.calls.length
  const unavailable = await pickers.pickProjectSession(data, "/missing", NOW)
  assert.deepEqual(unavailable, { kind: "unavailable" })
  assert.equal(state.calls.length, callsBeforeUnavailable)

  state.cancel = true
  const cancelled = await pickers.pickProjectSession(data, "/a", NOW)
  assert.deepEqual(cancelled, { kind: "cancelled" })

  state.cancel = false
  const globalSelection = await pickers.pickGlobalSession(data, NOW)
  assert.equal(globalSelection.kind, "selected")
  const globalCall = state.calls.at(-1)
  assert.ok(globalCall, "global QuickPick must call showQuickPick")
  assert.equal(globalCall.options.placeHolder, "zh:Select an OpenCode session")
  for (const item of globalCall.items) {
    assert.equal(Object.hasOwn(item, "tooltip"), false)
  }
})

test("picker adapter avoids proposed tooltip API while tree tooltip localization remains wired", () => {
  const pickersSource = readFileSync(join(root, "src/vscode/pickers.ts"), "utf8")
  assert.equal(pickersSource.includes("quickPickItemTooltip"), false)
  assert.equal(/\btooltip\s*:/.test(pickersSource), false)

  const manifest = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ) as Record<string, unknown>
  assert.equal("enabledApiProposals" in manifest, false)

  const treeSource = readFileSync(join(root, "src/vscode/tree.ts"), "utf8")
  assert.match(treeSource, /item\.tooltip\s*=\s*localizeTooltip\(row\.tooltip\)/)

  const l10nSource = readFileSync(join(root, "src/vscode/l10n.ts"), "utf8")
  assert.match(l10nSource, /export function localizeTooltip\(tooltip: string\): string/)
})
