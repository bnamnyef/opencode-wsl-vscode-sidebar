/**
 * Thin VS Code adapter implementing DirectoryActionPorts.
 *
 * All decisions live in core/directory-actions.ts; this module only maps typed
 * port calls to VS Code APIs: Uri.file/Uri.from, window.createTerminal+show,
 * the vscode.openFolder command, Remote-WSL extension lookup, read-only
 * wsl.exe --list --verbose with core decoding/parsing, static-script tilde
 * expansion via execFile argument arrays, globalState pending storage, and
 * safe warning messages. No shell command strings are built here.
 */
import { execFile } from "node:child_process"
import * as os from "node:os"
import * as vscode from "vscode"
import {
  PENDING_DIRECTORY_OPEN_KEY,
  PENDING_TERMINAL_OPEN_KEY,
  parseWslDistroList,
  resolveTargetDistro,
  type CurrentRemoteFolder,
  type DirectoryActionPorts,
  type DirectoryUri,
  type OpenFolderOptions,
  type PendingDirectoryOpen,
  type PendingTerminalOpen,
  type WslDistroEntry,
} from "../core/directory-actions.ts"
import {
  buildTildeExpandArgs,
  isVirtualWorkspace,
  parseTildeExpandOutput,
} from "../core/paths.ts"
import {
  resolveOpencodePath as resolveWslOpencodePath,
  resolveWslExecutable,
} from "../core/wsl.ts"
import { localizeMessage } from "./l10n.ts"

const REMOTE_WSL_EXTENSION_ID = "ms-vscode-remote.remote-wsl"
const CONFIG_SECTION = "opencodeProjects"
const WSL_LIST_TIMEOUT_MS = 10_000
const WSL_LIST_MAX_BUFFER = 1024 * 1024
const TILDE_TIMEOUT_MS = 10_000
const TILDE_MAX_BUFFER = 64 * 1024

export type DirectoryTargetPortOptions = {
  globalState: Pick<vscode.Memento, "get" | "update">
  wslExe?: () => string
  getConfiguredDistro?: () => string | undefined
  getConfiguredOpencodePath?: () => string | undefined
  now?: () => number
}

export type DirectoryTargetPorts = DirectoryActionPorts & {
  currentLocalFolders(): string[]
  resolveDistroForTerminal(): Promise<string | undefined>
  resolveOpencodeForTerminal(distro: string): Promise<string | undefined>
  createWslOpenCodeTerminal(options: { name: string; args: string[] }): void
}

function showWarningSafe(message: string): void {
  try {
    void Promise.resolve(
      vscode.window.showWarningMessage(localizeMessage(message)),
    ).catch(() => undefined)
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

function readConfiguredOpencodePath(): string | undefined {
  const value: unknown = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<unknown>("opencodePath")
  return typeof value === "string" ? value : undefined
}

function currentLocalFolders(): string[] {
  const paths: string[] = []
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (folder.uri.scheme === "file" && typeof folder.uri.fsPath === "string") {
      paths.push(folder.uri.fsPath)
    }
  }
  const file = vscode.workspace.workspaceFile
  if (file && file.scheme === "file" && typeof file.fsPath === "string") {
    paths.push(file.fsPath)
  }
  return paths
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

/**
 * Build the VS Code directory-action ports. All dependencies are injectable
 * for a thin adapter; production defaults use the current workspace, the
 * global Memento and the validated wsl.exe resolution.
 */
export function createDirectoryTargetPorts(
  options: DirectoryTargetPortOptions,
): DirectoryTargetPorts {
  const globalState = options.globalState
  const resolveWslExe = options.wslExe ?? (() => resolveWslExecutable())
  const getConfiguredDistro = options.getConfiguredDistro ?? readConfiguredDistro
  const getConfiguredOpencodePath =
    options.getConfiguredOpencodePath ?? readConfiguredOpencodePath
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
    readTerminalPending: () => globalState.get(PENDING_TERMINAL_OPEN_KEY),
    writeTerminalPending: async (record: PendingTerminalOpen) => {
      await globalState.update(PENDING_TERMINAL_OPEN_KEY, record)
    },
    clearTerminalPending: async () => {
      await globalState.update(PENDING_TERMINAL_OPEN_KEY, undefined)
    },
    currentRemoteFolders,
    now,
    warn: (message) => showWarningSafe(message),
    currentLocalFolders,
    resolveDistroForTerminal: async () => {
      try {
        const distros = await listDistros()
        const resolved = resolveTargetDistro(getConfiguredDistro(), distros)
        return resolved.kind === "resolved" ? resolved.distro : undefined
      } catch {
        return undefined
      }
    },
    resolveOpencodeForTerminal: async (distro: string) => {
      try {
        return await resolveWslOpencodePath({
          distro,
          configuredPath: getConfiguredOpencodePath(),
        })
      } catch {
        return undefined
      }
    },
    createWslOpenCodeTerminal: ({ name, args }) => {
      let wslExe: string
      try {
        wslExe = resolveWslExe()
      } catch {
        throw new Error("Could not resolve wsl.exe")
      }
      const terminal = vscode.window.createTerminal({
        name,
        shellPath: wslExe,
        shellArgs: [...args],
        cwd: vscode.Uri.file(os.homedir()),
        isTransient: true,
        iconPath: new vscode.ThemeIcon("terminal"),
      })
      terminal.show()
    },
  }
}
