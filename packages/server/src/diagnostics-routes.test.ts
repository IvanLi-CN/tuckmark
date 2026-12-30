import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { setImmediate as nextTurn } from "node:timers/promises"
import { afterEach, describe, expect, it } from "vitest"
import { DevdDataService } from "./devd-data-service.js"
import { DevdDiagnosticsService } from "./diagnostics.js"
import { createApp } from "./index.js"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((work) => work()))
})

const SENTINELS = [
  "SENTINEL-BODY",
  "SENTINEL-QUERY",
  "SENTINEL-AGENT-KEY",
  "SENTINEL-HEADERS",
  "SENTINEL-PROMPT",
  "SENTINEL-BEARER",
]

async function startDiagnosticsApp(root: string) {
  const dataService = new DevdDataService(root)
  // Pin the clock to the date the fixtures use so daily log file names stay
  // deterministic, and advance one tick per read so same-day events keep their
  // arrival order instead of falling back to id tie-breaking.
  let now = Date.parse("2026-12-17T08:00:00.000Z")
  const diagnosticsService = new DevdDiagnosticsService(dataService.dataDirectory, {
    now: () => (now += 1),
  })
  const app = createApp(undefined, { devdDataService: dataService, diagnosticsService })
  const server = app.listen(0)
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  )
  cleanup.push(async () => {
    await diagnosticsService.shutdown()
  })
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const settle = async () => {
    // The response `finish` listener queues the request event; yielding a turn
    // lets it run before the write chain is awaited.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await nextTurn()
      await diagnosticsService.flush()
    }
  }
  return { baseUrl, dataService, diagnosticsService, settle }
}

async function createRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-diagnostics-routes-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return root
}

function webEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "web-event-1",
    timestamp: "2026-12-17T08:00:00.000Z",
    level: "warn",
    scope: "api",
    code: "api.request",
    message: "API 请求失败。",
    traceId: "trace-request-0001",
    data: {
      client: "devd-data",
      method: "POST",
      path: "/api/data/runtime/rename-template",
      status: 400,
      ok: false,
      durationMs: 12,
      requestId: "trace-request-0001",
    },
    ...overrides,
  }
}

describe("DEVD diagnostics HTTP contract", () => {
  it("echoes request ids and correlates web and server events across mocked sources", async () => {
    const root = await createRoot()
    const { baseUrl, settle } = await startDiagnosticsApp(root)

    const response = await fetch(`${baseUrl}/api/data/runtime/rename-template`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tuckmark-request-id": "trace-request-0001",
        "x-tuckmark-agent-import-key": "SENTINEL-AGENT-KEY",
        authorization: "Bearer SENTINEL-BEARER",
      },
      body: JSON.stringify({
        expectedRevision: 0,
        args: { templateId: "missing", name: "nope" },
        secret: "SENTINEL-BODY",
      }),
    })
    expect(response.headers.get("x-tuckmark-request-id")).toBe("trace-request-0001")
    expect(response.status).toBe(404)
    await settle()

    const generated = await fetch(`${baseUrl}/api/data/status`)
    const generatedId = generated.headers.get("x-tuckmark-request-id")
    expect(generatedId).toMatch(/^[0-9a-f-]{36}$/u)

    const batch = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events: [
          webEvent(),
          webEvent({
            id: "web-event-2",
            data: {
              client: "devd-data",
              path: "/api/data/status",
              requestId: "trace-request-0001",
              apiKey: "SENTINEL-BODY",
              prompt: "SENTINEL-PROMPT",
              headers: "SENTINEL-HEADERS",
            },
          }),
        ],
      }),
    })
    expect(batch.status).toBe(200)
    expect(await batch.json()).toMatchObject({ accepted: 2 })
    await settle()

    const listedResponse = await fetch(
      `${baseUrl}/api/diagnostics/events?limit=100&since=2026-12-17T07:00:00.000Z`
    )
    expect(listedResponse.status).toBe(200)
    const listedText = await listedResponse.text()
    const listed = JSON.parse(listedText) as {
      events: Array<{
        id: string
        code: string
        traceId: string | null
        data: Record<string, unknown>
      }>
      truncated: boolean
    }
    const webEventListed = listed.events.filter((event) => event.id === "web-event-1")
    expect(webEventListed).toHaveLength(1)
    expect(webEventListed[0]?.data.requestId).toBe("trace-request-0001")

    const devdOnlyResponse = await fetch(`${baseUrl}/api/diagnostics/events?limit=100&source=devd`)
    expect(devdOnlyResponse.status).toBe(200)
    const devdOnly = (await devdOnlyResponse.json()) as {
      events: Array<{ id: string; code: string }>
    }
    expect(devdOnly.events.some((event) => event.code === "api.request")).toBe(true)
    expect(devdOnly.events.some((event) => event.id === "web-event-1")).toBe(false)

    const correlated = listed.events.filter(
      (event) =>
        event.data.requestId === "trace-request-0001" || event.traceId === "trace-request-0001"
    )
    expect(
      correlated.some((event) => event.code === "api.request" && event.id !== "web-event-1")
    ).toBe(true)

    for (const secret of SENTINELS) {
      expect(listedText).not.toContain(secret)
    }
    expect(listedText).not.toContain(root)
  })

  it("records sanitized DEVD failures and serves status without absolute paths", async () => {
    const root = await createRoot()
    await writeFile(path.join(root, "backups"), "not a directory", "utf8")
    const { baseUrl, settle } = await startDiagnosticsApp(root)

    const importResponse = await fetch(`${baseUrl}/api/data/archive/import`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tuckmark-request-id": "trace-archive-0001",
      },
      body: JSON.stringify({
        expectedRevision: 0,
        archiveHash: "a".repeat(64),
        mode: "replace",
        archive: { schema: "not-an-archive", prompt: "SENTINEL-BODY" },
      }),
    })
    expect(importResponse.status).toBe(400)

    const backupResponse = await fetch(`${baseUrl}/api/data/backups`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tuckmark-request-id": "trace-backup-0001",
      },
      body: JSON.stringify({ expectedRevision: 0 }),
    })
    expect(backupResponse.status).toBe(400)
    await settle()

    const statusResponse = await fetch(`${baseUrl}/api/diagnostics/status`)
    expect(statusResponse.status).toBe(200)
    const statusText = await statusResponse.text()
    expect(statusText).not.toContain(root)
    const status = JSON.parse(statusText) as {
      enabled: boolean
      logDirectory: string
      files: Array<{ name: string; bytes: number }>
      eventCounts: { server: number; web: number }
      degradedReason: string | null
    }
    expect(status.enabled).toBe(true)
    expect(status.logDirectory).toBe("logs")
    expect(status.files.map((file) => file.name)).toContain("devd-20261217.jsonl")
    expect(status.degradedReason).toBeNull()

    const events = (await (await fetch(`${baseUrl}/api/diagnostics/events?limit=100`)).json()) as {
      events: Array<{
        id: string
        code: string
        data: Record<string, unknown>
        message: string | null
      }>
    }

    const requestEvent = events.events.find((event) => event.code === "api.request")
    expect(requestEvent?.data).toMatchObject({
      client: "devd",
      method: "POST",
      path: "/api/data/archive/import",
      status: 400,
      requestId: "trace-archive-0001",
    })
    const failure = events.events.find((event) => event.code === "data-dir.error")
    expect(failure?.data).toMatchObject({ stage: "backup", requestId: "trace-backup-0001" })
    expect(typeof failure?.data.errorName).toBe("string")
    expect(typeof failure?.data.errorMessage).toBe("string")
    expect(JSON.stringify(events)).not.toContain(root)
    expect(JSON.stringify(events)).not.toContain("SENTINEL-BODY")
  })

  it("correlates malformed and oversized JSON failures with request ids and events", async () => {
    const root = await createRoot()
    const { baseUrl, settle } = await startDiagnosticsApp(root)

    const malformed = await fetch(`${baseUrl}/api/data/runtime/rename-template`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tuckmark-request-id": "trace-malformed-0001",
      },
      body: "{not json",
    })
    expect(malformed.status).toBe(400)
    expect(malformed.headers.get("x-tuckmark-request-id")).toBe("trace-malformed-0001")
    expect(await malformed.json()).toMatchObject({ code: "invalid_json" })

    const generatedMalformed = await fetch(`${baseUrl}/api/sync/state`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    })
    expect(generatedMalformed.status).toBe(400)
    const generatedId = generatedMalformed.headers.get("x-tuckmark-request-id")
    expect(generatedId).toMatch(/^[0-9a-f-]{36}$/u)

    const oversized = await fetch(`${baseUrl}/api/data/runtime/rename-template`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tuckmark-request-id": "trace-oversized-0001",
      },
      body: JSON.stringify({
        expectedRevision: 0,
        args: { padding: "x".repeat(11 * 1024 * 1024) },
      }),
    })
    expect(oversized.status).toBe(413)
    expect(oversized.headers.get("x-tuckmark-request-id")).toBe("trace-oversized-0001")
    expect(await oversized.json()).toMatchObject({ code: "payload_too_large" })
    await settle()

    const listed = (await (await fetch(`${baseUrl}/api/diagnostics/events?limit=100`)).json()) as {
      events: Array<{
        code: string
        traceId: string | null
        data: Record<string, unknown>
      }>
    }
    const malformedRequest = listed.events.find(
      (event) => event.code === "api.request" && event.data.requestId === "trace-malformed-0001"
    )
    expect(malformedRequest?.data).toMatchObject({
      method: "POST",
      path: "/api/data/runtime/rename-template",
      status: 400,
      requestId: "trace-malformed-0001",
    })
    const malformedFailure = listed.events.find(
      (event) => event.code === "data-dir.error" && event.data.requestId === "trace-malformed-0001"
    )
    expect(malformedFailure?.data).toMatchObject({
      errorName: "SyntaxError",
      errorMessage: "请求格式无效。",
      stage: "sync",
      requestId: "trace-malformed-0001",
    })

    const oversizedRequest = listed.events.find(
      (event) => event.code === "api.request" && event.data.requestId === "trace-oversized-0001"
    )
    expect(oversizedRequest?.data).toMatchObject({ status: 413 })
    const oversizedFailure = listed.events.find(
      (event) => event.code === "data-dir.error" && event.data.requestId === "trace-oversized-0001"
    )
    expect(oversizedFailure?.data).toMatchObject({
      errorMessage: "请求处理失败。",
      requestId: "trace-oversized-0001",
    })

    const syncFailure = listed.events.find(
      (event) => event.code === "server.error" && event.data.requestId === generatedId
    )
    expect(syncFailure?.data).toMatchObject({
      method: "POST",
      path: "/api/sync/state",
      errorName: "SyntaxError",
      errorMessage: "请求格式无效。",
      requestId: generatedId,
    })
  }, 20_000)
  it("keeps demand business content out of diagnostics logs, events, and error responses", async () => {
    const root = await createRoot()
    const { baseUrl, dataService, settle } = await startDiagnosticsApp(root)
    const command = async (name: string, expectedRevision: number, args: unknown) =>
      await fetch(`${baseUrl}/api/data/inventory/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision, args }),
      })

    expect(
      (
        await command("save-material", 0, {
          id: "sentinel-material",
          fullName: "SENTINEL-MATERIAL",
        })
      ).status
    ).toBe(200)
    expect(
      (
        await command("apply-adjustment", 1, {
          materialId: "sentinel-material",
          input: { kind: "in", quantity: 10, actor: "web" },
        })
      ).status
    ).toBe(200)
    const created = await command("save-demand", 2, {
      name: "SENTINEL-DEMAND-NAME",
      source: "SENTINEL-DEMAND-SOURCE",
      lines: [
        {
          materialId: "sentinel-material",
          fullName: "SENTINEL-MATERIAL",
          baseQuantity: 7,
        },
      ],
    })
    expect(created.status).toBe(200)
    const createdBody = (await created.json()) as {
      revision: number
      data: { id: string; lines: Array<{ id: string }> }
    }
    const demandId = createdBody.data.id
    const lineId = createdBody.data.lines[0]?.id
    if (!lineId) throw new Error("missing demand line")
    expect((await command("activate-demand", 3, { demandId, actor: "web" })).status).toBe(200)
    expect(
      (
        await command("apply-adjustment", 4, {
          materialId: "sentinel-material",
          input: {
            kind: "out",
            quantity: 2,
            actor: "web",
            demandId,
            demandLineId: lineId,
          },
        })
      ).status
    ).toBe(200)
    const overReserved = await command("apply-adjustment", 5, {
      materialId: "sentinel-material",
      input: {
        kind: "out",
        quantity: 999,
        actor: "web",
        demandId,
        demandLineId: lineId,
      },
    })
    expect(overReserved.status).toBe(400)
    expect(await overReserved.text()).not.toContain("预留")
    const unlinkedOut = await command("apply-adjustment", 5, {
      materialId: "sentinel-material",
      input: { kind: "out", quantity: 999, actor: "web" },
    })
    expect(unlinkedOut.status).toBe(400)
    expect(await unlinkedOut.text()).not.toContain("预留")
    expect((await command("cancel-demand", 5, { demandId, actor: "web" })).status).toBe(200)

    const duplicateMaterial = await command("save-material", await dataService.currentRevision(), {
      id: "duplicate-sentinel-material",
      fullName: "SENTINEL-MATERIAL",
      matrixCode: "SENTINEL-MATRIX-CODE",
    })
    expect(duplicateMaterial.status).toBe(400)
    expect(await duplicateMaterial.text()).toContain("SENTINEL-MATERIAL")

    const duplicateDemand = await command("save-demand", await dataService.currentRevision(), {
      name: "SENTINEL-DUPLICATE-DEMAND",
      source: "SENTINEL-DUPLICATE-SOURCE",
      lines: [
        { materialId: "sentinel-material", fullName: "SENTINEL-MATERIAL", baseQuantity: 1 },
        { materialId: "sentinel-material", fullName: "SENTINEL-MATERIAL", baseQuantity: 1 },
      ],
    })
    expect(duplicateDemand.status).toBe(400)
    const duplicateDemandText = await duplicateDemand.text()
    expect(duplicateDemandText).not.toContain("SENTINEL")

    const conflict = await command("save-demand", 0, {
      name: "SENTINEL-CONFLICT-NAME",
      source: "SENTINEL-CONFLICT-SOURCE",
      lines: [
        {
          materialId: "sentinel-material",
          fullName: "SENTINEL-MATERIAL",
          baseQuantity: 7,
        },
      ],
    })
    expect(conflict.status).toBe(409)
    const conflictText = await conflict.text()
    expect(conflictText).not.toContain("SENTINEL")
    await settle()

    const eventsText = await (await fetch(`${baseUrl}/api/diagnostics/events?limit=100`)).text()
    const statusText = await (await fetch(`${baseUrl}/api/diagnostics/status`)).text()
    expect(eventsText).not.toContain("SENTINEL")
    expect(statusText).not.toContain("SENTINEL")
    const logFiles = await readdir(path.join(root, "logs"))
    for (const name of logFiles) {
      const content = await readFile(path.join(root, "logs", name), "utf8")
      expect(content).not.toContain("SENTINEL")
    }
  })

  it("rejects malformed, oversized and duplicate batches with a clear status", async () => {
    const root = await createRoot()
    const { baseUrl, settle } = await startDiagnosticsApp(root)

    const malformedJson = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    })
    expect(malformedJson.status).toBe(400)
    expect(await malformedJson.json()).toMatchObject({ code: "invalid_json" })

    const wrongShape = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [{ id: "x", level: "info" }] }),
    })
    expect(wrongShape.status).toBe(400)
    expect(await wrongShape.json()).toMatchObject({ code: "validation_error" })

    const unknownField = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [webEvent({ apiKey: "leak" })] }),
    })
    expect(unknownField.status).toBe(400)
    expect(await unknownField.json()).toMatchObject({ code: "validation_error" })

    const tooMany = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events: Array.from({ length: 201 }, (_, index) => webEvent({ id: `web-${index}` })),
      }),
    })
    expect(tooMany.status).toBe(400)
    expect(await tooMany.json()).toMatchObject({ code: "batch_too_large" })

    const tooLarge = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events: Array.from({ length: 190 }, (_, index) =>
          webEvent({
            id: `big-${index}`,
            data: { note: "x".repeat(2_000) },
          })
        ),
      }),
    })
    expect(tooLarge.status).toBe(400)
    expect(await tooLarge.json()).toMatchObject({ code: "batch_too_large" })

    const aboveParserLimit = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events: [webEvent({ data: { note: "x".repeat(11 * 1024 * 1024) } })],
      }),
    })
    expect(aboveParserLimit.status).toBe(400)
    expect(await aboveParserLimit.json()).toMatchObject({ code: "batch_too_large" })

    const first = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [webEvent()] }),
    })
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ accepted: 1, duplicates: 0 })
    const second = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [webEvent()] }),
    })
    expect(await second.json()).toMatchObject({ accepted: 0, duplicates: 1 })
    await settle()
  })

  it("redacts secret-shaped id, code and traceId from batches, logs and reads", async () => {
    const root = await createRoot()
    const { baseUrl, settle } = await startDiagnosticsApp(root)
    const rawEvent = webEvent({
      id: "sk-live-SENTINEL-ID-TOKEN",
      code: "Bearer SENTINEL-CODE-TOKEN",
      traceId: "/Users/owner/secret/SENTINEL-TRACE?token=SENTINEL-QUERY",
    })

    const first = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [rawEvent] }),
    })
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ accepted: 1, duplicates: 0 })
    const duplicate = await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [rawEvent] }),
    })
    expect(await duplicate.json()).toMatchObject({ accepted: 0, duplicates: 1 })

    const logFile = path.join(root, "logs", "web-20261217.jsonl")
    await appendFile(
      logFile,
      `${JSON.stringify({
        id: "corrupt-sk-SENTINEL-CORRUPT-ID",
        timestamp: "2026-12-17T08:00:01.000Z",
        level: "error",
        scope: "api",
        code: "Bearer SENTINEL-CORRUPT-CODE",
        message: null,
        traceId: "/Users/owner/SENTINEL-CORRUPT-TRACE",
        data: {},
      })}\n`,
      "utf8"
    )
    await settle()

    const logsText = await readFile(logFile, "utf8")
    const listedText = await (await fetch(`${baseUrl}/api/diagnostics/events?limit=100`)).text()
    for (const secret of ["SENTINEL-ID", "SENTINEL-CODE", "SENTINEL-TRACE", "SENTINEL-QUERY"]) {
      expect(logsText).not.toContain(secret)
      expect(listedText).not.toContain(secret)
    }
    expect(listedText).not.toContain("SENTINEL-CORRUPT")
    const listed = JSON.parse(listedText) as {
      events: Array<{ id: string; code: string; traceId: string | null }>
    }
    expect(
      listed.events.some(
        (event) =>
          event.id === "sk-[redacted]" &&
          event.code === "credential [redacted]" &&
          event.traceId === "[path]"
      )
    ).toBe(true)
    expect(listed.events.some((event) => event.id === "corrupt-sk-[redacted]")).toBe(true)
  })

  it("rejects invalid events query parameters", async () => {
    const root = await createRoot()
    const { baseUrl } = await startDiagnosticsApp(root)
    const badLimit = await fetch(`${baseUrl}/api/diagnostics/events?limit=99999`)
    expect(badLimit.status).toBe(400)
    expect(await badLimit.json()).toMatchObject({ code: "invalid_limit" })
    const badSince = await fetch(`${baseUrl}/api/diagnostics/events?since=not-a-date`)
    expect(badSince.status).toBe(400)
    expect(await badSince.json()).toMatchObject({ code: "invalid_since" })
    const badSource = await fetch(`${baseUrl}/api/diagnostics/events?source=other`)
    expect(badSource.status).toBe(400)
    expect(await badSource.json()).toMatchObject({ code: "invalid_source" })
  })
})

describe("DEVD diagnostics exclusion from business archives", () => {
  it("keeps logs out of backups, exports and restore operations", async () => {
    const root = await createRoot()
    const { baseUrl, dataService, settle } = await startDiagnosticsApp(root)

    await fetch(`${baseUrl}/api/diagnostics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [webEvent({ id: "log-only-sentinel" })] }),
    })
    await settle()
    const logsBefore = await readFile(path.join(root, "logs", "web-20261217.jsonl"), "utf8")
    expect(logsBefore).toContain("log-only-sentinel")

    const backupResponse = await fetch(`${baseUrl}/api/data/backups`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 0 }),
    })
    expect(backupResponse.status).toBe(200)
    const backupDir = await readdir(path.join(root, "backups", "manual"))
    const backupText = await readFile(
      path.join(root, "backups", "manual", backupDir[0] ?? ""),
      "utf8"
    )
    expect(backupText).not.toContain("log-only-sentinel")
    expect(backupText).not.toContain("diagnostics.persist-degraded")

    const archive = (
      (await (await fetch(`${baseUrl}/api/data/archive`)).json()) as {
        data: { schema: string }
      }
    ).data
    const archiveText = JSON.stringify(archive)
    expect(archiveText).not.toContain("log-only-sentinel")
    expect(archiveText).not.toContain("logs")
    expect(Object.keys(archive)).not.toContain("logs")

    const inspect = (await (
      await fetch(`${baseUrl}/api/data/archive/inspect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(archive),
      })
    ).json()) as { data: { archiveHash: string } }
    const replaceResponse = await fetch(`${baseUrl}/api/data/archive/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedRevision: await dataService.currentRevision(),
        archiveHash: inspect.data.archiveHash,
        mode: "replace",
        archive,
      }),
    })
    expect(replaceResponse.status).toBe(200)
    await settle()

    const logsAfter = await readFile(path.join(root, "logs", "web-20261217.jsonl"), "utf8")
    expect(logsAfter).toContain("log-only-sentinel")
    const listed = (await (await fetch(`${baseUrl}/api/diagnostics/events?limit=100`)).json()) as {
      events: Array<{ id: string }>
    }
    expect(listed.events.some((event) => event.id === "log-only-sentinel")).toBe(true)
  })

  it("refuses business transactions that target the logs directory", async () => {
    const root = await createRoot()
    const { dataService } = await startDiagnosticsApp(root)
    await expect(
      dataService.commitJsonWrites({
        writes: [{ relativePath: "logs/web-20261217.jsonl", value: { hijack: true } }],
        domains: ["archive"],
        reason: "test",
        expectedRevision: 0,
      })
    ).rejects.toThrow("Diagnostic logs are outside the business data tree.")
  })
})
