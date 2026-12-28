/**
 * Thin localization helpers over VS Code's l10n runtime.
 *
 * Manifest strings are localized by package.nls*.json; runtime strings use
 * l10n/bundle.l10n*.json (enabled by package.json `"l10n": "./l10n"`).
 * Only known static keys/templates are passed to l10n; dynamic user data
 * (titles, paths) is returned unchanged so no missing-key warnings leak.
 */
import * as vscode from "vscode"

function formatArgs(template: string, args: unknown[]): string {
  return args.reduce<string>(
    (text, arg, index) => text.split(`{${index}}`).join(String(arg)),
    template,
  )
}

/** Translate a known static message/template with optional `{0}` args. */
export function t(message: string, ...args: unknown[]): string {
  let translated = message
  try {
    const l10n = vscode.l10n
    if (l10n && typeof l10n.t === "function") {
      translated = l10n.t(message, ...args.map((arg) => String(arg)))
    }
  } catch {
    translated = message
  }
  if (translated === message && args.length > 0) {
    return formatArgs(message, args)
  }
  return args.length > 0 ? formatArgs(translated, args) : translated
}

type MessageRule = {
  pattern: RegExp
  render: (match: RegExpMatchArray) => string
}

const STATIC_MESSAGES = new Set([
  "Loading sessions…",
  "Starting OpenCode service…",
])

const MESSAGE_RULES: MessageRule[] = [
  {
    pattern: /^OpenCode: invalid target path \(invalid: (.+)\)\.$/,
    render: (match) => t("OpenCode: invalid target path (invalid: {0}).", match[1]),
  },
  {
    pattern: /^OpenCode: target WSL distribution is unavailable \(distro-unavailable: (.+)\)\.$/,
    render: (match) =>
      t("OpenCode: target WSL distribution is unavailable (distro-unavailable: {0}).", match[1]),
  },
  {
    pattern: /^OpenCode: could not open target directory \(failed:([^)]+)\)\.$/,
    render: (match) => t("OpenCode: could not open target directory (failed:{0}).", match[1]),
  },
  {
    pattern: /^OpenCode: pending directory open blocked \((untrusted|virtual-workspace)\)\.$/,
    render: (match) => t("OpenCode: pending directory open blocked ({0}).", match[1]),
  },
  {
    pattern: /^OpenCode: pending OpenCode terminal blocked \((untrusted|virtual-workspace)\)\.$/,
    render: (match) =>
      t("OpenCode: pending OpenCode terminal blocked ({0}).", match[1]),
  },
  {
    pattern: /^OpenCode: invalid launch configuration \((.+)\)\.$/,
    render: (match) => t("OpenCode: invalid launch configuration ({0}).", match[1]),
  },
]

/** Localize a known OpenCode notification text; unknown text is returned as-is. */
export function localizeMessage(message: string): string {
  for (const rule of MESSAGE_RULES) {
    const match = message.match(rule.pattern)
    if (match) return rule.render(match)
  }
  if (STATIC_MESSAGES.has(message)) return t(message)
  if (message.startsWith("OpenCode:")) return t(message)
  return message
}

/** Localize pure tree row labels emitted by the presenter. */
export function localizeTreeLabel(label: string): string {
  if (
    label === "No recent sessions" ||
    label === "OpenCode unavailable · Retry" ||
    label === "Offline — showing last loaded sessions · Retry" ||
    label === "Session list truncated" ||
    label === "No Windows projects" ||
    label === "No WSL projects" ||
    label === "Windows" ||
    label === "WSL" ||
    label === "Stale pinned project" ||
    label === "Stale pinned session"
  ) {
    return t(label)
  }
  let match = /^… (\d+) more$/.exec(label)
  if (match) return t("… {0} more", match[1])
  match = /^Show all (\d+) projects$/.exec(label)
  if (match) return t("Show all {0} projects", match[1])
  match = /^Show recent (\d+)$/.exec(label)
  if (match) return t("Show recent {0}", match[1])
  return label
}

/** Localize the trailing `Pinned` marker in row descriptions. */
export function localizeDescription(description: string): string {
  return description
    .split(" · ")
    .map((segment) => (segment === "Pinned" ? t("Pinned") : segment))
    .join(" · ")
}

/** Localize tooltip lines produced by the presenter without touching data. */
export function localizeTooltip(tooltip: string): string {
  return tooltip
    .split("\n")
    .map((line) => {
      if (
        line === "No OpenCode sessions found in the loaded projects." ||
        line === "Only the most recent sessions were loaded; some older projects may be missing." ||
        line === "Showing the last loaded sessions." ||
        line === "Status: Running" ||
        line === "Status: Idle" ||
        line === "Pinned" ||
        line === "Windows projects" ||
        line === "WSL projects" ||
        line === "No Windows projects" ||
        line === "No WSL projects" ||
        line === "Click to open in a new terminal"
      ) {
        return t(line)
      }
      if (line.startsWith("Project: ")) {
        return t("Project: {0}", line.slice("Project: ".length))
      }
      let match = /^Stale pinned project: (.+)$/.exec(line)
      if (match) return t("Stale pinned project: {0}", match[1])
      match = /^Stale pinned session: (.+)$/.exec(line)
      if (match) return t("Stale pinned session: {0}", match[1])
      match = /^Show only the (\d+) most recent projects$/.exec(line)
      if (match) return t("Show only the {0} most recent projects", match[1])
      match = /^Show all (\d+) projects with sessions$/.exec(line)
      if (match) return t("Show all {0} projects with sessions", match[1])
      match = /^Show all sessions in (.+)$/.exec(line)
      if (match) return t("Show all sessions in {0}", match[1])
      return line
    })
    .join("\n")
}
