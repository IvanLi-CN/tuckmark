import type { DiagnosticData, DiagnosticDataValue, DiagnosticEvent } from "./types.js"

const MAX_STRING_LENGTH = 160
const MAX_URL_LENGTH = 200

/**
 * Keys that name content, credentials or free-form payloads. A call site may
 * pass only allowlisted metadata; this is the last guard before an event is
 * stored or exported.
 */
const DENIED_KEYS = new Set([
  "apikey",
  "api_key",
  "authorization",
  "auth",
  "bearer",
  "cookie",
  "cookies",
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
  /(api[-_]?key|agent[-_]?import[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|password|credential|prompt|transcript|payload|content|request[-_]?body|response[-_]?body)$/i

const SECRET_VALUE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{4,}/g, "sk-[redacted]"],
  [/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "credential [redacted]"],
  [/((?:x-tuckmark-agent-import-key|api[-_ ]?key)\s*[:=]\s*)[^\s,;"']+/gi, "$1[redacted]"],
  [/(\/\/)[^/@\s]+@/g, "$1[redacted]@"],
]

const ABSOLUTE_PATH_PATTERN =
  /(^|[\s"'(=:,;[])(?:\/(?:Users|home|root|private|tmp|var|etc|opt|usr|mnt|Volumes)\/[^\s"'()[\]:,;]+)/gu
const WINDOWS_PATH_PATTERN = /(^|[\s"'(=:,;[])[A-Za-z]:\\[^\s"'()[\]:,;]+/gu
const URL_IN_TEXT_PATTERN = /\bhttps?:\/\/[^\s"'<>]+/gi

export function truncateDiagnosticText(value: string, maxLength = MAX_STRING_LENGTH): string {
  const collapsed = value.replace(/\s+/gu, " ").trim()
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength)}…` : collapsed
}

/**
 * Strip query, fragment and userinfo from anything URL-shaped. The route or API
 * path stays useful; the secret-carrying parts do not.
 */
export function sanitizeDiagnosticUrl(value: string): string {
  const withoutFragment = value.split("#")[0] ?? value
  const withoutQuery = withoutFragment.split("?")[0] ?? withoutFragment
  const withoutUserInfo = withoutQuery.replace(/\/\/[^/@\s]*@/u, "//")
  return truncateDiagnosticText(withoutUserInfo, MAX_URL_LENGTH)
}

function redactSecretValues(value: string): string {
  let next = value
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    next = next.replace(pattern, replacement)
  }
  return next
    .replace(URL_IN_TEXT_PATTERN, (match) => sanitizeDiagnosticUrl(match))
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
    id: truncateDiagnosticText(event.id, 80),
    timestamp: truncateDiagnosticText(event.timestamp, 40),
    level: event.level,
    scope: event.scope,
    code: truncateDiagnosticText(event.code, 60),
    message: sanitizeDiagnosticMessage(event.message),
    traceId: event.traceId === null ? null : truncateDiagnosticText(event.traceId, 80),
    data: sanitizeDiagnosticData(event.data),
  }
}
