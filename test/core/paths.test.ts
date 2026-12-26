// @spec:target-path-actions @ac:AC-27 @ac:AC-30 @ac:AC-34
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  buildRemoteUriParts,
  buildTildeExpandArgs,
  classifyTargetPath,
  isVirtualWorkspace,
  normalizeDistroName,
  parseTildeExpandOutput,
  remoteAuthorityForDistro,
} from "../../src/core/paths.ts"

test("classifies Windows, WSL, and invalid target paths from the frozen table", () => {
  const windows: Array<[string, string]> = [
    ["/mnt/c", "C:\\"],
    ["/mnt/c/", "C:\\"],
    ["/mnt/C", "C:\\"],
    ["/mnt/c/Users/a b/项目", "C:\\Users\\a b\\项目"],
    ["/mnt/c/100%?#/a b", "C:\\100%?#\\a b"],
    ["C:\\Users\\a b\\项目", "C:\\Users\\a b\\项目"],
    ["C:/Users/x", "C:\\Users\\x"],
    ["C:/", "C:\\"],
    ["d:/work/项目 100%?#", "D:\\work\\项目 100%?#"],
  ]
  for (const [input, expected] of windows) {
    assert.deepEqual(classifyTargetPath(input), { kind: "windows", path: expected }, input)
  }

  const wsl: Array<[string, boolean]> = [
    ["/home/lobmag/work", false],
    ["/home/lobmag/work/a b/项目", false],
    ["/", false],
    ["/mnt/wsl", false],
    ["/mnt/wsl/foo", false],
    ["/mnt/wslg", false],
    ["/mnt/wslg/foo", false],
    ["/mnt/cc", false],
    ["/mnt/cc/x", false],
    ["/mnt/foo", false],
    ["/mnt/foo/bar", false],
    ["~", true],
    ["~/x", true],
    ["~/x y/项目", true],
  ]
  for (const [input, needsTildeExpansion] of wsl) {
    assert.deepEqual(
      classifyTargetPath(input),
      {
        kind: "wsl",
        path: input,
        needsTildeExpansion,
      },
      input,
    )
  }
})

test("rejects invalid paths: dot-dot, empty, relative, tilde-user, UNC, drive-relative, controls, BiDi, zero-width", () => {
  const invalid: unknown[] = [
    "/mnt/c/a/../b",
    "/mnt/c/../../Windows",
    "C:\\..\\x",
    "/home/../etc",
    "",
    "   ",
    "\t\n",
    "relative/path",
    "./relative",
    "~user",
    "~user/x",
    "\\\\server\\share",
    "//server/share",
    "C:foo",
    "C:",
    "/mnt/c/a\u0000b",
    "/mnt/c/a\u0001b",
    "/home/a\u001fb",
    "/home/a\u007fb",
    "/home/a\u0085b",
    "/home/a\u2028b",
    "/home/a\u2029b",
    "/home/a\u061cb",
    "/home/a\u200eb",
    "/home/a\u200fb",
    "/home/a\u202ab",
    "/home/a\u202eb",
    "/home/a\u2066b",
    "/home/a\u2069b",
    "/home/a\u200bb",
    "/home/a\u200cb",
    "/home/a\u200db",
    "/home/a\u2060b",
    "/home/a\ufeffb",
    null,
    undefined,
    123,
    ["/home/x"],
    { path: "/home/x" },
  ]
  for (const input of invalid) {
    const result = classifyTargetPath(input)
    assert.equal(result.kind, "invalid", JSON.stringify(input))
    if (result.kind === "invalid") {
      assert.equal(typeof result.reason, "string")
      assert.ok(result.reason.length > 0)
    }
  }
})

test("isVirtualWorkspace keeps empty, file, and vscode-remote windows non-virtual", () => {
  assert.equal(isVirtualWorkspace({}), false)
  assert.equal(isVirtualWorkspace({ workspaceFolders: [] }), false)
  assert.equal(isVirtualWorkspace({ workspaceFile: { scheme: "file" } }), false)
  assert.equal(isVirtualWorkspace({ workspaceFolders: [{ uri: { scheme: "file" } }] }), false)
  assert.equal(
    isVirtualWorkspace({
      workspaceFile: { scheme: "vscode-remote", authority: "wsl+Ubuntu" },
    }),
    false,
  )
  assert.equal(
    isVirtualWorkspace({
      workspaceFolders: [
        { uri: { scheme: "file" } },
        { uri: { scheme: "vscode-remote", authority: "wsl+Ubuntu" } },
      ],
    }),
    false,
  )
})

test("isVirtualWorkspace marks untitled, vscode-vfs, memfs, other schemes, and malformed shapes virtual", () => {
  const virtualInputs: unknown[] = [
    { workspaceFile: { scheme: "untitled" } },
    { workspaceFolders: [{ uri: { scheme: "untitled" } }] },
    { workspaceFolders: [{ uri: { scheme: "vscode-vfs" } }] },
    { workspaceFolders: [{ uri: { scheme: "memfs" } }] },
    { workspaceFile: { scheme: "vscode-vfs" } },
    { workspaceFolders: [{ uri: { scheme: "file" } }, { uri: { scheme: "memfs" } }] },
    { workspaceFolders: [{ uri: { scheme: "github" } }] },
    null,
    undefined,
    "file:///x",
    [],
    { workspaceFile: {} },
    { workspaceFile: { scheme: 42 } },
    { workspaceFile: "file" },
    { workspaceFolders: "bad" },
    { workspaceFolders: [{}] },
    { workspaceFolders: [null] },
    { workspaceFolders: [{ uri: null }] },
    { workspaceFolders: [{ uri: {} }] },
    { workspaceFolders: [{ uri: { scheme: 7 } }] },
  ]
  for (const input of virtualInputs) {
    assert.equal(isVirtualWorkspace(input), true, JSON.stringify(input))
  }
})

test("buildTildeExpandArgs passes the path as a separate positional argument and never embeds it in the script", () => {
  const marker = "~/x y/项目 $(touch evil) 100%?#"
  const withDistro = buildTildeExpandArgs(marker, "Ubuntu-22.04")
  assert.deepEqual(withDistro.slice(0, 2), ["-d", "Ubuntu-22.04"])
  assert.ok(withDistro.includes("--exec"))
  const cIndex = withDistro.indexOf("-c")
  assert.ok(cIndex >= 0, "expected a -c script argument")
  const script = withDistro[cIndex + 1]
  assert.equal(typeof script, "string")
  assert.equal(script.includes("x y"), false)
  assert.equal(script.includes("$(touch evil)"), false)
  assert.equal(script.includes("100%?#"), false)
  assert.equal(withDistro[withDistro.length - 1], marker)
  assert.equal(withDistro.filter((arg) => arg === marker).length, 1)

  const other = buildTildeExpandArgs("~/other", "Ubuntu-22.04")
  assert.equal(other[other.indexOf("-c") + 1], script, "script must be a static constant")

  const noDistro = buildTildeExpandArgs("~", "")
  assert.equal(noDistro.includes("-d"), false)
  assert.equal(noDistro[noDistro.length - 1], "~")
  const noDistroScript = noDistro[noDistro.indexOf("-c") + 1]
  assert.equal(noDistroScript, script)
})

test("parseTildeExpandOutput accepts clean absolute POSIX paths and rejects unsafe or malformed output", () => {
  assert.equal(parseTildeExpandOutput("/home/a b/项目\n"), "/home/a b/项目")
  assert.equal(parseTildeExpandOutput("  /home/me/x \r\n"), "/home/me/x")
  assert.equal(parseTildeExpandOutput("/"), "/")
  assert.equal(parseTildeExpandOutput("/home/a  b/c"), "/home/a  b/c")

  const invalid: unknown[] = [
    "",
    "\n",
    "   ",
    "relative/path",
    "~",
    "/home/../x",
    "/home/a/../b",
    "/home//x",
    "//server/share",
    "/home/a\u0000b",
    "/home/a\u007fb",
    "/home/a\u2028b",
    "/home/a\u202eb",
    "/home/a\u200bb",
    "/home/a\ufeffb",
    null,
    undefined,
    42,
  ]
  for (const input of invalid) {
    assert.equal(parseTildeExpandOutput(input), undefined, JSON.stringify(input))
  }
})

test("normalizeDistroName and tilde args reject whitespace, URI delimiters, and dot-dot segments", () => {
  assert.equal(normalizeDistroName("Ubuntu"), "Ubuntu")
  assert.equal(normalizeDistroName(" Ubuntu-22.04 "), "Ubuntu-22.04")
  for (const bad of [
    "",
    "   ",
    "Ubuntu 22.04",
    "a@b",
    "a#b",
    "a?b",
    "a:b",
    "a/b",
    "a\\b",
    ".",
    "..",
    "Bad\u0000Name",
    "x\u202e",
  ]) {
    assert.equal(normalizeDistroName(bad), undefined, JSON.stringify(bad))
  }
  for (const bad of ["a b", "a@b", "a#b", "a?b", "a:b", "a/b", "a\\b", "../x"]) {
    assert.equal(remoteAuthorityForDistro(bad), undefined, bad)
  }
  assert.equal(remoteAuthorityForDistro("Ubuntu"), "wsl+Ubuntu")

  for (const badPath of ["~/../x", "~/a/../b"]) {
    assert.throws(() => buildTildeExpandArgs(badPath, "Ubuntu"))
  }
  for (const badDistro of [
    "a b",
    "a@b",
    "a#b",
    "a?b",
    "a:b",
    "a/b",
    "a\\b",
    "../x",
    42 as unknown as string,
  ]) {
    assert.throws(() => buildTildeExpandArgs("~/x", badDistro), String(badDistro))
  }
  assert.equal(buildTildeExpandArgs("~", "").includes("-d"), false)
  assert.equal(buildTildeExpandArgs("~", undefined).includes("-d"), false)
  const normalized = buildTildeExpandArgs("~/x", " Ubuntu ")
  assert.deepEqual(normalized.slice(0, 2), ["-d", "Ubuntu"])
})

test("remote authority and URI parts are built from valid distro and path and reject invalid input", () => {
  assert.equal(remoteAuthorityForDistro("Ubuntu"), "wsl+Ubuntu")
  assert.equal(remoteAuthorityForDistro(" Ubuntu "), "wsl+Ubuntu")
  assert.equal(remoteAuthorityForDistro("Ubuntu-22.04"), "wsl+Ubuntu-22.04")
  assert.equal(remoteAuthorityForDistro(""), undefined)
  assert.equal(remoteAuthorityForDistro("   "), undefined)
  assert.equal(remoteAuthorityForDistro(undefined), undefined)
  assert.equal(remoteAuthorityForDistro(42), undefined)
  assert.equal(remoteAuthorityForDistro("Ubuntu\n"), undefined)
  assert.equal(remoteAuthorityForDistro("Ubuntu\u202e"), undefined)
  assert.equal(remoteAuthorityForDistro("Ubuntu 22.04"), undefined)
  assert.equal(remoteAuthorityForDistro("a@b"), undefined)
  assert.equal(remoteAuthorityForDistro("a#b"), undefined)
  assert.equal(remoteAuthorityForDistro("a?b"), undefined)
  assert.equal(remoteAuthorityForDistro("a:b"), undefined)
  assert.equal(remoteAuthorityForDistro("a/b"), undefined)
  assert.equal(remoteAuthorityForDistro("a\\b"), undefined)

  assert.deepEqual(buildRemoteUriParts("Ubuntu", "/home/a b/项目"), {
    scheme: "vscode-remote",
    authority: "wsl+Ubuntu",
    path: "/home/a b/项目",
  })
  assert.deepEqual(buildRemoteUriParts("Ubuntu", "/"), {
    scheme: "vscode-remote",
    authority: "wsl+Ubuntu",
    path: "/",
  })
  assert.equal(buildRemoteUriParts("", "/home/x"), undefined)
  assert.equal(buildRemoteUriParts("Ubuntu", "~"), undefined)
  assert.equal(buildRemoteUriParts("Ubuntu", "relative"), undefined)
  assert.equal(buildRemoteUriParts("Ubuntu", "/home/../x"), undefined)
  assert.equal(buildRemoteUriParts("Ubuntu", "/home//x"), undefined)
  assert.equal(buildRemoteUriParts("Ubuntu", "/home/a\u0000b"), undefined)
  assert.equal(buildRemoteUriParts("Ubuntu", "/home/a\u202eb"), undefined)
})
