/**
 * WSL environment discovery for OpenCode.
 *
 * Uses wsl.exe with argument arrays only (never a concatenated shell command),
 * reads the service descriptor, verifies `/api/info`, resolves the opencode
 * executable and caches a successful discovery result. Secrets stay in memory
 * and safe errors never include raw JSON, passwords or stderr output.
 */
import { execFile } from "node:child_process"
import * as path from "node:path"
import { fetchInfo, type Connection } from "./api.ts"
import { isAbsolutePosixPath } from "./launch.ts"

export type { Connection } from "./api.ts"

export const WSL_TIMEOUT_MS = 15_000
export const WSL_MAX_BUFFER = 1024 * 1024
export const OPENCODE_LOOKUP_COMMAND =
  'p=$(type -P opencode) && [ -n "$p" ] && [ -f "$p" ] && [ -x "$p" ] && printf "%s\\n" "$p"'
export const OPENCODE_OVERRIDE_CHECK_COMMAND =
  'test -f "$1" && test -x "$1" && printf "%s\\n" "$1"'

export type WslRunnerOptions = {
  timeout: number
  maxBuffer: number
}

export type WslExecResult = {
  stdout: string
  stderr: string
}

export type WslRunner = (
  file: string,
  args: readonly string[],
  options: WslRunnerOptions,
) => Promise<WslExecResult>

export type DiscoveryErrorCode =
  | "wsl"
  | "timeout"
  | "service-file"
  | "invalid-service"
  | "incompatible"
  | "auth"
  | "info"
  | "opencode-path"
  | "config"

/** Safe discovery error; `message` never contains passwords or raw JSON. */
export class DiscoveryError extends Error {
  readonly code: DiscoveryErrorCode

  constructor(code: DiscoveryErrorCode, message: string) {
    super(message)
    this.name = "DiscoveryError"
    this.code = code
  }
}

export type ServiceDescriptor = {
  id: string
  version: string
  pid: number
  url: string
  password: string
}

export type Discovered = {
  connection: Connection
  opencodePath: string
  distro?: string
  checkedAt: number
}

export type Discovery = {
  discover(force?: boolean): Promise<Discovered>
  invalidate(): void
}

export type CheckInfo = (
  connection: Connection,
  service: ServiceDescriptor,
) => Promise<boolean> | boolean

export type ResolveOpencodePathOptions = {
  distro?: string
  configuredPath?: string
  run?: WslRunner
  wslExe?: string
  timeoutMs?: number
  maxBuffer?: number
}

export type DiscoveryOptions = {
  getDistro?: () => string | undefined
  getOpencodePath?: () => string | undefined
  run?: WslRunner
  checkInfo?: CheckInfo
  now?: () => number
  wslExe?: string
  timeoutMs?: number
  maxBuffer?: number
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
const SERVICE_FILE_SHELL =
  'cat "${XDG_STATE_HOME:-$HOME/.local/state}/opencode/service.json"'
const SERVICE_VERSION_PATTERN = /^2\.\d+/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function errorField(error: unknown, field: string): unknown {
  if (!isRecord(error)) return undefined
  return error[field]
}

function isTimeoutError(error: unknown): boolean {
  if (!isRecord(error)) return false
  if (error.killed === true) return true
  const code = error.code
  if (code === "ETIMEDOUT" || code === "TIMEOUT" || code === "ABORT_ERR") return true
  if (error.kind === "timeout") return true
  if (error.name === "TimeoutError") return true
  const signal = error.signal
  return signal === "SIGTERM" && error.killed === true
}

function mapRunError(error: unknown, fallbackCode: DiscoveryErrorCode, message: string): DiscoveryError {
  if (error instanceof DiscoveryError) return error
  if (isTimeoutError(error)) return new DiscoveryError("timeout", "WSL command timed out")
  const code = errorField(error, "code")
  if (code === "ENOENT") return new DiscoveryError("wsl", "Could not run wsl.exe")
  return new DiscoveryError(fallbackCode, message)
}

function defaultRun(file: string, args: readonly string[], options: WslRunnerOptions): Promise<WslExecResult> {
  return new Promise<WslExecResult>((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error)
          return
        }
        resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") })
      },
    )
  })
}

/**
 * Default wsl.exe path.
 * Windows: requires an absolute drive `%SystemRoot%`; fails closed with
 * DiscoveryError("wsl") rather than falling back to PATH.
 * Non-Windows test/dev: falls back to `wsl.exe`.
 */
export function resolveWslExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32") return "wsl.exe"
  const systemRoot = env.SystemRoot
  if (
    typeof systemRoot !== "string" ||
    systemRoot.trim() !== systemRoot ||
    CONTROL_CHARS.test(systemRoot) ||
    !/^[A-Za-z]:[\\/]/.test(systemRoot)
  ) {
    throw new DiscoveryError("wsl", "Invalid Windows SystemRoot for wsl.exe")
  }
  return path.win32.join(systemRoot, "System32", "wsl.exe")
}

/** Validate the distro setting; empty/whitespace means default WSL (undefined). */
export function normalizeDistro(distro: unknown): string | undefined {
  if (distro === undefined) return undefined
  if (typeof distro !== "string" || CONTROL_CHARS.test(distro)) {
    throw new DiscoveryError("config", "Invalid WSL distribution name")
  }
  const trimmed = distro.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** Validate a configured opencode path override; blank means auto-resolve. */
export function normalizeOpencodeOverride(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") {
    throw new DiscoveryError("config", "Invalid opencode path setting")
  }
  if (CONTROL_CHARS.test(value)) {
    throw new DiscoveryError("opencode-path", "opencode path contains invalid control characters")
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  return validateAbsolutePosixPath(trimmed, false)
}

/** Validate a service URL: http(s) loopback only, no embedded credentials. */
export function assertSafeServiceUrl(value: string): URL {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    CONTROL_CHARS.test(value)
  ) {
    throw new DiscoveryError("invalid-service", "OpenCode service URL is invalid")
  }
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new DiscoveryError("invalid-service", "OpenCode service URL is invalid")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new DiscoveryError("invalid-service", "OpenCode service URL must use http or https")
  }
  if (parsed.username || parsed.password) {
    throw new DiscoveryError("invalid-service", "OpenCode service URL must not contain credentials")
  }
  const host = parsed.hostname.toLowerCase()
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
  if (!loopback) {
    throw new DiscoveryError("invalid-service", "OpenCode service URL must point to a loopback address")
  }
  return parsed
}

/** Validate an absolute POSIX path used inside WSL (no implicit trimming). */
export function validateAbsolutePosixPath(value: unknown, allowRoot = true): string {
  if (!isAbsolutePosixPath(value) || (!allowRoot && value === "/")) {
    throw new DiscoveryError("opencode-path", "opencode path must be an absolute POSIX path")
  }
  return value
}

function invalidService(message: string): DiscoveryError {
  return new DiscoveryError("invalid-service", message)
}

/** Parse and strictly validate `service.json`; errors never echo raw JSON. */
export function parseServiceFile(rawText: string): ServiceDescriptor {
  let raw: unknown
  try {
    raw = JSON.parse(rawText) as unknown
  } catch {
    throw new DiscoveryError("service-file", "OpenCode service file is not valid JSON")
  }
  if (!isRecord(raw)) throw invalidService("OpenCode service file has an invalid shape")

  const id = raw.id
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > 256 ||
    CONTROL_CHARS.test(id)
  ) {
    throw invalidService("OpenCode service file has an invalid id")
  }

  const version = raw.version
  if (typeof version !== "string" || !SERVICE_VERSION_PATTERN.test(version)) {
    throw invalidService("OpenCode service file has an unsupported version")
  }

  const pid = raw.pid
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) {
    throw invalidService("OpenCode service file has an invalid pid")
  }

  const urlValue = raw.url
  if (typeof urlValue !== "string") throw invalidService("OpenCode service file is missing a URL")
  assertSafeServiceUrl(urlValue)

  const password = raw.password
  if (typeof password !== "string" || password.length === 0) {
    throw invalidService("OpenCode service file is missing a password")
  }

  return { id, version, pid, url: urlValue.trim(), password }
}

async function readServiceFile(
  run: WslRunner,
  wslExe: string,
  distro: string | undefined,
  timeoutMs: number,
  maxBuffer: number,
): Promise<ServiceDescriptor> {
  const args = [
    ...(distro ? ["-d", distro] : []),
    "--exec",
    "sh",
    "-c",
    SERVICE_FILE_SHELL,
  ]
  let result: WslExecResult
  try {
    result = await run(wslExe, args, { timeout: timeoutMs, maxBuffer })
  } catch (error) {
    throw mapRunError(error, "service-file", "Could not read the OpenCode service file from WSL")
  }
  return parseServiceFile(result.stdout)
}

/**
 * Resolve the WSL-side opencode executable path.
 *
 * Configured override must be an absolute POSIX path; otherwise runs
 * `bash -lc 'command -v opencode'` once and validates the result.
 */
export async function resolveOpencodePath(options: ResolveOpencodePathOptions = {}): Promise<string> {
  const distro = normalizeDistro(options.distro)
  const override = normalizeOpencodeOverride(options.configuredPath)
  const run = options.run ?? defaultRun
  const wslExe = options.wslExe ?? resolveWslExecutable()
  const timeoutMs = options.timeoutMs ?? WSL_TIMEOUT_MS
  const maxBuffer = options.maxBuffer ?? WSL_MAX_BUFFER
  const prefix = distro ? ["-d", distro] : []

  if (override !== undefined) {
    // Verify the override inside WSL as a regular executable. The override is
    // passed as a positional argument, never interpolated into shell text.
    const args = [
      ...prefix,
      "--exec",
      "sh",
      "-c",
      OPENCODE_OVERRIDE_CHECK_COMMAND,
      "_",
      override,
    ]
    try {
      await run(wslExe, args, { timeout: timeoutMs, maxBuffer })
    } catch (error) {
      throw mapRunError(error, "opencode-path", "Could not verify opencode executable inside WSL")
    }
    return override
  }

  const args = [...prefix, "--exec", "bash", "-lc", OPENCODE_LOOKUP_COMMAND]
  let result: WslExecResult
  try {
    result = await run(wslExe, args, { timeout: timeoutMs, maxBuffer })
  } catch (error) {
    throw mapRunError(error, "opencode-path", "Could not resolve opencode inside WSL")
  }
  const candidate = result.stdout.trim()
  if (candidate.length === 0) {
    throw new DiscoveryError("opencode-path", "Could not find opencode inside WSL")
  }
  return validateAbsolutePosixPath(candidate, false)
}

async function defaultCheckInfo(
  connection: Connection,
  service: ServiceDescriptor,
): Promise<boolean> {
  const info = await fetchInfo(connection)
  if (
    !SERVICE_VERSION_PATTERN.test(info.version) ||
    info.version !== service.version ||
    info.pid !== service.pid
  ) {
    throw new DiscoveryError(
      "incompatible",
      "OpenCode service info does not match the service file",
    )
  }
  return true
}

function mapCheckInfoError(error: unknown): DiscoveryError {
  if (error instanceof DiscoveryError) return error
  if (isTimeoutError(error)) {
    return new DiscoveryError("timeout", "OpenCode service check timed out")
  }
  if (isRecord(error)) {
    const status = error.status
    const kind = error.kind
    if (kind === "auth" || status === 401 || status === 403) {
      return new DiscoveryError("auth", "OpenCode authentication failed")
    }
    if (kind === "http" || typeof status === "number") {
      if (
        status === 404 ||
        status === 200 ||
        status === 400 ||
        (typeof status === "number" && status >= 400 && status < 500)
      ) {
        return new DiscoveryError("incompatible", "OpenCode service is incompatible")
      }
      return new DiscoveryError("info", "OpenCode service info check failed")
    }
    return new DiscoveryError("info", "OpenCode service info check failed")
  }
  return new DiscoveryError("info", "OpenCode service info check failed")
}

async function runDiscovery(
  options: DiscoveryOptions,
  distro: string | undefined,
  override: string | undefined,
): Promise<Discovered> {
  const run = options.run ?? defaultRun
  const wslExe = options.wslExe ?? resolveWslExecutable()
  const timeoutMs = options.timeoutMs ?? WSL_TIMEOUT_MS
  const maxBuffer = options.maxBuffer ?? WSL_MAX_BUFFER
  const now = options.now ?? Date.now
  const checkInfo = options.checkInfo ?? defaultCheckInfo

  const service = await readServiceFile(run, wslExe, distro, timeoutMs, maxBuffer)
  const connection: Connection = { url: service.url, password: service.password }

  let valid: boolean
  try {
    valid = Boolean(await checkInfo(connection, service))
  } catch (error) {
    throw mapCheckInfoError(error)
  }
  if (!valid) {
    throw new DiscoveryError("incompatible", "OpenCode service info check failed")
  }

  const opencodePath = await resolveOpencodePath({
    distro,
    configuredPath: override,
    run,
    wslExe,
    timeoutMs,
    maxBuffer,
  })

  const discovered: Discovered = {
    connection,
    opencodePath,
    checkedAt: now(),
  }
  if (distro !== undefined) discovered.distro = distro
  return discovered
}

function configKey(distro: string | undefined, override: string | undefined): string {
  return `${distro ?? ""}\u0000${override ?? ""}`
}

/**
 * Create a cached, single-flight discovery keyed by distro/override settings.
 *
 * Policy: `discover(true)` clears the cache first; on failure no cached result
 * is left for the new attempt. `invalidate()` clears all cached results and
 * bumps an epoch so in-flight attempts do not populate the cache. Different
 * configuration keys do not share an in-flight attempt.
 */
export function createDiscovery(options: DiscoveryOptions = {}): Discovery {
  const cache = new Map<string, Discovered>()
  const inFlight = new Map<string, Promise<Discovered>>()
  let epoch = 0

  const resolveSettings = (): { distro: string | undefined; override: string | undefined; key: string } => {
    let distro: string | undefined
    let override: string | undefined
    try {
      distro = normalizeDistro(options.getDistro?.())
      override = normalizeOpencodeOverride(options.getOpencodePath?.())
    } catch (error) {
      if (error instanceof DiscoveryError) throw error
      throw new DiscoveryError("config", "Invalid OpenCode configuration")
    }
    return { distro, override, key: configKey(distro, override) }
  }

  const discover = (force = false): Promise<Discovered> => {
    let settings: { distro: string | undefined; override: string | undefined; key: string }
    try {
      settings = resolveSettings()
    } catch (error) {
      return Promise.reject(error)
    }
    const { distro, override, key } = settings

    if (force) {
      cache.clear()
      // Supersede any attempt for this key: old callers may still resolve, but
      // the stale result must not populate the cache or replace the new one.
      epoch += 1
      inFlight.delete(key)
    }
    if (!force) {
      const cached = cache.get(key)
      if (cached !== undefined) return Promise.resolve(cached)
    }
    const existing = inFlight.get(key)
    if (existing) return existing

    const startEpoch = epoch
    const promise = runDiscovery(options, distro, override).then((result) => {
      if (epoch === startEpoch) cache.set(key, result)
      return result
    })
    inFlight.set(key, promise)
    const clear = (): void => {
      if (inFlight.get(key) === promise) inFlight.delete(key)
    }
    promise.then(clear, clear)
    return promise
  }

  const invalidate = (): void => {
    cache.clear()
    inFlight.clear()
    epoch += 1
  }

  return { discover, invalidate }
}
