/**
 * Pure directory action decisions and pending-record lifecycle.
 *
 * No VS Code imports. VS Code effects are injected through `DirectoryActionPorts`
 * so every branch (trust/virtual guard, Windows/WSL classification, distro
 * resolution, tilde expansion, remote terminal/openFolder split, pending TTL)
 * is directly testable with fake ports. Warnings carry fixed safe categories
 * and never include stderr, secrets, or raw service data.
 */
import {
  buildRemoteUriParts,
  classifyTargetPath,
  hasUnsafeChars,
  normalizeDistroName,
  parseTildeExpandOutput,
  remoteAuthorityForDistro,
  type RemoteUriParts,
} from "./paths.ts"

export const PENDING_DIRECTORY_OPEN_KEY = "opencodeProjects.pendingDirectoryOpen"
export const PENDING_DIRECTORY_OPEN_TTL_MS = 30_000
export const PENDING_DIRECTORY_OPEN_VERSION = 1
export const DIRECTORY_TERMINAL_NAME = "OpenCode · Directory"

export type DirectoryActionMode = "current-window" | "new-window"

export type DirectoryUri =
  | { scheme: "file"; path: string }
  | RemoteUriParts

export type OpenFolderOptions = {
  forceNewWindow?: boolean
  forceReuseWindow?: boolean
}

export type WslDistroEntry = {
  name: string
  isDefault?: boolean
}

export type CurrentRemoteFolder = {
  authority: string
  path: string
}

export type PendingDirectoryOpen = {
  version: 1
  authority: string
  path: string
  createdAt: number
}

export type DirectoryActionPorts = {
  isTrusted(): boolean
  isVirtualWorkspace(): boolean
  hasRemoteWsl(): boolean
  /** Current window remote authority (for example `wsl+Ubuntu`) when connected to WSL. */
  currentWslAuthority(): string | undefined
  getConfiguredDistro(): string | undefined
  listDistros(): Promise<readonly WslDistroEntry[]> | readonly WslDistroEntry[]
  expandTilde(path: string, distro: string): Promise<string | undefined> | string | undefined
  createTerminal(options: { cwd: DirectoryUri; name: string }): Promise<void> | void
  openFolder(
    uri: DirectoryUri,
    options: OpenFolderOptions,
  ): Promise<boolean | void> | boolean | void
  readPending(): unknown
  writePending(record: PendingDirectoryOpen): Promise<void> | void
  clearPending(): Promise<void> | void
  currentRemoteFolders():
    | Promise<readonly CurrentRemoteFolder[]>
    | readonly CurrentRemoteFolder[]
  now(): number
  warn(message: string): void
}

export type OpenDirectoryTargetInput = {
  target: unknown
  mode: DirectoryActionMode
}

export type OpenedDirectoryTargetResult = {
  kind: "opened"
  platform: "windows" | "wsl"
  mode: DirectoryActionMode
  path: string
  distro?: string
  authority?: string
  uri?: RemoteUriParts
}

export type ConnectedPendingDirectoryTargetResult = {
  kind: "connected-pending"
  platform: "wsl"
  mode: "current-window"
  path: string
  distro: string
  authority: string
  record: PendingDirectoryOpen
  uri: RemoteUriParts
}

export type FailedDirectoryActionCategory =
  | "terminal"
  | "open-folder"
  | "pending"
  | "unknown"

export type OpenDirectoryTargetResult =
  | OpenedDirectoryTargetResult
  | ConnectedPendingDirectoryTargetResult
  | { kind: "invalid"; reason: string }
  | { kind: "untrusted" }
  | { kind: "virtual-workspace" }
  | { kind: "remote-wsl-missing" }
  | { kind: "distro-unavailable"; reason: string }
  | { kind: "tilde-failed" }
  | { kind: "failed"; category: FailedDirectoryActionCategory }

export type ResolveTargetDistroResult =
  | { kind: "resolved"; distro: string }
  | {
      kind: "unavailable"
      reason:
        | "empty-list"
        | "configured-invalid"
        | "configured-missing"
        | "no-default"
        | "ambiguous-default"
    }

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * Resolve the action target directory for a project or session row.
 * Project rows use canonical P; session rows use non-empty string
 * `location.directory` D verbatim (even when invalid), and fall back to P only
 * when D is missing, non-string, or the empty string.
 */
export function resolveDirectoryTarget(input: unknown): string | undefined {
  const row = asRecord(input)
  if (!row) return undefined
  const projectKey =
    typeof row.projectKey === "string" && row.projectKey.length > 0
      ? row.projectKey
      : undefined
  if (row.kind === "project") return projectKey
  if (row.kind === "session") {
    const location = asRecord(row.location)
    const directory = location?.directory
    if (typeof directory === "string" && directory.length > 0) return directory
    return projectKey
  }
  return undefined
}

function normalizeDistroEntries(distros: unknown): WslDistroEntry[] {
  if (!Array.isArray(distros)) return []
  const entries: WslDistroEntry[] = []
  for (const item of distros) {
    if (typeof item === "string") {
      const name = normalizeDistroName(item)
      if (name !== undefined) entries.push({ name, isDefault: false })
      continue
    }
    const record = asRecord(item)
    if (!record) continue
    const name = normalizeDistroName(record.name)
    if (name === undefined) continue
    entries.push({
      name,
      isDefault: record.isDefault === true || record.default === true,
    })
  }
  return entries
}

/**
 * Resolve the target WSL distro.
 *
 * A non-empty configured value is preferred but must be safe and present in
 * the read-only list. Otherwise the single default `*` entry (or the only
 * installed distro) is selected; empty lists, multiple distros without a
 * default, missing configured names, and invalid configured names are
 * unavailable.
 */
export function resolveTargetDistro(
  configured: unknown,
  distros: readonly WslDistroEntry[],
): ResolveTargetDistroResult {
  const entries = normalizeDistroEntries(distros)
  if (configured !== undefined && configured !== null) {
    if (typeof configured !== "string") {
      return { kind: "unavailable", reason: "configured-invalid" }
    }
    if (hasUnsafeChars(configured)) {
      return { kind: "unavailable", reason: "configured-invalid" }
    }
    const trimmed = configured.trim()
    if (trimmed.length > 0) {
      if (normalizeDistroName(trimmed) === undefined) {
        return { kind: "unavailable", reason: "configured-invalid" }
      }
      const exact = entries.find((entry) => entry.name === trimmed)
      if (exact) return { kind: "resolved", distro: exact.name }
      const folded = trimmed.toLowerCase()
      const insensitive = entries.find((entry) => entry.name.toLowerCase() === folded)
      if (insensitive) return { kind: "resolved", distro: insensitive.name }
      return { kind: "unavailable", reason: "configured-missing" }
    }
  }

  if (entries.length === 0) return { kind: "unavailable", reason: "empty-list" }
  const defaults = entries.filter((entry) => entry.isDefault === true)
  if (defaults.length > 1) {
    return { kind: "unavailable", reason: "ambiguous-default" }
  }
  if (defaults.length === 1) {
    return { kind: "resolved", distro: defaults[0].name }
  }
  const uniqueNames = [...new Set(entries.map((entry) => entry.name))]
  if (uniqueNames.length === 1) {
    return { kind: "resolved", distro: uniqueNames[0] }
  }
  return { kind: "unavailable", reason: "no-default" }
}

/**
 * Decode `wsl.exe --list --verbose` output. Supports UTF-16LE with optional
 * BOM, UTF-16LE detected by NUL bytes, and UTF-8 fallback. BOMs and NULs are
 * stripped so localized headers and names parse cleanly.
 */
export function decodeWslListOutput(raw: Buffer | Uint8Array | string): string {
  if (typeof raw === "string") {
    return raw.replace(/^\ufeff/, "").replace(/\u0000/g, "")
  }
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
  let text: string
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    text = buffer.subarray(2).toString("utf16le")
  } else if (buffer.length > 0 && buffer.length % 2 === 0 && buffer.includes(0)) {
    text = buffer.toString("utf16le")
  } else {
    text = buffer.toString("utf8")
  }
  return text.replace(/^\ufeff/, "").replace(/\u0000/g, "")
}

/**
 * Parse read-only distro list rows. Rows are identified by the trailing
 * state + numeric version columns, so localized/header lines are ignored
 * regardless of their position. Names keep spaces/Unicode; duplicates keep
 * the first entry and unsafe names are skipped.
 */
export function parseWslDistroList(raw: Buffer | Uint8Array | string): WslDistroEntry[] {
  const text = decodeWslListOutput(raw)
  const entries: WslDistroEntry[] = []
  const seen = new Set<string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const match = line.match(/^(\*)?\s*(.+?)\s+\S+\s+\d+$/)
    if (!match) continue
    const isDefault = match[1] === "*"
    const name = match[2].trim()
    if (name.length === 0 || hasUnsafeChars(name) || /[\/\\]/.test(name)) continue
    if (seen.has(name)) continue
    seen.add(name)
    entries.push({ name, isDefault })
  }
  return entries
}

/** Safe warning message for every non-opened directory action result. */
export function directoryTargetWarning(result: OpenDirectoryTargetResult): string | undefined {
  switch (result.kind) {
    case "opened":
    case "connected-pending":
      return undefined
    case "invalid":
      return `OpenCode: invalid target path (invalid: ${result.reason}).`
    case "untrusted":
      return "OpenCode: workspace is not trusted; open actions are disabled (untrusted)."
    case "virtual-workspace":
      return "OpenCode: virtual workspaces are not supported; open actions are disabled (virtual-workspace)."
    case "remote-wsl-missing":
      return "OpenCode: Remote-WSL extension (ms-vscode-remote.remote-wsl) is not installed (remote-wsl-missing)."
    case "distro-unavailable":
      return `OpenCode: target WSL distribution is unavailable (distro-unavailable: ${result.reason}).`
    case "tilde-failed":
      return "OpenCode: could not expand ~ inside the target WSL distribution (tilde-failed)."
    case "failed":
      return `OpenCode: could not open target directory (failed:${result.category}).`
  }
}

function warnFor(result: OpenDirectoryTargetResult, ports: DirectoryActionPorts): void {
  const message = directoryTargetWarning(result)
  if (message === undefined) return
  try {
    ports.warn(message)
  } catch {
    // Warnings are best-effort and must not change the typed result.
  }
}

function finish(
  result: OpenDirectoryTargetResult,
  ports: DirectoryActionPorts,
): OpenDirectoryTargetResult {
  warnFor(result, ports)
  return result
}

async function safeClearPending(ports: DirectoryActionPorts): Promise<void> {
  try {
    await ports.clearPending()
  } catch {
    // Pending cleanup is best-effort; failures must not escape.
  }
}

function authorityKey(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  const at = trimmed.indexOf("@")
  const withoutHost = at >= 0 ? trimmed.slice(0, at) : trimmed
  return withoutHost.toLowerCase()
}

/**
 * Execute a directory open action through injected ports.
 *
 * Guard order: trust -> virtual -> input/classification. Windows targets never
 * touch WSL/Remote-WSL or pending. WSL targets resolve a distro from a
 * read-only list, require Remote-WSL, expand `~` in the target distro, then
 * either open a remote terminal (already connected to the same distro), open a
 * reused window plus single pending record, or open a new window.
 */
export async function openDirectoryTarget(
  input: OpenDirectoryTargetInput,
  ports: DirectoryActionPorts,
): Promise<OpenDirectoryTargetResult> {
  let trusted = false
  try {
    trusted = ports.isTrusted() === true
  } catch {
    trusted = false
  }
  if (!trusted) return finish({ kind: "untrusted" }, ports)

  let virtual = true
  try {
    virtual = ports.isVirtualWorkspace() !== false
  } catch {
    virtual = true
  }
  if (virtual) return finish({ kind: "virtual-workspace" }, ports)

  const mode = input?.mode
  if (mode !== "current-window" && mode !== "new-window") {
    return finish({ kind: "invalid", reason: "invalid-mode" }, ports)
  }

  const classified = classifyTargetPath(input?.target)
  if (classified.kind === "invalid") {
    return finish({ kind: "invalid", reason: classified.reason }, ports)
  }

  if (classified.kind === "windows") {
    if (mode === "current-window") {
      try {
        await ports.createTerminal({
          cwd: { scheme: "file", path: classified.path },
          name: DIRECTORY_TERMINAL_NAME,
        })
      } catch {
        return finish({ kind: "failed", category: "terminal" }, ports)
      }
      return {
        kind: "opened",
        platform: "windows",
        mode,
        path: classified.path,
      }
    }
    try {
      const opened = await ports.openFolder(
        { scheme: "file", path: classified.path },
        { forceNewWindow: true },
      )
      if (opened === false) {
        return finish({ kind: "failed", category: "open-folder" }, ports)
      }
    } catch {
      return finish({ kind: "failed", category: "open-folder" }, ports)
    }
    return {
      kind: "opened",
      platform: "windows",
      mode,
      path: classified.path,
    }
  }

  // WSL target: check Remote-WSL before running any read-only wsl.exe call.
  let hasRemote = false
  try {
    hasRemote = ports.hasRemoteWsl() === true
  } catch {
    hasRemote = false
  }
  if (!hasRemote) return finish({ kind: "remote-wsl-missing" }, ports)

  let distros: readonly WslDistroEntry[]
  try {
    const listed = await ports.listDistros()
    distros = Array.isArray(listed) ? listed : []
  } catch {
    return finish({ kind: "distro-unavailable", reason: "list-error" }, ports)
  }
  let configured: unknown
  try {
    configured = ports.getConfiguredDistro()
  } catch {
    configured = undefined
  }
  const resolved = resolveTargetDistro(configured, distros)
  if (resolved.kind !== "resolved") {
    return finish({ kind: "distro-unavailable", reason: resolved.reason }, ports)
  }
  const distro = resolved.distro
  const authority = remoteAuthorityForDistro(distro)
  if (authority === undefined) {
    return finish({ kind: "distro-unavailable", reason: "configured-invalid" }, ports)
  }

  let targetPath = classified.path
  if (classified.needsTildeExpansion) {
    let expandedRaw: unknown
    try {
      expandedRaw = await ports.expandTilde(targetPath, distro)
    } catch {
      expandedRaw = undefined
    }
    const expanded = parseTildeExpandOutput(expandedRaw)
    if (expanded === undefined) return finish({ kind: "tilde-failed" }, ports)
    targetPath = expanded
  }

  const uri = buildRemoteUriParts(distro, targetPath)
  if (!uri) return finish({ kind: "invalid", reason: "invalid-remote-uri" }, ports)

  if (mode === "new-window") {
    try {
      const opened = await ports.openFolder(uri, { forceNewWindow: true })
      if (opened === false) {
        await safeClearPending(ports)
        return finish({ kind: "failed", category: "open-folder" }, ports)
      }
    } catch {
      await safeClearPending(ports)
      return finish({ kind: "failed", category: "open-folder" }, ports)
    }
    return {
      kind: "opened",
      platform: "wsl",
      mode,
      path: targetPath,
      distro,
      authority,
      uri,
    }
  }

  let currentAuthority: string | undefined
  try {
    currentAuthority = ports.currentWslAuthority()
  } catch {
    currentAuthority = undefined
  }
  if (authorityKey(currentAuthority) === authorityKey(authority)) {
    try {
      await ports.createTerminal({ cwd: uri, name: DIRECTORY_TERMINAL_NAME })
    } catch {
      await safeClearPending(ports)
      return finish({ kind: "failed", category: "terminal" }, ports)
    }
    return {
      kind: "opened",
      platform: "wsl",
      mode,
      path: targetPath,
      distro,
      authority,
      uri,
    }
  }

  try {
    const opened = await ports.openFolder(uri, { forceReuseWindow: true })
    if (opened === false) {
      await safeClearPending(ports)
      return finish({ kind: "failed", category: "open-folder" }, ports)
    }
  } catch {
    await safeClearPending(ports)
    return finish({ kind: "failed", category: "open-folder" }, ports)
  }

  let now: unknown
  try {
    now = ports.now()
  } catch {
    await safeClearPending(ports)
    return finish({ kind: "failed", category: "pending" }, ports)
  }
  if (typeof now !== "number" || !Number.isFinite(now) || now < 0) {
    await safeClearPending(ports)
    return finish({ kind: "failed", category: "pending" }, ports)
  }
  const createdAt = now
  const record: PendingDirectoryOpen = {
    version: PENDING_DIRECTORY_OPEN_VERSION,
    authority,
    path: targetPath,
    createdAt,
  }
  try {
    await ports.writePending(record)
  } catch {
    await safeClearPending(ports)
    return finish({ kind: "failed", category: "pending" }, ports)
  }
  return {
    kind: "connected-pending",
    platform: "wsl",
    mode: "current-window",
    path: targetPath,
    distro,
    authority,
    record,
    uri,
  }
}

/**
 * Validate a raw pending record from storage. Invalid versions, authority or
 * path shapes, missing fields, and non-finite/negative timestamps are rejected
 * without throwing.
 */
export function parsePendingDirectoryOpen(raw: unknown): PendingDirectoryOpen | undefined {
  const record = asRecord(raw)
  if (!record) return undefined
  if (record.version !== PENDING_DIRECTORY_OPEN_VERSION) return undefined
  const authority = record.authority
  if (
    typeof authority !== "string" ||
    !authority.startsWith("wsl+") ||
    remoteAuthorityForDistro(authority.slice(4)) !== authority
  ) {
    return undefined
  }
  const path = record.path
  if (typeof path !== "string" || parseTildeExpandOutput(path) !== path) {
    return undefined
  }
  const createdAt = record.createdAt
  if (
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt) ||
    createdAt < 0
  ) {
    return undefined
  }
  return {
    version: PENDING_DIRECTORY_OPEN_VERSION,
    authority,
    path,
    createdAt,
  }
}

/** Fresh when age is in [0, TTL); negative age and age >= TTL are expired. */
export function isPendingDirectoryOpenFresh(
  record: PendingDirectoryOpen,
  now: number,
  ttlMs: number = PENDING_DIRECTORY_OPEN_TTL_MS,
): boolean {
  if (!record || typeof now !== "number" || !Number.isFinite(now)) return false
  const age = now - record.createdAt
  return (
    Number.isFinite(age) &&
    age >= 0 &&
    typeof ttlMs === "number" &&
    Number.isFinite(ttlMs) &&
    ttlMs > 0 &&
    age < ttlMs
  )
}

/** Exact authority and path match within the fresh TTL window. */
export function pendingDirectoryOpenMatches(
  record: unknown,
  authority: unknown,
  path: unknown,
  now: number,
): boolean {
  const parsed = parsePendingDirectoryOpen(record)
  if (!parsed) return false
  if (typeof authority !== "string" || typeof path !== "string") return false
  if (parsed.authority !== authority || parsed.path !== path) return false
  return isPendingDirectoryOpenFresh(parsed, now)
}

export type ConsumePendingDirectoryOpenPorts = {
  currentRemoteFolders():
    | Promise<readonly CurrentRemoteFolder[]>
    | readonly CurrentRemoteFolder[]
  openRemoteTerminal(target: { authority: string; path: string }): Promise<void> | void
  clearPending(): Promise<void> | void
  now(): number
  isTrusted?(): boolean
  isVirtualWorkspace?(): boolean
  warn?(message: string): void
}

export type ConsumePendingDirectoryOpenResult =
  | { kind: "ignored" }
  | { kind: "opened"; authority: string; path: string }
  | {
      kind: "cleared"
      reason: "invalid" | "expired" | "mismatch" | "failed" | "untrusted" | "virtual-workspace"
    }

/**
 * Consume a pending record on activation. Same authority and exact path within
 * 30000 ms opens the remote terminal then clears; invalid, expired, mismatched,
 * and failed opens clear without opening.
 */
export async function consumePendingDirectoryOpen(
  raw: unknown,
  ports: ConsumePendingDirectoryOpenPorts,
): Promise<ConsumePendingDirectoryOpenResult> {
  if (raw === undefined || raw === null) return { kind: "ignored" }

  const clear = async (): Promise<void> => {
    try {
      await ports.clearPending()
    } catch {
      // Clearing is best-effort.
    }
  }
  const safeWarn = (message: string): void => {
    try {
      ports.warn?.(message)
    } catch {
      // Warnings are best-effort and must not change the typed result.
    }
  }

  const record = parsePendingDirectoryOpen(raw)
  if (!record) {
    await clear()
    return { kind: "cleared", reason: "invalid" }
  }

  let now = Number.NaN
  try {
    now = ports.now()
  } catch {
    now = Number.NaN
  }
  if (!isPendingDirectoryOpenFresh(record, now)) {
    await clear()
    return { kind: "cleared", reason: "expired" }
  }

  let folders: readonly CurrentRemoteFolder[] = []
  try {
    const listed = await ports.currentRemoteFolders()
    folders = Array.isArray(listed) ? listed : []
  } catch {
    folders = []
  }
  const matches = folders.some(
    (folder) =>
      asRecord(folder) !== undefined &&
      folder.authority === record.authority &&
      folder.path === record.path,
  )
  if (!matches) {
    await clear()
    return { kind: "cleared", reason: "mismatch" }
  }

  let blocked: "untrusted" | "virtual-workspace" | undefined
  if (ports.isTrusted) {
    let trusted = false
    try {
      trusted = ports.isTrusted() === true
    } catch {
      trusted = false
    }
    if (!trusted) blocked = "untrusted"
  }
  if (blocked === undefined && ports.isVirtualWorkspace) {
    let virtual = true
    try {
      virtual = ports.isVirtualWorkspace() !== false
    } catch {
      virtual = true
    }
    if (virtual) blocked = "virtual-workspace"
  }
  if (blocked !== undefined) {
    safeWarn(`OpenCode: pending directory open blocked (${blocked}).`)
    await clear()
    return { kind: "cleared", reason: blocked }
  }

  try {
    await ports.openRemoteTerminal({ authority: record.authority, path: record.path })
  } catch {
    safeWarn("OpenCode: could not open the pending WSL directory in a terminal (failed).")
    await clear()
    return { kind: "cleared", reason: "failed" }
  }

  await clear()
  return { kind: "opened", authority: record.authority, path: record.path }
}

export type ExtractedDirectoryActionArgument =
  | {
      kind: "valid"
      targetDirectory: string
      sessionID?: string
      projectKey?: string
      rowKind?: "project" | "session"
    }
  | { kind: "invalid"; reason: "missing" | "type" | "empty" }

/**
 * Extract and type-check command arguments from a TreeNode (`{ row }`), a row
 * object, or a direct string target. Empty/non-string fields or a missing
 * targetDirectory are rejected so the command can warn without acting.
 */
export function extractDirectoryActionArgument(
  arg: unknown,
): ExtractedDirectoryActionArgument {
  let value = arg
  const outer = asRecord(value)
  if (outer && Object.prototype.hasOwnProperty.call(outer, "row")) {
    value = outer.row
  }
  if (typeof value === "string") {
    if (value.length === 0) return { kind: "invalid", reason: "empty" }
    return { kind: "valid", targetDirectory: value }
  }
  const row = asRecord(value)
  if (!row) return { kind: "invalid", reason: "type" }

  const targetDirectory = row.targetDirectory
  if (targetDirectory === undefined || targetDirectory === null) {
    return { kind: "invalid", reason: "missing" }
  }
  if (typeof targetDirectory !== "string") {
    return { kind: "invalid", reason: "type" }
  }
  if (targetDirectory.length === 0) {
    return { kind: "invalid", reason: "empty" }
  }

  let sessionID: string | undefined
  if (row.sessionID !== undefined && row.sessionID !== null) {
    if (typeof row.sessionID !== "string") return { kind: "invalid", reason: "type" }
    if (row.sessionID.length === 0) return { kind: "invalid", reason: "empty" }
    sessionID = row.sessionID
  }
  let projectKey: string | undefined
  if (row.projectKey !== undefined && row.projectKey !== null) {
    if (typeof row.projectKey !== "string") return { kind: "invalid", reason: "type" }
    if (row.projectKey.length === 0) return { kind: "invalid", reason: "empty" }
    projectKey = row.projectKey
  }

  const result: ExtractedDirectoryActionArgument = {
    kind: "valid",
    targetDirectory,
  }
  if (sessionID !== undefined) result.sessionID = sessionID
  if (projectKey !== undefined) result.projectKey = projectKey
  if (row.kind === "project" || row.kind === "session") result.rowKind = row.kind
  return result
}
