/**
 * Runtime coordinator: the single owner of all network/connection/refresh
 * timers. Concrete transports and discovery are injected through ports.
 *
 * Owns: initial discovery/load, single-flight snapshot refresh with dirty
 * follow-up and generations, SSE connection lifecycle, event debounce (500ms),
 * heartbeat/activity watchdog (75s), exponential reconnect backoff
 * (1s..30s + jitter) with forced rediscovery, periodic reconciliation
 * (60s live / 15s degraded), manual refresh/retry/focus triggers and dispose.
 *
 * No VS Code imports. No secrets in state/errors/logs.
 */
import type { Snapshot, WireEvent } from "../../src/core/contract.ts"

export const INTERESTING_EVENT_TYPES = [
  "session.created",
  "session.renamed",
  "session.deleted",
  "session.archived",
  "session.unarchived",
  "session.moved",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "project.updated",
] as const

const INTERESTING_EVENT_SET = new Set<string>(INTERESTING_EVENT_TYPES)

export const EVENT_DEBOUNCE_MS = 500
export const WATCHDOG_MS = 75_000
export const LIVE_RECONCILE_MS = 60_000
export const DEGRADED_RECONCILE_MS = 15_000
export const RECONNECT_BASE_MS = 1_000
export const RECONNECT_MAX_MS = 30_000
export const RECONNECT_JITTER_RATIO = 0.2

export type CoordinatorStatus = "discovering" | "loading" | "live" | "degraded" | "error"

export type CoordinatorConnection = {
  url: string
  password: string
}

export type SessionCheckResult = "exists" | "missing" | "offline" | "failed"

export type StreamCloseReason = "eof" | "network" | "timeout" | "auth" | "http" | "stopped"

export type StreamHandlers = {
  onOpen?: () => void
  onFrame?: (event: WireEvent) => void
  onActivity?: () => void
  onClosed?: (reason: StreamCloseReason) => void
}

export type StreamHandle = {
  close(): void
}

export type TimerHandle = unknown

export type Scheduler = {
  setTimeout(handler: () => void, ms: number): TimerHandle
  clearTimeout(handle: TimerHandle): void
  now?(): number
}

/** Default scheduler backed by real timers. */
export const realScheduler: Scheduler = {
  setTimeout(handler, ms) {
    return setTimeout(handler, ms)
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
  now() {
    return Date.now()
  },
}

export type Logger = {
  debug?(message: string, meta?: Readonly<Record<string, unknown>>): void
  warn?(message: string, meta?: Readonly<Record<string, unknown>>): void
}

export type DiscoveredConnection = {
  connection: CoordinatorConnection
  opencodePath?: string
  distro?: string
}

export type LaunchConfig = {
  opencodePath: string
  distro?: string
}

export type CoordinatorPorts = {
  discover(force?: boolean): Promise<DiscoveredConnection>
  fetchSnapshot(
    connection: CoordinatorConnection,
    options: { signal?: AbortSignal },
  ): Promise<Snapshot>
  sessionExists(connection: CoordinatorConnection, id: string): Promise<SessionCheckResult>
  openEventStream(
    connection: CoordinatorConnection,
    types: readonly string[],
    handlers: StreamHandlers,
  ): StreamHandle
  scheduler?: Scheduler
  random?: () => number
  logger?: Logger
}

export type CoordinatorOptions = {
  debounceMs?: number
  watchdogMs?: number
  liveIntervalMs?: number
  degradedIntervalMs?: number
  reconnectBaseMs?: number
  reconnectMaxMs?: number
  jitterRatio?: number
}

export type CoordinatorState = {
  status: CoordinatorStatus
  snapshot?: Snapshot
  /** Safe error code (API kind/status class or discovery code). */
  error?: string
  /** Short human-readable message; never contains credentials. */
  errorMessage?: string
  truncated?: boolean
}

export type CoordinatorListener = (state: CoordinatorState) => void

export type Disposable = {
  dispose(): void
}

export type Coordinator = {
  start(): Promise<void>
  dispose(): void
  /** Manual refresh: rediscover, then single-flight snapshot refresh. */
  refresh(): Promise<void>
  /** User retry: reset backoff, cancel pending reconnect, rediscover + refresh + reconnect. */
  retry(): Promise<void>
  /** Window focus: best-effort reconcile when live/degraded; coalesces with in-flight. */
  notifyFocus(): Promise<void>
  /** Session preflight using the current connection; returns "offline" before discovery. */
  sessionExists(id: string): Promise<SessionCheckResult>
  getState(): CoordinatorState
  getSnapshot(): Snapshot | undefined
  /** Non-secret launch info from the latest successful discovery. */
  getLaunchConfig(): LaunchConfig | undefined
  onDidChange(listener: CoordinatorListener): Disposable
}

type Timings = {
  debounceMs: number
  watchdogMs: number
  liveIntervalMs: number
  degradedIntervalMs: number
  reconnectBaseMs: number
  reconnectMaxMs: number
  jitterRatio: number
}

type RefreshIterationOptions = {
  forceDiscovery: boolean
  showLoading: boolean
  foreground: boolean
}

type RefreshLoop = {
  id: number
  promise: Promise<void>
}

const API_ERROR_KINDS = new Set(["http", "network", "timeout", "auth", "aborted"])
const DISCOVERY_ERROR_CODES = new Set([
  "wsl",
  "timeout",
  "service-file",
  "invalid-service",
  "info",
  "opencode-path",
  "config",
  "auth",
  "incompatible",
])

function positive(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback
}

function nonNegative(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback
}

function resolveTimings(options: CoordinatorOptions): Timings {
  return {
    debounceMs: positive(options.debounceMs, EVENT_DEBOUNCE_MS),
    watchdogMs: positive(options.watchdogMs, WATCHDOG_MS),
    liveIntervalMs: positive(options.liveIntervalMs, LIVE_RECONCILE_MS),
    degradedIntervalMs: positive(options.degradedIntervalMs, DEGRADED_RECONCILE_MS),
    reconnectBaseMs: positive(options.reconnectBaseMs, RECONNECT_BASE_MS),
    reconnectMaxMs: positive(options.reconnectMaxMs, RECONNECT_MAX_MS),
    jitterRatio: Math.min(1, nonNegative(options.jitterRatio, RECONNECT_JITTER_RATIO)),
  }
}

export function computeBackoffDelay(
  attempt: number,
  random: () => number = Math.random,
  options: { baseMs?: number; maxMs?: number; jitterRatio?: number } = {},
): number {
  const baseMs = positive(options.baseMs, RECONNECT_BASE_MS)
  const maxMs = positive(options.maxMs, RECONNECT_MAX_MS)
  const jitterRatio = Math.min(1, nonNegative(options.jitterRatio, RECONNECT_JITTER_RATIO))
  const safeAttempt = Math.max(0, Math.floor(Number.isFinite(attempt) ? attempt : 0))
  const exponential = Math.min(maxMs, baseMs * 2 ** safeAttempt)
  const sample = random()
  const r = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0
  const jitter = Math.floor(exponential * jitterRatio * r)
  return Math.min(maxMs, exponential + jitter)
}

function makeState(input: {
  status: CoordinatorStatus
  snapshot?: Snapshot
  error?: string
  errorMessage?: string
  truncated?: boolean
}): CoordinatorState {
  const state: CoordinatorState = { status: input.status }
  if (input.snapshot !== undefined) state.snapshot = input.snapshot
  if (input.error !== undefined) state.error = input.error
  if (input.errorMessage !== undefined) state.errorMessage = input.errorMessage
  if (input.truncated !== undefined) state.truncated = input.truncated
  return state
}

function copyState(state: CoordinatorState): CoordinatorState {
  return makeState(state)
}

function sameState(left: CoordinatorState, right: CoordinatorState): boolean {
  return (
    left.status === right.status &&
    left.snapshot === right.snapshot &&
    left.error === right.error &&
    left.errorMessage === right.errorMessage &&
    left.truncated === right.truncated
  )
}

function liveState(snapshot: Snapshot): CoordinatorState {
  return makeState({
    status: "live",
    snapshot,
    truncated: snapshot.truncated,
  })
}

function loadingState(snapshot: Snapshot): CoordinatorState {
  return makeState({
    status: "loading",
    snapshot,
    truncated: snapshot.truncated,
  })
}

function degradedState(
  snapshot: Snapshot,
  info: { error: string; errorMessage: string },
): CoordinatorState {
  return makeState({
    status: "degraded",
    snapshot,
    truncated: snapshot.truncated,
    error: info.error,
    errorMessage: info.errorMessage,
  })
}

function errorState(info: { error: string; errorMessage: string }): CoordinatorState {
  return makeState({
    status: "error",
    error: info.error,
    errorMessage: info.errorMessage,
  })
}

function fieldOf(error: unknown, field: string): unknown {
  if (typeof error !== "object" || error === null) return undefined
  return (error as Record<string, unknown>)[field]
}

function classifyError(
  error: unknown,
  phase: "discovery" | "snapshot",
): { error: string; errorMessage: string } {
  const kind = fieldOf(error, "kind")
  const status = fieldOf(error, "status")
  if (typeof kind === "string" && API_ERROR_KINDS.has(kind)) {
    if (kind === "http" && (status === 401 || status === 403)) {
      return { error: "auth", errorMessage: "Authentication failed" }
    }
    switch (kind) {
      case "auth":
        return { error: "auth", errorMessage: "Authentication failed" }
      case "timeout":
        return { error: "timeout", errorMessage: "OpenCode service timed out" }
      case "network":
        return { error: "network", errorMessage: "OpenCode service is unreachable" }
      case "http":
        return { error: "http", errorMessage: "OpenCode service returned an error" }
      case "aborted":
        return { error: "aborted", errorMessage: "Request was cancelled" }
    }
  }
  if (status === 401 || status === 403) {
    return { error: "auth", errorMessage: "Authentication failed" }
  }
  const code = fieldOf(error, "code")
  if (typeof code === "string" && DISCOVERY_ERROR_CODES.has(code)) {
    switch (code) {
      case "wsl":
        return { error: "wsl", errorMessage: "Could not run WSL" }
      case "timeout":
        return { error: "timeout", errorMessage: "OpenCode discovery timed out" }
      case "service-file":
        return { error: "service-file", errorMessage: "Could not read the OpenCode service file" }
      case "invalid-service":
        return { error: "invalid-service", errorMessage: "OpenCode service information is invalid" }
      case "info":
        return { error: "info", errorMessage: "OpenCode service info check failed" }
      case "opencode-path":
        return { error: "opencode-path", errorMessage: "Could not find the opencode executable" }
      case "config":
        return { error: "config", errorMessage: "Invalid OpenCode configuration" }
      case "auth":
        return { error: "auth", errorMessage: "Authentication failed" }
      case "incompatible":
        return { error: "incompatible", errorMessage: "OpenCode service is incompatible" }
    }
  }
  if (phase === "discovery") {
    return { error: "discovery", errorMessage: "Could not discover the OpenCode service" }
  }
  return { error: "snapshot", errorMessage: "Could not load sessions" }
}

function isRediscoveryWorthy(error: string): boolean {
  return (
    error === "auth" ||
    error === "network" ||
    error === "timeout" ||
    error === "wsl" ||
    error === "service-file" ||
    error === "invalid-service" ||
    error === "info" ||
    error === "opencode-path" ||
    error === "config" ||
    error === "auth" ||
    error === "incompatible" ||
    error === "discovery"
  )
}

function streamErrorInfo(reason: StreamCloseReason): { error: string; errorMessage: string } {
  if (reason === "auth") return { error: "auth", errorMessage: "Authentication failed" }
  if (reason === "timeout") {
    return { error: "timeout", errorMessage: "OpenCode event stream timed out" }
  }
  return { error: "network", errorMessage: "OpenCode event stream disconnected" }
}

export function createCoordinator(
  ports: CoordinatorPorts,
  options: CoordinatorOptions = {},
): Coordinator {
  const scheduler = ports.scheduler ?? realScheduler
  const random = ports.random ?? Math.random
  const logger = ports.logger
  const timings = resolveTimings(options)

  let disposed = false
  let started = false
  let startPromise: Promise<void> | undefined
  let state: CoordinatorState = makeState({ status: "discovering" })
  const listeners = new Set<CoordinatorListener>()

  let connection: CoordinatorConnection | undefined
  let launchConfig: LaunchConfig | undefined
  let needsRediscovery = true

  // Refresh loop state.
  let refreshLoop: RefreshLoop | undefined
  let loopSeq = 0
  let refreshDirty = false
  let refreshWantDiscovery = false
  let refreshWantLoading = false
  let refreshWantForeground = false
  let requestSeq = 0
  let activeFetch: { token: number; controller: AbortController } | undefined
  let activeIterationForce = false
  let recoveryScheduled = false

  // Stream state.
  let streamSeq = 0
  let activeStreamGen = 0
  let connectedGen = 0
  let activeStream: { gen: number; close(): void } | undefined

  // Timers.
  let debounceTimer: TimerHandle | undefined
  let watchdogTimer: TimerHandle | undefined
  let watchdogGen = 0
  let reconnectTimer: TimerHandle | undefined
  let reconnectAttempt = 0
  let reconnectOperationSeq = 0
  let periodicTimer: TimerHandle | undefined

  function emitState(): void {
    if (disposed) return
    for (const listener of [...listeners]) {
      try {
        listener(copyState(state))
      } catch {
        // listener errors must not break coordinator state transitions
      }
    }
  }

  function clearPeriodicTimer(): void {
    if (periodicTimer !== undefined) {
      scheduler.clearTimeout(periodicTimer)
      periodicTimer = undefined
    }
  }

  function clearDebounceTimer(): void {
    if (debounceTimer !== undefined) {
      scheduler.clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
  }

  function clearWatchdog(): void {
    if (watchdogTimer !== undefined) {
      scheduler.clearTimeout(watchdogTimer)
      watchdogTimer = undefined
    }
    watchdogGen = 0
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== undefined) {
      scheduler.clearTimeout(reconnectTimer)
      reconnectTimer = undefined
    }
  }

  function schedulePeriodic(): void {
    clearPeriodicTimer()
    if (disposed || !started) return
    const interval =
      state.status === "live"
        ? timings.liveIntervalMs
        : state.status === "degraded"
          ? timings.degradedIntervalMs
          : undefined
    if (interval === undefined) return
    periodicTimer = scheduler.setTimeout(() => {
      periodicTimer = undefined
      if (disposed) return
      schedulePeriodic()
      const forceDiscovery = needsRediscovery
      void requestRefresh({ forceDiscovery, showLoading: false })
    }, interval)
  }

  function setState(next: CoordinatorState): void {
    if (disposed) return
    if (sameState(state, next)) return
    state = next
    schedulePeriodic()
    emitState()
  }

  function cancelActiveFetch(): void {
    requestSeq += 1
    const active = activeFetch
    activeFetch = undefined
    if (active) {
      try {
        active.controller.abort()
      } catch {
        // ignore abort errors
      }
    }
  }

  function handleRefreshFailure(error: unknown, phase: "discovery" | "snapshot"): void {
    const info = classifyError(error, phase)
    if (phase === "discovery" || isRediscoveryWorthy(info.error)) {
      needsRediscovery = true
    }

    if (info.error === "auth" && activeStream) {
      clearStream()
    }

    if (state.snapshot) {
      setState(degradedState(state.snapshot, info))
      if (!activeStream && reconnectTimer === undefined) {
        scheduleReconnect()
      }
    } else {
      setState(errorState(info))
    }
  }

  function clearStream(): void {
    activeStreamGen = ++streamSeq
    clearWatchdog()
    const current = activeStream
    activeStream = undefined
    if (current) {
      try {
        current.close()
      } catch {
        // ignore close errors
      }
    }
  }

  function applyDiscovery(next: DiscoveredConnection): void {
    connection = next.connection
    if (typeof next.opencodePath === "string" && next.opencodePath.length > 0) {
      launchConfig = { opencodePath: next.opencodePath }
      if (typeof next.distro === "string" && next.distro.length > 0) {
        launchConfig.distro = next.distro
      }
    } else {
      launchConfig = undefined
    }
  }

  function currentFailureInfo(): { error: string; errorMessage: string } {
    if (state.error !== undefined) {
      return {
        error: state.error,
        errorMessage: state.errorMessage ?? "OpenCode event stream disconnected",
      }
    }
    return streamErrorInfo("network")
  }

  function handleStreamConnected(gen: number): void {
    if (disposed || gen !== activeStreamGen) return
    if (connectedGen === gen) return
    connectedGen = gen
    reconnectAttempt = 0
    clearReconnectTimer()
    clearDebounceTimer()
    armWatchdog(gen)
    void requestRefresh({ forceDiscovery: false, showLoading: false, foreground: false })
  }

  function markStreamOffline(reason: StreamCloseReason): void {
    const info = streamErrorInfo(reason)
    needsRediscovery = true
    if (state.snapshot) {
      setState(degradedState(state.snapshot, info))
    } else {
      setState(errorState(info))
    }
    scheduleReconnect()
  }

  function handleStreamClosed(gen: number, reason: StreamCloseReason): void {
    if (disposed || gen !== activeStreamGen) return
    const current = activeStream
    activeStream = undefined
    activeStreamGen = ++streamSeq
    clearWatchdog()
    if (current) {
      try {
        current.close()
      } catch {
        // ignore close errors
      }
    }
    markStreamOffline(reason)
  }

  function armWatchdog(gen: number): void {
    clearWatchdog()
    if (disposed) return
    watchdogGen = gen
    watchdogTimer = scheduler.setTimeout(() => {
      watchdogTimer = undefined
      if (disposed || activeStreamGen !== gen || watchdogGen !== gen) return
      handleStreamClosed(gen, "timeout")
    }, timings.watchdogMs)
  }

  function touchWatchdog(gen: number): void {
    if (disposed || gen !== activeStreamGen || watchdogTimer === undefined) return
    armWatchdog(gen)
  }

  function scheduleEventDebounce(): void {
    clearDebounceTimer()
    debounceTimer = scheduler.setTimeout(() => {
      debounceTimer = undefined
      if (disposed) return
      void requestRefresh({ forceDiscovery: false, showLoading: false })
    }, timings.debounceMs)
  }

  function handleEvent(event: WireEvent, gen: number): void {
    if (event.type === "server.connected") {
      handleStreamConnected(gen)
      return
    }
    if (!INTERESTING_EVENT_SET.has(event.type)) return
    scheduleEventDebounce()
  }

  function openStream(): void {
    if (disposed || activeStream || !connection) return
    clearWatchdog()
    const gen = ++streamSeq
    activeStreamGen = gen

    let handle: StreamHandle
    try {
      handle = ports.openEventStream(connection, INTERESTING_EVENT_TYPES, {
        onOpen: () => {
          if (disposed || gen !== activeStreamGen) return
          handleStreamConnected(gen)
        },
        onActivity: () => {
          if (disposed || gen !== activeStreamGen) return
          touchWatchdog(gen)
        },
        onFrame: (event) => {
          if (disposed || gen !== activeStreamGen) return
          touchWatchdog(gen)
          handleEvent(event, gen)
        },
        onClosed: (reason) => {
          if (disposed || gen !== activeStreamGen) return
          handleStreamClosed(gen, reason)
        },
      })
    } catch {
      if (activeStreamGen === gen) {
        activeStreamGen = ++streamSeq
        clearWatchdog()
        markStreamOffline("network")
      }
      return
    }

    if (activeStreamGen !== gen) {
      try {
        handle.close()
      } catch {
        // ignore
      }
      return
    }
    activeStream = { gen, close: () => handle.close() }
  }

  function scheduleReconnect(): void {
    if (disposed || reconnectTimer !== undefined) return
    const attempt = reconnectAttempt
    const delay = computeBackoffDelay(attempt, random, {
      baseMs: timings.reconnectBaseMs,
      maxMs: timings.reconnectMaxMs,
      jitterRatio: timings.jitterRatio,
    })
    reconnectAttempt += 1
    logger?.debug?.("opencode: scheduling reconnect", { attempt, delayMs: delay })
    reconnectTimer = scheduler.setTimeout(() => {
      reconnectTimer = undefined
      if (disposed) return
      void runReconnect()
    }, delay)
  }

  async function runReconnect(): Promise<void> {
    if (disposed || activeStream) return
    const token = ++reconnectOperationSeq
    let discovered: DiscoveredConnection
    try {
      discovered = await ports.discover(true)
    } catch (error) {
      if (disposed || token !== reconnectOperationSeq) return
      const info = classifyError(error, "discovery")
      needsRediscovery = true
      if (state.snapshot) {
        setState(degradedState(state.snapshot, info))
      } else {
        setState(errorState(info))
      }
      scheduleReconnect()
      return
    }
    if (disposed || token !== reconnectOperationSeq || activeStream) return
    applyDiscovery(discovered)
    openStream()
  }

  async function runRefreshIteration(opts: RefreshIterationOptions): Promise<void> {
    activeIterationForce = opts.forceDiscovery
    try {
      await runRefreshIterationInner(opts)
    } finally {
      if (opts.forceDiscovery) recoveryScheduled = false
      activeIterationForce = false
    }
  }

  async function runRefreshIterationInner(opts: RefreshIterationOptions): Promise<void> {
    if (disposed) return
    const token = ++requestSeq
    const hadSnapshot = state.snapshot !== undefined

    if (!hadSnapshot) {
      setState(makeState({ status: "discovering" }))
    } else if (opts.showLoading) {
      setState(loadingState(state.snapshot as Snapshot))
    }

    let currentConnection = connection
    if (opts.forceDiscovery || !currentConnection) {
      let discovered: DiscoveredConnection
      try {
        discovered = await ports.discover(opts.forceDiscovery)
      } catch (error) {
        if (disposed || token !== requestSeq) return
        handleRefreshFailure(error, "discovery")
        return
      }
      if (disposed || token !== requestSeq) return
      const previousConnection = currentConnection
      applyDiscovery(discovered)
      const nextConnection = discovered.connection
      const changed =
        !previousConnection ||
        previousConnection.url !== nextConnection.url ||
        previousConnection.password !== nextConnection.password
      currentConnection = nextConnection
      if (changed && activeStream) {
        clearStream()
      }
      if (!hadSnapshot) {
        setState(makeState({ status: "loading" }))
      }
    } else if (!hadSnapshot) {
      setState(makeState({ status: "loading" }))
    }

    if (disposed || token !== requestSeq) return
    const controller = new AbortController()
    activeFetch = { token, controller }
    let snapshot: Snapshot
    try {
      snapshot = await ports.fetchSnapshot(currentConnection, { signal: controller.signal })
    } catch (error) {
      if (activeFetch?.token === token) activeFetch = undefined
      if (disposed || token !== requestSeq) return
      handleRefreshFailure(error, "snapshot")
      return
    }
    if (activeFetch?.token === token) activeFetch = undefined
    if (disposed || token !== requestSeq) return

    needsRediscovery = false
    const hadReconnect = reconnectTimer !== undefined
    if (hadReconnect) clearReconnectTimer()
    if (activeStream) {
      setState(liveState(snapshot))
    } else {
      openStream()
      if (activeStream) {
        if (hadReconnect && !opts.foreground) {
          setState(degradedState(snapshot, currentFailureInfo()))
        } else {
          setState(liveState(snapshot))
        }
      } else {
        setState(degradedState(snapshot, currentFailureInfo()))
        if (reconnectTimer === undefined) scheduleReconnect()
      }
    }
  }

  function startRefreshLoop(
    id: number,
    forceDiscovery: boolean,
    showLoading: boolean,
    foreground: boolean,
  ): Promise<void> {
    const loop: RefreshLoop = { id, promise: Promise.resolve() }
    refreshLoop = loop
    let force = forceDiscovery
    let loading = showLoading
    let fore = foreground

    loop.promise = (async () => {
      while (!disposed && loopSeq === id) {
        await runRefreshIteration({
          forceDiscovery: force,
          showLoading: loading,
          foreground: fore,
        })
        if (disposed || loopSeq !== id) break
        const dirty = refreshDirty
        const nextForce = refreshWantDiscovery
        const nextLoading = refreshWantLoading
        const nextForeground = refreshWantForeground
        refreshDirty = false
        refreshWantDiscovery = false
        refreshWantLoading = false
        refreshWantForeground = false
        if (!dirty) break
        force = nextForce
        loading = nextLoading
        fore = nextForeground
      }
    })().finally(() => {
      if (refreshLoop === loop) refreshLoop = undefined
    })
    return loop.promise
  }

  function requestRefresh(input: {
    forceDiscovery?: boolean
    showLoading?: boolean
    supersede?: boolean
    foreground?: boolean
  }): Promise<void> {
    if (disposed) return Promise.resolve()
    const forceDiscovery = input.forceDiscovery === true
    const showLoading = input.showLoading === true
    const foreground = input.foreground === true

    if (input.supersede) {
      cancelActiveFetch()
      refreshDirty = false
      refreshWantDiscovery = false
      refreshWantLoading = false
      refreshWantForeground = false
      const id = ++loopSeq
      return startRefreshLoop(id, forceDiscovery, showLoading, foreground)
    }

    if (refreshLoop) {
      refreshDirty = true
      if (forceDiscovery) refreshWantDiscovery = true
      if (foreground) refreshWantForeground = true
      if (showLoading) {
        refreshWantLoading = true
        if (state.snapshot) setState(loadingState(state.snapshot))
      }
      return refreshLoop.promise
    }

    refreshDirty = false
    refreshWantDiscovery = false
    refreshWantLoading = false
    refreshWantForeground = false
    const id = ++loopSeq
    return startRefreshLoop(id, forceDiscovery, showLoading, foreground)
  }

  function cancelPendingReconnect(): void {
    clearReconnectTimer()
    reconnectOperationSeq += 1
  }

  function start(): Promise<void> {
    if (disposed) return Promise.resolve()
    if (startPromise) return startPromise
    started = true
    emitState()
    startPromise = requestRefresh({
      forceDiscovery: true,
      showLoading: false,
      foreground: true,
    })
    return startPromise
  }

  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve()
    if (!started) return start()
    cancelPendingReconnect()
    return requestRefresh({ forceDiscovery: true, showLoading: true, foreground: true })
  }

  function retry(): Promise<void> {
    if (disposed) return Promise.resolve()
    if (!started) return start()
    cancelPendingReconnect()
    clearDebounceTimer()
    reconnectAttempt = 0
    needsRediscovery = true
    recoveryScheduled = false
    clearStream()
    return requestRefresh({
      forceDiscovery: true,
      showLoading: true,
      supersede: true,
      foreground: true,
    })
  }

  function notifyFocus(): Promise<void> {
    if (disposed || !started) return Promise.resolve()
    if (state.status !== "live" && state.status !== "degraded") {
      return Promise.resolve()
    }
    const forceDiscovery = state.status === "degraded" && needsRediscovery
    return requestRefresh({ forceDiscovery, showLoading: false, foreground: true })
  }

  function triggerPreflightOfflineRecovery(): void {
    if (disposed) return
    needsRediscovery = true
    if (!started || recoveryScheduled) return
    if (refreshLoop) {
      if (activeIterationForce || refreshWantDiscovery) return
      recoveryScheduled = true
      refreshDirty = true
      refreshWantDiscovery = true
      return
    }
    recoveryScheduled = true
    void requestRefresh({ forceDiscovery: true, showLoading: false, foreground: false })
  }

  async function sessionExists(id: string): Promise<SessionCheckResult> {
    if (disposed) return "offline"
    if (!connection) {
      if (started) triggerPreflightOfflineRecovery()
      return "offline"
    }
    try {
      const result = await ports.sessionExists(connection, id)
      if (
        result === "exists" ||
        result === "missing" ||
        result === "offline" ||
        result === "failed"
      ) {
        if (result === "offline") triggerPreflightOfflineRecovery()
        return result
      }
      return "failed"
    } catch {
      return "failed"
    }
  }

  function getState(): CoordinatorState {
    return copyState(state)
  }

  function getSnapshot(): Snapshot | undefined {
    return state.snapshot
  }

  function getLaunchConfig(): LaunchConfig | undefined {
    if (disposed || launchConfig === undefined) return undefined
    return launchConfig.distro === undefined
      ? { opencodePath: launchConfig.opencodePath }
      : { opencodePath: launchConfig.opencodePath, distro: launchConfig.distro }
  }

  function onDidChange(listener: CoordinatorListener): Disposable {
    if (disposed) return { dispose() {} }
    listeners.add(listener)
    return {
      dispose() {
        listeners.delete(listener)
      },
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    started = false
    connection = undefined
    launchConfig = undefined
    needsRediscovery = false
    recoveryScheduled = false
    activeIterationForce = false
    reconnectAttempt = 0
    connectedGen = 0
    loopSeq += 1
    requestSeq += 1
    reconnectOperationSeq += 1
    cancelActiveFetch()
    clearReconnectTimer()
    clearDebounceTimer()
    clearWatchdog()
    clearPeriodicTimer()
    const current = activeStream
    activeStream = undefined
    activeStreamGen = ++streamSeq
    if (current) {
      try {
        current.close()
      } catch {
        // ignore
      }
    }
    listeners.clear()
  }

  return {
    start,
    dispose,
    refresh,
    retry,
    notifyFocus,
    sessionExists,
    getState,
    getSnapshot,
    getLaunchConfig,
    onDidChange,
  }
}
