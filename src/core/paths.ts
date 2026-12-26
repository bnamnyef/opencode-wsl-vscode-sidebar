/**
 * Pure target path classification and WSL remote target helpers.
 *
 * No VS Code imports. The classifier is the single authority for deciding
 * whether a project/session target directory is a Windows path, a WSL path,
 * or invalid. Tilde expansion uses a static script constant with the path
 * passed as a positional argument; paths are never interpolated into script
 * text.
 */

export type WindowsTargetPath = {
  kind: "windows"
  path: string
}

export type WslTargetPath = {
  kind: "wsl"
  path: string
  needsTildeExpansion: boolean
}

export type InvalidTargetPath = {
  kind: "invalid"
  reason: string
}

export type TargetPath = WindowsTargetPath | WslTargetPath | InvalidTargetPath

export type RemoteUriParts = {
  scheme: "vscode-remote"
  authority: string
  path: string
}

/** C0/C1 controls plus Unicode line/paragraph separators. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
/** BiDi format controls that could spoof path display. */
const BIDI_CHARS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
/** Zero-width and BOM characters. */
const ZERO_WIDTH_CHARS = /[\u200b-\u200d\u2060\ufeff]/

export const TILDE_EXPAND_SCRIPT =
  'case "$1" in "~") printf "%s\\n" "$HOME" ;; "~/"*) printf "%s\\n" "$HOME/${1#~/}" ;; *) exit 2 ;; esac'

/** Whitespace inside a name and URI/drive delimiters are invalid in authority/args. */
const DISTRO_FORBIDDEN_CHARS = /[\s\/\\@?#:]/

/**
 * Validate and normalize a WSL distribution name for `-d` arguments and
 * `wsl+<distro>` remote authorities. Returns undefined for empty, non-string,
 * unsafe, or whitespace/delimiter-containing names.
 */
export function normalizeDistroName(distro: unknown): string | undefined {
  if (typeof distro !== "string") return undefined
  if (hasUnsafeChars(distro)) return undefined
  const trimmed = distro.trim()
  if (trimmed.length === 0) return undefined
  if (DISTRO_FORBIDDEN_CHARS.test(trimmed)) return undefined
  if (trimmed === "." || trimmed === "..") return undefined
  return trimmed
}

/**
 * Static expansion of `~` or `~/...` inside a WSL distribution.
 * The path is passed as `$1` after the script; no path text is embedded in
 * the script itself. Only `~` and `~/...` paths are accepted.
 */
export function buildTildeExpandArgs(path: unknown, distro?: unknown): string[] {
  if (typeof path !== "string" || !(path === "~" || path.startsWith("~/"))) {
    throw new Error("Tilde expansion only accepts ~ or ~/ paths")
  }
  if (hasUnsafeChars(path) || hasDotDotSegment(path)) {
    throw new Error("Tilde path contains unsafe or dot-dot segments")
  }
  const args: string[] = []
  if (distro !== undefined && distro !== null) {
    if (typeof distro !== "string") {
      throw new Error("Invalid WSL distribution name")
    }
    if (distro.trim().length > 0) {
      const normalized = normalizeDistroName(distro)
      if (normalized === undefined) {
        throw new Error("Invalid WSL distribution name")
      }
      args.push("-d", normalized)
    }
  }
  args.push("--exec", "sh", "-c", TILDE_EXPAND_SCRIPT, "_", path)
  return args
}

export function hasControlChars(value: string): boolean {
  return CONTROL_CHARS.test(value)
}

export function hasUnsafeChars(value: string): boolean {
  return CONTROL_CHARS.test(value) || BIDI_CHARS.test(value) || ZERO_WIDTH_CHARS.test(value)
}

export function hasDotDotSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment === "..")
}

function hasUnsafePathChars(value: string): boolean {
  return hasUnsafeChars(value)
}

function validateAbsolutePosixPath(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined
  if (!value.startsWith("/") || value.startsWith("//")) return undefined
  if (hasUnsafePathChars(value) || hasDotDotSegment(value) || value.includes("//")) {
    return undefined
  }
  return value
}

/**
 * Parse the stdout of the static tilde expansion script.
 * Outer whitespace/newlines are trimmed; inner spaces and Unicode are kept.
 * Only clean absolute POSIX paths without controls, BiDi, zero-width, `..`
 * segments, or `//` are accepted.
 */
export function parseTildeExpandOutput(stdout: unknown): string | undefined {
  if (typeof stdout !== "string") return undefined
  const trimmed = stdout.trim()
  return validateAbsolutePosixPath(trimmed)
}

/**
 * Build `wsl+<distro>` for a non-empty, safe distribution name.
 * Returns `undefined` for empty, non-string, or unsafe names.
 */
export function remoteAuthorityForDistro(distro: unknown): string | undefined {
  const name = normalizeDistroName(distro)
  return name === undefined ? undefined : `wsl+${name}`
}

/** Build the VS Code remote URI parts for a WSL distro and absolute path. */
export function buildRemoteUriParts(
  distro: unknown,
  path: unknown,
): RemoteUriParts | undefined {
  const authority = remoteAuthorityForDistro(distro)
  if (authority === undefined) return undefined
  const validPath = validateAbsolutePosixPath(path)
  if (validPath === undefined) return undefined
  return {
    scheme: "vscode-remote",
    authority,
    path: validPath,
  }
}

/**
 * Decide whether a target path is Windows, WSL, or invalid.
 *
 * Ordering matters: unsafe characters and `..` segments are rejected before
 * classification; `/mnt/<single ASCII letter>(/...)?` maps to a Windows drive;
 * `/mnt/wsl*`, `/mnt/cc`, `/mnt/foo`, `/home/...`, `/`, `~`, and `~/...` stay
 * WSL; native `X:\`/`X:/` map to Windows with an uppercase drive and `\`.
 */
export function classifyTargetPath(raw: unknown): TargetPath {
  if (typeof raw !== "string") return { kind: "invalid", reason: "not-string" }
  if (raw.trim().length === 0) return { kind: "invalid", reason: "empty" }
  if (hasUnsafeChars(raw)) return { kind: "invalid", reason: "unsafe-chars" }
  if (hasDotDotSegment(raw)) return { kind: "invalid", reason: "dot-dot-segment" }

  if (raw.startsWith("\\\\") || raw.startsWith("//")) {
    return { kind: "invalid", reason: "unc" }
  }

  if (raw === "~" || raw.startsWith("~/")) {
    return { kind: "wsl", path: raw, needsTildeExpansion: true }
  }
  if (raw.startsWith("~")) {
    return { kind: "invalid", reason: "tilde-user" }
  }

  const mountMatch = raw.match(/^\/mnt\/([A-Za-z])(?:\/(.*))?$/)
  if (mountMatch) {
    const drive = mountMatch[1].toUpperCase()
    const rest = (mountMatch[2] ?? "").replace(/^\/+/, "").replace(/\/+$/, "")
    const windowsRest = rest.length > 0 ? rest.split("/").join("\\") : ""
    return {
      kind: "windows",
      path: windowsRest.length > 0 ? `${drive}:\\${windowsRest}` : `${drive}:\\`,
    }
  }

  const nativeDrive = raw.match(/^([A-Za-z]):[\\/](.*)$/)
  if (nativeDrive) {
    const drive = nativeDrive[1].toUpperCase()
    const rest = raw.slice(3)
    const normalizedRest = rest.replace(/\//g, "\\")
    return {
      kind: "windows",
      path: `${drive}:\\${normalizedRest}`,
    }
  }
  if (/^[A-Za-z]:/.test(raw)) {
    return { kind: "invalid", reason: "drive-relative" }
  }

  if (raw.startsWith("/")) {
    return { kind: "wsl", path: raw, needsTildeExpansion: false }
  }

  return { kind: "invalid", reason: "relative" }
}

/**
 * Map a path classified as Windows (native drive path or `/mnt/<letter>`)
 * to the default WSL automount path (`/mnt/<lowercase drive>/<rest>`).
 * Returns undefined for non-Windows or invalid paths.
 */
export function windowsPathToWslPath(windowsPath: unknown): string | undefined {
  const classified = classifyTargetPath(windowsPath)
  if (classified.kind !== "windows") return undefined
  const match = /^([A-Za-z]):\\(.*)$/.exec(classified.path)
  if (!match) return undefined
  const drive = match[1].toLowerCase()
  const rest = match[2]
  if (rest.length === 0) return `/mnt/${drive}`
  return `/mnt/${drive}/${rest.replace(/\\/g, "/")}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Conservative runtime virtual-workspace check.
 *
 * Empty windows and `file`/`vscode-remote` schemas are non-virtual;
 * `untitled` workspaceFile and `vscode-vfs`/`memfs`/other schemes are virtual;
 * malformed input is treated as virtual (fail closed).
 */
export function isVirtualWorkspace(input: unknown): boolean {
  if (!isRecord(input)) return true

  const rawWorkspaceFile = input.workspaceFile
  if (rawWorkspaceFile !== undefined && rawWorkspaceFile !== null) {
    if (!isRecord(rawWorkspaceFile) || typeof rawWorkspaceFile.scheme !== "string") {
      return true
    }
    const scheme = rawWorkspaceFile.scheme
    if (scheme === "untitled") return true
    if (scheme !== "file" && scheme !== "vscode-remote") return true
  }

  const rawFolders = input.workspaceFolders
  if (rawFolders !== undefined && rawFolders !== null) {
    if (!Array.isArray(rawFolders)) return true
    for (const folder of rawFolders) {
      if (!isRecord(folder)) return true
      const uri = folder.uri
      if (!isRecord(uri) || typeof uri.scheme !== "string") return true
      if (uri.scheme !== "file" && uri.scheme !== "vscode-remote") return true
    }
  }

  return false
}
