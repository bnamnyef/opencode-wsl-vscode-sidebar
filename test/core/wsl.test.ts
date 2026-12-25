// @spec:opencode-wsl-vscode-sidebar @ac:AC-9 @ac:AC-12
import { test } from "node:test"
import assert from "node:assert/strict"
import * as http from "node:http"
import { fetchInfo } from "../../src/core/api.ts"
import {
  DiscoveryError,
  OPENCODE_LOOKUP_COMMAND,
  OPENCODE_OVERRIDE_CHECK_COMMAND,
  assertSafeServiceUrl,
  createDiscovery,
  normalizeDistro,
  parseServiceFile,
  resolveOpencodePath,
  resolveWslExecutable,
  type Discovered,
  type WslExecResult,
  type WslRunner,
  type WslRunnerOptions,
} from "../../src/core/wsl.ts"

const NOW = 1_800_000_000_000

function serviceJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "svc",
    version: "2.6.7",
    url: "http://127.0.0.1:49374",
    pid: 123,
    password: "super-secret-password",
    ...overrides,
  })
}

function recordingRunner(
  handler: (args: readonly string[]) => WslExecResult | Promise<WslExecResult>,
): { run: WslRunner; calls: Array<{ file: string; args: readonly string[]; options: WslRunnerOptions }> } {
  const calls: Array<{ file: string; args: readonly string[]; options: WslRunnerOptions }> = []
  const run: WslRunner = async (file, args, options) => {
    calls.push({ file, args: [...args], options })
    return handler(args)
  }
  return { run, calls }
}

function defaultRunner() {
  return recordingRunner((args) => {
    if (args.includes(OPENCODE_LOOKUP_COMMAND)) {
      return { stdout: "/home/me/.local/bin/opencode\n", stderr: "" }
    }
    if (args.includes(OPENCODE_OVERRIDE_CHECK_COMMAND)) {
      const index = args.indexOf("_")
      return { stdout: `${String(args[index + 1] ?? "")}\n`, stderr: "" }
    }
    return { stdout: serviceJson(), stderr: "" }
  })
}

test("resolveWslExecutable requires an absolute drive SystemRoot on Windows and falls back only off Windows", () => {
  assert.equal(
    resolveWslExecutable({ SystemRoot: "C:\\Windows" }, "win32"),
    "C:\\Windows\\System32\\wsl.exe",
  )
  assert.equal(
    resolveWslExecutable({ SystemRoot: "D:\\Win\\" }, "win32"),
    "D:\\Win\\System32\\wsl.exe",
  )
  for (const bad of [{}, { SystemRoot: "" }, { SystemRoot: "Windows" }, { SystemRoot: "\\Windows" }, { SystemRoot: "C:\\bad\n" }]) {
    assert.throws(
      () => resolveWslExecutable(bad, "win32"),
      (error: unknown) => {
        assert.ok(error instanceof DiscoveryError)
        assert.equal(error.code, "wsl")
        return true
      },
    )
  }
  assert.equal(resolveWslExecutable({ SystemRoot: "C:\\Windows" }, "linux"), "wsl.exe")
  assert.equal(resolveWslExecutable({}, "linux"), "wsl.exe")
})

test("normalizeDistro handles default, trims, and rejects control characters", () => {
  assert.equal(normalizeDistro(undefined), undefined)
  assert.equal(normalizeDistro(""), undefined)
  assert.equal(normalizeDistro("   "), undefined)
  assert.equal(normalizeDistro(" Ubuntu 22.04 "), "Ubuntu 22.04")
  assert.throws(() => normalizeDistro("Ubuntu\n"), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "config")
    return true
  })
  assert.throws(() => normalizeDistro("bad\u0000name"), DiscoveryError)
  assert.throws(() => normalizeDistro(42 as unknown), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "config")
    return true
  })
})

test("assertSafeServiceUrl accepts only loopback http(s) URLs without credentials", () => {
  assert.equal(assertSafeServiceUrl("http://127.0.0.1:49374").hostname, "127.0.0.1")
  assert.equal(assertSafeServiceUrl("http://localhost:49374/").hostname, "localhost")
  assert.equal(assertSafeServiceUrl("https://[::1]:4443").hostname, "[::1]")
  for (const bad of [
    "ftp://127.0.0.1/x",
    "http://example.com:1234",
    "http://127.0.0.1.evil.com:1234",
    "http://user:pass@127.0.0.1:49374",
    "http://10.0.0.2:49374",
    "http://127.0.0.1:49374/\n",
    "http://127.0.0.1:49374/\u0000",
    "not a url",
    "",
  ]) {
    assert.throws(() => assertSafeServiceUrl(bad), (error: unknown) => {
      assert.ok(error instanceof DiscoveryError)
      assert.equal(error.code, "invalid-service")
      assert.doesNotMatch(error.message, /pass/)
      return true
    }, bad)
  }
})

test("resolveOpencodePath verifies a configured override as a regular executable in WSL", async () => {
  const { run, calls } = defaultRunner()
  assert.equal(
    await resolveOpencodePath({ configuredPath: " /opt/bin/opencode ", run }),
    "/opt/bin/opencode",
  )
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, [
    "--exec",
    "sh",
    "-c",
    OPENCODE_OVERRIDE_CHECK_COMMAND,
    "_",
    "/opt/bin/opencode",
  ])

  for (const bad of [
    "opencode",
    "./opencode",
    "/",
    "//",
    "///",
    "/opt/bad\npath",
    "/opt/bad\u0000path",
    "/opt/bad\n",
    "/opt/bad\u2028path",
  ]) {
    await assert.rejects(() => resolveOpencodePath({ configuredPath: bad, run }), (error: unknown) => {
      assert.ok(error instanceof DiscoveryError)
      assert.equal(error.code, "opencode-path")
      return true
    }, bad)
  }
  assert.equal(calls.length, 1)

  const failing = recordingRunner(() => Promise.reject(Object.assign(new Error("not executable"), { code: "EXIT" })))
  await assert.rejects(
    () => resolveOpencodePath({ configuredPath: "/opt/missing", run: failing.run }),
    (error: unknown) => {
      assert.ok(error instanceof DiscoveryError)
      assert.equal(error.code, "opencode-path")
      return true
    },
  )
})

test("resolveOpencodePath uses a WSL login shell command with exact argument arrays", async () => {
  const { run, calls } = defaultRunner()
  assert.equal(await resolveOpencodePath({ distro: "Ubuntu", run }), "/home/me/.local/bin/opencode")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, "wsl.exe")
  assert.deepEqual(calls[0].args, [
    "-d",
    "Ubuntu",
    "--exec",
    "bash",
    "-lc",
    OPENCODE_LOOKUP_COMMAND,
  ])
  assert.equal(calls[0].options.timeout, 15_000)

  const noDistro = defaultRunner()
  await resolveOpencodePath({ run: noDistro.run })
  assert.deepEqual(noDistro.calls[0].args, [
    "--exec",
    "bash",
    "-lc",
    OPENCODE_LOOKUP_COMMAND,
  ])
})

test("resolveOpencodePath maps runner failures to safe discovery errors", async () => {
  const timeout = recordingRunner(() => Promise.reject(Object.assign(new Error("timed out"), { killed: true })))
  await assert.rejects(() => resolveOpencodePath({ run: timeout.run }), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "timeout")
    return true
  })

  const missing = recordingRunner(() => Promise.reject(Object.assign(new Error("secret stderr"), { code: "ENOENT" })))
  await assert.rejects(() => resolveOpencodePath({ run: missing.run }), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "wsl")
    assert.doesNotMatch(error.message, /secret stderr/)
    return true
  })

  const relative = recordingRunner(() => ({ stdout: "bin/opencode\n", stderr: "" }))
  await assert.rejects(() => resolveOpencodePath({ run: relative.run }), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "opencode-path")
    return true
  })

  const empty = recordingRunner(() => ({ stdout: "  \n", stderr: "" }))
  await assert.rejects(() => resolveOpencodePath({ run: empty.run }), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "opencode-path")
    return true
  })
})

test("createDiscovery reads service.json, checks /api/info, resolves opencode and caches", async () => {
  const { run, calls } = defaultRunner()
  const checked: Array<{ url: string; password: string }> = []
  let infoCalls = 0
  const discovery = createDiscovery({
    getDistro: () => "",
    getOpencodePath: () => "",
    run,
    now: () => NOW,
    checkInfo: async (connection) => {
      infoCalls += 1
      checked.push({ url: connection.url, password: connection.password })
      return true
    },
  })

  const first = await discovery.discover()
  assert.deepEqual(first, {
    connection: { url: "http://127.0.0.1:49374", password: "super-secret-password" },
    opencodePath: "/home/me/.local/bin/opencode",
    checkedAt: NOW,
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].file, "wsl.exe")
  assert.deepEqual(calls[0].args, [
    "--exec",
    "sh",
    "-c",
    'cat "${XDG_STATE_HOME:-$HOME/.local/state}/opencode/service.json"',
  ])
  assert.deepEqual(calls[1].args, ["--exec", "bash", "-lc", OPENCODE_LOOKUP_COMMAND])
  assert.deepEqual(checked, [{ url: "http://127.0.0.1:49374", password: "super-secret-password" }])
  assert.equal(infoCalls, 1)

  const cached = await discovery.discover()
  assert.equal(cached, first)
  assert.equal(calls.length, 2)
  assert.equal(infoCalls, 1)

  await discovery.discover(true)
  assert.equal(calls.length, 4)
  assert.equal(infoCalls, 2)

  discovery.invalidate()
  await discovery.discover()
  assert.equal(calls.length, 6)
  assert.equal(infoCalls, 3)
})

test("createDiscovery uses distro and configured opencode override", async () => {
  const { run, calls } = defaultRunner()
  const discovery = createDiscovery({
    getDistro: () => " Ubuntu ",
    getOpencodePath: () => "/opt/opencode/bin/opencode",
    run,
    checkInfo: async () => true,
    now: () => 42,
  })
  const result = await discovery.discover()
  assert.equal(result.distro, "Ubuntu")
  assert.equal(result.opencodePath, "/opt/opencode/bin/opencode")
  assert.equal(result.checkedAt, 42)
  // Service read plus override executable verification; no login-shell lookup.
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].args, [
    "-d",
    "Ubuntu",
    "--exec",
    "sh",
    "-c",
    'cat "${XDG_STATE_HOME:-$HOME/.local/state}/opencode/service.json"',
  ])
  assert.deepEqual(calls[1].args, [
    "-d",
    "Ubuntu",
    "--exec",
    "sh",
    "-c",
    OPENCODE_OVERRIDE_CHECK_COMMAND,
    "_",
    "/opt/opencode/bin/opencode",
  ])
})

test("createDiscovery rejects invalid service files, info failures and unsafe hosts without leaking secrets", async () => {
  const cases: Array<{ stdout: string; code: string }> = [
    { stdout: "{not json", code: "service-file" },
    { stdout: serviceJson({ url: "http://example.com:49374" }), code: "invalid-service" },
    { stdout: serviceJson({ password: "" }), code: "invalid-service" },
    { stdout: JSON.stringify({ password: "super-secret-password" }), code: "invalid-service" },
    { stdout: JSON.stringify(null), code: "invalid-service" },
    { stdout: serviceJson({ id: undefined }), code: "invalid-service" },
    { stdout: serviceJson({ id: "" }), code: "invalid-service" },
    { stdout: serviceJson({ id: "bad\u0000id" }), code: "invalid-service" },
    { stdout: serviceJson({ id: "x".repeat(257) }), code: "invalid-service" },
    { stdout: serviceJson({ version: undefined }), code: "invalid-service" },
    { stdout: serviceJson({ version: "3.0.0" }), code: "invalid-service" },
    { stdout: serviceJson({ version: "2.x" }), code: "invalid-service" },
    { stdout: serviceJson({ pid: undefined }), code: "invalid-service" },
    { stdout: serviceJson({ pid: 0 }), code: "invalid-service" },
    { stdout: serviceJson({ pid: -1 }), code: "invalid-service" },
    { stdout: serviceJson({ pid: 1.5 }), code: "invalid-service" },
    { stdout: serviceJson({ pid: "123" }), code: "invalid-service" },
  ]
  for (const item of cases) {
    const { run } = recordingRunner(() => ({ stdout: item.stdout, stderr: "" }))
    const discovery = createDiscovery({ run, checkInfo: async () => true })
    await assert.rejects(() => discovery.discover(), (error: unknown) => {
      assert.ok(error instanceof DiscoveryError)
      assert.equal(error.code, item.code)
      assert.doesNotMatch(error.message, /super-secret-password/)
      assert.doesNotMatch(error.message, /49374/)
      assert.doesNotMatch(error.message, /\{/)
      return true
    })
  }

  const { run, calls } = defaultRunner()
  const falseInfo = createDiscovery({ run, checkInfo: async () => false })
  await assert.rejects(() => falseInfo.discover(), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "incompatible")
    return true
  })
  assert.equal(calls.length, 1)

  const throwingInfo = createDiscovery({
    run,
    checkInfo: async () => {
      throw Object.assign(new Error("boom super-secret-password"), { kind: "network" })
    },
  })
  await assert.rejects(() => throwingInfo.discover(), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "info")
    assert.doesNotMatch(error.message, /boom|super-secret-password/)
    return true
  })

  const timeoutInfo = createDiscovery({
    run,
    checkInfo: async () => {
      throw Object.assign(new Error("RAW-ERROR-TEXT super-secret-password"), { kind: "timeout" })
    },
  })
  await assert.rejects(() => timeoutInfo.discover(), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "timeout")
    assert.doesNotMatch(error.message, /RAW-ERROR-TEXT|super-secret-password/)
    return true
  })

  const timeoutCodeInfo = createDiscovery({
    run,
    checkInfo: async () => {
      throw Object.assign(new Error("RAW-ERROR-TEXT super-secret-password"), { code: "ETIMEDOUT" })
    },
  })
  await assert.rejects(() => timeoutCodeInfo.discover(), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "timeout")
    return true
  })

  const authInfo = createDiscovery({
    run,
    checkInfo: async () => {
      throw Object.assign(new Error("RAW-ERROR-TEXT super-secret-password"), {
        kind: "auth",
        status: 401,
      })
    },
  })
  await assert.rejects(() => authInfo.discover(), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "auth")
    assert.doesNotMatch(error.message, /RAW-ERROR-TEXT|super-secret-password/)
    return true
  })

  for (const thrown of [
    { kind: "http", status: 404 },
    { kind: "http", status: 200, message: "invalid OpenCode service info" },
    { status: 404 },
  ]) {
    const incompatibleInfo = createDiscovery({
      run,
      checkInfo: async () => {
        throw Object.assign(new Error("RAW-ERROR-TEXT"), thrown)
      },
    })
    await assert.rejects(() => incompatibleInfo.discover(), (error: unknown) => {
      assert.ok(error instanceof DiscoveryError)
      assert.equal(error.code, "incompatible")
      assert.doesNotMatch(error.message, /RAW-ERROR-TEXT/)
      return true
    })
  }
})

test("discovery verifies /api/info version and pid fail-closed with distinct error codes", async () => {
  type Mode = "ok" | "version" | "pid" | "major" | "401" | "404" | "badjson" | "noversion"
  let mode: Mode = "ok"
  const expectedAuth = `Basic ${Buffer.from("opencode:super-secret-password").toString("base64")}`
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401)
      res.end()
      return
    }
    if (req.url !== "/api/info") {
      res.writeHead(404)
      res.end()
      return
    }
    switch (mode) {
      case "ok":
        res.end(JSON.stringify({ version: "2.6.7", pid: 123 }))
        return
      case "version":
        res.end(JSON.stringify({ version: "2.6.8", pid: 123 }))
        return
      case "pid":
        res.end(JSON.stringify({ version: "2.6.7", pid: 999 }))
        return
      case "major":
        res.end(JSON.stringify({ version: "3.0.0", pid: 123 }))
        return
      case "401":
        res.writeHead(401)
        res.end()
        return
      case "404":
        res.writeHead(404)
        res.end()
        return
      case "badjson":
        res.end("{not json")
        return
      case "noversion":
        res.end(JSON.stringify({ pid: 123 }))
        return
    }
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no server address")
  const url = `http://127.0.0.1:${address.port}`
  const run: WslRunner = async (_file, args) => {
    if (args.includes(OPENCODE_LOOKUP_COMMAND)) {
      return { stdout: "/home/me/.local/bin/opencode\n", stderr: "" }
    }
    return { stdout: serviceJson({ url }), stderr: "" }
  }
  try {
    const okDiscovery = createDiscovery({ run, now: () => NOW })
    const ok = await okDiscovery.discover()
    assert.equal(ok.connection.url, url)
    assert.equal(ok.opencodePath, "/home/me/.local/bin/opencode")

    const expectations: Array<[Mode, string]> = [
      ["version", "incompatible"],
      ["pid", "incompatible"],
      ["major", "incompatible"],
      ["401", "auth"],
      ["404", "incompatible"],
      ["badjson", "incompatible"],
      ["noversion", "incompatible"],
    ]
    for (const [nextMode, code] of expectations) {
      mode = nextMode
      const discovery = createDiscovery({ run })
      await assert.rejects(
        () => discovery.discover(),
        (error: unknown) => {
          assert.ok(error instanceof DiscoveryError)
          assert.equal(error.code, code, nextMode)
          assert.doesNotMatch(error.message, /super-secret-password|not json/)
          return true
        },
      )
    }
  } finally {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test("createDiscovery preserves a fetchInfo timeout raised by checkInfo", async () => {
  const server = http.createServer((_req, _res) => {
    // Never respond: fetchInfo must time out.
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no server address")
  const { run } = recordingRunner(() => ({
    stdout: serviceJson({ url: `http://127.0.0.1:${address.port}` }),
    stderr: "",
  }))
  const discovery = createDiscovery({
    run,
    checkInfo: async (connection) => {
      await fetchInfo(connection, { timeoutMs: 25 })
      return true
    },
  })
  try {
    await assert.rejects(
      () => discovery.discover(),
      (error: unknown) => {
        assert.ok(error instanceof DiscoveryError)
        assert.equal(error.code, "timeout")
        return true
      },
    )
  } finally {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test("createDiscovery rejects invalid settings with config code before running WSL", async () => {
  let calls = 0
  const run: WslRunner = async () => {
    calls += 1
    return { stdout: serviceJson(), stderr: "" }
  }
  await assert.rejects(
    () =>
      createDiscovery({
        getDistro: () => "\nbad" as unknown as string,
        run,
        checkInfo: async () => true,
      }).discover(),
    (error: unknown) => {
      assert.ok(error instanceof DiscoveryError)
      assert.equal(error.code, "config")
      return true
    },
  )
  await assert.rejects(
    () =>
      createDiscovery({
        getOpencodePath: () => 123 as unknown as string,
        run,
        checkInfo: async () => true,
      }).discover(),
    (error: unknown) => {
      assert.ok(error instanceof DiscoveryError)
      assert.equal(error.code, "config")
      return true
    },
  )
  await assert.rejects(
    () =>
      createDiscovery({
        getOpencodePath: () => "/" as string,
        run,
        checkInfo: async () => true,
      }).discover(),
    (error: unknown) => {
      assert.ok(error instanceof DiscoveryError)
      assert.equal(error.code, "opencode-path")
      return true
    },
  )
  assert.equal(calls, 0)
})

test("createDiscovery caches by distro/override key and starts a new attempt for a changed key", async () => {
  let distro = "Ubuntu"
  let override: string | undefined = "/opt/opencode-a"
  let release: (() => void) | undefined
  const serviceCalls: string[][] = []
  const overrideChecks: string[][] = []
  const run: WslRunner = async (_file, args) => {
    if (args.includes(OPENCODE_OVERRIDE_CHECK_COMMAND)) {
      overrideChecks.push([...args])
      return { stdout: "", stderr: "" }
    }
    serviceCalls.push([...args])
    if (serviceCalls.length === 1) {
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    return { stdout: serviceJson(), stderr: "" }
  }
  let checks = 0
  const discovery = createDiscovery({
    getDistro: () => distro,
    getOpencodePath: () => override,
    run,
    checkInfo: async () => {
      checks += 1
      return true
    },
    now: () => NOW,
  })

  const first = discovery.discover()
  const same = discovery.discover()
  assert.equal(serviceCalls.length, 1)
  // Different key must not reuse the in-flight attempt.
  distro = "Debian"
  const different = discovery.discover()
  assert.equal(serviceCalls.length, 2)
  assert.deepEqual(serviceCalls[1].slice(0, 2), ["-d", "Debian"])
  release?.()
  const [a, b, c] = await Promise.all([first, same, different])
  assert.equal(a, b)
  assert.equal(a.distro, "Ubuntu")
  assert.equal(c.distro, "Debian")
  assert.equal(a.opencodePath, "/opt/opencode-a")
  assert.equal(c.opencodePath, "/opt/opencode-a")
  assert.equal(checks, 2)
  assert.equal(overrideChecks.length, 2)

  // Both keys are cached independently.
  assert.equal(await discovery.discover(), c)
  assert.equal(serviceCalls.length, 2)
  assert.equal(overrideChecks.length, 2)

  // Changing the override uses a new key and new attempt.
  distro = "Ubuntu"
  override = "/opt/opencode-b"
  const changed = await discovery.discover()
  assert.equal(changed.opencodePath, "/opt/opencode-b")
  assert.equal(serviceCalls.length, 3)
  assert.equal(overrideChecks.length, 3)
  assert.equal(checks, 3)

  // invalidate clears all keys.
  discovery.invalidate()
  await discovery.discover()
  assert.equal(serviceCalls.length, 4)
  assert.equal(overrideChecks.length, 4)
})

test("force discovery and invalidate supersede an in-flight attempt for the same key", async () => {
  const releases: Array<() => void> = []
  let serviceRuns = 0
  const run: WslRunner = async (_file, args) => {
    if (args.includes(OPENCODE_OVERRIDE_CHECK_COMMAND)) return { stdout: "", stderr: "" }
    serviceRuns += 1
    const runIndex = serviceRuns
    await new Promise<void>((resolve) => {
      releases.push(resolve)
    })
    return {
      stdout: serviceJson({ url: `http://127.0.0.1:${40000 + runIndex}` }),
      stderr: "",
    }
  }
  const discovery = createDiscovery({
    getDistro: () => "Ubuntu",
    getOpencodePath: () => "/opt/opencode-a",
    run,
    checkInfo: async () => true,
    now: () => NOW,
  })

  const stale = discovery.discover()
  assert.equal(serviceRuns, 1)
  const forced = discovery.discover(true)
  assert.equal(serviceRuns, 2)
  // Resolve stale first: its result must not populate the cache or replace the
  // newer forced attempt.
  releases[0]?.()
  await new Promise((resolve) => setTimeout(resolve, 5))
  let staleResolved = false
  void stale.then(() => {
    staleResolved = true
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(staleResolved, true)
  // A non-forced call now must share/use the newer forced attempt, not the
  // stale cached result.
  const afterForced = discovery.discover()
  assert.equal(serviceRuns, 2)
  releases[1]?.()
  const [staleResult, forcedResult, joined] = await Promise.all([stale, forced, afterForced])
  assert.equal(staleResult.connection.url, "http://127.0.0.1:40001")
  assert.equal(forcedResult.connection.url, "http://127.0.0.1:40002")
  assert.equal(joined.connection.url, "http://127.0.0.1:40002")
  assert.equal(await discovery.discover(), forcedResult)

  // invalidate() while an attempt is in flight: the stale attempt cannot cache,
  // and a later discover starts a fresh run.
  discovery.invalidate()
  const beforeInvalidate = discovery.discover()
  assert.equal(serviceRuns, 3)
  assert.equal(serviceRuns, 3)
  discovery.invalidate()
  const afterInvalidate = discovery.discover()
  assert.equal(serviceRuns, 4)
  releases[2]?.()
  releases[3]?.()
  const [oldResult, newResult] = await Promise.all([beforeInvalidate, afterInvalidate])
  assert.equal(oldResult.connection.url, "http://127.0.0.1:40003")
  assert.equal(newResult.connection.url, "http://127.0.0.1:40004")
  assert.equal(await discovery.discover(), newResult)
  assert.equal(serviceRuns, 4)
})

test("createDiscovery maps WSL timeout and missing executable errors", async () => {
  const timeoutRunner = recordingRunner(() => Promise.reject(Object.assign(new Error("x"), { killed: true })))
  const timeoutDiscovery = createDiscovery({ run: timeoutRunner.run, checkInfo: async () => true })
  await assert.rejects(() => timeoutDiscovery.discover(), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "timeout")
    return true
  })

  const enoentRunner = recordingRunner(() => Promise.reject(Object.assign(new Error("x"), { code: "ENOENT" })))
  const enoentDiscovery = createDiscovery({ run: enoentRunner.run, checkInfo: async () => true })
  await assert.rejects(() => enoentDiscovery.discover(), (error: unknown) => {
    assert.ok(error instanceof DiscoveryError)
    assert.equal(error.code, "wsl")
    return true
  })
})

test("createDiscovery is single-flight and force failure drops the previous cache", async () => {
  let release: (() => void) | undefined
  let callCount = 0
  const run: WslRunner = async (file, args) => {
    callCount += 1
    if (callCount === 1) {
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    if (args.includes(OPENCODE_LOOKUP_COMMAND)) return { stdout: "/usr/bin/opencode\n", stderr: "" }
    return { stdout: serviceJson(), stderr: "" }
  }
  let infoOk = true
  const discovery = createDiscovery({
    run,
    checkInfo: async () => infoOk,
    now: () => NOW,
  })

  const first = discovery.discover()
  const second = discovery.discover()
  assert.equal(callCount, 1)
  release?.()
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a, b)
  assert.equal(callCount, 2)

  infoOk = false
  await assert.rejects(() => discovery.discover(true), DiscoveryError)
  infoOk = true
  // Cache was cleared by the failed forced discovery, so the next call rediscovers.
  const recovered: Discovered = await discovery.discover()
  assert.equal(recovered.connection.url, "http://127.0.0.1:49374")
  assert.equal(callCount, 5)

  discovery.invalidate()
  infoOk = false
  await assert.rejects(() => discovery.discover(), DiscoveryError)
  assert.equal(callCount, 6)
  infoOk = true
  // A failed non-forced discovery had no cache to drop; retry works.
  assert.equal((await discovery.discover()).opencodePath, "/usr/bin/opencode")
  assert.equal(callCount, 8)
})
