// @spec:opencode-wsl-vscode-sidebar @ac:AC-11
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const coreDir = join(root, "src", "core")

function listTypeScriptFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...listTypeScriptFiles(full))
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(full)
    }
  }
  return files.sort()
}

const IMPORT_PREFIX = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g

test("src/core modules never import vscode or src/vscode", () => {
  const files = listTypeScriptFiles(coreDir)
  assert.ok(files.length >= 5, "expected the core modules to be present")
  const violations: string[] = []

  for (const file of files) {
    const source = readFileSync(file, "utf8")
    for (const match of source.matchAll(IMPORT_PREFIX)) {
      const specifier = match[1]
      const importsVscode =
        specifier === "vscode" ||
        specifier.startsWith("vscode/") ||
        /(?:^|\/)vscode(?:\/|$)/.test(specifier)
      if (importsVscode) {
        violations.push(`${relative(root, file)} imports ${JSON.stringify(specifier)}`)
      }
    }
  }

  assert.deepEqual(violations, [])
})
