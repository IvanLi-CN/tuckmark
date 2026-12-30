import {
  DIAGNOSTIC_LOG_RETENTION_DAYS,
  DIAGNOSTIC_LOG_SEGMENT_BYTES,
  DIAGNOSTICS_EVENTS_MAX_LIMIT,
  DIAGNOSTICS_LOG_DIR,
  type DiagnosticEvent,
  type DiagnosticsServerEventsState,
  diagnosticLogDateStamp,
  diagnosticLogFileName,
  parseDiagnosticEvent,
  parseDiagnosticLogFileName,
  sanitizeDiagnosticEvent,
  sanitizeDiagnosticText,
} from "../../../../packages/core/src/diagnostics.js"
import { loadStoredDataDirectoryHandle } from "../data-directory-handle-store.js"
import { isDemoRuntimeMode } from "../runtime-data-mode.js"
import type { AppMode, AppSurface } from "../types.js"
import type {
  DiagnosticsSecondaryMode,
  DiagnosticsSecondaryStatus,
  DiagnosticsServerEventsResult,
} from "./logger.js"

export const DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY = "tuckmark.diagnostics.data-directory"

const BATCH_SIZE = 50
const FLUSH_DELAY_MS = 2_000
const MAX_BROWSER_SEGMENTS_PER_DAY = 20

export type DiagnosticsDataDirectoryStatus = DiagnosticsSecondaryStatus & {
  readonly surface: AppSurface
  readonly enabled: boolean
}

export type DiagnosticsDataDirectoryOptions = {
  surface?: AppSurface
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
  fetchImpl?: typeof fetch | null
  loadHandle?: () => Promise<FileSystemDirectoryHandle | null>
  now?: () => number
  onChange?: () => void
  onDegraded?: (reason: string) => void
  flushDelayMs?: number
  batchSize?: number
  segmentBytes?: number
}

function resolveAmbientSurface(): AppSurface {
  try {
    const configured = (import.meta.env as Record<string, string | undefined>).TUCKMARK_WEB_SURFACE
    if (configured === "server-http" || configured === "browser-static") {
      return configured
    }
  } catch {
    // Non-Vite test runtimes do not define import.meta.env.
  }
  return typeof __TUCKMARK_WEB_SURFACE__ !== "undefined"
    ? __TUCKMARK_WEB_SURFACE__
    : "browser-static"
}

function resolveAmbientStorage(): DiagnosticsDataDirectoryOptions["storage"] {
  return typeof localStorage === "undefined" ? null : localStorage
}

/**
 * Opt-in persistence of diagnostic events into the DEVD data directory.
 *
 * `server-http` batches events to `POST /api/diagnostics/events`; `browser-static`
 * appends them to `logs/web-YYYYMMDD.jsonl` through the attached File System
 * Access directory handle. Off by default, best effort, and a failure degrades
 * to browser-only with exactly one warn.
 */
export class DiagnosticsDataDirectoryPersistence {
  private readonly storage: DiagnosticsDataDirectoryOptions["storage"]
  private readonly fetchImpl: typeof fetch | null
  private readonly loadHandle: () => Promise<FileSystemDirectoryHandle | null>
  private readonly now: () => number
  private readonly onChange: (() => void) | undefined
  private readonly onDegraded: ((reason: string) => void) | undefined
  private readonly flushDelayMs: number
  private readonly batchSize: number
  private readonly segmentBytes: number
  private readonly listeners = new Set<() => void>()

  private surface: AppSurface
  private demo = false
  private enabled = false
  private mode: DiagnosticsSecondaryMode = "off"
  private reason: string | null = null
  private available = true
  private unavailableReason: string | null = null
  private handle: FileSystemDirectoryHandle | null = null
  private buffer: DiagnosticEvent[] = []
  private pendingActivation: DiagnosticEvent[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private flushChain: Promise<void> = Promise.resolve()
  private closed = false
  private degradedNotified = false
  private statusCache: DiagnosticsDataDirectoryStatus | null = null

  constructor(options: DiagnosticsDataDirectoryOptions = {}) {
    this.surface = options.surface ?? resolveAmbientSurface()
    this.storage = options.storage === undefined ? resolveAmbientStorage() : options.storage
    const fetchImpl =
      options.fetchImpl === undefined
        ? typeof fetch === "function"
          ? fetch
          : null
        : options.fetchImpl
    // Browsers require fetch to be called with a global receiver; invoking an
    // unbound function stored on this instance throws "Illegal invocation".
    this.fetchImpl = fetchImpl ? (fetchImpl.bind(globalThis) as typeof fetch) : null
    this.loadHandle = options.loadHandle ?? (() => loadStoredDataDirectoryHandle())
    this.now = options.now ?? (() => Date.now())
    this.onChange = options.onChange
    this.onDegraded = options.onDegraded
    this.flushDelayMs = Math.max(0, options.flushDelayMs ?? FLUSH_DELAY_MS)
    this.batchSize = Math.max(1, options.batchSize ?? BATCH_SIZE)
    this.segmentBytes = Math.max(1, options.segmentBytes ?? DIAGNOSTIC_LOG_SEGMENT_BYTES)
  }

  /** Called once at app boot with the resolved surface and runtime mode. */
  configure(input: { surface: AppSurface; mode: AppMode }): void {
    this.surface = input.surface
    this.demo = input.mode === "demo"
    this.enabled = this.readStoredPreference()
    if (this.demo) {
      // The stored opt-in stays untouched; demo just never honours it.
      this.enabled = false
      this.pendingActivation = []
      this.applyUnavailable("演示模式不会写入真实数据目录。")
      return
    }
    if (!this.enabled) {
      this.mode = "off"
      this.pendingActivation = []
      void this.refreshAvailability()
      return
    }
    void this.activate()
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly status = (): DiagnosticsDataDirectoryStatus => {
    if (this.statusCache) {
      return this.statusCache
    }
    this.statusCache = {
      mode: this.mode,
      target: this.enabled ? this.fileTarget() : null,
      reason: this.reason,
      available: this.available,
      unavailableReason: this.unavailableReason,
      surface: this.surface,
      enabled: this.enabled,
    }
    return this.statusCache
  }

  isDemo(): boolean {
    return this.demo || isDemoRuntimeMode()
  }

  async refreshAvailability(): Promise<void> {
    if (this.isDemo()) {
      this.applyUnavailable("演示模式不会写入真实数据目录。")
      return
    }
    if (this.surface === "server-http") {
      this.available = true
      this.unavailableReason = null
      if (this.enabled && this.mode === "degraded" && !this.demo) {
        this.mode = "remote"
        this.reason = null
        this.flushPendingActivation()
      }
      this.notify()
      return
    }
    const handle = await this.loadHandle().catch(() => null)
    if (!handle) {
      this.handle = null
      this.applyUnavailable("尚未连接数据目录；请先在数据目录卡片接入目录。")
      return
    }
    const permission =
      typeof handle.queryPermission === "function"
        ? await handle.queryPermission({ mode: "readwrite" }).catch(() => "denied" as const)
        : "granted"
    if (permission === "denied") {
      this.handle = null
      this.applyUnavailable("数据目录读写权限被拒绝；请在数据目录卡片重新授权。")
      return
    }
    this.handle = handle
    this.available = true
    this.unavailableReason = null
    if (this.enabled && this.mode === "degraded" && !this.demo) {
      this.mode = "file"
      this.reason = null
      this.flushPendingActivation()
    }
    this.notify()
  }

  async setEnabled(next: boolean): Promise<void> {
    if (this.isDemo()) {
      this.applyUnavailable("演示模式不会写入真实数据目录。")
      return
    }
    this.enabled = next
    this.writeStoredPreference(next)
    if (!next) {
      this.mode = "off"
      this.reason = null
      this.buffer = []
      this.pendingActivation = []
      this.clearTimer()
      this.notify()
      return
    }
    await this.activate()
  }

  enqueue(event: DiagnosticEvent): void {
    if (this.closed) {
      return
    }
    if (this.mode !== "remote" && this.mode !== "file") {
      if (
        this.enabled &&
        !this.isDemo() &&
        this.surface !== "server-http" &&
        (this.mode === "off" || this.mode === "degraded")
      ) {
        // browser-static opt-in activation is asynchronous; keep early boot
        // events until the directory handle is ready instead of dropping them.
        this.pendingActivation.push(event)
        if (this.pendingActivation.length > 200) {
          this.pendingActivation.splice(0, this.pendingActivation.length - 200)
        }
      }
      return
    }
    this.buffer.push(event)
    if (this.buffer.length >= this.batchSize) {
      void this.flush()
      return
    }
    this.armTimer()
  }

  flush(): Promise<void> {
    this.clearTimer()
    const batch = this.buffer.splice(0)
    if (batch.length === 0) {
      return this.flushChain
    }
    this.flushChain = this.flushChain
      .then(async () => {
        if (this.mode === "remote") {
          await this.writeRemote(batch)
          return
        }
        if (this.mode === "file") {
          await this.writeFile(batch)
        }
      })
      .catch((error: unknown) => {
        this.degrade(error)
      })
    return this.flushChain
  }

  /** DEVD events for a bundle export; independent of the opt-in toggle. */
  async readServerEvents(): Promise<DiagnosticsServerEventsResult> {
    if (this.surface !== "server-http" || this.isDemo() || !this.fetchImpl) {
      return { state: "none", events: [] }
    }
    try {
      const response = await this.fetchImpl(
        `/api/diagnostics/events?limit=${DIAGNOSTICS_EVENTS_MAX_LIMIT}&source=devd`,
        { headers: { accept: "application/json" } }
      )
      if (!response.ok) {
        return { state: "unavailable", events: [] }
      }
      const payload: unknown = await response.json()
      const rawEvents =
        typeof payload === "object" &&
        payload !== null &&
        "events" in payload &&
        Array.isArray(payload.events)
          ? payload.events
          : []
      const events = rawEvents
        .map((raw) => parseDiagnosticEvent(raw))
        .filter((event): event is DiagnosticEvent => event !== null)
      const state: DiagnosticsServerEventsState = events.length > 0 ? "included" : "none"
      return { state, events }
    } catch {
      return { state: "unavailable", events: [] }
    }
  }

  async shutdown(): Promise<void> {
    await this.flush()
    this.closed = true
    this.clearTimer()
  }

  private fileTarget(): string | null {
    if (!this.enabled) {
      return null
    }
    return `${DIAGNOSTICS_LOG_DIR}/${diagnosticLogFileName("web", new Date(this.now()))}`
  }

  private readStoredPreference(): boolean {
    try {
      return this.storage?.getItem(DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY) === "true"
    } catch {
      return false
    }
  }

  private writeStoredPreference(value: boolean): void {
    try {
      if (value) {
        this.storage?.setItem(DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY, "true")
      } else {
        this.storage?.removeItem(DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY)
      }
    } catch {
      // A blocked localStorage must not break the toggle.
    }
  }

  private async activate(): Promise<void> {
    if (this.isDemo()) {
      this.applyUnavailable("演示模式不会写入真实数据目录。")
      return
    }
    if (this.surface === "server-http") {
      this.mode = "remote"
      this.reason = null
      this.available = true
      this.unavailableReason = null
      this.flushPendingActivation()
      this.notify()
      return
    }
    await this.refreshAvailability()
    if (!this.handle) {
      this.mode = "degraded"
      this.reason = this.unavailableReason ?? "数据目录不可用。"
      this.notify()
      return
    }
    const permission =
      typeof this.handle.queryPermission === "function"
        ? await this.handle.queryPermission({ mode: "readwrite" }).catch(() => "denied" as const)
        : "granted"
    if (permission !== "granted") {
      const granted =
        typeof this.handle.requestPermission === "function"
          ? await this.handle
              .requestPermission({ mode: "readwrite" })
              .catch(() => "denied" as const)
          : "denied"
      if (granted !== "granted") {
        this.mode = "degraded"
        this.reason = "数据目录读写授权被拒绝。"
        this.notify()
        return
      }
    }
    this.mode = "file"
    this.reason = null
    this.flushPendingActivation()
    this.notify()
  }

  private applyUnavailable(reason: string): void {
    this.available = false
    this.unavailableReason = reason
    if (this.enabled) {
      this.mode = "degraded"
      this.reason = reason
    } else {
      this.mode = "off"
      this.reason = null
      this.pendingActivation = []
    }
    this.notify()
  }

  private flushPendingActivation(): void {
    if (this.mode !== "remote" && this.mode !== "file") {
      return
    }
    const pending = this.pendingActivation.splice(0)
    for (const event of pending) {
      this.enqueue(event)
    }
  }

  private armTimer(): void {
    if (this.timer !== null || this.closed) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, this.flushDelayMs)
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private async writeRemote(batch: readonly DiagnosticEvent[]): Promise<void> {
    if (!this.fetchImpl) {
      throw new Error("HTTP diagnostics sink is unavailable.")
    }
    const response = await this.fetchImpl("/api/diagnostics/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: batch.map(sanitizeDiagnosticEvent) }),
    })
    if (!response.ok) {
      throw new Error(`DEVD diagnostics rejected the batch (HTTP ${response.status}).`)
    }
  }

  private async writeFile(batch: readonly DiagnosticEvent[]): Promise<void> {
    const handle = this.handle
    if (!handle) {
      throw new Error("Data directory is not attached.")
    }
    const logs = await handle.getDirectoryHandle(DIAGNOSTICS_LOG_DIR, { create: true })
    const now = new Date(this.now())
    const stamp = diagnosticLogDateStamp(now)
    const payload = `${batch.map((event) => JSON.stringify(sanitizeDiagnosticEvent(event))).join("\n")}\n`
    const bytes = new TextEncoder().encode(payload)
    const fileHandle = await this.selectFileHandle(logs, now, bytes.byteLength)
    const file = await fileHandle.getFile()
    const writable = await fileHandle.createWritable({ keepExistingData: true })
    try {
      await writable.seek(file.size)
      await writable.write(bytes)
    } finally {
      await writable.close()
    }
    await this.pruneOldFiles(logs, stamp)
  }

  private async selectFileHandle(
    logs: FileSystemDirectoryHandle,
    date: Date,
    incomingBytes: number
  ): Promise<FileSystemFileHandle> {
    let oldestName: string | null = null
    let oldestTime = Number.POSITIVE_INFINITY
    const fullSegments: Array<{ name: string; file: File }> = []
    for (let segment = 0; segment < MAX_BROWSER_SEGMENTS_PER_DAY; segment += 1) {
      const name = diagnosticLogFileName("web", date, segment)
      const existing = await logs.getFileHandle(name).catch(() => null)
      if (!existing) {
        return await logs.getFileHandle(name, { create: true })
      }
      const file = await existing.getFile()
      if (file.size === 0 || file.size + incomingBytes <= this.segmentBytes) {
        return existing
      }
      fullSegments.push({ name, file })
    }
    for (const segment of fullSegments) {
      const startTime = await readSegmentStartTimestamp(segment.file)
      const time = startTime ?? segment.file.lastModified
      if (time < oldestTime) {
        oldestTime = time
        oldestName = segment.name
      }
    }
    if (oldestName === null) {
      throw new Error("Diagnostics log segment rotation failed.")
    }
    await logs.removeEntry(oldestName).catch(() => undefined)
    return await logs.getFileHandle(oldestName, { create: true })
  }

  private async pruneOldFiles(logs: FileSystemDirectoryHandle, today: string): Promise<void> {
    const cutoff = new Date(
      Date.UTC(
        Number(today.slice(0, 4)),
        Number(today.slice(4, 6)) - 1,
        Number(today.slice(6, 8))
      ) -
        (DIAGNOSTIC_LOG_RETENTION_DAYS - 1) * 86_400_000
    )
    const cutoffStamp = diagnosticLogDateStamp(cutoff)
    for await (const entry of logs.values()) {
      if (entry.kind !== "file") {
        continue
      }
      const descriptor = parseDiagnosticLogFileName(entry.name)
      if (descriptor?.source !== "web" || descriptor.dateStamp >= cutoffStamp) {
        continue
      }
      await logs.removeEntry(entry.name).catch(() => undefined)
    }
  }

  private degrade(error: unknown): void {
    if (this.mode === "degraded") {
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    this.mode = "degraded"
    this.reason = sanitizeDiagnosticText(message) || "写入数据目录失败。"
    this.buffer = []
    this.clearTimer()
    this.notify()
    if (!this.degradedNotified) {
      this.degradedNotified = true
      this.onDegraded?.(this.reason)
    }
  }

  private notify(): void {
    this.statusCache = null
    this.onChange?.()
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // A broken subscriber must not break diagnostics.
      }
    }
  }
}

async function readSegmentStartTimestamp(file: File): Promise<number | null> {
  const content = await file
    .slice(0, 1024)
    .text()
    .catch(() => "")
  const firstLine = content.split("\n").find((line) => line.trim().length > 0)
  if (!firstLine) return null
  try {
    const parsed = JSON.parse(firstLine.trim()) as { timestamp?: unknown }
    if (typeof parsed.timestamp !== "string") return null
    const timestamp = Date.parse(parsed.timestamp)
    return Number.isFinite(timestamp) ? timestamp : null
  } catch {
    return null
  }
}
