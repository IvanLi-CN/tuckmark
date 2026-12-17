import {
  buildDiagnosticsBundle,
  type DiagnosticsBundle,
  type DiagnosticsBundlePersistence,
  downloadDiagnosticsBundle,
} from "./bundle.js"
import { captureDiagnosticEnvironment, type DiagnosticsEnvironment } from "./environment.js"
import { type DiagnosticsDegradedReason, DiagnosticsIdbSink } from "./idb-sink.js"
import { DiagnosticRingBuffer } from "./ring-buffer.js"
import {
  describeDiagnosticError,
  sanitizeDiagnosticData,
  sanitizeDiagnosticMessage,
  sanitizeDiagnosticText,
} from "./sanitize.js"
import {
  DIAGNOSTIC_CODES,
  DIAGNOSTIC_LEVEL_RANK,
  DIAGNOSTIC_MEMORY_CAPACITY,
  DIAGNOSTIC_RETENTION,
  type DiagnosticCode,
  type DiagnosticData,
  type DiagnosticEvent,
  type DiagnosticLevel,
  type DiagnosticRetentionPolicy,
  type DiagnosticRuntimeDescriptor,
  type DiagnosticScope,
} from "./types.js"

export type DiagnosticLogDetail = {
  readonly message?: string | null
  readonly traceId?: string | null
  readonly data?: DiagnosticData
}

export type DiagnosticsPersistenceState = "indexeddb" | "memory-only" | "degraded" | "disabled"

export type DiagnosticStatus = {
  readonly sessionId: string
  readonly persistence: DiagnosticsPersistenceState
  readonly persistenceReason: string | null
  readonly memoryEventCount: number
  readonly persistedEventCount: number | null
  readonly pendingEventCount: number
  readonly retention: DiagnosticRetentionPolicy
  readonly lastError: DiagnosticEvent | null
  readonly updatedAt: number
}

export type DiagnosticLoggerOptions = {
  memoryCapacity?: number
  retention?: DiagnosticRetentionPolicy
  databaseName?: string
  /** Minimum level that is recorded; defaults to `info`. */
  minimumLevel?: DiagnosticLevel
  /** IndexedDB implementation override; `null` disables persistence. */
  factory?: IDBFactory | null
  /** Injected persistence; `null` makes the logger memory-only. */
  sink?: DiagnosticsIdbSink | null
  /** `false` skips creating the default IndexedDB sink. */
  persistence?: boolean
  now?: () => number
  createId?: () => string
}

export const DIAGNOSTIC_LEVEL_STORAGE_KEY = "tuckmark.diagnostics.level"

/**
 * Debug events are off by default. They are only recorded when the owner opts
 * in with `?diagnostics=verbose` or the local storage override, so a long
 * session cannot fill the retention window with successful request noise.
 */
export function resolveDiagnosticMinimumLevel(input?: {
  search?: string | null
  storageValue?: string | null
}): DiagnosticLevel {
  let search = input?.search ?? ""
  let storageValue = input?.storageValue ?? null
  if (input === undefined) {
    try {
      search = typeof window === "undefined" ? "" : window.location.search
    } catch {
      search = ""
    }
    try {
      storageValue =
        typeof localStorage === "undefined"
          ? null
          : localStorage.getItem(DIAGNOSTIC_LEVEL_STORAGE_KEY)
    } catch {
      storageValue = null
    }
  }
  if (new URLSearchParams(search).get("diagnostics") === "verbose") {
    return "debug"
  }
  return storageValue === "debug" ? "debug" : "info"
}

const DEFAULT_DESCRIPTOR: DiagnosticRuntimeDescriptor = {
  appVersion: "",
  buildRef: "",
  surface: "unknown",
  mode: "unknown",
  route: "/",
}

function defaultCreateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `diag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Browser diagnostic logger.
 *
 * Contract: every method is safe to call from any code path. Logging never
 * throws, never awaits, never uploads, and never records payloads — it keeps a
 * bounded memory ring and hands persistence to the batched sink.
 */
export class DiagnosticLogger {
  private readonly ring: DiagnosticRingBuffer
  private readonly retention: DiagnosticRetentionPolicy
  private readonly minimumLevel: DiagnosticLevel
  private readonly now: () => number
  private readonly createId: () => string
  private readonly sink: DiagnosticsIdbSink | null
  private readonly listeners = new Set<() => void>()
  private readonly sessionId: string
  private descriptor: DiagnosticRuntimeDescriptor = DEFAULT_DESCRIPTOR
  private persistedLastError: DiagnosticEvent | null = null
  private persistedCount = 0
  private started: Promise<void> | null = null
  private degradedNoticeEmitted = false
  private traceCounter = 0
  private statusSnapshot: DiagnosticStatus | null = null

  constructor(options: DiagnosticLoggerOptions = {}) {
    this.ring = new DiagnosticRingBuffer(options.memoryCapacity ?? DIAGNOSTIC_MEMORY_CAPACITY)
    this.retention = options.retention ?? DIAGNOSTIC_RETENTION
    this.minimumLevel = options.minimumLevel ?? resolveDiagnosticMinimumLevel()
    this.now = options.now ?? (() => Date.now())
    this.createId = options.createId ?? defaultCreateId
    this.sessionId = this.createId()
    const persistenceEnabled = options.persistence !== false
    if (options.sink !== undefined) {
      this.sink = options.sink
    } else if (!persistenceEnabled) {
      this.sink = null
    } else {
      this.sink = new DiagnosticsIdbSink({
        databaseName: options.databaseName,
        ...(options.factory === undefined ? {} : { factory: options.factory }),
        retention: this.retention,
        now: this.now,
        onChange: () => this.invalidateStatus(),
        onDegraded: (reason) => this.handleDegraded(reason),
      })
    }
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getStatus = (): DiagnosticStatus => {
    if (this.statusSnapshot) {
      return this.statusSnapshot
    }
    const events = this.ring.list()
    const lastMemoryError = [...events].reverse().find((event) => event.level === "error") ?? null
    const degradedReason = this.sink?.stats.degradedReason ?? null
    const persistence: DiagnosticsPersistenceState = !this.sink
      ? "disabled"
      : degradedReason === "unavailable"
        ? "memory-only"
        : degradedReason
          ? "degraded"
          : "indexeddb"
    this.statusSnapshot = {
      sessionId: this.sessionId,
      persistence,
      persistenceReason: degradedReason,
      memoryEventCount: this.ring.size,
      persistedEventCount: this.sink ? this.persistedCount : null,
      pendingEventCount: this.sink?.stats.pendingCount ?? 0,
      retention: this.retention,
      lastError: lastMemoryError ?? this.persistedLastError,
      updatedAt: this.now(),
    }
    return this.statusSnapshot
  }

  setDescriptor(patch: Partial<DiagnosticRuntimeDescriptor>): void {
    this.descriptor = { ...this.descriptor, ...patch }
  }

  getDescriptor(): DiagnosticRuntimeDescriptor {
    return this.descriptor
  }

  createTraceId(prefix = "trace"): string {
    this.traceCounter += 1
    return `${prefix}-${this.now().toString(36)}-${this.traceCounter.toString(36)}`
  }

  log(
    level: DiagnosticLevel,
    scope: DiagnosticScope,
    code: DiagnosticCode,
    detail: DiagnosticLogDetail = {}
  ): DiagnosticEvent | null {
    if (DIAGNOSTIC_LEVEL_RANK[level] < DIAGNOSTIC_LEVEL_RANK[this.minimumLevel]) {
      return null
    }
    try {
      const event: DiagnosticEvent = {
        id: this.createId(),
        timestamp: new Date(this.now()).toISOString(),
        level,
        scope,
        code,
        message: sanitizeDiagnosticMessage(detail.message),
        traceId: detail.traceId ? sanitizeDiagnosticText(detail.traceId) : null,
        data: sanitizeDiagnosticData(detail.data),
      }
      this.ring.push(event)
      this.sink?.enqueue(event)
      this.invalidateStatus()
      return event
    } catch {
      // Diagnostics must never break the surface it observes.
      return null
    }
  }

  debug(scope: DiagnosticScope, code: DiagnosticCode, detail?: DiagnosticLogDetail) {
    return this.log("debug", scope, code, detail)
  }

  info(scope: DiagnosticScope, code: DiagnosticCode, detail?: DiagnosticLogDetail) {
    return this.log("info", scope, code, detail)
  }

  warn(scope: DiagnosticScope, code: DiagnosticCode, detail?: DiagnosticLogDetail) {
    return this.log("warn", scope, code, detail)
  }

  error(scope: DiagnosticScope, code: DiagnosticCode, detail?: DiagnosticLogDetail) {
    return this.log("error", scope, code, detail)
  }

  /** Log a classified failure without letting its message carry payloads. */
  errorFrom(
    scope: DiagnosticScope,
    code: DiagnosticCode,
    error: unknown,
    detail: DiagnosticLogDetail = {}
  ) {
    const descriptor = describeDiagnosticError(error)
    return this.error(scope, code, {
      ...detail,
      message: detail.message ?? descriptor.errorMessage,
      data: {
        errorName: descriptor.errorName,
        ...(descriptor.errorCode === null ? {} : { errorCode: descriptor.errorCode }),
        ...detail.data,
      },
    })
  }

  /** Open the persistence store, apply retention and read the persisted count. */
  start(): Promise<void> {
    if (!this.started) {
      this.started = (async () => {
        if (!this.sink) {
          return
        }
        const events = await this.sink.load()
        this.persistedCount = events.length
        this.persistedLastError =
          [...events].reverse().find((event) => event.level === "error") ?? null
        if (this.sink.stats.degradedReason === "unavailable") {
          this.emitDegradedNotice("unavailable")
        }
        this.invalidateStatus()
      })().catch(() => {
        this.started = null
      })
    }
    return this.started
  }

  private handleDegraded(reason: DiagnosticsDegradedReason): void {
    this.persistedCount = 0
    this.invalidateStatus()
    this.emitDegradedNotice(reason)
  }

  private emitDegradedNotice(reason: DiagnosticsDegradedReason): void {
    if (this.degradedNoticeEmitted) {
      return
    }
    this.degradedNoticeEmitted = true
    this.warn("app", DIAGNOSTIC_CODES.diagnosticsPersistDegraded, {
      message: "诊断日志无法持久化，已降级为仅内存。",
      data: { reason, mode: "memory-only" },
    })
  }

  private invalidateStatus(): void {
    this.statusSnapshot = null
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // A broken subscriber must not break logging or the app.
      }
    }
  }

  /** Persisted plus in-memory events, deduplicated and oldest first. */
  async collectEvents(): Promise<DiagnosticEvent[]> {
    const persisted = this.sink ? await this.sink.readAll() : []
    const merged = new Map<string, DiagnosticEvent>()
    for (const event of persisted) {
      merged.set(event.id, event)
    }
    for (const event of this.ring.list()) {
      merged.set(event.id, event)
    }
    return [...merged.values()].sort((left, right) => left.timestamp.localeCompare(right.timestamp))
  }

  captureEnvironment(): DiagnosticsEnvironment {
    return captureDiagnosticEnvironment({ descriptor: this.descriptor, now: this.now })
  }

  getPersistenceSnapshot(): DiagnosticsBundlePersistence {
    const status = this.getStatus()
    return {
      mode:
        status.persistence === "disabled"
          ? "disabled"
          : status.persistence === "memory-only"
            ? "memory-only"
            : status.persistence === "degraded"
              ? "degraded"
              : "indexeddb",
      reason: status.persistenceReason,
    }
  }

  async createBundle(): Promise<DiagnosticsBundle> {
    const events = await this.collectEvents()
    return buildDiagnosticsBundle({
      events,
      environment: this.captureEnvironment(),
      persistence: this.getPersistenceSnapshot(),
      retention: this.retention,
      now: this.now,
    })
  }

  /** Build and download the bundle. Only ever called from an explicit user action. */
  async downloadBundle(): Promise<{ fileName: string; eventCount: number; downloaded: boolean }> {
    const bundle = await this.createBundle()
    const downloaded = downloadDiagnosticsBundle(bundle)
    this.info("app", DIAGNOSTIC_CODES.diagnosticsExport, {
      message: "已导出诊断包。",
      data: { eventCount: bundle.events.length, downloaded },
    })
    return {
      fileName: bundle.fileName,
      eventCount: bundle.events.length,
      downloaded,
    }
  }

  /** Clear diagnostic events only. Business data is never touched. */
  async clear(): Promise<void> {
    this.ring.clear()
    this.persistedLastError = null
    this.persistedCount = 0
    await this.sink?.clear()
    this.invalidateStatus()
    this.info("app", DIAGNOSTIC_CODES.diagnosticsClear, {
      message: "已清除本机诊断日志。",
    })
  }

  async shutdown(): Promise<void> {
    await this.sink?.shutdown()
  }
}
