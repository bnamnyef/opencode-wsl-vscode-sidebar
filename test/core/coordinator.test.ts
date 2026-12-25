// @spec:opencode-wsl-vscode-sidebar @ac:AC-9 @ac:AC-10 @ac:AC-12
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  INTERESTING_EVENT_TYPES,
  computeBackoffDelay,
  createCoordinator,
  type CoordinatorConnection,
  type CoordinatorOptions,
  type CoordinatorPorts,
  type CoordinatorState,
  type SessionCheckResult,
  type StreamCloseReason,
  type StreamHandlers,
} from "../../src/core/coordinator.ts"
import type { Snapshot, WireEvent } from "../../src/core/contract.ts"
import * as api from "../../src/core/api.ts"
import { createDiscovery } from "../../src/core/wsl.ts"
import type { OpenSessionPorts } from "../../src/core/launch.ts"
import { FakeScheduler, deferred, flushMicrotasks } from "../support/fakes.ts"

type StreamFake = {
  id: number
  connection: CoordinatorConnection
  types: readonly string[]
  handlers: StreamHandlers
  closed: boolean
  closeCalls: number
  open(): void
  frame(event: WireEvent): void
  activity(): void
  serverClose(reason: StreamCloseReason): void
}

type FetchCall = {
  connection: CoordinatorConnection
  signal?: AbortSignal
}

type Harness = {
  coordinator: ReturnType<typeof createCoordinator>
  scheduler: FakeScheduler
  streams: StreamFake[]
  fetchCalls: FetchCall[]
  discoverCalls: boolean[]
  sessionCalls: Array<{ connection: CoordinatorConnection; id: string }>
  setDiscover: (fn: (force?: boolean) => Promise<{ connection: CoordinatorConnection; opencodePath?: string; distro?: string }>) => void
  setFetch: (fn: (connection: CoordinatorConnection, options: { signal?: AbortSignal }) => Promise<Snapshot>) => void
  setSessionExists: (fn: (connection: CoordinatorConnection, id: string) => Promise<SessionCheckResult>) => void
  setAutoOpen: (value: boolean) => void
}

let snapshotSeq = 0
function snap(label = ""): Snapshot {
  snapshotSeq += 1
  return {
    sessions: [],
    projects: [],
    runningIDs: new Set(),
    truncated: false,
    fetchedAt: snapshotSeq,
    ...(label ? { truncated: label.includes("trunc") } : {}),
  }
}

function event(type: string): WireEvent {
  return { id: `e${Math.random()}`, type, data: {} }
}

const SETTLE = async (): Promise<void> => {
  await flushMicrotasks(16)
}

function createHarness(options: CoordinatorOptions = {}): Harness {
  const scheduler = new FakeScheduler()
  const streams: StreamFake[] = []
  const fetchCalls: FetchCall[] = []
  const discoverCalls: boolean[] = []
  const sessionCalls: Array<{ connection: CoordinatorConnection; id: string }> = []
  const connection: CoordinatorConnection = { url: "http://127.0.0.1:49374", password: "pw" }

  let autoOpen = false
  let discoverImpl: (force?: boolean) => Promise<{ connection: CoordinatorConnection; opencodePath?: string; distro?: string }> = async () => ({
    connection,
  })
  let fetchImpl: (connection: CoordinatorConnection, options: { signal?: AbortSignal }) => Promise<Snapshot> =
    async () => snap()
  let sessionImpl: (connection: CoordinatorConnection, id: string) => Promise<SessionCheckResult> = async () =>
    "exists"

  const ports: CoordinatorPorts = {
    discover(force) {
      discoverCalls.push(force === true)
      return discoverImpl(force)
    },
    fetchSnapshot(conn, fetchOptions) {
      fetchCalls.push({ connection: conn, signal: fetchOptions.signal })
      return fetchImpl(conn, fetchOptions)
    },
    sessionExists(conn, id) {
      sessionCalls.push({ connection: conn, id })
      return sessionImpl(conn, id)
    },
    openEventStream(conn, types, handlers) {
      const stream: StreamFake = {
        id: streams.length + 1,
        connection: conn,
        types: [...types],
        handlers,
        closed: false,
        closeCalls: 0,
        open() {
          handlers.onOpen?.()
        },
        frame(evt) {
          handlers.onFrame?.(evt)
        },
        activity() {
          handlers.onActivity?.()
        },
        serverClose(reason) {
          this.closed = true
          handlers.onClosed?.(reason)
        },
      }
      streams.push(stream)
      if (autoOpen) handlers.onOpen?.()
      return {
        close() {
          stream.closeCalls += 1
          const wasClosed = stream.closed
          stream.closed = true
          if (!wasClosed) handlers.onClosed?.("stopped")
        },
      }
    },
    scheduler,
    random: () => 0,
  }

  return {
    coordinator: createCoordinator(ports, {
      debounceMs: 500,
      watchdogMs: 75_000,
      liveIntervalMs: 60_000,
      degradedIntervalMs: 15_000,
      reconnectBaseMs: 1_000,
      reconnectMaxMs: 30_000,
      jitterRatio: 0.2,
      ...options,
    }),
    scheduler,
    streams,
    fetchCalls,
    discoverCalls,
    sessionCalls,
    setDiscover: (fn) => {
      discoverImpl = fn
    },
    setFetch: (fn) => {
      fetchImpl = fn
    },
    setSessionExists: (fn) => {
      sessionImpl = fn
    },
    setAutoOpen: (value) => {
      autoOpen = value
    },
  }
}

function deferredFetches(h: Harness): Array<ReturnType<typeof deferred<Snapshot>>> {
  const pending: Array<ReturnType<typeof deferred<Snapshot>>> = []
  h.setFetch(() => {
    const next = deferred<Snapshot>()
    pending.push(next)
    return next.promise
  })
  return pending
}

test("initial success discovers, loads, goes live and opens SSE with whitelist types", async () => {
  const h = createHarness()
  const states: CoordinatorState[] = []
  h.coordinator.onDidChange((state) => states.push(state))
  await h.coordinator.start()
  assert.deepEqual(h.discoverCalls, [true])
  assert.equal(h.fetchCalls.length, 1)
  assert.equal(h.fetchCalls[0].connection.url, "http://127.0.0.1:49374")
  assert.equal(h.coordinator.getState().status, "live")
  assert.deepEqual(states.map((state) => state.status), ["discovering", "loading", "live"])
  assert.equal(h.streams.length, 1)
  assert.deepEqual(h.streams[0].types, [...INTERESTING_EVENT_TYPES])
  assert.equal(h.coordinator.getState().truncated, false)
  assert.equal(h.scheduler.nextDelay(), 60_000)

  // Connection open resets backoff and triggers a full reconcile.
  h.streams[0].open()
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(h.coordinator.getState().status, "live")
})

test("first-load discovery failure yields error without timers, and retry recovers", async () => {
  const h = createHarness()
  h.setDiscover(async () => {
    throw Object.assign(new Error("super-secret-password in stderr"), { code: "service-file" })
  })
  await h.coordinator.start()
  const failed = h.coordinator.getState()
  assert.equal(failed.status, "error")
  assert.equal(failed.snapshot, undefined)
  assert.equal(failed.error, "service-file")
  assert.doesNotMatch(failed.errorMessage ?? "", /secret|stderr/)
  assert.equal(h.streams.length, 0)
  assert.equal(h.scheduler.pendingCount, 0)

  h.setDiscover(async () => ({ connection: { url: "http://127.0.0.1:49375", password: "pw2" } }))
  await h.coordinator.retry()
  await SETTLE()
  assert.deepEqual(h.discoverCalls, [true, true])
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.streams.length, 1)
  assert.equal(h.streams[0].connection.url, "http://127.0.0.1:49375")
})

test("first snapshot failure yields error with safe message; refresh recovers without a snapshot", async () => {
  const h = createHarness()
  h.setFetch(async () => {
    throw Object.assign(new Error("Authorization: Basic leaked"), { kind: "network", code: "ECONNREFUSED" })
  })
  await h.coordinator.start()
  const failed = h.coordinator.getState()
  assert.equal(failed.status, "error")
  assert.equal(failed.error, "network")
  assert.equal(failed.errorMessage, "OpenCode service is unreachable")
  assert.doesNotMatch(failed.errorMessage ?? "", /leaked|Authorization|Basic/)
  assert.equal(h.scheduler.pendingCount, 0)

  h.setFetch(async () => snap("recovered"))
  await h.coordinator.refresh()
  await SETTLE()
  assert.deepEqual(h.discoverCalls, [true, true])
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.streams.length, 1)
})

test("events debounce 500ms; single-flight refresh with one dirty follow-up", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const stream = h.streams[0]
  const pending = deferredFetches(h)

  stream.frame(event("session.created"))
  h.scheduler.advance(300)
  stream.frame(event("session.renamed"))
  h.scheduler.advance(499)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 1)

  h.scheduler.advance(1)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(pending.length, 1)

  // Several relevant events while refresh #1 is in-flight => exactly one follow-up.
  stream.frame(event("session.deleted"))
  h.scheduler.advance(100)
  stream.frame(event("project.updated"))
  h.scheduler.advance(100)
  stream.frame(event("session.execution.started"))
  h.scheduler.advance(500)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(pending.length, 1)

  const first = snap()
  pending[0].resolve(first)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 3)
  assert.equal(pending.length, 2)
  assert.equal(h.coordinator.getSnapshot(), first)

  const second = snap()
  pending[1].resolve(second)
  await SETTLE()
  assert.equal(h.coordinator.getSnapshot(), second)
  assert.equal(h.coordinator.getState().status, "live")
})

test("stale responses from a superseded generation are discarded", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const initial = h.coordinator.getSnapshot()
  const pending = deferredFetches(h)

  const focusPromise = h.coordinator.notifyFocus()
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(pending.length, 1)
  const stale = pending[0]
  assert.ok(stale)

  const retryPromise = h.coordinator.retry()
  await SETTLE()
  assert.equal(h.fetchCalls[1].signal?.aborted, true)
  assert.equal(pending.length, 2)
  assert.equal(h.fetchCalls.length, 3)
  assert.equal(h.coordinator.getState().status, "loading")
  assert.equal(h.coordinator.getSnapshot(), initial)

  const staleSnapshot = snap("stale")
  pending[0].resolve(staleSnapshot)
  await focusPromise
  await SETTLE()
  assert.notEqual(h.coordinator.getSnapshot(), staleSnapshot)
  assert.equal(h.coordinator.getSnapshot(), initial)

  const fresh = snap("fresh")
  pending[1].resolve(fresh)
  await retryPromise
  await SETTLE()
  assert.equal(h.coordinator.getSnapshot(), fresh)
  assert.equal(h.coordinator.getState().status, "live")
})

test("manual refresh keeps old snapshot while loading; failure degrades and 15s periodic recovers", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const original = h.coordinator.getSnapshot()
  const pending = deferredFetches(h)
  const states: CoordinatorState[] = []
  h.coordinator.onDidChange((state) => states.push(state))

  const refreshPromise = h.coordinator.refresh()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "loading")
  assert.equal(h.coordinator.getSnapshot(), original)
  assert.equal(pending.length, 1)
  assert.equal(h.fetchCalls.length, 2)

  pending[0].reject({ kind: "network" })
  await refreshPromise
  await SETTLE()
  const degraded = h.coordinator.getState()
  assert.equal(degraded.status, "degraded")
  assert.equal(degraded.snapshot, original)
  assert.equal(degraded.error, "network")
  assert.equal(degraded.errorMessage, "OpenCode service is unreachable")
  assert.ok(states.some((state) => state.status === "loading" && state.snapshot === original))
  assert.equal(h.scheduler.nextDelay(), 15_000)

  const fresh = snap("periodic")
  h.setFetch(async () => fresh)
  h.scheduler.advance(15_000)
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.coordinator.getSnapshot(), fresh)
  assert.equal(h.discoverCalls[h.discoverCalls.length - 1], true)
})

test("401 snapshot failure closes the stream, forces rediscovery and reconnects", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const stream0 = h.streams[0]
  h.setFetch(async () => {
    throw { kind: "auth", status: 401 }
  })
  await h.coordinator.refresh()
  await SETTLE()
  const state = h.coordinator.getState()
  assert.equal(state.status, "degraded")
  assert.equal(state.error, "auth")
  assert.equal(state.errorMessage, "Authentication failed")
  assert.equal(stream0.closed, true)
  assert.deepEqual(h.discoverCalls, [true, true])

  h.scheduler.advance(1_000)
  await SETTLE()
  assert.deepEqual(h.discoverCalls, [true, true, true])
  assert.equal(h.streams.length, 2)
  h.setFetch(async () => snap("recovered"))
  h.streams[1].open()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.coordinator.getState().error, undefined)
})

test("SSE close due to auth enters degraded, rediscover reconnect backoff 1s, and reconciles on open", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const stream0 = h.streams[0]
  stream0.serverClose("auth")
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "degraded")
  assert.equal(h.coordinator.getState().error, "auth")
  assert.equal(h.scheduler.nextDelay(), 1_000)
  h.scheduler.advance(1_000)
  await SETTLE()
  assert.equal(h.streams.length, 2)
  assert.deepEqual(h.discoverCalls, [true, true])
  assert.equal(h.coordinator.getState().status, "degraded")
  h.streams[1].open()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.fetchCalls.length, 2)
})

test("reconnect backoff follows 1,2,4,8,16,30,30s with forced rediscovery", async () => {
  const h = createHarness({
    liveIntervalMs: 1_000_000,
    degradedIntervalMs: 1_000_000,
    watchdogMs: 1_000_000,
  })
  await h.coordinator.start()
  h.streams[0].serverClose("network")
  await SETTLE()
  const expectedDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]
  for (let index = 0; index < expectedDelays.length; index += 1) {
    const expected = expectedDelays[index]
    assert.equal(h.scheduler.nextDelay(), expected, `delay #${index}`)
    h.scheduler.advance(expected)
    await SETTLE()
    assert.equal(h.streams.length, index + 2)
    if (index + 1 < expectedDelays.length) {
      h.streams[h.streams.length - 1].serverClose("network")
      await SETTLE()
    }
  }
  assert.equal(h.discoverCalls.length, 1 + expectedDelays.length)
  assert.ok(h.discoverCalls.every((force) => force === true))
  assert.equal(h.fetchCalls.length, 1)
})

test("computeBackoffDelay applies deterministic jitter and cap", () => {
  assert.equal(computeBackoffDelay(0, () => 0), 1_000)
  assert.equal(computeBackoffDelay(1, () => 0), 2_000)
  assert.equal(computeBackoffDelay(0, () => 1), 1_200)
  assert.equal(computeBackoffDelay(5, () => 0), 30_000)
  assert.equal(computeBackoffDelay(5, () => 1), 30_000)
  assert.equal(computeBackoffDelay(99, () => 0.5), 30_000)
  assert.equal(computeBackoffDelay(-3, () => 0), 1_000)
})

test("watchdog resets on activity and reconnects after timeout", async () => {
  const h = createHarness({ watchdogMs: 1_000 })
  await h.coordinator.start()
  const stream0 = h.streams[0]
  stream0.open()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.fetchCalls.length, 2)

  h.scheduler.advance(999)
  await SETTLE()
  assert.equal(stream0.closed, false)
  stream0.activity()
  h.scheduler.advance(999)
  await SETTLE()
  assert.equal(stream0.closed, false)

  h.scheduler.advance(1)
  await SETTLE()
  assert.equal(stream0.closed, true)
  assert.equal(h.coordinator.getState().status, "degraded")
  assert.equal(h.coordinator.getState().error, "timeout")
  assert.equal(h.scheduler.nextDelay(), 1_000)

  h.scheduler.advance(1_000)
  await SETTLE()
  assert.equal(h.streams.length, 2)
  h.streams[1].open()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.fetchCalls.length, 3)
})

test("periodic reconcile runs at 60s while live, non-overlapping", async () => {
  const h = createHarness()
  await h.coordinator.start()
  assert.equal(h.fetchCalls.length, 1)
  h.scheduler.advance(59_999)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 1)
  h.scheduler.advance(1)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(h.coordinator.getState().status, "live")

  h.scheduler.advance(60_000)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 3)
})

test("retry closes old stream, cancels reconnect, resets backoff and reconnects", async () => {
  const h = createHarness({ degradedIntervalMs: 1_000_000, liveIntervalMs: 1_000_000 })
  await h.coordinator.start()
  const original = h.coordinator.getSnapshot()
  const stream0 = h.streams[0]
  stream0.serverClose("network")
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "degraded")
  assert.equal(h.scheduler.pendingDelays().includes(1_000), true)

  const pending = deferredFetches(h)
  const retryPromise = h.coordinator.retry()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "loading")
  assert.equal(h.coordinator.getSnapshot(), original)
  assert.equal(h.scheduler.pendingDelays().includes(1_000), false)
  assert.equal(h.streams.length, 1)
  assert.equal(pending.length, 1)
  assert.equal(h.discoverCalls.length, 2)

  pending[0].resolve(snap("retry"))
  await retryPromise
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.streams.length, 2)
  assert.equal(h.streams[1].closed, false)
})

test("notifyFocus coalesces with an in-flight refresh into one follow-up", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const pending = deferredFetches(h)

  const first = h.coordinator.notifyFocus()
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  const second = h.coordinator.notifyFocus()
  const third = h.coordinator.notifyFocus()
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(pending.length, 1)

  pending[0].resolve(snap("focus1"))
  await SETTLE()
  assert.equal(h.fetchCalls.length, 3)
  assert.equal(pending.length, 2)
  pending[1].resolve(snap("focus2"))
  await Promise.all([first, second, third])
  await SETTLE()
  assert.equal(h.fetchCalls.length, 3)
  assert.equal(h.scheduler.pendingCount > 0, true)
})

test("sessionExists delegates using the current connection and returns offline before discovery", async () => {
  const h = createHarness()
  assert.equal(await h.coordinator.sessionExists("ses_1"), "offline")
  await h.coordinator.start()
  h.setSessionExists(async () => "missing")
  assert.equal(await h.coordinator.sessionExists("ses_missing"), "missing")
  assert.equal(h.sessionCalls.length, 1)
  assert.equal(h.sessionCalls[0].id, "ses_missing")
  assert.equal(h.sessionCalls[0].connection.url, "http://127.0.0.1:49374")
  h.setSessionExists(async () => {
    throw new Error("boom")
  })
  assert.equal(await h.coordinator.sessionExists("ses_err"), "failed")
})

test("real api/wsl exports satisfy the coordinator and launch ports", () => {
  const discovery = createDiscovery({
    run: async () => ({ stdout: "", stderr: "" }),
    checkInfo: async () => true,
  })
  const ports: CoordinatorPorts = {
    discover: (force) => discovery.discover(force),
    fetchSnapshot: api.fetchSnapshot,
    sessionExists: api.sessionExists,
    openEventStream: api.openEventStream,
  }
  const coordinator = createCoordinator(ports)
  assert.equal(typeof ports.fetchSnapshot, "function")
  const openPorts: OpenSessionPorts = {
    sessionExists: (id) => coordinator.sessionExists(id),
    openTerminal: () => undefined,
    recordOpened: () => undefined,
    now: () => 0,
  }
  assert.equal(typeof openPorts.sessionExists, "function")
  coordinator.dispose()
})

test("refresh failure while stream stays alive degrades and keeps the stream", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const original = h.coordinator.getSnapshot()
  const stream0 = h.streams[0]
  h.setFetch(async () => {
    throw { kind: "network" }
  })
  await h.coordinator.refresh()
  await SETTLE()
  const degraded = h.coordinator.getState()
  assert.equal(degraded.status, "degraded")
  assert.equal(degraded.snapshot, original)
  assert.equal(degraded.error, "network")
  assert.equal(stream0.closed, false)
  assert.equal(h.streams.length, 1)

  h.setFetch(async () => snap("recovered"))
  await h.coordinator.notifyFocus()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.coordinator.getState().error, undefined)
  assert.equal(stream0.closed, false)
})

test("401/403 status without a kind falls back to auth and resets the stream", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const stream0 = h.streams[0]
  h.setFetch(async () => {
    throw { status: 401 }
  })
  await h.coordinator.refresh()
  await SETTLE()
  const state = h.coordinator.getState()
  assert.equal(state.status, "degraded")
  assert.equal(state.error, "auth")
  assert.equal(state.errorMessage, "Authentication failed")
  assert.equal(stream0.closed, true)
  assert.equal(h.scheduler.nextDelay(), 1_000)
})

test("focus success while reconnect is pending clears the timer, opens a stream and goes live", async () => {
  const h = createHarness({
    degradedIntervalMs: 1_000_000,
    liveIntervalMs: 1_000_000,
    watchdogMs: 1_000_000,
  })
  await h.coordinator.start()
  h.streams[0].serverClose("network")
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "degraded")
  assert.equal(h.scheduler.nextDelay(), 1_000)

  const fresh = snap("focus")
  h.setFetch(async () => fresh)
  await h.coordinator.notifyFocus()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.coordinator.getSnapshot(), fresh)
  assert.equal(h.streams.length, 2)
  assert.equal(h.streams[1].closed, false)
  assert.equal(h.scheduler.pendingDelays().includes(1_000), false)
})

test("periodic success with pending reconnect opens a stream but stays degraded until onOpen", async () => {
  const h = createHarness({
    liveIntervalMs: 1_000_000,
    degradedIntervalMs: 15_000,
    reconnectBaseMs: 100_000,
    reconnectMaxMs: 100_000,
    watchdogMs: 1_000_000,
  })
  await h.coordinator.start()
  h.streams[0].serverClose("network")
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "degraded")
  assert.equal(h.scheduler.pendingDelays().includes(100_000), true)

  const fresh = snap("periodic")
  h.setFetch(async () => fresh)
  h.scheduler.advance(15_000)
  await SETTLE()
  assert.equal(h.coordinator.getSnapshot(), fresh)
  assert.equal(h.coordinator.getState().status, "degraded")
  assert.equal(h.streams.length, 2)
  assert.equal(h.scheduler.pendingDelays().includes(100_000), false)

  h.streams[1].open()
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.coordinator.getSnapshot(), fresh)
})

test("periodic tick during a slow refresh reschedules and queues one follow-up", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const pending = deferredFetches(h)
  h.scheduler.advance(60_000)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(pending.length, 1)
  assert.equal(h.scheduler.pendingDelays().includes(60_000), true)

  h.scheduler.advance(60_000)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(pending.length, 1)

  const first = snap("slow1")
  pending[0].resolve(first)
  await SETTLE()
  assert.equal(h.fetchCalls.length, 3)
  assert.equal(pending.length, 2)
  const second = snap("slow2")
  pending[1].resolve(second)
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.coordinator.getSnapshot(), second)
  assert.equal(h.scheduler.pendingDelays().includes(60_000), true)
})

test("onOpen and server.connected trigger exactly one reconcile per stream generation", async () => {
  const h = createHarness()
  h.setAutoOpen(true)
  await h.coordinator.start()
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  h.streams[0].frame({ id: "connected", type: "server.connected", data: {} })
  await SETTLE()
  assert.equal(h.fetchCalls.length, 2)
  assert.equal(h.coordinator.getState().status, "live")

  // A new stream generation gets its own single reconcile.
  h.streams[0].serverClose("network")
  await SETTLE()
  h.scheduler.advance(1_000)
  await SETTLE()
  assert.equal(h.streams.length, 2)
  // autoOpen fires synchronously for the reconnect stream too: exactly one reconcile.
  assert.equal(h.fetchCalls.length, 3)
  h.streams[1].frame({ id: "connected2", type: "server.connected", data: {} })
  await SETTLE()
  assert.equal(h.fetchCalls.length, 3)
})

test("getLaunchConfig exposes non-secret launch info and clears when absent or disposed", async () => {
  const h = createHarness()
  assert.equal(h.coordinator.getLaunchConfig(), undefined)
  h.setDiscover(async () => ({
    connection: { url: "http://127.0.0.1:49374", password: "pw" },
    opencodePath: "/home/me/.local/bin/opencode",
    distro: "Ubuntu",
  }))
  await h.coordinator.start()
  assert.deepEqual(h.coordinator.getLaunchConfig(), {
    opencodePath: "/home/me/.local/bin/opencode",
    distro: "Ubuntu",
  })
  assert.equal(JSON.stringify(h.coordinator.getLaunchConfig()).includes("pw"), false)

  h.setDiscover(async () => ({
    connection: { url: "http://127.0.0.1:49374", password: "pw" },
    opencodePath: "/opt/opencode",
  }))
  await h.coordinator.refresh()
  await SETTLE()
  assert.deepEqual(h.coordinator.getLaunchConfig(), { opencodePath: "/opt/opencode" })

  h.setDiscover(async () => ({
    connection: { url: "http://127.0.0.1:49374", password: "pw" },
  }))
  await h.coordinator.refresh()
  await SETTLE()
  assert.equal(h.coordinator.getLaunchConfig(), undefined)

  h.setDiscover(async () => ({
    connection: { url: "http://127.0.0.1:49374", password: "pw" },
    opencodePath: "/usr/bin/opencode",
  }))
  await h.coordinator.refresh()
  await SETTLE()
  assert.deepEqual(h.coordinator.getLaunchConfig(), { opencodePath: "/usr/bin/opencode" })
  h.coordinator.dispose()
  assert.equal(h.coordinator.getLaunchConfig(), undefined)
})

test("preflight offline triggers one background forced-rediscovery refresh", async () => {
  const h = createHarness()
  await h.coordinator.start()
  assert.deepEqual(h.discoverCalls, [true])
  const pending = deferredFetches(h)
  h.setSessionExists(async () => "offline")

  const first = await h.coordinator.sessionExists("ses_pre")
  const second = await h.coordinator.sessionExists("ses_pre2")
  assert.equal(first, "offline")
  assert.equal(second, "offline")
  await SETTLE()
  assert.equal(pending.length, 1)
  assert.deepEqual(h.discoverCalls, [true, true])

  // A second offline preflight while recovery is in flight coalesces.
  await h.coordinator.sessionExists("ses_pre3")
  await SETTLE()
  assert.equal(pending.length, 1)

  const fresh = snap("preflight-recovered")
  pending[0].resolve(fresh)
  await SETTLE()
  assert.equal(h.coordinator.getState().status, "live")
  assert.equal(h.coordinator.getSnapshot(), fresh)
  assert.equal(pending.length, 1)
  assert.equal(h.coordinator.getState().error, undefined)
})

test("incompatible/auth discovery errors map to safe states", async () => {
  const incompatible = createHarness()
  incompatible.setDiscover(async () => {
    throw Object.assign(new Error("raw mismatch"), { code: "incompatible" })
  })
  await incompatible.coordinator.start()
  assert.equal(incompatible.coordinator.getState().error, "incompatible")
  assert.equal(
    incompatible.coordinator.getState().errorMessage,
    "OpenCode service is incompatible",
  )

  const auth = createHarness()
  auth.setDiscover(async () => {
    throw Object.assign(new Error("raw auth"), { code: "auth" })
  })
  await auth.coordinator.start()
  assert.equal(auth.coordinator.getState().error, "auth")
  assert.equal(auth.coordinator.getState().errorMessage, "Authentication failed")
})

test("config discovery errors map to a safe config state", async () => {
  const h = createHarness()
  h.setDiscover(async () => {
    throw Object.assign(new Error("bad config"), { code: "config" })
  })
  await h.coordinator.start()
  const state = h.coordinator.getState()
  assert.equal(state.status, "error")
  assert.equal(state.error, "config")
  assert.equal(state.errorMessage, "Invalid OpenCode configuration")
  assert.doesNotMatch(state.errorMessage ?? "", /bad config/)
})

test("listener exceptions do not break state updates or other listeners", async () => {
  const h = createHarness()
  let secondCalls = 0
  h.coordinator.onDidChange(() => {
    throw new Error("listener boom")
  })
  h.coordinator.onDidChange(() => {
    secondCalls += 1
  })
  await h.coordinator.start()
  await SETTLE()
  assert.equal(secondCalls > 0, true)
  assert.equal(h.coordinator.getState().status, "live")
})

test("dispose while reconnect is pending cancels timers and opens no further streams", async () => {
  const h = createHarness()
  await h.coordinator.start()
  h.streams[0].serverClose("network")
  await SETTLE()
  assert.equal(h.scheduler.pendingCount > 0, true)
  h.coordinator.dispose()
  assert.equal(h.scheduler.pendingCount, 0)
  h.scheduler.advance(60_000)
  await SETTLE()
  assert.equal(h.streams.length, 1)
  // Stored connection/launch info/listeners are cleared; no preflight calls
  // can be made from a disposed coordinator.
  assert.equal(h.coordinator.getLaunchConfig(), undefined)
  const before = h.sessionCalls.length
  h.setSessionExists(async () => "exists")
  assert.equal(await h.coordinator.sessionExists("ses_after_dispose"), "offline")
  assert.equal(h.sessionCalls.length, before)
})

test("dispose aborts in-flight work, clears timers, closes the stream and emits nothing later", async () => {
  const h = createHarness()
  await h.coordinator.start()
  const stream0 = h.streams[0]
  const pending = deferredFetches(h)
  let events = 0
  const subscription = h.coordinator.onDidChange(() => {
    events += 1
  })
  const refreshPromise = h.coordinator.refresh()
  await SETTLE()
  assert.equal(pending.length, 1)
  const inFlight = pending[0]
  const inFlightSignal = h.fetchCalls[1].signal
  assert.equal(inFlightSignal?.aborted, false)
  const eventsBeforeDispose = events

  h.coordinator.dispose()
  assert.equal(inFlightSignal?.aborted, true)
  assert.equal(stream0.closed, true)
  assert.equal(h.scheduler.pendingCount, 0)
  inFlight.resolve(snap("late"))
  await refreshPromise
  await SETTLE()
  assert.equal(events, eventsBeforeDispose)
  subscription.dispose()
  // No timers were re-armed after dispose.
  assert.equal(h.scheduler.pendingCount, 0)
})
