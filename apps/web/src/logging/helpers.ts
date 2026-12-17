import {
  DIAGNOSTIC_REQUEST_ID_HEADER,
  sanitizeDiagnosticRequestId,
  sanitizeDiagnosticText,
  sanitizeDiagnosticUrl,
} from "../../../../packages/core/src/diagnostics.js"
import type { DiagnosticLogger } from "./logger.js"
import { DIAGNOSTIC_CODES, type DiagnosticData, type DiagnosticDataValue } from "./types.js"

export type ApiRequestClient = "service-api" | "devd-data" | "agent-import" | "assistant-provider"

export type ApiRequestDiagnosticInput = {
  readonly client: ApiRequestClient
  readonly method: string
  readonly path: string
  readonly status: number | null
  readonly ok: boolean
  readonly durationMs: number
  readonly traceId: string
  /** Request id echoed by DEVD, when the response carried one. */
  readonly requestId?: string | null
}

/**
 * Keep only the shape of a request target: origin/path for http(s), relative
 * path for app APIs. Anything else (file paths, data URLs) is dropped.
 */
export function sanitizeApiPath(value: string): string {
  const sanitized = sanitizeDiagnosticUrl(value)
  if (/^data:/iu.test(sanitized) || /^file:/iu.test(sanitized) || /^blob:/iu.test(sanitized)) {
    return "[redacted]"
  }
  return sanitized
}

/**
 * Attach the trace id as `x-tuckmark-request-id` so DEVD records the same id
 * in its `api.request` event. Caller headers are preserved.
 */
export function withDiagnosticRequestId(
  init: RequestInit | undefined,
  traceId: string
): RequestInit {
  const headers = new Headers(init?.headers)
  headers.set(DIAGNOSTIC_REQUEST_ID_HEADER, traceId)
  return { ...init, headers }
}

export function readEchoedDiagnosticRequestId(response: Response): string | null {
  return sanitizeDiagnosticRequestId(response.headers.get(DIAGNOSTIC_REQUEST_ID_HEADER))
}

/** Record one HTTP round trip: method/path/status/duration/trace only. */
export function logApiRequest(logger: DiagnosticLogger, input: ApiRequestDiagnosticInput): void {
  const requestId = sanitizeDiagnosticRequestId(input.requestId)
  const data: DiagnosticData = {
    client: input.client,
    method: input.method.toUpperCase(),
    path: sanitizeApiPath(input.path),
    status: input.status,
    ok: input.ok,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    ...(requestId === null ? {} : { requestId }),
  }
  logger.log(input.ok ? "debug" : "warn", "api", DIAGNOSTIC_CODES.apiRequest, {
    message: input.ok ? "API 请求完成。" : "API 请求失败。",
    traceId: input.traceId,
    data,
  })
}

export type PrintPath = "browser-direct" | "service-api"

export type PrintStageDiagnosticInput = {
  readonly path: PrintPath
  readonly stage: "preview" | "submit" | "result"
  readonly result: "ok" | "failed"
  readonly printerId?: string | null
  readonly printerName?: string | null
  readonly artifactId?: string | null
  readonly errorCode?: string | null
}

function compactData(
  entries: ReadonlyArray<readonly [string, DiagnosticDataValue | undefined | null]>
): DiagnosticData {
  const data: Record<string, DiagnosticDataValue> = {}
  for (const [key, value] of entries) {
    if (value === undefined || value === null || value === "") {
      continue
    }
    data[key] = typeof value === "string" ? sanitizeDiagnosticText(value) : value
  }
  return data
}

/** Print telemetry: path, stage, printer identity and artifact id. No label content. */
export function logPrintStage(logger: DiagnosticLogger, input: PrintStageDiagnosticInput): void {
  logger.log(input.result === "ok" ? "info" : "warn", "print", DIAGNOSTIC_CODES.printStage, {
    message: input.result === "ok" ? "打印阶段完成。" : "打印阶段失败。",
    data: compactData([
      ["path", input.path],
      ["stage", input.stage],
      ["result", input.result],
      ["printerId", input.printerId],
      ["printerName", input.printerName],
      ["artifactId", input.artifactId],
      ["errorCode", input.errorCode],
    ]),
  })
}

export type DataDirectoryStage =
  | "attach"
  | "detach"
  | "permission"
  | "sync"
  | "backup"
  | "archive-export"
  | "archive-import"
  | "restore"
  | "replace"
  | "status"
