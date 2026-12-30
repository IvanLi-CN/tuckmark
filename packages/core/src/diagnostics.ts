/**
 * Shared diagnostics event contract and privacy sanitizers.
 *
 * The Web app, DEVD and every diagnostics reader use this one module so a
 * bundle or a data-directory log file always means the same thing. Every
 * record is metadata: a stable scope + code pair plus an explicitly
 * allowlisted primitive data bag. Business content, provider payloads, prompts,
 * credentials, request/response bodies, headers and local file paths never
 * belong in here.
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
  serverError: "server.error",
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
/** Optional bundle member with DEVD-side events; older readers ignore it. */
export const DIAGNOSTICS_SERVER_EVENTS_FILE = "server-events.jsonl"

export type DiagnosticsServerEventsState = "included" | "unavailable" | "none"

/** Data-directory log directory; business archives and backups exclude it. */
export const DIAGNOSTICS_LOG_DIR = "logs"

export type DiagnosticLogSource = "devd" | "web"

export const DIAGNOSTIC_LOG_SEGMENT_BYTES = 5 * 1024 * 1024
export const DIAGNOSTIC_LOG_RETENTION_DAYS = 7

export const DIAGNOSTIC_REQUEST_ID_HEADER = "x-tuckmark-request-id"

export const DIAGNOSTICS_EVENTS_DEFAULT_LIMIT = 2000
export const DIAGNOSTICS_EVENTS_MAX_LIMIT = 5000
export const DIAGNOSTICS_BATCH_MAX_EVENTS = 200
export const DIAGNOSTICS_BATCH_MAX_BYTES = 256 * 1024

const MAX_STRING_LENGTH = 160
const MAX_URL_LENGTH = 200
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,80}$/u
const LOG_FILE_NAME_PATTERN = /^(devd|web)-(\d{8})(?:-(\d{2,}))?\.jsonl$/u

/**
 * Keys that name content, credentials or free-form payloads. A call site may
 * pass only allowlisted metadata; this is the last guard before an event is
 * stored, exported or accepted by DEVD.
 */
const DENIED_KEYS = new Set([
  "apikey",
  "api_key",
  "authorization",
  "auth",
  "bearer",
  "cookie",
  "cookies",
  "setcookie",
  "secret",
  "password",
  "passwd",
  "token",
  "accesstoken",
  "refreshToken".toLowerCase(),
  "credential",
  "credentials",
  "prompt",
  "prompts",
  "message",
  "messages",
  "content",
  "contents",
  "body",
  "payload",
  "requestbody",
  "responsebody",
  "headers",
  "label",
  "labeltext",
  "text",
  "template",
  "templatebody",
  "templatetext",
  "inventory",
  "order",
  "ordercontent",
  "transcript",
  "reasoning",
  "x-tuckmark-agent-import-key",
])

const DENIED_KEY_PATTERN =
  /(api[-_]?key|agent[-_]?import[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|password|credential|prompt|transcript|payload|content|request[-_]?body|response[-_]?body|authorization|cookie)$/i

const SECRET_VALUE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{4,}/g, "sk-[redacted]"],
  [/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "credential [redacted]"],
  [/((?:x-tuckmark-agent-import-key|api[-_ ]?key)\s*[:=]\s*)[^\s,;"']+/gi, "$1[redacted]"],
  [/(\/\/)[^/@\s]+@/g, "$1[redacted]@"],
]

const ABSOLUTE_PATH_ROOTS =
  "Users|home|root|private|tmp|var|etc|opt|usr|mnt|Volumes|srv|data|workspace|workspaces|app|run|proc|sys|dev|bin|sbin|lib|lib64|boot|media|snap|Library|Applications|System|code|repo|repos|project|projects|build|github|runner|nix"
const ABSOLUTE_PATH_PATTERN = new RegExp(
  `(^|[\\s"'(=:,;\\[])(?:\\/(?:${ABSOLUTE_PATH_ROOTS})\\/[^\\s"'()\\[\\]:,;]+)`,
  "gu"
)
const WINDOWS_PATH_PATTERN = /(^|[\s"'(=:,;[])[A-Za-z]:\\[^\s"'()[\]:,;]+/gu
const URL_IN_TEXT_PATTERN = /\bhttps?:\/\/[^\s"'<>]+/gi
const FILE_URL_IN_TEXT_PATTERN = /\bfile:[^\r\n"'<>]*/gi
const RELATIVE_URL_IN_TEXT_PATTERN = /(^|[^\w./-])(\/[^\s"'<>]*?[?#][^\s"'<>]*)/gu
const BARE_QUERY_IN_TEXT_PATTERN = /(^|[\s"'(=])\?[^\s"'<>]*=[^\s"'<>]*/gu
const BARE_FRAGMENT_IN_TEXT_PATTERN = /(^|[\s"'(=])#[^\s"'<>]*=[^\s"'<>]*/gu

export function truncateDiagnosticText(value: string, maxLength = MAX_STRING_LENGTH): string {
  const collapsed = value.replace(/\s+/gu, " ").trim()
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength)}…` : collapsed
}

/**
 * Strip query, fragment and userinfo from anything URL-shaped. The route or API
 * path stays useful; the secret-carrying parts do not.
 */
export function sanitizeDiagnosticUrl(value: string): string {
  if (/^\s*file:/iu.test(value)) {
    return "[path]"
  }
  const withoutFragment = value.split("#")[0] ?? value
  const withoutQuery = withoutFragment.split("?")[0] ?? withoutFragment
  const withoutUserInfo = withoutQuery.replace(/\/\/[^/@\s]*@/u, "//")
  const withoutFileUrls = withoutUserInfo.replace(FILE_URL_IN_TEXT_PATTERN, "[path]")
  return truncateDiagnosticText(withoutFileUrls, MAX_URL_LENGTH)
}

function redactSecretValues(value: string): string {
  let next = value
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    next = next.replace(pattern, replacement)
  }
  return next
    .replace(FILE_URL_IN_TEXT_PATTERN, "[path]")
    .replace(URL_IN_TEXT_PATTERN, (match) => sanitizeDiagnosticUrl(match))
    .replace(
      RELATIVE_URL_IN_TEXT_PATTERN,
      (_, prefix: string, url: string) => `${prefix}${sanitizeDiagnosticUrl(url)}`
    )
    .replace(BARE_QUERY_IN_TEXT_PATTERN, "$1[redacted]")
    .replace(BARE_FRAGMENT_IN_TEXT_PATTERN, "$1[redacted]")
    .replace(ABSOLUTE_PATH_PATTERN, "$1[path]")
    .replace(WINDOWS_PATH_PATTERN, "$1[path]")
}

export function sanitizeDiagnosticText(value: string): string {
  return truncateDiagnosticText(redactSecretValues(value))
}

export function sanitizeDiagnosticKey(key: string): string | null {
  const normalized = key.trim()
  if (!/^[A-Za-z][A-Za-z0-9._-]{0,40}$/u.test(normalized)) {
    return null
  }
  if (DENIED_KEYS.has(normalized.toLowerCase()) || DENIED_KEY_PATTERN.test(normalized)) {
    return null
  }
  return normalized
}

export function sanitizeDiagnosticValue(value: unknown): DiagnosticDataValue | undefined {
  if (typeof value === "string") {
    // Path- and URL-shaped values carry secrets in their query and fragment;
    // every other string still gets the credential/path redaction pass.
    return /^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/iu.test(value)
      ? sanitizeDiagnosticText(sanitizeDiagnosticUrl(value))
      : sanitizeDiagnosticText(value)
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined
  }
  if (typeof value === "boolean" || value === null) {
    return value
  }
  return undefined
}

export function sanitizeDiagnosticData(data: DiagnosticData | undefined): DiagnosticData {
  if (!data) {
    return {}
  }
  const result: Record<string, DiagnosticDataValue> = {}
  for (const [rawKey, rawValue] of Object.entries(data)) {
    const key = sanitizeDiagnosticKey(rawKey)
    if (key === null) {
      continue
    }
    const value = sanitizeDiagnosticValue(rawValue)
    if (value === undefined) {
      continue
    }
    result[key] = value
  }
  return result
}

export function sanitizeDiagnosticMessage(message: string | null | undefined): string | null {
  if (typeof message !== "string") {
    return null
  }
  const sanitized = sanitizeDiagnosticText(message)
  return sanitized.length > 0 ? sanitized : null
}

/**
 * Request correlation id shared between the Web fetch clients and DEVD.
 * Returns `null` for anything that is not a bounded opaque token; callers
 * generate a fresh UUID in that case.
 */
export function sanitizeDiagnosticRequestId(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null
  }
  const trimmed = value.trim()
  return REQUEST_ID_PATTERN.test(trimmed) ? trimmed : null
}

export type DiagnosticErrorDescriptor = {
  readonly errorName: string
  readonly errorCode: string | null
  readonly errorMessage: string
}

/**
 * Error messages are metadata too: names, classifications and URL paths are
 * useful; embedded request bodies or provider payload echoes are not.
 */
export function describeDiagnosticError(error: unknown): DiagnosticErrorDescriptor {
  if (error instanceof Error) {
    const code = "code" in error && typeof error.code === "string" ? error.code : null
    return {
      errorName: sanitizeDiagnosticText(error.name || "Error"),
      errorCode: code === null ? null : sanitizeDiagnosticText(code),
      errorMessage: sanitizeDiagnosticText(error.message || "Error"),
    }
  }
  if (typeof error === "string") {
    return {
      errorName: "Error",
      errorCode: null,
      errorMessage: sanitizeDiagnosticText(error),
    }
  }
  return {
    errorName: "UnknownError",
    errorCode: null,
    errorMessage: "Unknown error",
  }
}

/** Re-apply the privacy filters to an event that was persisted earlier. */
export function sanitizeDiagnosticEvent(event: DiagnosticEvent): DiagnosticEvent {
  return {
    id: truncateDiagnosticText(sanitizeDiagnosticText(event.id), 80),
    timestamp: truncateDiagnosticText(event.timestamp, 40),
    level: event.level,
    scope: event.scope,
    code: truncateDiagnosticText(sanitizeDiagnosticText(event.code), 60),
    message: sanitizeDiagnosticMessage(event.message),
    traceId:
      event.traceId === null
        ? null
        : truncateDiagnosticText(sanitizeDiagnosticText(event.traceId), 80),
    data: sanitizeDiagnosticData(event.data),
  }
}

export function isDiagnosticLevel(value: unknown): value is DiagnosticLevel {
  return typeof value === "string" && (DIAGNOSTIC_LEVELS as readonly string[]).includes(value)
}

export function isDiagnosticScope(value: unknown): value is DiagnosticScope {
  return typeof value === "string" && (DIAGNOSTIC_SCOPES as readonly string[]).includes(value)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Parse and sanitize an untrusted event shape (JSONL line, HTTP batch member).
 * Returns `null` for anything that is not a complete diagnostic event.
 */
export function parseDiagnosticEvent(value: unknown): DiagnosticEvent | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const id = typeof value.id === "string" ? value.id.trim() : ""
  if (id.length === 0) {
    return null
  }
  const timestampValue = typeof value.timestamp === "string" ? value.timestamp : ""
  const timestampMs = Date.parse(timestampValue)
  if (!Number.isFinite(timestampMs)) {
    return null
  }
  if (!isDiagnosticLevel(value.level) || !isDiagnosticScope(value.scope)) {
    return null
  }
  const code = typeof value.code === "string" ? value.code.trim() : ""
  if (code.length === 0) {
    return null
  }
  const rawData = isPlainRecord(value.data) ? value.data : {}
  const data: Record<string, DiagnosticDataValue> = {}
  for (const [key, raw] of Object.entries(rawData)) {
    if (
      typeof raw === "string" ||
      typeof raw === "number" ||
      typeof raw === "boolean" ||
      raw === null
    ) {
      data[key] = raw
    }
  }
  return sanitizeDiagnosticEvent({
    id,
    timestamp: new Date(timestampMs).toISOString(),
    level: value.level,
    scope: value.scope,
    code,
    message: typeof value.message === "string" ? value.message : null,
    traceId: typeof value.traceId === "string" && value.traceId.length > 0 ? value.traceId : null,
    data,
  })
}

/** UTC day stamp used by daily JSONL log file names. */
export function diagnosticLogDateStamp(date: Date = new Date()): string {
  const year = String(date.getUTCFullYear()).padStart(4, "0")
  const month = String(date.getUTCMonth() + 1).padStart(2, "0")
  const day = String(date.getUTCDate()).padStart(2, "0")
  return `${year}${month}${day}`
}

/**
 * Daily JSONL file name; segment 0 has no suffix, later 5 MB segments use
 * `-01`, `-02`, … so lexical order matches chronological order.
 */
export function diagnosticLogFileName(
  source: DiagnosticLogSource,
  date: Date = new Date(),
  segment = 0
): string {
  const stamp = diagnosticLogDateStamp(date)
  return segment <= 0
    ? `${source}-${stamp}.jsonl`
    : `${source}-${stamp}-${String(segment).padStart(2, "0")}.jsonl`
}

export type DiagnosticLogFileDescriptor = {
  readonly source: DiagnosticLogSource
  readonly dateStamp: string
  readonly segment: number
}

export function parseDiagnosticLogFileName(name: string): DiagnosticLogFileDescriptor | null {
  const match = LOG_FILE_NAME_PATTERN.exec(name)
  if (!match) {
    return null
  }
  const source = match[1] as DiagnosticLogSource
  const dateStamp = match[2] ?? ""
  const segment = match[3] ? Number.parseInt(match[3], 10) : 0
  return { source, dateStamp, segment }
}
