// @spec:opencode-wsl-vscode-sidebar @ac:AC-7 @ac:AC-8
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  DEBOUNCE_MS,
  MAX_TERMINAL_TITLE_LENGTH,
  LaunchSpecError,
  buildLaunchSpec,
  createOpenSession,
  isAbsolutePosixPath,
  isValidSessionId,
  openSession,
  type LaunchSpec,
  type OpenSessionPorts,
  type SessionCheckStatus,
} from "../../src/core/launch.ts"
import type { SessionLike } from "../../src/core/model.ts"

const NOW = 1_800_000_000_000

function session(
  id = "ses_abc",
  directory = "/home/me/project",
  title = "Fix login",
  extra: Partial<SessionLike> = {},
): SessionLike {
  return {
    id,
    projectID: "p1",
    title,
    location: { directory },
    time: { updated: NOW },
    ...extra,
  }
}

type Recorder = {
  ports: OpenSessionPorts
  calls: string[]
  specs: LaunchSpec[]
  records: string[]
  setTime: (value: number) => void
  setExists: (value: SessionCheckStatus | (() => Promise<SessionCheckStatus>)) => void
  setOpen: (value: (spec: LaunchSpec) => void | Promise<void>) => void
  setRecord: (value: (id: string) => void | Promise<void>) => void
  refreshCount: () => number
}

function recorder(now = NOW): Recorder {
  const calls: string[] = []
  const specs: LaunchSpec[] = []
  const records: string[] = []
  let currentNow = now
  let exists: SessionCheckStatus | (() => Promise<SessionCheckStatus>) = "exists"
  let open: (spec: LaunchSpec) => void | Promise<void> = () => undefined
  let record: (id: string) => void | Promise<void> = () => undefined
  let refreshes = 0

  const ports: OpenSessionPorts = {
    async sessionExists(id) {
      calls.push(`exists:${id}`)
      if (typeof exists === "function") return exists()
      return exists
    },
    async openTerminal(spec) {
      calls.push(`open:${spec.sessionID}`)
      specs.push(spec)
      await open(spec)
    },
    async recordOpened(id) {
      calls.push(`record:${id}`)
      records.push(id)
      await record(id)
    },
    now: () => currentNow,
    requestRefresh() {
      refreshes += 1
    },
  }

  return {
    ports,
    calls,
    specs,
    records,
    setTime: (value) => {
      currentNow = value
    },
    setExists: (value) => {
      exists = value
    },
    setOpen: (value) => {
      open = value
    },
    setRecord: (value) => {
      record = value
    },
    refreshCount: () => refreshes,
  }
}

test("buildLaunchSpec builds exact wsl args with and without distro", () => {
  const base = session("ses_abc", "/home/me/project", "Fix login")
  assert.deepEqual(buildLaunchSpec(base, { opencodePath: "/home/me/.local/bin/opencode" }), {
    name: "OpenCode · Fix login",
    args: [
      "--cd",
      "/home/me/project",
      "--exec",
      "/home/me/.local/bin/opencode",
      "--session",
      "ses_abc",
    ],
    sessionID: "ses_abc",
  })
  assert.deepEqual(
    buildLaunchSpec(base, { distro: "Ubuntu", opencodePath: "/opt/opencode" }),
    {
      name: "OpenCode · Fix login",
      args: [
        "-d",
        "Ubuntu",
        "--cd",
        "/home/me/project",
        "--exec",
        "/opt/opencode",
        "--session",
        "ses_abc",
      ],
      sessionID: "ses_abc",
    },
  )
})

test("buildLaunchSpec preserves spaces/Unicode paths and sanitizes/truncates titles", () => {
  const spaced = session("ses_spaces-1", "/home/me/My 项目/a b", "  hello\n\tworld\u0007  ")
  const spec = buildLaunchSpec(spaced, { distro: "Ubuntu 22.04", opencodePath: "/home/u/My Bin/opencode" })
  assert.equal(spec.name, "OpenCode · hello world")
  assert.deepEqual(spec.args, [
    "-d",
    "Ubuntu 22.04",
    "--cd",
    "/home/me/My 项目/a b",
    "--exec",
    "/home/u/My Bin/opencode",
    "--session",
    "ses_spaces-1",
  ])

  const blank = buildLaunchSpec(session("ses_blank", "/a", " \n "), { opencodePath: "/bin/opencode" })
  assert.equal(blank.name, "OpenCode · (untitled)")

  const longTitle = "长".repeat(100)
  const long = buildLaunchSpec(session("ses_long", "/a", longTitle), { opencodePath: "/bin/opencode" })
  const titlePart = long.name.replace(/^OpenCode · /, "")
  assert.equal(Array.from(titlePart).length, MAX_TERMINAL_TITLE_LENGTH)
  assert.ok(titlePart.endsWith("…"))
  assert.doesNotMatch(long.name, /[\u0000-\u001f\u007f-\u009f]/)
})

test("buildLaunchSpec validates session id, paths and distro", () => {
  const opts = { opencodePath: "/bin/opencode" }
  for (const id of ["", "abc", "ses_", "ses_a b", "ses_a/b", "ses_a\n"]) {
    assert.equal(isValidSessionId(id), false)
    assert.throws(() => buildLaunchSpec(session(id, "/a"), opts), (error: unknown) => {
      assert.ok(error instanceof LaunchSpecError)
      assert.equal(error.code, "invalid-id")
      return true
    })
  }
  assert.equal(isValidSessionId("ses_A-z_09"), true)

  assert.throws(() => buildLaunchSpec(session("ses_a", "relative"), opts), (error: unknown) => {
    assert.ok(error instanceof LaunchSpecError)
    assert.equal(error.code, "invalid-directory")
    return true
  })
  assert.throws(() => buildLaunchSpec(session("ses_a", "/bad\npath"), opts), LaunchSpecError)
  assert.throws(() => buildLaunchSpec(session("ses_a", "/a\n"), opts), LaunchSpecError)
  assert.throws(
    () => buildLaunchSpec(session("ses_a"), { opencodePath: "bin/opencode" }),
    (error: unknown) => {
      assert.ok(error instanceof LaunchSpecError)
      assert.equal(error.code, "invalid-path")
      return true
    },
  )
  assert.throws(
    () => buildLaunchSpec(session("ses_a"), { opencodePath: "/bin/opencode\n" }),
    LaunchSpecError,
  )
  assert.throws(
    () => buildLaunchSpec(session("ses_a"), { opencodePath: "/" }),
    LaunchSpecError,
  )
  assert.throws(
    () => buildLaunchSpec(session("ses_a"), { distro: "bad\ndistro", opencodePath: "/bin/opencode" }),
    (error: unknown) => {
      assert.ok(error instanceof LaunchSpecError)
      assert.equal(error.code, "invalid-distro")
      return true
    },
  )
})

test("openSession validates id before preflight and ignores empty session ids", async () => {
  const r = recorder()
  const result = await openSession(
    { session: session("bad", "/a"), opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.equal(result.kind, "invalid")
  if (result.kind === "invalid") assert.equal(result.reason, "invalid-id")
  assert.deepEqual(r.calls, [])
})

test("openSession flow is preflight → build → openTerminal → recordOpened", async () => {
  const r = recorder()
  const result = await openSession(
    { session: session("ses_ok", "/a", "Task"), distro: "Ubuntu", opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.deepEqual(result, { kind: "opened", sessionID: "ses_ok", terminalName: "OpenCode · Task" })
  assert.deepEqual(r.calls, ["exists:ses_ok", "open:ses_ok", "record:ses_ok"])
  assert.deepEqual(r.specs[0].args, [
    "-d",
    "Ubuntu",
    "--cd",
    "/a",
    "--exec",
    "/bin/opencode",
    "--session",
    "ses_ok",
  ])
})

test("openSession debounces per session for 500ms measured before preflight", async () => {
  const r = recorder(1000)
  let release: ((value: SessionCheckStatus) => void) | undefined
  r.setExists(
    () =>
      new Promise<SessionCheckStatus>((resolve) => {
        release = resolve
      }),
  )

  const firstPromise = openSession({ session: session("ses_d"), opencodePath: "/bin/opencode" }, r.ports)
  // Second click while preflight is still pending must be debounced.
  const second = await openSession(
    { session: session("ses_d"), opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.deepEqual(second, { kind: "debounced", sessionID: "ses_d" })
  release?.("exists")
  assert.deepEqual(await firstPromise, {
    kind: "opened",
    sessionID: "ses_d",
    terminalName: "OpenCode · Fix login",
  })
  assert.deepEqual(r.calls, ["exists:ses_d", "open:ses_d", "record:ses_d"])

  // Exactly at 500ms another click is allowed.
  r.setTime(1500)
  r.setExists("exists")
  const third = await openSession(
    { session: session("ses_d"), opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.deepEqual(third, {
    kind: "opened",
    sessionID: "ses_d",
    terminalName: "OpenCode · Fix login",
  })
  assert.equal(r.calls.filter((call) => call === "exists:ses_d").length, 2)

  // A different session is not affected by the first session's debounce.
  const other = await openSession(
    { session: session("ses_other"), opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.deepEqual(other, {
    kind: "opened",
    sessionID: "ses_other",
    terminalName: "OpenCode · Fix login",
  })
})

test("openSession returns missing/offline/failed and requests refresh on missing", async () => {
  const r = recorder()
  r.setExists("missing")
  assert.deepEqual(await openSession({ session: session("ses_m"), opencodePath: "/bin/opencode" }, r.ports), {
    kind: "missing",
    sessionID: "ses_m",
  })
  assert.equal(r.refreshCount(), 1)
  assert.deepEqual(r.calls, ["exists:ses_m"])

  r.setExists("offline")
  assert.deepEqual(await openSession({ session: session("ses_o"), opencodePath: "/bin/opencode" }, r.ports), {
    kind: "offline",
    sessionID: "ses_o",
  })
  assert.equal(r.refreshCount(), 1)

  r.setExists("failed")
  const failed = await openSession({ session: session("ses_f"), opencodePath: "/bin/opencode" }, r.ports)
  assert.equal(failed.kind, "failed")
  if (failed.kind === "failed") assert.equal(failed.reason, "preflight-failed")

  r.setExists(async (): Promise<SessionCheckStatus> => {
    throw new Error("unexpected")
  })
  const thrown = await openSession({ session: session("ses_t"), opencodePath: "/bin/opencode" }, r.ports)
  assert.equal(thrown.kind, "failed")
  if (thrown.kind === "failed") {
    assert.equal(thrown.reason, "preflight-failed")
    assert.doesNotMatch(thrown.message, /unexpected/)
  }
})

test("openSession reports invalid spec before opening and launch failures without throwing", async () => {
  const r = recorder()
  const invalid = await openSession(
    { session: session("ses_bad_dir", "relative"), opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.equal(invalid.kind, "invalid")
  if (invalid.kind === "invalid") assert.equal(invalid.reason, "invalid-spec")
  assert.deepEqual(r.calls, ["exists:ses_bad_dir"])

  // Debounce timestamp was recorded before preflight, even for invalid spec.
  const debounced = await openSession(
    { session: session("ses_bad_dir", "relative"), opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.equal(debounced.kind, "debounced")

  r.setOpen(() => {
    throw new Error("terminal failed")
  })
  const launchFailed = await openSession(
    { session: session("ses_launch"), opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.equal(launchFailed.kind, "failed")
  if (launchFailed.kind === "failed") {
    assert.equal(launchFailed.reason, "launch-failed")
    assert.doesNotMatch(launchFailed.message, /terminal failed/)
  }
  assert.equal(r.records.length, 0)

  r.setOpen(() => undefined)
  r.setRecord(() => {
    throw new Error("state write failed")
  })
  const opened = await openSession(
    { session: session("ses_record"), opencodePath: "/bin/opencode" },
    r.ports,
  )
  assert.deepEqual(opened, {
    kind: "opened",
    sessionID: "ses_record",
    terminalName: "OpenCode · Fix login",
  })
})

test("openSession treats async recordOpened rejection as non-fatal and requestRefresh errors as safe", async () => {
  const r = recorder()
  r.setRecord(async () => {
    throw new Error("persist failed")
  })
  assert.deepEqual(
    await openSession({ session: session("ses_rec2"), opencodePath: "/bin/opencode" }, r.ports),
    { kind: "opened", sessionID: "ses_rec2", terminalName: "OpenCode · Fix login" },
  )

  const ports: OpenSessionPorts = {
    sessionExists: async (): Promise<SessionCheckStatus> => "missing",
    openTerminal: () => undefined,
    recordOpened: () => undefined,
    now: () => NOW,
    requestRefresh: () => {
      throw new Error("refresh failed")
    },
  }
  assert.deepEqual(await openSession({ session: session("ses_r"), opencodePath: "/bin/opencode" }, ports), {
    kind: "missing",
    sessionID: "ses_r",
  })
})

test("createOpenSession binds ports and shares debounce state", async () => {
  const r = recorder(2000)
  const open = createOpenSession(r.ports)
  assert.deepEqual(await open({ session: session("ses_bound"), opencodePath: "/bin/opencode" }), {
    kind: "opened",
    sessionID: "ses_bound",
    terminalName: "OpenCode · Fix login",
  })
  assert.deepEqual(await open({ session: session("ses_bound"), opencodePath: "/bin/opencode" }), {
    kind: "debounced",
    sessionID: "ses_bound",
  })
  assert.equal(DEBOUNCE_MS, 500)
})

test("debounce state is isolated per ports object", async () => {
  const first = recorder(1000)
  const second = recorder(1000)
  const item = session("ses_shared_id")
  const a = await openSession({ session: item, opencodePath: "/bin/opencode" }, first.ports)
  const b = await openSession({ session: item, opencodePath: "/bin/opencode" }, second.ports)
  assert.equal(a.kind, "opened")
  assert.equal(b.kind, "opened")
  assert.equal(first.records.length, 1)
  assert.equal(second.records.length, 1)
})

test("openSession handles synchronous throws from preflight and openTerminal", async () => {
  const preflightPorts: OpenSessionPorts = {
    sessionExists: () => {
      throw new Error("sync preflight failure")
    },
    openTerminal: () => undefined,
    recordOpened: () => undefined,
    now: () => NOW,
  }
  const preflight = await openSession(
    { session: session("ses_sync1"), opencodePath: "/bin/opencode" },
    preflightPorts,
  )
  assert.equal(preflight.kind, "failed")
  if (preflight.kind === "failed") assert.equal(preflight.reason, "preflight-failed")

  let recordCalls = 0
  const openPorts: OpenSessionPorts = {
    sessionExists: () => "exists",
    openTerminal: () => {
      throw new Error("sync terminal failure")
    },
    recordOpened: () => {
      recordCalls += 1
    },
    now: () => NOW,
  }
  const launch = await openSession(
    { session: session("ses_sync2"), opencodePath: "/bin/opencode" },
    openPorts,
  )
  assert.equal(launch.kind, "failed")
  if (launch.kind === "failed") assert.equal(launch.reason, "launch-failed")
  assert.equal(recordCalls, 0)
})

test("path validation allows root only for session directories and rejects U+2028/U+2029", () => {
  const rootSpec = buildLaunchSpec(session("ses_root", "/"), { opencodePath: "/bin/opencode" })
  assert.deepEqual(rootSpec.args, [
    "--cd",
    "/",
    "--exec",
    "/bin/opencode",
    "--session",
    "ses_root",
  ])
  assert.equal(isAbsolutePosixPath("/"), true)
  assert.equal(isAbsolutePosixPath("//"), false)
  assert.equal(isAbsolutePosixPath("///"), false)
  assert.equal(isAbsolutePosixPath("/a\u2028b"), false)
  assert.equal(isAbsolutePosixPath("relative"), false)
  assert.throws(
    () => buildLaunchSpec(session("ses_slash_dir", "//"), { opencodePath: "/bin/opencode" }),
    LaunchSpecError,
  )
  assert.throws(
    () => buildLaunchSpec(session("ses_root2", "/a\u2028b"), { opencodePath: "/bin/opencode" }),
    LaunchSpecError,
  )
  assert.throws(
    () => buildLaunchSpec(session("ses_root3", "/a"), { opencodePath: "/bin/opencode\u2029" }),
    LaunchSpecError,
  )
  assert.throws(
    () => buildLaunchSpec(session("ses_root4", "/a"), { opencodePath: "/" }),
    LaunchSpecError,
  )
  assert.throws(
    () => buildLaunchSpec(session("ses_root5", "/a"), { opencodePath: "//" }),
    LaunchSpecError,
  )
})

test("terminal title truncation counts surrogate pairs and clean controls", () => {
  const emojiTitle = "😀".repeat(60)
  const spec = buildLaunchSpec(session("ses_emoji", "/a", emojiTitle), {
    opencodePath: "/bin/opencode",
  })
  const title = spec.name.replace(/^OpenCode · /, "")
  assert.equal(Array.from(title).length, MAX_TERMINAL_TITLE_LENGTH)
  assert.ok(title.endsWith("…"))
  assert.equal(Array.from(title.slice(0, -1)).every((char) => char === "😀"), true)

  const controls = buildLaunchSpec(
    session("ses_ctrl", "/a", "a\u2028b\u2029c\u0000d"),
    { opencodePath: "/bin/opencode" },
  )
  assert.equal(controls.name, "OpenCode · a b c d")
})
