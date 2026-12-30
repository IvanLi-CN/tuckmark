import { randomUUID } from "node:crypto"
import { appendFile, mkdir, open, readdir, readFile, stat, unlink } from "node:fs/promises"
import path from "node:path"
import {
  DIAGNOSTIC_CODES,
  DIAGNOSTIC_LEVEL_RANK,
  DIAGNOSTIC_LOG_RETENTION_DAYS,
  DIAGNOSTIC_LOG_SEGMENT_BYTES,
  DIAGNOSTICS_EVENTS_DEFAULT_LIMIT,
  DIAGNOSTICS_EVENTS_MAX_LIMIT,
  DIAGNOSTICS_LOG_DIR,
  type DiagnosticData,
  type DiagnosticEvent,
  type DiagnosticLevel,
  type DiagnosticLogSource,
  type DiagnosticScope,
  describeDiagnosticError,
  diagnosticLogDateStamp,
  diagnosticLogFileName,
  parseDiagnosticEvent,
  parseDiagnosticLogFileName,
  sanitizeDiagnosticData,
  sanitizeDiagnosticEvent,
  sanitizeDiagnosticMessage,
  sanitizeDiagnosticText,
  truncateDiagnosticText,
} from "@tuckmark/core"

const MEMORY_CAPACITY = 2_000
const SEEN_WEB_EVENT_CAPACITY = 20_000
const MAX_SEGMENTS_PER_DAY = 20
const MAX_EVENT_SCAN_BYTES = 32 * 1024 * 1024

export type DevdDiagnosticsServiceOptions = {
  now?: () => number
  createId?: () => string
  /** Daily file segment size before rolling to `-01`, `-02`, … */
  segmentBytes?: number
  /** File retention in whole days, today included. */
  retentionDays?: number
  /** Minimum level recorded; `info` keeps successful request noise out. */
  minimumLevel?: DiagnosticLevel
  /** Maximum bytes read across log files for one listEvents query. */
  maxEventScanBytes?: number
}

export type DevdDiagnosticsFileInfo = {
  readonly name: string
  readonly bytes: number
}

export type DevdDiagnosticsStatus = {
  readonly enabled: boolean
  readonly logDirectory: string
  readonly files: readonly DevdDiagnosticsFileInfo[]
  readonly eventCounts: { readonly server: number; readonly web: number }
  readonly retainedEventCount: number
  readonly segmentBytes: number
  readonly retentionDays: number
  readonly lastError: DiagnosticEvent | null
  readonly degradedReason: string | null
}

export type DevdDiagnosticsSourceFilter = "all" | DiagnosticLogSource

export type DevdDiagnosticsListOptions = {
  limit?: number
  since?: string | null
  source?: DevdDiagnosticsSourceFilter
}

export type DevdDiagnosticsListResult = {
  readonly events: readonly DiagnosticEvent[]
  readonly total: number
  readonly truncated: boolean
  readonly limit: number
}

export type DevdDiagnosticsWebBatchResult = {
  readonly accepted: number
  readonly rejected: number
  readonly duplicates: number
}

export type DevdDiagnosticsRecordInput = {
  readonly level: DiagnosticLevel
  readonly scope: DiagnosticScope
  readonly code: string
  readonly message?: string | null
  readonly traceId?: string | null
  readonly data?: DiagnosticData
}

export type DevdDiagnosticsRequestInput = {
  readonly method: string
  readonly path: string
  readonly status: number
  readonly durationMs: number
  readonly requestId: string
}

export type DevdDiagnosticsFailureInput = {
  readonly scope: DiagnosticScope
  readonly code: string
  readonly error: unknown
  readonly level?: DiagnosticLevel
  readonly requestId?: string | null
  readonly message?: string | null
  readonly data?: DiagnosticData
}

/**
 * DEVD-side diagnostics owned by the data directory.
 *
 * Everything here is fail-open: a write failure degrades to memory, records
 * one warn event and exposes the reason through `status()`. No method throws
 * into a request path, and no event ever carries a body, header or absolute
 * path.
 */
export class DevdDiagnosticsService {
  private readonly now: () => number
  private readonly createId: () => string
  private readonly segmentBytes: number
  private readonly retentionDays: number
  private readonly minimumLevel: DiagnosticLevel
  private readonly maxEventScanBytes: number
  private readonly logsDirectory: string
  private readonly memory: Array<{
    readonly source: DiagnosticLogSource
    readonly event: DiagnosticEvent
  }> = []
  private readonly seenWebEventIds = new Set<string>()
  private readonly seenWebEventOrder: string[] = []
  private writeChain: Promise<void> = Promise.resolve()
  private ready: Promise<void> | null = null
  private lastPruneDay: string | null = null
  private degradedReason: string | null = null
  private lastError: DiagnosticEvent | null = null
  private closed = false

  constructor(dataDir: string, options: DevdDiagnosticsServiceOptions = {}) {
    if (!dataDir.trim()) {
      throw new Error("Diagnostics requires a DEVD data directory.")
    }
    this.now = options.now ?? (() => Date.now())
    this.createId = options.createId ?? (() => randomUUID())
    this.segmentBytes = Math.max(1, options.segmentBytes ?? DIAGNOSTIC_LOG_SEGMENT_BYTES)
    this.retentionDays = Math.max(1, options.retentionDays ?? DIAGNOSTIC_LOG_RETENTION_DAYS)
    this.minimumLevel = options.minimumLevel ?? "info"
    this.maxEventScanBytes = Math.max(1, options.maxEventScanBytes ?? MAX_EVENT_SCAN_BYTES)
    this.logsDirectory = path.join(dataDir, DIAGNOSTICS_LOG_DIR)
  }

  /** Recorded server-side event; returns `null` when below the minimum level. */
  record(input: DevdDiagnosticsRecordInput): DiagnosticEvent | null {
    if (
      this.closed ||
      DIAGNOSTIC_LEVEL_RANK[input.level] < DIAGNOSTIC_LEVEL_RANK[this.minimumLevel]
    ) {
      return null
    }
    const event = this.buildEvent(input)
    this.remember(event, "devd")
    this.queueWrite("devd", [event])
    return event
  }

  /** API round trip metadata; successes stay debug so retention holds failures. */
  recordRequest(input: DevdDiagnosticsRequestInput): DiagnosticEvent | null {
    const ok = input.status < 400
    return this.record({
      level: ok ? "debug" : "warn",
      scope: "api",
      code: DIAGNOSTIC_CODES.apiRequest,
      message: ok ? "API 请求完成。" : "API 请求失败。",
      traceId: input.requestId,
      data: {
        client: "devd",
        method: input.method.toUpperCase(),
        path: input.path,
        status: input.status,
        ok,
        durationMs: Math.max(0, Math.round(input.durationMs)),
        requestId: input.requestId,
      },
    })
  }

  /** Classified failure with a sanitized name, code and message only. */
  recordFailure(input: DevdDiagnosticsFailureInput): DiagnosticEvent | null {
    const descriptor = describeServerFailure(input.error)
    const event = this.record({
      level: input.level ?? "warn",
      scope: input.scope,
      code: input.code,
      message: input.message ?? "请求处理失败。",
      traceId: input.requestId ?? null,
      data: {
        ...sanitizeDiagnosticData(input.data),
        errorName: descriptor.errorName,
        ...(descriptor.errorCode === null ? {} : { errorCode: descriptor.errorCode }),
        errorMessage: descriptor.errorMessage,
      },
    })
    if (event?.level === "error") {
      this.lastError = event
    }
    return event
  }

  /**
   * Accept a browser batch. Events are re-sanitized here regardless of what
   * the caller validated, and ids are deduplicated for this process lifetime.
   */
  acceptWebEvents(rawEvents: readonly unknown[]): DevdDiagnosticsWebBatchResult {
    if (this.closed) {
      return { accepted: 0, rejected: rawEvents.length, duplicates: 0 }
    }
    const parsed: DiagnosticEvent[] = []
    let rejected = 0
    let duplicates = 0
    for (const raw of rawEvents) {
      const event = parseDiagnosticEvent(raw)
      if (!event) {
        rejected += 1
        continue
      }
      if (this.seenWebEventIds.has(event.id)) {
        duplicates += 1
        continue
      }
      this.rememberSeenWebEvent(event.id)
      parsed.push(event)
    }
    if (parsed.length > 0) {
      for (const event of parsed) {
        this.remember(event, "web")
      }
      this.queueWrite("web", parsed)
    }
    return { accepted: parsed.length, rejected, duplicates }
  }

  /** Merged, sanitized events, oldest first; the newest `limit` events win. */
  async listEvents(options: DevdDiagnosticsListOptions = {}): Promise<DevdDiagnosticsListResult> {
    const limit = clampLimit(options.limit)
    const sinceMs = typeof options.since === "string" ? Date.parse(options.since) : Number.NaN
    const since = Number.isFinite(sinceMs) ? sinceMs : null
    const sourceFilter = options.source ?? "all"
    const merged = new Map<string, DiagnosticEvent>()
    for (const { source, event } of this.memory) {
      if (sourceFilter !== "all" && source !== sourceFilter) {
        continue
      }
      // Memory rows bypass the disk writer's sanitization, so re-sanitize
      // before returning them through the API.
      merged.set(event.id, sanitizeDiagnosticEvent(event))
    }
    const files = (
      await Promise.all(
        (
          await this.listLogFiles()
        ).map(async ({ name }) => {
          const info = await stat(path.join(this.logsDirectory, name)).catch(() => null)
          if (!info) return null
          return { name, size: info.size, mtimeMs: info.mtimeMs }
        })
      )
    )
      .filter((file): file is { name: string; size: number; mtimeMs: number } => file !== null)
      .sort((left, right) => {
        const byMtime = right.mtimeMs - left.mtimeMs
        if (byMtime !== 0) return byMtime
        const leftDescriptor = parseDiagnosticLogFileName(left.name)
        const rightDescriptor = parseDiagnosticLogFileName(right.name)
        if (!leftDescriptor || !rightDescriptor) return 0
        return (
          rightDescriptor.dateStamp.localeCompare(leftDescriptor.dateStamp) ||
          rightDescriptor.segment - leftDescriptor.segment ||
          rightDescriptor.source.localeCompare(leftDescriptor.source)
        )
      })
    let scannedBytes = 0
    let scanTruncated = false
    for (const { name, size } of files) {
      const descriptor = parseDiagnosticLogFileName(name)
      if (sourceFilter !== "all" && descriptor?.source !== sourceFilter) {
        continue
      }
      const remaining = this.maxEventScanBytes - scannedBytes
      if (remaining <= 0) {
        scanTruncated = true
        break
      }
      const filePath = path.join(this.logsDirectory, name)
      let content: string
      if (size > remaining) {
        scanTruncated = true
        const offset = size - remaining
        const readOffset = offset > 0 ? offset - 1 : 0
        content = await readLogSlice(filePath, readOffset, remaining + (offset > 0 ? 1 : 0)).catch(
          () => ""
        )
        scannedBytes = this.maxEventScanBytes
        if (offset > 0) {
          const newline = content.indexOf("\n")
          content = newline >= 0 ? content.slice(newline + 1) : ""
        }
      } else {
        scannedBytes += size
        content = await readFile(filePath, "utf8").catch(() => "")
      }
      for (const line of content.split("\n")) {
        const trimmed = line.trim()
        if (trimmed.length === 0) {
          continue
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(trimmed)
        } catch {
          continue
        }
        const event = parseDiagnosticEvent(parsed)
        if (event) {
          merged.set(event.id, event)
        }
      }
      if (scanTruncated) break
    }
    const filtered = [...merged.values()]
      .filter((event) => since === null || Date.parse(event.timestamp) >= since)
      .sort(
        (left, right) =>
          left.timestamp.localeCompare(right.timestamp) || left.id.localeCompare(right.id)
      )
    const truncated = filtered.length > limit || scanTruncated
    return {
      events: truncated ? filtered.slice(filtered.length - limit) : filtered,
      total: filtered.length,
      truncated,
      limit,
    }
  }

  async status(): Promise<DevdDiagnosticsStatus> {
    const files: DevdDiagnosticsFileInfo[] = []
    const eventCounts = { server: 0, web: 0 }
    for (const { name } of await this.listLogFiles()) {
      const descriptor = parseDiagnosticLogFileName(name)
      if (!descriptor) {
        continue
      }
      const filePath = path.join(this.logsDirectory, name)
      const info = await stat(filePath).catch(() => null)
      if (!info) {
        continue
      }
      files.push({ name, bytes: info.size })
      const content = await readFile(filePath, "utf8").catch(() => "")
      let count = 0
      for (const line of content.split("\n")) {
        if (line.trim().length === 0) {
          continue
        }
        try {
          if (parseDiagnosticEvent(JSON.parse(line))) {
            count += 1
          }
        } catch {
          // A torn line is not a retained event.
        }
      }
      if (descriptor.source === "devd") {
        eventCounts.server += count
      } else {
        eventCounts.web += count
      }
    }
    const retainedEventCount = eventCounts.server + eventCounts.web
    return {
      enabled: !this.closed,
      logDirectory: DIAGNOSTICS_LOG_DIR,
      files,
      eventCounts,
      retainedEventCount,
      segmentBytes: this.segmentBytes,
      retentionDays: this.retentionDays,
      lastError: this.lastError ? sanitizeDiagnosticEvent(this.lastError) : null,
      degradedReason: this.degradedReason,
    }
  }

  /** Await queued writes; used by shutdown and tests. */
  async flush(): Promise<void> {
    await this.writeChain
  }

  async shutdown(): Promise<void> {
    await this.flush()
    this.closed = true
  }

  private buildEvent(input: DevdDiagnosticsRecordInput): DiagnosticEvent {
    return {
      id: this.createId(),
      timestamp: new Date(this.now()).toISOString(),
      level: input.level,
      scope: input.scope,
      code: truncateDiagnosticText(input.code, 60),
      message: sanitizeDiagnosticMessage(input.message),
      traceId: input.traceId ? truncateDiagnosticText(input.traceId, 80) : null,
      data: sanitizeDiagnosticData(input.data),
    }
  }

  private remember(event: DiagnosticEvent, source: DiagnosticLogSource): void {
    this.memory.push({ source, event })
    if (this.memory.length > MEMORY_CAPACITY) {
      this.memory.splice(0, this.memory.length - MEMORY_CAPACITY)
    }
  }

  private rememberSeenWebEvent(id: string): void {
    this.seenWebEventIds.add(id)
    this.seenWebEventOrder.push(id)
    if (this.seenWebEventOrder.length > SEEN_WEB_EVENT_CAPACITY) {
      const removed = this.seenWebEventOrder.shift()
      if (removed) {
        this.seenWebEventIds.delete(removed)
      }
    }
  }

  private queueWrite(source: "devd" | "web", events: readonly DiagnosticEvent[]): void {
    if (this.degradedReason !== null || this.closed) {
      return
    }
    this.writeChain = this.writeChain
      .then(async () => {
        await this.ensureReady()
        await this.appendEvents(source, events)
      })
      .catch((error: unknown) => {
        this.degrade(error)
      })
  }

  private ensureReady(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        await mkdir(this.logsDirectory, { recursive: true })
        await this.pruneOldFiles()
      })().catch((error: unknown) => {
        this.ready = null
        throw error
      })
    }
    return this.ready
  }

  private async appendEvents(
    source: "devd" | "web",
    events: readonly DiagnosticEvent[]
  ): Promise<void> {
    if (events.length === 0) {
      return
    }
    const now = new Date(this.now())
    await this.pruneOldFilesForDay(now)
    const payload = `${events
      .map((event) => JSON.stringify(sanitizeDiagnosticEvent(event)))
      .join("\n")}\n`
    const bytes = Buffer.byteLength(payload, "utf8")
    const filePath = await this.selectSegment(source, now, bytes)
    await appendFile(filePath, payload, "utf8")
  }

  private async selectSegment(
    source: "devd" | "web",
    date: Date,
    incomingBytes: number
  ): Promise<string> {
    const fullSegments: Array<{ filePath: string; mtimeMs: number }> = []
    for (let segment = 0; segment < MAX_SEGMENTS_PER_DAY; segment += 1) {
      const filePath = path.join(this.logsDirectory, diagnosticLogFileName(source, date, segment))
      const info = await stat(filePath).catch((error: unknown) => {
        if (isMissingFile(error)) {
          return null
        }
        throw error
      })
      if (!info) {
        return filePath
      }
      if (info.size > 0 && info.size + incomingBytes > this.segmentBytes) {
        fullSegments.push({ filePath, mtimeMs: info.mtimeMs })
        continue
      }
      return filePath
    }
    let oldestPath: string | null = null
    let oldestTime = Number.POSITIVE_INFINITY
    for (const segment of fullSegments) {
      const startTime = await readSegmentStartTimestamp(segment.filePath)
      const time = startTime ?? segment.mtimeMs
      if (time < oldestTime) {
        oldestTime = time
        oldestPath = segment.filePath
      }
    }
    if (oldestPath === null) {
      throw new Error("Diagnostics log segment rotation failed.")
    }
    await unlink(oldestPath).catch((error: unknown) => {
      if (!isMissingFile(error)) throw error
    })
    return oldestPath
  }

  private async listLogFiles(): Promise<DevdDiagnosticsFileInfo[]> {
    let names: string[]
    try {
      names = await readdir(this.logsDirectory)
    } catch (error) {
      if (isMissingFile(error)) {
        return []
      }
      return []
    }
    return names
      .filter((name) => parseDiagnosticLogFileName(name) !== null)
      .sort()
      .map((name) => ({ name, bytes: 0 }))
  }

  private async pruneOldFiles(): Promise<void> {
    await this.pruneOldFilesForDay(new Date(this.now()))
  }

  private async pruneOldFilesForDay(now: Date): Promise<void> {
    const day = diagnosticLogDateStamp(now)
    if (this.lastPruneDay === day) {
      return
    }
    this.lastPruneDay = day
    const cutoff = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
        (this.retentionDays - 1) * 86_400_000
    )
    const cutoffStamp = diagnosticLogDateStamp(cutoff)
    const files = await this.listLogFiles()
    for (const file of files) {
      const descriptor = parseDiagnosticLogFileName(file.name)
      if (!descriptor || descriptor.dateStamp >= cutoffStamp) {
        continue
      }
      await unlink(path.join(this.logsDirectory, file.name)).catch(() => undefined)
    }
  }

  private degrade(error: unknown): void {
    if (this.degradedReason !== null) {
      return
    }
    const descriptor = describeDiagnosticError(error)
    this.degradedReason = sanitizeDiagnosticText(
      `${descriptor.errorName}: ${descriptor.errorMessage}`
    )
    const warning: DiagnosticEvent = {
      id: this.createId(),
      timestamp: new Date(this.now()).toISOString(),
      level: "warn",
      scope: "app",
      code: DIAGNOSTIC_CODES.diagnosticsPersistDegraded,
      message: "数据目录诊断日志写入失败，已降级为仅内存。",
      traceId: null,
      data: {
        reason: this.degradedReason,
        mode: "memory-only",
      },
    }
    this.remember(warning, "devd")
  }
}

function clampLimit(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DIAGNOSTICS_EVENTS_DEFAULT_LIMIT
  }
  return Math.min(DIAGNOSTICS_EVENTS_MAX_LIMIT, Math.max(1, Math.floor(value)))
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  )
}

async function readLogSlice(filePath: string, offset: number, length: number): Promise<string> {
  const handle = await open(filePath, "r")
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    return buffer.subarray(0, bytesRead).toString("utf8")
  } finally {
    await handle.close()
  }
}

async function readSegmentStartTimestamp(filePath: string): Promise<number | null> {
  const content = await readLogSlice(filePath, 0, 1024).catch(() => "")
  const firstLine = content.split("\n").find((line) => line.trim().length > 0)
  if (!firstLine) return null
  try {
    const event = parseDiagnosticEvent(JSON.parse(firstLine.trim()))
    if (!event) return null
    const timestamp = Date.parse(event.timestamp)
    return Number.isFinite(timestamp) ? timestamp : null
  } catch {
    return null
  }
}

const SAFE_ERROR_NAMES: Readonly<Record<string, true>> = {
  Error: true,
  TypeError: true,
  RangeError: true,
  SyntaxError: true,
  ReferenceError: true,
  EvalError: true,
  URIError: true,
  AbortError: true,
  TimeoutError: true,
  PayloadTooLargeError: true,
  ZodError: true,
  DevdDataConflictError: true,
  DevdDataNotFoundError: true,
  DevdDataUnavailableError: true,
}

const SAFE_ERROR_CODES: Readonly<Record<string, true>> = {
  revision_conflict: true,
  not_found: true,
  data_directory_unavailable: true,
  ENOENT: true,
  EACCES: true,
  EPERM: true,
  ENOSPC: true,
  EROFS: true,
  EEXIST: true,
  ENOTDIR: true,
  EISDIR: true,
  EMFILE: true,
  ENFILE: true,
  EIO: true,
  EINVAL: true,
  ETIMEDOUT: true,
  ECONNREFUSED: true,
  ECONNRESET: true,
  ENOTFOUND: true,
}

function safeErrorToken(value: unknown, allowed: Readonly<Record<string, true>>): string | null {
  return typeof value === "string" && Object.hasOwn(allowed, value) ? value : null
}

function safeFailureMessage(errorName: string, errorCode: string | null): string {
  switch (errorCode) {
    case "revision_conflict":
      return "数据版本冲突。"
    case "not_found":
      return "请求的资源不存在。"
    case "data_directory_unavailable":
      return "数据目录不可用。"
    case "ENOENT":
      return "文件不存在。"
    case "EACCES":
    case "EPERM":
      return "文件访问被拒绝。"
    case "ENOSPC":
      return "磁盘空间不足。"
    case "EROFS":
      return "文件系统只读。"
  }
  switch (errorName) {
    case "DevdDataConflictError":
      return "数据版本冲突。"
    case "DevdDataNotFoundError":
      return "请求的资源不存在。"
    case "DevdDataUnavailableError":
      return "数据目录不可用。"
    case "SyntaxError":
      return "请求格式无效。"
    case "ZodError":
      return "请求校验失败。"
    default:
      return "请求处理失败。"
  }
}

/**
 * Server handler failures can carry business names, matrix codes or archive
 * content in their messages. Persist only a bounded class name, machine code
 * and a fixed generic classification message; never the raw message.
 */
function describeServerFailure(error: unknown): {
  errorName: string
  errorCode: string | null
  errorMessage: string
} {
  if (error instanceof Error) {
    const constructorName = safeErrorToken(error.constructor?.name, SAFE_ERROR_NAMES)
    const declaredName = safeErrorToken(error.name, SAFE_ERROR_NAMES)
    const errorName =
      declaredName !== null && (declaredName !== "Error" || constructorName === null)
        ? declaredName
        : (constructorName ?? declaredName ?? "Error")
    const rawCode = "code" in error ? error.code : null
    const errorCode = safeErrorToken(rawCode, SAFE_ERROR_CODES)
    return {
      errorName,
      errorCode,
      errorMessage: safeFailureMessage(errorName, errorCode),
    }
  }
  return {
    errorName: "UnknownError",
    errorCode: null,
    errorMessage: "请求处理失败。",
  }
}
