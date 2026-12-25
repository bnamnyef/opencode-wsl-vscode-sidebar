/**
 * OpenCode HTTP/SSE transport for the VS Code extension runtime layer.
 *
 * Single-attempt operations only: per-request timeout, SSE HTTP connect timeout
 * and SSE subscription confirmation deadline. Reconnection, backoff, debouncing
 * and watchdogs belong to the coordinator. Uses Node http/https directly (no
 * proxy support, no npm deps) and never includes the password or Authorization
 * header in errors/logs.
 */
import * as http from "node:http"
import * as https from "node:https"
import {
  assembleSnapshot,
  DEFAULT_MAX_SESSIONS,
  normalizeActiveSessions,
  normalizeInfo,
  normalizeProjects,
  normalizeSessionPage,
  type ServiceInfo,
  type Snapshot,
  type WireEvent,
} from "./contract.ts"
import { createSseParser, parseSseEventData } from "./sse.ts"
import { isValidSessionId } from "./launch.ts"

export const AUTH_USERNAME = "opencode"
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
export const SSE_CONNECT_TIMEOUT_MS = 10_000
export const SSE_SUBSCRIBE_TIMEOUT_MS = 10_000
export const DEFAULT_SESSION_PAGE_SIZE = 1_000
export const DEFAULT_MAX_SESSION_PAGES = 1_000
export const MAX_RESPONSE_BYTES = 64 * 1024 * 1024

export type Connection = {
  url: string
  password: string
}

export type ApiErrorKind = "http" | "network" | "timeout" | "auth" | "aborted"

/** Safe transport error: `message` never contains credentials or auth headers. */
export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly status?: number

  constructor(kind: ApiErrorKind, status?: number, message?: string) {
    super(message ?? defaultErrorMessage(kind, status))
    this.name = "ApiError"
    this.kind = kind
    if (status !== undefined) this.status = status
  }
}

function defaultErrorMessage(kind: ApiErrorKind, status?: number): string {
  switch (kind) {
    case "auth":
      return status === undefined ? "authentication failed" : `authentication failed (HTTP ${status})`
    case "http":
      return status === undefined ? "OpenCode HTTP error" : `OpenCode HTTP error (${status})`
    case "network":
      return "OpenCode network error"
    case "timeout":
      return "OpenCode request timed out"
    case "aborted":
      return "OpenCode request aborted"
  }
}

export type SessionCheck = "exists" | "missing" | "offline" | "failed"

export type RequestOptions = {
  signal?: AbortSignal
  timeoutMs?: number
}

export type FetchSnapshotOptions = RequestOptions & {
  pageSize?: number
  maxSessions?: number
  maxPages?: number
}

export type EventStreamCloseReason = "eof" | "network" | "timeout" | "auth" | "http" | "stopped"

export type EventStreamHandlers = {
  onOpen?: () => void
  onFrame?: (event: WireEvent) => void
  onActivity?: () => void
  onClosed?: (reason: EventStreamCloseReason) => void
}

export type EventStreamOptions = {
  /** HTTP response-header deadline (default 10s). */
  connectTimeoutMs?: number
  /** Deadline for receiving `server.connected` after 2xx headers (default 10s). */
  subscribeTimeoutMs?: number
}

export type EventStream = {
  close(): void
}

type RawResponse = {
  status: number
  body: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function safeErrorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  const code = error.code
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : undefined
}

function networkErrorMessage(error: unknown): string {
  const code = safeErrorCode(error)
  return code ? `OpenCode network error (${code})` : "OpenCode network error"
}

function authHeader(password: string): string {
  return `Basic ${Buffer.from(`${AUTH_USERNAME}:${password}`, "utf8").toString("base64")}`
}

function endpointUrl(base: URL, path: string, params?: URLSearchParams): URL {
  const url = new URL(base.toString())
  const prefix = base.pathname.replace(/\/+$/, "")
  url.pathname = `${prefix}${path.startsWith("/") ? path : `/${path}`}`
  url.search = params ? params.toString() : ""
  url.hash = ""
  return url
}

function buildTarget(
  conn: Connection,
  path: string,
  params?: URLSearchParams,
): { url: URL; transport: typeof http | typeof https } {
  let base: URL
  try {
    base = new URL(conn.url)
  } catch {
    throw new ApiError("network", undefined, "invalid OpenCode service URL")
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new ApiError("network", undefined, "invalid OpenCode service URL protocol")
  }
  if (base.username || base.password) {
    throw new ApiError("network", undefined, "service URL must not contain credentials")
  }
  const host = base.hostname.toLowerCase()
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
  if (!loopback) {
    throw new ApiError("network", undefined, "OpenCode service URL must point to a loopback address")
  }
  const url = endpointUrl(base, path, params)
  return { url, transport: url.protocol === "https:" ? https : http }
}

function rawDataRowCount(data: unknown): number {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return 0
  const rows = (data as Record<string, unknown>).data
  return Array.isArray(rows) ? rows.length : 0
}

function requestRaw(
  conn: Connection,
  path: string,
  params: URLSearchParams | undefined,
  options: RequestOptions = {},
): Promise<RawResponse> {
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_REQUEST_TIMEOUT_MS
  const signal = options.signal

  return new Promise<RawResponse>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError("aborted"))
      return
    }

    let target: { url: URL; transport: typeof http | typeof https }
    try {
      target = buildTarget(conn, path, params)
    } catch (error) {
      reject(error instanceof ApiError ? error : new ApiError("network", undefined, "invalid OpenCode URL"))
      return
    }

    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let request: http.ClientRequest | undefined

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      signal?.removeEventListener("abort", onAbort)
    }

    const fail = (error: ApiError): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        request?.destroy()
      } catch {
        // ignore destroy errors
      }
      reject(error)
    }

    const onAbort = (): void => {
      fail(new ApiError("aborted"))
    }

    try {
      request = target.transport.request(
        target.url,
        {
          method: "GET",
          headers: {
            Authorization: authHeader(conn.password),
            Accept: "application/json",
          },
        },
        (response) => {
          if (settled) {
            response.resume()
            return
          }
          const status = response.statusCode ?? 0
          const chunks: Buffer[] = []
          let total = 0
          response.on("data", (chunk: Buffer | Uint8Array | string) => {
            if (settled) return
            const buffer = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk)
            total += buffer.byteLength
            if (total > MAX_RESPONSE_BYTES) {
              fail(new ApiError("http", status, "OpenCode response was too large"))
              response.destroy()
              return
            }
            chunks.push(buffer)
          })
          response.on("end", () => {
            if (settled) return
            settled = true
            cleanup()
            resolve({ status, body: Buffer.concat(chunks).toString("utf8") })
          })
          response.on("error", (error: unknown) => {
            fail(new ApiError("network", undefined, networkErrorMessage(error)))
          })
          response.on("aborted", () => {
            fail(new ApiError("network", undefined, "OpenCode response was aborted"))
          })
        },
      )
    } catch (error) {
      fail(new ApiError("network", undefined, networkErrorMessage(error)))
      return
    }

    signal?.addEventListener("abort", onAbort, { once: true })
    timer = setTimeout(() => {
      fail(new ApiError("timeout"))
    }, timeoutMs)

    request.on("error", (error: unknown) => {
      if (signal?.aborted) {
        fail(new ApiError("aborted"))
      } else {
        fail(new ApiError("network", undefined, networkErrorMessage(error)))
      }
    })
    request.end()
  })
}

type JsonResponse = {
  status: number
  data: unknown
}

async function requestJson(
  conn: Connection,
  path: string,
  params: URLSearchParams | undefined,
  options: RequestOptions = {},
): Promise<JsonResponse> {
  const response = await requestRaw(conn, path, params, options)
  if (response.status === 401 || response.status === 403) {
    throw new ApiError("auth", response.status)
  }
  if (response.status < 200 || response.status >= 300) {
    throw new ApiError("http", response.status)
  }
  if (response.body.length === 0) return { status: response.status, data: undefined }
  try {
    return { status: response.status, data: JSON.parse(response.body) as unknown }
  } catch {
    throw new ApiError("http", response.status, "OpenCode returned invalid JSON")
  }
}

function positiveInteger(value: number | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 1) return Math.floor(value)
  return fallback
}

function nonNegativeInteger(value: number | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value)
  return fallback
}

async function fetchSessionPagesInternal(
  conn: Connection,
  pageSize: number,
  maxSessions: number,
  maxPages: number,
  options: RequestOptions,
): Promise<{ pages: ReturnType<typeof normalizeSessionPage>["sessions"][]; truncated: boolean }> {
  const pages: ReturnType<typeof normalizeSessionPage>["sessions"][] = []
  let fetched = 0
  let cursor: string | undefined
  let truncated = false
  const seenCursors = new Set<string>()

  for (let pageIndex = 0; ; pageIndex += 1) {
    const params = new URLSearchParams()
    params.set("limit", String(pageSize))
    if (cursor === undefined) {
      params.set("order", "desc")
      params.set("parentID", "null")
      params.set("archived", "false")
    } else {
      // Cursor is opaque and carries filters/order; never resend them.
      params.set("cursor", cursor)
    }

    const response = await requestJson(conn, "/api/session", params, options)
    const rawCount = rawDataRowCount(response.data)
    const page = normalizeSessionPage(response.data)
    pages.push(page.sessions)
    fetched += page.sessions.length

    // A short page (including an empty terminal page) ends the listing, even
    // if the API leaves a dangling cursor.next. Only a full page can continue.
    if (rawCount === 0 || rawCount < pageSize) break
    const next = page.next
    if (next === undefined) break

    if (fetched >= maxSessions) {
      truncated = true
      break
    }
    if (pageIndex + 1 >= maxPages) {
      truncated = true
      break
    }
    if (next === cursor || seenCursors.has(next)) {
      truncated = true
      break
    }
    seenCursors.add(next)
    cursor = next
  }

  return { pages, truncated }
}

/**
 * Fetch all session pages, projects and active sessions in parallel and
 * assemble a normalized snapshot.
 *
 * Pagination: page 1 sends `limit/order=desc/parentID=null/archived=false`;
 * later pages send only the opaque `cursor` plus `limit`. A page shorter than
 * `pageSize` (including an empty terminal page) terminates paging without an
 * extra request; an exact-multiple listing performs one final empty-page
 * request. Cycle guards, `maxSessions`, and `maxPages` cap work and set
 * `truncated` only when more rows may exist.
 */
export async function fetchSnapshot(conn: Connection, options: FetchSnapshotOptions = {}): Promise<Snapshot> {
  const pageSize = positiveInteger(options.pageSize, DEFAULT_SESSION_PAGE_SIZE)
  const maxSessions = nonNegativeInteger(options.maxSessions, DEFAULT_MAX_SESSIONS)
  const maxPages = positiveInteger(options.maxPages, DEFAULT_MAX_SESSION_PAGES)
  const timeoutMs = options.timeoutMs
  const signal = options.signal

  const controller = new AbortController()
  const onOuterAbort = (): void => {
    controller.abort()
  }
  if (signal?.aborted) {
    throw new ApiError("aborted")
  }
  signal?.addEventListener("abort", onOuterAbort, { once: true })

  try {
    const requestOptions: RequestOptions = { signal: controller.signal, timeoutMs }
    const [sessionResult, projectsResponse, activeResponse] = await Promise.all([
      fetchSessionPagesInternal(conn, pageSize, maxSessions, maxPages, requestOptions),
      requestJson(conn, "/api/project", undefined, requestOptions),
      requestJson(conn, "/api/session/active", undefined, requestOptions),
    ])

    // Eligibility inside assembleSnapshot needs the FULL project list,
    // including the global `/` project; it strips global from the snapshot.
    const projects = normalizeProjects(projectsResponse.data)
    const activeIDs = normalizeActiveSessions(activeResponse.data)

    return assembleSnapshot({
      pages: sessionResult.pages,
      projects,
      activeIDs,
      maxSessions,
      truncated: sessionResult.truncated,
      fetchedAt: Date.now(),
    })
  } catch (error) {
    controller.abort()
    throw error
  } finally {
    signal?.removeEventListener("abort", onOuterAbort)
  }
}

/**
 * GET /api/info. Throws a safe ApiError on transport failure or when the
 * payload is not valid service info (missing/empty version).
 */
export async function fetchInfo(conn: Connection, options: RequestOptions = {}): Promise<ServiceInfo> {
  const response = await requestJson(conn, "/api/info", undefined, options)
  const info = normalizeInfo(response.data)
  if (!info) throw new ApiError("http", response.status, "invalid OpenCode service info")
  return info
}

/**
 * Preflight one session for terminal launch.
 *
 * 200 → exists; 404 → missing; 401/403 and network/timeout/abort → offline;
 * invalid id, other HTTP status or unexpected failure → failed. Never throws
 * for expected outcomes.
 */
export async function sessionExists(
  conn: Connection,
  id: string,
  options: RequestOptions = {},
): Promise<SessionCheck> {
  if (!isValidSessionId(id)) return "failed"
  try {
    const response = await requestRaw(conn, `/api/session/${encodeURIComponent(id)}`, undefined, options)
    if (response.status === 200) return "exists"
    if (response.status === 404) return "missing"
    if (response.status === 401 || response.status === 403) return "offline"
    return "failed"
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.kind === "network" || error.kind === "timeout" || error.kind === "aborted") {
        return "offline"
      }
    }
    return "failed"
  }
}

/**
 * Open one SSE connection to `/api/event` with repeated `types=` params.
 *
 * `onOpen` fires only once the subscription is confirmed by a valid
 * `server.connected` event (which is also forwarded to `onFrame`). The HTTP
 * connect timer covers response headers; a separate subscription deadline
 * covers `server.connected` and is cleared once confirmed. `onFrame` receives
 * each valid event envelope; `onActivity` once per non-empty chunk (heartbeats
 * included); `onClosed` exactly once with a safe reason. `close()` aborts and
 * emits `onClosed("stopped")` once, then no callbacks are delivered. After
 * confirmation there is no idle timer in this layer; the watchdog belongs to
 * the coordinator.
 */
export function openEventStream(
  conn: Connection,
  types: readonly string[],
  handlers: EventStreamHandlers = {},
  options: EventStreamOptions = {},
): EventStream {
  const params = new URLSearchParams()
  for (const type of types) params.append("types", type)
  const connectTimeoutMs =
    typeof options.connectTimeoutMs === "number" &&
    Number.isFinite(options.connectTimeoutMs) &&
    options.connectTimeoutMs > 0
      ? options.connectTimeoutMs
      : SSE_CONNECT_TIMEOUT_MS
  const subscribeTimeoutMs =
    typeof options.subscribeTimeoutMs === "number" &&
    Number.isFinite(options.subscribeTimeoutMs) &&
    options.subscribeTimeoutMs > 0
      ? options.subscribeTimeoutMs
      : SSE_SUBSCRIBE_TIMEOUT_MS

  let closed = false
  let finished = false
  let opened = false
  let connectTimer: ReturnType<typeof setTimeout> | undefined
  let subscribeTimer: ReturnType<typeof setTimeout> | undefined
  let request: http.ClientRequest | undefined
  let response: http.IncomingMessage | undefined

  const clearConnectTimer = (): void => {
    if (connectTimer !== undefined) {
      clearTimeout(connectTimer)
      connectTimer = undefined
    }
  }

  const clearSubscribeTimer = (): void => {
    if (subscribeTimer !== undefined) {
      clearTimeout(subscribeTimer)
      subscribeTimer = undefined
    }
  }

  const finalize = (reason: EventStreamCloseReason, notifyEvenIfClosed: boolean): void => {
    if (finished) return
    finished = true
    clearConnectTimer()
    clearSubscribeTimer()
    const currentResponse = response
    const currentRequest = request
    response = undefined
    request = undefined
    if (currentResponse) {
      try {
        currentResponse.destroy()
      } catch {
        // ignore
      }
    }
    if (currentRequest) {
      try {
        currentRequest.destroy()
      } catch {
        // ignore
      }
    }
    if (!closed || notifyEvenIfClosed) {
      try {
        handlers.onClosed?.(reason)
      } catch {
        // listener errors must not escape transport callbacks
      }
    }
  }

  const finish = (reason: EventStreamCloseReason): void => {
    if (closed) return
    finalize(reason, false)
  }

  const close = (): void => {
    if (closed) return
    closed = true
    if (finished) return
    finalize("stopped", true)
  }

  const stream: EventStream = { close }

  let target: { url: URL; transport: typeof http | typeof https }
  try {
    target = buildTarget(conn, "/api/event", params)
  } catch {
    queueMicrotask(() => {
      if (!closed && !finished) finalize("network", false)
    })
    return stream
  }

  const handleResponse = (res: http.IncomingMessage): void => {
    if (closed || finished) {
      res.destroy()
      return
    }
    response = res
    const status = res.statusCode ?? 0
    if (status === 401 || status === 403) {
      finalize("auth", false)
      return
    }
    if (status < 200 || status >= 300) {
      finalize("http", false)
      return
    }
    clearConnectTimer()
    subscribeTimer = setTimeout(() => {
      subscribeTimer = undefined
      if (closed || finished || opened) return
      finalize("timeout", false)
    }, subscribeTimeoutMs)

    const parser = createSseParser({
      onActivity: () => {
        if (closed || finished) return
        try {
          handlers.onActivity?.()
        } catch {
          // ignore listener errors
        }
      },
      onFrame: (frame) => {
        if (closed || finished) return
        const event = parseSseEventData(frame.data)
        if (!event) return
        if (event.type === "server.connected" && !opened) {
          opened = true
          clearSubscribeTimer()
          try {
            handlers.onOpen?.()
          } catch {
            finalize("network", false)
            return
          }
          if (closed || finished) return
        }
        try {
          handlers.onFrame?.(event)
        } catch {
          // ignore listener errors
        }
      },
    })

    res.on("data", (chunk: Buffer | Uint8Array | string) => {
      if (closed || finished) return
      parser.push(typeof chunk === "string" ? chunk : Buffer.from(chunk))
    })
    res.on("end", () => {
      if (closed || finished) return
      try {
        parser.flush()
      } catch {
        // ignore parser flush errors
      }
      finish("eof")
    })
    res.on("error", () => {
      if (closed || finished) return
      finish("network")
    })
    res.on("aborted", () => {
      if (closed || finished) return
      finish("network")
    })
    res.on("close", () => {
      if (closed || finished) return
      finish("network")
    })
  }

  try {
    request = target.transport.request(
      target.url,
      {
        method: "GET",
        headers: {
          Authorization: authHeader(conn.password),
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
        },
      },
      handleResponse,
    )
  } catch {
    queueMicrotask(() => {
      if (!closed && !finished) finalize("network", false)
    })
    return stream
  }

  request.on("error", () => {
    if (closed || finished) return
    finish("network")
  })
  connectTimer = setTimeout(() => {
    connectTimer = undefined
    if (closed || finished) return
    finalize("timeout", false)
  }, connectTimeoutMs)
  request.end()
  return stream
}
