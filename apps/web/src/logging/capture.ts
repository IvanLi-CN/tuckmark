import {
  describeDiagnosticError,
  sanitizeDiagnosticUrl,
} from "../../../../packages/core/src/diagnostics.js"
import type { DiagnosticLogger } from "./logger.js"
import { DIAGNOSTIC_CODES } from "./types.js"

export type DiagnosticCaptureTarget = {
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void
  addEventListener(
    type: "unhandledrejection",
    listener: (event: PromiseRejectionEvent) => void
  ): void
  removeEventListener(type: "error", listener: (event: ErrorEvent) => void): void
  removeEventListener(
    type: "unhandledrejection",
    listener: (event: PromiseRejectionEvent) => void
  ): void
}

export type RouteErrorKind = "chunk" | "abort" | "unknown"

const CHUNK_LOAD_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
]

const installedTargets = new WeakSet<object>()

export function classifyRouteErrorKind(error: unknown): RouteErrorKind {
  if (error instanceof DOMException && error.name === "AbortError") {
    return "abort"
  }
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : ""
  if (message && CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(message))) {
    return "chunk"
  }
  return "unknown"
}

export function reportRouteChange(
  logger: DiagnosticLogger,
  input: { from: string; to: string }
): void {
  if (input.from === input.to) {
    return
  }
  logger.info("route", DIAGNOSTIC_CODES.routeChanged, {
    data: {
      from: sanitizeDiagnosticUrl(input.from),
      to: sanitizeDiagnosticUrl(input.to),
    },
  })
}

export function reportRouteError(
  logger: DiagnosticLogger,
  error: unknown,
  input: { route: string; boundary?: "router" | "react"; kind?: RouteErrorKind }
): void {
  const descriptor = describeDiagnosticError(error)
  logger.error("route", DIAGNOSTIC_CODES.routeError, {
    message: "页面路由加载失败。",
    data: {
      route: sanitizeDiagnosticUrl(input.route),
      boundary: input.boundary ?? "router",
      kind: input.kind ?? classifyRouteErrorKind(error),
      errorName: descriptor.errorName,
      ...(descriptor.errorCode === null ? {} : { errorCode: descriptor.errorCode }),
      errorMessage: descriptor.errorMessage,
    },
  })
}

/**
 * Window-level `error` and `unhandledrejection` capture. Installed once per
 * window and intentionally keeps only classification, never stack traces with
 * file URLs or arbitrary rejection payloads.
 */
export function installGlobalDiagnosticCapture(
  logger: DiagnosticLogger,
  target: DiagnosticCaptureTarget | null = typeof window === "undefined" ? null : window
): () => void {
  if (!target || installedTargets.has(target)) {
    return () => undefined
  }
  installedTargets.add(target)

  const handleError = (event: ErrorEvent) => {
    const descriptor = describeDiagnosticError(event.error ?? event.message)
    logger.error("app", DIAGNOSTIC_CODES.appUnhandledError, {
      message: "未捕获的页面错误。",
      data: {
        errorName: descriptor.errorName,
        ...(descriptor.errorCode === null ? {} : { errorCode: descriptor.errorCode }),
        errorMessage: descriptor.errorMessage,
        ...(Number.isFinite(event.lineno) && event.lineno > 0 ? { line: event.lineno } : {}),
        ...(Number.isFinite(event.colno) && event.colno > 0 ? { column: event.colno } : {}),
      },
    })
  }

  const handleRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason
    const isError = reason instanceof Error
    const descriptor = describeDiagnosticError(isError ? reason : "non-error rejection")
    logger.error("app", DIAGNOSTIC_CODES.appUnhandledRejection, {
      message: "未处理的 Promise 拒绝。",
      data: {
        errorName: isError ? descriptor.errorName : "NonErrorRejection",
        ...(!isError || descriptor.errorCode === null ? {} : { errorCode: descriptor.errorCode }),
        errorMessage: descriptor.errorMessage,
      },
    })
  }

  target.addEventListener("error", handleError)
  target.addEventListener("unhandledrejection", handleRejection)

  return () => {
    target.removeEventListener("error", handleError)
    target.removeEventListener("unhandledrejection", handleRejection)
    installedTargets.delete(target)
  }
}
