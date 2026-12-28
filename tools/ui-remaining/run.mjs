#!/usr/bin/env node
/**
 * tools/ui-remaining runner — 阶段 4：测试 1「空区占位行」+ 测试 2「离线/降级不清理」+ 测试 3「stale 行右键菜单」+ 测试 4「点击会话启动终端」。
 *
 * Flow (stage 1 + stage 2 + stage 3 + stage 4):
 *   isolated VS Code profile/extensions in Windows Temp
 *   + mock OpenCode service on 127.0.0.1:49831
 *   + install release/opencode-wsl-vscode-sidebar.vsix via Windows code.cmd
 *   + launch isolated WSL remote window with CDP port
 *   + open OpenCode view via activity bar / command palette
 *   + test 1: CDP assert Windows placeholder + ui-fixture project, no WSL
 *             placeholder; save evidence/01-empty-section.png
 *   + test 2: close isolated window, seed globalState pins via node:sqlite,
 *             relaunch and assert live stale rows (02-stale-live.png),
 *             stop mock and assert offline/degraded hides stale rows without
 *             clearing DB pins (03-offline-hidden.png), restart mock, trigger
 *             Retry via UI and assert recovery keeps stale rows/DB pins
 *             (04-recovered.png)
 *   + test 3: in the same recovered window, right-click the stale project
 *             row via CDP, select the unique "Remove Stale Pin" menu item
 *             with {ENTER} (fallback {DOWN}{ENTER}), assert DB pins become
 *             empty and stale rows disappear; save 05-stale-removed.png
 *   + test 4: in the same live window, clear terminal-marker.log, expand
 *             ui-fixture if needed, click the "UI fixture session" row via
 *             CDP, poll terminal-marker.log for "--session <id>" and poll
 *             isolated profile workspaceStorage/<hash>/state.vscdb for
 *             lastSessionID === <id>; save 06-session-terminal.png
 *   + finally close only the isolated window, stop mock, kill and verify stub
 *
 * P1 does not run the GUI; the aggregator runs this script serially.
 * Node 24+ is required (global fetch/WebSocket + node:sqlite).
 */
import fs from "node:fs"
import path from "node:path"
import net from "node:net"
import { spawn, spawnSync, execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { Buffer } from "node:buffer"
import { DatabaseSync } from "node:sqlite"

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TOOLS_DIR, "..", "..")
const TMP_ROOT = "/tmp/opencode/ui-remaining"
const WORKSPACE = process.env.UI_REMAINING_WORKSPACE || `${TMP_ROOT}/ui-remaining-workspace`
const FAKE_OPENCODE = `${TMP_ROOT}/fake-opencode.sh`
const TERMINAL_MARKER_LOG = `${TMP_ROOT}/terminal-marker.log`
const STATE_DIR = process.env.UI_REMAINING_STATE_DIR || `${TMP_ROOT}/state`
const SERVICE_JSON = `${STATE_DIR}/opencode/service.json`
const EVIDENCE_DIR = `${TMP_ROOT}/evidence`
const OPENCODE_PORT = Number(process.env.UI_REMAINING_OPENCODE_PORT || "49831")
const CDP_PORT = Number(process.env.UI_REMAINING_CDP_PORT || "9333")
const DISTRO = process.env.UI_REMAINING_DISTRO || "WSLU2404"
const TITLE_SUBSTR = process.env.UI_REMAINING_TITLE || path.posix.basename(WORKSPACE)
const VSIX_SOURCE =
  process.env.UI_REMAINING_VSIX ||
  path.join(REPO_ROOT, "release", "opencode-wsl-vscode-sidebar.vsix")
const CODE_EXE = process.env.UI_REMAINING_CODE_EXE || ""
const CODE_CMD = process.env.UI_REMAINING_CODE_CMD || ""

const EXTENSION_STORAGE_KEY = "lobmag.opencode-wsl-vscode-sidebar"
const PREFS_STORAGE_KEY = "opencodeProjects.prefs"
const PINS_STORAGE_KEY = "opencodeProjects.pins"
const STALE_PROJECT_KEY = "/mnt/d/__stale_ui_fixture__"
const STALE_SESSION_ID = "ses_stalefixture000000000001"
const FIXTURE_PROJECT_NAME = "ui-fixture"
const FIXTURE_SESSION_TITLE = "UI fixture session"
const FIXTURE_SESSION_ID = "ses_uiremain0000000000000001"
const STALE_PROJECT_LABEL_RE = /失效的置顶项目|Stale pinned project/i
const STALE_SESSION_LABEL_RE = /失效的置顶会话|Stale pinned session/i
const OFFLINE_LABEL_RE = /已离线|Offline|OpenCode 不可用|OpenCode unavailable/i
const RETRY_LABEL_RE = /重试|Retry/i

const WIN_TEMP_WIN = process.env.UI_REMAINING_WIN_TEMP || "C:\\Users\\admin\\AppData\\Local\\Temp"
let WIN_TEMP_WSL = process.env.UI_REMAINING_WIN_TEMP_WSL || ""
if (!WIN_TEMP_WSL) {
  try {
    WIN_TEMP_WSL = execFileSync("wslpath", ["-u", WIN_TEMP_WIN], { encoding: "utf8" }).trim()
  } catch {
    // fall back below
  }
  if (!WIN_TEMP_WSL) {
    const match = /^([A-Za-z]):\\(.*)$/.exec(WIN_TEMP_WIN)
    if (match) {
      WIN_TEMP_WSL = `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, "/")}`
    }
  }
}

const PROFILE_WIN = path.win32.join(WIN_TEMP_WIN, "ui-remaining-profile")
const EXT_WIN = path.win32.join(WIN_TEMP_WIN, "ui-remaining-ext")
const TOOLS_WIN_DIR = path.win32.join(WIN_TEMP_WIN, "ui-remaining-tools")
const WIN_PS1_WIN = path.win32.join(TOOLS_WIN_DIR, "win.ps1")
const VSIX_WIN = path.win32.join(TOOLS_WIN_DIR, "opencode-wsl-vscode-sidebar.vsix")

const WIN_TEMP_WSL_NORM = WIN_TEMP_WSL.replace(/\\/g, "/")
const PROFILE_WSL = path.posix.join(WIN_TEMP_WSL_NORM, "ui-remaining-profile")
const EXT_WSL = path.posix.join(WIN_TEMP_WSL_NORM, "ui-remaining-ext")
const TOOLS_WIN_WSL = path.posix.join(WIN_TEMP_WSL_NORM, "ui-remaining-tools")
const WIN_PS1_WSL = path.posix.join(TOOLS_WIN_WSL, "win.ps1")
const VSIX_COPY_WSL = path.posix.join(TOOLS_WIN_WSL, "opencode-wsl-vscode-sidebar.vsix")
const GLOBAL_STATE_DB = path.join(PROFILE_WSL, "User", "globalStorage", "state.vscdb")

/** @type {import("node:child_process").ChildProcess | null} */
let mockChild = null
let mockLogs = ""
/** @type {Awaited<ReturnType<typeof connectCdp>> | null} */
let cdp = null
/** @type {{ name: string, status: "PASS" | "FAIL", detail: string }[]} */
const results = []
let activeTestName = "test1 空区占位行"
let activeTestSlug = "test1"
let lastRightClick = null

function log(message) {
  console.log(`[ui-remaining] ${message}`)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(label, timeoutMs, check, intervalMs = 250) {
  const start = Date.now()
  let lastError = null
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(intervalMs)
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : ""
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`)
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port })
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(600)
    socket.once("connect", () => done(true))
    socket.once("timeout", () => done(false))
    socket.once("error", () => done(false))
  })
}

function codePathArgs() {
  const args = []
  if (CODE_EXE) args.push("-CodeExe", CODE_EXE)
  if (CODE_CMD) args.push("-CodeCmd", CODE_CMD)
  return args
}

function runWin(action, extraArgs = [], options = {}) {
  const winSh = path.join(TOOLS_DIR, "win.sh")
  const args = [
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    WIN_PS1_WIN,
    "-Action",
    action,
    ...extraArgs,
  ]
  log(`[win] ${action}${extraArgs.length > 0 ? ` ${extraArgs.join(" ")}` : ""}`)
  const res = spawnSync(winSh, args, {
    encoding: "utf8",
    timeout: options.timeoutMs ?? 30000,
    maxBuffer: 8 * 1024 * 1024,
    env: process.env,
  })
  if (res.error) {
    throw new Error(`win.ps1 ${action} failed to start: ${res.error.message}`)
  }
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  }
}

function assertWin(action, res, options = {}) {
  const combined = `${res.stdout}\n${res.stderr}`.trim()
  if (res.status !== 0) {
    throw new Error(`win.ps1 ${action} exited ${res.status}: ${combined.slice(-1500)}`)
  }
  const allowed = options.allowed ?? []
  if (allowed.length > 0 && !allowed.some((pattern) => pattern.test(res.stdout))) {
    throw new Error(`win.ps1 ${action} unexpected output: ${combined.slice(-1500)}`)
  }
  return res.stdout.trim()
}

function writeFileModes(filePath, content, mode) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, { mode })
  fs.chmodSync(filePath, mode)
}

function decodeMementoText(value) {
  if (typeof value === "string") return value
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8")
  if (value instanceof ArrayBuffer) return Buffer.from(value).toString("utf8")
  return String(value)
}

function parseMementoObject(text) {
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function withSqliteRetry(label, fn) {
  let lastError = null
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      return fn()
    } catch (error) {
      lastError = error
      const message = error instanceof Error ? error.message : String(error)
      if (!/locked|busy/i.test(message)) throw error
      log(`[sqlite] ${label} busy, retrying (${attempt + 1}/8): ${message}`)
      sleepSync(300)
    }
  }
  throw lastError
}

/**
 * Read the extension-scoped JSON map stored in VS Code's ItemTable under key
 * `lobmag.opencode-wsl-vscode-sidebar`.
 */
function readExtensionMemento(dbPath) {
  if (!fs.existsSync(dbPath)) return {}
  return withSqliteRetry("read globalState", () => {
    const db = new DatabaseSync(dbPath)
    try {
      db.exec("PRAGMA busy_timeout = 5000")
      const hasTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ItemTable'")
        .get()
      if (!hasTable) return {}
      const row = db
        .prepare("SELECT value FROM ItemTable WHERE key = ?")
        .get(EXTENSION_STORAGE_KEY)
      if (!row || row.value === undefined || row.value === null) return {}
      return parseMementoObject(decodeMementoText(row.value))
    } finally {
      db.close()
    }
  })
}

/**
 * Read-modify-write the extension-scoped JSON map for an isolated profile DB.
 * Creates ItemTable/row when missing and preserves unrelated keys in the map.
 */
function updateExtensionMemento(dbPath, mutate) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  return withSqliteRetry("write globalState", () => {
    const db = new DatabaseSync(dbPath)
    try {
      db.exec("PRAGMA busy_timeout = 5000")
      db.exec(
        "CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)",
      )
      const row = db
        .prepare("SELECT value FROM ItemTable WHERE key = ?")
        .get(EXTENSION_STORAGE_KEY)
      const state =
        row && row.value !== undefined && row.value !== null
          ? parseMementoObject(decodeMementoText(row.value))
          : {}
      mutate(state)
      db.prepare("INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)").run(
        EXTENSION_STORAGE_KEY,
        JSON.stringify(state),
      )
      return state
    } finally {
      db.close()
    }
  })
}

function seedStalePinsFixture() {
  const state = updateExtensionMemento(GLOBAL_STATE_DB, (memento) => {
    const existingPrefs = memento[PREFS_STORAGE_KEY]
    if (
      !existingPrefs ||
      typeof existingPrefs !== "object" ||
      Array.isArray(existingPrefs) ||
      !Array.isArray(existingPrefs.expanded) ||
      typeof existingPrefs.showAll !== "boolean"
    ) {
      memento[PREFS_STORAGE_KEY] = { expanded: [], showAll: false }
    }
    memento[PINS_STORAGE_KEY] = {
      version: 1,
      projects: [STALE_PROJECT_KEY],
      sessions: [STALE_SESSION_ID],
    }
  })
  log(
    `seeded ${EXTENSION_STORAGE_KEY}: prefs=${JSON.stringify(state[PREFS_STORAGE_KEY])} pins=${JSON.stringify(state[PINS_STORAGE_KEY])}`,
  )
  assertStalePinsPreserved("seed")
  return state
}

function assertStalePinsPreserved(stage) {
  const state = readExtensionMemento(GLOBAL_STATE_DB)
  const pins = state[PINS_STORAGE_KEY]
  const projects = pins && Array.isArray(pins.projects) ? pins.projects : null
  const sessions = pins && Array.isArray(pins.sessions) ? pins.sessions : null
  const ok =
    pins &&
    pins.version === 1 &&
    projects !== null &&
    sessions !== null &&
    projects.length === 1 &&
    projects[0] === STALE_PROJECT_KEY &&
    sessions.length === 1 &&
    sessions[0] === STALE_SESSION_ID
  if (!ok) {
    throw new Error(
      `DB pins were not preserved at ${stage}: expected projects=[${STALE_PROJECT_KEY}] sessions=[${STALE_SESSION_ID}]; actual extension state=${JSON.stringify(state)}`,
    )
  }
  log(
    `DB pins preserved at ${stage}: projects=${JSON.stringify(projects)} sessions=${JSON.stringify(sessions)}`,
  )
  return state
}

function hasStaleRowsText(text) {
  return STALE_PROJECT_LABEL_RE.test(text) && STALE_SESSION_LABEL_RE.test(text)
}

function hasAnyStaleLabelText(text) {
  return STALE_PROJECT_LABEL_RE.test(text) || STALE_SESSION_LABEL_RE.test(text)
}

function isPinsEmpty(pins) {
  return Boolean(
    pins &&
      pins.version === 1 &&
      Array.isArray(pins.projects) &&
      pins.projects.length === 0 &&
      Array.isArray(pins.sessions) &&
      pins.sessions.length === 0,
  )
}

function readPinsSnapshot() {
  const state = readExtensionMemento(GLOBAL_STATE_DB)
  return { state, pins: state[PINS_STORAGE_KEY] }
}

function isStaleProjectRowText(text) {
  return text.includes(STALE_PROJECT_KEY) || STALE_PROJECT_LABEL_RE.test(text)
}

function listWorkspaceStateDbs() {
  const roots = [
    path.join(PROFILE_WSL, "User", "workspaceStorage"),
    path.join(PROFILE_WSL, "workspaceStorage"),
  ]
  const found = new Set()
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    let entries
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dbPath = path.join(root, entry.name, "state.vscdb")
      if (fs.existsSync(dbPath)) found.add(dbPath)
    }
  }
  return [...found]
}

function readWorkspaceExtensionMemento(dbPath) {
  return withSqliteRetry("read workspaceState", () => {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      db.exec("PRAGMA busy_timeout = 5000")
      const hasTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ItemTable'")
        .get()
      if (!hasTable) return {}
      const row = db
        .prepare("SELECT value FROM ItemTable WHERE key = ?")
        .get(EXTENSION_STORAGE_KEY)
      if (!row || row.value === undefined || row.value === null) return {}
      return parseMementoObject(decodeMementoText(row.value))
    } finally {
      db.close()
    }
  })
}

function readWorkspaceSessionEntries() {
  const entries = []
  for (const dbPath of listWorkspaceStateDbs()) {
    try {
      entries.push({ dbPath, state: readWorkspaceExtensionMemento(dbPath), error: null })
    } catch (error) {
      try {
        entries.push({ dbPath, state: readExtensionMemento(dbPath), error: null })
      } catch (fallbackError) {
        entries.push({
          dbPath,
          state: {},
          error:
            fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
        })
      }
    }
  }
  return entries
}

function findWorkspaceLastSession() {
  const entries = readWorkspaceSessionEntries()
  const match = entries.find(
    (entry) => entry.state && entry.state.lastSessionID === FIXTURE_SESSION_ID,
  )
  return { found: Boolean(match), entries, match: match || null }
}

function readTerminalMarkerText() {
  try {
    return fs.existsSync(TERMINAL_MARKER_LOG)
      ? fs.readFileSync(TERMINAL_MARKER_LOG, "utf8")
      : null
  } catch {
    return null
  }
}

async function prepare() {
  if (!WIN_TEMP_WSL_NORM) {
    throw new Error(`Could not map Windows temp path to WSL: ${WIN_TEMP_WIN}`)
  }
  log(`windows temp: ${WIN_TEMP_WIN} -> ${WIN_TEMP_WSL_NORM}`)
  log(`isolated profile: ${PROFILE_WIN}`)
  log(`isolated extensions: ${EXT_WIN}`)

  // Preserve existing evidence (e.g. 01-empty-section.png from an earlier run);
  // only clear stage-2 outputs that this run will overwrite.
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true })
  for (const name of [
    "02-stale-live.png",
    "03-offline-hidden.png",
    "04-recovered.png",
    "05-stale-removed.png",
    "06-session-terminal.png",
    "failure-test1.png",
    "failure-test2.png",
    "failure-test3.png",
    "failure-test3-screen.png",
    "failure-test4.png",
  ]) {
    fs.rmSync(path.join(EVIDENCE_DIR, name), { force: true })
  }
  fs.mkdirSync(WORKSPACE, { recursive: true })
  fs.rmSync(TERMINAL_MARKER_LOG, { force: true })
  fs.mkdirSync(path.join(STATE_DIR, "opencode"), { recursive: true })

  const fakeOpencode = `#!/bin/sh
printf '%s\\n' "$*" >> ${TERMINAL_MARKER_LOG}
echo "[fake-opencode] fixture line: $*"
sleep 300 &
child=$!
trap 'kill "$child" 2>/dev/null; exit 0' TERM INT
wait "$child"
`
  writeFileModes(FAKE_OPENCODE, fakeOpencode, 0o755)
  fs.writeFileSync(
    SERVICE_JSON,
    `${JSON.stringify(
      {
        id: "ui-fixture",
        version: "2.6.7",
        pid: 4242,
        url: `http://127.0.0.1:${OPENCODE_PORT}`,
        password: "fixture-secret-password",
      },
      null,
      2,
    )}\n`,
  )

  fs.mkdirSync(TOOLS_WIN_WSL, { recursive: true })
  fs.copyFileSync(path.join(TOOLS_DIR, "win.ps1"), WIN_PS1_WSL)
  fs.copyFileSync(VSIX_SOURCE, VSIX_COPY_WSL)

  // Close a leftover isolated window from an interrupted run (only matching title).
  try {
    const staleClose = runWin(
      "close",
      ["-Title", TITLE_SUBSTR, "-TimeoutMs", "12000"],
      { timeoutMs: 20000 },
    )
    log(`[prepare] stale isolated window close: ${staleClose.stdout.trim() || staleClose.status}`)
    if (staleClose.status === 0 && /CLOSED/.test(staleClose.stdout)) {
      try {
        await waitFor(
          "CDP port released after stale isolated window close",
          10000,
          async () => !(await isPortOpen(CDP_PORT)),
          250,
        )
      } catch (error) {
        log(`[prepare] CDP port release wait: ${error.message}`)
      }
      await sleep(500)
    }
  } catch (error) {
    log(`[prepare] stale window close skipped: ${error.message}`)
  }

  fs.rmSync(PROFILE_WSL, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  fs.rmSync(EXT_WSL, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  const profileUserDir = path.join(PROFILE_WSL, "User")
  fs.mkdirSync(profileUserDir, { recursive: true })

  const settings = {
    "opencodeProjects.opencodePath": FAKE_OPENCODE,
    "opencodeProjects.distro": DISTRO,
    "workbench.startupEditor": "none",
    "workbench.welcomePage.walkthroughs.openOnInstall": false,
    "workbench.tips.enabled": false,
    "security.workspace.trust.enabled": false,
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "extensions.autoUpdate": false,
    "extensions.ignoreRecommendations": true,
  }
  fs.writeFileSync(
    path.join(profileUserDir, "settings.json"),
    `${JSON.stringify(settings, null, 2)}\n`,
  )
}

function startMock() {
  const child = spawn(process.execPath, [path.join(TOOLS_DIR, "mock-opencode.mjs")], {
    env: { ...process.env, PORT: String(OPENCODE_PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  })
  mockChild = child
  mockLogs = ""
  const collect = (chunk) => {
    mockLogs = (mockLogs + String(chunk)).slice(-4000)
  }
  child.stdout.on("data", collect)
  child.stderr.on("data", collect)
  child.on("exit", (code, signal) => {
    if (mockChild === child) mockChild = null
    collect(`\n[mock exit code=${code} signal=${signal}]`)
  })
  return child
}

async function waitMockReady(timeoutMs = 10000) {
  const auth = "Basic " + Buffer.from("opencode:fixture-secret-password", "utf8").toString("base64")
  try {
    await waitFor(
      "mock OpenCode /api/info",
      timeoutMs,
      async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${OPENCODE_PORT}/api/info`, {
            headers: { Authorization: auth },
            signal: AbortSignal.timeout(1000),
          })
          if (!res.ok) return false
          const data = await res.json()
          return Boolean(data && data.version === "2.6.7" && data.pid === 4242)
        } catch {
          return false
        }
      },
      200,
    )
  } catch (error) {
    throw new Error(`${error.message}; mock logs: ${mockLogs.trim() || "(none)"}`)
  }
}

async function stopMock() {
  const child = mockChild
  if (!child) return
  if (child.exitCode === null) {
    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      child.once("exit", finish)
      try {
        child.kill("SIGTERM")
      } catch {
        finish()
      }
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
        finish()
      }, 3000)
      timer.unref()
    })
  }
  mockChild = null
  await waitFor(
    "mock OpenCode port closed",
    5000,
    async () => !(await isPortOpen(OPENCODE_PORT)),
    150,
  )
}

async function fetchJson(url, timeoutMs = 2000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

async function waitForCdpTarget(timeoutMs) {
  return waitFor(
    `CDP page target containing "${TITLE_SUBSTR}"`,
    timeoutMs,
    async () => {
      let targets
      try {
        targets = await fetchJson(`http://127.0.0.1:${CDP_PORT}/json`, 1500)
      } catch {
        return false
      }
      if (!Array.isArray(targets)) return false
      const pages = targets.filter(
        (t) => t && t.type === "page" && typeof t.webSocketDebuggerUrl === "string",
      )
      const byTitle = pages.find(
        (t) => typeof t.title === "string" && t.title.includes(TITLE_SUBSTR),
      )
      if (byTitle) return byTitle
      const byUrl = pages.find(
        (t) => typeof t.url === "string" && t.url.includes(TITLE_SUBSTR),
      )
      return byUrl || false
    },
    500,
  )
}

async function connectCdp() {
  const target = await waitForCdpTarget(60000)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP WebSocket open timeout")), 10000)
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer)
        reject(new Error("CDP WebSocket open failed"))
      },
      { once: true },
    )
  })

  let nextId = 0
  const pending = new Map()
  let closed = false

  ws.addEventListener("message", async (event) => {
    let raw = event.data
    try {
      if (typeof raw !== "string") {
        if (raw && typeof raw.text === "function") raw = await raw.text()
        else if (raw instanceof ArrayBuffer) raw = Buffer.from(raw).toString("utf8")
        else raw = String(raw)
      }
      const message = JSON.parse(raw)
      if (typeof message.id !== "number") return
      const waiter = pending.get(message.id)
      if (!waiter) return
      pending.delete(message.id)
      clearTimeout(waiter.timer)
      if (message.error) {
        waiter.reject(
          new Error(
            `CDP ${waiter.method}: ${message.error.message || JSON.stringify(message.error)}`,
          ),
        )
      } else {
        waiter.resolve(message.result)
      }
    } catch {
      // ignore non-JSON/event frames
    }
  })

  ws.addEventListener("close", () => {
    closed = true
    for (const [id, waiter] of pending) {
      clearTimeout(waiter.timer)
      pending.delete(id)
      waiter.reject(new Error(`CDP connection closed while waiting for ${waiter.method}`))
    }
  })

  const send = (method, params = {}, timeoutMs = 15000) =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error(`CDP connection closed (${method})`))
        return
      }
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer, method })
      try {
        ws.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        clearTimeout(timer)
        pending.delete(id)
        reject(error)
      }
    })

  const evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (response.exceptionDetails) {
      const description =
        response.exceptionDetails.exception?.description ||
        response.exceptionDetails.text ||
        "evaluation exception"
      throw new Error(`Runtime.evaluate failed: ${description}`)
    }
    return response.result ? response.result.value : undefined
  }

  try {
    await send("Page.enable", {}, 5000)
  } catch {
    // Page.enable is optional for evaluate/screenshot in Electron targets.
  }

  const getBodyText = async () => {
    const value = await evaluate(
      `(() => (document.body ? document.body.innerText : ""))()`,
    )
    return typeof value === "string" ? value : ""
  }

  const getRows = async () => {
    const value = await evaluate(`(() => {
      const out = [];
      for (const el of document.querySelectorAll(".monaco-list-row")) {
        const r = el.getBoundingClientRect();
        if (r.width < 10 || r.height < 8) continue;
        if (r.bottom <= 0 || r.right <= 0 || r.top >= window.innerHeight || r.left >= window.innerWidth) continue;
        const style = window.getComputedStyle(el);
        if (style.visibility === "hidden" || style.display === "none") continue;
        const text = ((el.innerText || el.textContent || "") + " " + (el.getAttribute("aria-label") || "")).replace(/\\s+/g, " ").trim();
        out.push({
          text,
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height
        });
      }
      return out;
    })()`)
    return Array.isArray(value) ? value : []
  }

  return {
    target,
    send,
    evaluate,
    getBodyText,
    getRows,
    close() {
      closed = true
      try {
        ws.close()
      } catch {
        // ignore
      }
    },
  }
}

async function dispatchClick(targetCdp, x, y, button = "left") {
  const buttons = button === "right" ? 2 : 1
  await targetCdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: "none",
    buttons: 0,
  })
  await sleep(80)
  await targetCdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button,
    buttons,
    clickCount: 1,
  })
  await sleep(60)
  await targetCdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button,
    buttons: 0,
    clickCount: 1,
  })
  await sleep(60)
}

async function captureScreenshot(targetCdp, filename) {
  const response = await targetCdp.send(
    "Page.captureScreenshot",
    { format: "png", fromSurface: true },
    20000,
  )
  if (!response || typeof response.data !== "string") {
    throw new Error("Page.captureScreenshot returned no image data")
  }
  const outputPath = path.join(EVIDENCE_DIR, filename)
  fs.writeFileSync(outputPath, Buffer.from(response.data, "base64"))
  return outputPath
}

async function captureFullScreenEvidence(filename) {
  if (!fs.existsSync(WIN_PS1_WSL)) return null
  const winPath = path.win32.join(TOOLS_WIN_DIR, filename)
  const res = runWin("screenshot", ["-Out", winPath], { timeoutMs: 20000 })
  const combined = `${res.stdout}\n${res.stderr}`.trim()
  if (res.status !== 0) {
    throw new Error(`win.ps1 screenshot exited ${res.status}: ${combined.slice(-800)}`)
  }
  const source = path.posix.join(TOOLS_WIN_WSL, filename)
  if (!fs.existsSync(source)) {
    throw new Error(`full-screen screenshot was not written at ${source}`)
  }
  const dest = path.join(EVIDENCE_DIR, filename)
  fs.copyFileSync(source, dest)
  fs.rmSync(source, { force: true })
  return dest
}

async function hasOpenCodeTree(targetCdp) {
  try {
    const text = await targetCdp.getBodyText()
    return (
      text.includes("ui-fixture") ||
      text.includes("没有 Windows 项目") ||
      text.includes("No Windows projects") ||
      text.includes("失效的置顶") ||
      text.includes("Stale pinned")
    )
  } catch {
    return false
  }
}

async function waitForOpenCodeTree(targetCdp, timeoutMs) {
  try {
    await waitFor(
      "OpenCode sidebar tree markup",
      timeoutMs,
      async () => hasOpenCodeTree(targetCdp),
      300,
    )
    return true
  } catch {
    return false
  }
}

async function clickActivityBarOpenCode(targetCdp) {
  const point = await targetCdp.evaluate(`(() => {
    const nodes = Array.from(document.querySelectorAll(
      '.activitybar .action-item, .activitybar [role="tab"], .activitybar a.action-label, .activitybar .action-label'
    ));
    for (const el of nodes) {
      const label = [
        el.getAttribute('aria-label'),
        el.getAttribute('title'),
        el.getAttribute('data-tooltip'),
        el.innerText,
        el.textContent
      ].filter(Boolean).join(' ');
      if (/opencode/i.test(label)) {
        const r = el.getBoundingClientRect();
        if (r.width >= 8 && r.height >= 8) {
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: label.slice(0, 120) };
        }
      }
    }
    return null;
  })()`)
  if (!point || typeof point.x !== "number" || typeof point.y !== "number") return false
  await dispatchClick(targetCdp, point.x, point.y, "left")
  await sleep(600)
  return true
}

async function winKeys(text) {
  const res = runWin(
    "keys",
    ["-Title", TITLE_SUBSTR, "-Text", text, "-TimeoutMs", "10000"],
    { timeoutMs: 15000 },
  )
  return assertWin("keys", res, { allowed: [/KEYS_SENT/] })
}

async function winPaste(text) {
  const res = runWin(
    "paste",
    ["-Title", TITLE_SUBSTR, "-Text", text, "-TimeoutMs", "10000"],
    { timeoutMs: 15000 },
  )
  return assertWin("paste", res, { allowed: [/PASTED/] })
}

async function runPaletteCommandByPaste(commandText) {
  await winKeys("^+p")
  await sleep(700)
  await winPaste(commandText)
  await sleep(500)
  await winKeys("{ENTER}")
  await sleep(1200)
}

async function ensureOpenCodeView(targetCdp) {
  if (await waitForOpenCodeTree(targetCdp, 8000)) return

  try {
    await clickActivityBarOpenCode(targetCdp)
  } catch (error) {
    log(`[view] activity bar click failed: ${error.message}`)
  }
  if (await waitForOpenCodeTree(targetCdp, 12000)) return

  for (const commandText of ["Show OpenCode", "显示 OpenCode"]) {
    try {
      await runPaletteCommandByPaste(commandText)
    } catch (error) {
      log(`[view] command palette paste "${commandText}" failed: ${error.message}`)
    }
    if (await waitForOpenCodeTree(targetCdp, 8000)) return
    try {
      await winKeys("{ESC}")
    } catch {
      // ignore
    }
    await sleep(300)
  }

  // Last resort: search "OpenCode" in palette and click the View: Show OpenCode row.
  try {
    await winKeys("^+p")
    await sleep(700)
    await winPaste("OpenCode")
    await sleep(800)
    const rows = await targetCdp.getRows()
    const candidate = rows.find(
      (row) => /opencode/i.test(row.text) && /(Show|View|显示|视图)/i.test(row.text),
    )
    if (candidate) {
      await dispatchClick(targetCdp, candidate.x, candidate.y, "left")
      await sleep(1200)
    } else {
      await winKeys("{ESC}")
    }
  } catch (error) {
    log(`[view] palette fallback failed: ${error.message}`)
  }
  if (await waitForOpenCodeTree(targetCdp, 15000)) return

  throw new Error("Could not open the OpenCode sidebar view (activity bar and command palette attempts failed)")
}

function launchIsolatedWindow() {
  const launchRes = runWin(
    "launch",
    [
      "-UserDataDir",
      PROFILE_WIN,
      "-ExtensionsDir",
      EXT_WIN,
      "-Port",
      String(CDP_PORT),
      "-Distro",
      DISTRO,
      "-Workspace",
      WORKSPACE,
      "-StateDir",
      STATE_DIR,
      ...codePathArgs(),
    ],
    { timeoutMs: 30000 },
  )
  assertWin("launch", launchRes, { allowed: [/LAUNCHED/] })
  log("launched isolated window")
}

async function attachAndOpenIsolatedWindow() {
  cdp = await connectCdp()
  log(`attached CDP target: ${cdp.target.title || "(no title)"}`)

  const activateRes = runWin(
    "activate",
    ["-Title", TITLE_SUBSTR, "-TimeoutMs", "30000"],
    { timeoutMs: 40000 },
  )
  assertWin("activate", activateRes, { allowed: [/ACTIVATED/] })
  await ensureOpenCodeView(cdp)
  log("OpenCode sidebar view opened")
}

async function closeIsolatedWindow() {
  if (cdp) {
    try {
      cdp.close()
    } catch {
      // ignore
    }
    cdp = null
  }
  const res = runWin(
    "close",
    ["-Title", TITLE_SUBSTR, "-TimeoutMs", "15000"],
    { timeoutMs: 25000 },
  )
  const output = `${res.stdout}\n${res.stderr}`.trim()
  if (res.status !== 0) {
    throw new Error(`win.ps1 close exited ${res.status}: ${output.slice(-1000)}`)
  }
  if (!/CLOSED|NO_WINDOW/.test(res.stdout)) {
    throw new Error(`win.ps1 close unexpected output: ${output.slice(-1000)}`)
  }
  await waitFor(
    "CDP port closed after isolated window close",
    10000,
    async () => !(await isPortOpen(CDP_PORT)),
    250,
  )
  // Allow VS Code processes to flush state.vscdb before SQLite edits.
  await sleep(1200)
  return res.stdout.trim()
}

async function runTest1() {
  activeTestName = "test1 空区占位行"
  activeTestSlug = "test1"

  // Test 1: empty Windows section placeholder + ui-fixture visible, no WSL placeholder.
  const bodyText = await waitFor(
    "test 1 空区占位行 assertion",
    30000,
    async () => {
      const text = await cdp.getBodyText()
      const hasWindowsPlaceholder = /没有 Windows 项目|No Windows projects/.test(text)
      const hasProject = text.includes("ui-fixture")
      const hasWslPlaceholder = /没有 WSL 项目|No WSL projects/.test(text)
      return hasWindowsPlaceholder && hasProject && !hasWslPlaceholder ? text : false
    },
    300,
  )
  void bodyText

  const screenshotPath = await captureScreenshot(cdp, "01-empty-section.png")
  results.push({
    name: "test1 空区占位行",
    status: "PASS",
    detail: `没有 Windows 项目/No Windows projects + ui-fixture 可见，无 WSL 占位；screenshot=${path.basename(screenshotPath)}`,
  })
  log(`PASS test1 空区占位行: screenshot=${screenshotPath}`)
}

async function isRecoveredState() {
  try {
    const text = await cdp.getBodyText()
    return hasStaleRowsText(text) && !OFFLINE_LABEL_RE.test(text)
  } catch {
    return false
  }
}

async function hoverAndClickRow(predicate, label) {
  const before = await cdp.getRows()
  const initial = before.find((row) => predicate(row.text))
  if (!initial) return false
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: initial.x,
    y: initial.y,
    button: "none",
    buttons: 0,
  })
  await sleep(100)
  // Re-read coordinates after hover in case Monaco re-laid out the row.
  const after = await cdp.getRows()
  const fresh = after.find((row) => predicate(row.text)) || initial
  log(`[ui] clicking ${label}: ${fresh.text.slice(0, 160)}`)
  await dispatchClick(cdp, fresh.x, fresh.y, "left")
  return true
}

async function triggerRetryViaUi() {
  // Prefer the offline/retry status row in the tree.
  try {
    const clicked = await hoverAndClickRow(
      (text) => OFFLINE_LABEL_RE.test(text) || RETRY_LABEL_RE.test(text),
      "offline/retry row",
    )
    if (clicked) {
      await sleep(800)
      try {
        await waitFor("post-click recovery", 15000, async () => isRecoveredState(), 300)
        return "clicked offline/retry row"
      } catch {
        log("[test2] click retry did not recover in time; falling back to command palette")
      }
    } else {
      log("[test2] no offline/retry row found; using command palette retry")
    }
  } catch (error) {
    log(`[test2] offline row click failed: ${error.message}`)
  }

  for (const commandText of ["Retry Connection", "重试连接"]) {
    try {
      await winKeys("^+p")
      await sleep(700)
      await winPaste(commandText)
      await sleep(600)
      const rows = await cdp.getRows()
      const match = rows.find((row) =>
        row.text.toLowerCase().includes(commandText.toLowerCase()),
      )
      if (match) {
        log(`[test2] clicking retry command row: ${match.text.slice(0, 160)}`)
        await dispatchClick(cdp, match.x, match.y, "left")
      } else {
        await winKeys("{ENTER}")
      }
      await sleep(1200)
      try {
        await waitFor(
          `post-palette recovery (${commandText})`,
          12000,
          async () => isRecoveredState(),
          300,
        )
        return `command palette: ${commandText}`
      } catch {
        log(`[test2] palette retry "${commandText}" did not recover in time`)
      }
      try {
        await winKeys("{ESC}")
      } catch {
        // ignore
      }
      await sleep(300)
    } catch (error) {
      log(`[test2] command palette retry "${commandText}" failed: ${error.message}`)
      try {
        await winKeys("{ESC}")
      } catch {
        // ignore
      }
    }
  }
  throw new Error("Could not trigger Retry Connection via UI")
}

async function runTest2() {
  activeTestName = "test2 离线/降级不清理"
  activeTestSlug = "test2"
  log("--- test2: 离线/降级不清理 ---")

  // Close isolated window, seed stale pins into isolated globalState, relaunch.
  const closeOutput = await closeIsolatedWindow()
  log(`[test2] closed isolated window: ${closeOutput}`)
  const seeded = seedStalePinsFixture()
  log(`[test2] prefs preserved before relaunch: ${JSON.stringify(seeded[PREFS_STORAGE_KEY])}`)

  launchIsolatedWindow()
  await attachAndOpenIsolatedWindow()
  log("[test2] relaunched isolated window and opened OpenCode view")

  // Live: two independent stale rows, DB pins untouched.
  await waitFor(
    "test 2 live stale rows (stale project + stale session)",
    30000,
    async () => {
      const text = await cdp.getBodyText()
      return hasStaleRowsText(text) ? text : false
    },
    300,
  )
  assertStalePinsPreserved("live")
  const liveShot = await captureScreenshot(cdp, "02-stale-live.png")
  log(`[test2] live stale rows visible: screenshot=${liveShot}`)

  // Stop mock; coordinator enters offline/degraded, hides stale rows, keeps pins.
  await stopMock()
  if (await isPortOpen(OPENCODE_PORT)) {
    throw new Error(`mock port ${OPENCODE_PORT} is still open after stop`)
  }
  log(`[test2] mock stopped; port ${OPENCODE_PORT} closed`)
  await waitFor(
    "test 2 offline/degraded state with stale rows hidden",
    20000,
    async () => {
      const text = await cdp.getBodyText()
      return OFFLINE_LABEL_RE.test(text) && !hasAnyStaleLabelText(text) ? text : false
    },
    300,
  )
  assertStalePinsPreserved("offline/degraded")
  const offlineShot = await captureScreenshot(cdp, "03-offline-hidden.png")
  log(`[test2] offline/degraded visible and stale rows hidden: screenshot=${offlineShot}`)

  // Restart mock on the same port; trigger Retry through the UI; expect recovery.
  startMock()
  await waitMockReady()
  log(`[test2] mock restarted on 127.0.0.1:${OPENCODE_PORT}`)
  const retryMethod = await triggerRetryViaUi()
  log(`[test2] retry triggered via UI: ${retryMethod}`)
  await waitFor(
    "test 2 recovered live state (stale rows visible, offline hidden)",
    30000,
    async () => {
      const text = await cdp.getBodyText()
      return hasStaleRowsText(text) && !OFFLINE_LABEL_RE.test(text) ? text : false
    },
    300,
  )
  assertStalePinsPreserved("recovered")
  const recoveredShot = await captureScreenshot(cdp, "04-recovered.png")
  log(`[test2] recovered live state visible: screenshot=${recoveredShot}`)

  results.push({
    name: activeTestName,
    status: "PASS",
    detail: `live stale 两行/离线隐藏/UI 重试恢复均通过且 DB pins 保留；screenshots=02-stale-live.png,03-offline-hidden.png,04-recovered.png`,
  })
  log(`PASS ${activeTestName}`)
}

async function getTest3ClearedState() {
  const text = await cdp.getBodyText()
  if (hasAnyStaleLabelText(text)) return false
  if (text.includes(STALE_PROJECT_KEY) || text.includes(STALE_SESSION_ID)) return false
  const { state, pins } = readPinsSnapshot()
  if (!isPinsEmpty(pins)) return false
  return { state, pins, text }
}

async function openStaleProjectContextMenu() {
  const before = await cdp.getRows()
  const initial = before.find((row) => isStaleProjectRowText(row.text))
  if (!initial) {
    throw new Error(
      `Stale project row not found in .monaco-list-row; rows=${JSON.stringify(before.slice(0, 20))}`,
    )
  }
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: initial.x,
    y: initial.y,
    button: "none",
    buttons: 0,
  })
  await sleep(150)
  // Re-read coordinates after hover in case Monaco re-laid out the row.
  const after = await cdp.getRows()
  const fresh = after.find((row) => isStaleProjectRowText(row.text)) || initial
  lastRightClick = {
    x: Math.round(fresh.x),
    y: Math.round(fresh.y),
    rowText: fresh.text.slice(0, 200),
    at: new Date().toISOString(),
  }
  log(
    `[test3] right-click stale project row at (${lastRightClick.x}, ${lastRightClick.y}): ${lastRightClick.rowText}`,
  )
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: fresh.x,
    y: fresh.y,
    button: "right",
    buttons: 2,
    clickCount: 1,
  })
  await sleep(60)
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: fresh.x,
    y: fresh.y,
    button: "right",
    buttons: 0,
    clickCount: 1,
  })
  // Allow the native Electron context menu to appear.
  await sleep(650)
  return lastRightClick
}

async function activateIsolatedWindowForMenu() {
  const res = runWin(
    "activate",
    ["-Title", TITLE_SUBSTR, "-TimeoutMs", "10000"],
    { timeoutMs: 15000 },
  )
  assertWin("activate", res, { allowed: [/ACTIVATED/] })
}

async function waitTest3Cleared(label, timeoutMs = 8000) {
  return waitFor(
    label,
    timeoutMs,
    async () => {
      const result = await getTest3ClearedState()
      return result || false
    },
    300,
  )
}

async function selectStaleMenuAndWait(methodText, label) {
  log(`[test3] sending SendKeys ${methodText}`)
  await winKeys(methodText)
  try {
    await waitTest3Cleared(label, 6000)
    return true
  } catch (error) {
    log(`[test3] ${methodText} did not clear stale pins: ${error.message}`)
    return false
  }
}

async function removeStaleViaContextMenu() {
  await openStaleProjectContextMenu()
  await activateIsolatedWindowForMenu()
  if (await selectStaleMenuAndWait("{ENTER}", "test 3 pins cleared after {ENTER}")) {
    return "{ENTER}"
  }

  // If ENTER had no effect the native menu may still be open; try Down+Enter.
  if (
    await selectStaleMenuAndWait(
      "{DOWN}{ENTER}",
      "test 3 pins cleared after same-menu {DOWN}{ENTER}",
    )
  ) {
    return "{DOWN}{ENTER} (same menu)"
  }

  // Re-open the context menu and select with Down+Enter from a fresh menu.
  try {
    await winKeys("{ESC}")
  } catch {
    // ignore
  }
  await sleep(300)
  await openStaleProjectContextMenu()
  await activateIsolatedWindowForMenu()
  if (
    await selectStaleMenuAndWait(
      "{DOWN}{ENTER}",
      "test 3 pins cleared after fresh-menu {DOWN}{ENTER}",
    )
  ) {
    return "{DOWN}{ENTER} (fresh menu)"
  }
  try {
    await winKeys("{ESC}")
  } catch {
    // ignore
  }
  throw new Error("Stale context-menu selection failed with {ENTER} and {DOWN}{ENTER} fallbacks")
}

async function runTest3() {
  activeTestName = "test3 stale 行右键菜单"
  activeTestSlug = "test3"
  lastRightClick = null
  log("--- test3: stale 行右键菜单 ---")

  // Test 2 just recovered the same live window; verify both stale rows before right-click.
  await waitFor(
    "test 3 live stale rows before context menu",
    10000,
    async () => {
      const text = await cdp.getBodyText()
      return hasStaleRowsText(text) ? text : false
    },
    300,
  )

  const method = await removeStaleViaContextMenu()
  log(`[test3] context menu selection method: ${method}`)

  await waitTest3Cleared("test 3 stale pins cleared and stale rows hidden", 10000)
  const removedShot = await captureScreenshot(cdp, "05-stale-removed.png")
  results.push({
    name: activeTestName,
    status: "PASS",
    detail: `右键菜单选择 ${method} 后 pins 清空、stale 两行消失；screenshot=05-stale-removed.png`,
  })
  log(`PASS ${activeTestName}: screenshot=${removedShot} method=${method}`)
}

async function hasFixtureSessionRow() {
  const rows = await cdp.getRows()
  return rows.some((row) => row.text.includes(FIXTURE_SESSION_TITLE))
}

async function expandFixtureProjectIfNeeded() {
  if (await hasFixtureSessionRow()) {
    log("[test4] fixture session row already visible; project already expanded")
    return
  }
  log(`[test4] fixture session row hidden; expanding project "${FIXTURE_PROJECT_NAME}"`)
  const clicked = await hoverAndClickRow(
    (text) => text.includes(FIXTURE_PROJECT_NAME) && !text.includes(FIXTURE_SESSION_TITLE),
    `project row ${FIXTURE_PROJECT_NAME}`,
  )
  if (!clicked) {
    const rows = await cdp.getRows()
    throw new Error(
      `Project row ${FIXTURE_PROJECT_NAME} not found; rows=${JSON.stringify(rows.slice(0, 20))}`,
    )
  }
  try {
    await waitFor(
      "test 4 session row visible after expanding project",
      15000,
      async () => (await hasFixtureSessionRow()) ? true : false,
      300,
    )
  } catch (error) {
    log(`[test4] session row still hidden after first project click; retrying once: ${error.message}`)
    const retryClicked = await hoverAndClickRow(
      (text) => text.includes(FIXTURE_PROJECT_NAME) && !text.includes(FIXTURE_SESSION_TITLE),
      `project row ${FIXTURE_PROJECT_NAME} (retry)`,
    )
    if (!retryClicked) throw error
    await waitFor(
      "test 4 session row visible after retry expanding project",
      10000,
      async () => (await hasFixtureSessionRow()) ? true : false,
      300,
    )
  }
}

async function runTest4() {
  activeTestName = "test4 点击会话启动终端"
  activeTestSlug = "test4"
  log("--- test4: 点击会话启动终端主行为 ---")

  fs.rmSync(TERMINAL_MARKER_LOG, { force: true })
  log(`[test4] cleared terminal marker log: ${TERMINAL_MARKER_LOG}`)

  await expandFixtureProjectIfNeeded()

  const clickedSession = await hoverAndClickRow(
    (text) => text.includes(FIXTURE_SESSION_TITLE),
    `session row ${FIXTURE_SESSION_TITLE}`,
  )
  if (!clickedSession) {
    const rows = await cdp.getRows()
    throw new Error(
      `Session row ${FIXTURE_SESSION_TITLE} not found before click; rows=${JSON.stringify(rows.slice(0, 20))}`,
    )
  }
  log("[test4] clicked session row; waiting for terminal stub marker and workspaceStorage lastSessionID")

  const markerText = await waitFor(
    `test 4 terminal marker containing --session ${FIXTURE_SESSION_ID}`,
    30000,
    async () => {
      const text = readTerminalMarkerText()
      return text && text.includes(`--session ${FIXTURE_SESSION_ID}`) ? text : false
    },
    300,
  )
  log(`[test4] terminal marker matched: ${markerText.trim().slice(0, 300)}`)

  const workspaceResult = await waitFor(
    `test 4 workspaceStorage lastSessionID === ${FIXTURE_SESSION_ID}`,
    30000,
    async () => {
      const result = findWorkspaceLastSession()
      return result.found ? result : false
    },
    300,
  )
  log(
    `[test4] workspaceStorage lastSessionID matched in: ${workspaceResult.match ? workspaceResult.match.dbPath : "(none)"}`,
  )

  // Allow the terminal panel to render the stub fixture line before screenshot.
  await sleep(1200)
  const shot = await captureScreenshot(cdp, "06-session-terminal.png")
  results.push({
    name: activeTestName,
    status: "PASS",
    detail: `点击会话行创建终端（marker 含 --session ${FIXTURE_SESSION_ID}），workspaceStorage 记录 lastSessionID；screenshot=06-session-terminal.png`,
  })
  log(`PASS ${activeTestName}: screenshot=${shot}`)
}

async function runSuite() {
  if (!fs.existsSync(VSIX_SOURCE)) {
    throw new Error(
      `VSIX not found: ${VSIX_SOURCE}. Run "npm run package" first, or set UI_REMAINING_VSIX to an existing VSIX.`,
    )
  }
  if (await isPortOpen(OPENCODE_PORT)) {
    throw new Error(
      `Port ${OPENCODE_PORT} is already in use; stop the stale mock or set UI_REMAINING_OPENCODE_PORT.`,
    )
  }

  await prepare()
  // Check after prepare() has closed any leftover isolated window.
  if (await isPortOpen(CDP_PORT)) {
    throw new Error(
      `CDP port ${CDP_PORT} is already in use after closing leftover isolated window; set UI_REMAINING_CDP_PORT to a free port.`,
    )
  }
  startMock()
  await waitMockReady()
  log(`mock OpenCode ready on 127.0.0.1:${OPENCODE_PORT}`)

  const installRes = runWin(
    "install",
    [
      "-Vsix",
      VSIX_WIN,
      "-UserDataDir",
      PROFILE_WIN,
      "-ExtensionsDir",
      EXT_WIN,
      ...codePathArgs(),
    ],
    { timeoutMs: 180000 },
  )
  assertWin("install", installRes, { allowed: [/INSTALLED/] })
  log("installed VSIX into isolated extensions dir")

  launchIsolatedWindow()
  await attachAndOpenIsolatedWindow()

  await runTest1()
  await runTest2()
  await runTest3()
  await runTest4()
}

async function captureFailureDiagnostics() {
  console.error(`EVIDENCE_DIR=${EVIDENCE_DIR}`)
  console.error(`PROFILE=${PROFILE_WIN}`)
  console.error(`GLOBAL_STATE_DB=${GLOBAL_STATE_DB} exists=${fs.existsSync(GLOBAL_STATE_DB)}`)
  try {
    const state = readExtensionMemento(GLOBAL_STATE_DB)
    console.error("--- globalState extension map ---")
    console.error(JSON.stringify(state, null, 2))
  } catch (error) {
    console.error(`globalState read failed: ${error.message}`)
  }
  if (activeTestSlug === "test3") {
    console.error("--- test3 right-click coords ---")
    console.error(JSON.stringify(lastRightClick))
    try {
      const screenShot = await captureFullScreenEvidence("failure-test3-screen.png")
      console.error(`failure full-screen screenshot: ${screenShot}`)
    } catch (error) {
      console.error(`failure full-screen screenshot unavailable: ${error.message}`)
    }
  }
  if (activeTestSlug === "test4") {
    const markerText = readTerminalMarkerText()
    console.error(`--- test4 terminal marker (${TERMINAL_MARKER_LOG}) ---`)
    console.error(markerText === null ? "(missing)" : markerText.slice(-2000))
    console.error("--- test4 workspaceStorage extension maps ---")
    try {
      console.error(JSON.stringify(readWorkspaceSessionEntries(), null, 2))
    } catch (error) {
      console.error(`workspaceStorage read failed: ${error.message}`)
    }
  }
  if (!cdp) return
  try {
    const body = await cdp.getBodyText()
    console.error("--- body text (last 2000 chars) ---")
    console.error(body.slice(-2000))
  } catch (error) {
    console.error(`body text unavailable: ${error.message}`)
  }
  try {
    const rows = await cdp.getRows()
    console.error("--- .monaco-list-row rows (first 40) ---")
    console.error(JSON.stringify(rows.slice(0, 40), null, 2))
  } catch (error) {
    console.error(`rows unavailable: ${error.message}`)
  }
  try {
    const failureShot = await captureScreenshot(cdp, `failure-${activeTestSlug}.png`)
    console.error(`failure screenshot: ${failureShot}`)
  } catch {
    // ignore
  }
}

async function cleanup() {
  if (fs.existsSync(WIN_PS1_WSL)) {
    try {
      const output = await closeIsolatedWindow()
      log(`[cleanup] close isolated window: ${output}`)
    } catch (error) {
      log(`[cleanup] close isolated window failed: ${error.message}`)
    }
  } else if (cdp) {
    try {
      cdp.close()
    } catch {
      // ignore
    }
    cdp = null
  }
  try {
    await stopMock()
    log("[cleanup] mock OpenCode stopped")
  } catch (error) {
    log(`[cleanup] stop mock failed: ${error.message}`)
  }
  const stubPattern = "/tmp/opencode/ui-remaining/fake-opencode.sh"
  try {
    const res = spawnSync("pkill", ["-f", stubPattern], { stdio: "ignore" })
    if (res.status === 0) log("[cleanup] terminated fake-opencode.sh stub")
    try {
      await waitFor(
        "fake-opencode.sh stub process exit",
        3000,
        async () => {
          const check = spawnSync("pgrep", ["-f", stubPattern], { encoding: "utf8" })
          return check.status !== 0
        },
        150,
      )
      log("[cleanup] confirmed no fake-opencode.sh stub process remains")
    } catch (error) {
      log(`[cleanup] stub still present after SIGTERM; sending SIGKILL: ${error.message}`)
      const killRes = spawnSync("pkill", ["-KILL", "-f", stubPattern], { stdio: "ignore" })
      log(`[cleanup] SIGKILL fake-opencode.sh status=${killRes.status}`)
    }
  } catch (error) {
    log(`[cleanup] stub cleanup failed: ${error.message}`)
  }
}

function printSummary() {
  console.log("=== PASS/FAIL summary (阶段 4：测试 1 空区占位行 + 测试 2 离线/降级不清理 + 测试 3 stale 行右键菜单 + 测试 4 点击会话启动终端) ===")
  if (results.length === 0) {
    console.log("SKIP no test executed")
  }
  for (const result of results) {
    console.log(`${result.status} ${result.name}: ${result.detail}`)
  }
  const passed = results.filter((result) => result.status === "PASS").length
  const allPass = results.length === 4 && passed === 4
  console.log(`RESULT: ${allPass ? "PASS (4/4)" : "FAIL"}`)
  console.log(`EVIDENCE: ${EVIDENCE_DIR}`)
}

let failure = null
try {
  const nodeMajor = Number(process.versions.node.split(".")[0])
  if (!Number.isFinite(nodeMajor) || nodeMajor < 24) {
    throw new Error(
      `Node 24+ is required (current ${process.version}). Run: export PATH="$HOME/.local/bin:$PATH"`,
    )
  }
  if (!Number.isInteger(OPENCODE_PORT) || OPENCODE_PORT <= 0 || OPENCODE_PORT > 65535) {
    throw new Error(`Invalid UI_REMAINING_OPENCODE_PORT: ${process.env.UI_REMAINING_OPENCODE_PORT}`)
  }
  if (!Number.isInteger(CDP_PORT) || CDP_PORT <= 0 || CDP_PORT > 65535) {
    throw new Error(`Invalid UI_REMAINING_CDP_PORT: ${process.env.UI_REMAINING_CDP_PORT}`)
  }
  await runSuite()
} catch (error) {
  failure = error
  const message = error instanceof Error ? error.message : String(error)
  results.push({ name: activeTestName, status: "FAIL", detail: message })
  console.error(`FAIL ${activeTestName}: ${message}`)
  await captureFailureDiagnostics()
} finally {
  await cleanup()
  printSummary()
}

process.exit(failure ? 1 : 0)
