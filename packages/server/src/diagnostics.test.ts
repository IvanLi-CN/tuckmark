import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { DevdDiagnosticsService } from "./diagnostics.js"

const cleanup: string[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((item) => rm(item, { recursive: true, force: true })))
})

async function createRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-diagnostics-"))
  cleanup.push(root)
  return root
}

function createClock(start: string) {
  let current = Date.parse(start)
  return {
    now: () => current,
    advance(ms: number) {
      current += ms
    },
  }
}

describe("DEVD diagnostics service", () => {
  it("appends sanitized JSONL events under logs/ and lists them oldest first", async () => {
    const root = await createRoot()
    const clock = createClock("2026-12-17T08:00:00.000Z")
    const service = new DevdDiagnosticsService(root, { now: clock.now })

    service.record({
      level: "warn",
      scope: "api",
      code: "api.request",
      message: "Bearer SENTINEL-BEARER",
      traceId: "trace-1",
      data: {
        method: "GET",
        path: "/api/data/status?token=SENTINEL-QUERY",
        apiKey: "SENTINEL-KEY",
        headers: "SENTINEL-HEADERS",
        requestId: "trace-1",
      },
    })
    clock.advance(1_000)
    const accepted = service.acceptWebEvents([
      {
        id: "web-1",
        timestamp: "2026-12-17T08:00:02.000Z",
        level: "info",
        scope: "app",
        code: "app.boot",
        message: "boot",
        traceId: null,
        data: { surface: "server-http", requestId: "trace-1" },
      },
    ])
    await service.flush()

    expect(accepted).toEqual({ accepted: 1, rejected: 0, duplicates: 0 })
    const names = (await readdir(path.join(root, "logs"))).sort()
    expect(names).toHaveLength(2)
    expect(names).toEqual(["devd-20261217.jsonl", "web-20261217.jsonl"])

    const devdContent = await readFile(path.join(root, "logs", names[0] ?? ""), "utf8")
    expect(devdContent).toContain("api.request")
    expect(devdContent).toContain("/api/data/status")
    expect(devdContent).toContain("trace-1")
    expect(devdContent).not.toContain("SENTINEL-BEARER")
    expect(devdContent).not.toContain("SENTINEL-QUERY")
    expect(devdContent).not.toContain("SENTINEL-KEY")
    expect(devdContent).not.toContain("SENTINEL-HEADERS")

    const listed = await service.listEvents({})
    expect(listed.events.map((event) => event.code)).toEqual(["api.request", "app.boot"])
    expect(listed.total).toBe(2)
    expect(listed.truncated).toBe(false)

    const limited = await service.listEvents({ limit: 1 })
    expect(limited.events).toHaveLength(1)
    expect(limited.events[0]?.code).toBe("app.boot")
    expect(limited.truncated).toBe(true)

    const since = await service.listEvents({ since: "2026-12-17T08:00:01.000Z" })
    expect(since.events.map((event) => event.id)).toEqual(["web-1"])

    const devdOnly = await service.listEvents({ source: "devd" })
    expect(devdOnly.events.map((event) => event.code)).toEqual(["api.request"])
    const webOnly = await service.listEvents({ source: "web" })
    expect(webOnly.events.map((event) => event.code)).toEqual(["app.boot"])

    await service.shutdown()
  })

  it("rotates daily files at the segment limit and prunes files older than retention", async () => {
    const root = await createRoot()
    const clock = createClock("2026-12-17T10:00:00.000Z")
    await mkdir(path.join(root, "logs"), { recursive: true })
    await writeFile(
      path.join(root, "logs", "devd-20260101.jsonl"),
      `${JSON.stringify({
        id: "old-event",
        timestamp: "2026-01-01T00:00:00.000Z",
        level: "warn",
        scope: "api",
        code: "api.request",
        message: null,
        traceId: null,
        data: {},
      })}\n`,
      "utf8"
    )

    const service = new DevdDiagnosticsService(root, {
      now: clock.now,
      segmentBytes: 260,
      retentionDays: 7,
    })

    const batch = (index: number) =>
      Array.from({ length: 2 }, (_, offset) => ({
        id: `web-${index}-${offset}`,
        timestamp: new Date(clock.now() + offset).toISOString(),
        level: "info",
        scope: "app",
        code: "app.boot",
        message: "boot",
        traceId: null,
        data: { surface: "server-http", note: "segment-rotation-fixture" },
      }))

    service.acceptWebEvents(batch(0))
    await service.flush()
    clock.advance(1_000)
    service.acceptWebEvents(batch(1))
    await service.flush()

    const names = (await readdir(path.join(root, "logs"))).sort()
    expect(names).toEqual(["web-20261217-01.jsonl", "web-20261217.jsonl"])
    expect(names).not.toContain("devd-20260101.jsonl")

    const second = await readFile(path.join(root, "logs", "web-20261217-01.jsonl"), "utf8")
    expect(second).toContain("web-1-0")
    await service.shutdown()
  })

  it("rotates the oldest segment at the daily cap without permanently degrading", async () => {
    const root = await createRoot()
    const clock = createClock("2026-12-17T10:00:00.000Z")
    const service = new DevdDiagnosticsService(root, {
      now: clock.now,
      segmentBytes: 1,
    })
    const event = (index: number) => ({
      id: `cap-${index}`,
      timestamp: new Date(clock.now() + index).toISOString(),
      level: "info" as const,
      scope: "app" as const,
      code: "app.boot",
      message: "boot",
      traceId: null,
      data: { surface: "server-http", note: "segment-cap-fixture" },
    })

    for (let index = 0; index < 21; index += 1) {
      service.acceptWebEvents([event(index)])
      await service.flush()
    }
    const names = (await readdir(path.join(root, "logs"))).sort()
    expect(names).toHaveLength(20)
    expect(await readFile(path.join(root, "logs", "web-20261217.jsonl"), "utf8")).toContain(
      "cap-20"
    )
    service.acceptWebEvents([event(21)])
    await service.flush()
    const afterSecondRotation = await Promise.all(
      (await readdir(path.join(root, "logs"))).map((name) =>
        readFile(path.join(root, "logs", name), "utf8")
      )
    )
    expect(afterSecondRotation.join("\n")).toContain("cap-20")
    expect(afterSecondRotation.join("\n")).not.toContain('"cap-1"')
    expect((await service.status()).degradedReason).toBeNull()

    clock.advance(86_400_000)
    service.acceptWebEvents([event(22)])
    await service.flush()
    expect(await readdir(path.join(root, "logs"))).toContain("web-20261218.jsonl")
    expect((await service.status()).degradedReason).toBeNull()
    await service.shutdown()
  })

  it("reads a bounded tail when the newest log file exceeds the scan budget", async () => {
    const root = await createRoot()
    const clock = createClock("2026-12-17T10:00:00.000Z")
    const writer = new DevdDiagnosticsService(root, { now: clock.now })
    for (let index = 0; index < 8; index += 1) {
      writer.record({
        level: "warn",
        scope: "api",
        code: "api.request",
        message: "request",
        traceId: `trace-${index}`,
        data: { method: "GET", path: `/api/data/status/${index}`, status: 503 },
      })
    }
    await writer.flush()
    await writer.shutdown()

    const reader = new DevdDiagnosticsService(root, {
      now: clock.now,
      maxEventScanBytes: 500,
    })
    const listed = await reader.listEvents({ limit: 100 })
    expect(listed.truncated).toBe(true)
    expect(listed.events.some((item) => item.traceId === "trace-7")).toBe(true)
    await reader.shutdown()
  })

  it("dedupes browser event ids within the process", async () => {
    const root = await createRoot()
    const service = new DevdDiagnosticsService(root, {
      now: () => Date.parse("2026-12-17T08:00:00Z"),
    })
    const event = {
      id: "web-duplicate",
      timestamp: "2026-12-17T08:00:00.000Z",
      level: "warn",
      scope: "api",
      code: "api.request",
      message: null,
      traceId: null,
      data: { status: 503 },
    }
    expect(service.acceptWebEvents([event])).toEqual({
      accepted: 1,
      rejected: 0,
      duplicates: 0,
    })
    expect(service.acceptWebEvents([event])).toEqual({
      accepted: 0,
      rejected: 0,
      duplicates: 1,
    })
    expect(service.acceptWebEvents([{ nope: true }])).toEqual({
      accepted: 0,
      rejected: 1,
      duplicates: 0,
    })
    await service.flush()
    const listed = await service.listEvents({})
    expect(listed.events.map((item) => item.id)).toEqual(["web-duplicate"])
    await service.shutdown()
  })

  it("degrades to memory with one warn when the logs directory cannot be written", async () => {
    const root = await createRoot()
    await writeFile(path.join(root, "logs"), "not a directory", "utf8")
    const service = new DevdDiagnosticsService(root, {
      now: () => Date.parse("2026-12-17T08:00:00Z"),
    })

    const recorded = service.record({
      level: "warn",
      scope: "api",
      code: "api.request",
      data: { status: 503, path: "/api/data/status" },
    })
    service.recordRequest({
      requestId: "sk-live-SECRET123",
      method: "GET",
      path: "/api/data/status",
      status: 200,
      durationMs: 1,
    })
    await service.flush()
    const status = await service.status()
    expect(status.degradedReason).not.toBeNull()
    expect(status.degradedReason).not.toContain(root)
    expect(status.files).toEqual([])

    service.record({ level: "error", scope: "api", code: "server.error", message: "boom" })
    await service.flush()
    const listed = await service.listEvents({})
    expect(listed.events.some((event) => event.id === recorded?.id)).toBe(true)
    expect(listed.events.some((event) => event.traceId?.includes("SECRET123"))).toBe(false)
    expect(
      listed.events.filter((event) => event.code === "diagnostics.persist-degraded")
    ).toHaveLength(1)
    expect(listed.events.some((event) => event.message === "boom")).toBe(true)
    await service.shutdown()
  })

  it("reports file names and sizes without exposing absolute paths", async () => {
    const root = await createRoot()
    const service = new DevdDiagnosticsService(root, {
      now: () => Date.parse("2026-12-17T08:00:00Z"),
    })
    service.record({
      level: "info",
      scope: "app",
      code: "app.boot",
      message: "boot",
      data: { surface: "server-http" },
    })
    await service.flush()
    const status = await service.status()
    expect(status.enabled).toBe(true)
    expect(status.logDirectory).toBe("logs")
    expect(status.files).toEqual([
      { name: "devd-20261217.jsonl", bytes: expect.any(Number) as number },
    ])
    expect(status.eventCounts).toEqual({ server: 1, web: 0 })
    expect(status.retainedEventCount).toBe(1)
    expect(JSON.stringify(status)).not.toContain(root)
    await service.shutdown()
  })

  it("classifies failures without persisting raw business error messages", async () => {
    const root = await createRoot()
    const service = new DevdDiagnosticsService(root, {
      now: () => Date.parse("2026-12-17T08:00:00Z"),
    })

    const plain = service.recordFailure({
      scope: "data-dir",
      code: "data-dir.error",
      error: new Error("物料型号 SENTINEL-MATERIAL-NAME 已存在。"),
      requestId: "trace-failure-0001",
      data: { stage: "sync", method: "POST", path: "/api/data/inventory/save-material" },
    })
    const conflict = Object.assign(
      new Error("Archive contains duplicate matrix code SENTINEL-MATRIX-CODE"),
      {
        name: "DevdDataConflictError",
        code: "revision_conflict",
      }
    )
    const classified = service.recordFailure({
      scope: "data-dir",
      code: "data-dir.error",
      error: conflict,
      requestId: "trace-failure-0002",
    })
    await service.flush()

    expect(plain?.data).toMatchObject({
      errorName: "Error",
      errorMessage: "请求处理失败。",
      stage: "sync",
    })
    expect(classified?.data).toMatchObject({
      errorName: "DevdDataConflictError",
      errorCode: "revision_conflict",
      errorMessage: "数据版本冲突。",
    })
    const serialized = JSON.stringify({ plain, classified })
    expect(serialized).not.toContain("SENTINEL")
    const logText = await readFile(path.join(root, "logs", "devd-20261217.jsonl"), "utf8")
    expect(logText).not.toContain("SENTINEL")
    await service.shutdown()
  })
})
