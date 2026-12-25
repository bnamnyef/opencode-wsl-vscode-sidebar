/**
 * Pure incremental Server-Sent Events (SSE) parser.
 *
 * Handles arbitrary chunk boundaries (including split CRLF, split UTF-8 byte
 * sequences, and string chunks split inside a surrogate pair), LF/CRLF/CR line
 * endings, multi-line `data:` fields, comments and heartbeats. It does not
 * reconnect, retry or filter event types; callers own those policies.
 *
 * Public API: `SseFrame`, `SseParserOptions` (`onFrame`, `onActivity`),
 * `SseParser` (`push`, `flush`), `createSseParser`, and the JSON convenience
 * `parseSseEventData` (delegating to `contract.normalizeEvent`).
 */
import { normalizeEvent, type WireEvent } from "./contract.ts"

export type { WireEvent } from "./contract.ts"

export type SseFrame = {
  /** `data:` lines joined by `\n`, without the trailing newline. */
  data: string
  /** Value of the `event:` field, if the frame had one. */
  event?: string
}

export type SseParserOptions = {
  /** Called for every dispatched frame (blank line with at least one data line). */
  onFrame?: (frame: SseFrame) => void
  /**
   * Called once for every non-empty chunk of input, including chunks that
   * contain only comments/heartbeats. Useful for resetting a watchdog.
   */
  onActivity?: () => void
}

export type SseParser = {
  push(chunk: string | Uint8Array): void
  /** Flush decoder state, the final unterminated line and any pending frame. */
  flush(): void
}

export function createSseParser(options: SseParserOptions = {}): SseParser {
  const decoder = new TextDecoder("utf-8")
  let lineBuffer = ""
  let dataLines: string[] = []
  let eventType: string | undefined
  let skipLeadingLF = false
  let pendingBytes = false

  function dispatchFrame(): void {
    if (dataLines.length > 0) {
      const frame: SseFrame =
        eventType === undefined
          ? { data: dataLines.join("\n") }
          : { event: eventType, data: dataLines.join("\n") }
      options.onFrame?.(frame)
    }
    dataLines = []
    eventType = undefined
  }

  function processLine(line: string): void {
    if (line === "") {
      dispatchFrame()
      return
    }
    if (line.startsWith(":")) return

    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)

    if (field === "data") {
      dataLines.push(value)
    } else if (field === "event") {
      eventType = value.length > 0 ? value : undefined
    }
    // `id`, `retry` and unknown fields are ignored.
  }

  function consume(text: string): void {
    let start = 0
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index]
      if (skipLeadingLF) {
        skipLeadingLF = false
        if (char === "\n") {
          start = index + 1
          continue
        }
      }
      if (char === "\r" || char === "\n") {
        lineBuffer += text.slice(start, index)
        processLine(lineBuffer)
        lineBuffer = ""
        if (char === "\r") skipLeadingLF = true
        start = index + 1
      }
    }
    lineBuffer += text.slice(start)
  }

  return {
    push(chunk: string | Uint8Array): void {
      if (typeof chunk === "string") {
        if (chunk.length === 0) return
        options.onActivity?.()
        // Flush any partial multibyte sequence from earlier byte chunks first;
        // then consume the string directly so a split surrogate pair survives.
        if (pendingBytes) {
          pendingBytes = false
          const residual = decoder.decode()
          if (residual) consume(residual)
        }
        consume(chunk)
        return
      }
      if (chunk.byteLength === 0) return
      options.onActivity?.()
      pendingBytes = true
      consume(decoder.decode(chunk, { stream: true }))
    },
    flush(): void {
      consume(decoder.decode())
      pendingBytes = false
      if (lineBuffer.length > 0) {
        processLine(lineBuffer)
        lineBuffer = ""
      }
      skipLeadingLF = false
      if (dataLines.length > 0) dispatchFrame()
      eventType = undefined
    },
  }
}

/**
 * Parse a frame's `data` JSON into a wire event envelope via
 * `contract.normalizeEvent`. Malformed JSON or a non-event payload returns
 * `undefined` without throwing.
 */
export function parseSseEventData(data: string): WireEvent | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(data) as unknown
  } catch {
    return undefined
  }
  return normalizeEvent(parsed)
}
