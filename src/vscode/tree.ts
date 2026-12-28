/**
 * Native TreeView controller for the OpenCode WSL Sidebar.
 *
 * Rendering is pure via core/presenter.buildTreeView; this module only maps
 * row descriptors to VS Code objects, owns stable node identity, persists
 * expansion/showAll preferences, handles user expansion via idempotent
 * setProjectExpansion, owns the 60s local relative-time repaint, and reveals
 * the current/auto-expanded project once per target change.
 */
import * as vscode from "vscode"
import type { Prefs } from "../core/model.ts"
import type { TransientExpansion } from "../core/prefs.ts"
import {
  parsePrefs,
  serializePrefs,
  setProjectExpansion,
  toggleShowAll as toggleShowAllPrefs,
} from "../core/prefs.ts"
import {
  PINS_STORAGE_KEY,
  parsePins,
  serializePins,
  type Pins,
} from "../core/pins.ts"
import {
  buildTreeView,
  type RowAction,
  type TreeIconKind,
  type TreeRow,
  type TreeView,
} from "../core/presenter.ts"
import type { Coordinator } from "../core/coordinator.ts"
import {
  localizeDescription,
  localizeMessage,
  localizeTreeLabel,
  localizeTooltip,
} from "./l10n.ts"

export const TREE_VIEW_ID = "opencodeProjects.projects"
export const PREFS_STORAGE_KEY = "opencodeProjects.prefs"
export const LAST_SESSION_KEY = "lastSessionID"
export const RELATIVE_TIME_REFRESH_MS = 60_000

export type TreeNode = {
  id: string
  row: TreeRow
  parent?: TreeNode
  children: TreeNode[]
}

/** Thin injected pins storage over `globalState` (`opencodeProjects.pins`). */
export type PinsStore = {
  read(): Pins
  write(pins: Pins): Promise<void>
}

/**
 * Build the pins store from a Memento-shaped `globalState`. Missing or
 * malformed data reads as empty pins; reading never prunes or writes state.
 */
export function createPinsStore(
  globalState: Pick<vscode.Memento, "get" | "update">,
): PinsStore {
  return {
    read(): Pins {
      try {
        return parsePins(globalState.get(PINS_STORAGE_KEY))
      } catch {
        return parsePins(undefined)
      }
    },
    async write(pins: Pins): Promise<void> {
      await Promise.resolve(
        globalState.update(PINS_STORAGE_KEY, serializePins(pins)),
      )
    },
  }
}

export type TreeControllerHost = {
  coordinator: Pick<Coordinator, "getState" | "notifyFocus">
  globalState: Pick<vscode.Memento, "get" | "update">
  workspaceState: Pick<vscode.Memento, "get">
  pins: PinsStore
  now?: () => number
}

function makeTransient(
  targetKey: string | undefined,
  collapsedKey: string | undefined,
): TransientExpansion {
  const next: TransientExpansion = {}
  if (targetKey !== undefined) next.targetKey = targetKey
  if (collapsedKey !== undefined) next.collapsedKey = collapsedKey
  return next
}

function iconFor(kind: TreeIconKind): vscode.ThemeIcon {
  switch (kind) {
    case "project":
      return new vscode.ThemeIcon("folder")
    case "projectCurrent":
      return new vscode.ThemeIcon("folder-active", new vscode.ThemeColor("charts.green"))
    case "sessionRunning":
      return new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("charts.green"))
    case "sessionIdle":
      return new vscode.ThemeIcon(
        "circle-outline",
        new vscode.ThemeColor("descriptionForeground"),
      )
    case "more":
      return new vscode.ThemeIcon("ellipsis")
    case "footer":
      return new vscode.ThemeIcon("list-unordered")
    case "statusEmpty":
      return new vscode.ThemeIcon("info")
    case "statusError":
      return new vscode.ThemeIcon("error", new vscode.ThemeColor("editorError.foreground"))
    case "statusOffline":
    case "statusTruncated":
    case "stalePin":
      return new vscode.ThemeIcon(
        "warning",
        new vscode.ThemeColor("editorWarning.foreground"),
      )
    case "sectionWindows":
      return new vscode.ThemeIcon("window")
    case "sectionWsl":
      return new vscode.ThemeIcon("terminal")
    case "placeholder":
      return new vscode.ThemeIcon("info")
  }
  return new vscode.ThemeIcon("circle-outline")
}

function commandFor(action: RowAction, title: string): vscode.Command | undefined {
  switch (action.type) {
    case "openSession":
      return {
        command: "opencodeProjects.openSession",
        title,
        arguments: [{ sessionID: action.sessionID }],
      }
    case "openProjectPicker":
      return {
        command: "opencodeProjects.openMoreSessions",
        title,
        arguments: [{ projectKey: action.projectKey }],
      }
    case "toggleShowAll":
      return { command: "opencodeProjects.toggleShowAll", title }
    case "retry":
      return { command: "opencodeProjects.retry", title }
    case "none":
      return undefined
  }
  return undefined
}

export class ProjectsTreeController
  implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable
{
  private readonly coordinator: Pick<Coordinator, "getState" | "notifyFocus">
  private readonly globalState: Pick<vscode.Memento, "get" | "update">
  private readonly workspaceState: Pick<vscode.Memento, "get">
  private readonly pins: PinsStore
  private readonly now: () => number
  private readonly emitter = new vscode.EventEmitter<TreeNode | undefined>()
  private readonly treeView: vscode.TreeView<TreeNode>
  private readonly disposables: vscode.Disposable[] = []
  private readonly timer: ReturnType<typeof setInterval>
  private prefs: Prefs
  private transient: TransientExpansion = {}
  private currentView: TreeView | undefined
  private nodes = new Map<string, TreeNode>()
  private rootNodes: TreeNode[] = []
  private lastRevealTargetKey: string | undefined
  private pendingRevealKey: string | undefined
  private disposed = false

  readonly onDidChangeTreeData: vscode.Event<TreeNode | undefined>

  constructor(host: TreeControllerHost) {
    this.coordinator = host.coordinator
    this.globalState = host.globalState
    this.workspaceState = host.workspaceState
    this.pins = host.pins
    this.now = host.now ?? (() => Date.now())
    this.prefs = parsePrefs(this.globalState.get(PREFS_STORAGE_KEY))
    this.onDidChangeTreeData = this.emitter.event

    this.treeView = vscode.window.createTreeView(TREE_VIEW_ID, {
      treeDataProvider: this,
      showCollapseAll: false,
    })
    this.disposables.push(
      this.treeView.onDidExpandElement((event) => {
        this.handleExpansion(event.element, true)
      }),
      this.treeView.onDidCollapseElement((event) => {
        this.handleExpansion(event.element, false)
      }),
      this.treeView.onDidChangeVisibility((event) => {
        if (this.disposed || !event.visible) return
        // Visibility is a real render trigger: repaint and retry a pending reveal.
        this.render()
        this.notifyFocus()
      }),
    )
    this.timer = setInterval(() => {
      // The local 60s repaint must not trigger reveal retries.
      this.paint(false)
    }, RELATIVE_TIME_REFRESH_MS)

    // Initial render from coordinator.getState(); extension subscribes to
    // coordinator changes before start().
    this.render()
  }

  /** Public render triggered by state/prefs/settings/recordOpened/focus. */
  render(): void {
    this.paint(true)
  }

  private paint(allowReveal: boolean): void {
    if (this.disposed) return
    const state = this.coordinator.getState()
    const rawLastSessionID: unknown = this.workspaceState.get(LAST_SESSION_KEY)
    const lastSessionID =
      typeof rawLastSessionID === "string" && rawLastSessionID.length > 0
        ? rawLastSessionID
        : undefined

    const view = buildTreeView({
      snapshot: state.snapshot,
      status: state.status,
      lastSessionID,
      prefs: this.prefs,
      pins: this.pins.read(),
      transient: this.transient,
      now: this.now(),
      errorMessage: state.errorMessage,
    })
    this.currentView = view
    // Reconciled transient state is memory-only; store and feed back next render.
    this.transient = view.transient

    const previous = this.nodes
    const nextNodes = new Map<string, TreeNode>()
    const buildNode = (row: TreeRow, parent: TreeNode | undefined): TreeNode => {
      const existing = previous.get(row.id)
      const node: TreeNode = existing ?? {
        id: row.id,
        row,
        parent,
        children: [],
      }
      node.row = row
      node.parent = parent
      node.children = []
      nextNodes.set(node.id, node)
      if (row.kind === "project" || row.kind === "section") {
        node.children = row.children.map((child) => buildNode(child, node))
      }
      return node
    }
    const roots = view.rows.map((row) => buildNode(row, undefined))
    this.nodes = nextNodes
    this.rootNodes = roots

    this.treeView.message =
      view.message === undefined ? undefined : localizeMessage(view.message)
    this.emitter.fire(undefined)

    if (allowReveal) {
      this.updateReveal(view)
    }
  }

  async toggleShowAll(): Promise<void> {
    if (this.disposed) return
    this.prefs = toggleShowAllPrefs(this.prefs)
    this.render()
    await this.persistPrefs()
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    const row = element.row
    let collapsibleState = vscode.TreeItemCollapsibleState.None
    if (row.kind === "section") {
      collapsibleState = vscode.TreeItemCollapsibleState.Expanded
    } else if (row.kind === "project") {
      collapsibleState = row.expanded
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed
    }

    const item = new vscode.TreeItem(localizeTreeLabel(row.label), collapsibleState)
    item.id = element.id
    if (row.description !== undefined) {
      item.description = localizeDescription(row.description)
    }
    item.tooltip = localizeTooltip(row.tooltip)
    item.iconPath = iconFor(row.icon)
    if (
      row.kind === "project" ||
      row.kind === "session" ||
      row.kind === "section" ||
      row.kind === "stalePin"
    ) {
      item.contextValue = row.contextValue
    }

    // Project rows deliberately rely on native disclosure and never get a command.
    if (row.kind !== "project") {
      const command = commandFor(row.action, row.label)
      if (command !== undefined) item.command = command
    }
    return item
  }

  getChildren(element?: TreeNode): TreeNode[] {
    if (this.disposed) return []
    if (element === undefined) return this.rootNodes
    if (this.nodes.get(element.id) !== element) return []
    return element.children
  }

  getParent(element: TreeNode): TreeNode | undefined {
    if (this.disposed) return undefined
    if (!element || this.nodes.get(element.id) !== element) return undefined
    const parent = element.parent
    if (!parent || this.nodes.get(parent.id) !== parent) return undefined
    return parent
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    clearInterval(this.timer)
    for (const disposable of this.disposables.splice(0)) {
      try {
        disposable.dispose()
      } catch {
        // ignore dispose errors
      }
    }
    try {
      this.treeView.dispose()
    } catch {
      // ignore dispose errors
    }
    this.emitter.dispose()
    this.nodes = new Map()
    this.rootNodes = []
    this.currentView = undefined
    this.pendingRevealKey = undefined
  }

  private notifyFocus(): void {
    try {
      void Promise.resolve(this.coordinator.notifyFocus()).catch(() => undefined)
    } catch {
      // Best-effort focus reconciliation.
    }
  }

  private persistPrefs(): Promise<void> {
    try {
      return Promise.resolve(
        this.globalState.update(PREFS_STORAGE_KEY, serializePrefs(this.prefs)),
      ).then(
        () => undefined,
        () => undefined,
      )
    } catch {
      return Promise.resolve()
    }
  }

  private handleExpansion(element: TreeNode, newExpanded: boolean): void {
    if (this.disposed) return
    const node = this.nodes.get(element.id)
    if (!node || node !== element) return
    const row = node.row
    if (row.kind !== "project") return

    // New state from the event vs already-rendered state. Programmatic reveal
    // expansion events therefore no-op because the row is already expanded.
    if (row.expanded === newExpanded) return

    const view = this.currentView
    const targetKey = view?.targetKey
    const result = setProjectExpansion({
      prefs: this.prefs,
      key: row.projectKey,
      expanded: newExpanded,
      targetKey,
      collapsedKey: view?.transient.collapsedKey,
    })
    this.prefs = result.prefs
    this.transient = makeTransient(targetKey, result.collapsedKey)
    this.render()
    void this.persistPrefs()
  }

  /**
   * Reveal `targetKey` (current project or auto-expanded top project) once per
   * target change on a real render. Minute ticks never reveal. If the view is
   * hidden or reveal rejects, keep the pending key so visibility/focus or the
   * next state render can retry; a user collapse cancels the pending reveal.
   */
  private updateReveal(view: TreeView): void {
    const target = view.targetKey
    if (target !== this.lastRevealTargetKey) {
      this.lastRevealTargetKey = target
      this.pendingRevealKey =
        target !== undefined && view.transient.collapsedKey !== target
          ? target
          : undefined
    }

    const pending = this.pendingRevealKey
    if (pending === undefined) return
    if (pending !== target) {
      this.pendingRevealKey = undefined
      return
    }
    if (view.transient.collapsedKey === target) {
      this.pendingRevealKey = undefined
      return
    }
    if (this.treeView.visible === false) return

    const node = this.nodes.get(`project:${target}`)
    if (!node || node.row.kind !== "project") return

    const clearPending = (): void => {
      if (!this.disposed && this.pendingRevealKey === target) {
        this.pendingRevealKey = undefined
      }
    }
    const retryLater = (): void => {
      if (this.disposed) return
      if (this.lastRevealTargetKey !== target) return
      // Keep pendingRevealKey === target so a later real render/visibility/focus retries.
      this.pendingRevealKey = target
    }
    try {
      void Promise.resolve(
        this.treeView.reveal(node, { expand: true, focus: false, select: false }),
      ).then(clearPending, retryLater)
    } catch {
      retryLater()
    }
  }
}
