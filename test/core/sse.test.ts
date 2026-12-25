// @spec:opencode-wsl-vscode-sidebar @ac:AC-5
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  createSseParser,
  parseSseEventData,
  type SseFrame,
} from "../../src/core/sse.ts"

const encoder = new TextEncoder()

function collect(chunks: Array<string | Uint8Array>): {
  frames: SseFrame[]
  activity: number
  flush: () => void
} {
  const frames: SseFrame[] = []
  let activity = 0
  const parser = createSseParser({
    onFrame: (frame) => frames.push(frame),
    onActivity: () => {
      activity += 1
    },
  })
  for (const chunk of chunks) parser.push(chunk)
  return {
    frames,
    get activity() {
      return activity
    },
    flush: () => parser.flush(),
  }
}

test("parses basic data-only frames and ignores heartbeat comments", () => {
  const result = collect([
    ": heartbeat\n\n",
    'data: {"type":"session.created","data":{"id":"ses_1"}}\n\n',
    ": heartbeat\n",
    'data: {"type":"session.execution.started","data":{"sessionID":"ses_1"}}\n\n',
  ])

  assert.deepEqual(result.frames, [
    { data: '{"type":"session.created","data":{"id":"ses_1"}}' },
    { data: '{"type":"session.execution.started","data":{"sessionID":"ses_1"}}' },
  ])
  assert.equal(result.activity, 4)
})

test("reports comment-only and heartbeat chunks through activity without emitting frames", () => {
  const result = collect([": heartbeat\n", ": heartbeat\n", "\n", ": keep-alive\n\n"])
  assert.deepEqual(result.frames, [])
  assert.equal(result.activity, 4)
})

test("empty string and empty byte chunks do not count as activity", () => {
  const result = collect(["", new Uint8Array(0)])
  assert.equal(result.activity, 0)
  assert.deepEqual(result.frames, [])
})

test("joins multi-line data fields, strips one optional space, and preserves colons", () => {
  const result = collect([
    "data: {\n",
    "data:   \"type\": \"x\",\n",
    "data: \"value\": \"a:b\"\n",
    "data:}\n",
    "\n",
    "data:no-space\n\n",
    "data\n\n",
  ])

  assert.deepEqual(result.frames, [
    { data: '{\n  "type": "x",\n"value": "a:b"\n}' },
    { data: "no-space" },
    { data: "" },
  ])
})

test("supports LF, CRLF, and bare CR line endings, including mixed input", () => {
  const lf = collect(['data: {"a":1}\n\n'])
  const crlf = collect(['data: {"a":1}\r\n\r\n'])
  const cr = collect(['data: {"a":1}\r\r'])
  const mixed = collect(['data: {"a":1}\r\ndata: {"a":2}\r\n\r\ndata: {"a":3}\n\r\r'])

  assert.deepEqual(lf.frames, [{ data: '{"a":1}' }])
  assert.deepEqual(crlf.frames, [{ data: '{"a":1}' }])
  assert.deepEqual(cr.frames, [{ data: '{"a":1}' }])
  assert.deepEqual(mixed.frames, [
    { data: '{"a":1}\n{"a":2}' },
    { data: '{"a":3}' },
  ])
})

test("is safe when every character arrives in its own chunk, including CRLF splits", () => {
  const input =
    ': heartbeat\r\n\r\ndata: {"type":"session.created"}\r\ndata: {"n":2}\r\n\r\ndata: {"x":1}\r\r'
  const whole = collect([input]).frames
  for (const ending of ["\n", "\r\n", "\r"]) {
    const normalized = input.replace(/\r\n/g, ending).replace(/\r(?!\n)/g, ending)
    const chars = Array.from(normalized)
    const result = collect(chars)
    result.flush()
    assert.deepEqual(result.frames, whole, `char-by-char with ${JSON.stringify(ending)}`)
  }
})

test("decodes UTF-8 split across byte chunks", () => {
  const payload = 'data: {"type":"session.renamed","title":"你好🌍"}\n\n'
  const bytes = encoder.encode(payload)
  const chunks: Uint8Array[] = []
  for (let index = 0; index < bytes.length; index += 1) {
    chunks.push(bytes.slice(index, index + 1))
  }
  const result = collect(chunks)
  assert.deepEqual(result.frames, [
    { data: '{"type":"session.renamed","title":"你好🌍"}' },
  ])
  assert.equal(result.activity, bytes.length)
})

test("preserves a split UTF-16 surrogate pair across string chunks", () => {
  const line = "data: 😀 ok\n\n"
  const emojiIndex = line.indexOf("😀")
  const splitAt = emojiIndex + 1 // between the high and low surrogate code units
  const first = line.slice(0, splitAt)
  const second = line.slice(splitAt)
  const lastCode = first.charCodeAt(first.length - 1)
  assert.ok(lastCode >= 0xd800 && lastCode <= 0xdbff)
  const result = collect([first, second])
  result.flush()
  assert.deepEqual(result.frames, [{ data: "😀 ok" }])
  assert.equal(result.activity, 2)
})

test("tolerates a split multibyte sequence completed before flush", () => {
  const full = encoder.encode("data: 你")
  const cut = full.indexOf(0xe4)
  const result = collect([full.slice(0, cut + 1), full.slice(cut + 1)])
  assert.deepEqual(result.frames, [])
  result.flush()
  assert.deepEqual(result.frames, [{ data: "你" }])
})

test("tolerates malformed fields, event resets, and unknown fields", () => {
  const result = collect([
    "event: custom\n",
    "id: 42\n",
    "retry: not-a-number\n",
    "unknown: value\n",
    "this-line-has-no-colon\n",
    "data: hello\n",
    "\n",
    "event: \n",
    "data: after-reset\n",
    "\n",
    ": comment-without-data\n\n",
  ])
  assert.deepEqual(result.frames, [
    { event: "custom", data: "hello" },
    { data: "after-reset" },
  ])
})

test("flush dispatches an unterminated final frame and does not duplicate dispatched ones", () => {
  const result = collect(['data: {"a":1}\n\n', 'data: {"b":2}'])
  assert.deepEqual(result.frames, [{ data: '{"a":1}' }])
  result.flush()
  assert.deepEqual(result.frames, [{ data: '{"a":1}' }, { data: '{"b":2}' }])
  result.flush()
  assert.equal(result.frames.length, 2)
})

test("flush without pending data emits only an explicit empty data frame", () => {
  const result = collect([": heartbeat\n\ndata: \n"])
  result.flush()
  assert.deepEqual(result.frames, [{ data: "" }])
})

test("parseSseEventData maps data JSON to a wire event and never throws on bad input", () => {
  const event = parseSseEventData(
    JSON.stringify({
      id: "evt_1",
      created: 1_800_000_000_000,
      type: "session.created",
      location: { directory: "/x" },
      data: { id: "ses_1" },
      durable: true,
    }),
  )
  assert.deepEqual(event, {
    id: "evt_1",
    created: 1_800_000_000_000,
    type: "session.created",
    data: { id: "ses_1" },
    durable: true,
  })
  assert.deepEqual(
    parseSseEventData('{"id":"evt_2","type":"server.connected","data":{"stream":"abc"}}'),
    { id: "evt_2", type: "server.connected", data: { stream: "abc" } },
  )
  assert.equal(parseSseEventData("{broken"), undefined)
  assert.equal(parseSseEventData(""), undefined)
  assert.equal(parseSseEventData("[]"), undefined)
  assert.equal(parseSseEventData('{"id":"evt"}'), undefined)
  assert.equal(parseSseEventData('{"type":123}'), undefined)
  assert.equal(parseSseEventData("null"), undefined)
})

test("frame parser output flows into parseSseEventData with chunked JSON", () => {
  const frames: SseFrame[] = []
  const parser = createSseParser({ onFrame: (frame) => frames.push(frame) })
  const text = `data: ${JSON.stringify({ id: "e", created: 1, type: "session.deleted", data: { id: "ses_1" } })}\n\n`
  for (const char of text) parser.push(char)
  assert.equal(frames.length, 1)
  assert.deepEqual(parseSseEventData(frames[0].data), {
    id: "e",
    created: 1,
    type: "session.deleted",
    data: { id: "ses_1" },
  })
})
