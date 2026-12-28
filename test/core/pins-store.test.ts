// @spec:pinning-and-recent-projects @ac:AC-42 @ac:AC-49 @ac:AC-50
import { test } from "node:test"
import assert from "node:assert/strict"
import { PINS_STORAGE_KEY } from "../../src/core/pins.ts"
import { createPinsStore } from "../../src/vscode/pins-store.ts"

class FakeMemento {
  data = new Map<string, unknown>()
  throwOnGet = false
  failUpdate: "reject" | "throw" | false = false
  gets: string[] = []
  updates: Array<{ key: string; value: unknown }> = []

  get(key: string): unknown {
    this.gets.push(key)
    if (this.throwOnGet) throw new Error("get failed")
    return this.data.get(key)
  }

  update(key: string, value: unknown): Promise<void> {
    this.updates.push({ key, value })
    if (this.failUpdate === "throw") throw new Error("update threw")
    if (this.failUpdate === "reject") return Promise.reject(new Error("update rejected"))
    this.data.set(key, value)
    return Promise.resolve()
  }
}

function makeStore(fake: FakeMemento) {
  return createPinsStore(
    fake as unknown as Parameters<typeof createPinsStore>[0],
  )
}

test("createPinsStore.read tolerates missing, damaged and throwing Memento values", () => {
  const empty = { projects: [], sessions: [] }
  const fake = new FakeMemento()
  const store = makeStore(fake)

  for (const raw of [
    undefined,
    null,
    [],
    "garbage",
    42,
    {},
    { projects: "nope", sessions: 1 },
  ]) {
    fake.data.set(PINS_STORAGE_KEY, raw)
    assert.deepEqual(store.read(), empty, JSON.stringify(raw))
  }

  fake.data.set(PINS_STORAGE_KEY, {
    version: 1,
    projects: ["/a", "/a", "", "/bad\u0000key", 5],
    sessions: ["ses_1", "ses_1", "", "ses_\u202Ebad"],
  })
  assert.deepEqual(store.read(), { projects: ["/a"], sessions: ["ses_1"] })

  fake.throwOnGet = true
  assert.deepEqual(store.read(), empty)
  fake.throwOnGet = false
  assert.deepEqual(store.read(), { projects: ["/a"], sessions: ["ses_1"] })
})

test("createPinsStore.write persists only the serialized versioned pins shape", async () => {
  const fake = new FakeMemento()
  const store = makeStore(fake)
  await store.write({
    projects: ["/home/a", "/home/a", "", "/bad\u200Bkey"],
    sessions: ["ses_1", "ses_1", "ses_\u0000bad"],
  })
  assert.deepEqual(fake.updates, [
    {
      key: PINS_STORAGE_KEY,
      value: { version: 1, projects: ["/home/a"], sessions: ["ses_1"] },
    },
  ])
  assert.equal(fake.updates.some((entry) => entry.key === "opencodeProjects.prefs"), false)
  assert.deepEqual(fake.data.get(PINS_STORAGE_KEY), {
    version: 1,
    projects: ["/home/a"],
    sessions: ["ses_1"],
  })
})

test("createPinsStore.write swallows rejected and synchronous update failures", async () => {
  const fake = new FakeMemento()
  const store = makeStore(fake)
  const pins = { projects: ["/a"], sessions: [] }

  fake.failUpdate = "reject"
  await assert.doesNotReject(() => store.write(pins))
  assert.equal(fake.data.has(PINS_STORAGE_KEY), false)

  fake.failUpdate = "throw"
  await assert.doesNotReject(() => store.write(pins))
  assert.equal(fake.data.has(PINS_STORAGE_KEY), false)

  fake.failUpdate = false
  await store.write(pins)
  assert.deepEqual(fake.data.get(PINS_STORAGE_KEY), {
    version: 1,
    projects: ["/a"],
    sessions: [],
  })
})

test("createPinsStore reading/rendering never writes or silently prunes stale pins", () => {
  const fake = new FakeMemento()
  const stale = {
    version: 1,
    projects: ["/home/a", "/removed"],
    sessions: ["ses_live", "ses_gone"],
  }
  fake.data.set(PINS_STORAGE_KEY, structuredClone(stale))
  const store = makeStore(fake)

  for (let index = 0; index < 3; index += 1) {
    assert.deepEqual(store.read(), {
      projects: ["/home/a", "/removed"],
      sessions: ["ses_live", "ses_gone"],
    })
  }
  const rebuilt = makeStore(fake)
  assert.deepEqual(rebuilt.read(), {
    projects: ["/home/a", "/removed"],
    sessions: ["ses_live", "ses_gone"],
  })
  assert.deepEqual(fake.updates, [])
  assert.deepEqual(fake.data.get(PINS_STORAGE_KEY), stale)
})
