import type { Scheduler, TimerHandle } from "../../src/core/coordinator.ts"

type ScheduledTask = {
  id: number
  at: number
  fn: () => void
}

/** Deterministic manual scheduler for coordinator tests. */
export class FakeScheduler implements Scheduler {
  private current = 0
  private nextId = 1
  private tasks = new Map<number, ScheduledTask>()

  now(): number {
    return this.current
  }

  setTimeout(handler: () => void, ms: number): TimerHandle {
    const id = this.nextId
    this.nextId += 1
    const delay = Number.isFinite(ms) && ms > 0 ? ms : 0
    this.tasks.set(id, { id, at: this.current + delay, fn: handler })
    return id
  }

  clearTimeout(handle: TimerHandle): void {
    if (typeof handle === "number") this.tasks.delete(handle)
  }

  get pendingCount(): number {
    return this.tasks.size
  }

  pendingDelays(): number[] {
    return [...this.tasks.values()]
      .map((task) => task.at - this.current)
      .sort((left, right) => left - right)
  }

  nextDelay(): number | undefined {
    const delays = this.pendingDelays()
    return delays[0]
  }

  /** Advance time, firing every timer due at or before the target time. */
  advance(ms: number): void {
    const target = this.current + Math.max(0, ms)
    for (;;) {
      let next: ScheduledTask | undefined
      for (const task of this.tasks.values()) {
        if (task.at <= target && (!next || task.at < next.at || (task.at === next.at && task.id < next.id))) {
          next = task
        }
      }
      if (!next) {
        this.current = target
        return
      }
      this.tasks.delete(next.id)
      this.current = next.at
      next.fn()
    }
  }

  async advanceAsync(ms: number): Promise<void> {
    this.advance(ms)
    await flushMicrotasks()
  }
}

export async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve()
  }
}

export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
