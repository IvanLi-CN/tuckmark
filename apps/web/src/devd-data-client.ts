import {
  logApiRequest,
  readEchoedDiagnosticRequestId,
  sanitizeApiPath,
  withDiagnosticRequestId,
} from "./logging/helpers.js"
import { diagnostics } from "./logging/index.js"
import { DIAGNOSTIC_CODES } from "./logging/types.js"
import {
  createDefaultRuntimeAppSettings,
  normalizeRuntimeAppSettings,
} from "./runtime-app-settings.js"
import { isDemoRuntimeMode } from "./runtime-data-mode.js"
import type {
  RuntimeStore,
  RuntimeStoreAppSettings,
  RuntimeStoreSaveTemplateArgs,
  RuntimeStoreSaveWorkingCopyArgs,
  RuntimeStoreSnapshot,
} from "./runtime-store-contract.js"
import type {
  CanvasDraftSource,
  CanvasWorkingCopyIndexEntry,
  UserTemplateHistory,
  UserTemplateSummary,
  UserTemplateVersionSnapshot,
} from "./types.js"

declare const __TUCKMARK_WEB_SURFACE__: "server-http" | "browser-static"

type RevisionResponse<T> = { revision: number; data: T }
type SettingsUpdater =
  | Partial<Omit<RuntimeStoreAppSettings, "version" | "updatedAt">>
  | ((
      current: RuntimeStoreAppSettings
    ) => Partial<Omit<RuntimeStoreAppSettings, "version" | "updatedAt">>)

type PendingAutosave = {
  args: RuntimeStoreSaveWorkingCopyArgs
  inFlight: boolean
  timer: ReturnType<typeof setTimeout> | null
  waiters: Array<{
    resolve: (value: CanvasWorkingCopyIndexEntry) => void
    reject: (error: unknown) => void
  }>
}

type DevdFailureBody = {
  readonly code?: string
  readonly actualRevision?: number
  readonly error?: string
}

function readDevdFailureBody(value: unknown): DevdFailureBody {
  if (typeof value !== "object" || value === null) {
    return {}
  }
  const failure: { code?: string; actualRevision?: number; error?: string } = {}
  if ("code" in value && typeof value.code === "string") {
    failure.code = value.code
  }
  if ("actualRevision" in value && typeof value.actualRevision === "number") {
    failure.actualRevision = value.actualRevision
  }
  if ("error" in value && typeof value.error === "string") {
    failure.error = value.error
  }
  return failure
}

const AUTOSAVE_COALESCE_MS = 150

export class DevdDataConflictError extends Error {
  readonly code = "revision_conflict"

  constructor(
    readonly actualRevision: number,
    message: string
  ) {
    super(message)
  }
}

/**
 * Demo runtime outranks the surface: a demo session on the `server-http` surface
 * must never reach DEVD, `/api/**`, or the real data directory.
 */
export function isServerHttpDataSurface(): boolean {
  if (isDemoRuntimeMode()) {
    return false
  }
  const configured = (import.meta.env as Record<string, string | undefined>).TUCKMARK_WEB_SURFACE
  if ((import.meta.env as Record<string, string | undefined>).MODE === "test") {
    return configured === "server-http"
  }
  if (configured === "server-http" || configured === "browser-static")
    return configured === "server-http"
  return (
    typeof __TUCKMARK_WEB_SURFACE__ !== "undefined" && __TUCKMARK_WEB_SURFACE__ === "server-http"
  )
}

export class DevdDataClient {
  private revision: number | null = null
  private snapshotRequest: Promise<RevisionResponse<RuntimeStoreSnapshot>> | null = null
  private supersededSnapshotRequest: Promise<RevisionResponse<RuntimeStoreSnapshot>> | null = null
  private readonly snapshotReplacements = new Map<
    Promise<RevisionResponse<RuntimeStoreSnapshot>>,
    Promise<RevisionResponse<RuntimeStoreSnapshot>>
  >()
  private minimumSnapshotRevision = 0
  private mutationQueue: Promise<void> = Promise.resolve()
  private readonly pendingAutosaves = new Map<string, PendingAutosave>()

  private acceptRevision(revision: number): void {
    if (this.revision !== null && revision < this.revision) {
      throw new DevdDataConflictError(
        this.revision,
        "DEVD data changed while this response was loading. Refresh and retry your edit."
      )
    }
    this.revision = revision
  }

  private rememberRevision(revision: number): void {
    this.revision = Math.max(this.revision ?? revision, revision)
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const traceId = diagnostics.createTraceId("devd")
    const startedAt = Date.now()
    const requestPath = sanitizeApiPath(`/api/data${path}`)
    let status: number | null = null
    let ok = false
    let requestId: string | null = null
    try {
      const response = await fetch(`/api/data${path}`, withDiagnosticRequestId(init, traceId))
      requestId = readEchoedDiagnosticRequestId(response)
      status = response.status
      ok = response.ok
      const body: unknown = await response.json()
      if (!response.ok) {
        const failure = readDevdFailureBody(body)
        if (response.status === 409 && failure.code === "revision_conflict") {
          const actualRevision = failure.actualRevision ?? this.revision ?? 0
          this.rememberRevision(actualRevision)
          diagnostics.warn("store", DIAGNOSTIC_CODES.storeRevisionConflict, {
            message: "DEVD 数据修订冲突。",
            traceId,
            data: {
              source: "devd-data",
              path: requestPath,
              method: init?.method ?? "GET",
            },
          })
          throw new DevdDataConflictError(actualRevision, failure.error ?? "DEVD 数据修订冲突。")
        }
        throw new Error(failure.error ?? `DEVD data request failed (${response.status}).`)
      }
      // The DEVD contract owns this shape; callers read it through typed APIs.
      return body as T
    } finally {
      logApiRequest(diagnostics, {
        client: "devd-data",
        method: init?.method ?? "GET",
        path: requestPath,
        status,
        ok,
        durationMs: Date.now() - startedAt,
        traceId,
        requestId,
      })
    }
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationQueue
    let release: () => void = () => undefined
    this.mutationQueue = new Promise<void>((resolve) => {
      release = resolve
    })
    return previous.then(operation).finally(release)
  }

  private async sendRuntimeCommand<T>(command: string, args: unknown): Promise<T> {
    const expectedRevision = this.revision ?? (await this.status()).revision
    const response = await this.request<RevisionResponse<T>>(`/runtime/${command}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision, args }),
    })
    this.acceptRevision(response.revision)
    return response.data
  }

  async status() {
    const status = await this.request<{
      configured: boolean
      health: "healthy" | "error"
      directoryName: string
      revision: number
      counts: {
        templates: number
        versions: number
        workingCopies: number
        materials: number
        adjustments: number
        demands?: number
      }
    }>("/status")
    this.acceptRevision(status.revision)
    return status
  }

  private async snapshotResponse(): Promise<RevisionResponse<RuntimeStoreSnapshot>> {
    if (this.snapshotRequest) return await this.snapshotRequest

    let request: Promise<RevisionResponse<RuntimeStoreSnapshot>>
    request = this.request<RevisionResponse<RuntimeStoreSnapshot>>("/runtime/snapshot").then(
      async (response) => {
        if (response.revision < this.minimumSnapshotRevision) {
          const replacement = this.snapshotReplacements.get(request)
          if (replacement) {
            const replacementResponse = await replacement
            if (replacementResponse.revision >= this.minimumSnapshotRevision) {
              return replacementResponse
            }
          }
          if (this.snapshotRequest === request) this.snapshotRequest = null
          return await this.snapshotResponse()
        }
        return response
      }
    )
    this.snapshotRequest = request
    for (const superseded of this.snapshotReplacements.keys()) {
      this.snapshotReplacements.set(superseded, request)
    }
    if (this.supersededSnapshotRequest) {
      this.snapshotReplacements.set(this.supersededSnapshotRequest, request)
      this.supersededSnapshotRequest = null
    }
    try {
      return await request
    } finally {
      this.snapshotReplacements.delete(request)
      if (this.supersededSnapshotRequest === request) this.supersededSnapshotRequest = null
      if (this.snapshotRequest === request) this.snapshotRequest = null
    }
  }

  async snapshot(): Promise<RuntimeStoreSnapshot> {
    const response = await this.snapshotResponse()
    this.acceptRevision(response.revision)
    return response.data
  }

  async runtimeCommand<T>(command: string, args: unknown): Promise<T> {
    return this.enqueueMutation(() => this.sendRuntimeCommand<T>(command, args))
  }

  async updateSettings(updater: SettingsUpdater): Promise<RuntimeStoreAppSettings> {
    return this.enqueueMutation(async () => {
      const snapshot = await this.snapshot()
      const current = normalizeRuntimeAppSettings(
        snapshot.settings ?? createDefaultRuntimeAppSettings()
      )
      const patch = typeof updater === "function" ? updater(current) : updater
      return await this.sendRuntimeCommand<RuntimeStoreAppSettings>("save-settings", { patch })
    })
  }

  saveAutosave(args: RuntimeStoreSaveWorkingCopyArgs): Promise<CanvasWorkingCopyIndexEntry> {
    const key = sourceKey(args.source)
    let pending = this.pendingAutosaves.get(key)
    if (!pending) {
      pending = { args, inFlight: false, timer: null, waiters: [] }
      this.pendingAutosaves.set(key, pending)
      this.scheduleAutosave(key, pending)
    } else {
      pending.args = args
    }
    return new Promise<CanvasWorkingCopyIndexEntry>((resolve, reject) => {
      pending?.waiters.push({ resolve, reject })
    })
  }

  private scheduleAutosave(key: string, pending: PendingAutosave): void {
    if (pending.inFlight || pending.timer) return
    pending.timer = setTimeout(() => {
      pending.timer = null
      void this.flushAutosave(key, pending)
    }, AUTOSAVE_COALESCE_MS)
  }

  private async flushAutosave(key: string, pending: PendingAutosave): Promise<void> {
    if (this.pendingAutosaves.get(key) !== pending || pending.inFlight) return
    const args = pending.args
    pending.inFlight = true
    try {
      const result = await this.runtimeCommand<CanvasWorkingCopyIndexEntry>("save-autosave", args)
      pending.inFlight = false
      if (pending.args !== args) {
        this.scheduleAutosave(key, pending)
        return
      }
      this.pendingAutosaves.delete(key)
      for (const { resolve } of pending.waiters.splice(0)) resolve(result)
    } catch (error) {
      pending.inFlight = false
      if (error instanceof DevdDataConflictError) {
        // request() retained the authoritative revision, so the same draft can
        // be safely retried without dropping its coalesced callers.
        this.scheduleAutosave(key, pending)
        return
      }
      this.pendingAutosaves.delete(key)
      for (const { reject } of pending.waiters.splice(0)) reject(error)
    }
  }

  async listMaterials(query = "", includeArchived = false) {
    const params = new URLSearchParams({ query, includeArchived: String(includeArchived) })
    const response = await this.request<RevisionResponse<any[]>>(`/inventory/materials?${params}`)
    this.acceptRevision(response.revision)
    return response.data
  }

  async listAdjustments(materialId?: string) {
    const params = new URLSearchParams()
    if (materialId) params.set("materialId", materialId)
    const response = await this.request<RevisionResponse<any[]>>(`/inventory/adjustments?${params}`)
    this.acceptRevision(response.revision)
    return response.data
  }

  async listDemands() {
    const response = await this.request<RevisionResponse<any[]>>("/inventory/demands")
    this.acceptRevision(response.revision)
    return response.data
  }

  async inventoryCommand<T>(command: string, args: unknown): Promise<T> {
    return this.enqueueMutation(async () => {
      const expectedRevision = this.revision ?? (await this.status()).revision
      const response = await this.request<RevisionResponse<T>>(`/inventory/${command}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision, args }),
      })
      this.acceptRevision(response.revision)
      return response.data
    })
  }

  async exportArchive() {
    const response = await this.request<RevisionResponse<any>>("/archive")
    this.acceptRevision(response.revision)
    return response.data
  }

  async inspectArchive(archive: unknown) {
    const response = await this.request<{
      data: { archiveHash: string; summary: Record<string, number>; conflicts: string[] }
    }>("/archive/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(archive),
    })
    return response.data
  }

  async importArchive(archive: unknown, archiveHash: string, mode: "merge" | "replace") {
    return this.enqueueMutation(async () => {
      const expectedRevision = this.revision ?? (await this.status()).revision
      const response = await this.request<RevisionResponse<unknown>>("/archive/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision, archiveHash, mode, archive }),
      })
      this.acceptRevision(response.revision)
      return response.data
    })
  }

  async createBackup() {
    return this.enqueueMutation(async () => {
      const expectedRevision = this.revision ?? (await this.status()).revision
      const response = await this.request<RevisionResponse<{ name: string }>>("/backups", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision }),
      })
      this.acceptRevision(response.revision)
      return response.data
    })
  }

  invalidate(revision: number): void {
    this.minimumSnapshotRevision = Math.max(this.minimumSnapshotRevision, revision)
    if (this.snapshotRequest) this.supersededSnapshotRequest = this.snapshotRequest
    this.snapshotRequest = null
  }
}

export const devdDataClient = new DevdDataClient()

export function subscribeDevdDataEvents(args: {
  onEvent: (event: { revision: number; domains: string[]; reason: string }) => void
  onConnectionChange?: (state: "connected" | "reconnecting") => void
}): () => void {
  if (typeof EventSource === "undefined") return () => undefined
  const source = new EventSource("/api/data/events")
  source.addEventListener("open", () => {
    args.onConnectionChange?.("connected")
    void devdDataClient
      .status()
      .then((status) => {
        const event = {
          revision: status.revision,
          domains: ["templates", "inventory", "settings", "archive"],
          reason: "sse-reconnected",
        }
        window.dispatchEvent(new CustomEvent("tuckmark:devd-data-revision", { detail: event }))
        args.onEvent(event)
      })
      .catch(() => args.onConnectionChange?.("reconnecting"))
  })
  source.addEventListener("error", () => args.onConnectionChange?.("reconnecting"))
  source.addEventListener("data-revision", (raw) => {
    const event = JSON.parse((raw as MessageEvent<string>).data) as {
      revision: number
      domains: string[]
      reason: string
    }
    devdDataClient.invalidate(event.revision)
    window.dispatchEvent(new CustomEvent("tuckmark:devd-data-revision", { detail: event }))
    args.onEvent(event)
  })
  return () => source.close()
}

function sourceKey(source: CanvasDraftSource): string {
  if (source.kind === "user-template") return `user:${source.templateId}`
  if (source.kind === "preset-template") return `preset:${source.presetId}`
  return `scratch:${source.presetId}`
}

function summary(
  snapshot: RuntimeStoreSnapshot,
  record: RuntimeStoreSnapshot["templates"][number]
): UserTemplateSummary {
  const working = snapshot.workingCopies.find(
    (item) => item.sourceKey === sourceKey({ kind: "user-template", templateId: record.id })
  )
  const version = snapshot.versions.find((item) => item.id === record.currentVersionId)
  const document = working?.draft ?? version?.document ?? null
  return { ...record, fields: document?.fields ?? [], document }
}

export class HttpRuntimeStore implements RuntimeStore {
  async listTemplates() {
    const snapshot = await devdDataClient.snapshot()
    return snapshot.templates
      .filter((item) => !item.archivedAt)
      .map((item) => summary(snapshot, item))
  }

  async listArchivedTemplates() {
    const snapshot = await devdDataClient.snapshot()
    return snapshot.templates
      .filter((item) => Boolean(item.archivedAt))
      .map((item) => summary(snapshot, item))
  }

  async readTemplate(templateId: string) {
    const snapshot = await devdDataClient.snapshot()
    const record = snapshot.templates.find((item) => item.id === templateId)
    return record ? summary(snapshot, record) : null
  }

  async readHistory(templateId: string): Promise<UserTemplateHistory | null> {
    const snapshot = await devdDataClient.snapshot()
    const record = snapshot.templates.find((item) => item.id === templateId)
    if (!record) return null
    const versions = snapshot.versions
      .filter((item) => item.templateId === templateId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    return {
      template: summary(snapshot, record),
      saved: versions.filter((item) => item.kind === "saved"),
      autosaves: versions.filter((item) => item.kind === "autosave"),
    }
  }

  async readVersion(versionId: string): Promise<UserTemplateVersionSnapshot | null> {
    return (await devdDataClient.snapshot()).versions.find((item) => item.id === versionId) ?? null
  }

  async saveTemplate(args: RuntimeStoreSaveTemplateArgs) {
    return await devdDataClient.runtimeCommand<{
      template: UserTemplateSummary
      version: UserTemplateVersionSnapshot
      workingCopy: CanvasWorkingCopyIndexEntry
    }>("save-template", args)
  }

  async renameTemplate(templateId: string, name: string) {
    return await devdDataClient.runtimeCommand<UserTemplateSummary>("rename-template", {
      templateId,
      name,
    })
  }
  async archiveTemplate(templateId: string) {
    return await devdDataClient.runtimeCommand<UserTemplateSummary>("archive-template", {
      templateId,
    })
  }
  async restoreTemplate(templateId: string) {
    return await devdDataClient.runtimeCommand<UserTemplateSummary>("restore-template", {
      templateId,
    })
  }
  async purgeTemplate(templateId: string) {
    await devdDataClient.runtimeCommand("purge-template", { templateId })
  }
  async saveAutosave(args: RuntimeStoreSaveWorkingCopyArgs) {
    return await devdDataClient.saveAutosave(args)
  }
  async replaceWorkingCopy(args: RuntimeStoreSaveWorkingCopyArgs) {
    return await devdDataClient.runtimeCommand<CanvasWorkingCopyIndexEntry>(
      "replace-working-copy",
      args
    )
  }
  async loadWorkingCopy(source: CanvasDraftSource) {
    return (
      (await devdDataClient.snapshot()).workingCopies.find(
        (item) => item.sourceKey === sourceKey(source)
      ) ?? null
    )
  }
  async clearWorkingCopy(source: CanvasDraftSource) {
    await devdDataClient.runtimeCommand("clear-working-copy", { source })
  }
  async clearTemplateAutosaves(templateId: string) {
    await devdDataClient.runtimeCommand("clear-template-autosaves", { templateId })
  }
  async loadAppSettings(): Promise<RuntimeStoreAppSettings> {
    const settings = (await devdDataClient.snapshot()).settings
    return normalizeRuntimeAppSettings(settings ?? createDefaultRuntimeAppSettings())
  }
  async saveAppSettings(
    updater:
      | Partial<Omit<RuntimeStoreAppSettings, "version" | "updatedAt">>
      | ((
          current: RuntimeStoreAppSettings
        ) => Partial<Omit<RuntimeStoreAppSettings, "version" | "updatedAt">>)
  ) {
    return await devdDataClient.updateSettings(updater)
  }
  async exportSnapshot() {
    return await devdDataClient.snapshot()
  }
  async replaceSnapshot(snapshot: RuntimeStoreSnapshot) {
    await devdDataClient.runtimeCommand("replace-snapshot", { snapshot })
  }
  async isEmpty() {
    const snapshot = await devdDataClient.snapshot()
    return (
      snapshot.templates.length === 0 &&
      snapshot.versions.length === 0 &&
      snapshot.workingCopies.length === 0
    )
  }
  async resetForTest() {
    await this.replaceSnapshot({
      schema: "tuckmark.runtime-export.v1",
      exportedAt: new Date().toISOString(),
      snapshotUpdatedAt: null,
      settings: createDefaultRuntimeAppSettings(),
      templates: [],
      versions: [],
      workingCopies: [],
    })
  }
}
