// @spec:v023-new-window-terminal @ac:AC-59
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  PENDING_TERMINAL_OPEN_KEY,
  PENDING_TERMINAL_OPEN_TTL_MS,
  PENDING_TERMINAL_OPEN_VERSION,
  buildOpenCodeTerminalArgs,
  consumePendingTerminalOpen,
  isPendingTerminalOpenFresh,
  openCodeTerminalName,
  parsePendingTerminalOpen,
  type ConsumePendingTerminalOpenPorts,
  type CurrentRemoteFolder,
} from "../../src/core/directory-actions.ts"
import { windowsPathToWslPath } from "../../src/core/paths.ts"

const NOW = 1_800_000_000_000

type Calls = {
  currentLocalFolders: number
  currentRemoteFolders: number
  resolveDistro: number
  resolveOpencodePath: Array<string>
  createTerminal: Array<{ name: string; args: string[] }>
  clearPending: number
  warn: string[]
}

function makePorts(overrides: Partial<ConsumePendingTerminalOpenPorts> = {}) {
  const calls: Calls = {
    currentLocalFolders: 0,
    currentRemoteFolders: 0,
    resolveDistro: 0,
    resolveOpencodePath: [],
    createTerminal: [],
    clearPending: 0,
    warn: [],
  }
  const ports: ConsumePendingTerminalOpenPorts = {
    currentLocalFolders: () => {
      calls.currentLocalFolders += 1
      return []
    },
    currentRemoteFolders: () => {
      calls.currentRemoteFolders += 1
      return []
    },
    resolveDistro: () => {
      calls.resolveDistro += 1
      return "Ubuntu"
    },
    resolveOpencodePath: async (distro) => {
      calls.resolveOpencodePath.push(distro)
      return "/usr/bin/opencode"
    },
    createTerminal: async (options) => {
      calls.createTerminal.push(options)
    },
    clearPending: async () => {
      calls.clearPending += 1
    },
    now: () => NOW,
    isTrusted: () => true,
    isVirtualWorkspace: () => false,
    warn: (message) => {
      calls.warn.push(message)
    },
    ...overrides,
  }
  return { ports, calls }
}

function wslRecord(
  path: string = "/home/lobmag/work",
  authority: string = "wsl+Ubuntu",
  createdAt: number = NOW,
) {
  return {
    version: 1,
    target: { scheme: "vscode-remote", authority, path },
    createdAt,
  }
}

function windowsRecord(
  path: string = "C:\\Users\\a b\\项目",
  createdAt: number = NOW,
) {
  return {
    version: 1,
    target: { scheme: "file", path },
    createdAt,
  }
}

test("pending terminal record validation, freshness boundaries, key and TTL", () => {
  assert.equal(PENDING_TERMINAL_OPEN_KEY, "opencodeProjects.pendingTerminalOpen")
  assert.equal(PENDING_TERMINAL_OPEN_TTL_MS, 30_000)
  assert.equal(PENDING_TERMINAL_OPEN_VERSION, 1)

  assert.deepEqual(parsePendingTerminalOpen(wslRecord()), wslRecord())
  assert.deepEqual(parsePendingTerminalOpen(windowsRecord()), windowsRecord())

  const invalid = [
    undefined,
    null,
    {},
    { ...wslRecord(), version: 2 },
    { ...wslRecord(), createdAt: -1 },
    { ...wslRecord(), createdAt: Number.NaN },
    { ...wslRecord(), createdAt: Number.POSITIVE_INFINITY },
    { ...wslRecord(), target: { scheme: "vscode-remote", authority: "wsl+", path: "/a" } },
    { ...wslRecord(), target: { scheme: "vscode-remote", authority: "wsl+bad name", path: "/a" } },
    { ...wslRecord(), target: { scheme: "vscode-remote", authority: "wsl+Ubuntu", path: "rel" } },
    { ...wslRecord(), target: { scheme: "vscode-remote", authority: "wsl+Ubuntu", path: "/a/../b" } },
    { ...wslRecord(), target: { scheme: "vscode-remote", authority: "wsl+Ubuntu", path: "~/x" } },
    { ...wslRecord(), target: { scheme: "file", path: "/mnt/c/x" } },
    { ...wslRecord(), target: { scheme: "file", path: "C:\\x\\..\\y" } },
    { ...wslRecord(), target: { scheme: "file", path: "c:\\x" } },
    { ...wslRecord(), target: { scheme: "unknown", path: "/a" } },
  ]
  for (const raw of invalid) {
    assert.equal(parsePendingTerminalOpen(raw), undefined, JSON.stringify(raw))
  }

  const parsed = parsePendingTerminalOpen(wslRecord())!
  assert.equal(isPendingTerminalOpenFresh(parsed, NOW), true)
  assert.equal(isPendingTerminalOpenFresh(parsed, NOW + 29_999), true)
  assert.equal(isPendingTerminalOpenFresh(parsed, NOW + 30_000), false)
  assert.equal(isPendingTerminalOpenFresh(parsed, NOW - 1), false)
  assert.equal(isPendingTerminalOpenFresh(parsed, Number.NaN), false)
  assert.equal(isPendingTerminalOpenFresh(parsed, NOW + 5_000, 5_000), false)
})

test("windowsPathToWslPath maps Windows drives to /mnt with a lowercase drive letter", () => {
  const table: Array<[unknown, string | undefined]> = [
    ["C:\\", "/mnt/c"],
    ["C:\\Users\\a b\\项目", "/mnt/c/Users/a b/项目"],
    ["D:/work/x", "/mnt/d/work/x"],
    ["/mnt/c/Users/a b/项目", "/mnt/c/Users/a b/项目"],
    ["c:\\x", "/mnt/c/x"],
    ["relative/path", undefined],
    ["C:\\a\\..\\b", undefined],
    ["\\\\server\\share", undefined],
    ["", undefined],
    [undefined, undefined],
    ["/home/me", undefined],
    ["/mnt/wsl/x", undefined],
  ]
  for (const [input, expected] of table) {
    assert.equal(windowsPathToWslPath(input), expected, String(input))
  }
})

test("buildOpenCodeTerminalArgs builds exact wsl argv and validates inputs", () => {
  assert.deepEqual(
    buildOpenCodeTerminalArgs({
      distro: "Ubuntu",
      directory: "/home/lobmag/work",
      opencodePath: "/usr/bin/opencode",
    }),
    ["-d", "Ubuntu", "--cd", "/home/lobmag/work", "--exec", "/usr/bin/opencode"],
  )
  assert.deepEqual(
    buildOpenCodeTerminalArgs({
      distro: "WSLU2404",
      directory: "/mnt/c/Users/a b/项目",
      opencodePath: "/home/a b/.local/bin/opencode",
    }),
    [
      "-d",
      "WSLU2404",
      "--cd",
      "/mnt/c/Users/a b/项目",
      "--exec",
      "/home/a b/.local/bin/opencode",
    ],
  )
  const bad = [
    { distro: "", directory: "/a", opencodePath: "/usr/bin/opencode" },
    { distro: "bad name", directory: "/a", opencodePath: "/usr/bin/opencode" },
    { distro: "../Ubuntu", directory: "/a", opencodePath: "/usr/bin/opencode" },
    { distro: "Ubuntu", directory: "relative", opencodePath: "/usr/bin/opencode" },
    { distro: "Ubuntu", directory: "/a/../b", opencodePath: "/usr/bin/opencode" },
    { distro: "Ubuntu", directory: "/a", opencodePath: "opencode" },
    { distro: "Ubuntu", directory: "/a", opencodePath: "/" },
    { distro: "Ubuntu", directory: "/a", opencodePath: "/a/../b" },
  ]
  for (const input of bad) {
    assert.throws(() => buildOpenCodeTerminalArgs(input), JSON.stringify(input))
  }
})

test("openCodeTerminalName derives a safe bounded label from the directory", () => {
  assert.equal(openCodeTerminalName("/home/lobmag/work"), "OpenCode · work")
  assert.equal(openCodeTerminalName("/home/lobmag/项目"), "OpenCode · 项目")
  assert.equal(openCodeTerminalName("/"), "OpenCode · /")
  const longName = "x".repeat(60)
  assert.equal(openCodeTerminalName(`/home/${longName}`), `OpenCode · ${"x".repeat(39)}…`)
  assert.equal(openCodeTerminalName("relative/path"), "OpenCode")
  assert.equal(openCodeTerminalName("/a/../b"), "OpenCode")
})

test("consumePendingTerminalOpen ignores absent records and clears invalid, expired, and mismatched records", async () => {
  for (const raw of [undefined, null]) {
    const { ports, calls } = makePorts()
    assert.deepEqual(await consumePendingTerminalOpen(raw, ports), { kind: "ignored" })
    assert.equal(calls.clearPending, 0)
    assert.equal(calls.createTerminal.length, 0)
    assert.equal(calls.warn.length, 0)
  }

  for (const raw of [
    {},
    { ...wslRecord(), version: 2 },
    { ...wslRecord(), target: { scheme: "file", path: "/mnt/c/x" } },
  ]) {
    const { ports, calls } = makePorts()
    assert.deepEqual(await consumePendingTerminalOpen(raw, ports), {
      kind: "cleared",
      reason: "invalid",
    })
    assert.equal(calls.clearPending, 1)
    assert.equal(calls.createTerminal.length, 0)
    assert.equal(calls.warn.length, 0)
  }

  for (const now of [NOW + 30_000, NOW + 90_000]) {
    const { ports, calls } = makePorts({ now: () => now })
    const remote = makePorts({
      now: () => now,
      currentRemoteFolders: () => [
        { authority: "wsl+Ubuntu", path: "/home/lobmag/work" },
      ],
    })
    assert.deepEqual(await consumePendingTerminalOpen(wslRecord(), remote.ports), {
      kind: "cleared",
      reason: "expired",
    })
    assert.equal(remote.calls.clearPending, 1)
    assert.equal(remote.calls.createTerminal.length, 0)
    assert.equal(remote.calls.warn.length, 0)
    assert.equal(calls.clearPending, 0)
  }

  const clock = makePorts({
    now: () => {
      throw new Error("clock failed")
    },
    currentRemoteFolders: () => [
      { authority: "wsl+Ubuntu", path: "/home/lobmag/work" },
    ],
  })
  assert.deepEqual(await consumePendingTerminalOpen(wslRecord(), clock.ports), {
    kind: "cleared",
    reason: "expired",
  })
  assert.equal(clock.calls.clearPending, 1)
  assert.equal(clock.calls.createTerminal.length, 0)

  const mismatchCases: Array<{
    raw: unknown
    overrides: Partial<ConsumePendingTerminalOpenPorts>
  }> = [
    {
      raw: wslRecord(),
      overrides: {
        currentRemoteFolders: () => [
          { authority: "wsl+Debian", path: "/home/lobmag/work" },
        ],
      },
    },
    {
      raw: wslRecord(),
      overrides: {
        currentRemoteFolders: () => [
          { authority: "wsl+Ubuntu", path: "/home/lobmag/other" },
        ],
      },
    },
    {
      raw: wslRecord(),
      overrides: {
        currentRemoteFolders: () => {
          throw new Error("folders failed")
        },
      },
    },
    {
      raw: windowsRecord(),
      overrides: { currentLocalFolders: () => ["C:\\Users\\a b\\other"] },
    },
    {
      raw: windowsRecord(),
      overrides: { currentLocalFolders: () => ["/home/lobmag/项目"] },
    },
    {
      raw: windowsRecord(),
      overrides: {
        currentLocalFolders: () => {
          throw new Error("folders failed")
        },
      },
    },
  ]
  for (const item of mismatchCases) {
    const { ports, calls } = makePorts(item.overrides)
    assert.deepEqual(await consumePendingTerminalOpen(item.raw, ports), {
      kind: "cleared",
      reason: "mismatch",
    })
    assert.equal(calls.clearPending, 1)
    assert.equal(calls.resolveOpencodePath.length, 0)
    assert.equal(calls.resolveDistro, 0)
    assert.equal(calls.createTerminal.length, 0)
    assert.equal(calls.warn.length, 0)
  }
})

test("consumePendingTerminalOpen enforces trust and virtual guards fail-closed", async () => {
  const cases: Array<{
    overrides: Partial<ConsumePendingTerminalOpenPorts>
    reason: "untrusted" | "virtual-workspace"
  }> = [
    { overrides: { isTrusted: () => false }, reason: "untrusted" },
    {
      overrides: {
        isTrusted: () => {
          throw new Error("trust failed")
        },
      },
      reason: "untrusted",
    },
    { overrides: { isVirtualWorkspace: () => true }, reason: "virtual-workspace" },
    {
      overrides: {
        isVirtualWorkspace: () => {
          throw new Error("virtual failed")
        },
      },
      reason: "virtual-workspace",
    },
    {
      overrides: { isVirtualWorkspace: () => undefined as unknown as boolean },
      reason: "virtual-workspace",
    },
  ]
  const matchedFolders: CurrentRemoteFolder[] = [
    { authority: "wsl+Ubuntu", path: "/home/lobmag/work" },
  ]
  for (const item of cases) {
    const { ports, calls } = makePorts({
      currentRemoteFolders: () => matchedFolders,
      ...item.overrides,
    })
    assert.deepEqual(await consumePendingTerminalOpen(wslRecord(), ports), {
      kind: "cleared",
      reason: item.reason,
    })
    assert.equal(calls.clearPending, 1)
    assert.equal(calls.resolveOpencodePath.length, 0)
    assert.equal(calls.resolveDistro, 0)
    assert.equal(calls.createTerminal.length, 0)
    assert.deepEqual(calls.warn, [
      `OpenCode: pending OpenCode terminal blocked (${item.reason}).`,
    ])
  }
})

test("consumePendingTerminalOpen opens a WSL terminal without resolving distro again", async () => {
  const { ports, calls } = makePorts({
    currentRemoteFolders: () => [
      { authority: "wsl+Ubuntu", path: "/home/lobmag/work" },
    ],
    resolveOpencodePath: async (distro) => {
      calls.resolveOpencodePath.push(distro)
      return "/home/lobmag/.local/bin/opencode"
    },
  })
  const result = await consumePendingTerminalOpen(wslRecord(), ports)
  assert.deepEqual(result, {
    kind: "opened",
    scheme: "vscode-remote",
    distro: "Ubuntu",
    directory: "/home/lobmag/work",
    opencodePath: "/home/lobmag/.local/bin/opencode",
  })
  assert.equal(calls.resolveDistro, 0)
  assert.deepEqual(calls.resolveOpencodePath, ["Ubuntu"])
  assert.deepEqual(calls.createTerminal, [
    {
      name: "OpenCode · work",
      args: [
        "-d",
        "Ubuntu",
        "--cd",
        "/home/lobmag/work",
        "--exec",
        "/home/lobmag/.local/bin/opencode",
      ],
    },
  ])
  assert.equal(calls.clearPending, 1)
  assert.equal(calls.warn.length, 0)
})

test("consumePendingTerminalOpen maps a Windows target through the resolved default distro", async () => {
  const { ports, calls } = makePorts({
    currentLocalFolders: () => ["c:\\Users\\a b\\项目\\"],
  })
  const result = await consumePendingTerminalOpen(windowsRecord(), ports)
  assert.deepEqual(result, {
    kind: "opened",
    scheme: "file",
    distro: "Ubuntu",
    directory: "/mnt/c/Users/a b/项目",
    opencodePath: "/usr/bin/opencode",
  })
  assert.equal(calls.resolveDistro, 1)
  assert.deepEqual(calls.resolveOpencodePath, ["Ubuntu"])
  assert.deepEqual(calls.createTerminal, [
    {
      name: "OpenCode · 项目",
      args: [
        "-d",
        "Ubuntu",
        "--cd",
        "/mnt/c/Users/a b/项目",
        "--exec",
        "/usr/bin/opencode",
      ],
    },
  ])
  assert.equal(calls.clearPending, 1)
  assert.equal(calls.warn.length, 0)
})

test("consumePendingTerminalOpen warns and clears on distro, opencode, and terminal failures", async () => {
  const remoteFolders = () => [
    { authority: "wsl+Ubuntu", path: "/home/lobmag/work" },
  ]

  const distroCases: Array<Partial<ConsumePendingTerminalOpenPorts>> = [
    { resolveDistro: () => undefined },
    { resolveDistro: () => "bad name" },
    {
      resolveDistro: () => {
        throw new Error("distro failed")
      },
    },
  ]
  for (const overrides of distroCases) {
    const { ports, calls } = makePorts({
      currentLocalFolders: () => ["C:\\Users\\a b\\项目"],
      ...overrides,
    })
    const result = await consumePendingTerminalOpen(windowsRecord(), ports)
    assert.deepEqual(result, { kind: "cleared", reason: "failed" })
    assert.equal(calls.clearPending, 1)
    assert.equal(calls.resolveOpencodePath.length, 0)
    assert.equal(calls.createTerminal.length, 0)
    assert.deepEqual(calls.warn, [
      "OpenCode: could not resolve WSL distribution for pending OpenCode terminal (distro-unavailable).",
    ])
  }

  const opencodeCases: Array<Partial<ConsumePendingTerminalOpenPorts>> = [
    { resolveOpencodePath: () => undefined },
    { resolveOpencodePath: () => 42 as unknown as string },
    { resolveOpencodePath: () => "opencode" },
    { resolveOpencodePath: () => "/usr/bin/../opencode" },
    {
      resolveOpencodePath: () => {
        throw new Error("lookup failed")
      },
    },
  ]
  for (const overrides of opencodeCases) {
    const { ports, calls } = makePorts({
      currentRemoteFolders: remoteFolders,
      ...overrides,
    })
    const result = await consumePendingTerminalOpen(wslRecord(), ports)
    assert.deepEqual(result, { kind: "cleared", reason: "failed" })
    assert.equal(calls.clearPending, 1)
    assert.equal(calls.createTerminal.length, 0)
    assert.deepEqual(calls.warn, [
      "OpenCode: could not resolve opencode executable for pending terminal (opencode-missing).",
    ])
  }

  const terminal = makePorts({
    currentRemoteFolders: remoteFolders,
    createTerminal: async () => {
      throw new Error("terminal failed")
    },
  })
  assert.deepEqual(await consumePendingTerminalOpen(wslRecord(), terminal.ports), {
    kind: "cleared",
    reason: "failed",
  })
  assert.equal(terminal.calls.clearPending, 1)
  assert.deepEqual(terminal.calls.warn, [
    "OpenCode: could not open pending OpenCode terminal (failed:terminal).",
  ])

  const clearFail = makePorts({
    currentRemoteFolders: remoteFolders,
    clearPending: async () => {
      throw new Error("clear failed")
    },
  })
  const result = await consumePendingTerminalOpen(wslRecord(), clearFail.ports)
  assert.equal(result.kind, "opened")
})
