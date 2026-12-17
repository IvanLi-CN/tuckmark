import type { AppMode, AppSurface } from "../types.js"

/**
 * Browser diagnostics contract.
 *
 * Every record is metadata: stable scope + code pairs, plus an explicitly
 * allowlisted primitive data bag. Business content, provider payloads, prompts,
 * credentials and local file paths never belong in here.
 */
export type DiagnosticLevel = "debug" | "info" | "warn" | "error"

export type DiagnosticScope =
  | "app"
  | "route"
  | "api"
  | "store"
  | "print"
  | "assistant"
  | "data-dir"
  | "pwa"

export type DiagnosticDataValue = string | number | boolean | null

export type DiagnosticData = Readonly<Record<string, DiagnosticDataValue>>

export const DIAGNOSTIC_LEVELS: readonly DiagnosticLevel[] = ["debug", "info", "warn", "error"]

export const DIAGNOSTIC_SCOPES: readonly DiagnosticScope[] = [
  "app",
  "route",
  "api",
  "store",
  "print",
  "assistant",
  "data-dir",
  "pwa",
]

export const DIAGNOSTIC_LEVEL_RANK: Readonly<Record<DiagnosticLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

/**
 * Stable event codes. A code identifies one class of event for support and
 * tooling; changing its spelling is a contract change.
 */
export const DIAGNOSTIC_CODES = {
  appBoot: "app.boot",
  appUnhandledError: "app.unhandled-error",
  appUnhandledRejection: "app.unhandled-rejection",
  routeChanged: "route.changed",
  routeError: "route.error",
  apiRequest: "api.request",
  storeResolved: "store.resolved",
  storeResolveFailed: "store.resolve-failed",
  storeRevisionConflict: "store.revision-conflict",
  printStage: "print.stage",
  assistantTurnStarted: "assistant.turn-started",
  assistantTurnSettled: "assistant.turn-settled",
  assistantError: "assistant.error",
  assistantApproval: "assistant.approval",
  dataDirectoryStage: "data-dir.stage",
  dataDirectoryError: "data-dir.error",
  pwaUpdate: "pwa.update",
  pwaOffline: "pwa.offline",
  diagnosticsExport: "diagnostics.export",
  diagnosticsClear: "diagnostics.clear",
  diagnosticsPersistDegraded: "diagnostics.persist-degraded",
} as const

export type DiagnosticCode =
  | (typeof DIAGNOSTIC_CODES)[keyof typeof DIAGNOSTIC_CODES]
  | (string & {})

export type DiagnosticEvent = {
  readonly id: string
  readonly timestamp: string
  readonly level: DiagnosticLevel
  readonly scope: DiagnosticScope
  readonly code: DiagnosticCode
  readonly message: string | null
  readonly traceId: string | null
  readonly data: DiagnosticData
}

export type DiagnosticRetentionPolicy = {
  readonly maxEvents: number
  readonly maxAgeMs: number
  readonly maxBytes: number
}

/** Memory ring capacity; persistence keeps far more than this. */
export const DIAGNOSTIC_MEMORY_CAPACITY = 500

export const DIAGNOSTIC_RETENTION: DiagnosticRetentionPolicy = {
  maxEvents: 5_000,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxBytes: 2 * 1024 * 1024,
}

export const DIAGNOSTICS_BUNDLE_SCHEMA = "tuckmark.diagnostics-bundle.v1"
export const DIAGNOSTICS_ENVIRONMENT_SCHEMA = "tuckmark.diagnostics-environment.v1"

export const DIAGNOSTICS_MANIFEST_FILE = "manifest.json"
export const DIAGNOSTICS_ENVIRONMENT_FILE = "environment.json"
export const DIAGNOSTICS_EVENTS_FILE = "events.jsonl"
export const DIAGNOSTICS_SUMMARY_FILE = "summary.md"

export type DiagnosticRuntimeDescriptor = {
  readonly appVersion: string
  readonly buildRef: string
  readonly surface: AppSurface | "unknown"
  readonly mode: AppMode | "unknown"
  readonly route: string
}
