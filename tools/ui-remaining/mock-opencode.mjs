#!/usr/bin/env node
/**
 * Deterministic mock OpenCode HTTP/SSE service for tools/ui-remaining.
 *
 * Node 24 built-ins only. Listens on 127.0.0.1:${PORT:-49831}, requires
 * HTTP Basic auth (opencode / fixture-secret-password), and serves one fixed
 * WSL-path project/session fixture. Never touches a real OpenCode service.
 */
import http from "node:http"
import { Buffer } from "node:buffer"

const HOST = "127.0.0.1"
const PORT = Number(process.env.PORT ?? "49831")
const AUTH_USERNAME = "opencode"
const AUTH_PASSWORD = "fixture-secret-password"
const AUTH_HEADER =
  "Basic " + Buffer.from(`${AUTH_USERNAME}:${AUTH_PASSWORD}`, "utf8").toString("base64")

const PROJECT = {
  id: "p-ui-1",
  canonical: "/tmp/opencode/ui-remaining/ui-remaining-workspace",
  name: "ui-fixture",
}

const SESSION = {
  id: "ses_uiremain0000000000000001",
  projectID: "p-ui-1",
  title: "UI fixture session",
  location: { directory: "/tmp/opencode/ui-remaining/ui-remaining-workspace" },
  time: { updated: 1800000000000 },
}

/** @type {Set<{ res: import("node:http").ServerResponse, timer: NodeJS.Timeout | null }>} */
const streams = new Set()

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  })
  res.end(body)
}

function sendUnauthorized(res) {
  res.writeHead(401, {
    "Content-Type": "application/json; charset=utf-8",
    "WWW-Authenticate": 'Basic realm="opencode"',
    "Cache-Control": "no-store",
  })
  res.end(JSON.stringify({ error: "unauthorized" }))
}

function openEventStream(req, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  })
  res.write('data: {"type":"server.connected"}\n\n')

  const entry = { res, timer: null }
  entry.timer = setInterval(() => {
    if (res.writableEnded || res.destroyed) return
    res.write(": heartbeat\n\n")
  }, 5000)
  streams.add(entry)

  const cleanup = () => {
    if (entry.timer !== null) {
      clearInterval(entry.timer)
      entry.timer = null
    }
    streams.delete(entry)
  }
  req.on("close", cleanup)
  res.on("close", cleanup)
  res.on("error", cleanup)
}

const server = http.createServer((req, res) => {
  try {
    if (req.headers.authorization !== AUTH_HEADER) {
      sendUnauthorized(res)
      return
    }

    const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`)
    const pathname = url.pathname

    if (req.method !== "GET") {
      sendJson(res, 404, { error: "not found" })
      return
    }

    if (pathname === "/api/info") {
      sendJson(res, 200, { version: "2.6.7", pid: 4242 })
      return
    }

    if (pathname === "/api/session/active") {
      sendJson(res, 200, { data: {} })
      return
    }

    if (pathname === "/api/session") {
      // Ignore pagination parameters; single terminal page.
      sendJson(res, 200, {
        data: [SESSION],
        cursor: { previous: null, next: null },
      })
      return
    }

    if (pathname === "/api/project") {
      sendJson(res, 200, [PROJECT])
      return
    }

    if (pathname === "/api/event") {
      openEventStream(req, res)
      return
    }

    if (pathname.startsWith("/api/session/")) {
      const rawID = pathname.slice("/api/session/".length)
      let id
      try {
        id = decodeURIComponent(rawID)
      } catch {
        sendJson(res, 404, { error: "not found" })
        return
      }
      if (id === SESSION.id) {
        sendJson(res, 200, SESSION)
      } else {
        sendJson(res, 404, { error: "not found" })
      }
      return
    }

    sendJson(res, 404, { error: "not found" })
  } catch (error) {
    if (!res.headersSent) {
      sendJson(res, 500, { error: "internal mock error" })
    } else {
      try {
        res.destroy()
      } catch {
        // ignore
      }
    }
    console.error("[mock-opencode] request error:", error instanceof Error ? error.message : error)
  }
})

let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  for (const entry of streams) {
    if (entry.timer !== null) clearInterval(entry.timer)
    try {
      entry.res.destroy()
    } catch {
      // ignore
    }
  }
  streams.clear()
  try {
    server.close(() => process.exit(0))
    server.closeAllConnections?.()
  } catch {
    process.exit(0)
  }
  const fallback = setTimeout(() => process.exit(0), 1000)
  fallback.unref()
}

process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)

server.on("error", (error) => {
  console.error(
    `[mock-opencode] server error on ${HOST}:${PORT}:`,
    error instanceof Error ? error.message : error,
  )
  process.exit(1)
})

server.listen(PORT, HOST, () => {
  console.log(`[mock-opencode] listening on http://${HOST}:${PORT}`)
})
