import type { Stats } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_SCOPES,
  DIAGNOSTICS_BUNDLE_SCHEMA,
  DIAGNOSTICS_ENVIRONMENT_FILE,
  DIAGNOSTICS_ENVIRONMENT_SCHEMA,
  DIAGNOSTICS_EVENTS_FILE,
  DIAGNOSTICS_MANIFEST_FILE,
  DIAGNOSTICS_SERVER_EVENTS_FILE,
  type DiagnosticEvent,
  type DiagnosticLevel,
  type DiagnosticScope,
  isDiagnosticLevel,
  parseDiagnosticEvent,
  sanitizeDiagnosticEvent,
  sanitizeDiagnosticKey,
  sanitizeDiagnosticText,
  sanitizeDiagnosticUrl,
} from "@tuckmark/core"
import { Unzip, UnzipInflate, UnzipPassThrough, unzipSync } from "fflate"

export const DIAGNOSTICS_CLI_MAX_INPUT_BYTES = 50 * 1024 * 1024
export const DIAGNOSTICS_CLI_MAX_MEMBER_BYTES = 20 * 1024 * 1024
export const DIAGNOSTICS_CLI_MAX_EVENTS = 100_000
export const DIAGNOSTICS_QUERY_DEFAULT_LIMIT = 200
export const DIAGNOSTICS_QUERY_MAX_LIMIT = 5000
export const DIAGNOSTICS_SUMMARY_ERROR_GROUP_LIMIT = 20

const DIAGNOSTICS_SELECTED_ZIP_MEMBERS = new Set([
  DIAGNOSTICS_MANIFEST_FILE,
  DIAGNOSTICS_ENVIRONMENT_FILE,
  DIAGNOSTICS_EVENTS_FILE,
  DIAGNOSTICS_SERVER_EVENTS_FILE,
])

const ISO_8601_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/u

const SUMMARY_SCHEMA = "tuckmark.diagnostics-summary.v1"
const QUERY_SCHEMA = "tuckmark.diagnostics-query.v1"
const MANIFEST_SCHEMA = "tuckmark.diagnostics-manifest.v1"

type JsonObject = Record<string, unknown>

export type DiagnosticsManifest = JsonObject & { readonly schema: string }
export type DiagnosticsEnvironment = JsonObject & { readonly schema: string }

export type DiagnosticsInputKind = "zip" | "jsonl"

export type LoadedDiagnostics = {
  readonly kind: DiagnosticsInputKind
  readonly filePath: string
  readonly manifest: DiagnosticsManifest | null
  readonly environment: DiagnosticsEnvironment | null
  readonly events: readonly DiagnosticEvent[]
  readonly primaryEventCount: number
  readonly serverEventCount: number
  readonly duplicateEventCount: number
  readonly skippedLines: number
}

export type DiagnosticsSummaryManifest = {
  readonly schema: string
  readonly createdAt: string | null
  readonly appVersion: string | null
  readonly buildRef: string | null
  readonly surface: string | null
  readonly mode: string | null
  readonly route: string | null
  readonly eventCount: number | null
  readonly serverEvents: string | null
  readonly serverEventCount: number | null
  readonly oldestEventAt: string | null
  readonly newestEventAt: string | null
  readonly persistence: {
    readonly mode: string | null
    readonly reason: string | null
  } | null
  readonly retention: {
    readonly maxEvents: number | null
    readonly maxAgeMs: number | null
    readonly maxBytes: number | null
  } | null
}

export type DiagnosticsSummaryEnvironment = {
  readonly schema: string
  readonly capturedAt: string | null
  readonly appVersion: string | null
  readonly buildRef: string | null
  readonly surface: string | null
  readonly mode: string | null
  readonly route: string | null
  readonly language: string | null
  readonly timezone: string | null
  readonly platform: string | null
  readonly online: boolean | null
  readonly displayMode: string | null
}

export type DiagnosticsGroup = {
  readonly code: string
  readonly scope: string
  readonly level: DiagnosticLevel
  readonly count: number
  readonly firstTimestamp: string
  readonly lastTimestamp: string
  readonly latestMessage: string | null
}

export type DiagnosticsSummary = {
  readonly schema: typeof SUMMARY_SCHEMA
  readonly source: { readonly kind: DiagnosticsInputKind }
  readonly manifest: DiagnosticsSummaryManifest | null
  readonly environment: DiagnosticsSummaryEnvironment | null
  readonly eventCount: number
  readonly primaryEventCount: number
  readonly serverEventCount: number
  readonly duplicateEventCount: number
  readonly skippedLines: number
  readonly levelCounts: Readonly<Record<DiagnosticLevel, number>>
  readonly scopeCounts: Readonly<Record<DiagnosticScope, number>>
  readonly firstTimestamp: string | null
  readonly lastTimestamp: string | null
  readonly errorGroupCount: number
  readonly errorGroupsLimit: number
  readonly errorGroups: readonly DiagnosticsGroup[]
  readonly omittedErrorGroups: number
  readonly warningGroupCount: number
  readonly warningGroupsLimit: number
  readonly warningGroups: readonly DiagnosticsGroup[]
  readonly omittedWarningGroups: number
}

export type DiagnosticsQueryOptions = {
  readonly level?: string
  readonly code?: string
  readonly since?: string
  readonly trace?: string
  readonly limit?: string | number
}

export type NormalizedDiagnosticsQuery = {
  readonly level: DiagnosticLevel | null
  readonly code: string | null
  readonly since: string | null
  readonly sinceMs: number | null
  readonly trace: string | null
  readonly limit: number
}

export type DiagnosticsQueryResult = {
  readonly schema: typeof QUERY_SCHEMA
  readonly source: { readonly kind: DiagnosticsInputKind }
  readonly filters: {
    readonly level: DiagnosticLevel | null
    readonly code: string | null
    readonly since: string | null
    readonly trace: string | null
  }
  readonly limit: number
  readonly total: number
  readonly returned: number
  readonly truncated: boolean
  readonly skippedLines: number
  readonly events: readonly DiagnosticEvent[]
}

export type DiagnosticsManifestOutput = {
  readonly schema: typeof MANIFEST_SCHEMA
  readonly source: { readonly kind: DiagnosticsInputKind }
  readonly manifest: DiagnosticsManifest
  readonly environment: DiagnosticsEnvironment
}

export type DiagnosticsCommandIo = {
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
}

export class DiagnosticsCliError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DiagnosticsCliError"
  }
}

export function diagnosticsHelpText(): string {
  return [
    "tuckmark diagnostics commands:",
    "  tuckmark diagnostics summary --file <bundle.zip|events.jsonl> [--json]",
    "  tuckmark diagnostics query --file <bundle.zip|events.jsonl> [--level <level>] [--code <prefix>] [--since <iso>] [--trace <id>] [--limit <n>] [--json]",
    "  tuckmark diagnostics manifest --file <bundle.zip> [--json]",
  ].join("\n")
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Recursively redact credentials, paths and denied keys in untrusted JSON metadata. */
function sanitizeDiagnosticsJson(value: unknown): unknown {
  if (typeof value === "string") {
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
  if (Array.isArray(value)) {
    return value
      .map((entry) => sanitizeDiagnosticsJson(entry))
      .filter((entry) => entry !== undefined)
  }
  if (isPlainObject(value)) {
    const result: JsonObject = {}
    for (const [rawKey, rawValue] of Object.entries(value)) {
      const key = sanitizeDiagnosticKey(rawKey)
      if (key === null) {
        continue
      }
      const sanitized = sanitizeDiagnosticsJson(rawValue)
      if (sanitized !== undefined) {
        result[key] = sanitized
      }
    }
    return result
  }
  return undefined
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim()
  }
  return String(error)
}

function hasZipMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return false
  }
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[2] === 0x05 && bytes[3] === 0x06) ||
    (bytes[2] === 0x07 && bytes[3] === 0x08)
  )
}

function firstContentByte(bytes: Uint8Array): number | null {
  let index = 0
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    index = 3
  }
  for (; index < bytes.length; index += 1) {
    const byte = bytes[index]
    if (byte === undefined) {
      return null
    }
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      continue
    }
    return byte
  }
  return null
}

function detectInputKind(bytes: Uint8Array, filePath: string): DiagnosticsInputKind {
  if (hasZipMagic(bytes)) {
    return "zip"
  }
  const extension = path.extname(filePath).toLowerCase()
  if (extension === ".zip") {
    throw new DiagnosticsCliError(
      `Invalid diagnostics bundle ZIP: ${filePath} does not start with a ZIP archive header.`
    )
  }
  if (extension === ".jsonl" || extension === ".ndjson") {
    return "jsonl"
  }
  if (firstContentByte(bytes) === 0x7b) {
    return "jsonl"
  }
  throw new DiagnosticsCliError(
    `Unsupported diagnostics file type: ${filePath}. Expected a diagnostics bundle .zip or a .jsonl log file.`
  )
}

function decodeUtf8(bytes: Uint8Array, label: string): string {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  } catch {
    throw new DiagnosticsCliError(`Invalid diagnostics input: ${label} is not valid UTF-8.`)
  }
}

function parseJsonObject(bytes: Uint8Array, label: string): JsonObject {
  const text = decodeUtf8(bytes, label)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new DiagnosticsCliError(`Invalid ${label}: not valid JSON.`)
  }
  if (!isPlainObject(parsed)) {
    throw new DiagnosticsCliError(`Invalid ${label}: expected a JSON object.`)
  }
  return parsed
}

type JsonlParseState = {
  skippedLines: number
  parsedEvents: number
}

function parseJsonlEvents(text: string, label: string, state: JsonlParseState): DiagnosticEvent[] {
  const events: DiagnosticEvent[] = []
  let localSkipped = 0
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line.length === 0) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      localSkipped += 1
      continue
    }
    const event = parseDiagnosticEvent(parsed)
    if (!event) {
      localSkipped += 1
      continue
    }
    if (state.parsedEvents >= DIAGNOSTICS_CLI_MAX_EVENTS) {
      throw new DiagnosticsCliError(
        `Diagnostics input contains more than ${DIAGNOSTICS_CLI_MAX_EVENTS} events; refusing to load it.`
      )
    }
    state.parsedEvents += 1
    events.push(sanitizeDiagnosticEvent(event))
  }
  state.skippedLines += localSkipped
  if (events.length === 0 && localSkipped > 0) {
    throw new DiagnosticsCliError(
      `No valid diagnostic events found in ${label}; ${localSkipped} malformed line(s) were skipped.`
    )
  }
  return events
}

function compareStrings(left: string, right: string): number {
  if (left === right) {
    return 0
  }
  return left < right ? -1 : 1
}

function compareDiagnosticEvents(left: DiagnosticEvent, right: DiagnosticEvent): number {
  return compareStrings(left.timestamp, right.timestamp) || compareStrings(left.id, right.id)
}

function zipSizeLimitError(): DiagnosticsCliError {
  return new DiagnosticsCliError(
    `Diagnostics bundle is too large: selected members exceed the ${DIAGNOSTICS_CLI_MAX_MEMBER_BYTES / (1024 * 1024)} MB limit.`
  )
}

/**
 * Validate the central directory and collect declared selected-member sizes
 * without extracting anything. Extraction uses streaming output limits instead
 * of trusting these sizes.
 */
function readSelectedZipDeclaredSizes(bytes: Uint8Array): Map<string, number> {
  const declaredSizes = new Map<string, number>()
  let selectedBytes = 0
  try {
    unzipSync(bytes, {
      filter: (file) => {
        if (!DIAGNOSTICS_SELECTED_ZIP_MEMBERS.has(file.name)) {
          return false
        }
        if (!Number.isFinite(file.originalSize) || file.originalSize < 0) {
          throw new DiagnosticsCliError(
            `Invalid diagnostics bundle ZIP: member ${file.name} has an invalid size.`
          )
        }
        selectedBytes += file.originalSize
        if (selectedBytes > DIAGNOSTICS_CLI_MAX_MEMBER_BYTES) {
          throw zipSizeLimitError()
        }
        declaredSizes.set(file.name, file.originalSize)
        return false
      },
    })
  } catch (error) {
    if (error instanceof DiagnosticsCliError) {
      throw error
    }
    throw new DiagnosticsCliError(`Invalid diagnostics bundle ZIP: ${errorDetail(error)}`)
  }
  return declaredSizes
}

function extractSelectedZipMembers(
  bytes: Uint8Array,
  declaredSizes: ReadonlyMap<string, number>
): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {}
  let actualBytes = 0
  let failure: DiagnosticsCliError | null = null
  const unzip = new Unzip()
  unzip.register(UnzipPassThrough)
  unzip.register(UnzipInflate)
  unzip.onfile = (file) => {
    if (failure !== null || !DIAGNOSTICS_SELECTED_ZIP_MEMBERS.has(file.name)) {
      return
    }
    const declaredSize = declaredSizes.get(file.name)
    if (declaredSize === undefined) {
      failure = new DiagnosticsCliError(
        `Invalid diagnostics bundle ZIP: member ${file.name} is missing from the central directory.`
      )
      return
    }
    const chunks: Uint8Array[] = []
    let fileBytes = 0
    file.ondata = (error, chunk, final) => {
      if (failure !== null) {
        return
      }
      if (error) {
        failure = new DiagnosticsCliError(`Invalid diagnostics bundle ZIP: ${errorDetail(error)}`)
        return
      }
      fileBytes += chunk.length
      actualBytes += chunk.length
      if (actualBytes > DIAGNOSTICS_CLI_MAX_MEMBER_BYTES) {
        failure = zipSizeLimitError()
        file.terminate()
        return
      }
      if (chunk.length > 0) {
        chunks.push(chunk)
      }
      if (!final) {
        return
      }
      if (fileBytes !== declaredSize) {
        failure = new DiagnosticsCliError(
          `Invalid diagnostics bundle ZIP: member ${file.name} size does not match its central directory entry.`
        )
        return
      }
      const merged = new Uint8Array(fileBytes)
      let offset = 0
      for (const part of chunks) {
        merged.set(part, offset)
        offset += part.length
      }
      files[file.name] = merged
    }
    file.start()
  }
  try {
    unzip.push(bytes, true)
  } catch (error) {
    if (error instanceof DiagnosticsCliError) {
      throw error
    }
    throw new DiagnosticsCliError(`Invalid diagnostics bundle ZIP: ${errorDetail(error)}`)
  }
  if (failure !== null) {
    throw failure
  }
  return files
}

function finalizeLoaded(input: {
  kind: DiagnosticsInputKind
  filePath: string
  manifest: DiagnosticsManifest | null
  environment: DiagnosticsEnvironment | null
  primaryEvents: readonly DiagnosticEvent[]
  serverEvents: readonly DiagnosticEvent[]
  skippedLines: number
}): LoadedDiagnostics {
  const seenIds = new Set<string>()
  const events: DiagnosticEvent[] = []
  let duplicateEventCount = 0
  for (const event of [...input.primaryEvents, ...input.serverEvents]) {
    const sanitized = sanitizeDiagnosticEvent(event)
    if (seenIds.has(sanitized.id)) {
      duplicateEventCount += 1
      continue
    }
    seenIds.add(sanitized.id)
    events.push(sanitized)
  }
  events.sort(compareDiagnosticEvents)
  return {
    kind: input.kind,
    filePath: input.filePath,
    manifest: input.manifest,
    environment: input.environment,
    events,
    primaryEventCount: input.primaryEvents.length,
    serverEventCount: input.serverEvents.length,
    duplicateEventCount,
    skippedLines: input.skippedLines,
  }
}

function loadZipBundle(bytes: Uint8Array, filePath: string): LoadedDiagnostics {
  const declaredSizes = readSelectedZipDeclaredSizes(bytes)
  const files = extractSelectedZipMembers(bytes, declaredSizes)

  const manifestBytes = files[DIAGNOSTICS_MANIFEST_FILE]
  if (!manifestBytes) {
    throw new DiagnosticsCliError(
      `Invalid diagnostics bundle: missing ${DIAGNOSTICS_MANIFEST_FILE}.`
    )
  }
  const manifestRecord = parseJsonObject(manifestBytes, DIAGNOSTICS_MANIFEST_FILE)
  const manifestSchema = manifestRecord.schema
  if (manifestSchema !== DIAGNOSTICS_BUNDLE_SCHEMA) {
    throw new DiagnosticsCliError(
      `Invalid ${DIAGNOSTICS_MANIFEST_FILE}: schema must be "${DIAGNOSTICS_BUNDLE_SCHEMA}".`
    )
  }
  const manifest = sanitizeDiagnosticsJson(manifestRecord) as DiagnosticsManifest

  const environmentBytes = files[DIAGNOSTICS_ENVIRONMENT_FILE]
  if (!environmentBytes) {
    throw new DiagnosticsCliError(
      `Invalid diagnostics bundle: missing ${DIAGNOSTICS_ENVIRONMENT_FILE}.`
    )
  }
  const environmentRecord = parseJsonObject(environmentBytes, DIAGNOSTICS_ENVIRONMENT_FILE)
  const environmentSchema = environmentRecord.schema
  if (environmentSchema !== DIAGNOSTICS_ENVIRONMENT_SCHEMA) {
    throw new DiagnosticsCliError(
      `Invalid ${DIAGNOSTICS_ENVIRONMENT_FILE}: schema must be "${DIAGNOSTICS_ENVIRONMENT_SCHEMA}".`
    )
  }
  const environment = sanitizeDiagnosticsJson(environmentRecord) as DiagnosticsEnvironment

  const eventBytes = files[DIAGNOSTICS_EVENTS_FILE]
  if (!eventBytes) {
    throw new DiagnosticsCliError(`Invalid diagnostics bundle: missing ${DIAGNOSTICS_EVENTS_FILE}.`)
  }
  const state: JsonlParseState = { skippedLines: 0, parsedEvents: 0 }
  const primaryEvents = parseJsonlEvents(
    decodeUtf8(eventBytes, DIAGNOSTICS_EVENTS_FILE),
    DIAGNOSTICS_EVENTS_FILE,
    state
  )
  const serverEventBytes = files[DIAGNOSTICS_SERVER_EVENTS_FILE]
  const serverEvents = serverEventBytes
    ? parseJsonlEvents(
        decodeUtf8(serverEventBytes, DIAGNOSTICS_SERVER_EVENTS_FILE),
        DIAGNOSTICS_SERVER_EVENTS_FILE,
        state
      )
    : []

  return finalizeLoaded({
    kind: "zip",
    filePath,
    manifest,
    environment,
    primaryEvents,
    serverEvents,
    skippedLines: state.skippedLines,
  })
}

function loadJsonlInput(bytes: Uint8Array, filePath: string): LoadedDiagnostics {
  const state: JsonlParseState = { skippedLines: 0, parsedEvents: 0 }
  const events = parseJsonlEvents(decodeUtf8(bytes, filePath), filePath, state)
  return finalizeLoaded({
    kind: "jsonl",
    filePath,
    manifest: null,
    environment: null,
    primaryEvents: events,
    serverEvents: [],
    skippedLines: state.skippedLines,
  })
}

function loadDiagnosticsBytes(bytes: Uint8Array, filePath: string): LoadedDiagnostics {
  return detectInputKind(bytes, filePath) === "zip"
    ? loadZipBundle(bytes, filePath)
    : loadJsonlInput(bytes, filePath)
}

export async function loadDiagnosticsFile(filePath: string): Promise<LoadedDiagnostics> {
  if (filePath.trim().length === 0) {
    throw new DiagnosticsCliError("Missing required flag: --file.")
  }
  const resolved = path.resolve(filePath)
  let info: Stats
  try {
    info = await stat(resolved)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT") {
      throw new DiagnosticsCliError(`Diagnostics file not found: ${filePath}`)
    }
    throw new DiagnosticsCliError(
      `Unable to read diagnostics file ${filePath}: ${errorDetail(error)}`
    )
  }
  if (!info.isFile()) {
    throw new DiagnosticsCliError(`Diagnostics path is not a regular file: ${filePath}`)
  }
  if (info.size > DIAGNOSTICS_CLI_MAX_INPUT_BYTES) {
    throw new DiagnosticsCliError(
      `Diagnostics file is too large: ${filePath} exceeds the ${DIAGNOSTICS_CLI_MAX_INPUT_BYTES / (1024 * 1024)} MB input limit.`
    )
  }
  let bytes: Uint8Array
  try {
    bytes = await readFile(resolved)
  } catch (error) {
    throw new DiagnosticsCliError(
      `Unable to read diagnostics file ${filePath}: ${errorDetail(error)}`
    )
  }
  if (bytes.byteLength > DIAGNOSTICS_CLI_MAX_INPUT_BYTES) {
    throw new DiagnosticsCliError(
      `Diagnostics file is too large: ${filePath} exceeds the ${DIAGNOSTICS_CLI_MAX_INPUT_BYTES / (1024 * 1024)} MB input limit.`
    )
  }
  return loadDiagnosticsBytes(bytes, filePath)
}

function readString(record: JsonObject | null, key: string): string | null {
  const value = record?.[key]
  return typeof value === "string" ? value : null
}

function readNumber(record: JsonObject | null, key: string): number | null {
  const value = record?.[key]
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function readBoolean(record: JsonObject | null, key: string): boolean | null {
  const value = record?.[key]
  return typeof value === "boolean" ? value : null
}

function projectManifest(manifest: DiagnosticsManifest | null): DiagnosticsSummaryManifest | null {
  if (!manifest) {
    return null
  }
  const persistenceRecord = manifest.persistence
  const persistence = isPlainObject(persistenceRecord)
    ? {
        mode: readString(persistenceRecord, "mode"),
        reason: readString(persistenceRecord, "reason"),
      }
    : null
  const retentionRecord = manifest.retention
  const retention = isPlainObject(retentionRecord)
    ? {
        maxEvents: readNumber(retentionRecord, "maxEvents"),
        maxAgeMs: readNumber(retentionRecord, "maxAgeMs"),
        maxBytes: readNumber(retentionRecord, "maxBytes"),
      }
    : null
  return sanitizeDiagnosticsJson({
    schema: manifest.schema,
    createdAt: readString(manifest, "createdAt"),
    appVersion: readString(manifest, "appVersion"),
    buildRef: readString(manifest, "buildRef"),
    surface: readString(manifest, "surface"),
    mode: readString(manifest, "mode"),
    route: readString(manifest, "route"),
    eventCount: readNumber(manifest, "eventCount"),
    serverEvents: readString(manifest, "serverEvents"),
    serverEventCount: readNumber(manifest, "serverEventCount"),
    oldestEventAt: readString(manifest, "oldestEventAt"),
    newestEventAt: readString(manifest, "newestEventAt"),
    persistence,
    retention,
  }) as DiagnosticsSummaryManifest
}

function projectEnvironment(
  environment: DiagnosticsEnvironment | null
): DiagnosticsSummaryEnvironment | null {
  if (!environment) {
    return null
  }
  return sanitizeDiagnosticsJson({
    schema: environment.schema,
    capturedAt: readString(environment, "capturedAt"),
    appVersion: readString(environment, "appVersion"),
    buildRef: readString(environment, "buildRef"),
    surface: readString(environment, "surface"),
    mode: readString(environment, "mode"),
    route: readString(environment, "route"),
    language: readString(environment, "language"),
    timezone: readString(environment, "timezone"),
    platform: readString(environment, "platform"),
    online: readBoolean(environment, "online"),
    displayMode: readString(environment, "displayMode"),
  }) as DiagnosticsSummaryEnvironment
}

function countByLevel(events: readonly DiagnosticEvent[]): Record<DiagnosticLevel, number> {
  const counts: Record<DiagnosticLevel, number> = { debug: 0, info: 0, warn: 0, error: 0 }
  for (const event of events) {
    counts[event.level] += 1
  }
  return counts
}

function countByScope(events: readonly DiagnosticEvent[]): Record<DiagnosticScope, number> {
  const counts: Record<DiagnosticScope, number> = {
    app: 0,
    route: 0,
    api: 0,
    store: 0,
    print: 0,
    assistant: 0,
    "data-dir": 0,
    pwa: 0,
  }
  for (const event of events) {
    counts[event.scope] += 1
  }
  return counts
}

type MutableGroup = {
  code: string
  scope: string
  level: DiagnosticLevel
  count: number
  firstTimestamp: string
  lastTimestamp: string
  latestMessage: string | null
}

function groupEventsByLevel(
  events: readonly DiagnosticEvent[],
  level: "warn" | "error",
  limit: number
): {
  groups: DiagnosticsGroup[]
  totalGroups: number
  omittedGroups: number
} {
  const groupsByKey = new Map<string, MutableGroup>()
  for (const event of events) {
    if (event.level !== level) {
      continue
    }
    const key = `${event.code}\u0000${event.scope}\u0000${event.level}`
    const existing = groupsByKey.get(key)
    if (!existing) {
      groupsByKey.set(key, {
        code: event.code,
        scope: event.scope,
        level: event.level,
        count: 1,
        firstTimestamp: event.timestamp,
        lastTimestamp: event.timestamp,
        latestMessage: event.message,
      })
      continue
    }
    existing.count += 1
    if (event.timestamp < existing.firstTimestamp) {
      existing.firstTimestamp = event.timestamp
    }
    if (event.timestamp >= existing.lastTimestamp) {
      existing.lastTimestamp = event.timestamp
      existing.latestMessage = event.message
    }
  }
  const sorted = [...groupsByKey.values()].sort(
    (left, right) =>
      right.count - left.count ||
      compareStrings(right.lastTimestamp, left.lastTimestamp) ||
      compareStrings(left.code, right.code) ||
      compareStrings(left.scope, right.scope) ||
      compareStrings(left.level, right.level)
  )
  const groups = sorted.slice(0, limit)
  return {
    groups,
    totalGroups: sorted.length,
    omittedGroups: Math.max(0, sorted.length - groups.length),
  }
}

export function summarizeDiagnostics(
  loaded: LoadedDiagnostics,
  options: { errorGroupLimit?: number; warningGroupLimit?: number } = {}
): DiagnosticsSummary {
  const resolveGroupLimit = (value: number | undefined): number =>
    typeof value === "number" && Number.isInteger(value) && value > 0
      ? value
      : DIAGNOSTICS_SUMMARY_ERROR_GROUP_LIMIT
  const errorGroupLimit = resolveGroupLimit(options.errorGroupLimit)
  const warningGroupLimit = resolveGroupLimit(options.warningGroupLimit ?? options.errorGroupLimit)
  const errors = groupEventsByLevel(loaded.events, "error", errorGroupLimit)
  const warnings = groupEventsByLevel(loaded.events, "warn", warningGroupLimit)
  return {
    schema: SUMMARY_SCHEMA,
    source: { kind: loaded.kind },
    manifest: projectManifest(loaded.manifest),
    environment: projectEnvironment(loaded.environment),
    eventCount: loaded.events.length,
    primaryEventCount: loaded.primaryEventCount,
    serverEventCount: loaded.serverEventCount,
    duplicateEventCount: loaded.duplicateEventCount,
    skippedLines: loaded.skippedLines,
    levelCounts: countByLevel(loaded.events),
    scopeCounts: countByScope(loaded.events),
    firstTimestamp: loaded.events[0]?.timestamp ?? null,
    lastTimestamp: loaded.events[loaded.events.length - 1]?.timestamp ?? null,
    errorGroupCount: errors.totalGroups,
    errorGroupsLimit: errorGroupLimit,
    errorGroups: errors.groups,
    omittedErrorGroups: errors.omittedGroups,
    warningGroupCount: warnings.totalGroups,
    warningGroupsLimit: warningGroupLimit,
    warningGroups: warnings.groups,
    omittedWarningGroups: warnings.omittedGroups,
  }
}

function displayValue(value: unknown, fallback = "unknown"): string {
  if (value === null || value === undefined || value === "") {
    return fallback
  }
  if (typeof value === "string") {
    const sanitized = sanitizeDiagnosticText(value)
    return sanitized.length > 0 ? sanitized : fallback
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  return fallback
}

function formatPersistenceSummary(persistence: DiagnosticsSummaryManifest["persistence"]): string {
  if (!persistence) {
    return "unknown"
  }
  const mode = displayValue(persistence.mode)
  const reason =
    persistence.reason === null || persistence.reason.length === 0
      ? null
      : displayValue(persistence.reason)
  return reason ? `${mode} (${reason})` : mode
}

function formatSummaryManifestLine(manifest: DiagnosticsSummaryManifest | null): string {
  if (!manifest) {
    return "none (raw JSONL log)"
  }
  return [
    `schema=${displayValue(manifest.schema)}`,
    `createdAt=${displayValue(manifest.createdAt)}`,
    `appVersion=${displayValue(manifest.appVersion)}`,
    `buildRef=${displayValue(manifest.buildRef)}`,
    `surface=${displayValue(manifest.surface)}`,
    `mode=${displayValue(manifest.mode)}`,
    `route=${displayValue(manifest.route)}`,
    `eventCount=${displayValue(manifest.eventCount)}`,
    `serverEvents=${displayValue(manifest.serverEvents)}`,
    `serverEventCount=${displayValue(manifest.serverEventCount)}`,
    `persistence=${formatPersistenceSummary(manifest.persistence)}`,
  ].join(" ")
}

function formatSummaryEnvironmentLine(environment: DiagnosticsSummaryEnvironment | null): string {
  if (!environment) {
    return "none (raw JSONL log)"
  }
  return [
    `schema=${displayValue(environment.schema)}`,
    `capturedAt=${displayValue(environment.capturedAt)}`,
    `appVersion=${displayValue(environment.appVersion)}`,
    `buildRef=${displayValue(environment.buildRef)}`,
    `surface=${displayValue(environment.surface)}`,
    `mode=${displayValue(environment.mode)}`,
    `route=${displayValue(environment.route)}`,
    `language=${displayValue(environment.language)}`,
    `timezone=${displayValue(environment.timezone)}`,
    `platform=${displayValue(environment.platform)}`,
    `online=${displayValue(environment.online)}`,
    `displayMode=${displayValue(environment.displayMode)}`,
  ].join(" ")
}

export function formatDiagnosticsSummaryText(summary: DiagnosticsSummary): string {
  const lines: string[] = []
  lines.push(`Source: ${summary.source.kind === "zip" ? "bundle zip" : "raw JSONL log"}`)
  lines.push(`Manifest: ${formatSummaryManifestLine(summary.manifest)}`)
  lines.push(`Environment: ${formatSummaryEnvironmentLine(summary.environment)}`)
  lines.push(
    `Events: ${summary.eventCount} total (primary=${summary.primaryEventCount}, server=${summary.serverEventCount}, duplicates=${summary.duplicateEventCount}, skippedLines=${summary.skippedLines})`
  )
  lines.push(
    `Levels: ${DIAGNOSTIC_LEVELS.map((level) => `${level}=${summary.levelCounts[level]}`).join(" ")}`
  )
  lines.push(
    `Scopes: ${DIAGNOSTIC_SCOPES.map((scope) => `${scope}=${summary.scopeCounts[scope]}`).join(" ")}`
  )
  lines.push(`Range: ${summary.firstTimestamp ?? "none"} .. ${summary.lastTimestamp ?? "none"}`)
  lines.push(
    ...formatSummaryGroupSection({
      label: "Errors",
      noun: "error",
      groups: summary.errorGroups,
      totalGroups: summary.errorGroupCount,
      limit: summary.errorGroupsLimit,
      omittedGroups: summary.omittedErrorGroups,
      emptyMessage: "no error-level events",
    }),
    ...formatSummaryGroupSection({
      label: "Warnings",
      noun: "warning",
      groups: summary.warningGroups,
      totalGroups: summary.warningGroupCount,
      limit: summary.warningGroupsLimit,
      omittedGroups: summary.omittedWarningGroups,
      emptyMessage: "no warning-level events",
    })
  )
  return lines.join("\n")
}

function formatSummaryGroupSection(input: {
  label: string
  noun: string
  groups: readonly DiagnosticsGroup[]
  totalGroups: number
  limit: number
  omittedGroups: number
  emptyMessage: string
}): string[] {
  const lines = [
    `${input.label}: ${input.totalGroups} group(s) total, showing ${input.groups.length} (limit ${input.limit})`,
  ]
  if (input.groups.length === 0) {
    lines.push(`  ${input.emptyMessage}`)
  } else {
    for (const group of input.groups) {
      lines.push(
        `  ${group.count}x ${group.level} ${group.scope}/${group.code} first=${group.firstTimestamp} last=${group.lastTimestamp} latest=${group.latestMessage === null ? "null" : JSON.stringify(group.latestMessage)}`
      )
    }
  }
  if (input.omittedGroups > 0) {
    lines.push(`  ... ${input.omittedGroups} more ${input.noun} group(s) omitted`)
  }
  return lines
}

function formatManifestFiles(manifest: JsonObject): string {
  const files = manifest.files
  if (!Array.isArray(files) || files.length === 0) {
    return "none"
  }
  const entries: string[] = []
  for (const entry of files) {
    if (!isPlainObject(entry)) {
      continue
    }
    const entryPath = readString(entry, "path")
    const bytes = readNumber(entry, "bytes")
    if (!entryPath) {
      continue
    }
    entries.push(`${displayValue(entryPath)}=${bytes === null ? "?" : `${bytes}B`}`)
  }
  return entries.length > 0 ? entries.join(", ") : "none"
}

function formatRawPersistence(manifest: JsonObject): string {
  const value = manifest.persistence
  if (!isPlainObject(value)) {
    return "unknown"
  }
  const mode = displayValue(readString(value, "mode"))
  const reason = readString(value, "reason")
  return reason && reason.length > 0 ? `${mode} (${displayValue(reason)})` : mode
}

function formatRawRetention(manifest: JsonObject): string {
  const value = manifest.retention
  if (!isPlainObject(value)) {
    return "unknown"
  }
  const maxEvents = readNumber(value, "maxEvents")
  const maxAgeMs = readNumber(value, "maxAgeMs")
  const maxBytes = readNumber(value, "maxBytes")
  const days = maxAgeMs === null ? "unknown" : String(Math.round(maxAgeMs / 86_400_000))
  const mb = maxBytes === null ? "unknown" : String(Math.round(maxBytes / (1024 * 1024)))
  return `${displayValue(maxEvents)} events / ${days} days / ~${mb} MB`
}

function formatViewport(environment: JsonObject): string {
  const viewport = environment.viewport
  if (!isPlainObject(viewport)) {
    return "unknown"
  }
  const width = readNumber(viewport, "width")
  const height = readNumber(viewport, "height")
  if (width === null || height === null) {
    return "unknown"
  }
  return `${width}x${height}`
}

export function formatDiagnosticsManifestText(
  manifest: DiagnosticsManifest,
  environment: DiagnosticsEnvironment
): string {
  const lines: string[] = []
  lines.push("Bundle manifest:")
  lines.push(`  schema: ${displayValue(manifest.schema)}`)
  lines.push(`  createdAt: ${displayValue(readString(manifest, "createdAt"))}`)
  lines.push(
    `  appVersion: ${displayValue(readString(manifest, "appVersion"))}; buildRef: ${displayValue(readString(manifest, "buildRef"))}`
  )
  lines.push(
    `  surface: ${displayValue(readString(manifest, "surface"))}; mode: ${displayValue(readString(manifest, "mode"))}`
  )
  lines.push(`  route: ${displayValue(readString(manifest, "route"))}`)
  lines.push(
    `  eventCount: ${displayValue(readNumber(manifest, "eventCount"))}; serverEvents: ${displayValue(readString(manifest, "serverEvents"))}; serverEventCount: ${displayValue(readNumber(manifest, "serverEventCount"))}`
  )
  lines.push(
    `  oldestEventAt: ${displayValue(readString(manifest, "oldestEventAt"))}; newestEventAt: ${displayValue(readString(manifest, "newestEventAt"))}`
  )
  lines.push(`  persistence: ${formatRawPersistence(manifest)}`)
  lines.push(`  retention: ${formatRawRetention(manifest)}`)
  lines.push(`  files: ${formatManifestFiles(manifest)}`)
  lines.push("Environment:")
  lines.push(`  schema: ${displayValue(environment.schema)}`)
  lines.push(`  capturedAt: ${displayValue(readString(environment, "capturedAt"))}`)
  lines.push(
    `  appVersion: ${displayValue(readString(environment, "appVersion"))}; buildRef: ${displayValue(readString(environment, "buildRef"))}`
  )
  lines.push(
    `  surface: ${displayValue(readString(environment, "surface"))}; mode: ${displayValue(readString(environment, "mode"))}`
  )
  lines.push(`  route: ${displayValue(readString(environment, "route"))}`)
  lines.push(
    `  language: ${displayValue(readString(environment, "language"))}; timezone: ${displayValue(readString(environment, "timezone"))}`
  )
  lines.push(`  userAgent: ${displayValue(readString(environment, "userAgent"))}`)
  lines.push(
    `  platform: ${displayValue(readString(environment, "platform"))}; online: ${displayValue(readBoolean(environment, "online"))}; displayMode: ${displayValue(readString(environment, "displayMode"))}`
  )
  lines.push(
    `  viewport: ${formatViewport(environment)}; devicePixelRatio: ${displayValue(readNumber(environment, "devicePixelRatio"))}`
  )
  return lines.join("\n")
}

export function buildDiagnosticsManifestOutput(
  loaded: LoadedDiagnostics
): DiagnosticsManifestOutput {
  if (loaded.kind !== "zip" || loaded.manifest === null || loaded.environment === null) {
    throw new DiagnosticsCliError(
      `Diagnostics input "${loaded.filePath}" is a raw JSONL log and has no bundle manifest or environment. Use "tuckmark diagnostics summary" or "query" for raw JSONL logs.`
    )
  }
  return {
    schema: MANIFEST_SCHEMA,
    source: { kind: loaded.kind },
    manifest: sanitizeDiagnosticsJson(loaded.manifest) as DiagnosticsManifest,
    environment: sanitizeDiagnosticsJson(loaded.environment) as DiagnosticsEnvironment,
  }
}

function normalizeSince(raw: string): { since: string; sinceMs: number } {
  const value = raw.trim()
  if (!ISO_8601_PATTERN.test(value)) {
    throw new DiagnosticsCliError(`Invalid --since value "${raw}": expected an ISO-8601 timestamp.`)
  }
  const sinceMs = Date.parse(value)
  if (!Number.isFinite(sinceMs)) {
    throw new DiagnosticsCliError(`Invalid --since value "${raw}": expected an ISO-8601 timestamp.`)
  }
  return { since: new Date(sinceMs).toISOString(), sinceMs }
}

function normalizeLimit(raw: string | number | undefined): number {
  if (raw === undefined) {
    return DIAGNOSTICS_QUERY_DEFAULT_LIMIT
  }
  let value: number
  if (typeof raw === "number") {
    value = raw
  } else {
    if (!/^[1-9]\d*$/u.test(raw)) {
      throw new DiagnosticsCliError(
        `Invalid --limit value "${raw}": expected a positive integer up to ${DIAGNOSTICS_QUERY_MAX_LIMIT}.`
      )
    }
    value = Number(raw)
  }
  if (!Number.isInteger(value) || value < 1 || value > DIAGNOSTICS_QUERY_MAX_LIMIT) {
    throw new DiagnosticsCliError(
      `Invalid --limit value "${String(raw)}": expected a positive integer up to ${DIAGNOSTICS_QUERY_MAX_LIMIT}.`
    )
  }
  return value
}

export function normalizeDiagnosticsQuery(
  options: DiagnosticsQueryOptions = {}
): NormalizedDiagnosticsQuery {
  let level: DiagnosticLevel | null = null
  if (options.level !== undefined) {
    if (!isDiagnosticLevel(options.level)) {
      throw new DiagnosticsCliError(
        `Invalid --level value "${options.level}": expected debug, info, warn, or error.`
      )
    }
    level = options.level
  }
  let code: string | null = null
  if (options.code !== undefined) {
    if (options.code.length === 0 || options.code.trim().length === 0) {
      throw new DiagnosticsCliError("Invalid --code value: prefix must not be empty.")
    }
    code = options.code
  }
  let since: string | null = null
  let sinceMs: number | null = null
  if (options.since !== undefined) {
    const normalized = normalizeSince(options.since)
    since = normalized.since
    sinceMs = normalized.sinceMs
  }
  let trace: string | null = null
  if (options.trace !== undefined) {
    if (options.trace.length === 0 || options.trace.trim().length === 0) {
      throw new DiagnosticsCliError("Invalid --trace value: trace id must not be empty.")
    }
    trace = options.trace
  }
  const limit = normalizeLimit(options.limit)
  return { level, code, since, sinceMs, trace, limit }
}

function applyDiagnosticsQuery(
  loaded: LoadedDiagnostics,
  query: NormalizedDiagnosticsQuery
): DiagnosticsQueryResult {
  const matched = loaded.events.filter((event) => {
    if (query.level !== null && event.level !== query.level) {
      return false
    }
    if (query.code !== null && !event.code.startsWith(query.code)) {
      return false
    }
    if (query.sinceMs !== null) {
      const eventMs = Date.parse(event.timestamp)
      if (!Number.isFinite(eventMs) || eventMs < query.sinceMs) {
        return false
      }
    }
    if (query.trace !== null) {
      const requestId = event.data.requestId
      if (event.traceId !== query.trace && requestId !== query.trace) {
        return false
      }
    }
    return true
  })
  const events = matched.slice(0, query.limit)
  return {
    schema: QUERY_SCHEMA,
    source: { kind: loaded.kind },
    filters: {
      level: query.level,
      code: query.code,
      since: query.since,
      trace: query.trace,
    },
    limit: query.limit,
    total: matched.length,
    returned: events.length,
    truncated: matched.length > events.length,
    skippedLines: loaded.skippedLines,
    events,
  }
}

export function queryDiagnostics(
  loaded: LoadedDiagnostics,
  options: DiagnosticsQueryOptions = {}
): DiagnosticsQueryResult {
  return applyDiagnosticsQuery(loaded, normalizeDiagnosticsQuery(options))
}

function parseDiagnosticsFlags(
  args: readonly string[],
  valueFlags: readonly string[]
): { values: Record<string, string>; json: boolean } {
  const values: Record<string, string> = {}
  let json = false
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] ?? ""
    if (token === "--json") {
      if (json) {
        throw new DiagnosticsCliError("Duplicate flag: --json.")
      }
      json = true
      continue
    }
    if (!token.startsWith("--")) {
      throw new DiagnosticsCliError(`Unexpected argument: ${token}`)
    }
    const equalsIndex = token.indexOf("=")
    const name = equalsIndex === -1 ? token : token.slice(0, equalsIndex)
    if (!valueFlags.includes(name)) {
      throw new DiagnosticsCliError(`Unknown flag: ${name}.`)
    }
    if (Object.hasOwn(values, name)) {
      throw new DiagnosticsCliError(`Duplicate flag: ${name}.`)
    }
    let value: string
    if (equalsIndex !== -1) {
      value = token.slice(equalsIndex + 1)
      if (value.length === 0) {
        throw new DiagnosticsCliError(`Missing value for ${name}.`)
      }
    } else {
      const next = args[index + 1]
      if (next === undefined || next.startsWith("--")) {
        throw new DiagnosticsCliError(`Missing value for ${name}.`)
      }
      value = next
      index += 1
    }
    values[name] = value
  }
  return { values, json }
}

function requireFileFlag(values: Record<string, string>): string {
  const filePath = values["--file"]
  if (filePath === undefined || filePath.trim().length === 0) {
    throw new DiagnosticsCliError("Missing required flag: --file.")
  }
  return filePath
}

function jsonOutput(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

type DiagnosticsCommandResult = {
  readonly stdout: string
  readonly stderr: string
}

async function executeSummaryCommand(args: readonly string[]): Promise<DiagnosticsCommandResult> {
  const { values, json } = parseDiagnosticsFlags(args, ["--file"])
  const loaded = await loadDiagnosticsFile(requireFileFlag(values))
  const summary = summarizeDiagnostics(loaded)
  if (json) {
    return { stdout: jsonOutput(summary), stderr: "" }
  }
  return { stdout: `${formatDiagnosticsSummaryText(summary)}\n`, stderr: "" }
}

async function executeQueryCommand(args: readonly string[]): Promise<DiagnosticsCommandResult> {
  const { values, json } = parseDiagnosticsFlags(args, [
    "--file",
    "--level",
    "--code",
    "--since",
    "--trace",
    "--limit",
  ])
  const filePath = requireFileFlag(values)
  const options: DiagnosticsQueryOptions = {
    ...(values["--level"] !== undefined ? { level: values["--level"] } : {}),
    ...(values["--code"] !== undefined ? { code: values["--code"] } : {}),
    ...(values["--since"] !== undefined ? { since: values["--since"] } : {}),
    ...(values["--trace"] !== undefined ? { trace: values["--trace"] } : {}),
    ...(values["--limit"] !== undefined ? { limit: values["--limit"] } : {}),
  }
  const normalized = normalizeDiagnosticsQuery(options)
  const loaded = await loadDiagnosticsFile(filePath)
  const result = applyDiagnosticsQuery(loaded, normalized)
  if (json) {
    return { stdout: jsonOutput(result), stderr: "" }
  }
  const stdout =
    result.events.length === 0
      ? ""
      : `${result.events.map((event) => JSON.stringify(event)).join("\n")}\n`
  const stderr = result.truncated
    ? `Truncated: showing ${result.returned} of ${result.total} matching events (limit ${result.limit}; max ${DIAGNOSTICS_QUERY_MAX_LIMIT}).\n`
    : ""
  return { stdout, stderr }
}

async function executeManifestCommand(args: readonly string[]): Promise<DiagnosticsCommandResult> {
  const { values, json } = parseDiagnosticsFlags(args, ["--file"])
  const loaded = await loadDiagnosticsFile(requireFileFlag(values))
  const output = buildDiagnosticsManifestOutput(loaded)
  if (json) {
    return { stdout: jsonOutput(output), stderr: "" }
  }
  return {
    stdout: `${formatDiagnosticsManifestText(output.manifest, output.environment)}\n`,
    stderr: "",
  }
}

async function executeDiagnosticsCommand(
  args: readonly string[]
): Promise<DiagnosticsCommandResult> {
  const subcommand = args[0]
  if (subcommand === undefined) {
    throw new DiagnosticsCliError("diagnostics requires a subcommand: summary, query, or manifest.")
  }
  if (subcommand === "help" || subcommand === "--help") {
    return { stdout: `${diagnosticsHelpText()}\n`, stderr: "" }
  }
  const rest = args.slice(1)
  switch (subcommand) {
    case "summary":
      return await executeSummaryCommand(rest)
    case "query":
      return await executeQueryCommand(rest)
    case "manifest":
      return await executeManifestCommand(rest)
    default:
      throw new DiagnosticsCliError(
        `Unknown diagnostics subcommand "${subcommand}". Expected summary, query, or manifest.`
      )
  }
}

const defaultDiagnosticsIo: DiagnosticsCommandIo = {
  stdout: (text) => {
    process.stdout.write(text)
  },
  stderr: (text) => {
    process.stderr.write(text)
  },
}

/**
 * Read-only diagnostics command entrypoint. Only an explicit `--file` path is
 * read; no data directory, DEVD IPC or network access is involved.
 */
export async function runDiagnosticsCommand(
  args: readonly string[],
  io: DiagnosticsCommandIo = defaultDiagnosticsIo
): Promise<number> {
  try {
    const result = await executeDiagnosticsCommand(args)
    if (result.stdout.length > 0) {
      io.stdout(result.stdout)
    }
    if (result.stderr.length > 0) {
      io.stderr(result.stderr)
    }
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    io.stderr(`${message}\n`)
    return 1
  }
}
