/**
 * Pure terminal launch spec + shared "open session" use case.
 *
 * No VS Code imports. The adapter injects terminal creation, session preflight,
 * last-opened persistence and a clock. Every accepted click opens a new
 * terminal (S1 verified); there is no terminal reuse in this layer.
 */
import type { SessionLike } from "./model.ts"
import { sanitizeTitle } from "./presenter.ts"

export const SESSION_ID_PATTERN = /^ses_[A-Za-z0-9_-]+$/
export const DEBOUNCE_MS = 500
export const MAX_TERMINAL_TITLE_LENGTH = 48

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

export type LaunchSpec = {
  name: string
  /** wsl.exe arguments AFTER the executable: `[-d distro] --cd dir --exec path --session id`. */
  args: string[]
  sessionID: string
}

export type LaunchSpecErrorCode = "invalid-id" | "invalid-path" | "invalid-directory" | "invalid-distro"

export class LaunchSpecError extends Error {
  readonly code: LaunchSpecErrorCode

  constructor(code: LaunchSpecErrorCode, message: string) {
    super(message)
    this.name = "LaunchSpecError"
    this.code = code
  }
}

export type LaunchSpecOptions = {
  distro?: string
  opencodePath: string
}

export function isValidSessionId(id: unknown): id is string {
  return typeof id === "string" && SESSION_ID_PATTERN.test(id)
}

/**
 * Absolute POSIX path without control characters (spaces/Unicode allowed).
 * `/` alone is allowed for callers that opt into root (session directories);
 * multi-slash paths such as `//` are always rejected.
 */
export function isAbsolutePosixPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.startsWith("/") &&
    !/^\/{2,}$/.test(value) &&
    !CONTROL_CHARS.test(value)
  )
}

function validateDistro(distro: string | undefined): string | undefined {
  if (distro === undefined) return undefined
  if (typeof distro !== "string" || CONTROL_CHARS.test(distro)) {
    throw new LaunchSpecError("invalid-distro", "Invalid WSL distribution name")
  }
  const trimmed = distro.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function validatePosixPath(
  value: unknown,
  code: "invalid-path" | "invalid-directory",
  message: string,
  allowRoot: boolean,
): string {
  if (!isAbsolutePosixPath(value) || (!allowRoot && value === "/")) {
    throw new LaunchSpecError(code, message)
  }
  return value
}

/**
 * Build the terminal name and wsl.exe argv for a session.
 * The executable itself is provided by the adapter (`shellPath`), not here.
 */
export function buildLaunchSpec(session: SessionLike, options: LaunchSpecOptions): LaunchSpec {
  if (!isValidSessionId(session.id)) {
    throw new LaunchSpecError("invalid-id", "Invalid session id")
  }
  const distro = validateDistro(options.distro)
  const directory = validatePosixPath(
    session.location?.directory,
    "invalid-directory",
    "Session directory must be an absolute POSIX path",
    true,
  )
  const opencodePath = validatePosixPath(
    options.opencodePath,
    "invalid-path",
    "opencode path must be an absolute POSIX path",
    false,
  )
  const title = sanitizeTitle(session.title, MAX_TERMINAL_TITLE_LENGTH)
  const args = [
    ...(distro ? ["-d", distro] : []),
    "--cd",
    directory,
    "--exec",
    opencodePath,
    "--session",
    session.id,
  ]
  return {
    name: `OpenCode · ${title}`,
    args,
    sessionID: session.id,
  }
}

export type SessionCheckStatus = "exists" | "missing" | "offline" | "failed"

export type OpenSessionInput = {
  session: SessionLike
  distro?: string
  opencodePath: string
}

export type OpenSessionPorts = {
  sessionExists(id: string): SessionCheckStatus | Promise<SessionCheckStatus>
  openTerminal(spec: LaunchSpec): void | Promise<void>
  recordOpened(sessionID: string): void | Promise<void>
  now(): number
  requestRefresh?(): void | Promise<void>
}

export type OpenSessionResult =
  | { kind: "opened"; sessionID: string; terminalName: string }
  | { kind: "debounced"; sessionID: string }
  | { kind: "invalid"; reason: "invalid-id" | "invalid-spec"; message: string }
  | { kind: "missing"; sessionID: string }
  | { kind: "offline"; sessionID: string }
  | {
      kind: "failed"
      reason: "preflight-failed" | "launch-failed"
      sessionID?: string
      message: string
    }

const debounceByPorts = new WeakMap<OpenSessionPorts, Map<string, number>>()

function debounceMapFor(ports: OpenSessionPorts): Map<string, number> {
  let map = debounceByPorts.get(ports)
  if (!map) {
    map = new Map()
    debounceByPorts.set(ports, map)
  }
  return map
}

function safeRequestRefresh(ports: OpenSessionPorts): void {
  if (!ports.requestRefresh) return
  try {
    const result = ports.requestRefresh()
    if (result && typeof (result as Promise<void>).then === "function") {
      void Promise.resolve(result).catch(() => undefined)
    }
  } catch {
    // refresh request is best-effort
  }
}

/**
 * Shared session-open use case.
 *
 * Flow: validate id → per-session 500ms debounce (timestamp recorded before
 * preflight) → preflight → build spec → open terminal → record opened.
 * `recordOpened` failures are swallowed after a successful terminal launch;
 * expected failures return typed results instead of throwing.
 */
export async function openSession(
  input: OpenSessionInput,
  ports: OpenSessionPorts,
): Promise<OpenSessionResult> {
  const id = input?.session?.id
  if (typeof id !== "string" || !isValidSessionId(id)) {
    return { kind: "invalid", reason: "invalid-id", message: "Invalid session id" }
  }

  const now = ports.now()
  const debounce = debounceMapFor(ports)
  const last = debounce.get(id)
  if (last !== undefined && now >= last && now - last < DEBOUNCE_MS) {
    return { kind: "debounced", sessionID: id }
  }
  debounce.set(id, now)

  let exists: SessionCheckStatus
  try {
    exists = await ports.sessionExists(id)
  } catch {
    return {
      kind: "failed",
      reason: "preflight-failed",
      sessionID: id,
      message: "Could not verify the session",
    }
  }

  if (exists === "missing") {
    safeRequestRefresh(ports)
    return { kind: "missing", sessionID: id }
  }
  if (exists === "offline") {
    return { kind: "offline", sessionID: id }
  }
  if (exists !== "exists") {
    return {
      kind: "failed",
      reason: "preflight-failed",
      sessionID: id,
      message: "Could not verify the session",
    }
  }

  let spec: LaunchSpec
  try {
    spec = buildLaunchSpec(input.session, {
      distro: input.distro,
      opencodePath: input.opencodePath,
    })
  } catch (error) {
    if (error instanceof LaunchSpecError) {
      return { kind: "invalid", reason: "invalid-spec", message: error.message }
    }
    return { kind: "invalid", reason: "invalid-spec", message: "Invalid launch configuration" }
  }

  try {
    await ports.openTerminal(spec)
  } catch {
    return {
      kind: "failed",
      reason: "launch-failed",
      sessionID: id,
      message: "Could not open terminal",
    }
  }

  try {
    await ports.recordOpened(id)
  } catch {
    // The terminal was opened; persistence must not turn success into failure.
  }

  return { kind: "opened", sessionID: id, terminalName: spec.name }
}

/** Bind ports once; useful for the commands adapter. */
export function createOpenSession(
  ports: OpenSessionPorts,
): (input: OpenSessionInput) => Promise<OpenSessionResult> {
  return (input) => openSession(input, ports)
}
