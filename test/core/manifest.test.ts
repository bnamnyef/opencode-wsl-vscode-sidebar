// @spec:target-path-actions @ac:AC-33 @ac:AC-34
// @spec:opencode-wsl-vscode-sidebar @ac:AC-11
// @spec:v021-localization @ac:AC-56
// @spec:v023-new-window-terminal @ac:AC-60
// @spec:dual-tree-sidebar @ac:AC-36 @ac:AC-37 @ac:AC-39 @ac:AC-40 @ac:AC-41
// @spec:pinning-and-recent-projects @ac:AC-42 @ac:AC-45 @ac:AC-48 @ac:AC-49 @ac:AC-50 @ac:AC-53
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..")
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string
  displayName: string
  description: string
  l10n?: string
  activationEvents: string[]
  extensionKind: string[]
  capabilities: {
    untrustedWorkspaces?: { supported?: boolean }
    virtualWorkspaces?: boolean
  }
  contributes: {
    views: Record<string, Array<{ id: string; name?: string; type?: string }>>
    commands: Array<{ command: string; title: string; category?: string; icon?: string }>
    menus: Record<string, Array<{ command: string; when?: string; group?: string }>>
    configuration: {
      title?: string
      properties: Record<string, { markdownDescription?: string }>
    }
  }
}
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as {
  version: string
  packages?: Record<string, { version?: string }>
}

const OLD_COMMANDS = [
  "opencodeProjects.openSession",
  "opencodeProjects.openSessionPicker",
  "opencodeProjects.openMoreSessions",
  "opencodeProjects.refresh",
  "opencodeProjects.retry",
  "opencodeProjects.toggleShowAll",
]
const NEW_COMMANDS = [
  "opencodeProjects.openTargetCurrentWindow",
  "opencodeProjects.openTargetNewWindow",
]
const PIN_COMMANDS = [
  "opencodeProjects.pinProject",
  "opencodeProjects.unpinProject",
  "opencodeProjects.pinSession",
  "opencodeProjects.unpinSession",
  "opencodeProjects.removePinnedItem",
]
const ALL_COMMANDS = [...OLD_COMMANDS, ...NEW_COMMANDS, ...PIN_COMMANDS]
const CONTEXT_WHEN =
  "view == opencodeProjects.projects && viewItem =~ /^opencode\\.(project|session)(\\.pinned)?$/"
const VIEW_WHEN = "view == opencodeProjects.projects"
const EXACT_CONTEXT: Record<string, string> = {
  "opencodeProjects.pinProject": `${VIEW_WHEN} && viewItem == opencode.project`,
  "opencodeProjects.unpinProject": `${VIEW_WHEN} && viewItem == opencode.project.pinned`,
  "opencodeProjects.pinSession": `${VIEW_WHEN} && viewItem == opencode.session`,
  "opencodeProjects.unpinSession": `${VIEW_WHEN} && viewItem == opencode.session.pinned`,
  "opencodeProjects.removePinnedItem": `${VIEW_WHEN} && viewItem == opencode.stalePin`,
}
const EXPECTED_ICONS: Record<string, string> = {
  "opencodeProjects.pinProject": "$(pin)",
  "opencodeProjects.unpinProject": "$(close)",
  "opencodeProjects.pinSession": "$(pin)",
  "opencodeProjects.unpinSession": "$(close)",
  "opencodeProjects.removePinnedItem": "$(close)",
}

function readSource(relativePath: string): string {
  return readFileSync(join(root, relativePath), "utf8")
}

function listSourceFiles(dir: string): string[] {
  const result: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) result.push(...listSourceFiles(full))
    else if (entry.isFile() && entry.name.endsWith(".ts")) result.push(full)
  }
  return result.sort()
}

test("manifest version is 0.3.0 in package.json and package-lock.json", () => {
  assert.equal(pkg.version, "0.3.0")
  assert.equal(lock.version, "0.3.0")
  assert.equal(lock.packages?.[""]?.version, "0.3.0")
})

test("manifest activation events keep the view activation and onStartupFinished for v0.3.0", () => {
  assert.ok(Array.isArray(pkg.activationEvents))
  assert.equal(pkg.activationEvents.includes("onView:opencodeProjects.projects"), true)
  assert.equal(pkg.activationEvents.includes("onStartupFinished"), true)
  assert.equal(pkg.activationEvents.length, 2)
})

test("manifest keeps view, old commands, settings, capabilities, and adds exactly seven frozen commands", () => {
  assert.deepEqual(pkg.extensionKind, ["ui"])
  assert.equal(pkg.capabilities.untrustedWorkspaces?.supported, false)
  assert.equal(pkg.capabilities.virtualWorkspaces, false)

  const views = Object.values(pkg.contributes.views).flat()
  const viewIds = views.map((view) => view.id)
  assert.deepEqual(viewIds, ["opencodeProjects.projects"])
  assert.equal(views[0]?.type, "tree")

  const commandIds = pkg.contributes.commands.map((command) => command.command)
  for (const id of ALL_COMMANDS) assert.equal(commandIds.includes(id), true, id)
  assert.deepEqual([...commandIds].sort(), [...ALL_COMMANDS].sort())
  for (const id of commandIds) {
    assert.equal(/recover/i.test(id), false, `unexpected later-version command ${id}`)
  }
  for (const command of pkg.contributes.commands) {
    assert.match(command.title, /^%[A-Za-z0-9.]+%$/, command.command)
  }
  assert.match(pkg.displayName, /^%displayName%$/)
  assert.match(pkg.description, /^%description%$/)
  assert.match(pkg.contributes.configuration.title ?? "", /^%config\.title%$/)

  const current = pkg.contributes.commands.find(
    (command) => command.command === "opencodeProjects.openTargetCurrentWindow",
  )
  assert.equal(current?.category, "OpenCode")
  assert.equal(current?.icon, "$(terminal)")
  assert.equal(typeof current?.title, "string")
  const next = pkg.contributes.commands.find(
    (command) => command.command === "opencodeProjects.openTargetNewWindow",
  )
  assert.equal(next?.category, "OpenCode")
  assert.equal(next?.icon, "$(link-external)")
  assert.equal(typeof next?.title, "string")
  for (const id of PIN_COMMANDS) {
    const command = pkg.contributes.commands.find((item) => item.command === id)
    assert.ok(command, `missing command ${id}`)
    assert.equal(command.category, "OpenCode")
    assert.equal(command.icon, EXPECTED_ICONS[id], id)
    assert.equal(typeof command.title, "string")
  }

  assert.deepEqual(
    Object.keys(pkg.contributes.configuration.properties).sort(),
    ["opencodeProjects.distro", "opencodeProjects.opencodePath"],
  )
  for (const property of Object.values(pkg.contributes.configuration.properties)) {
    assert.match(property.markdownDescription ?? "", /^%[A-Za-z0-9.]+%$/)
  }
})

test("localization resources provide complete English and Chinese manifest and runtime bundles", () => {
  assert.equal(pkg.l10n, "./l10n")
  const source = readFileSync(join(root, "package.json"), "utf8")
  const placeholders = [...new Set([...source.matchAll(/%([A-Za-z0-9.]+)%/g)].map((m) => m[1]))]
  assert.ok(placeholders.length >= 14)
  const nlsEn = JSON.parse(readFileSync(join(root, "package.nls.json"), "utf8")) as Record<string, unknown>
  const nlsZh = JSON.parse(readFileSync(join(root, "package.nls.zh-cn.json"), "utf8")) as Record<string, unknown>
  assert.deepEqual(Object.keys(nlsEn).sort(), Object.keys(nlsZh).sort())
  for (const key of placeholders) {
    assert.equal(typeof nlsEn[key], "string", `package.nls.json missing ${key}`)
    assert.equal(typeof nlsZh[key], "string", `package.nls.zh-cn.json missing ${key}`)
    assert.ok((nlsZh[key] as string).length > 0, key)
  }
  for (const key of [
    "displayName",
    "description",
    "view.projects.name",
    "command.openTargetCurrentWindow.title",
    "command.openTargetNewWindow.title",
    "command.pinProject.title",
    "command.unpinProject.title",
    "command.pinSession.title",
    "command.unpinSession.title",
    "command.removePinnedItem.title",
    "config.distro.description",
  ]) {
    assert.notEqual(nlsZh[key], nlsEn[key], `expected Chinese translation for ${key}`)
  }
  assert.equal(pkg.contributes.views.opencodeProjects?.[0]?.name, "%view.projects.name%")

  const l10nEn = JSON.parse(readFileSync(join(root, "l10n/bundle.l10n.json"), "utf8")) as Record<string, unknown>
  const l10nZh = JSON.parse(readFileSync(join(root, "l10n/bundle.l10n.zh-cn.json"), "utf8")) as Record<string, unknown>
  assert.deepEqual(Object.keys(l10nEn).sort(), Object.keys(l10nZh).sort())
  for (const key of Object.keys(l10nZh)) {
    assert.equal(typeof l10nZh[key], "string")
    assert.ok((l10nZh[key] as string).length > 0, key)
  }
  for (const key of [
    "No recent sessions",
    "Show all {0} projects",
    "OpenCode: invalid project.",
    "No Windows projects",
    "No WSL projects",
    "Pinned",
    "Stale pinned project",
    "Stale pinned session",
    "Windows projects",
    "WSL projects",
    "OpenCode: invalid pin.",
  ]) {
    assert.equal(typeof l10nEn[key], "string", key)
    assert.equal(typeof l10nZh[key], "string", key)
    assert.notEqual(l10nZh[key], l10nEn[key], `expected Chinese translation for ${key}`)
  }
  for (const key of ["Windows", "WSL"]) {
    assert.equal(typeof l10nEn[key], "string", key)
    assert.equal(typeof l10nZh[key], "string", key)
  }
  assert.match(readSource("src/vscode/l10n.ts"), /label === "Windows"/)
  assert.match(readSource("src/vscode/l10n.ts"), /label === "WSL"/)
  assert.equal(existsSync(join(root, "src/vscode/l10n.ts")), true)
  assert.match(readSource("src/vscode/l10n.ts"), /vscode\.l10n/)
  assert.match(readSource("src/vscode/l10n.ts"), /localizeDescription/)
  assert.match(readSource("src/vscode/tree.ts"), /localizeTreeLabel|localizeTooltip/)
  assert.match(readSource("src/vscode/tree.ts"), /localizeDescription/)
  assert.match(readSource("src/vscode/pickers.ts"), /localizeTooltip|t\(/)
  assert.match(readSource("src/vscode/commands.ts"), /localizeMessage/)
  assert.match(readSource("src/vscode/directory-targets.ts"), /localizeMessage/)
  assert.match(readSource("src/vscode/terminal.ts"), /localizeMessage/)
})

test("manifest hides new commands from the palette and wires inline and context menus for the frozen contextValue regex", () => {
  const palette = pkg.contributes.menus.commandPalette ?? []
  for (const id of [...NEW_COMMANDS, ...PIN_COMMANDS]) {
    const entry = palette.find((item) => item.command === id && item.when === "false")
    assert.ok(entry, `expected ${id} hidden from command palette`)
  }

  const itemContext = pkg.contributes.menus["view/item/context"] ?? []
  const regexMatch = /viewItem =~ \/(.+?)\/$/.exec(CONTEXT_WHEN)
  assert.ok(regexMatch)
  const regex = new RegExp(regexMatch[1])
  for (const contextValue of [
    "opencode.project",
    "opencode.project.pinned",
    "opencode.session",
    "opencode.session.pinned",
  ]) {
    assert.equal(regex.test(contextValue), true, contextValue)
  }
  for (const contextValue of [
    "opencode.stalePin",
    "opencode.section",
    "opencode.project.pinned.extra",
    "opencode.projects",
    "OpenCodeProject",
  ]) {
    assert.equal(regex.test(contextValue), false, contextValue)
  }

  for (const id of NEW_COMMANDS) {
    const entries = itemContext.filter((item) => item.command === id)
    assert.equal(entries.length, 2, `${id} expected inline and context entries`)
    const inline = entries.find((entry) => entry.group?.startsWith("inline"))
    const contextMenu = entries.find((entry) => !entry.group?.startsWith("inline"))
    assert.ok(inline, `${id} missing inline menu entry`)
    assert.ok(contextMenu, `${id} missing right-click menu entry`)
    assert.equal(inline.when, CONTEXT_WHEN)
    assert.equal(contextMenu.when, CONTEXT_WHEN)
    assert.match(inline.group ?? "", /^inline@\d+$/)
    assert.match(contextMenu.group ?? "", /^1_open@\d+$/)
  }
  assert.equal(
    itemContext.filter((item) => item.command === "opencodeProjects.openTargetCurrentWindow").map((item) => item.group).includes("inline@1"),
    true,
  )
  assert.equal(
    itemContext.filter((item) => item.command === "opencodeProjects.openTargetNewWindow").map((item) => item.group).includes("inline@2"),
    true,
  )

  for (const id of PIN_COMMANDS) {
    const entries = itemContext.filter((item) => item.command === id)
    assert.equal(entries.length, 2, `${id} expected inline and context entries`)
    const inline = entries.find((entry) => entry.group?.startsWith("inline"))
    const contextMenu = entries.find((entry) => !entry.group?.startsWith("inline"))
    assert.ok(inline, `${id} missing inline menu entry`)
    assert.ok(contextMenu, `${id} missing right-click menu entry`)
    assert.equal(inline.when, EXACT_CONTEXT[id], `${id} inline when`)
    assert.equal(contextMenu.when, EXACT_CONTEXT[id], `${id} context when`)
    assert.match(inline.group ?? "", /^inline@\d+$/)
    assert.ok((contextMenu.group ?? "").length > 0, `${id} right-click group`)
  }
  for (const contextValue of Object.values(EXACT_CONTEXT)) {
    assert.match(contextValue, /viewItem == opencode\.(project|project\.pinned|session|session\.pinned|stalePin)$/)
  }
})

test("required core and adapter modules exist and tree exposes contextValue without changing primary clicks", () => {
  for (const relativePath of [
    "src/core/paths.ts",
    "src/core/directory-actions.ts",
    "src/core/pins.ts",
    "src/vscode/directory-targets.ts",
    "test/core/paths.test.ts",
    "test/core/directory-actions.test.ts",
    "test/core/pins.test.ts",
    "test/core/manifest.test.ts",
    "docs/specs/dual-tree-sidebar.md",
    "docs/specs/pinning-and-recent-projects.md",
  ]) {
    assert.equal(existsSync(join(root, relativePath)), true, relativePath)
  }

  const treeSource = readSource("src/vscode/tree.ts")
  assert.match(treeSource, /item\.contextValue\s*=\s*row\.contextValue/)
  assert.match(treeSource, /if \(row\.kind !== "project"\)/)
  assert.match(treeSource, /"opencodeProjects\.openSession"/)
  assert.equal(treeSource.includes("contextValue = \"opencode.project.pinned\""), false)
})

test("v0.3.0 adapter injects pins storage, renders sections/stale rows, and never auto-prunes on render", () => {
  assert.equal(existsSync(join(root, "src/vscode/pins-store.ts")), true)
  assert.equal(existsSync(join(root, "test/core/pins-store.test.ts")), true)
  const pinsStoreSource = readSource("src/vscode/pins-store.ts")
  for (const expected of [
    "PINS_STORAGE_KEY",
    "parsePins",
    "serializePins",
    "globalState.update",
    "catch",
    "never prunes",
  ]) {
    assert.equal(
      pinsStoreSource.includes(expected),
      true,
      `pins-store.ts missing ${expected}`,
    )
  }
  assert.equal(pinsStoreSource.includes("pruneStalePins"), false)
  assert.equal(/import\s+(?!type\b)(?:[^"'\n]*\s+from\s+)?["']vscode["']/.test(pinsStoreSource), false)
  assert.equal(/require\s*\(\s*["']vscode["']\s*\)/.test(pinsStoreSource), false)
  assert.match(pinsStoreSource, /import type \* as vscode/)

  const treeSource = readSource("src/vscode/tree.ts")
  for (const expected of [
    "pins: this.pins.read()",
    "row.kind === \"section\"",
    "row.kind === \"stalePin\"",
    "row.kind !== \"project\" && row.kind !== \"section\"",
  ]) {
    assert.equal(treeSource.includes(expected), true, `tree missing ${expected}`)
  }
  // Tree may read pins via the injected store but must not call prune/write on render.
  assert.equal(treeSource.includes("pruneStalePins"), false)
  assert.equal(treeSource.includes("createPinsStore"), false)
  assert.equal(/\.pins\.write\(/.test(treeSource), false)

  assert.equal(existsSync(join(root, "src/core/pin-commands.ts")), true)
  assert.equal(existsSync(join(root, "test/core/pin-commands.test.ts")), true)
  const pinCommandsSource = readSource("src/core/pin-commands.ts")
  for (const expected of [
    "export function extractPinProjectKey",
    "export function extractPinSessionID",
    "export function extractStalePinTarget",
    "export function extractRemovePinTarget",
    "export function eligiblePinIdentity",
    "export function shouldPrunePins",
    "export function planPinCommand",
    "pruneStalePins",
    "setProjectPinned",
    "setSessionPinned",
  ]) {
    assert.equal(
      pinCommandsSource.includes(expected),
      true,
      `pin-commands.ts missing ${expected}`,
    )
  }
  assert.equal(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']vscode/.test(pinCommandsSource), false)
  assert.equal(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'][^"']*\/vscode\//.test(pinCommandsSource), false)

  const commandsSource = readSource("src/vscode/commands.ts")
  for (const id of PIN_COMMANDS) {
    assert.equal(commandsSource.includes(id.slice("opencodeProjects.".length)), true, id)
  }
  for (const expected of [
    "planPinCommand(",
    "serializePins",
    "removePinnedItem",
    "host.pins.read()",
    "host.pins.write(",
    "host.tree.render()",
  ]) {
    assert.equal(commandsSource.includes(expected), true, `commands missing ${expected}`)
  }
  const pinBlockStart = commandsSource.indexOf("async function applyPinOperation")
  const pinBlockEnd = commandsSource.indexOf("async function openTargetCommand", pinBlockStart)
  assert.ok(pinBlockStart >= 0, "expected applyPinOperation")
  assert.ok(pinBlockEnd > pinBlockStart, "expected pin handlers before openTargetCommand")
  const pinBlock = commandsSource.slice(pinBlockStart, pinBlockEnd)
  for (const forbidden of [
    "launchSession",
    "openSession",
    "recordOpened",
    "LAST_SESSION_KEY",
    "toggleShowAll",
    "tree.toggleShowAll",
    "coordinator.refresh",
  ]) {
    assert.equal(
      pinBlock.includes(forbidden),
      false,
      `pin handlers must not reference ${forbidden}`,
    )
  }

  const extensionSource = readSource("src/vscode/extension.ts")
  assert.match(extensionSource, /createPinsStore\(context\.globalState\)/)
  assert.match(extensionSource, /pins:/)
  assert.equal((extensionSource.match(/createCoordinator\(/g) ?? []).length, 1)
  assert.equal(extensionSource.includes("pruneStalePins"), false)

  const pickersSource = readSource("src/vscode/pickers.ts")
  assert.match(pickersSource, /pins/)
  assert.match(pickersSource, /Pinned/)
})

test("commands wire open target actions through core extraction and never call session launch or recordOpened", () => {
  const commandsSource = readSource("src/vscode/commands.ts")
  for (const id of NEW_COMMANDS) assert.equal(commandsSource.includes(id), true, id)
  assert.match(commandsSource, /openDirectoryTarget\(/)
  assert.match(commandsSource, /extractDirectoryActionArgument\(/)

  const start = commandsSource.indexOf("async function openTargetCommand")
  const end = commandsSource.indexOf("const registrations", start)
  assert.ok(start >= 0, "expected openTargetCommand handler")
  assert.ok(end > start, "expected registrations after openTargetCommand")
  const block = commandsSource.slice(start, end)
  for (const forbidden of [
    "launchSession",
    "sessionExists",
    "recordOpened",
    "LAST_SESSION_KEY",
    "lastSessionID",
    "host.coordinator",
  ]) {
    assert.equal(block.includes(forbidden), false, `openTargetCommand must not reference ${forbidden}`)
  }
})

test("adapter is a thin VS Code port layer with Uri, terminal, openFolder, Remote-WSL, read-only distro list, tilde, and pending", () => {
  const adapterSource = readSource("src/vscode/directory-targets.ts")
  for (const expected of [
    "Uri.file",
    "Uri.from",
    "createTerminal",
    ".show()",
    "vscode.openFolder",
    "ms-vscode-remote.remote-wsl",
    "--list",
    "--verbose",
    "buildTildeExpandArgs",
    "parseTildeExpandOutput",
    "PENDING_DIRECTORY_OPEN_KEY",
    "execFile",
    "globalState",
  ]) {
    assert.equal(adapterSource.includes(expected), true, `adapter missing ${expected}`)
  }
  assert.equal(/-d|--exec/.test(adapterSource), false, "distro listing adapter must not run -d/--exec")

  const extensionSource = readSource("src/vscode/extension.ts")
  assert.match(extensionSource, /consumePendingDirectoryOpen/)
  assert.match(extensionSource, /directoryTargets/)
})

test("all source files use argument arrays and never build shell commands", () => {
  const files = listSourceFiles(join(root, "src"))
  assert.ok(files.length >= 14)
  for (const file of files) {
    const source = readFileSync(file, "utf8")
    assert.equal(/(?<![\w.])exec\s*\(/.test(source), false, `${file} must not use exec(`)
    assert.equal(/shell\s*:\s*true/.test(source), false, `${file} must not set shell:true`)
    assert.equal(/execSync|spawnSync/.test(source), false, `${file} must not use sync shell helpers`)
    assert.equal(/child_process["']\s*\)\s*\.\s*exec\b/.test(source), false, file)
  }
  assert.equal(readSource("src/core/paths.ts").includes("child_process"), false)
})


test("v0.2.3 adapter and extension wire pending terminal consumption and localize all new warnings", () => {
  const adapterSource = readSource("src/vscode/directory-targets.ts")
  for (const expected of [
    "PENDING_TERMINAL_OPEN_KEY",
    "readTerminalPending",
    "writeTerminalPending",
    "clearTerminalPending",
    "currentLocalFolders",
    "resolveDistroForTerminal",
    "resolveOpencodeForTerminal",
    "createWslOpenCodeTerminal",
    "resolveOpencodePath",
    "resolveTargetDistro",
    "shellPath",
    "shellArgs",
    "os.homedir()",
    ".show()",
  ]) {
    assert.equal(adapterSource.includes(expected), true, `adapter missing ${expected}`)
  }
  assert.equal(adapterSource.includes("sendText"), false, "adapter must not use sendText")
  assert.equal(/shell\s*:\s*true/.test(adapterSource), false)

  const extensionSource = readSource("src/vscode/extension.ts")
  assert.match(extensionSource, /consumePendingDirectoryOpen/)
  assert.match(extensionSource, /consumePendingTerminalOpen/)
  assert.match(extensionSource, /readTerminalPending/)
  assert.match(extensionSource, /clearTerminalPending/)
  assert.match(extensionSource, /createWslOpenCodeTerminal/)

  const l10nEn = JSON.parse(readFileSync(join(root, "l10n/bundle.l10n.json"), "utf8")) as Record<string, unknown>
  const l10nZh = JSON.parse(readFileSync(join(root, "l10n/bundle.l10n.zh-cn.json"), "utf8")) as Record<string, unknown>
  const warningKeys = [
    "OpenCode: pending OpenCode terminal blocked ({0}).",
    "OpenCode: could not resolve WSL distribution for pending OpenCode terminal (distro-unavailable).",
    "OpenCode: could not convert target path for pending OpenCode terminal (failed:pending).",
    "OpenCode: could not resolve opencode executable for pending terminal (opencode-missing).",
    "OpenCode: could not build pending OpenCode terminal command (failed:pending).",
    "OpenCode: could not open pending OpenCode terminal (failed:terminal).",
  ]
  for (const key of warningKeys) {
    assert.equal(typeof l10nEn[key], "string", key)
    assert.equal(typeof l10nZh[key], "string", key)
  }
  const l10nSource = readSource("src/vscode/l10n.ts")
  assert.match(l10nSource, /pending OpenCode terminal blocked/)
  assert.match(l10nSource, /l10n\.t\(message/)
})
