import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import { createServer as createHttpServer, type Server as HttpServer } from "node:http"
import { createConnection, type Socket as TcpSocket } from "node:net"
import path from "node:path"
import {
  type ArtifactPackets,
  assertServerSidePrintRuntimeReady,
  type BatchPreviewRequest,
  type CanvasDraftRecord,
  compileCanvasDraftToDirectCanvas,
  DIAGNOSTIC_CODES,
  DIAGNOSTIC_LOG_RETENTION_DAYS,
  DIAGNOSTIC_LOG_SEGMENT_BYTES,
  DIAGNOSTIC_REQUEST_ID_HEADER,
  DIAGNOSTICS_BATCH_MAX_BYTES,
  DIAGNOSTICS_BATCH_MAX_EVENTS,
  DIAGNOSTICS_EVENTS_DEFAULT_LIMIT,
  DIAGNOSTICS_EVENTS_MAX_LIMIT,
  DIAGNOSTICS_LOG_DIR,
  type DirectCanvasPreviewRequest,
  directCanvasSchema,
  isDiagnosticScope,
  MAX_PRINT_WIDTH_DOTS,
  type PreviewRequest,
  type PrintBatchRequest,
  type PrintByArtifactRequest,
  type PrintByTemplateRequest,
  type PrintCanvasRequest,
  parseSyncState,
  type RecentPrintRecord,
  type SafeTextLabelInput,
  type SyncState,
  safeTextLabelSchema,
  sanitizeDiagnosticRequestId,
  syncRecordSchema,
  syncStateSchema,
  type TemplateUsageRecord,
  TuckmarkService,
} from "@tuckmark/core"
import {
  agentImportItemSchema,
  agentImportProposalSchema,
  agentImportTemplateSchema,
  buildInventoryTemplateInput,
} from "@tuckmark/inventory"
import { isIpcSocket, listenIpc, resolveIpcEndpoint, resolveRequiredInstance } from "@tuckmark/ipc"
import cors from "cors"
import express from "express"
import { z } from "zod"
import { AgentImportService } from "./agent-import-service.js"
import { DevdConfigService } from "./devd-config.js"
import {
  DevdDataConflictError,
  DevdDataNotFoundError,
  DevdDataService,
  DevdDataUnavailableError,
} from "./devd-data-service.js"
import { DevdDiagnosticsService } from "./diagnostics.js"
import {
  EMBEDDED_WEB_CONTROL_PATHS,
  resolveEmbeddedWebAssets,
  serveEmbeddedWebAsset,
  serveEmbeddedWebIndex,
} from "./embedded-web.js"

export interface ServerService {
  listTemplates(): Promise<Awaited<ReturnType<TuckmarkService["listTemplates"]>>>
  listPrinters(): Promise<Awaited<ReturnType<TuckmarkService["listPrinters"]>>>
  probePrinter(
    printerId: string,
    printerName?: string
  ): Promise<Awaited<ReturnType<TuckmarkService["probePrinter"]>>>
  listArtifacts(): Promise<Awaited<ReturnType<TuckmarkService["listArtifacts"]>>>
  getArtifact(artifactId: string): Promise<Awaited<ReturnType<TuckmarkService["getArtifact"]>>>
  getArtifactPackets(artifactId: string): Promise<ArtifactPackets>
  getSyncState(): Promise<SyncState>
  mergeSyncState(next: SyncState): Promise<SyncState>
  upsertTemplateUsageRecord(record: TemplateUsageRecord): Promise<SyncState>
  upsertRecentPrintRecord(record: RecentPrintRecord): Promise<SyncState>
  upsertCanvasDraftRecord(record: CanvasDraftRecord): Promise<SyncState>
  previewTemplate(
    request: PreviewRequest
  ): Promise<Awaited<ReturnType<TuckmarkService["previewTemplate"]>>>
  previewCanvas(
    request: DirectCanvasPreviewRequest
  ): Promise<Awaited<ReturnType<TuckmarkService["previewCanvas"]>>>
  previewBatch(
    request: BatchPreviewRequest
  ): Promise<Awaited<ReturnType<TuckmarkService["previewBatch"]>>>
  previewSafeTextLabel(
    request: SafeTextLabelInput
  ): Promise<Awaited<ReturnType<TuckmarkService["previewSafeTextLabel"]>>>
  printByArtifact(
    request: PrintByArtifactRequest
  ): Promise<Awaited<ReturnType<TuckmarkService["printByArtifact"]>>>
  printBatch(
    request: PrintBatchRequest
  ): Promise<Awaited<ReturnType<TuckmarkService["printBatch"]>>>
  printByTemplate(
    request: PrintByTemplateRequest
  ): Promise<Awaited<ReturnType<TuckmarkService["printByTemplate"]>>>
  printCanvas(
    request: PrintCanvasRequest
  ): Promise<Awaited<ReturnType<TuckmarkService["printCanvas"]>>>
  printSafeTextLabel(
    printerId: string,
    request: SafeTextLabelInput,
    printerName?: string
  ): Promise<Awaited<ReturnType<TuckmarkService["printSafeTextLabel"]>>>
}

type BunPipeSocket = {
  data?: TcpSocket
  write: (data: Uint8Array | string) => unknown
  end: () => void
  terminate: () => void
}

type BunIpcServer = {
  stop: (closeActiveConnections?: boolean) => void | Promise<void>
}

type BunRuntime = {
  listen: (options: {
    unix: string
    socket: {
      open: (socket: BunPipeSocket) => void
      data: (socket: BunPipeSocket, data: Uint8Array | ArrayBuffer | string) => void
      close: (socket: BunPipeSocket) => void
      error: (socket: BunPipeSocket, error: unknown) => void
    }
  }) => BunIpcServer
}

function resolveBunRuntime(): BunRuntime | undefined {
  if (process.platform !== "win32") return undefined
  const runtime = globalThis as typeof globalThis & { Bun?: BunRuntime }
  return typeof runtime.Bun?.listen === "function" ? runtime.Bun : undefined
}

const previewOptionsSchema = z.object({
  printerDpi: z.number().int().positive().optional(),
  printWidthDots: z.number().int().positive().max(MAX_PRINT_WIDTH_DOTS).optional(),
  threshold: z.number().int().min(0).max(255).optional(),
  xOffsetDots: z.number().int().optional(),
  paperType: z.enum(["continuous", "gap"]).optional(),
  previewScale: z.number().int().min(1).max(16).optional(),
})

const previewTemplateSchema = z.object({
  templateId: z.string(),
  input: z.record(z.string(), z.string()),
  renderOptions: previewOptionsSchema.optional(),
})

const previewCanvasSchema = z.object({
  canvas: directCanvasSchema,
  renderOptions: previewOptionsSchema.optional(),
})

const batchPreviewSchema = z.object({
  templateId: z.string(),
  csvText: z.string().min(1),
  renderOptions: previewOptionsSchema.optional(),
})

const printByArtifactSchema = z.object({
  printerId: z.string(),
  printerName: z.string().min(1).optional(),
  artifactId: z.string(),
})

const probePrinterSchema = z.object({
  printerId: z.string(),
  printerName: z.string().min(1).optional(),
})

const printBatchSchema = z.object({
  printerId: z.string(),
  printerName: z.string().min(1).optional(),
  artifactIds: z.array(z.string()).min(1),
})

const printByTemplateSchema = z.object({
  printerId: z.string(),
  printerName: z.string().min(1).optional(),
  templateId: z.string(),
  input: z.record(z.string(), z.string()),
  renderOptions: previewOptionsSchema.optional(),
})

const printCanvasSchema = z.object({
  printerId: z.string(),
  printerName: z.string().min(1).optional(),
  canvas: directCanvasSchema,
  renderOptions: previewOptionsSchema.optional(),
})

const printSafeTextLabelSchema = z.object({
  printerId: z.string(),
  printerName: z.string().min(1).optional(),
  text: z.string().min(1),
  title: z.string().optional(),
  renderOptions: previewOptionsSchema.optional(),
})

const inventoryPrintBindingSchema = z.object({
  expectedRevision: z.number().int().min(0),
  args: z.object({
    materialId: z.string().min(1),
    bindingId: z.string().min(1),
    printerId: z.string().min(1),
    printerName: z.string().min(1).optional(),
    quantity: z.number().int().positive().optional(),
    renderOptions: previewOptionsSchema.optional(),
  }),
})

const syncStateRequestSchema = syncStateSchema
const templateUsageRecordRequestSchema = syncRecordSchema.refine(
  (value) => value.kind === "template_usage",
  "Expected template_usage record"
)
const recentPrintRecordRequestSchema = syncRecordSchema.refine(
  (value) => value.kind === "recent_print",
  "Expected recent_print record"
)
const canvasDraftRecordRequestSchema = syncRecordSchema.refine(
  (value) => value.kind === "canvas_draft",
  "Expected canvas_draft record"
)

const createAgentImportSessionSchema = z.object({
  sessionId: z.string().min(24).max(200),
  secret: z.string().min(32).max(1000),
  proposal: agentImportProposalSchema,
})

const updateAgentImportItemSchema = z.object({
  expectedRevision: z.number().int().min(0),
  item: agentImportItemSchema,
})

const requestAgentImportTemplateSchema = z
  .object({
    expectedRevision: z.number().int().min(0),
    template: agentImportTemplateSchema,
  })
  .strict()

const fulfillAgentImportTemplateSchema = z.object({
  expectedRevision: z.number().int().min(0),
  input: z.record(z.string(), z.string()),
})

const diagnosticsEventSchema = z
  .object({
    id: z.string().min(1).max(120),
    timestamp: z.string().min(1).max(64),
    level: z.enum(["debug", "info", "warn", "error"]),
    scope: z.string().refine(isDiagnosticScope, "Unknown diagnostic scope."),
    code: z.string().min(1).max(120),
    message: z.string().max(4_000).nullish(),
    traceId: z.string().max(120).nullish(),
    data: z
      .record(z.string(), z.union([z.string().max(2_000), z.number(), z.boolean(), z.null()]))
      .optional(),
  })
  .strict()

const diagnosticsBatchSchema = z
  .object({ events: z.array(diagnosticsEventSchema).max(DIAGNOSTICS_BATCH_MAX_EVENTS) })
  .strict()

function parseDiagnosticsLimit(value: unknown): number | null {
  if (value === undefined) {
    return DIAGNOSTICS_EVENTS_DEFAULT_LIMIT
  }
  if (typeof value !== "string" || !/^\d+$/u.test(value)) {
    return null
  }
  const limit = Number.parseInt(value, 10)
  return limit >= 1 && limit <= DIAGNOSTICS_EVENTS_MAX_LIMIT ? limit : null
}

type DiagnosticsLocals = {
  diagnosticsService?: DevdDiagnosticsService | null
  diagnosticRequestId?: string
}

function resolveDataDirectoryStage(pathname: string): string {
  if (pathname.includes("/archive/import")) return "archive-import"
  if (pathname.includes("/archive")) return "archive-export"
  if (pathname.includes("/backups")) return "backup"
  if (pathname.includes("/runtime") || pathname.includes("/inventory")) return "sync"
  return "status"
}

/**
 * Record a handler failure as sanitized metadata only: name, code, message and
 * the request path. Request/response bodies and headers never enter here.
 */
function recordHandlerFailure(
  res: express.Response,
  error: unknown,
  scope: "api" | "data-dir",
  level: "warn" | "error"
): void {
  const locals = res.locals as DiagnosticsLocals
  const service = locals.diagnosticsService ?? null
  if (!service || error instanceof z.ZodError) {
    return
  }
  const pathname = res.req?.path ?? ""
  service.recordFailure({
    scope,
    code: scope === "data-dir" ? DIAGNOSTIC_CODES.dataDirectoryError : DIAGNOSTIC_CODES.serverError,
    level,
    error,
    requestId: locals.diagnosticRequestId ?? null,
    message: scope === "data-dir" ? "数据目录操作失败。" : "服务请求处理失败。",
    data: {
      method: res.req?.method ?? "",
      path: pathname,
      ...(locals.diagnosticRequestId === undefined
        ? {}
        : { requestId: locals.diagnosticRequestId }),
      ...(scope === "data-dir" ? { stage: resolveDataDirectoryStage(pathname) } : {}),
    },
  })
}

function sendError(res: express.Response, error: unknown): void {
  const message = error instanceof Error ? error.message : "Unknown error"
  recordHandlerFailure(res, error, "api", "warn")
  res.status(400).json({ status: "error", error: message })
}

export type CreateAppOptions = {
  agentImportService?: AgentImportService | null
  clientAddress?: (request: express.Request) => string | undefined
  devdConfigService?: DevdConfigService | null
  devdDataService?: DevdDataService | null
  diagnosticsService?: DevdDiagnosticsService | null
}

function requireDevdDataService(service: DevdDataService | null): DevdDataService {
  if (!service) {
    throw new DevdDataUnavailableError(
      "DEVD data access requires TUCKMARK_DATA_DIR in server-http mode."
    )
  }
  return service
}

const DEMAND_MUTATION_COMMANDS = new Set([
  "save-demand",
  "delete-demand",
  "activate-demand",
  "adjust-reservation",
  "complete-demand",
  "cancel-demand",
])

const SAFE_ADJUSTMENT_ERROR_MESSAGES = new Set([
  "只有出库可以关联需求行。",
  "关联出库必须同时指定需求单和需求行。",
  "关联出库的需求单不存在或未加载。",
  "只有进行中的需求单可以关联出库。",
  "需求行绑定的物料与出库物料不一致。",
  "出库数量不能超过需求行剩余需求。",
  "已归档物料不能调整库存，请先恢复。",
])

function isSafeAdjustmentError(error: unknown): boolean {
  return error instanceof Error && SAFE_ADJUSTMENT_ERROR_MESSAGES.has(error.message)
}

function sendDataError(
  res: express.Response,
  error: unknown,
  options?: { readonly redactMessage?: boolean }
): void {
  if (error instanceof DevdDataConflictError) {
    res.status(409).json({
      status: "error",
      code: error.code,
      expectedRevision: error.expectedRevision,
      actualRevision: error.actualRevision,
      error: error.message,
    })
    return
  }
  if (error instanceof DevdDataNotFoundError) {
    res.status(404).json({
      status: "error",
      code: error.code,
      error: options?.redactMessage ? "请求的资源不存在。" : error.message,
    })
    return
  }
  if (error instanceof DevdDataUnavailableError) {
    recordHandlerFailure(res, error, "data-dir", "warn")
    res.status(503).json({ status: "error", code: error.code, error: error.message })
    return
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({
      status: "error",
      code: "validation_error",
      error: options?.redactMessage ? "请求校验失败。" : error.message,
    })
    return
  }
  recordHandlerFailure(res, error, "data-dir", "error")
  const message = options?.redactMessage
    ? "需求操作失败。"
    : error instanceof Error
      ? error.message
      : "Unknown error"
  res.status(400).json({ status: "error", error: message })
}

const runtimeDataCommandSchema = z.enum([
  "save-template",
  "update-template-package",
  "restore-template-version",
  "update-template-metadata",
  "rename-template",
  "archive-template",
  "restore-template",
  "purge-template",
  "save-autosave",
  "replace-working-copy",
  "clear-working-copy",
  "clear-template-autosaves",
  "save-settings",
  "replace-snapshot",
])

const inventoryDataCommandSchema = z.enum([
  "save-material",
  "archive-material",
  "restore-material",
  "delete-material",
  "apply-adjustment",
  "save-demand",
  "delete-demand",
  "activate-demand",
  "adjust-reservation",
  "complete-demand",
  "cancel-demand",
])

const dataMutationSchema = z.object({
  expectedRevision: z.number().int().min(0),
  args: z.record(z.string(), z.unknown()).default({}),
})

const archiveImportSchema = z.object({
  expectedRevision: z.number().int().min(0),
  archiveHash: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(["merge", "replace"]),
  archive: z.unknown(),
})

function requireAgentImportService(service: AgentImportService | null): AgentImportService {
  if (!service) {
    throw new Error(
      "Agent import requires a server-managed data directory. Set TUCKMARK_DATA_DIR and use server-http."
    )
  }
  return service
}

function requireAgentImportKey(req: express.Request): string {
  const key = req.header("x-tuckmark-agent-import-key")?.trim()
  if (!key) {
    throw new Error("Missing agent import session key.")
  }
  return key
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[/u, "").replace(/\]$/u, "")
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost"
}

function isLoopbackClientAddress(address: string | undefined): boolean {
  if (!address) return false
  const normalized = address.toLowerCase().replace(/^::ffff:/u, "")
  return normalized === "::1" || /^127(?:\.\d{1,3}){3}$/u.test(normalized)
}

export function createApp(
  service: ServerService = new TuckmarkService(),
  options: CreateAppOptions = {}
): express.Express {
  const app = express()
  const devdConfigService = options.devdConfigService ?? null
  const devdDataService = options.devdDataService ?? DevdDataService.fromEnvironment()
  const agentImportService =
    options.agentImportService ?? AgentImportService.fromEnvironment(devdDataService ?? undefined)
  const clientAddress = options.clientAddress ?? ((request) => request.socket.remoteAddress)

  const diagnosticsService =
    options.diagnosticsService ??
    (devdDataService ? new DevdDiagnosticsService(devdDataService.dataDirectory) : null)

  // Request correlation: accept an opaque Web-generated id or generate one,
  // echo it on every response, and record metadata-only request events.
  app.use((req, res, next) => {
    const requestId =
      sanitizeDiagnosticRequestId(req.header(DIAGNOSTIC_REQUEST_ID_HEADER)) ?? randomUUID()
    const locals = res.locals as DiagnosticsLocals
    locals.diagnosticRequestId = requestId
    locals.diagnosticsService = diagnosticsService
    res.setHeader(DIAGNOSTIC_REQUEST_ID_HEADER, requestId)
    next()
  })

  app.use((req, res, next) => {
    if (!diagnosticsService) {
      next()
      return
    }
    const { path } = req
    const tracked =
      (path.startsWith("/api/data") || path.startsWith("/api/agent-import")) &&
      path !== "/api/data/events"
    if (!tracked) {
      next()
      return
    }
    const startedAt = Date.now()
    res.on("finish", () => {
      diagnosticsService.recordRequest({
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
        requestId: (res.locals as DiagnosticsLocals).diagnosticRequestId ?? randomUUID(),
      })
    })
    next()
  })

  app.use(express.json({ limit: "10mb" }))

  const requireLocalAppOrigin: express.RequestHandler = (req, res, next) => {
    if (isIpcSocket(req.socket)) {
      next()
      return
    }
    if (!isLoopbackClientAddress(clientAddress(req))) {
      res.status(403).json({ status: "error", error: "DEVD only accepts loopback requests." })
      return
    }
    if (!isLoopbackHostname(req.hostname)) {
      res.status(403).json({ status: "error", error: "DEVD only accepts loopback requests." })
      return
    }
    const origin = req.header("origin")
    if (!origin) return next()
    try {
      const originUrl = new URL(origin)
      if (originUrl.host === req.header("host") || isLoopbackHostname(originUrl.hostname)) {
        return next()
      }
    } catch {
      // Invalid origins are rejected below.
    }
    res.status(403).json({ status: "error", error: "Cross-origin DEVD access is forbidden." })
  }
  app.use("/api", requireLocalAppOrigin)
  app.use(
    "/api",
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, false)
          return
        }
        try {
          const originUrl = new URL(origin)
          callback(
            null,
            (originUrl.protocol === "http:" || originUrl.protocol === "https:") &&
              isLoopbackHostname(originUrl.hostname)
          )
        } catch {
          callback(null, false)
        }
      },
      methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "accept",
        "content-type",
        DIAGNOSTIC_REQUEST_ID_HEADER,
        "x-tuckmark-agent-import-key",
      ],
      exposedHeaders: [DIAGNOSTIC_REQUEST_ID_HEADER],
    })
  )
  app.use(express.json({ limit: "10mb" }))

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", name: "tuckmark" })
  })

  app.get("/api/diagnostics/status", async (_req, res) => {
    try {
      if (!diagnosticsService) {
        res.json({
          enabled: false,
          logDirectory: DIAGNOSTICS_LOG_DIR,
          files: [],
          eventCounts: { server: 0, web: 0 },
          retainedEventCount: 0,
          segmentBytes: DIAGNOSTIC_LOG_SEGMENT_BYTES,
          retentionDays: DIAGNOSTIC_LOG_RETENTION_DAYS,
          lastError: null,
          degradedReason: "data-dir-unavailable",
        })
        return
      }
      res.json(await diagnosticsService.status())
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.get("/api/diagnostics/events", async (req, res) => {
    const limit = parseDiagnosticsLimit(req.query.limit)
    if (limit === null) {
      res.status(400).json({
        status: "error",
        code: "invalid_limit",
        error: `limit must be an integer between 1 and ${DIAGNOSTICS_EVENTS_MAX_LIMIT}.`,
      })
      return
    }
    const rawSince = req.query.since
    if (rawSince !== undefined && typeof rawSince !== "string") {
      res.status(400).json({ status: "error", code: "invalid_since", error: "Invalid since." })
      return
    }
    if (typeof rawSince === "string" && rawSince.length > 0) {
      if (!Number.isFinite(Date.parse(rawSince))) {
        res.status(400).json({ status: "error", code: "invalid_since", error: "Invalid since." })
        return
      }
    }
    const rawSource = req.query.source
    let source: "all" | "devd" | "web" = "all"
    if (rawSource !== undefined) {
      if (rawSource !== "all" && rawSource !== "devd" && rawSource !== "web") {
        res.status(400).json({ status: "error", code: "invalid_source", error: "Invalid source." })
        return
      }
      source = rawSource
    }
    if (!diagnosticsService) {
      res.json({ events: [], total: 0, truncated: false, limit })
      return
    }
    try {
      res.json(
        await diagnosticsService.listEvents({
          limit,
          since: typeof rawSince === "string" && rawSince.length > 0 ? rawSince : null,
          source,
        })
      )
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.post("/api/diagnostics/events", (req, res) => {
    if (!diagnosticsService) {
      res.status(503).json({
        status: "error",
        code: "diagnostics_unavailable",
        error: "Diagnostics require TUCKMARK_DATA_DIR in server-http mode.",
      })
      return
    }
    const contentLength = Number(req.header("content-length") ?? 0)
    if (Number.isFinite(contentLength) && contentLength > DIAGNOSTICS_BATCH_MAX_BYTES) {
      res.status(400).json({
        status: "error",
        code: "batch_too_large",
        error: `Diagnostics batches are limited to ${DIAGNOSTICS_BATCH_MAX_BYTES} bytes.`,
      })
      return
    }
    const body: unknown = req.body
    let candidateEvents: unknown
    if (typeof body === "object" && body !== null && "events" in body) {
      candidateEvents = body.events
    }
    if (Array.isArray(candidateEvents) && candidateEvents.length > DIAGNOSTICS_BATCH_MAX_EVENTS) {
      res.status(400).json({
        status: "error",
        code: "batch_too_large",
        error: `Diagnostics batches are limited to ${DIAGNOSTICS_BATCH_MAX_EVENTS} events.`,
      })
      return
    }
    try {
      const payload = diagnosticsBatchSchema.parse(body)
      const encodedBytes = Buffer.byteLength(JSON.stringify(payload), "utf8")
      if (encodedBytes > DIAGNOSTICS_BATCH_MAX_BYTES) {
        res.status(400).json({
          status: "error",
          code: "batch_too_large",
          error: `Diagnostics batches are limited to ${DIAGNOSTICS_BATCH_MAX_BYTES} bytes.`,
        })
        return
      }
      const result = diagnosticsService.acceptWebEvents(payload.events)
      res.json(result)
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          status: "error",
          code: "validation_error",
          error: error.message,
        })
        return
      }
      sendDataError(res, error)
    }
  })

  app.get("/api/data/status", async (_req, res) => {
    try {
      res.json(await requireDevdDataService(devdDataService).status())
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.get("/api/data/config", (_req, res) => {
    try {
      if (!devdConfigService)
        throw new DevdDataUnavailableError("DEVD configuration is unavailable.")
      res.json(devdConfigService.status())
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.put("/api/data/config/data-directory", (req, res) => {
    try {
      if (!devdConfigService)
        throw new DevdDataUnavailableError("DEVD configuration is unavailable.")
      const payload = z
        .object({ dataDir: z.string().min(1) })
        .strict()
        .parse(req.body)
      res.json(devdConfigService.saveDataDirectory(payload.dataDir))
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.get("/api/data/runtime/snapshot", async (_req, res) => {
    try {
      res.json(await requireDevdDataService(devdDataService).readRuntimeSnapshot())
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.post("/api/data/runtime/:command", async (req, res) => {
    try {
      const command = runtimeDataCommandSchema.parse(req.params.command)
      const payload = dataMutationSchema.parse(req.body)
      res.json(
        await requireDevdDataService(devdDataService).mutateRuntime({
          command,
          expectedRevision: payload.expectedRevision,
          args: payload.args,
        })
      )
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.get("/api/data/inventory/materials", async (req, res) => {
    try {
      const service = requireDevdDataService(devdDataService)
      const query = typeof req.query.query === "string" ? req.query.query : ""
      const includeArchived = req.query.includeArchived === "true"
      res.json(await service.readMaterials(query, includeArchived))
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.get("/api/data/inventory/adjustments", async (req, res) => {
    try {
      const service = requireDevdDataService(devdDataService)
      const materialId = typeof req.query.materialId === "string" ? req.query.materialId : undefined
      res.json(await service.readAdjustments(materialId))
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.get("/api/data/inventory/demands", async (_req, res) => {
    try {
      const service = requireDevdDataService(devdDataService)
      res.json(await service.readDemands())
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.post("/api/data/inventory/print-binding", async (req, res) => {
    try {
      const payload = inventoryPrintBindingSchema.parse(req.body)
      const data = requireDevdDataService(devdDataService)
      const snapshot = await data.readInventoryPrintSnapshot()
      const { revision } = snapshot
      if (revision !== payload.expectedRevision)
        throw new DevdDataConflictError(payload.expectedRevision, revision)
      const { materials, runtime } = snapshot.data
      const material = materials.find((entry) => entry.id === payload.args.materialId)
      if (!material) throw new DevdDataNotFoundError("Material was not found.")
      if (material.archivedAt) throw new Error("Cannot print labels for an archived material.")
      const binding = material.labelBindings.find((entry) => entry.id === payload.args.bindingId)
      if (!binding) throw new DevdDataNotFoundError("Template binding was not found.")
      const copies = payload.args.quantity ?? binding.printQuantity
      const input = {
        ...buildInventoryTemplateInput(material, binding),
        currentQuantity: String(material.currentQuantity),
      }
      const jobs = []
      for (let index = 0; index < copies; index += 1) {
        if (binding.templateSource === "system") {
          jobs.push(
            await service.printByTemplate({
              printerId: payload.args.printerId,
              ...(payload.args.printerName ? { printerName: payload.args.printerName } : {}),
              templateId: binding.templateId,
              input,
              ...(payload.args.renderOptions ? { renderOptions: payload.args.renderOptions } : {}),
            })
          )
          continue
        }
        const working = runtime.workingCopies.find(
          (entry: any) => entry.sourceKey === `user:${binding.templateId}`
        )
        const version = runtime.versions.find(
          (entry: any) =>
            entry.id ===
            runtime.templates.find((item: any) => item.id === binding.templateId)?.currentVersionId
        )
        const document = working?.draft ?? version?.document
        if (!document) throw new DevdDataNotFoundError("User template document was not found.")
        jobs.push(
          await service.printCanvas({
            printerId: payload.args.printerId,
            ...(payload.args.printerName ? { printerName: payload.args.printerName } : {}),
            canvas: compileCanvasDraftToDirectCanvas(document, input, {
              ...(payload.args.renderOptions?.printerDpi
                ? { printerDpi: payload.args.renderOptions.printerDpi }
                : {}),
            }),
            ...(payload.args.renderOptions ? { renderOptions: payload.args.renderOptions } : {}),
          })
        )
      }
      res.json({ revision, data: { material, binding, copies, jobs } })
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.post("/api/data/inventory/:command", async (req, res) => {
    let command: z.infer<typeof inventoryDataCommandSchema> | null = null
    let redactError = false
    try {
      command = inventoryDataCommandSchema.parse(req.params.command)
      redactError = command === "apply-adjustment" || DEMAND_MUTATION_COMMANDS.has(command)
      const payload = dataMutationSchema.parse(req.body)
      res.json(
        await requireDevdDataService(devdDataService).mutateInventory({
          command,
          expectedRevision: payload.expectedRevision,
          args: payload.args,
        })
      )
    } catch (error) {
      const redactMessage =
        redactError && !(command === "apply-adjustment" && isSafeAdjustmentError(error))
      sendDataError(res, error, { redactMessage })
    }
  })

  app.get("/api/data/events", async (req, res) => {
    try {
      const service = requireDevdDataService(devdDataService)
      res.status(200)
      res.set({
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "content-type": "text/event-stream",
      })
      res.flushHeaders()
      res.write("retry: 3000\n\n")
      const unsubscribe = service.subscribe((event) => {
        res.write(`id: ${event.revision}\n`)
        res.write("event: data-revision\n")
        res.write(`data: ${JSON.stringify(event)}\n\n`)
      })
      const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 15_000)
      req.on("close", () => {
        clearInterval(heartbeat)
        unsubscribe()
      })
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.get("/api/data/archive", async (_req, res) => {
    try {
      res.json(await requireDevdDataService(devdDataService).readArchive())
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.post("/api/data/archive/inspect", async (req, res) => {
    try {
      res.json({ data: await requireDevdDataService(devdDataService).inspectArchive(req.body) })
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.post("/api/data/archive/import", async (req, res) => {
    try {
      const payload = archiveImportSchema.parse(req.body)
      res.json(await requireDevdDataService(devdDataService).importArchive(payload))
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.post("/api/data/backups", async (req, res) => {
    try {
      const expectedRevision = z
        .object({ expectedRevision: z.number().int().min(0) })
        .parse(req.body).expectedRevision
      res.json(await requireDevdDataService(devdDataService).createBackup(expectedRevision))
    } catch (error) {
      sendDataError(res, error)
    }
  })

  app.get("/api/templates", async (_req, res) => {
    try {
      res.json({ templates: await service.listTemplates() })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/printers", async (_req, res) => {
    try {
      res.json({ printers: await service.listPrinters() })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/printers/probe", async (req, res) => {
    try {
      const payload = probePrinterSchema.parse(req.body)
      res.json(await service.probePrinter(payload.printerId, payload.printerName))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/artifacts", async (_req, res) => {
    try {
      res.json({ artifacts: await service.listArtifacts() })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/artifacts/:artifactId", async (req, res) => {
    try {
      res.json({ artifact: await service.getArtifact(req.params.artifactId) })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/artifacts/:artifactId/png", async (req, res) => {
    try {
      const artifact = await service.getArtifact(req.params.artifactId)
      const png = await fs.readFile(artifact.pngPath)
      res.type("png").send(png)
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/artifacts/:artifactId/packets", async (req, res) => {
    try {
      res.json(await service.getArtifactPackets(req.params.artifactId))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/artifacts/:artifactId/svg", async (req, res) => {
    try {
      const artifact = await service.getArtifact(req.params.artifactId)
      const svg = await fs.readFile(artifact.svgPath, "utf8")
      res.set({
        "content-type": "image/svg+xml; charset=utf-8",
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "content-disposition": 'inline; filename="artifact.svg"',
      })
      res.send(svg)
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/sync/state", async (_req, res) => {
    try {
      res.json({ state: await service.getSyncState() })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/sync/state", async (req, res) => {
    try {
      const payload = syncStateRequestSchema.parse(req.body)
      res.json({ state: await service.mergeSyncState(parseSyncState(payload)) })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/sync/template-usage", async (req, res) => {
    try {
      const payload = templateUsageRecordRequestSchema.parse(req.body) as TemplateUsageRecord
      res.json({ state: await service.upsertTemplateUsageRecord(payload) })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/sync/recent-print", async (req, res) => {
    try {
      const payload = recentPrintRecordRequestSchema.parse(req.body) as RecentPrintRecord
      res.json({ state: await service.upsertRecentPrintRecord(payload) })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/sync/canvas-draft", async (req, res) => {
    try {
      const payload = canvasDraftRecordRequestSchema.parse(req.body) as CanvasDraftRecord
      res.json({ state: await service.upsertCanvasDraftRecord(payload) })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/preview/template", async (req, res) => {
    try {
      const payload = previewTemplateSchema.parse(req.body)
      res.json(await service.previewTemplate(payload))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/preview/canvas", async (req, res) => {
    try {
      const payload = previewCanvasSchema.parse(req.body)
      res.json(await service.previewCanvas(payload))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/preview/batch", async (req, res) => {
    try {
      const payload = batchPreviewSchema.parse(req.body)
      res.json(await service.previewBatch(payload))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/print/artifact", async (req, res) => {
    try {
      const payload = printByArtifactSchema.parse(req.body)
      res.json(await service.printByArtifact(payload))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/print/batch", async (req, res) => {
    try {
      const payload = printBatchSchema.parse(req.body)
      res.json(await service.printBatch(payload))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/print/template", async (req, res) => {
    try {
      const payload = printByTemplateSchema.parse(req.body)
      res.json(await service.printByTemplate(payload))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/print/canvas", async (req, res) => {
    try {
      const payload = printCanvasSchema.parse(req.body)
      res.json(await service.printCanvas(payload))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/preview/safe-text", async (req, res) => {
    try {
      const parsed = safeTextLabelSchema.parse(req.body)
      const payload = {
        ...parsed,
        title: parsed.title ?? "Safe Text Label",
      }
      res.json(await service.previewSafeTextLabel(payload))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/print/safe-text", async (req, res) => {
    try {
      const payload = printSafeTextLabelSchema.parse(req.body)
      const { printerId, title, printerName, ...request } = payload
      res.json(
        await service.printSafeTextLabel(
          printerId,
          {
            ...request,
            title: title ?? "Safe Text Label",
          },
          printerName
        )
      )
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/agent-import/catalog", async (_req, res) => {
    try {
      res.json(await requireAgentImportService(agentImportService).catalog())
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/agent-import/inventory", async (req, res) => {
    try {
      const query = typeof req.query.query === "string" ? req.query.query : undefined
      res.json({
        materials: await requireAgentImportService(agentImportService).listInventory(query),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/agent-import/sessions", (req, res) => {
    try {
      const payload = createAgentImportSessionSchema.parse(req.body)
      res.status(201).json({
        session: requireAgentImportService(agentImportService).createSession(payload),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/agent-import/sessions/:sessionId", (req, res) => {
    try {
      res.json({
        session: requireAgentImportService(agentImportService).getSession(
          req.params.sessionId,
          requireAgentImportKey(req)
        ),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/agent-import/sessions/:sessionId/events", (req, res) => {
    try {
      res.json({
        events: requireAgentImportService(agentImportService).listEvents(
          req.params.sessionId,
          requireAgentImportKey(req)
        ),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/agent-import/sessions/:sessionId/restock-targets", async (req, res) => {
    try {
      res.json({
        targets: await requireAgentImportService(agentImportService).resolveRestockTargets(
          req.params.sessionId,
          requireAgentImportKey(req)
        ),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.put("/api/agent-import/sessions/:sessionId/items/:itemId", (req, res) => {
    try {
      const payload = updateAgentImportItemSchema.parse(req.body)
      res.json({
        session: requireAgentImportService(agentImportService).updateItem({
          sessionId: req.params.sessionId,
          secret: requireAgentImportKey(req),
          itemId: req.params.itemId,
          ...payload,
        }),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post(
    "/api/agent-import/sessions/:sessionId/items/:itemId/template-input",
    async (req, res) => {
      try {
        const payload = requestAgentImportTemplateSchema.parse(req.body)
        res.json({
          session: await requireAgentImportService(agentImportService).requestTemplateInput({
            sessionId: req.params.sessionId,
            secret: requireAgentImportKey(req),
            itemId: req.params.itemId,
            ...payload,
          }),
        })
      } catch (error) {
        sendError(res, error)
      }
    }
  )

  app.post("/api/agent-import/sessions/:sessionId/events/:eventId/fulfill", (req, res) => {
    try {
      const payload = fulfillAgentImportTemplateSchema.parse(req.body)
      res.json({
        session: requireAgentImportService(agentImportService).fulfillTemplateInput({
          sessionId: req.params.sessionId,
          secret: requireAgentImportKey(req),
          eventId: req.params.eventId,
          ...payload,
        }),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/agent-import/sessions/:sessionId/confirm", async (req, res) => {
    try {
      res.json({
        session: await requireAgentImportService(agentImportService).confirm(
          req.params.sessionId,
          requireAgentImportKey(req)
        ),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  const embeddedWebAssets = process.env.TUCKMARK_WEB_DIST
    ? new Map<string, Blob>()
    : resolveEmbeddedWebAssets()
  const staticWebRoot = process.env.TUCKMARK_WEB_DIST
    ? path.resolve(process.env.TUCKMARK_WEB_DIST)
    : path.resolve(process.cwd(), "../../apps/web/dist")

  if (embeddedWebAssets.size === 0) {
    app.use(express.static(staticWebRoot, { index: false }))
  }
  app.get(/^(?!\/api\/|\/health$).*/, async (req, res, next) => {
    if (req.path.startsWith("/api/") || req.path === "/health") {
      next()
      return
    }

    try {
      if (embeddedWebAssets.size > 0) {
        if (await serveEmbeddedWebAsset(req.path, res, embeddedWebAssets)) return
        if (EMBEDDED_WEB_CONTROL_PATHS.has(req.path)) {
          res.status(404).type("text").send("Embedded Web control asset is missing.")
          return
        }
        if (await serveEmbeddedWebIndex(res, embeddedWebAssets)) return
        next(new Error("Embedded Web assets are missing index.html."))
        return
      }
      if (EMBEDDED_WEB_CONTROL_PATHS.has(req.path)) {
        res.status(404).type("text").send("Embedded Web control asset is missing.")
        return
      }
      res.sendFile("index.html", { root: staticWebRoot })
    } catch (error) {
      next(error)
    }
  })

  app.use(
    (error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (res.headersSent) {
        next(error)
        return
      }
      const locals = res.locals as DiagnosticsLocals
      if (!locals.diagnosticRequestId) {
        const requestId =
          sanitizeDiagnosticRequestId(req.header(DIAGNOSTIC_REQUEST_ID_HEADER)) ?? randomUUID()
        locals.diagnosticRequestId = requestId
        res.setHeader(DIAGNOSTIC_REQUEST_ID_HEADER, requestId)
      }
      const failureScope = req.path.startsWith("/api/data") ? "data-dir" : "api"
      if (error instanceof SyntaxError && "body" in error) {
        recordHandlerFailure(res, error, failureScope, "warn")
        res.status(400).json({
          status: "error",
          code: "invalid_json",
          error: "Malformed JSON request body.",
        })
        return
      }
      if (
        typeof error === "object" &&
        error !== null &&
        "type" in error &&
        error.type === "entity.too.large"
      ) {
        recordHandlerFailure(res, error, failureScope, "warn")
        if (req.path === "/api/diagnostics/events") {
          res.status(400).json({
            status: "error",
            code: "batch_too_large",
            error: `Diagnostics batches are limited to ${DIAGNOSTICS_BATCH_MAX_BYTES} bytes.`,
          })
          return
        }
        res.status(413).json({
          status: "error",
          code: "payload_too_large",
          error: "Request body is too large.",
        })
        return
      }
      recordHandlerFailure(res, error, failureScope, "error")
      res.status(500).json({ status: "error", error: "Internal server error." })
    }
  )

  return app
}

export function startServer(
  service: ServerService = new TuckmarkService(),
  port = Number(process.env.PORT ?? 5210),
  host = process.env.TUCKMARK_SERVER_HOST?.trim() || "127.0.0.1",
  options: {
    agentImportService?: AgentImportService
    devdConfigService?: DevdConfigService
    devdDataService?: DevdDataService
  } = {}
) {
  assertServerSidePrintRuntimeReady()
  const instance = resolveRequiredInstance()
  const devdConfigService = options.devdConfigService ?? new DevdConfigService()
  const activeDataDir = devdConfigService.resolveStartupDataDirectory()
  const devdDataService = options.devdDataService ?? new DevdDataService(activeDataDir)
  const agentImportService =
    options.agentImportService ?? new AgentImportService(activeDataDir, devdDataService)
  const app = createApp(service, {
    agentImportService,
    devdConfigService,
    devdDataService,
  })
  const httpServer = createHttpServer(app)
  const ipcServer = createHttpServer(app)
  const bunRuntime = resolveBunRuntime()
  let bunIpcServer: BunIpcServer | undefined
  const bunIpcConnections = new Set<TcpSocket>()
  let httpClosing = false
  let ipcReady = false
  let ipcStartupError: Error | undefined
  let httpCloseComplete = false
  let ipcCloseComplete = false
  let closeError: Error | undefined
  let closeCallback: ((error?: Error) => void) | undefined
  const closeHttpListener = httpServer.close.bind(httpServer)
  const finishClose = () => {
    if (httpCloseComplete && ipcCloseComplete && closeCallback) {
      const callback = closeCallback
      closeCallback = undefined
      callback(closeError)
    }
  }
  const closeIpcServer = () => {
    if (ipcCloseComplete) return
    if (bunIpcServer) {
      const server = bunIpcServer
      bunIpcServer = undefined
      Promise.resolve()
        .then(() => server.stop(true))
        .then(
          () => {
            for (const connection of bunIpcConnections) connection.destroy()
            bunIpcConnections.clear()
            ipcCloseComplete = true
            finishClose()
          },
          (error: unknown) => {
            closeError ??= error instanceof Error ? error : new Error(String(error))
            for (const connection of bunIpcConnections) connection.destroy()
            bunIpcConnections.clear()
            ipcCloseComplete = true
            finishClose()
          }
        )
      return
    }
    if (!ipcServer.listening) {
      if (ipcReady || ipcStartupError) {
        ipcCloseComplete = true
        finishClose()
      }
      return
    }
    ipcServer.close((error) => {
      if (error) closeError ??= error
      ipcCloseComplete = true
      finishClose()
    })
  }
  httpServer.close = ((callback?: (error?: Error) => void) => {
    httpClosing = true
    closeCallback = callback
    if (!httpServer.listening) {
      httpCloseComplete = true
    } else {
      closeHttpListener((error) => {
        if (error) closeError ??= error
        httpCloseComplete = true
        finishClose()
      })
    }
    closeIpcServer()
    finishClose()
    return httpServer
  }) as typeof httpServer.close
  ;(httpServer as HttpServer & { ipcServer?: HttpServer }).ipcServer = ipcServer

  const startHttpListener = () => {
    if (httpClosing) return
    httpServer.listen(port, host, () => {
      console.log(`tuckmark server listening on http://${host}:${port}`)
    })
  }

  const startWindowsBunIpc = () => {
    if (!bunRuntime) throw new Error("Bun native IPC runtime is unavailable on Windows.")
    const endpoint = resolveIpcEndpoint(instance)
    const tcpHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host
    // Bun's node:http bridge cannot bind Windows Named Pipes. Bun.listen uses
    // its native WindowsNamedPipe path, so proxy the raw pipe bytes to the
    // existing Node HTTP server and keep the application contract unchanged.
    bunIpcServer = bunRuntime.listen({
      unix: endpoint.address,
      socket: {
        open(socket) {
          const connection = createConnection({ host: tcpHost, port })
          socket.data = connection
          bunIpcConnections.add(connection)
          connection.on("data", (data: Buffer) => socket.write(data))
          connection.on("end", () => socket.end())
          connection.on("close", () => {
            bunIpcConnections.delete(connection)
            socket.terminate()
          })
          connection.on("error", () => socket.terminate())
        },
        data(socket, data) {
          const connection = socket.data
          if (!connection) return
          connection.write(
            typeof data === "string"
              ? data
              : data instanceof ArrayBuffer
                ? new Uint8Array(data)
                : data
          )
        },
        close(socket) {
          socket.data?.destroy()
        },
        error(socket) {
          socket.data?.destroy()
        },
      },
    })
    return endpoint
  }

  void listenIpc(ipcServer, instance)
    .then((endpoint) => {
      ipcReady = true
      if (httpClosing) {
        closeIpcServer()
        return
      }
      console.log(`tuckmark DEVD IPC listening on ${endpoint.address}`)
      if (httpClosing) return
      startHttpListener()
    })
    .catch((error: unknown) => {
      if (bunRuntime) {
        try {
          startHttpListener()
          const endpoint = startWindowsBunIpc()
          ipcReady = true
          if (httpClosing) {
            closeIpcServer()
            return
          }
          console.log(`tuckmark DEVD IPC listening on ${endpoint.address}`)
          return
        } catch (fallbackError) {
          error = fallbackError
        }
      }
      ipcStartupError = error instanceof Error ? error : new Error(String(error))
      if (httpClosing) {
        ipcCloseComplete = true
        finishClose()
        return
      }
      console.error(
        `tuckmark DEVD IPC failed: ${error instanceof Error ? error.message : String(error)}`
      )
      if (ipcServer.listening) ipcServer.close()
      process.exitCode = 1
      if (httpServer.listenerCount("error") > 0) {
        httpServer.emit("error", error)
      }
    })
  return httpServer
}
