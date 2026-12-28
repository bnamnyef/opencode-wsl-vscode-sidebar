/**
 * Thin QuickPick adapters over presenter QuickPick rows. These functions only
 * return a typed selection; launching stays in commands.ts.
 */
import * as vscode from "vscode"
import type { Snapshot } from "../core/contract.ts"
import type { Pins } from "../core/pins.ts"
import {
  buildGlobalPickerRows,
  buildProjectPickerRows,
  type QuickPickIconKind,
  type QuickPickRow,
} from "../core/presenter.ts"
import { t } from "./l10n.ts"

export type SessionQuickPickItem = vscode.QuickPickItem & {
  row: QuickPickRow
}

export type PickerSelection =
  | { kind: "selected"; row: QuickPickRow }
  | { kind: "cancelled" }
  | { kind: "unavailable" }

function quickPickIcon(kind: QuickPickIconKind): vscode.ThemeIcon {
  if (kind === "sessionRunning") {
    return new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("charts.green"))
  }
  return new vscode.ThemeIcon(
    "circle-outline",
    new vscode.ThemeColor("descriptionForeground"),
  )
}

function localizeDescription(description: string): string {
  return description
    .split(" · ")
    .map((segment) => {
      if (segment === "Running") return t("Running")
      if (segment === "Pinned") return t("Pinned")
      return segment
    })
    .join(" · ")
}

export function toQuickPickItems(rows: readonly QuickPickRow[]): SessionQuickPickItem[] {
  return rows.map((row) => ({
    label: row.label,
    description: localizeDescription(row.description),
    detail: row.detail,
    iconPath: quickPickIcon(row.icon),
    row,
  }))
}

async function showPicker(
  rows: readonly QuickPickRow[],
  placeHolder: string,
): Promise<PickerSelection> {
  if (rows.length === 0) return { kind: "unavailable" }
  const picked = await vscode.window.showQuickPick(toQuickPickItems(rows), {
    placeHolder,
    matchOnDescription: true,
    matchOnDetail: true,
  })
  if (!picked) return { kind: "cancelled" }
  return { kind: "selected", row: picked.row }
}

/** Show the global session QuickPick; returns the selection only. */
export async function pickGlobalSession(
  snapshot: Snapshot | undefined,
  now: number,
  pins?: Pins,
): Promise<PickerSelection> {
  if (!snapshot) return { kind: "unavailable" }
  const rows = buildGlobalPickerRows({ snapshot, now, pins })
  return showPicker(rows, t("Select an OpenCode session"))
}

/** Show the QuickPick for every session in one canonical project; returns the selection only. */
export async function pickProjectSession(
  snapshot: Snapshot | undefined,
  projectKey: string,
  now: number,
  pins?: Pins,
): Promise<PickerSelection> {
  if (!snapshot) return { kind: "unavailable" }
  const rows = buildProjectPickerRows({ snapshot, projectKey, now, pins })
  const projectName = rows[0]?.projectName
  const placeHolder = projectName
    ? t("Select a session in {0}", projectName)
    : t("Select a session in this project")
  return showPicker(rows, placeHolder)
}
