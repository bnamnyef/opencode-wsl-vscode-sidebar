// @spec:opencode-wsl-vscode-sidebar @ac:AC-6 @ac:AC-10
import { test } from "node:test"
import assert from "node:assert/strict"
import * as http from "node:http"
import {
  ApiError,
  fetchInfo,
  fetchSnapshot,
  openEventStream,
  sessionExists,
  type Connection,
  type EventStreamCloseReason,
} from "../../src/core/api.ts"
import type { WireEvent } from "../../src/core/contract.ts"

type ServerFixture = {
  server: http.Server
  connection: Connection
  close: () => Promise<void>
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => void,
  password = "s3cret-password",
): Promise<ServerFixture> {
  const expected = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    if (req.headers.authorization !== expected) {
      res.writeHead(401, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: "unauthorized" }))
      return
    }
    handler(req, res, url)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no server address")
  return {
    server,
    connection: { url: `http://127.0.0.1:${address.port}`, password },
    close: async () => {
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

test("fetchSnapshot sends Basic auth, paginates with cursor and normalizes snapshot", async () => {
  const sessionQueries: Array<{
    limit: string | null
    order: string | null
    parentID: string | null
    archived: string | null
    cursor: string | null
  }> = []
  const fixture = await startServer((req, res, url) => {
    if (url.pathname === "/api/session") {
      sessionQueries.push({
        limit: url.searchParams.get("limit"),
        order: url.searchParams.get("order"),
        parentID: url.searchParams.get("parentID"),
        archived: url.searchParams.get("archived"),
        cursor: url.searchParams.get("cursor"),
      })
      const cursor = url.searchParams.get("cursor")
      const payload =
        cursor === null
          ? {
              data: [
                { id: "s1", projectID: "p1", title: "old", location: { directory: "/a" }, time: { updated: 100 } },
                { id: "child", projectID: "p1", parentID: "s1", location: { directory: "/a" }, time: { updated: 95 } },
                { id: "s4", projectID: "global", location: { directory: "/looks-local" }, time: { updated: 60 } },
              ],
              cursor: { next: "c1" },
            }
          : cursor === "c1"
            ? {
                data: [
                  { id: "s1", projectID: "p1", title: "new", location: { directory: "/a" }, time: { updated: 110 } },
                  { id: "s2", projectID: "p2", title: "two", location: { directory: "/b" }, time: { updated: 90 } },
                  { id: "s3", projectID: "missing", title: "orphan", location: { directory: "/orphan" }, time: { updated: 70 } },
                ],
                cursor: { next: "c2" },
              }
            : cursor === "c2"
              ? {
                  data: [
                    { id: "s2", projectID: "p2", title: "stale two", location: { directory: "/b" }, time: { updated: 80 } },
                    { id: "arch", projectID: "p1", location: { directory: "/a" }, time: { updated: 85, archived: 80 } },
                  ],
                  // Dangling next on a partial page must be ignored.
                  cursor: { next: "dangling" },
                }
              : {
                  data: [],
                }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify(payload))
      return
    }
    if (url.pathname === "/api/project") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify([
          { id: "p1", canonical: "/a", name: " Alpha " },
          { id: "p2", canonical: "/b" },
          { id: "global", canonical: "/" },
        ]),
      )
      return
    }
    if (url.pathname === "/api/session/active") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          data: {
            s1: { type: "running" },
            child: { type: "running" },
            s2: { type: "paused" },
            ghost: { type: "running" },
          },
        }),
      )
      return
    }
    res.writeHead(404)
    res.end()
  })

  try {
    const snapshot = await fetchSnapshot(fixture.connection, { pageSize: 3 })
    assert.deepEqual(
      sessionQueries.map((query) => ({ limit: query.limit, order: query.order, parentID: query.parentID, archived: query.archived, cursor: query.cursor })),
      [
        { limit: "3", order: "desc", parentID: "null", archived: "false", cursor: null },
        { limit: "3", order: null, parentID: null, archived: null, cursor: "c1" },
        { limit: "3", order: null, parentID: null, archived: null, cursor: "c2" },
      ],
    )
    assert.equal(sessionQueries.length, 3)
    assert.deepEqual(snapshot.sessions.map((item) => item.id), ["s1", "s2", "s3"])
    assert.equal(snapshot.sessions[0].title, "new")
    assert.equal(snapshot.sessions[0].time.updated, 110)
    assert.equal(snapshot.sessions[1].title, "two")
    assert.deepEqual(snapshot.projects, [
      { id: "p1", canonical: "/a", name: "Alpha" },
      { id: "p2", canonical: "/b" },
    ])
    assert.deepEqual([...snapshot.runningIDs], ["s1"])
    assert.equal(snapshot.truncated, false)
    assert.ok(snapshot.fetchedAt > 0)
  } finally {
    await fixture.close()
  }
})

test("fetchSnapshot stops at the safety cap and flags truncation only when more may exist", async () => {
  let calls = 0
  let includeNext = true
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname === "/api/session") {
      calls += 1
      res.end(
        JSON.stringify({
          data: [
            { id: "s1", projectID: "p1", location: { directory: "/a" }, time: { updated: 3 } },
            { id: "s2", projectID: "p1", location: { directory: "/a" }, time: { updated: 2 } },
          ],
          ...(includeNext ? { cursor: { next: "more" } } : {}),
        }),
      )
      return
    }
    if (url.pathname === "/api/project") {
      res.end(JSON.stringify([{ id: "p1", canonical: "/a" }]))
      return
    }
    if (url.pathname === "/api/session/active") {
      res.end(JSON.stringify({ data: {} }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    const snapshot = await fetchSnapshot(fixture.connection, { pageSize: 2, maxSessions: 2 })
    assert.equal(calls, 1)
    assert.equal(snapshot.sessions.length, 2)
    assert.equal(snapshot.truncated, true)

    // Exactly at the cap with no next cursor: all rows loaded, not truncated.
    calls = 0
    includeNext = false
    const complete = await fetchSnapshot(fixture.connection, { pageSize: 2, maxSessions: 2 })
    assert.equal(calls, 1)
    assert.equal(complete.sessions.length, 2)
    assert.equal(complete.truncated, false)
  } finally {
    await fixture.close()
  }
})

test("fetchSnapshot follows a dangling next only after a full page, then stops on the empty page", async () => {
  const queries: Array<{ cursor: string | null; order: string | null }> = []
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname === "/api/session") {
      const cursor = url.searchParams.get("cursor")
      queries.push({ cursor, order: url.searchParams.get("order") })
      const payload =
        cursor === null
          ? {
              data: [
                { id: "s1", projectID: "p1", location: { directory: "/a" }, time: { updated: 2 } },
                { id: "s2", projectID: "p1", location: { directory: "/a" }, time: { updated: 1 } },
              ],
              cursor: { next: "page2" },
            }
          : cursor === "page2"
            ? {
                data: [
                  { id: "s3", projectID: "p1", location: { directory: "/a" }, time: { updated: 4 } },
                  { id: "s4", projectID: "p1", location: { directory: "/a" }, time: { updated: 3 } },
                ],
                cursor: { next: "empty-page" },
              }
            : { data: [], cursor: { next: "should-be-ignored" } }
      res.end(JSON.stringify(payload))
      return
    }
    if (url.pathname === "/api/project") {
      res.end(JSON.stringify([{ id: "p1", canonical: "/a" }]))
      return
    }
    if (url.pathname === "/api/session/active") {
      res.end(JSON.stringify({ data: {} }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    const snapshot = await fetchSnapshot(fixture.connection, { pageSize: 2 })
    assert.deepEqual(queries, [
      { cursor: null, order: "desc" },
      { cursor: "page2", order: null },
      { cursor: "empty-page", order: null },
    ])
    assert.equal(snapshot.sessions.length, 4)
    assert.equal(snapshot.truncated, false)
  } finally {
    await fixture.close()
  }
})

test("fetchSnapshot rejects 401 with safe ApiError and fetchInfo validates version", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname === "/api/info") {
      res.end(JSON.stringify({ version: "2.6.7", pid: 7, urls: ["http://127.0.0.1:1", 4] }))
      return
    }
    res.writeHead(500)
    res.end()
  })
  try {
    const bad: Connection = { ...fixture.connection, password: "wrong-secret-password" }
    await assert.rejects(
      () => fetchSnapshot(bad),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "auth")
        assert.equal(error.status, 401)
        assert.doesNotMatch(error.message, /wrong-secret-password/)
        assert.doesNotMatch(error.message, /Authorization/i)
        return true
      },
    )
    assert.deepEqual(await fetchInfo(fixture.connection), {
      version: "2.6.7",
      pid: 7,
      urls: ["http://127.0.0.1:1"],
    })
  } finally {
    await fixture.close()
  }
})

test("fetchInfo throws a safe ApiError when /api/info lacks a version", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname === "/api/info") {
      res.end(JSON.stringify({ pid: 1 }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    await assert.rejects(
      () => fetchInfo(fixture.connection),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "http")
        assert.equal(error.status, 200)
        assert.match(error.message, /invalid OpenCode service info/i)
        return true
      },
    )
  } finally {
    await fixture.close()
  }
})

test("requests preserve a service URL base path prefix (including SSE)", async () => {
  const paths: string[] = []
  const fixture = await startServer((req, res, url) => {
    paths.push(url.pathname)
    if (url.pathname === "/prefix/api/info") {
      res.end(JSON.stringify({ version: "2.6.7" }))
      return
    }
    if (url.pathname === "/prefix/api/event") {
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.write(`data: ${JSON.stringify({ id: "e", type: "project.updated", data: {} })}\n\n`)
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    const prefixed: Connection = {
      url: `${fixture.connection.url}/prefix/`,
      password: fixture.connection.password,
    }
    assert.equal((await fetchInfo(prefixed)).version, "2.6.7")
    const closed = await new Promise<EventStreamCloseReason>((resolve) => {
      openEventStream(prefixed, ["project.updated"], {
        onClosed: (reason) => resolve(reason),
      })
    })
    assert.equal(closed, "eof")
    assert.deepEqual(paths, ["/prefix/api/info", "/prefix/api/event"])
  } finally {
    await fixture.close()
  }
})

test("rejects non-loopback service hosts in its own URL parser", async () => {
  for (const url of [
    "http://example.com:49374",
    "http://10.0.0.2:49374",
    "http://127.0.0.1.evil.com:49374",
    "https://192.168.1.5:49374",
  ]) {
    await assert.rejects(
      () => fetchInfo({ url, password: "pw" }),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "network")
        assert.match(error.message, /loopback/i)
        assert.doesNotMatch(error.message, /pw/)
        return true
      },
    )
  }
})

test("rejects service URLs with embedded credentials before any request", async () => {
  let requests = 0
  const fixture = await startServer((_req, res) => {
    requests += 1
    res.end(JSON.stringify({ version: "2.6.7" }))
  })
  try {
    const port = new URL(fixture.connection.url).port
    for (const url of [
      `http://user:pass@127.0.0.1:${port}/`,
      "http://opencode:secret@localhost:49374",
    ]) {
      await assert.rejects(
        () => fetchInfo({ url, password: "pw" }),
        (error: unknown) => {
          assert.ok(error instanceof ApiError)
          assert.equal(error.kind, "network")
          assert.doesNotMatch(error.message, /user|pass|secret/)
          return true
        },
      )
    }
    assert.equal(requests, 0)
  } finally {
    await fixture.close()
  }
})

test("fetchInfo/fetchSnapshot surface timeout, abort, network and malformed JSON safely", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname === "/api/info") {
      res.end("{broken json")
      return
    }
    if (url.pathname === "/api/session") {
      // never respond; request timeout covers this
      return
    }
    if (url.pathname === "/api/project") {
      res.end(JSON.stringify([]))
      return
    }
    if (url.pathname === "/api/session/active") {
      res.end(JSON.stringify({ data: {} }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    await assert.rejects(
      () => fetchInfo(fixture.connection),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "http")
        assert.match(error.message, /invalid JSON/i)
        return true
      },
    )

    await assert.rejects(
      () => fetchSnapshot(fixture.connection, { timeoutMs: 25 }),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "timeout")
        return true
      },
    )

    const aborted = new AbortController()
    aborted.abort()
    await assert.rejects(
      () => fetchInfo(fixture.connection, { signal: aborted.signal }),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "aborted")
        return true
      },
    )

    const liveAbort = new AbortController()
    const pending = fetchSnapshot(fixture.connection, { signal: liveAbort.signal })
    setTimeout(() => liveAbort.abort(), 10)
    await assert.rejects(
      () => pending,
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "aborted")
        return true
      },
    )

    await assert.rejects(
      () => fetchInfo({ url: "http://127.0.0.1:1", password: "pw" }),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "network")
        return true
      },
    )
  } finally {
    await fixture.close()
  }
})

test("fetchSnapshot rejects responses over the body size cap", async () => {
  const chunk = Buffer.alloc(1024 * 1024, 0x61)
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname === "/api/info") {
      res.writeHead(200, { "Content-Type": "application/json" })
      let sent = 0
      const pump = (): void => {
        while (sent < 66 && !res.destroyed) {
          sent += 1
          if (!res.write(chunk)) {
            res.once("drain", pump)
            return
          }
        }
        if (!res.destroyed) res.end()
      }
      pump()
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    await assert.rejects(
      () => fetchInfo(fixture.connection),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.kind, "http")
        assert.match(error.message, /too large/i)
        return true
      },
    )
  } finally {
    await fixture.close()
  }
})

test("fetchSnapshot stops on cursor cycles/duplicates and flags truncation", async () => {
  let calls = 0
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname === "/api/session") {
      calls += 1
      res.end(
        JSON.stringify({
          data: [
            { id: "s1", projectID: "p1", location: { directory: "/a" }, time: { updated: 1 } },
          ],
          cursor: { next: "loop" },
        }),
      )
      return
    }
    if (url.pathname === "/api/project") {
      res.end(JSON.stringify([{ id: "p1", canonical: "/a" }]))
      return
    }
    if (url.pathname === "/api/session/active") {
      res.end(JSON.stringify({ data: {} }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    const snapshot = await fetchSnapshot(fixture.connection, { pageSize: 1 })
    assert.equal(calls, 2)
    assert.equal(snapshot.truncated, true)
    assert.deepEqual(snapshot.sessions.map((item) => item.id), ["s1"])
  } finally {
    await fixture.close()
  }
})

test("fetchSnapshot with maxSessions=0 still performs a truthful first-page check", async () => {
  let calls = 0
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname === "/api/session") {
      calls += 1
      res.end(
        JSON.stringify({
          data: [{ id: "s1", projectID: "p1", location: { directory: "/a" }, time: { updated: 1 } }],
        }),
      )
      return
    }
    if (url.pathname === "/api/project") {
      res.end(JSON.stringify([{ id: "p1", canonical: "/a" }]))
      return
    }
    if (url.pathname === "/api/session/active") {
      res.end(JSON.stringify({ data: {} }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    const snapshot = await fetchSnapshot(fixture.connection, { maxSessions: 0 })
    assert.equal(calls, 1)
    assert.deepEqual(snapshot.sessions, [])
    assert.equal(snapshot.truncated, true)
  } finally {
    await fixture.close()
  }
})

test("sessionExists maps HTTP/network outcomes without throwing", async () => {
  let requests = 0
  const fixture = await startServer((_req, res, url) => {
    requests += 1
    const id = url.pathname.split("/").pop()
    if (id === "ses_ok") {
      res.end(JSON.stringify({ id: "ses_ok" }))
    } else if (id === "ses_gone") {
      res.writeHead(404)
      res.end()
    } else if (id === "ses_auth") {
      res.writeHead(401)
      res.end()
    } else if (id === "ses_slow") {
      // never respond; request timeout should classify as offline
    } else {
      res.writeHead(500)
      res.end()
    }
  })
  try {
    assert.equal(await sessionExists(fixture.connection, "ses_ok"), "exists")
    assert.equal(await sessionExists(fixture.connection, "ses_gone"), "missing")
    assert.equal(await sessionExists(fixture.connection, "ses_auth"), "offline")
    assert.equal(await sessionExists(fixture.connection, "ses_bad"), "failed")
    assert.equal(await sessionExists(fixture.connection, "ses_slow", { timeoutMs: 30 }), "offline")
    const before = requests
    assert.equal(await sessionExists(fixture.connection, "not-a-session"), "failed")
    assert.equal(requests, before)

    const offline = await sessionExists({ url: "http://127.0.0.1:1", password: "x" }, "ses_ok")
    assert.equal(offline, "offline")
  } finally {
    await fixture.close()
  }
})

test("openEventStream uses repeated types params, parses chunked SSE frames, and closes on EOF", async () => {
  const types = ["session.created", "session.execution.started", "project.updated"]
  let seenTypes: string[] = []
  let seenAccept = ""
  const fixture = await startServer((req, res, url) => {
    if (url.pathname !== "/api/event") {
      res.writeHead(404)
      res.end()
      return
    }
    seenTypes = url.searchParams.getAll("types")
    seenAccept = String(req.headers.accept ?? "")
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    })
    res.write(": heartbeat\n\n")
    res.write(
      `data: ${JSON.stringify({ id: "conn", type: "server.connected", data: {} })}\n\n`,
    )
    const first = `data: ${JSON.stringify({ id: "e1", created: 1, type: "session.created", data: { id: "ses_1" } })}\r\n\r\n`
    const bytes = Buffer.from(first, "utf8")
    // Split mid-line and mid-UTF8 irrelevant here, plus malformed data frame.
    res.write(bytes.subarray(0, 12))
    setTimeout(() => {
      res.write(bytes.subarray(12))
      res.write("data: {broken\n\n")
      res.write(`data: ${JSON.stringify({ id: "e2", type: "project.updated", data: {} })}\n\n`)
      res.end()
    }, 5)
  })

  try {
    const frames: WireEvent[] = []
    const closed: EventStreamCloseReason[] = []
    let opens = 0
    let activity = 0
    const done = new Promise<void>((resolve) => {
      openEventStream(fixture.connection, types, {
        onOpen: () => {
          opens += 1
        },
        onActivity: () => {
          activity += 1
        },
        onFrame: (event) => {
          frames.push(event)
        },
        onClosed: (reason) => {
          closed.push(reason)
          resolve()
        },
      })
    })
    await done
    assert.deepEqual(seenTypes, types)
    assert.match(seenAccept, /text\/event-stream/)
    assert.equal(opens, 1)
    assert.ok(activity >= 1)
    assert.deepEqual(frames.map((frame) => frame.id), ["conn", "e1", "e2"])
    assert.equal(frames[0].type, "server.connected")
    assert.equal(frames[1].type, "session.created")
    assert.deepEqual(closed, ["eof"])
  } finally {
    await fixture.close()
  }
})

test("openEventStream reports auth on 401 and stopped on close without later callbacks", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname !== "/api/event") {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.write(
      `data: ${JSON.stringify({ id: "conn", type: "server.connected", data: {} })}\n\n`,
    )
    res.write(": heartbeat\n\n")
    // keep stream open; client will close it
  })

  try {
    const authClosed: EventStreamCloseReason[] = []
    await new Promise<void>((resolve) => {
      openEventStream({ ...fixture.connection, password: "wrong-password" }, ["session.created"], {
        onOpen: () => assert.fail("onOpen must not fire on 401"),
        onClosed: (reason) => {
          authClosed.push(reason)
          resolve()
        },
      })
    })
    assert.deepEqual(authClosed, ["auth"])

    const frames: WireEvent[] = []
    const closed: EventStreamCloseReason[] = []
    let opens = 0
    let activity = 0
    let stream: { close(): void } | undefined
    await new Promise<void>((resolve) => {
      stream = openEventStream(fixture.connection, ["session.created"], {
        onOpen: () => {
          opens += 1
          resolve()
        },
        onActivity: () => {
          activity += 1
        },
        onFrame: (event) => frames.push(event),
        onClosed: (reason) => closed.push(reason),
      })
    })
    assert.ok(stream)
    const activityAfterOpen = activity
    stream?.close()
    stream?.close()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(opens, 1)
    assert.deepEqual(closed, ["stopped"])
    // server.connected is still forwarded to onFrame; only that frame arrived.
    assert.deepEqual(frames.map((frame) => frame.type), ["server.connected"])
    assert.equal(activity, activityAfterOpen)
  } finally {
    await fixture.close()
  }
})

test("close emits stopped once even with reentrant close and a throwing handler", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname !== "/api/event") {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.write(
      `data: ${JSON.stringify({ id: "conn", type: "server.connected", data: {} })}\n\n`,
    )
    res.write(": heartbeat\n\n")
  })
  try {
    const reasons: EventStreamCloseReason[] = []
    let stream: { close(): void } | undefined
    await new Promise<void>((resolve) => {
      let opened = false
      stream = openEventStream(fixture.connection, ["session.created"], {
        onOpen: () => {
          if (opened) return
          opened = true
          resolve()
        },
        onClosed: (reason) => {
          reasons.push(reason)
          stream?.close()
          throw new Error("handler failure")
        },
      })
    })
    assert.ok(stream)
    stream?.close()
    stream?.close()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(reasons, ["stopped"])
  } finally {
    await fixture.close()
  }
})

test("openEventStream times out when 200 headers arrive without server.connected", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname !== "/api/event") {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    // Heartbeats are activity, but they do not prove the subscription.
    res.write(": heartbeat\n\n")
  })
  try {
    const reasons: EventStreamCloseReason[] = []
    let opens = 0
    await new Promise<void>((resolve) => {
      openEventStream(
        fixture.connection,
        ["session.created"],
        {
          onOpen: () => {
            opens += 1
          },
          onClosed: (reason) => {
            reasons.push(reason)
            resolve()
          },
        },
        { connectTimeoutMs: 200, subscribeTimeoutMs: 30 },
      )
    })
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(opens, 0)
    assert.deepEqual(reasons, ["timeout"])
  } finally {
    await fixture.close()
  }
})

test("openEventStream immediate close after headers emits stopped without onOpen", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname !== "/api/event") {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.write(": heartbeat\n\n")
  })
  try {
    const reasons: EventStreamCloseReason[] = []
    let opens = 0
    let stream: { close(): void } | undefined
    await new Promise<void>((resolve) => {
      stream = openEventStream(
        fixture.connection,
        ["session.created"],
        {
          onOpen: () => {
            opens += 1
          },
          onActivity: () => resolve(),
          onClosed: (reason) => reasons.push(reason),
        },
        { connectTimeoutMs: 200, subscribeTimeoutMs: 500 },
      )
    })
    stream?.close()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(opens, 0)
    assert.deepEqual(reasons, ["stopped"])
  } finally {
    await fixture.close()
  }
})

test("openEventStream clears the connect timer once headers arrive", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname !== "/api/event") {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.write(": heartbeat\n\n")
    // Confirmation arrives after the short connect deadline but inside the
    // subscription deadline.
    setTimeout(() => {
      res.write(
        `data: ${JSON.stringify({ id: "conn", type: "server.connected", data: {} })}\n\n`,
      )
    }, 80)
  })
  try {
    const reasons: EventStreamCloseReason[] = []
    let opens = 0
    let stream: { close(): void } | undefined
    await new Promise<void>((resolve) => {
      stream = openEventStream(
        fixture.connection,
        ["session.created"],
        {
          onOpen: () => {
            opens += 1
            resolve()
          },
          onClosed: (reason) => reasons.push(reason),
        },
        { connectTimeoutMs: 30, subscribeTimeoutMs: 500 },
      )
    })
    assert.equal(opens, 1)
    stream?.close()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(reasons, ["stopped"])
  } finally {
    await fixture.close()
  }
})

test("openEventStream has no idle timeout after server.connected and opens once", async () => {
  const fixture = await startServer((_req, res, url) => {
    if (url.pathname !== "/api/event") {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    const connected = `data: ${JSON.stringify({ id: "conn", type: "server.connected", data: {} })}\n\n`
    res.write(connected)
    setTimeout(() => {
      res.write(
        `data: ${JSON.stringify({ id: "conn2", type: "server.connected", data: {} })}\n\n`,
      )
    }, 50)
  })
  try {
    const reasons: EventStreamCloseReason[] = []
    const frames: WireEvent[] = []
    let opens = 0
    let stream: { close(): void } | undefined
    await new Promise<void>((resolve) => {
      stream = openEventStream(
        fixture.connection,
        ["session.created"],
        {
          onOpen: () => {
            opens += 1
            resolve()
          },
          onFrame: (event) => frames.push(event),
          onClosed: (reason) => reasons.push(reason),
        },
        { connectTimeoutMs: 500, subscribeTimeoutMs: 20 },
      )
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(opens, 1)
    assert.deepEqual(reasons, [])
    assert.deepEqual(frames.map((frame) => frame.id), ["conn", "conn2"])
    stream?.close()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(reasons, ["stopped"])
  } finally {
    await fixture.close()
  }
})
