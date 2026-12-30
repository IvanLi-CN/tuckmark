import type { DiagnosticEvent, DiagnosticRetentionPolicy } from "./types.js"
import { DIAGNOSTIC_RETENTION } from "./types.js"

export const DIAGNOSTICS_DATABASE_NAME = "tuckmark-diagnostics"
export const DIAGNOSTICS_DATABASE_VERSION = 1
export const DIAGNOSTICS_EVENT_STORE = "events"
const TIMESTAMP_INDEX = "timestamp"
const DEFAULT_BATCH_SIZE = 50
const DEFAULT_FLUSH_DELAY_MS = 500
const PRUNE_AFTER_BATCHES = 250

export type DiagnosticsPersistenceMode = "indexeddb" | "memory-only"

export type DiagnosticsDegradedReason = "unavailable" | "quota" | "error"

export type DiagnosticsSinkStats = {
  readonly mode: DiagnosticsPersistenceMode
  readonly degradedReason: DiagnosticsDegradedReason | null
  readonly persistedCount: number
  readonly persistedLastError: DiagnosticEvent | null
  readonly pendingCount: number
}

function latestErrorEvent(events: readonly DiagnosticEvent[]): DiagnosticEvent | null {
  let latest: DiagnosticEvent | null = null
  for (const event of events) {
    if (event.level !== "error") {
      continue
    }
    if (
      latest === null ||
      event.timestamp > latest.timestamp ||
      (event.timestamp === latest.timestamp && event.id >= latest.id)
    ) {
      latest = event
    }
  }
  return latest
}

export type DiagnosticsIdbSinkOptions = {
  databaseName?: string
  /** `null` disables persistence; omit to use the ambient IndexedDB. */
  factory?: IDBFactory | null
  retention?: DiagnosticRetentionPolicy
  batchSize?: number
  flushDelayMs?: number
  scheduleIdle?: (run: () => void) => void
  now?: () => number
  onChange?: () => void
  onDegraded?: (reason: DiagnosticsDegradedReason) => void
}

function resolveAmbientFactory(): IDBFactory | null {
  return typeof indexedDB === "undefined" ? null : indexedDB
}

function scheduleDefaultIdle(run: () => void): void {
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(() => run(), { timeout: 1_000 })
    return
  }
  setTimeout(run, 0)
}

export function classifyDiagnosticsPersistenceFailure(error: unknown): DiagnosticsDegradedReason {
  if (typeof error === "object" && error !== null) {
    if ("name" in error) {
      const name = error.name
      if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
        return "quota"
      }
    }
    if ("code" in error && error.code === 22) {
      return "quota"
    }
  }
  return "error"
}

/**
 * Batched IndexedDB persistence for diagnostic events.
 *
 * Writes are coalesced (50 events or 500 ms, flushed in idle time) so logging
 * never competes with rendering or assistant streaming. A quota or database
 * failure degrades the sink to memory-only exactly once; the caller keeps the
 * memory ring and reports the degraded state instead of silently dropping it.
 */
export class DiagnosticsIdbSink {
  private readonly databaseName: string
  private readonly factory: IDBFactory | null
  private readonly retention: DiagnosticRetentionPolicy
  private readonly batchSize: number
  private readonly flushDelayMs: number
  private readonly scheduleIdle: (run: () => void) => void
  private readonly now: () => number
  private readonly onChange: (() => void) | undefined
  private readonly onDegraded: ((reason: DiagnosticsDegradedReason) => void) | undefined

  private databasePromise: Promise<IDBDatabase> | null = null
  private pending: DiagnosticEvent[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private flushChain: Promise<void> = Promise.resolve()
  private degradedReason: DiagnosticsDegradedReason | null = null
  private persistedCount = 0
  private persistedLastError: DiagnosticEvent | null = null
  private writtenSincePrune = 0
  private closed = false

  constructor(options: DiagnosticsIdbSinkOptions = {}) {
    this.databaseName = options.databaseName ?? DIAGNOSTICS_DATABASE_NAME
    this.factory = options.factory === undefined ? resolveAmbientFactory() : options.factory
    this.retention = options.retention ?? DIAGNOSTIC_RETENTION
    this.batchSize = Math.max(1, Math.floor(options.batchSize ?? DEFAULT_BATCH_SIZE))
    this.flushDelayMs = Math.max(0, options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS)
    this.scheduleIdle = options.scheduleIdle ?? scheduleDefaultIdle
    this.now = options.now ?? (() => Date.now())
    this.onChange = options.onChange
    this.onDegraded = options.onDegraded
    if (this.factory === null) {
      this.degradedReason = "unavailable"
    }
  }

  get mode(): DiagnosticsPersistenceMode {
    return this.degradedReason === null ? "indexeddb" : "memory-only"
  }

  get stats(): DiagnosticsSinkStats {
    return {
      mode: this.mode,
      degradedReason: this.degradedReason,
      persistedCount: this.persistedCount,
      persistedLastError: this.persistedLastError,
      pendingCount: this.pending.length,
    }
  }

  enqueue(event: DiagnosticEvent): void {
    if (this.closed || this.degradedReason !== null) {
      return
    }
    this.pending.push(event)
    if (this.pending.length >= this.batchSize) {
      this.scheduleFlush()
      return
    }
    this.armTimer()
  }

  private armTimer(): void {
    if (this.timer !== null || this.closed) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      this.scheduleFlush()
    }, this.flushDelayMs)
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private scheduleFlush(): void {
    this.clearTimer()
    this.scheduleIdle(() => {
      void this.flush()
    })
  }

  /** Read every persisted event, oldest first. */
  async readAll(): Promise<DiagnosticEvent[]> {
    if (this.degradedReason !== null || this.closed) {
      return []
    }
    try {
      const db = await this.open()
      const read = Promise.withResolvers<DiagnosticEvent[]>()
      const transaction = db.transaction(DIAGNOSTICS_EVENT_STORE, "readonly")
      const request = transaction.objectStore(DIAGNOSTICS_EVENT_STORE).getAll()
      request.onsuccess = () => read.resolve(request.result as DiagnosticEvent[])
      request.onerror = () => read.reject(request.error ?? new Error("IndexedDB read failed"))
      const events = await read.promise
      return events.sort((left, right) => left.timestamp.localeCompare(right.timestamp))
    } catch (error) {
      this.degrade(classifyDiagnosticsPersistenceFailure(error))
      return []
    }
  }

  /** Open the database and apply retention before the first event is shown. */
  async load(): Promise<DiagnosticEvent[]> {
    const events = await this.readAll()
    this.persistedCount = events.length
    this.persistedLastError = latestErrorEvent(events)
    this.writtenSincePrune = 0
    this.notify()
    if (events.length > 0) {
      await this.prune()
    }
    return events
  }

  async flush(): Promise<void> {
    this.clearTimer()
    this.flushChain = this.flushChain.then(async () => {
      if (this.closed || this.degradedReason !== null || this.pending.length === 0) {
        return
      }
      const batch = this.pending.splice(0)
      try {
        await this.writeBatch(batch)
      } catch (error) {
        this.degrade(classifyDiagnosticsPersistenceFailure(error))
        return
      }
      this.persistedCount += batch.length
      const batchLastError = latestErrorEvent(batch)
      if (
        batchLastError !== null &&
        (this.persistedLastError === null ||
          batchLastError.timestamp > this.persistedLastError.timestamp ||
          (batchLastError.timestamp === this.persistedLastError.timestamp &&
            batchLastError.id >= this.persistedLastError.id))
      ) {
        this.persistedLastError = batchLastError
      }
      this.writtenSincePrune += batch.length
      this.notify()
      if (this.writtenSincePrune >= PRUNE_AFTER_BATCHES) {
        await this.prune()
      }
      if (this.pending.length > 0) {
        this.armTimer()
      }
    })
    return await this.flushChain
  }

  private async writeBatch(events: readonly DiagnosticEvent[]): Promise<void> {
    const db = await this.open()
    const write = Promise.withResolvers<void>()
    const transaction = db.transaction(DIAGNOSTICS_EVENT_STORE, "readwrite")
    const store = transaction.objectStore(DIAGNOSTICS_EVENT_STORE)
    for (const event of events) {
      store.put(event)
    }
    transaction.oncomplete = () => write.resolve()
    transaction.onerror = () =>
      write.reject(transaction.error ?? new Error("IndexedDB write failed"))
    transaction.onabort = () =>
      write.reject(transaction.error ?? new Error("IndexedDB write aborted"))
    await write.promise
  }

  /**
   * Enforce age, count and approximate byte retention. The newest events win,
   * so a support export after a long session keeps the events nearest to the
   * problem the user is reporting.
   */
  async prune(): Promise<void> {
    if (this.closed || this.degradedReason !== null) {
      return
    }
    this.writtenSincePrune = 0
    let events: DiagnosticEvent[]
    try {
      events = await this.readAll()
    } catch {
      return
    }
    if (events.length === 0) {
      this.persistedCount = 0
      this.persistedLastError = null
      this.notify()
      return
    }
    const cutoff = this.now() - this.retention.maxAgeMs
    const fresh = events.filter((event) => {
      const timestamp = Date.parse(event.timestamp)
      return Number.isFinite(timestamp) ? timestamp >= cutoff : false
    })
    let keepFrom = Math.max(0, fresh.length - this.retention.maxEvents)
    let bytes = 0
    for (let index = fresh.length - 1; index >= 0; index -= 1) {
      const event = fresh[index]
      if (!event) {
        continue
      }
      const eventBytes = JSON.stringify(event).length
      if (bytes + eventBytes > this.retention.maxBytes) {
        keepFrom = Math.max(keepFrom, index + 1)
        break
      }
      bytes += eventBytes
    }
    const kept = new Set(fresh.slice(keepFrom).map((event) => event.id))
    const removed = events.filter((event) => !kept.has(event.id)).map((event) => event.id)
    if (removed.length === 0) {
      this.persistedCount = events.length
      this.persistedLastError = latestErrorEvent(events)
      return
    }
    try {
      const db = await this.open()
      const prune = Promise.withResolvers<void>()
      const transaction = db.transaction(DIAGNOSTICS_EVENT_STORE, "readwrite")
      const store = transaction.objectStore(DIAGNOSTICS_EVENT_STORE)
      for (const id of removed) {
        store.delete(id)
      }
      transaction.oncomplete = () => prune.resolve()
      transaction.onerror = () =>
        prune.reject(transaction.error ?? new Error("IndexedDB prune failed"))
      transaction.onabort = () =>
        prune.reject(transaction.error ?? new Error("IndexedDB prune aborted"))
      await prune.promise
      this.persistedCount = events.length - removed.length
      this.persistedLastError = latestErrorEvent(events.filter((event) => kept.has(event.id)))
      this.notify()
    } catch (error) {
      this.degrade(classifyDiagnosticsPersistenceFailure(error))
    }
  }

  async clear(): Promise<void> {
    if (this.closed) {
      return
    }
    this.clearTimer()
    this.pending = []
    if (this.factory === null || this.degradedReason === "unavailable") {
      return
    }
    try {
      const db = await this.open()
      const clear = Promise.withResolvers<void>()
      const transaction = db.transaction(DIAGNOSTICS_EVENT_STORE, "readwrite")
      transaction.objectStore(DIAGNOSTICS_EVENT_STORE).clear()
      transaction.oncomplete = () => clear.resolve()
      transaction.onerror = () =>
        clear.reject(transaction.error ?? new Error("IndexedDB clear failed"))
      transaction.onabort = () =>
        clear.reject(transaction.error ?? new Error("IndexedDB clear aborted"))
      await clear.promise
      this.persistedCount = 0
      this.persistedLastError = null
      this.writtenSincePrune = 0
      this.notify()
    } catch (error) {
      this.degrade(classifyDiagnosticsPersistenceFailure(error))
      this.notify()
      throw error
    }
  }

  /** Flush what is pending, then release the connection. */
  async shutdown(): Promise<void> {
    await this.flush()
    this.closed = true
    this.clearTimer()
    if (this.databasePromise) {
      const database = await this.databasePromise.catch(() => null)
      database?.close()
      this.databasePromise = null
    }
  }

  private async open(): Promise<IDBDatabase> {
    if (this.factory === null) {
      throw new Error("IndexedDB is unavailable")
    }
    if (this.databasePromise) {
      return await this.databasePromise
    }
    const factory = this.factory
    this.databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(this.databaseName, DIAGNOSTICS_DATABASE_VERSION)
      request.onupgradeneeded = () => {
        const database = request.result
        if (!database.objectStoreNames.contains(DIAGNOSTICS_EVENT_STORE)) {
          const store = database.createObjectStore(DIAGNOSTICS_EVENT_STORE, { keyPath: "id" })
          store.createIndex(TIMESTAMP_INDEX, "timestamp")
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"))
      request.onblocked = () => reject(new Error("IndexedDB open blocked"))
    }).catch((error: unknown) => {
      this.databasePromise = null
      throw error
    })
    return await this.databasePromise
  }

  private degrade(reason: DiagnosticsDegradedReason): void {
    if (this.degradedReason !== null) {
      return
    }
    this.degradedReason = reason
    this.pending = []
    this.clearTimer()
    if (this.databasePromise) {
      void this.databasePromise.then((database) => database.close()).catch(() => undefined)
      this.databasePromise = null
    }
    this.notify()
    this.onDegraded?.(reason)
  }

  private notify(): void {
    this.onChange?.()
  }
}
