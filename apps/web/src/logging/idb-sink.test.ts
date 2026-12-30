import "fake-indexeddb/auto"
import { afterEach, describe, expect, it } from "vitest"

import { classifyDiagnosticsPersistenceFailure, DiagnosticsIdbSink } from "./idb-sink.js"
import type { DiagnosticEvent, DiagnosticRetentionPolicy } from "./types.js"

const DAY_MS = 24 * 60 * 60 * 1000

function uniqueDatabaseName(): string {
  return `tuckmark-diagnostics-test-${crypto.randomUUID()}`
}

function event(id: string, timestamp: number): DiagnosticEvent {
  return {
    id,
    timestamp: new Date(timestamp).toISOString(),
    level: "info",
    scope: "app",
    code: "app.boot",
    message: null,
    traceId: null,
    data: {},
  }
}

const openSinks: DiagnosticsIdbSink[] = []

function createSink(
  options: Partial<ConstructorParameters<typeof DiagnosticsIdbSink>[0]> = {}
): DiagnosticsIdbSink {
  const sink = new DiagnosticsIdbSink({
    databaseName: uniqueDatabaseName(),
    batchSize: 50,
    flushDelayMs: 1_000,
    ...options,
  })
  openSinks.push(sink)
  return sink
}

afterEach(async () => {
  while (openSinks.length > 0) {
    await openSinks.pop()?.shutdown()
  }
})

describe("diagnostics IndexedDB sink", () => {
  it("batches events until flush", async () => {
    const sink = createSink()
    sink.enqueue(event("a", Date.now()))
    sink.enqueue(event("b", Date.now() + 1))
    expect(sink.stats.pendingCount).toBe(2)
    expect(await sink.readAll()).toEqual([])

    await sink.flush()
    expect(sink.stats.pendingCount).toBe(0)
    expect((await sink.readAll()).map((item) => item.id)).toEqual(["a", "b"])
  })

  it("notifies listeners after clearing persisted events", async () => {
    let notifications = 0
    const sink = createSink({
      onChange: () => {
        notifications += 1
      },
    })
    sink.enqueue(event("clear-me", Date.now()))
    await sink.flush()
    notifications = 0
    await sink.clear()
    expect(sink.stats.persistedCount).toBe(0)
    expect(notifications).toBeGreaterThan(0)
  })

  it("schedules an idle flush when the batch threshold is reached", async () => {
    const idleCallbacks: Array<() => void> = []
    const sink = createSink({
      batchSize: 2,
      scheduleIdle: (run) => idleCallbacks.push(run),
    })
    sink.enqueue(event("a", Date.now()))
    expect(idleCallbacks).toHaveLength(0)
    sink.enqueue(event("b", Date.now() + 1))
    expect(idleCallbacks).toHaveLength(1)
    for (const run of idleCallbacks) {
      run()
    }
    await sink.flush()
    expect(await sink.readAll()).toHaveLength(2)
  })

  it("applies count and age retention, newest first", async () => {
    const now = Date.now()
    const retention: DiagnosticRetentionPolicy = {
      maxEvents: 2,
      maxAgeMs: 2 * DAY_MS,
      maxBytes: 10 * 1024 * 1024,
    }
    const sink = createSink({ retention, now: () => now })
    sink.enqueue(event("old", now - 3 * DAY_MS))
    sink.enqueue(event("fresh-1", now - 1_000))
    sink.enqueue(event("fresh-2", now - 500))
    sink.enqueue(event("fresh-3", now))
    await sink.flush()
    await sink.prune()
    expect((await sink.readAll()).map((item) => item.id)).toEqual(["fresh-2", "fresh-3"])
  })

  it("enforces the approximate byte budget", async () => {
    const now = Date.now()
    const retention: DiagnosticRetentionPolicy = {
      maxEvents: 100,
      maxAgeMs: 7 * DAY_MS,
      maxBytes: 10,
    }
    const sink = createSink({ retention, now: () => now })
    sink.enqueue(event("a", now - 2))
    sink.enqueue(event("b", now - 1))
    await sink.flush()
    await sink.prune()
    expect(await sink.readAll()).toHaveLength(0)
  })

  it("degrades once to memory-only when IndexedDB rejects the write", async () => {
    const quotaFactory = {
      open() {
        throw new DOMException("quota", "QuotaExceededError")
      },
    } as unknown as IDBFactory
    const degraded: string[] = []
    const sink = createSink({
      factory: quotaFactory,
      onDegraded: (reason) => degraded.push(reason),
    })
    sink.enqueue(event("a", Date.now()))
    await sink.flush()
    await sink.flush()
    expect(degraded).toEqual(["quota"])
    expect(sink.stats.mode).toBe("memory-only")
    expect(sink.stats.degradedReason).toBe("quota")
    expect(sink.stats.pendingCount).toBe(0)
  })

  it("classifies quota versus generic persistence failures", () => {
    expect(
      classifyDiagnosticsPersistenceFailure(new DOMException("full", "QuotaExceededError"))
    ).toBe("quota")
    expect(classifyDiagnosticsPersistenceFailure(new Error("broken"))).toBe("error")
  })

  it("reloads persisted events from the same database", async () => {
    const databaseName = uniqueDatabaseName()
    const first = new DiagnosticsIdbSink({ databaseName })
    first.enqueue(event("a", Date.now()))
    first.enqueue(event("b", Date.now() + 1))
    await first.flush()
    await first.shutdown()

    const second = new DiagnosticsIdbSink({ databaseName })
    openSinks.push(second)
    const loaded = await second.load()
    expect(loaded.map((item) => item.id)).toEqual(["a", "b"])
    expect(second.stats.persistedCount).toBe(2)
    await second.clear()
    expect(await second.readAll()).toEqual([])
  })

  it("clears persisted events even after the sink has degraded", async () => {
    const databaseName = uniqueDatabaseName()
    const first = createSink({ databaseName })
    first.enqueue(event("persisted-before-degrade", Date.now()))
    await first.flush()
    await first.shutdown()

    let failOpen = true
    const factory = {
      open(name: string, version?: number) {
        if (failOpen) {
          failOpen = false
          throw new Error("open failed once")
        }
        return indexedDB.open(name, version)
      },
    } as unknown as IDBFactory
    const degraded = createSink({ databaseName, factory })
    degraded.enqueue(event("pending-after-degrade", Date.now() + 1))
    await degraded.flush()
    expect(degraded.stats.degradedReason).toBe("error")

    await degraded.clear()
    expect(degraded.stats.persistedCount).toBe(0)
    expect(degraded.stats.persistedLastError).toBeNull()

    const reader = createSink({ databaseName })
    expect(await reader.readAll()).toEqual([])
  })

  it("resolves clear when IndexedDB is unavailable", async () => {
    const sink = createSink({ factory: null })
    await expect(sink.clear()).resolves.toBeUndefined()
    expect(sink.stats.mode).toBe("memory-only")
  })
})
