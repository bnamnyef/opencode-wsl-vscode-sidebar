// @spec:target-path-actions @ac:AC-28 @ac:AC-29 @ac:AC-30 @ac:AC-31 @ac:AC-32 @ac:AC-33 @ac:AC-34
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  PENDING_DIRECTORY_OPEN_KEY,
  PENDING_DIRECTORY_OPEN_TTL_MS,
  PENDING_DIRECTORY_OPEN_VERSION,
  PENDING_TERMINAL_OPEN_KEY,
  PENDING_TERMINAL_OPEN_TTL_MS,
  PENDING_TERMINAL_OPEN_VERSION,
  consumePendingDirectoryOpen,
  decodeWslListOutput,
  directoryTargetWarning,
  extractDirectoryActionArgument,
  isPendingDirectoryOpenFresh,
  openDirectoryTarget,
  parsePendingDirectoryOpen,
  parseWslDistroList,
  pendingDirectoryOpenMatches,
  resolveDirectoryTarget,
  resolveTargetDistro,
  type CurrentRemoteFolder,
  type DirectoryActionPorts,
  type DirectoryUri,
  type OpenFolderOptions,
  type PendingDirectoryOpen,
  type PendingTerminalOpen,
  type WslDistroEntry,
} from "../../src/core/directory-actions.ts"

const NOW = 1_800_000_000_000

type Calls = {
  listDistros: number
  expandTilde: Array<[string, string]>
  createTerminal: Array<{ cwd: DirectoryUri; name: string }>
  openFolder: Array<{ uri: DirectoryUri; options: OpenFolderOptions }>
  writePending: PendingDirectoryOpen[]
  clearPending: number
  writeTerminalPending: PendingTerminalOpen[]
  clearTerminalPending: number
  events: string[]
  warn: string[]
  hasRemoteWsl: number
  currentWslAuthority: number
  readPending: number
  currentRemoteFolders: number
}

function makePorts(overrides: Partial<DirectoryActionPorts> = {}) {
  let stored: unknown = undefined
  let storedTerminal: unknown = undefined
  const extra = { sessionExists: 0, openSession: 0, recordOpened: 0, launchSession: 0 }
  const calls: Calls = {
    listDistros: 0,
    expandTilde: [],
    createTerminal: [],
    openFolder: [],
    writePending: [],
    clearPending: 0,
    writeTerminalPending: [],
    clearTerminalPending: 0,
    events: [],
    warn: [],
    hasRemoteWsl: 0,
    currentWslAuthority: 0,
    readPending: 0,
    currentRemoteFolders: 0,
  }
  const ports: DirectoryActionPorts & Record<string, unknown> = {
    isTrusted: () => true,
    isVirtualWorkspace: () => false,
    hasRemoteWsl: () => {
      calls.hasRemoteWsl += 1
      return true
    },
    currentWslAuthority: () => {
      calls.currentWslAuthority += 1
      return undefined
    },
    getConfiguredDistro: () => "",
    listDistros: async () => {
      calls.listDistros += 1
      return [{ name: "Ubuntu", isDefault: true }]
    },
    expandTilde: async (path, distro) => {
      calls.expandTilde.push([path, distro])
      return path === "~" ? "/home/test" : `/home/test${path.slice(1)}`
    },
    createTerminal: async (options) => {
      calls.createTerminal.push({ cwd: options.cwd, name: options.name })
    },
    openFolder: async (uri, options) => {
      calls.events.push("openFolder")
      calls.openFolder.push({ uri, options })
      return true
    },
    readPending: () => {
      calls.readPending += 1
      return stored
    },
    writePending: async (record) => {
      calls.events.push("writePending")
      calls.writePending.push(record)
      stored = record
    },
    clearPending: async () => {
      calls.clearPending += 1
      stored = undefined
    },
    readTerminalPending: () => storedTerminal,
    writeTerminalPending: async (record) => {
      calls.events.push("writeTerminalPending")
      calls.writeTerminalPending.push(record)
      storedTerminal = record
    },
    clearTerminalPending: async () => {
      calls.clearTerminalPending += 1
      storedTerminal = undefined
    },
    currentRemoteFolders: async () => {
      calls.currentRemoteFolders += 1
      return []
    },
    now: () => NOW,
    warn: (message) => {
      calls.warn.push(message)
    },
    sessionExists: () => {
      extra.sessionExists += 1
      return "exists"
    },
    openSession: () => {
      extra.openSession += 1
      return "opened"
    },
    recordOpened: () => {
      extra.recordOpened += 1
    },
    launchSession: () => {
      extra.launchSession += 1
    },
    ...overrides,
  }
  return {
    ports: ports as DirectoryActionPorts,
    calls,
    extra,
    getStored: () => stored,
    setStored: (value: unknown) => {
      stored = value
    },
    getTerminalStored: () => storedTerminal,
    setTerminalStored: (value: unknown) => {
      storedTerminal = value
    },
  }
}

function assertNoOpenSideEffects(calls: Calls) {
  assert.equal(calls.createTerminal.length, 0)
  assert.equal(calls.openFolder.length, 0)
  assert.equal(calls.writePending.length, 0)
  assert.equal(calls.clearPending, 0)
  assert.equal(calls.writeTerminalPending.length, 0)
  assert.equal(calls.clearTerminalPending, 0)
}

test("resolveDirectoryTarget uses project canonical P and session directory D with fallback", () => {
  assert.equal(
    resolveDirectoryTarget({ kind: "project", projectKey: "/home/proj" }),
    "/home/proj",
  )
  assert.equal(
    resolveDirectoryTarget({
      kind: "session",
      projectKey: "/home/proj",
      location: { directory: "/home/proj/worktree" },
    }),
    "/home/proj/worktree",
  )
  assert.equal(
    resolveDirectoryTarget({
      kind: "session",
      projectKey: "/home/proj",
      location: { directory: "" },
    }),
    "/home/proj",
  )
  assert.equal(
    resolveDirectoryTarget({ kind: "session", projectKey: "/home/proj" }),
    "/home/proj",
  )
  assert.equal(
    resolveDirectoryTarget({ kind: "session", projectKey: "/home/proj", location: null }),
    "/home/proj",
  )
  // Non-empty D is returned verbatim even when invalid; it is not replaced by P.
  assert.equal(
    resolveDirectoryTarget({
      kind: "session",
      projectKey: "/home/proj",
      location: { directory: "relative/path" },
    }),
    "relative/path",
  )
  assert.equal(
    resolveDirectoryTarget({
      kind: "session",
      projectKey: "/home/proj",
      location: { directory: "/home/proj/../escape" },
    }),
    "/home/proj/../escape",
  )
  assert.equal(
    resolveDirectoryTarget({ kind: "session", projectKey: "/home/proj", location: { directory: "   " } }),
    "   ",
  )
  assert.equal(resolveDirectoryTarget({ kind: "project", projectKey: "" }), undefined)
  assert.equal(resolveDirectoryTarget(null), undefined)
})

test("invalid project/session targets are rejected with warning and zero side effects", async () => {
  const invalidTargets: unknown[] = [
    "",
    "   ",
    "relative/path",
    "~/../x",
    "/home/../proj",
    "~user/x",
    "\\\\server\\share",
    "C:foo",
    "/home/a\u0000b",
    "/home/a\u007fb",
    "/home/a\u0085b",
    "/home/a\u2028b",
    "/home/a\u2029b",
    "/home/a\u202eb",
    "/home/a\u200bb",
    "/home/a\ufeffb",
    "/mnt/c/a/../b",
    "C:\\..\\x",
  ]
  for (const target of invalidTargets) {
    for (const mode of ["current-window", "new-window"] as const) {
      const { ports, calls } = makePorts()
      const result = await openDirectoryTarget({ target, mode }, ports)
      assert.equal(result.kind, "invalid", JSON.stringify(target))
      assert.equal(calls.warn.length, 1)
      assert.match(calls.warn[0], /invalid/)
      assert.equal(calls.listDistros, 0)
      assert.equal(calls.hasRemoteWsl, 0)
      assert.equal(calls.currentWslAuthority, 0)
      assert.equal(calls.expandTilde.length, 0)
      assertNoOpenSideEffects(calls)
    }
  }
})

test("untrusted and virtual workspaces block before target classification with zero side effects", async () => {
  for (const [overrides, expected] of [
    [{ isTrusted: () => false }, "untrusted"],
    [{ isVirtualWorkspace: () => true }, "virtual-workspace"],
  ] as const) {
    for (const target of ["/mnt/c/Users/a b", "/home/lobmag/work", "", "relative/path"]) {
      for (const mode of ["current-window", "new-window"] as const) {
        const { ports, calls, extra } = makePorts(overrides)
        const result = await openDirectoryTarget({ target, mode }, ports)
        assert.equal(result.kind, expected)
        assert.equal(calls.warn.length, 1)
        assert.match(calls.warn[0], new RegExp(expected))
        assert.equal(calls.listDistros, 0)
        assert.equal(calls.hasRemoteWsl, 0)
        assert.equal(calls.currentWslAuthority, 0)
        assert.equal(calls.expandTilde.length, 0)
        assertNoOpenSideEffects(calls)
        assert.deepEqual(extra, { sessionExists: 0, openSession: 0, recordOpened: 0, launchSession: 0 })
      }
    }
  }
})

test("Windows targets open a local terminal or local folder without Remote-WSL or wsl.exe calls", async () => {
  for (const [input, expectedPath] of [
    ["/mnt/c/Users/a b/项目", "C:\\Users\\a b\\项目"],
    ["/mnt/c/100%?#/a b", "C:\\100%?#\\a b"],
    ["C:\\Users\\a b\\项目", "C:\\Users\\a b\\项目"],
    ["C:/Users/x", "C:\\Users\\x"],
  ] as const) {
    const current = makePorts({ hasRemoteWsl: () => false })
    const currentResult = await openDirectoryTarget(
      { target: input, mode: "current-window" },
      current.ports,
    )
    assert.equal(currentResult.kind, "opened")
    if (currentResult.kind === "opened") {
      assert.equal(currentResult.platform, "windows")
      assert.equal(currentResult.path, expectedPath)
    }
    assert.deepEqual(current.calls.createTerminal, [
      { cwd: { scheme: "file", path: expectedPath }, name: "OpenCode · Directory" },
    ])
    assert.equal(current.calls.openFolder.length, 0)
    assert.equal(current.calls.listDistros, 0)
    assert.equal(current.calls.hasRemoteWsl, 0)
    assert.equal(current.calls.currentWslAuthority, 0)
    assert.equal(current.calls.expandTilde.length, 0)
    assert.equal(current.calls.writePending.length, 0)
    assert.equal(current.calls.clearPending, 0)
    assert.equal(current.calls.warn.length, 0)

    const fresh = makePorts()
    const newResult = await openDirectoryTarget(
      { target: input, mode: "new-window" },
      fresh.ports,
    )
    assert.equal(newResult.kind, "opened")
    if (newResult.kind === "opened") {
      assert.equal(newResult.platform, "windows")
      assert.equal(newResult.mode, "new-window")
      assert.equal(newResult.path, expectedPath)
    }
    assert.deepEqual(fresh.calls.openFolder, [
      { uri: { scheme: "file", path: expectedPath }, options: { forceNewWindow: true } },
    ])
    assert.equal(fresh.calls.createTerminal.length, 0)
    assert.equal(fresh.calls.listDistros, 0)
    assert.equal(fresh.calls.hasRemoteWsl, 0)
    assert.equal(fresh.calls.writePending.length, 0)
    assert.deepEqual(fresh.calls.writeTerminalPending, [
      {
        version: 1,
        target: { scheme: "file", path: expectedPath },
        createdAt: NOW,
      },
    ])
    assert.equal(fresh.calls.clearTerminalPending, 0)
    assert.deepEqual(fresh.calls.events, ["writeTerminalPending", "openFolder"])
    assert.equal(fresh.calls.warn.length, 0)
  }
})

test("Windows terminal and openFolder failures return typed failed results with warnings", async () => {
  const terminal = makePorts({
    createTerminal: async () => {
      throw new Error("terminal failed")
    },
  })
  const terminalResult = await openDirectoryTarget(
    { target: "/mnt/c/work", mode: "current-window" },
    terminal.ports,
  )
  assert.equal(terminalResult.kind, "failed")
  if (terminalResult.kind === "failed") assert.equal(terminalResult.category, "terminal")
  assert.equal(terminal.calls.warn.length, 1)
  assert.match(terminal.calls.warn[0], /failed/)
  assert.match(terminal.calls.warn[0], /terminal/)

  for (const openFolder of [
    async () => false,
    async () => {
      throw new Error("denied")
    },
  ]) {
    const folder = makePorts({ openFolder })
    const result = await openDirectoryTarget(
      { target: "/mnt/c/work", mode: "new-window" },
      folder.ports,
    )
    assert.equal(result.kind, "failed")
    if (result.kind === "failed") assert.equal(result.category, "open-folder")
    assert.equal(folder.calls.warn.length, 1)
    assert.match(folder.calls.warn[0], /failed/)
    assert.match(folder.calls.warn[0], /open-folder/)
    assert.equal(folder.calls.createTerminal.length, 0)
    assert.equal(folder.calls.clearPending, 0)
    assert.equal(folder.calls.writeTerminalPending.length, 1)
    assert.equal(folder.calls.clearTerminalPending, 1)
  }
})

test("untrusted and virtual guard port exceptions fail closed with zero side effects", async () => {
  for (const [overrides, expected] of [
    [
      {
        isTrusted: () => {
          throw new Error("trust check failed")
        },
      },
      "untrusted",
    ],
    [
      {
        isVirtualWorkspace: () => {
          throw new Error("virtual check failed")
        },
      },
      "virtual-workspace",
    ],
    [
      { isVirtualWorkspace: () => undefined as unknown as boolean },
      "virtual-workspace",
    ],
  ] as const) {
    const { ports, calls, extra } = makePorts(overrides)
    const result = await openDirectoryTarget(
      { target: "/home/lobmag/work", mode: "current-window" },
      ports,
    )
    assert.equal(result.kind, expected)
    assert.equal(calls.warn.length, 1)
    assert.match(calls.warn[0], new RegExp(expected))
    assert.equal(calls.listDistros, 0)
    assert.equal(calls.hasRemoteWsl, 0)
    assert.equal(calls.createTerminal.length, 0)
    assert.equal(calls.openFolder.length, 0)
    assertNoOpenSideEffects(calls)
    assert.deepEqual(extra, { sessionExists: 0, openSession: 0, recordOpened: 0, launchSession: 0 })
  }
})

test("WSL current-window action opens a remote terminal when connected to the same distro", async () => {
  const { ports, calls, extra } = makePorts({
    currentWslAuthority: () => {
      calls.currentWslAuthority += 1
      return "wsl+Ubuntu"
    },
  })
  const result = await openDirectoryTarget(
    { target: "/home/lobmag/work/a b/项目 100%?#", mode: "current-window" },
    ports,
  )
  assert.equal(result.kind, "opened")
  if (result.kind === "opened") {
    assert.equal(result.platform, "wsl")
    assert.equal(result.path, "/home/lobmag/work/a b/项目 100%?#")
    assert.equal(result.distro, "Ubuntu")
    assert.equal(result.authority, "wsl+Ubuntu")
  }
  assert.equal(calls.listDistros, 1)
  assert.equal(calls.hasRemoteWsl, 1)
  assert.equal(calls.currentWslAuthority, 1)
  assert.deepEqual(calls.createTerminal, [
    {
      cwd: {
        scheme: "vscode-remote",
        authority: "wsl+Ubuntu",
        path: "/home/lobmag/work/a b/项目 100%?#",
      },
      name: "OpenCode · Directory",
    },
  ])
  assert.equal(calls.openFolder.length, 0)
  assert.equal(calls.writePending.length, 0)
  assert.equal(calls.clearPending, 0)
  assert.equal(calls.warn.length, 0)
  assert.deepEqual(extra, { sessionExists: 0, openSession: 0, recordOpened: 0, launchSession: 0 })
})

test("WSL current-window action opens folder with reuse and writes pending when not connected or on another distro", async () => {
  for (const currentAuthority of [undefined, "wsl+Debian"]) {
    const { ports, calls, getStored } = makePorts({
      currentWslAuthority: () => currentAuthority,
    })
    const result = await openDirectoryTarget(
      { target: "/home/lobmag/work", mode: "current-window" },
      ports,
    )
    assert.equal(result.kind, "connected-pending")
    if (result.kind === "connected-pending") {
      assert.equal(result.platform, "wsl")
      assert.equal(result.mode, "current-window")
      assert.equal(result.distro, "Ubuntu")
      assert.equal(result.authority, "wsl+Ubuntu")
      assert.equal(result.path, "/home/lobmag/work")
      assert.deepEqual(result.record, {
        version: 1,
        authority: "wsl+Ubuntu",
        path: "/home/lobmag/work",
        createdAt: NOW,
      })
    }
    assert.deepEqual(calls.openFolder, [
      {
        uri: {
          scheme: "vscode-remote",
          authority: "wsl+Ubuntu",
          path: "/home/lobmag/work",
        },
        options: { forceReuseWindow: true },
      },
    ])
    assert.equal(calls.createTerminal.length, 0)
    assert.deepEqual(calls.writePending, [
      {
        version: 1,
        authority: "wsl+Ubuntu",
        path: "/home/lobmag/work",
        createdAt: NOW,
      },
    ])
    assert.equal(calls.clearPending, 0)
    assert.equal(calls.warn.length, 0)
    assert.deepEqual(getStored(), {
      version: 1,
      authority: "wsl+Ubuntu",
      path: "/home/lobmag/work",
      createdAt: NOW,
    })
  }
})

test("WSL new-window action opens a new window folder without writing pending", async () => {
  const { ports, calls, getStored } = makePorts()
  const result = await openDirectoryTarget(
    { target: "/home/lobmag/work", mode: "new-window" },
    ports,
  )
  assert.equal(result.kind, "opened")
  if (result.kind === "opened") {
    assert.equal(result.platform, "wsl")
    assert.equal(result.mode, "new-window")
    assert.equal(result.authority, "wsl+Ubuntu")
    assert.equal(result.path, "/home/lobmag/work")
  }
  assert.deepEqual(calls.openFolder, [
    {
      uri: {
        scheme: "vscode-remote",
        authority: "wsl+Ubuntu",
        path: "/home/lobmag/work",
      },
      options: { forceNewWindow: true },
    },
  ])
  assert.equal(calls.createTerminal.length, 0)
  assert.equal(calls.writePending.length, 0)
  assert.equal(calls.clearPending, 0)
  assert.equal(getStored(), undefined)
  assert.deepEqual(calls.writeTerminalPending, [
    {
      version: 1,
      target: {
        scheme: "vscode-remote",
        authority: "wsl+Ubuntu",
        path: "/home/lobmag/work",
      },
      createdAt: NOW,
    },
  ])
  assert.equal(calls.clearTerminalPending, 0)
  assert.deepEqual(calls.events, ["writeTerminalPending", "openFolder"])
  assert.equal(calls.warn.length, 0)
})

test("configured distro takes priority and tilde paths expand in the target distro", async () => {
  const { ports, calls } = makePorts({
    getConfiguredDistro: () => "Debian",
    listDistros: async () => {
      calls.listDistros += 1
      return [
        { name: "Ubuntu", isDefault: true },
        { name: "Debian", isDefault: false },
      ]
    },
    currentWslAuthority: () => "wsl+Debian",
  })
  const result = await openDirectoryTarget(
    { target: "~/x y/项目", mode: "current-window" },
    ports,
  )
  assert.equal(result.kind, "opened")
  if (result.kind === "opened") {
    assert.equal(result.distro, "Debian")
    assert.equal(result.authority, "wsl+Debian")
    assert.equal(result.path, "/home/test/x y/项目")
  }
  assert.deepEqual(calls.expandTilde, [["~/x y/项目", "Debian"]])
  assert.deepEqual(calls.createTerminal, [
    {
      cwd: {
        scheme: "vscode-remote",
        authority: "wsl+Debian",
        path: "/home/test/x y/项目",
      },
      name: "OpenCode · Directory",
    },
  ])

  const home = makePorts({
    currentWslAuthority: () => "wsl+Ubuntu",
  })
  const homeResult = await openDirectoryTarget({ target: "~", mode: "current-window" }, home.ports)
  assert.equal(homeResult.kind, "opened")
  if (homeResult.kind === "opened") assert.equal(homeResult.path, "/home/test")
  assert.deepEqual(home.calls.expandTilde, [["~", "Ubuntu"]])
})

test("tilde expansion failure or invalid output returns tilde-failed with zero open calls", async () => {
  const behaviors: Array<DirectoryActionPorts["expandTilde"]> = [
    async () => undefined,
    async () => "",
    async () => "relative/path",
    async () => "/home/../escape",
    async () => "/home//double",
    async () => "/home/a\u0000b",
    async () => "/home/a\u202eb",
    async () => {
      throw new Error("timeout with stderr secret")
    },
  ]
  for (const expandTilde of behaviors) {
    for (const mode of ["current-window", "new-window"] as const) {
      const { ports, calls } = makePorts({ expandTilde })
      const result = await openDirectoryTarget({ target: "~/x", mode }, ports)
      assert.equal(result.kind, "tilde-failed")
      assert.equal(calls.warn.length, 1)
      assert.match(calls.warn[0], /tilde-failed/)
      assert.equal(calls.warn[0].includes("secret"), false)
      assertNoOpenSideEffects(calls)
      assert.equal(calls.createTerminal.length, 0)
      assert.equal(calls.openFolder.length, 0)
    }
  }
})

test("distro resolution failures return distro-unavailable with warnings and zero open calls", async () => {
  const cases: Array<Partial<DirectoryActionPorts>> = [
    { getConfiguredDistro: () => "", listDistros: async () => [] },
    {
      getConfiguredDistro: () => "",
      listDistros: async () => [
        { name: "Ubuntu", isDefault: false },
        { name: "Debian", isDefault: false },
      ],
    },
    {
      getConfiguredDistro: () => "Fedora",
      listDistros: async () => [{ name: "Ubuntu", isDefault: true }],
    },
    { getConfiguredDistro: () => "Bad\u0000Name", listDistros: async () => [{ name: "Bad\u0000Name" }] },
    {
      getConfiguredDistro: () => "a@b",
      listDistros: async () => [{ name: "a@b", isDefault: true }],
    },
    {
      getConfiguredDistro: () => "Ubuntu 22.04",
      listDistros: async () => [{ name: "Ubuntu 22.04", isDefault: true }],
    },
    {
      getConfiguredDistro: () => "",
      listDistros: async () => [
        { name: "Ubuntu", isDefault: true },
        { name: "Debian", isDefault: true },
      ],
    },
    {
      getConfiguredDistro: () => "",
      listDistros: async () => {
        throw new Error("wsl list failed")
      },
    },
  ]
  for (const overrides of cases) {
    for (const mode of ["current-window", "new-window"] as const) {
      const { ports, calls } = makePorts(overrides)
      const result = await openDirectoryTarget({ target: "/home/x", mode }, ports)
      assert.equal(result.kind, "distro-unavailable")
      assert.equal(calls.warn.length, 1)
      assert.match(calls.warn[0], /distro-unavailable/)
      assert.equal(calls.hasRemoteWsl, 1)
      assert.ok(calls.listDistros <= 1)
      assert.equal(calls.expandTilde.length, 0)
      assertNoOpenSideEffects(calls)
    }
  }
})

test("missing Remote-WSL returns remote-wsl-missing for WSL targets without opening anything", async () => {
  for (const target of ["/home/x", "~/x"]) {
    for (const mode of ["current-window", "new-window"] as const) {
      const { ports, calls } = makePorts({ hasRemoteWsl: () => false })
      const result = await openDirectoryTarget({ target, mode }, ports)
      assert.equal(result.kind, "remote-wsl-missing")
      assert.equal(calls.warn.length, 1)
      assert.match(calls.warn[0], /remote-wsl-missing/)
      assert.equal(calls.listDistros, 0)
      assert.equal(calls.expandTilde.length, 0)
      assertNoOpenSideEffects(calls)
    }
  }

  const precedence = makePorts({
    hasRemoteWsl: () => false,
    listDistros: async () => {
      throw new Error("must not be called")
    },
  })
  const result = await openDirectoryTarget(
    { target: "/home/x", mode: "current-window" },
    precedence.ports,
  )
  assert.equal(result.kind, "remote-wsl-missing")
  assert.equal(precedence.calls.listDistros, 0)
  assertNoOpenSideEffects(precedence.calls)
})

test("WSL openFolder rejection or false clears pending and returns failed with category", async () => {
  for (const mode of ["current-window", "new-window"] as const) {
    for (const openFolder of [
      async () => false,
      async () => {
        throw new Error("open refused")
      },
    ]) {
      const { ports, calls, setStored } = makePorts({ openFolder })
      setStored({
        version: 1,
        authority: "wsl+Ubuntu",
        path: "/old/path",
        createdAt: NOW,
      })
      const result = await openDirectoryTarget({ target: "/home/x", mode }, ports)
      assert.equal(result.kind, "failed")
      if (result.kind === "failed") assert.equal(result.category, "open-folder")
      assert.equal(calls.warn.length, 1)
      assert.match(calls.warn[0], /failed/)
      assert.match(calls.warn[0], /open-folder/)
      assert.equal(calls.writePending.length, 0)
      if (mode === "current-window") {
        assert.equal(calls.clearPending, 1)
        assert.equal(calls.writeTerminalPending.length, 0)
        assert.equal(calls.clearTerminalPending, 0)
      } else {
        assert.equal(calls.clearPending, 0)
        assert.equal(calls.writeTerminalPending.length, 1)
        assert.equal(calls.clearTerminalPending, 1)
      }
      assert.equal(calls.createTerminal.length, 0)
    }
  }
})

test("WSL terminal and pending write failures return failed with category and clear pending", async () => {
  const terminal = makePorts({
    currentWslAuthority: () => "wsl+Ubuntu",
    createTerminal: async () => {
      throw new Error("terminal refused")
    },
  })
  const terminalResult = await openDirectoryTarget(
    { target: "/home/x", mode: "current-window" },
    terminal.ports,
  )
  assert.equal(terminalResult.kind, "failed")
  if (terminalResult.kind === "failed") assert.equal(terminalResult.category, "terminal")
  assert.match(terminal.calls.warn[0], /failed/)
  assert.match(terminal.calls.warn[0], /terminal/)
  assert.equal(terminal.calls.clearPending, 1)

  const pending = makePorts({
    writePending: async () => {
      throw new Error("storage failed")
    },
  })
  const pendingResult = await openDirectoryTarget(
    { target: "/home/x", mode: "current-window" },
    pending.ports,
  )
  assert.equal(pendingResult.kind, "failed")
  if (pendingResult.kind === "failed") assert.equal(pendingResult.category, "pending")
  assert.match(pending.calls.warn[0], /failed/)
  assert.match(pending.calls.warn[0], /pending/)
  assert.equal(pending.calls.clearPending, 1)
})

test("ports.now failure returns failed pending without throwing or writing", async () => {
  const { ports, calls, getStored } = makePorts({
    now: () => {
      throw new Error("clock failed")
    },
  })
  const result = await openDirectoryTarget(
    { target: "/home/x", mode: "current-window" },
    ports,
  )
  assert.equal(result.kind, "failed")
  if (result.kind === "failed") assert.equal(result.category, "pending")
  assert.equal(calls.warn.length, 1)
  assert.match(calls.warn[0], /failed/)
  assert.match(calls.warn[0], /pending/)
  assert.equal(calls.writePending.length, 0)
  assert.equal(calls.createTerminal.length, 0)
  assert.equal(getStored(), undefined)
})

test("pending record writes overwrite the single record", async () => {
  let now = NOW
  const { ports, calls, getStored } = makePorts({ now: () => now })
  const first = await openDirectoryTarget({ target: "/home/first", mode: "current-window" }, ports)
  assert.equal(first.kind, "connected-pending")
  now = NOW + 5_000
  const second = await openDirectoryTarget({ target: "/home/second", mode: "current-window" }, ports)
  assert.equal(second.kind, "connected-pending")
  assert.equal(calls.writePending.length, 2)
  assert.deepEqual(getStored(), {
    version: 1,
    authority: "wsl+Ubuntu",
    path: "/home/second",
    createdAt: NOW + 5_000,
  })
})

test("resolveTargetDistro validates configured value and resolves default or unique distro", () => {
  const both: WslDistroEntry[] = [
    { name: "Ubuntu", isDefault: true },
    { name: "Debian", isDefault: false },
  ]
  assert.deepEqual(resolveTargetDistro("Debian", both), { kind: "resolved", distro: "Debian" })
  assert.deepEqual(resolveTargetDistro("ubuntu", both), { kind: "resolved", distro: "Ubuntu" })
  assert.deepEqual(resolveTargetDistro("", both), { kind: "resolved", distro: "Ubuntu" })
  assert.deepEqual(resolveTargetDistro("   ", both), { kind: "resolved", distro: "Ubuntu" })
  assert.deepEqual(resolveTargetDistro("Fedora", both), {
    kind: "unavailable",
    reason: "configured-missing",
  })
  assert.deepEqual(resolveTargetDistro("Bad\u0000Name", both), {
    kind: "unavailable",
    reason: "configured-invalid",
  })
  for (const bad of [
    "Ubuntu 22.04",
    "a@b",
    "a#b",
    "a?b",
    "a:b",
    "a/b",
    "a\\b",
    "..",
  ]) {
    assert.deepEqual(
      resolveTargetDistro(bad, both),
      { kind: "unavailable", reason: "configured-invalid" },
      bad,
    )
  }
  assert.deepEqual(
    resolveTargetDistro("", [
      { name: "Ubuntu", isDefault: true },
      { name: "Debian", isDefault: true },
    ]),
    { kind: "unavailable", reason: "ambiguous-default" },
  )
  assert.deepEqual(resolveTargetDistro("", []), {
    kind: "unavailable",
    reason: "empty-list",
  })
  assert.deepEqual(
    resolveTargetDistro("", [
      { name: "Ubuntu", isDefault: false },
      { name: "Debian", isDefault: false },
    ]),
    { kind: "unavailable", reason: "no-default" },
  )
  assert.deepEqual(resolveTargetDistro("", [{ name: "Only", isDefault: false }]), {
    kind: "resolved",
    distro: "Only",
  })
  assert.deepEqual(resolveTargetDistro("", [{ name: "Only" }]), {
    kind: "resolved",
    distro: "Only",
  })
  assert.deepEqual(resolveTargetDistro("", null as unknown as WslDistroEntry[]), {
    kind: "unavailable",
    reason: "empty-list",
  })
})

test("pending pure functions validate shape, freshness boundaries, and exact matching", () => {
  assert.equal(PENDING_DIRECTORY_OPEN_KEY, "opencodeProjects.pendingDirectoryOpen")
  assert.equal(PENDING_DIRECTORY_OPEN_TTL_MS, 30_000)
  assert.equal(PENDING_DIRECTORY_OPEN_VERSION, 1)

  const valid: PendingDirectoryOpen = {
    version: 1,
    authority: "wsl+Ubuntu",
    path: "/home/a b/项目",
    createdAt: NOW,
  }
  assert.deepEqual(parsePendingDirectoryOpen(valid), valid)

  const invalid: unknown[] = [
    null,
    undefined,
    [],
    "record",
    42,
    { ...valid, version: 2 },
    { ...valid, version: "1" },
    { ...valid, authority: "" },
    { ...valid, authority: "Ubuntu" },
    { ...valid, authority: "wsl+" },
    { ...valid, authority: 42 },
    { ...valid, authority: "wsl+Bad\u0000" },
    { ...valid, authority: "wsl+Bad Name" },
    { ...valid, authority: "wsl+a@b" },
    { ...valid, authority: "wsl+a#b" },
    { ...valid, authority: "wsl+a?b" },
    { ...valid, authority: "wsl+a:b" },
    { ...valid, authority: "wsl+a/b" },
    { ...valid, authority: "wsl+a\\b" },
    { ...valid, authority: "wsl+.." },
    { ...valid, path: "" },
    { ...valid, path: "relative" },
    { ...valid, path: "/home/../x" },
    { ...valid, path: "/home//x" },
    { ...valid, path: 42 },
    { ...valid, path: "/home/a\u0000b" },
    { ...valid, createdAt: -1 },
    { ...valid, createdAt: "now" },
    { ...valid, createdAt: Number.NaN },
    { ...valid, createdAt: Number.POSITIVE_INFINITY },
    { version: 1, authority: "wsl+Ubuntu", path: "/home/x" },
    { version: 1, authority: "wsl+Ubuntu", createdAt: NOW },
  ]
  for (const raw of invalid) {
    assert.equal(parsePendingDirectoryOpen(raw), undefined, JSON.stringify(raw))
  }

  assert.equal(isPendingDirectoryOpenFresh(valid, NOW), true)
  assert.equal(isPendingDirectoryOpenFresh(valid, NOW + 29_999), true)
  assert.equal(isPendingDirectoryOpenFresh(valid, NOW + 30_000), false)
  assert.equal(isPendingDirectoryOpenFresh(valid, NOW + 30_001), false)
  assert.equal(isPendingDirectoryOpenFresh(valid, NOW - 1), false)

  assert.equal(pendingDirectoryOpenMatches(valid, "wsl+Ubuntu", "/home/a b/项目", NOW + 29_999), true)
  assert.equal(pendingDirectoryOpenMatches(valid, "wsl+Debian", "/home/a b/项目", NOW), false)
  assert.equal(pendingDirectoryOpenMatches(valid, "wsl+Ubuntu", "/home/a b/项目/", NOW), false)
  assert.equal(pendingDirectoryOpenMatches(valid, "wsl+Ubuntu", "/home/a b/项目", NOW + 30_000), false)
  assert.equal(pendingDirectoryOpenMatches({ ...valid, version: 2 }, "wsl+Ubuntu", "/home/a b/项目", NOW), false)
})

function makeConsumePorts(overrides: Partial<{
  currentRemoteFolders: () => Promise<readonly CurrentRemoteFolder[]> | readonly CurrentRemoteFolder[]
  openRemoteTerminal: (target: { authority: string; path: string }) => Promise<void> | void
  clearPending: () => Promise<void> | void
  now: () => number
  isTrusted: () => boolean
  isVirtualWorkspace: () => boolean
  warn: (message: string) => void
}> = {}) {
  const opened: Array<{ authority: string; path: string }> = []
  const warnings: string[] = []
  let cleared = 0
  const ports = {
    currentRemoteFolders: async (): Promise<readonly CurrentRemoteFolder[]> => [
      { authority: "wsl+Ubuntu", path: "/home/a b/项目" },
    ],
    openRemoteTerminal: async (target: { authority: string; path: string }) => {
      opened.push(target)
    },
    clearPending: async () => {
      cleared += 1
    },
    now: () => NOW + 1_000,
    isTrusted: () => true,
    isVirtualWorkspace: () => false,
    warn: (message: string) => {
      warnings.push(message)
    },
    ...overrides,
  }
  return {
    ports,
    opened,
    warnings,
    getCleared: () => cleared,
  }
}

test("consumePendingDirectoryOpen opens remote terminal and clears on fresh matching activation", async () => {
  const valid: PendingDirectoryOpen = {
    version: 1,
    authority: "wsl+Ubuntu",
    path: "/home/a b/项目",
    createdAt: NOW,
  }
  const { ports, opened, getCleared } = makeConsumePorts()
  const result = await consumePendingDirectoryOpen(valid, ports)
  assert.deepEqual(result, {
    kind: "opened",
    authority: "wsl+Ubuntu",
    path: "/home/a b/项目",
  })
  assert.deepEqual(opened, [{ authority: "wsl+Ubuntu", path: "/home/a b/项目" }])
  assert.equal(getCleared(), 1)
})

test("consumePendingDirectoryOpen ignores absent pending and clears invalid, expired, mismatched, and failed records without opening", async () => {
  const ignored = makeConsumePorts()
  assert.deepEqual(await consumePendingDirectoryOpen(undefined, ignored.ports), { kind: "ignored" })
  assert.deepEqual(await consumePendingDirectoryOpen(null, ignored.ports), { kind: "ignored" })
  assert.equal(ignored.getCleared(), 0)
  assert.equal(ignored.opened.length, 0)

  const base: PendingDirectoryOpen = {
    version: 1,
    authority: "wsl+Ubuntu",
    path: "/home/a b/项目",
    createdAt: NOW,
  }
  const cases: Array<[unknown, Partial<Parameters<typeof makeConsumePorts>[0]>, string]> = [
    [{ ...base, version: 2 }, {}, "invalid"],
    [{ ...base, path: "../bad" }, {}, "invalid"],
    [base, { now: () => NOW + 30_000 }, "expired"],
    [base, { now: () => NOW + 30_001 }, "expired"],
    [base, { currentRemoteFolders: () => [] }, "mismatch"],
    [base, { currentRemoteFolders: () => [{ authority: "wsl+Debian", path: base.path }] }, "mismatch"],
    [base, { currentRemoteFolders: () => [{ authority: "wsl+Ubuntu", path: "/home/a b/项目/" }] }, "mismatch"],
    [
      base,
      {
        openRemoteTerminal: async () => {
          throw new Error("terminal failed")
        },
      },
      "failed",
    ],
  ]
  for (const [raw, overrides, reason] of cases) {
    const { ports, opened, warnings, getCleared } = makeConsumePorts(overrides)
    const result = await consumePendingDirectoryOpen(raw, ports)
    assert.deepEqual(result, { kind: "cleared", reason })
    assert.equal(opened.length, 0)
    assert.equal(getCleared(), 1)
    if (reason === "failed") {
      assert.equal(warnings.length, 1)
      assert.match(warnings[0], /failed/)
      assert.equal(/secret/.test(warnings[0]), false)
    } else {
      assert.equal(warnings.length, 0)
    }
  }
})

test("consumePendingDirectoryOpen enforces trust/virtual guards with warning, clear, and zero opens", async () => {
  const base: PendingDirectoryOpen = {
    version: 1,
    authority: "wsl+Ubuntu",
    path: "/home/a b/项目",
    createdAt: NOW,
  }
  const cases: Array<[Parameters<typeof makeConsumePorts>[0], string]> = [
    [{ isTrusted: () => false }, "untrusted"],
    [
      {
        isTrusted: () => {
          throw new Error("trust failed")
        },
      },
      "untrusted",
    ],
    [{ isVirtualWorkspace: () => true }, "virtual-workspace"],
    [
      {
        isVirtualWorkspace: () => {
          throw new Error("virtual failed")
        },
      },
      "virtual-workspace",
    ],
  ]
  for (const [overrides, reason] of cases) {
    const { ports, opened, warnings, getCleared } = makeConsumePorts(overrides)
    const result = await consumePendingDirectoryOpen(base, ports)
    assert.deepEqual(result, { kind: "cleared", reason })
    assert.equal(opened.length, 0)
    assert.equal(getCleared(), 1)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], new RegExp(reason))
    assert.equal(/secret/.test(warnings[0]), false)
  }
})

test("decodeWslListOutput decodes UTF-16LE with/without BOM and falls back to UTF-8", () => {
  const text = "NAME STATE VERSION\r\n* Ubuntu Running 2\r\nDebian Stopped 2\r\n"
  const withBom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])
  assert.equal(decodeWslListOutput(withBom), text)
  assert.equal(decodeWslListOutput(Buffer.from(text, "utf16le")), text)
  assert.equal(decodeWslListOutput(Buffer.from(text, "utf8")), text)
  assert.equal(decodeWslListOutput(Buffer.from("\ufeff" + text, "utf8")), text)
  assert.equal(decodeWslListOutput(text), text)
  assert.equal(decodeWslListOutput(Buffer.alloc(0)), "")
})

test("parseWslDistroList handles localized headers, default markers, spaced/Unicode names, duplicates, and bad output", () => {
  const sample = [
    "  NAME            STATE           VERSION",
    "* Ubuntu 22.04    Running         2",
    "Debian            Stopped         2",
    "Ubuntu 22.04      Stopped         2",
    "名称              状态            版本",
    "* 中文 发行版       Running         1",
    "* Bad\u0001Name     Running         2",
    "garbage line",
    "",
  ].join("\r\n")
  assert.deepEqual(parseWslDistroList(sample), [
    { name: "Ubuntu 22.04", isDefault: true },
    { name: "Debian", isDefault: false },
    { name: "中文 发行版", isDefault: true },
  ])
  assert.deepEqual(parseWslDistroList(""), [])
  assert.deepEqual(parseWslDistroList("no distros here"), [])
  assert.deepEqual(parseWslDistroList("*"), [])

  const utf16 = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from("NAME STATE VERSION\r\n* Ubuntu Running 2\r\n", "utf16le"),
  ])
  assert.deepEqual(parseWslDistroList(utf16), [{ name: "Ubuntu", isDefault: true }])
  assert.deepEqual(parseWslDistroList(Buffer.from("Ubuntu Stopped 2\r\n", "utf8")), [
    { name: "Ubuntu", isDefault: false },
  ])
})

test("extractDirectoryActionArgument unwraps TreeNode.row and validates string/object/string-arg shapes", () => {
  assert.deepEqual(extractDirectoryActionArgument("/home/x"), {
    kind: "valid",
    targetDirectory: "/home/x",
  })
  assert.deepEqual(
    extractDirectoryActionArgument({
      row: {
        kind: "project",
        projectKey: "/home/proj",
        targetDirectory: "/home/proj",
        sessionID: undefined,
      },
    }),
    {
      kind: "valid",
      targetDirectory: "/home/proj",
      projectKey: "/home/proj",
      rowKind: "project",
    },
  )
  assert.deepEqual(
    extractDirectoryActionArgument({
      row: {
        kind: "session",
        targetDirectory: "/home/proj/worktree",
        sessionID: "ses_1",
        projectKey: "/home/proj",
      },
    }),
    {
      kind: "valid",
      targetDirectory: "/home/proj/worktree",
      sessionID: "ses_1",
      projectKey: "/home/proj",
      rowKind: "session",
    },
  )
  assert.deepEqual(extractDirectoryActionArgument(""), {
    kind: "invalid",
    reason: "empty",
  })
  assert.deepEqual(extractDirectoryActionArgument({ targetDirectory: "" }), {
    kind: "invalid",
    reason: "empty",
  })

  const invalid: Array<[unknown, string]> = [
    [undefined, "type"],
    [null, "type"],
    [42, "type"],
    [[], "type"],
    [{}, "missing"],
    [{ row: null }, "type"],
    [{ row: 42 }, "type"],
    [{ targetDirectory: 42 }, "type"],
    [{ targetDirectory: null }, "missing"],
    [{ row: { targetDirectory: 7 } }, "type"],
    [{ row: { targetDirectory: "/ok", sessionID: 7 } }, "type"],
    [{ row: { targetDirectory: "/ok", sessionID: "" } }, "empty"],
    [{ row: { targetDirectory: "/ok", projectKey: false } }, "type"],
    [{ row: { targetDirectory: "/ok", projectKey: "" } }, "empty"],
    [{ row: { sessionID: "ses_1", projectKey: "/home/proj" } }, "missing"],
  ]
  for (const [arg, reason] of invalid) {
    assert.deepEqual(extractDirectoryActionArgument(arg), { kind: "invalid", reason })
  }
})

test("directoryTargetWarning maps every non-opened result to a safe category message", () => {
  const results = [
    { result: { kind: "invalid", reason: "empty" } as const, pattern: /invalid/ },
    { result: { kind: "untrusted" } as const, pattern: /untrusted/ },
    { result: { kind: "virtual-workspace" } as const, pattern: /virtual-workspace/ },
    { result: { kind: "remote-wsl-missing" } as const, pattern: /remote-wsl-missing/ },
    {
      result: { kind: "distro-unavailable", reason: "no-default" } as const,
      pattern: /distro-unavailable/,
    },
    { result: { kind: "tilde-failed" } as const, pattern: /tilde-failed/ },
    {
      result: { kind: "failed", category: "open-folder" } as const,
      pattern: /failed.*open-folder|open-folder.*failed/,
    },
  ]
  for (const { result, pattern } of results) {
    const message = directoryTargetWarning(result)
    assert.equal(typeof message, "string")
    assert.match(message as string, pattern)
  }
  assert.equal(
    directoryTargetWarning({
      kind: "opened",
      platform: "windows",
      mode: "current-window",
      path: "C:\\x",
    }),
    undefined,
  )
  assert.equal(
    directoryTargetWarning({
      kind: "connected-pending",
      platform: "wsl",
      mode: "current-window",
      path: "/home/x",
      distro: "Ubuntu",
      authority: "wsl+Ubuntu",
      record: {
        version: 1,
        authority: "wsl+Ubuntu",
        path: "/home/x",
        createdAt: NOW,
      },
      uri: {
        scheme: "vscode-remote",
        authority: "wsl+Ubuntu",
        path: "/home/x",
      },
    }),
    undefined,
  )
})


test("new-window pending terminal records are one-shot, single-key, and clear on failures", async () => {
  assert.equal(PENDING_TERMINAL_OPEN_KEY, "opencodeProjects.pendingTerminalOpen")
  assert.equal(PENDING_TERMINAL_OPEN_TTL_MS, 30_000)
  assert.equal(PENDING_TERMINAL_OPEN_VERSION, 1)

  let now = NOW
  const { ports, calls, getTerminalStored, getStored } = makePorts({ now: () => now })
  const first = await openDirectoryTarget({ target: "/mnt/c/first", mode: "new-window" }, ports)
  assert.equal(first.kind, "opened")
  now = NOW + 5_000
  const second = await openDirectoryTarget({ target: "/home/second", mode: "new-window" }, ports)
  assert.equal(second.kind, "opened")
  assert.equal(calls.writeTerminalPending.length, 2)
  assert.equal(calls.writePending.length, 0)
  assert.equal(calls.clearPending, 0)
  assert.equal(getStored(), undefined)
  assert.deepEqual(getTerminalStored(), {
    version: 1,
    target: {
      scheme: "vscode-remote",
      authority: "wsl+Ubuntu",
      path: "/home/second",
    },
    createdAt: NOW + 5_000,
  })

  const writeFail = makePorts({
    writeTerminalPending: async () => {
      throw new Error("storage failed")
    },
  })
  const writeResult = await openDirectoryTarget(
    { target: "/mnt/c/work", mode: "new-window" },
    writeFail.ports,
  )
  assert.equal(writeResult.kind, "failed")
  if (writeResult.kind === "failed") assert.equal(writeResult.category, "pending")
  assert.equal(writeFail.calls.openFolder.length, 0)
  assert.equal(writeFail.calls.clearTerminalPending, 1)
  assert.equal(writeFail.calls.writePending.length, 0)
  assert.equal(writeFail.calls.clearPending, 0)
  assert.match(writeFail.calls.warn[0], /pending/)

  for (const from of ["/mnt/c/work", "/home/work"]) {
    for (const openFolder of [
      async () => false,
      async () => {
        throw new Error("open refused")
      },
    ]) {
      const folder = makePorts({ openFolder })
      const result = await openDirectoryTarget({ target: from, mode: "new-window" }, folder.ports)
      assert.equal(result.kind, "failed")
      if (result.kind === "failed") assert.equal(result.category, "open-folder")
      assert.equal(folder.calls.writeTerminalPending.length, 1)
      assert.equal(folder.calls.clearTerminalPending, 1)
      assert.equal(folder.calls.writePending.length, 0)
      assert.equal(folder.calls.clearPending, 0)
      assert.equal(folder.calls.createTerminal.length, 0)
      assert.match(folder.calls.warn[0], /open-folder/)
    }

    const clock = makePorts({
      now: () => {
        throw new Error("clock failed")
      },
    })
    const clockResult = await openDirectoryTarget(
      { target: from, mode: "new-window" },
      clock.ports,
    )
    assert.equal(clockResult.kind, "failed")
    if (clockResult.kind === "failed") assert.equal(clockResult.category, "pending")
    assert.equal(clock.calls.writeTerminalPending.length, 0)
    assert.equal(clock.calls.openFolder.length, 0)
    assert.equal(clock.calls.clearTerminalPending, 1)
    assert.match(clock.calls.warn[0], /pending/)
  }
})
