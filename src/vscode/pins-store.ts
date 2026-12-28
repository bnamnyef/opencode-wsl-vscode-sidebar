/**
 * Thin globalState adapter for persisted pins.
 *
 * Reads always validate through core/pins.parsePins (missing, corrupt or
 * throwing Memento reads yield empty pins); writes always store the
 * serialized `{ version: 1, projects, sessions }` shape and swallow Memento
 * update failures so command adapters can still render the in-memory state.
 * This adapter never prunes stale pins on read or render.
 */
import type * as vscode from "vscode"
import {
  PINS_STORAGE_KEY,
  parsePins,
  serializePins,
  type Pins,
} from "../core/pins.ts"

export type PinsStore = {
  read(): Pins
  write(pins: Pins): Promise<void>
}

export function createPinsStore(
  globalState: Pick<vscode.Memento, "get" | "update">,
): PinsStore {
  return {
    read(): Pins {
      try {
        return parsePins(globalState.get(PINS_STORAGE_KEY))
      } catch {
        return parsePins(undefined)
      }
    },
    async write(pins: Pins): Promise<void> {
      try {
        await Promise.resolve(
          globalState.update(PINS_STORAGE_KEY, serializePins(pins)),
        )
      } catch {
        // Persistence is non-fatal; callers still render in-memory state.
      }
    },
  }
}
