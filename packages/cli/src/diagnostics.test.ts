import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import type { DiagnosticEvent, DiagnosticLevel, DiagnosticScope } from "@tuckmark/core"
import { strToU8, zipSync } from "fflate"
import { afterEach, describe, expect, it } from "vitest"
import {
  DIAGNOSTICS_CLI_MAX_INPUT_BYTES,
  DIAGNOSTICS_QUERY_DEFAULT_LIMIT,
  DIAGNOSTICS_QUERY_MAX_LIMIT,
  DIAGNOSTICS_SUMMARY_ERROR_GROUP_LIMIT,
  type DiagnosticsManifestOutput,
  type DiagnosticsQueryResult,
  type DiagnosticsSummary,
  loadDiagnosticsFile,
  normalizeDiagnosticsQuery,
  runDiagnosticsCommand,
} from "./diagnostics.js"

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
const cliPath = path.join(repoRoot, "packages/cli/src/index.ts")
const cliTsconfigPath = path.join(repoRoot, "packages/cli/tsconfig.typecheck.json")

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tuckmark-cli-diagnostics-"))
  tempDirs.push(dir)
  return dir
}

function makeEvent(
  input: {
    id: string
    timestamp: string
    level: DiagnosticLevel
    scope: DiagnosticScope
    code: string
  } & Partial<Pick<DiagnosticEvent, "message" | "traceId" | "data">>
): DiagnosticEvent {
  return {
    id: input.id,
    timestamp: input.timestamp,
    level: input.level,
    scope: input.scope,
    code: input.code,
    message: input.message ?? null,
    traceId: input.traceId ?? null,
    data: input.data ?? {},
  }
}

function makeEnvironment(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "tuckmark.diagnostics-environment.v1",
    capturedAt: "2026-12-17T00:00:00.000Z",
    appVersion: "0.1.0",
    buildRef: "abc1234",
    surface: "browser-static",
    mode: "runtime",
    route: "/system",
    language: "zh-CN",
    languages: ["zh-CN"],
    userAgent: "TuckmarkTest/1.0",
    platform: "MacIntel",
    timezone: "Asia/Shanghai",
    online: true,
    displayMode: "browser",
    viewport: { width: 1184, height: 667 },
    devicePixelRatio: 2,
    ...overrides,
  }
}

function makeManifest(
  events: readonly DiagnosticEvent[],
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const levelCounts: Record<DiagnosticLevel, number> = { debug: 0, info: 0, warn: 0, error: 0 }
  const scopeCounts: Record<DiagnosticScope, number> = {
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
    levelCounts[event.level] += 1
    scopeCounts[event.scope] += 1
  }
  return {
    schema: "tuckmark.diagnostics-bundle.v1",
    createdAt: "2026-12-17T00:10:00.000Z",
    appVersion: "0.1.0",
    buildRef: "abc1234",
    surface: "browser-static",
    mode: "runtime",
    route: "/system",
    eventCount: events.length,
    serverEvents: "none",
    serverEventCount: 0,
    levelCounts,
    scopeCounts,
    oldestEventAt: events[0]?.timestamp ?? null,
    newestEventAt: events[events.length - 1]?.timestamp ?? null,
    retention: { maxEvents: 5000, maxAgeMs: 7 * 86_400_000, maxBytes: 2 * 1024 * 1024 },
    persistence: { mode: "indexeddb", reason: null },
    files: [
      { path: "environment.json", bytes: 512 },
      { path: "events.jsonl", bytes: 1024 },
      { path: "summary.md", bytes: 2048 },
    ],
    ...overrides,
  }
}

function toJsonl(events: readonly DiagnosticEvent[]): string {
  return events.length === 0 ? "" : `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
}

async function writeZip(
  dir: string,
  name: string,
  input: {
    manifest?: Record<string, unknown> | null
    environment?: Record<string, unknown> | null
    events?: string
    serverEvents?: string
    extra?: Record<string, Uint8Array>
  }
): Promise<string> {
  const files: Record<string, Uint8Array> = {
    ...(input.extra ?? {}),
  }
  if (input.manifest !== null) {
    files["manifest.json"] = strToU8(
      `${JSON.stringify(input.manifest ?? makeManifest([]), null, 2)}\n`
    )
  }
  if (input.environment !== null) {
    files["environment.json"] = strToU8(
      `${JSON.stringify(input.environment ?? makeEnvironment(), null, 2)}\n`
    )
  }
  if (input.events !== undefined) {
    files["events.jsonl"] = strToU8(input.events)
  } else {
    files["events.jsonl"] = strToU8("")
  }
  if (input.serverEvents !== undefined) {
    files["server-events.jsonl"] = strToU8(input.serverEvents)
  }
  files["summary.md"] = strToU8("# summary\n")
  const filePath = path.join(dir, name)
  await writeFile(filePath, zipSync(files, { level: 6 }))
  return filePath
}

function patchCentralDirectoryOriginalSize(
  zipBytes: Uint8Array,
  memberName: string,
  nextSize: number
): Uint8Array {
  const bytes = new Uint8Array(zipBytes)
  const view = new DataView(bytes.buffer)
  let eocd = -1
  for (let index = bytes.length - 22; index >= 0; index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      eocd = index
      break
    }
  }
  if (eocd < 0) {
    throw new Error("missing EOCD")
  }
  const entryCount = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  for (let index = 0; index < entryCount; index += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error("bad central directory header")
    }
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    if (name === memberName) {
      view.setUint32(offset + 24, nextSize, true)
      return bytes
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  throw new Error(`central directory member not found: ${memberName}`)
}

async function runDiagnostics(args: string[]) {
  const stdout: string[] = []
  const stderr: string[] = []
  const code = await runDiagnosticsCommand(args, {
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
  })
  return { code, stdout: stdout.join(""), stderr: stderr.join("") }
}

async function runCliProcess(args: string[], env: Record<string, string> = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(
      "bun",
      ["tsx", "--tsconfig", cliTsconfigPath, cliPath, ...args],
      { cwd: repoRoot, env: { ...process.env, TUCKMARK_MOCK_PRINTERS: "1", ...env } }
    )
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failure = error as Error & { code?: number; stdout?: string; stderr?: string }
    return {
      code: typeof failure.code === "number" ? failure.code : 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    }
  }
}

describe("diagnostics summary", () => {
  it("summarizes a phase 1 bundle as compact text and structured JSON", async () => {
    const dir = await createTempDir()
    const events: DiagnosticEvent[] = [
      makeEvent({
        id: "evt-1",
        timestamp: "2026-12-17T00:00:00.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
        message: "应用已启动。",
        data: { surface: "browser-static" },
      }),
      makeEvent({
        id: "evt-2",
        timestamp: "2026-12-17T00:00:01.000Z",
        level: "warn",
        scope: "api",
        code: "api.request",
        message: "API 请求失败。",
        traceId: "trace-0001",
        data: { client: "service-api", method: "GET", path: "/api/printers", status: 503 },
      }),
      makeEvent({
        id: "evt-3",
        timestamp: "2026-12-17T00:00:02.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "页面路由加载失败。",
        data: { kind: "chunk" },
      }),
      makeEvent({
        id: "evt-4",
        timestamp: "2026-12-17T00:00:03.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "页面路由再次加载失败。",
        data: { kind: "chunk" },
      }),
    ]
    const manifest = makeManifest(events)
    const environment = makeEnvironment()
    const zipPath = await writeZip(dir, "phase1.zip", {
      manifest,
      environment,
      events: toJsonl(events),
    })

    const text = await runDiagnostics(["summary", "--file", zipPath])
    expect(text.code).toBe(0)
    expect(text.stderr).toBe("")
    expect(text.stdout).toContain("Source: bundle zip")
    expect(text.stdout).toContain("Manifest: schema=tuckmark.diagnostics-bundle.v1")
    expect(text.stdout).toContain("surface=browser-static")
    expect(text.stdout).toContain("route=/system")
    expect(text.stdout).toContain("Environment: schema=tuckmark.diagnostics-environment.v1")
    expect(text.stdout).toContain(
      "Events: 4 total (primary=4, server=0, duplicates=0, skippedLines=0)"
    )
    expect(text.stdout).toContain("Levels: debug=0 info=1 warn=1 error=2")
    expect(text.stdout).toContain(
      "Scopes: app=1 route=2 api=1 store=0 print=0 assistant=0 data-dir=0 pwa=0"
    )
    expect(text.stdout).toContain("Range: 2026-12-17T00:00:00.000Z .. 2026-12-17T00:00:03.000Z")
    expect(text.stdout).toContain(
      '2x error route/route.error first=2026-12-17T00:00:02.000Z last=2026-12-17T00:00:03.000Z latest="页面路由再次加载失败。"'
    )
    expect(text.stdout).toContain("Warnings: 1 group(s) total, showing 1 (limit 20)")
    expect(text.stdout).toContain(
      '1x warn api/api.request first=2026-12-17T00:00:01.000Z last=2026-12-17T00:00:01.000Z latest="API 请求失败。"'
    )

    const json = await runDiagnostics(["summary", "--file", zipPath, "--json"])
    expect(json.code).toBe(0)
    expect(json.stderr).toBe("")
    const summary = JSON.parse(json.stdout) as DiagnosticsSummary
    expect(summary.schema).toBe("tuckmark.diagnostics-summary.v1")
    expect(summary.source).toEqual({ kind: "zip" })
    expect(summary.manifest).toMatchObject({
      schema: "tuckmark.diagnostics-bundle.v1",
      appVersion: "0.1.0",
      buildRef: "abc1234",
      surface: "browser-static",
      mode: "runtime",
      route: "/system",
      eventCount: 4,
      serverEvents: "none",
      serverEventCount: 0,
      persistence: { mode: "indexeddb", reason: null },
    })
    expect(summary.environment).toEqual({
      schema: "tuckmark.diagnostics-environment.v1",
      capturedAt: "2026-12-17T00:00:00.000Z",
      appVersion: "0.1.0",
      buildRef: "abc1234",
      surface: "browser-static",
      mode: "runtime",
      route: "/system",
      language: "zh-CN",
      timezone: "Asia/Shanghai",
      platform: "MacIntel",
      online: true,
      displayMode: "browser",
    })
    expect(summary.eventCount).toBe(4)
    expect(summary.primaryEventCount).toBe(4)
    expect(summary.serverEventCount).toBe(0)
    expect(summary.duplicateEventCount).toBe(0)
    expect(summary.skippedLines).toBe(0)
    expect(summary.levelCounts).toEqual({ debug: 0, info: 1, warn: 1, error: 2 })
    expect(summary.scopeCounts).toMatchObject({ app: 1, route: 2, api: 1 })
    expect(summary.firstTimestamp).toBe("2026-12-17T00:00:00.000Z")
    expect(summary.lastTimestamp).toBe("2026-12-17T00:00:03.000Z")
    expect(summary.errorGroupCount).toBe(1)
    expect(summary.errorGroupsLimit).toBe(DIAGNOSTICS_SUMMARY_ERROR_GROUP_LIMIT)
    expect(summary.omittedErrorGroups).toBe(0)
    expect(summary.errorGroups).toEqual([
      {
        code: "route.error",
        scope: "route",
        level: "error",
        count: 2,
        firstTimestamp: "2026-12-17T00:00:02.000Z",
        lastTimestamp: "2026-12-17T00:00:03.000Z",
        latestMessage: "页面路由再次加载失败。",
      },
    ])
    expect(summary.warningGroupCount).toBe(1)
    expect(summary.warningGroupsLimit).toBe(DIAGNOSTICS_SUMMARY_ERROR_GROUP_LIMIT)
    expect(summary.omittedWarningGroups).toBe(0)
    expect(summary.warningGroups).toEqual([
      {
        code: "api.request",
        scope: "api",
        level: "warn",
        count: 1,
        firstTimestamp: "2026-12-17T00:00:01.000Z",
        lastTimestamp: "2026-12-17T00:00:01.000Z",
        latestMessage: "API 请求失败。",
      },
    ])
  })

  it("merges server-events.jsonl, dedupes by id and sorts by timestamp then id", async () => {
    const dir = await createTempDir()
    const primaryEvents: DiagnosticEvent[] = [
      makeEvent({
        id: "evt-b",
        timestamp: "2026-12-17T00:00:02.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
      }),
      makeEvent({
        id: "shared",
        timestamp: "2026-12-17T00:00:01.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
      }),
    ]
    const serverEvents: DiagnosticEvent[] = [
      makeEvent({
        id: "shared",
        timestamp: "2026-12-17T00:00:01.000Z",
        level: "warn",
        scope: "api",
        code: "api.request",
      }),
      makeEvent({
        id: "evt-a",
        timestamp: "2026-12-17T00:00:01.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
      }),
      makeEvent({
        id: "srv-c",
        timestamp: "2026-12-17T00:00:03.000Z",
        level: "warn",
        scope: "api",
        code: "server.error",
      }),
    ]
    const zipPath = await writeZip(dir, "phase2.zip", {
      manifest: makeManifest(primaryEvents, {
        serverEvents: "included",
        serverEventCount: serverEvents.length,
      }),
      events: toJsonl(primaryEvents),
      serverEvents: toJsonl(serverEvents),
    })

    const loaded = await loadDiagnosticsFile(zipPath)
    expect(loaded.kind).toBe("zip")
    expect(loaded.events.map((event) => event.id)).toEqual(["evt-a", "shared", "evt-b", "srv-c"])
    expect(loaded.events.find((event) => event.id === "shared")?.level).toBe("info")
    expect(loaded.primaryEventCount).toBe(2)
    expect(loaded.serverEventCount).toBe(3)
    expect(loaded.duplicateEventCount).toBe(1)

    const json = await runDiagnostics(["summary", "--file", zipPath, "--json"])
    expect(json.code).toBe(0)
    const summary = JSON.parse(json.stdout) as DiagnosticsSummary
    expect(summary.eventCount).toBe(4)
    expect(summary.primaryEventCount).toBe(2)
    expect(summary.serverEventCount).toBe(3)
    expect(summary.duplicateEventCount).toBe(1)
    expect(summary.manifest?.serverEvents).toBe("included")
    expect(summary.manifest?.serverEventCount).toBe(3)
  })

  it("summarizes a raw JSONL log and counts skipped lines", async () => {
    const dir = await createTempDir()
    const first = makeEvent({
      id: "raw-1",
      timestamp: "2026-12-17T00:00:00.000Z",
      level: "info",
      scope: "app",
      code: "app.boot",
    })
    const second = makeEvent({
      id: "raw-2",
      timestamp: "2026-12-17T00:00:02.000Z",
      level: "error",
      scope: "api",
      code: "api.request",
      message: "API 请求失败。",
    })
    const filePath = path.join(dir, "events.jsonl")
    await writeFile(
      filePath,
      [
        JSON.stringify(second),
        "",
        '{"torn":',
        JSON.stringify(first),
        JSON.stringify({
          id: "bad-event",
          timestamp: "2026-12-17T00:00:00.000Z",
          level: "critical",
          scope: "api",
          code: "api.request",
        }),
        JSON.stringify(first),
        "",
      ].join("\n")
    )

    const text = await runDiagnostics(["summary", "--file", filePath])
    expect(text.code).toBe(0)
    expect(text.stdout).toContain("Source: raw JSONL log")
    expect(text.stdout).toContain("Manifest: none (raw JSONL log)")
    expect(text.stdout).toContain("Environment: none (raw JSONL log)")
    expect(text.stdout).toContain(
      "Events: 2 total (primary=3, server=0, duplicates=1, skippedLines=2)"
    )

    const json = await runDiagnostics(["summary", "--file", filePath, "--json"])
    expect(json.code).toBe(0)
    const summary = JSON.parse(json.stdout) as DiagnosticsSummary
    expect(summary.manifest).toBeNull()
    expect(summary.environment).toBeNull()
    expect(summary.eventCount).toBe(2)
    expect(summary.primaryEventCount).toBe(3)
    expect(summary.duplicateEventCount).toBe(1)
    expect(summary.skippedLines).toBe(2)
    expect(summary.firstTimestamp).toBe("2026-12-17T00:00:00.000Z")
    expect(summary.lastTimestamp).toBe("2026-12-17T00:00:02.000Z")
    expect(summary.errorGroups).toHaveLength(1)
  })

  it("caps error groups at 20 and reports omitted groups", async () => {
    const dir = await createTempDir()
    const events: DiagnosticEvent[] = [
      makeEvent({
        id: "err-0",
        timestamp: "2026-12-17T00:00:00.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "first",
      }),
      makeEvent({
        id: "err-1",
        timestamp: "2026-12-17T00:00:01.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "latest",
      }),
      makeEvent({
        id: "err-2",
        timestamp: "2026-12-17T00:00:02.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "last",
      }),
    ]
    for (let index = 0; index < 21; index += 1) {
      events.push(
        makeEvent({
          id: `group-${index}`,
          timestamp: `2026-12-17T00:00:${String(10 + index).padStart(2, "0")}.000Z`,
          level: "error",
          scope: "api",
          code: `api.error.${index}`,
          message: `group ${index}`,
        })
      )
    }
    const filePath = path.join(dir, "events.jsonl")
    await writeFile(filePath, toJsonl(events))

    const json = await runDiagnostics(["summary", "--file", filePath, "--json"])
    expect(json.code).toBe(0)
    const summary = JSON.parse(json.stdout) as DiagnosticsSummary
    expect(summary.errorGroupCount).toBe(22)
    expect(summary.errorGroups).toHaveLength(20)
    expect(summary.omittedErrorGroups).toBe(2)
    expect(summary.errorGroups[0]).toMatchObject({
      code: "route.error",
      count: 3,
      latestMessage: "last",
    })

    const text = await runDiagnostics(["summary", "--file", filePath])
    expect(text.code).toBe(0)
    expect(text.stdout).toContain("Errors: 22 group(s) total, showing 20 (limit 20)")
    expect(text.stdout).toContain("... 2 more error group(s) omitted")
  })

  it("caps warning groups at 20 independently and reports omitted warnings", async () => {
    const dir = await createTempDir()
    const events: DiagnosticEvent[] = [
      makeEvent({
        id: "warn-0",
        timestamp: "2026-12-17T00:00:00.000Z",
        level: "warn",
        scope: "api",
        code: "api.request",
        message: "first api failure",
        data: { status: 503 },
      }),
      makeEvent({
        id: "warn-1",
        timestamp: "2026-12-17T00:00:01.000Z",
        level: "warn",
        scope: "api",
        code: "api.request",
        message: "latest api failure",
        data: { status: 503 },
      }),
      makeEvent({
        id: "warn-2",
        timestamp: "2026-12-17T00:00:02.000Z",
        level: "warn",
        scope: "api",
        code: "api.request",
        message: "last api failure",
        data: { status: 503 },
      }),
      makeEvent({
        id: "err-only",
        timestamp: "2026-12-17T00:00:03.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "route failure",
      }),
    ]
    for (let index = 0; index < 21; index += 1) {
      events.push(
        makeEvent({
          id: `warn-group-${index}`,
          timestamp: `2026-12-17T00:00:${String(10 + index).padStart(2, "0")}.000Z`,
          level: "warn",
          scope: "api",
          code: `api.warn.${index}`,
          message: `warning group ${index}`,
        })
      )
    }
    const filePath = path.join(dir, "events.jsonl")
    await writeFile(filePath, toJsonl(events))

    const json = await runDiagnostics(["summary", "--file", filePath, "--json"])
    expect(json.code).toBe(0)
    const summary = JSON.parse(json.stdout) as DiagnosticsSummary
    expect(summary.warningGroupCount).toBe(22)
    expect(summary.warningGroups).toHaveLength(20)
    expect(summary.warningGroupsLimit).toBe(DIAGNOSTICS_SUMMARY_ERROR_GROUP_LIMIT)
    expect(summary.omittedWarningGroups).toBe(2)
    expect(summary.warningGroups[0]).toMatchObject({
      code: "api.request",
      scope: "api",
      level: "warn",
      count: 3,
      latestMessage: "last api failure",
    })
    expect(summary.errorGroupCount).toBe(1)
    expect(summary.errorGroups).toHaveLength(1)
    expect(summary.omittedErrorGroups).toBe(0)

    const text = await runDiagnostics(["summary", "--file", filePath])
    expect(text.code).toBe(0)
    expect(text.stdout).toContain("Errors: 1 group(s) total, showing 1 (limit 20)")
    expect(text.stdout).toContain("Warnings: 22 group(s) total, showing 20 (limit 20)")
    expect(text.stdout).toContain("3x warn api/api.request")
    expect(text.stdout).toContain("... 2 more warning group(s) omitted")
  })
})

describe("diagnostics query", () => {
  async function writeQueryFixture(dir: string): Promise<string> {
    const events: DiagnosticEvent[] = [
      makeEvent({
        id: "e6",
        timestamp: "2026-12-17T00:00:06.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "later route error",
      }),
      makeEvent({
        id: "e1",
        timestamp: "2026-12-17T00:00:00.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
        message: "boot",
      }),
      makeEvent({
        id: "e3",
        timestamp: "2026-12-17T00:00:02.000Z",
        level: "error",
        scope: "api",
        code: "api.request",
        traceId: "trace-other999",
        data: { requestId: "req-other999", status: 500 },
      }),
      makeEvent({
        id: "e2",
        timestamp: "2026-12-17T00:00:01.000Z",
        level: "warn",
        scope: "api",
        code: "api.request",
        traceId: "trace-abc12345",
        data: { requestId: "req-12345678", method: "GET", path: "/api/data/status", status: 503 },
      }),
      makeEvent({
        id: "e5",
        timestamp: "2026-12-17T00:00:04.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "route error",
      }),
      makeEvent({
        id: "e4",
        timestamp: "2026-12-17T00:00:03.000Z",
        level: "error",
        scope: "api",
        code: "api.timeout",
        traceId: "trace-abc12345",
        data: { requestId: "req-shared99" },
      }),
      makeEvent({
        id: "e7",
        timestamp: "2026-12-17T00:00:05.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "another route error",
      }),
    ]
    const filePath = path.join(dir, "events.jsonl")
    await writeFile(filePath, toJsonl(events))
    return filePath
  }

  it("filters by exact level, code prefix, inclusive since and trace/requestId", async () => {
    const dir = await createTempDir()
    const filePath = await writeQueryFixture(dir)

    const errors = await runDiagnostics(["query", "--file", filePath, "--level", "error", "--json"])
    expect(errors.code).toBe(0)
    const errorResult = JSON.parse(errors.stdout) as DiagnosticsQueryResult
    expect(errorResult.schema).toBe("tuckmark.diagnostics-query.v1")
    expect(errorResult.source).toEqual({ kind: "jsonl" })
    expect(errorResult.filters).toEqual({ level: "error", code: null, since: null, trace: null })
    expect(errorResult.limit).toBe(DIAGNOSTICS_QUERY_DEFAULT_LIMIT)
    expect(errorResult.total).toBe(5)
    expect(errorResult.returned).toBe(5)
    expect(errorResult.truncated).toBe(false)
    expect(errorResult.skippedLines).toBe(0)
    expect(errorResult.events.map((event) => event.id)).toEqual(["e3", "e4", "e5", "e7", "e6"])

    const warn = await runDiagnostics(["query", "--file", filePath, "--level", "warn", "--json"])
    const warnResult = JSON.parse(warn.stdout) as DiagnosticsQueryResult
    expect(warnResult.events.map((event) => event.id)).toEqual(["e2"])

    const prefix = await runDiagnostics(["query", "--file", filePath, "--code", "api.", "--json"])
    const prefixResult = JSON.parse(prefix.stdout) as DiagnosticsQueryResult
    expect(prefixResult.filters.code).toBe("api.")
    expect(prefixResult.events.map((event) => event.id)).toEqual(["e2", "e3", "e4"])

    const since = await runDiagnostics([
      "query",
      "--file",
      filePath,
      "--since",
      "2026-12-17T00:00:02.000Z",
      "--json",
    ])
    const sinceResult = JSON.parse(since.stdout) as DiagnosticsQueryResult
    expect(sinceResult.filters.since).toBe("2026-12-17T00:00:02.000Z")
    expect(sinceResult.events.map((event) => event.id)).toEqual(["e3", "e4", "e5", "e7", "e6"])

    const offset = await runDiagnostics([
      "query",
      "--file",
      filePath,
      "--since",
      "2026-12-17T08:00:03.000+08:00",
      "--json",
    ])
    const offsetResult = JSON.parse(offset.stdout) as DiagnosticsQueryResult
    expect(offsetResult.filters.since).toBe("2026-12-17T00:00:03.000Z")
    expect(offsetResult.events[0]?.id).toBe("e4")

    const trace = await runDiagnostics([
      "query",
      "--file",
      filePath,
      "--trace",
      "trace-abc12345",
      "--json",
    ])
    const traceResult = JSON.parse(trace.stdout) as DiagnosticsQueryResult
    expect(traceResult.filters.trace).toBe("trace-abc12345")
    expect(traceResult.events.map((event) => event.id)).toEqual(["e2", "e4"])

    const requestId = await runDiagnostics([
      "query",
      "--file",
      filePath,
      "--trace",
      "req-shared99",
      "--json",
    ])
    const requestIdResult = JSON.parse(requestId.stdout) as DiagnosticsQueryResult
    expect(requestIdResult.events.map((event) => event.id)).toEqual(["e4"])

    const requestIdTrace = await runDiagnostics([
      "query",
      "--file",
      filePath,
      "--trace",
      "req-12345678",
      "--json",
    ])
    const requestIdTraceResult = JSON.parse(requestIdTrace.stdout) as DiagnosticsQueryResult
    expect(requestIdTraceResult.events.map((event) => event.id)).toEqual(["e2"])
  })

  it("emits oldest-first compact JSONL by default and reports truncation", async () => {
    const dir = await createTempDir()
    const filePath = await writeQueryFixture(dir)

    const limited = await runDiagnostics([
      "query",
      "--file",
      filePath,
      "--level",
      "error",
      "--limit",
      "2",
    ])
    expect(limited.code).toBe(0)
    const lines = limited.stdout.trim().split("\n")
    expect(lines).toHaveLength(2)
    const parsed = lines.map((line) => JSON.parse(line) as DiagnosticEvent)
    expect(parsed.map((event) => event.id)).toEqual(["e3", "e4"])
    expect(limited.stdout).not.toContain("\n  ")
    expect(limited.stderr).toBe("Truncated: showing 2 of 5 matching events (limit 2; max 5000).\n")

    const limitedJson = await runDiagnostics([
      "query",
      "--file",
      filePath,
      "--level",
      "error",
      "--limit",
      "2",
      "--json",
    ])
    expect(limitedJson.code).toBe(0)
    expect(limitedJson.stderr).toBe("")
    const result = JSON.parse(limitedJson.stdout) as DiagnosticsQueryResult
    expect(result.limit).toBe(2)
    expect(result.total).toBe(5)
    expect(result.returned).toBe(2)
    expect(result.truncated).toBe(true)
    expect(result.events.map((event) => event.id)).toEqual(["e3", "e4"])

    const all = await runDiagnostics(["query", "--file", filePath])
    expect(all.code).toBe(0)
    expect(all.stderr).toBe("")
    expect(
      all.stdout
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as DiagnosticEvent).id)
    ).toEqual(["e1", "e2", "e3", "e4", "e5", "e7", "e6"])
  })

  it("validates query flag values", async () => {
    const dir = await createTempDir()
    const filePath = await writeQueryFixture(dir)
    expect(normalizeDiagnosticsQuery({}).limit).toBe(DIAGNOSTICS_QUERY_DEFAULT_LIMIT)
    expect(normalizeDiagnosticsQuery({ limit: DIAGNOSTICS_QUERY_MAX_LIMIT }).limit).toBe(
      DIAGNOSTICS_QUERY_MAX_LIMIT
    )
    expect(() => normalizeDiagnosticsQuery({ level: "critical" })).toThrow("Invalid --level value")
    expect(() => normalizeDiagnosticsQuery({ since: "not-a-date" })).toThrow(
      "Invalid --since value"
    )
    expect(() => normalizeDiagnosticsQuery({ limit: "0" })).toThrow("Invalid --limit value")
    expect(() => normalizeDiagnosticsQuery({ limit: "-1" })).toThrow("Invalid --limit value")
    expect(() => normalizeDiagnosticsQuery({ limit: "1.5" })).toThrow("Invalid --limit value")
    expect(() =>
      normalizeDiagnosticsQuery({ limit: String(DIAGNOSTICS_QUERY_MAX_LIMIT + 1) })
    ).toThrow("Invalid --limit value")
    expect(() => normalizeDiagnosticsQuery({ code: "" })).toThrow("Invalid --code value")
    expect(() => normalizeDiagnosticsQuery({ trace: "  " })).toThrow("Invalid --trace value")

    const badLevel = await runDiagnostics(["query", "--file", filePath, "--level", "critical"])
    expect(badLevel.code).toBe(1)
    expect(badLevel.stdout).toBe("")
    expect(badLevel.stderr).toContain("Invalid --level value")
    expect(badLevel.stderr).not.toMatch(/\n\s+at /u)

    const badLimit = await runDiagnostics(["query", "--file", filePath, "--limit", "5001"])
    expect(badLimit.code).toBe(1)
    expect(badLimit.stderr).toContain("Invalid --limit value")

    const unknownFlag = await runDiagnostics(["query", "--file", filePath, "--bogus", "x"])
    expect(unknownFlag.code).toBe(1)
    expect(unknownFlag.stderr).toContain("Unknown flag: --bogus")

    const missingValue = await runDiagnostics(["query", "--file"])
    expect(missingValue.code).toBe(1)
    expect(missingValue.stderr).toContain("Missing value for --file")
  })
})

describe("diagnostics manifest", () => {
  it("prints the bundle manifest and environment for a zip", async () => {
    const dir = await createTempDir()
    const events = [
      makeEvent({
        id: "evt-1",
        timestamp: "2026-12-17T00:00:00.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
      }),
    ]
    const manifest = makeManifest(events)
    const environment = makeEnvironment()
    const zipPath = await writeZip(dir, "bundle.zip", {
      manifest,
      environment,
      events: toJsonl(events),
    })

    const json = await runDiagnostics(["manifest", "--file", zipPath, "--json"])
    expect(json.code).toBe(0)
    expect(json.stderr).toBe("")
    const output = JSON.parse(json.stdout) as DiagnosticsManifestOutput
    expect(output.schema).toBe("tuckmark.diagnostics-manifest.v1")
    expect(output.source).toEqual({ kind: "zip" })
    expect(output.manifest).toEqual(manifest)
    expect(output.environment).toEqual(environment)

    const text = await runDiagnostics(["manifest", "--file", zipPath])
    expect(text.code).toBe(0)
    expect(text.stdout).toContain("Bundle manifest:")
    expect(text.stdout).toContain("schema: tuckmark.diagnostics-bundle.v1")
    expect(text.stdout).toContain(
      "files: environment.json=512B, events.jsonl=1024B, summary.md=2048B"
    )
    expect(text.stdout).toContain("Environment:")
    expect(text.stdout).toContain("schema: tuckmark.diagnostics-environment.v1")
    expect(text.stdout).toContain("userAgent: TuckmarkTest/1.0")
    expect(text.stdout).toContain("viewport: 1184x667")
  })

  it("fails clearly when asked for a manifest on raw JSONL", async () => {
    const dir = await createTempDir()
    const filePath = path.join(dir, "events.jsonl")
    await writeFile(
      filePath,
      toJsonl([
        makeEvent({
          id: "evt-1",
          timestamp: "2026-12-17T00:00:00.000Z",
          level: "info",
          scope: "app",
          code: "app.boot",
        }),
      ])
    )
    const result = await runDiagnostics(["manifest", "--file", filePath])
    expect(result.code).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain("raw JSONL log")
    expect(result.stderr).toContain("no bundle manifest")
    expect(result.stderr).not.toMatch(/\n\s+at /u)
  })

  it("sanitizes manifest and environment recursively in JSON output", async () => {
    const dir = await createTempDir()
    const events = [
      makeEvent({
        id: "evt-1",
        timestamp: "2026-12-17T00:00:00.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
      }),
    ]
    const manifest = makeManifest(events, {
      route: "https://user:pass@example.test/system?token=SENTINEL-MANIFEST-QUERY#SENTINEL-HASH",
      files: [
        {
          path: "file:///Users/SENTINEL-MANIFEST-PATH/events.jsonl?token=SENTINEL-FILE-QUERY",
          bytes: 10,
        },
      ],
      apiKey: "SENTINEL-MANIFEST-KEY",
    })
    const environment = makeEnvironment({
      route: "/data/SENTINEL-ENV-PATH?token=SENTINEL-ENV-QUERY",
      userAgent: "Bearer SENTINEL-ENV-UA",
      platform: "sk-SENTINEL-ENV-PLATFORM",
      nested: { token: "SENTINEL-ENV-NESTED" },
      fileUrl: "file:///Users/SENTINEL-ENV-FILE/secret.json?token=SENTINEL-FILE-QUERY",
    })
    const zipPath = await writeZip(dir, "dirty-metadata.zip", {
      manifest,
      environment,
      events: toJsonl(events),
    })

    const summaryJson = await runDiagnostics(["summary", "--file", zipPath, "--json"])
    expect(summaryJson.code).toBe(0)
    const summary = JSON.parse(summaryJson.stdout) as DiagnosticsSummary
    expect(summary.manifest?.route).toBe("https://example.test/system")
    expect(summary.environment?.route).toBe("[path]")
    expect(summary.environment?.platform).toBe("sk-[redacted]")

    const manifestJson = await runDiagnostics(["manifest", "--file", zipPath, "--json"])
    expect(manifestJson.code).toBe(0)
    const output = JSON.parse(manifestJson.stdout) as DiagnosticsManifestOutput
    expect(output.manifest).not.toHaveProperty("apiKey")
    expect(output.manifest.files).toEqual([{ path: "[path]", bytes: 10 }])
    expect(output.environment.route).toBe("[path]")
    expect(output.environment.userAgent).toBe("credential [redacted]")
    expect(output.environment.nested).toEqual({})
    expect(output.environment.fileUrl).toBe("[path]")
    for (const stdout of [summaryJson.stdout, manifestJson.stdout]) {
      expect(stdout).not.toContain("SENTINEL")
      expect(stdout).not.toContain("/workspace")
      expect(stdout).not.toContain("/data")
      expect(stdout).not.toContain("/Users")
      expect(stdout).not.toContain("file://")
      expect(stdout).not.toContain("user:pass")
    }
  })
})

describe("diagnostics input validation", () => {
  it("rejects missing, corrupt, malformed and oversized inputs without stack traces", async () => {
    const dir = await createTempDir()
    const missing = await runDiagnostics(["summary", "--file", path.join(dir, "missing.zip")])
    expect(missing.code).toBe(1)
    expect(missing.stdout).toBe("")
    expect(missing.stderr).toContain("Diagnostics file not found")
    expect(missing.stderr).not.toMatch(/\n\s+at /u)

    const corruptPath = path.join(dir, "corrupt.zip")
    await writeFile(corruptPath, Buffer.from("PK\u0003\u0004not a real zip"))
    const corrupt = await runDiagnostics(["summary", "--file", corruptPath])
    expect(corrupt.code).toBe(1)
    expect(corrupt.stderr).toContain("Invalid diagnostics bundle ZIP")
    expect(corrupt.stderr).not.toMatch(/\n\s+at /u)

    const extensionOnlyZip = path.join(dir, "plain.zip")
    await writeFile(extensionOnlyZip, "not a zip")
    const badExtension = await runDiagnostics(["summary", "--file", extensionOnlyZip])
    expect(badExtension.code).toBe(1)
    expect(badExtension.stderr).toContain("does not start with a ZIP archive header")

    const unsupportedPath = path.join(dir, "notes.txt")
    await writeFile(unsupportedPath, "hello")
    const unsupported = await runDiagnostics(["summary", "--file", unsupportedPath])
    expect(unsupported.code).toBe(1)
    expect(unsupported.stderr).toContain("Unsupported diagnostics file type")

    const missingManifest = await writeZip(dir, "missing-manifest.zip", {
      manifest: null,
      events: "",
    })
    const missingManifestResult = await runDiagnostics(["summary", "--file", missingManifest])
    expect(missingManifestResult.code).toBe(1)
    expect(missingManifestResult.stderr).toContain("missing manifest.json")

    const missingEnvironment = await writeZip(dir, "missing-environment.zip", {
      environment: null,
      events: "",
    })
    const missingEnvironmentResult = await runDiagnostics(["summary", "--file", missingEnvironment])
    expect(missingEnvironmentResult.code).toBe(1)
    expect(missingEnvironmentResult.stderr).toContain("missing environment.json")

    const badManifestSchema = await writeZip(dir, "bad-manifest.zip", {
      manifest: { schema: "other" },
      events: "",
    })
    const badManifestResult = await runDiagnostics(["summary", "--file", badManifestSchema])
    expect(badManifestResult.code).toBe(1)
    expect(badManifestResult.stderr).toContain("schema must be")

    const badEnvironmentSchema = await writeZip(dir, "bad-env.zip", {
      environment: makeEnvironment({ schema: "other" }),
      events: "",
    })
    const badEnvResult = await runDiagnostics(["summary", "--file", badEnvironmentSchema])
    expect(badEnvResult.code).toBe(1)
    expect(badEnvResult.stderr).toContain("schema must be")

    const missingEventsZipPath = path.join(dir, "missing-events.zip")
    await writeFile(
      missingEventsZipPath,
      zipSync({
        "manifest.json": strToU8(JSON.stringify(makeManifest([]))),
        "environment.json": strToU8(JSON.stringify(makeEnvironment())),
      })
    )
    const missingEvents = await runDiagnostics(["summary", "--file", missingEventsZipPath])
    expect(missingEvents.code).toBe(1)
    expect(missingEvents.stderr).toContain("missing events.jsonl")

    const malformedJsonl = path.join(dir, "malformed.jsonl")
    await writeFile(malformedJsonl, '{"torn":\n{"not":"an event"}\n')
    const malformed = await runDiagnostics(["summary", "--file", malformedJsonl])
    expect(malformed.code).toBe(1)
    expect(malformed.stderr).toContain("No valid diagnostic events found")
    expect(malformed.stderr).not.toMatch(/\n\s+at /u)

    const malformedBundle = await writeZip(dir, "malformed-events.zip", {
      events: '{"torn":\n',
    })
    const malformedBundleResult = await runDiagnostics(["summary", "--file", malformedBundle])
    expect(malformedBundleResult.code).toBe(1)
    expect(malformedBundleResult.stderr).toContain("No valid diagnostic events found")

    const oversizedPath = path.join(dir, "oversized.jsonl")
    await writeFile(oversizedPath, "{}\n")
    await truncate(oversizedPath, DIAGNOSTICS_CLI_MAX_INPUT_BYTES + 1)
    const oversized = await runDiagnostics(["summary", "--file", oversizedPath])
    expect(oversized.code).toBe(1)
    expect(oversized.stderr).toContain("too large")
    expect(oversized.stderr).toContain("50 MB")

    const bombPath = path.join(dir, "bomb.zip")
    await writeFile(
      bombPath,
      zipSync(
        {
          "manifest.json": strToU8(JSON.stringify(makeManifest([]))),
          "environment.json": strToU8(JSON.stringify(makeEnvironment())),
          "events.jsonl": new Uint8Array(21 * 1024 * 1024),
        },
        { level: 0 }
      )
    )
    const bomb = await runDiagnostics(["summary", "--file", bombPath])
    expect(bomb.code).toBe(1)
    expect(bomb.stderr).toContain("selected members exceed the 20 MB limit")

    const forgedBombBytes = patchCentralDirectoryOriginalSize(
      zipSync(
        {
          "manifest.json": strToU8(JSON.stringify(makeManifest([]))),
          "environment.json": strToU8(JSON.stringify(makeEnvironment())),
          "events.jsonl": new Uint8Array(21 * 1024 * 1024),
        },
        { level: 0 }
      ),
      "events.jsonl",
      1
    )
    const forgedBombPath = path.join(dir, "forged-bomb.zip")
    await writeFile(forgedBombPath, forgedBombBytes)
    const forgedBomb = await runDiagnostics(["summary", "--file", forgedBombPath])
    expect(forgedBomb.code).toBe(1)
    expect(forgedBomb.stderr).toContain("selected members exceed the 20 MB limit")

    const smallEvents = [
      makeEvent({
        id: "evt-1",
        timestamp: "2026-12-17T00:00:00.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
      }),
    ]
    const forgedSmallBytes = patchCentralDirectoryOriginalSize(
      zipSync(
        {
          "manifest.json": strToU8(JSON.stringify(makeManifest([]))),
          "environment.json": strToU8(JSON.stringify(makeEnvironment())),
          "events.jsonl": strToU8(toJsonl(smallEvents)),
        },
        { level: 6 }
      ),
      "events.jsonl",
      1
    )
    const forgedSmallPath = path.join(dir, "forged-small.zip")
    await writeFile(forgedSmallPath, forgedSmallBytes)
    const forgedSmall = await runDiagnostics(["summary", "--file", forgedSmallPath])
    expect(forgedSmall.code).toBe(1)
    expect(forgedSmall.stderr).toContain("size does not match")

    const tooManyEventsPath = path.join(dir, "too-many.jsonl")
    const line = JSON.stringify({
      id: "same-id",
      timestamp: "2026-12-17T00:00:00.000Z",
      level: "info",
      scope: "app",
      code: "app.boot",
    })
    await writeFile(
      tooManyEventsPath,
      `${Array.from({ length: 100_001 }, () => line).join("\n")}\n`
    )
    const tooManyEvents = await runDiagnostics(["summary", "--file", tooManyEventsPath])
    expect(tooManyEvents.code).toBe(1)
    expect(tooManyEvents.stderr).toContain("more than 100000 events")
  }, 30_000)

  it("wires diagnostics failures through the CLI process as non-zero exit codes", async () => {
    const dir = await createTempDir()
    const missing = await runCliProcess([
      "diagnostics",
      "summary",
      "--file",
      path.join(dir, "missing.zip"),
    ])
    expect(missing.code).not.toBe(0)
    expect(missing.stdout).toBe("")
    expect(missing.stderr).toContain("Diagnostics file not found")
    expect(missing.stderr).not.toMatch(/\n\s+at /u)

    const badFlag = await runCliProcess([
      "diagnostics",
      "query",
      "--file",
      path.join(dir, "events.jsonl"),
      "--level",
      "critical",
    ])
    expect(badFlag.code).not.toBe(0)
    expect(badFlag.stderr).toContain("Invalid --level value")
    expect(badFlag.stderr).not.toMatch(/\n\s+at /u)
  }, 30_000)

  it("re-sanitizes every event from raw JSONL and zip inputs", async () => {
    const dir = await createTempDir()
    const dirtyEvents: Record<string, unknown>[] = [
      {
        id: "dirty-1",
        timestamp: "2026-12-17T00:00:00.000Z",
        level: "error",
        scope: "api",
        code: "api.request",
        message:
          "Bearer SENTINEL-BEARER failed with sk-SENTINELKEY123 at https://user:pass@example.test/v1/models?token=SENTINEL-QUERY#SENTINEL-FRAGMENT",
        traceId: "/Users/owner/SENTINEL-TRACE/secret?token=SENTINEL-QUERY",
        data: {
          method: "GET",
          path: "/api/data/status?token=SENTINEL-QUERY#SENTINEL-FRAGMENT",
          status: 503,
          apiKey: "SENTINEL-APIKEY",
          prompt: "SENTINEL-PROMPT",
          templateText: "SENTINEL-TEMPLATE",
          inventory: "SENTINEL-INVENTORY",
          order: "SENTINEL-ORDER",
          headers: "SENTINEL-HEADERS",
          requestBody: "SENTINEL-BODY",
          content: "SENTINEL-CONTENT",
          nested: { value: "SENTINEL-NESTED" },
          errorMessage:
            "failed to read file:///Users/owner/SENTINEL-PATH/label.json?token=SENTINEL-QUERY",
        },
      },
      {
        id: "dirty-2",
        timestamp: "2026-12-17T00:00:01.000Z",
        level: "error",
        scope: "route",
        code: "route.error",
        message: "second sk-SENTINELKEY456",
        traceId: null,
        data: {
          apiKey: "SENTINEL-SECRET",
          prompt: "SENTINEL-PROMPT-2",
        },
      },
    ]
    const sentinels = [
      "SENTINEL-BEARER",
      "SENTINELKEY",
      "SENTINEL-QUERY",
      "SENTINEL-FRAGMENT",
      "SENTINEL-TRACE",
      "SENTINEL-APIKEY",
      "SENTINEL-PROMPT",
      "SENTINEL-TEMPLATE",
      "SENTINEL-INVENTORY",
      "SENTINEL-ORDER",
      "SENTINEL-HEADERS",
      "SENTINEL-BODY",
      "SENTINEL-CONTENT",
      "SENTINEL-NESTED",
      "SENTINEL-PATH",
      "SENTINEL-FILE-QUERY",
      "/Users",
      "file://",
    ]
    const dirtyJsonl = `${dirtyEvents.map((event) => JSON.stringify(event)).join("\n")}\n`
    const rawPath = path.join(dir, "events.jsonl")
    await writeFile(rawPath, dirtyJsonl)
    const zipPath = await writeZip(dir, "dirty.zip", {
      manifest: makeManifest([]),
      events: dirtyJsonl,
      serverEvents: dirtyJsonl,
    })

    const outputs: string[] = []
    for (const filePath of [rawPath, zipPath]) {
      for (const args of [
        ["summary", "--file", filePath],
        ["summary", "--file", filePath, "--json"],
        ["query", "--file", filePath],
        ["query", "--file", filePath, "--json"],
      ]) {
        const result = await runDiagnostics(args)
        expect(result.code).toBe(0)
        outputs.push(result.stdout)
      }
    }
    for (const output of outputs) {
      for (const sentinel of sentinels) {
        expect(output).not.toContain(sentinel)
      }
    }
    const rawQuery = await runDiagnostics(["query", "--file", rawPath, "--json"])
    const queryResult = JSON.parse(rawQuery.stdout) as DiagnosticsQueryResult
    const first = queryResult.events.find((event) => event.id === "dirty-1")
    expect(first?.data).toEqual({
      method: "GET",
      path: "/api/data/status",
      status: 503,
      errorMessage: "failed to read [path]",
    })
    expect(first?.message).toContain("[redacted]")
    expect(first?.traceId).toBe("[path]")
  })
})

describe("diagnostics explicit path boundary", () => {
  it("reads only the explicit file and ignores data-directory environment settings", async () => {
    const dir = await createTempDir()
    const dataDir = path.join(dir, "data")
    const logsDir = path.join(dataDir, "logs")
    await mkdir(logsDir, { recursive: true })
    await writeFile(
      path.join(logsDir, "devd-20261217.jsonl"),
      toJsonl([
        makeEvent({
          id: "data-dir-event",
          timestamp: "2026-12-17T00:00:00.000Z",
          level: "error",
          scope: "app",
          code: "server.error",
          message: "SENTINEL-DATA-DIR",
        }),
      ])
    )
    const explicitPath = path.join(dir, "explicit.jsonl")
    await writeFile(
      explicitPath,
      toJsonl([
        makeEvent({
          id: "explicit-event",
          timestamp: "2026-12-17T00:00:01.000Z",
          level: "info",
          scope: "app",
          code: "app.boot",
          message: "explicit only",
        }),
      ])
    )
    const runtimeDir = path.join(dir, "runtime")
    await mkdir(runtimeDir, { recursive: true })
    const env = {
      TUCKMARK_DATA_DIR: dataDir,
      TUCKMARK_DEVD_INSTANCE: "nonexistent-instance",
      TUCKMARK_DEVD_URL: "http://127.0.0.1:1",
      XDG_RUNTIME_DIR: runtimeDir,
    }

    const summary = await runCliProcess(
      ["diagnostics", "summary", "--file", explicitPath, "--json"],
      env
    )
    expect(summary.code).toBe(0)
    expect(summary.stderr).toBe("")
    expect(summary.stdout).not.toContain("SENTINEL-DATA-DIR")
    expect(summary.stdout).not.toContain("data-dir-event")
    const summaryJson = JSON.parse(summary.stdout) as DiagnosticsSummary
    expect(summaryJson.eventCount).toBe(1)
    expect(summaryJson.primaryEventCount).toBe(1)

    const query = await runCliProcess(
      ["diagnostics", "query", "--file", explicitPath, "--json"],
      env
    )
    expect(query.code).toBe(0)
    expect(query.stderr).toBe("")
    const queryJson = JSON.parse(query.stdout) as DiagnosticsQueryResult
    expect(queryJson.events.map((event) => event.id)).toEqual(["explicit-event"])

    const missingExplicit = await runCliProcess(
      ["diagnostics", "summary", "--file", path.join(dir, "missing.jsonl")],
      env
    )
    expect(missingExplicit.code).not.toBe(0)
    expect(missingExplicit.stderr).toContain("Diagnostics file not found")
    expect(missingExplicit.stdout).toBe("")
  }, 30_000)
})
