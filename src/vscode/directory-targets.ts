/**
 * Thin VS Code adapter implementing DirectoryActionPorts.
 *
 * All decisions live in core/directory-actions.ts; this module only maps typed
 * port calls to VS Code APIs: Uri.file/Uri.from, window.createTerminal+show,
 * the vscode.openFolder command, Remote-WSL extension lookup, read-only
 * wsl.exe --list --verbose with UTF-16LE/NUL decoding, static-script tilde
 * expansion via execFile argument arrays, globalState pending storage, and
 * safe warning messages. No shell command strings are built here.
 */
import { execFile } from "node:child_process"
import * as vscode from "vscode"
import {
  PENDING_DIRECTORY_OPEN_KEY,
  type CurrentRemoteFolder,
  type DirectoryActionPorts,
  type DirectoryUri,
  type OpenFolderOptions,
  type PendingDirectoryOpen,
  type WslDistroEntry,
} from "../core/directory-actions.ts"
import {
  buildTildeExpandArgs,
  isVirtualWorkspace,
  parseTildeExpandOutput,
} from "../core/paths.ts"
import { resolveWslExecutable } from "../core/wsl.ts"

const REMOTE_WSL_EXTENSION_ID = "ms-vscode-remote.remote-wsl"
const CONFIG_SECTION = "opencodeProjects"
const WSL_LIST_TIMEOUT_MS = 10_000
const WSL_LIST_MAX_BUFFER = 1024 * 1024
const TILDE_TIMEOUT_MS = 10_000
const TILDE_MAX_BUFFER = 64 * 1024

const UNSAFE_DISPLAY_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

export type DirectoryTargetPortOptions = {
  globalState: Pick<vscode.Memento, "get" | "update">
  wslExe?: () => string
  getConfiguredDistro?: () => string | undefined
  now?: () => number
}

function showWarningSafe(message: string): void {
  try {
    void Promise.resolve(vscode.window.showWarningMessage(message)).catch(() => undefined)
  } catch {
    // UI warnings are best-effort.
  }
}

function toVscodeUri(uri: DirectoryUri): vscode.Uri {
  if (uri.scheme === "file") return vscode.Uri.file(uri.path)
  return vscode.Uri.from({
    scheme: "vscode-remote",
    authority: uri.authority,
    path: uri.path,
  })
}

function stripHost(authority: string): string {
  const index = authority.indexOf("@")
  return index >= 0 ? authority.slice(0, index) : authority
}

function workspaceUris(): vscode.Uri[] {
  const uris: vscode.Uri[] = []
  const folders = vscode.workspace.workspaceFolders
  if (folders) {
    for (const folder of folders) uris.push(folder.uri)
  }
  if (vscode.workspace.workspaceFile) uris.push(vscode.workspace.workspaceFile)
  return uris
}

function currentWslAuthority(): string | undefined {
  if (vscode.env.remoteName !== "wsl") return undefined
  for (const uri of workspaceUris()) {
    if (uri.scheme === "vscode-remote" && uri.authority.startsWith("wsl+")) {
      return stripHost(uri.authority)
    }
  }
  return undefined
}

function currentRemoteFolders(): CurrentRemoteFolder[] {
  const folders: CurrentRemoteFolder[] = []
  for (const uri of workspaceUris()) {
    if (uri.scheme === "vscode-remote" && uri.authority.startsWith("wsl+")) {
      folders.push({ authority: stripHost(uri.authority), path: uri.path })
    }
  }
  return folders
}

function isVirtualWorkspacePort(): boolean {
  return isVirtualWorkspace({
    workspaceFile: vscode.workspace.workspaceFile
      ? { scheme: vscode.workspace.workspaceFile.scheme }
      : undefined,
    workspaceFolders: vscode.workspace.workspaceFolders
      ? vscode.workspace.workspaceFolders.map((folder) => ({
          uri: { scheme: folder.uri.scheme },
        }))
      : undefined,
  })
}

function readConfiguredDistro(): string | undefined {
  const value: unknown = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<unknown>("distro")
  return typeof value === "string" ? value : undefined
}

function runExecFileBuffer(
  file: string,
  args: readonly string[],
  timeout: number,
  maxBuffer: number,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    try {
      execFile(
        file,
        [...args],
        {
          timeout,
          maxBuffer,
          windowsHide: true,
          encoding: "buffer",
        },
        (error, stdout) => {
          if (error) {
            reject(new Error("WSL command failed"))
            return
          }
          if (Buffer.isBuffer(stdout)) {
            resolve(stdout)
            return
          }
          const value: unknown = stdout
          resolve(
            typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.alloc(0),
          )
        },
      )
    } catch {
      reject(new Error("Could not run WSL command"))
    }
  })
}

function runExecFileText(
  file: string,
  args: readonly string[],
  timeout: number,
  maxBuffer: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    try {
      execFile(
        file,
        [...args],
        {
          timeout,
          maxBuffer,
          windowsHide: true,
          encoding: "utf8",
        },
        (error, stdout) => {
          if (error) {
            reject(new Error("WSL command failed"))
            return
          }
          resolve(typeof stdout === "string" ? stdout : "")
        },
      )
    } catch {
      reject(new Error("Could not run WSL command"))
    }
  })
}

/** Decode UTF-16LE output (with optional BOM) and drop NUL padding. */
export function decodeWslListOutput(raw: Buffer | string): string {
  if (typeof raw === "string") return raw.replace(/\u0000/g, "")
  let buffer = raw
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    buffer = buffer.subarray(2)
  }
  return buffer.toString("utf16le").replace(/\u0000/g, "")
}

/** Parse `wsl.exe --list --verbose` rows into names and the default `*` flag. */
export function parseWslDistroList(raw: Buffer | string): WslDistroEntry[] {
  const text = decodeWslListOutput(raw)
  const entries: WslDistroEntry[] = []
  const seen = new Set<string>()
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (index === 0) continue
    const isDefault = line.startsWith("*")
    const body = isDefault ? line.slice(1).trim() : line
    if (body.length === 0) continue

    const columns = body.split(/\s{2,}/)
    let name: string
    if (columns.length >= 2) {
      name = columns[0].trim()
    } else {
      const tokens = body.split(/\s+/)
      if (tokens.length >= 3) name = tokens.slice(0, -2).join(" ")
      else name = tokens[0] ?? ""
    }
    name = name.trim()
    if (name.length === 0) continue
    if (UNSAFE_DISPLAY_CHARS.test(name)) continue
    if (seen.has(name)) continue
    seen.add(name)
    entries.push({ name, isDefault })
  }
  return entries
}

/**
 * Build the VS Code directory-action ports. All dependencies are injectable
 * for a thin adapter; production defaults use the current workspace, the
 * global Memento and the validated wsl.exe resolution.
 */
export function createDirectoryTargetPorts(
  options: DirectoryTargetPortOptions,
): DirectoryActionPorts {
  const globalState = options.globalState
  const resolveWslExe = options.wslExe ?? (() => resolveWslExecutable())
  const getConfiguredDistro = options.getConfiguredDistro ?? readConfiguredDistro
  const now = options.now ?? (() => Date.now())

  const listDistros = async (): Promise<WslDistroEntry[]> => {
    const buffer = await runExecFileBuffer(
      resolveWslExe(),
      ["--list", "--verbose"],
      WSL_LIST_TIMEOUT_MS,
      WSL_LIST_MAX_BUFFER,
    )
    return parseWslDistroList(buffer)
  }

  const expandTilde = async (
    path: string,
    distro: string,
  ): Promise<string | undefined> => {
    let args: string[]
    try {
      args = buildTildeExpandArgs(path, distro)
    } catch {
      return undefined
    }
    try {
      const stdout = await runExecFileText(
        resolveWslExe(),
        args,
        TILDE_TIMEOUT_MS,
        TILDE_MAX_BUFFER,
      )
      return parseTildeExpandOutput(stdout)
    } catch {
      return undefined
    }
  }

  return {
    isTrusted: () => vscode.workspace.isTrusted === true,
    isVirtualWorkspace: isVirtualWorkspacePort,
    hasRemoteWsl: () =>
      vscode.extensions.getExtension(REMOTE_WSL_EXTENSION_ID) !== undefined,
    currentWslAuthority,
    getConfiguredDistro: () => getConfiguredDistro(),
    listDistros,
    expandTilde,
    createTerminal: ({ cwd, name }) => {
      const terminal = vscode.window.createTerminal({
        name,
        cwd: toVscodeUri(cwd),
        isTransient: true,
        iconPath: new vscode.ThemeIcon("terminal"),
      })
      terminal.show()
    },
    openFolder: async (uri, openOptions: OpenFolderOptions) => {
      const target = toVscodeUri(uri)
      const result = await vscode.commands.executeCommand<boolean>(
        "vscode.openFolder",
        target,
        openOptions,
      )
      return result
    },
    readPending: () => globalState.get(PENDING_DIRECTORY_OPEN_KEY),
    writePending: async (record: PendingDirectoryOpen) => {
      await globalState.update(PENDING_DIRECTORY_OPEN_KEY, record)
    },
    clearPending: async () => {
      await globalState.update(PENDING_DIRECTORY_OPEN_KEY, undefined)
    },
    currentRemoteFolders,
    now,
    warn: (message) => showWarningSafe(message),
  }
}
