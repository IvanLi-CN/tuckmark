import "fake-indexeddb/auto"
import { describe, expect, it } from "vitest"

import { logApiRequest } from "./helpers.js"
import { DiagnosticsIdbSink } from "./idb-sink.js"
import { DiagnosticLogger, resolveDiagnosticMinimumLevel } from "./logger.js"
import { DIAGNOSTIC_CODES, type DiagnosticEvent } from "./types.js"

describe("diagnostic logger", () => {
  it("tracks memory ring, last error and status without throwing", () => {
    const logger = new DiagnosticLogger({ persistence: false, memoryCapacity: 2 })
    const status = logger.getStatus()
    expect(status.persistence).toBe("disabled")
    expect(status.lastError).toBeNull()

    logger.info("app", DIAGNOSTIC_CODES.appBoot, { message: "boot", data: { surface: "x" } })
    const error = logger.error("route", DIAGNOSTIC_CODES.routeError, {
      message: "route failed",
      data: { kind: "chunk" },
    })
    logger.info("route", DIAGNOSTIC_CODES.routeChanged, { data: { to: "/templates" } })

    const next = logger.getStatus()
    expect(next.memoryEventCount).toBe(2)
    expect(next.lastError?.id).toBe(error?.id)
    expect(next.lastError?.code).toBe("route.error")
    expect(logger.getStatus()).toBe(next)
  })

  it("never throws when sanitization receives hostile data", () => {
    const logger = new DiagnosticLogger({ persistence: false })
    expect(() => {
      logger.log("info", "app", DIAGNOSTIC_CODES.appBoot, {
        message: "x".repeat(10_000),
        data: {
          bad: { nested: true } as never,
          list: [1, 2] as never,
          route: "https://user:pass@host.test/path?token=secret#x",
        },
      })
    }).not.toThrow()
    expect(logger.getStatus().memoryEventCount).toBe(1)
  })

  it("clears diagnostics without touching anything else and records the clear", async () => {
    const logger = new DiagnosticLogger({ persistence: false })
    logger.info("app", DIAGNOSTIC_CODES.appBoot, { message: "boot" })
    await logger.clear()
    const events = logger.getStatus()
    expect(events.memoryEventCount).toBe(1)
    expect(events.lastError).toBeNull()
    expect(logger.getStatus().persistence).toBe("disabled")
  })

  it("propagates a sink clear failure instead of reporting success", async () => {
    const sink = {
      clear: async () => {
        throw new Error("clear failed")
      },
    } as unknown as DiagnosticsIdbSink
    const logger = new DiagnosticLogger({ sink })
    logger.info("app", DIAGNOSTIC_CODES.appBoot, { message: "boot" })
    await expect(logger.clear()).rejects.toThrow("clear failed")
    expect(logger.getStatus().memoryEventCount).toBe(1)
  })

  it("degrades to memory-only with exactly one warn when persistence fails", async () => {
    const quotaFactory = {
      open() {
        throw new DOMException("quota", "QuotaExceededError")
      },
    } as unknown as IDBFactory
    const logger = new DiagnosticLogger({
      databaseName: `tuckmark-diagnostics-logger-${crypto.randomUUID()}`,
      factory: quotaFactory,
    })
    logger.info("app", DIAGNOSTIC_CODES.appBoot, { message: "boot" })
    await logger.start()
    await logger.start()
    const status = logger.getStatus()
    expect(status.persistence).toBe("degraded")
    expect(status.persistenceReason).toBe("quota")

    const bundle = await logger.createBundle()
    const degradedWarns = bundle.events.filter(
      (event) => event.code === "diagnostics.persist-degraded"
    )
    expect(degradedWarns).toHaveLength(1)
    expect(degradedWarns[0]?.level).toBe("warn")
    expect(degradedWarns[0]?.data).toMatchObject({ reason: "quota", mode: "memory-only" })
    await logger.shutdown()
  })

  it("reads persisted count and last error from sink stats", async () => {
    const sink = new DiagnosticsIdbSink({
      databaseName: `tuckmark-diagnostics-logger-${crypto.randomUUID()}`,
      flushDelayMs: 10_000,
    })
    const logger = new DiagnosticLogger({ sink })
    await logger.start()
    expect(logger.getStatus().persistedEventCount).toBe(0)

    const persistedError: DiagnosticEvent = {
      id: "persisted-error",
      timestamp: "2026-12-17T08:00:00.000Z",
      level: "error",
      scope: "app",
      code: DIAGNOSTIC_CODES.appUnhandledError,
      message: "boom",
      traceId: null,
      data: {},
    }
    sink.enqueue(persistedError)
    await sink.flush()
    logger.notifyStatusChanged()

    const status = logger.getStatus()
    expect(status.persistedEventCount).toBe(1)
    expect(status.lastError?.id).toBe("persisted-error")
    await logger.shutdown()
  })
})

describe("diagnostic debug gating", () => {
  it("suppresses debug events by default while keeping info and above", () => {
    const logger = new DiagnosticLogger({ persistence: false })
    expect(logger.debug("api", DIAGNOSTIC_CODES.apiRequest, { message: "debug" })).toBeNull()
    logger.info("app", DIAGNOSTIC_CODES.appBoot, { message: "boot" })
    logger.warn("app", DIAGNOSTIC_CODES.pwaOffline, { message: "warn" })
    expect(logger.getStatus().memoryEventCount).toBe(2)
    logger.debug("api", DIAGNOSTIC_CODES.apiRequest, { message: "dropped" })
    expect(logger.getStatus().memoryEventCount).toBe(2)
  })

  it("drops successful api request events at the default minimum level", () => {
    const defaultLogger = new DiagnosticLogger({ persistence: false })
    logApiRequest(defaultLogger, {
      client: "service-api",
      method: "GET",
      path: "/api/templates",
      status: 200,
      ok: true,
      durationMs: 8,
      traceId: "trace-ok",
    })
    expect(defaultLogger.getStatus().memoryEventCount).toBe(0)

    const failedLogger = new DiagnosticLogger({ persistence: false })
    logApiRequest(failedLogger, {
      client: "service-api",
      method: "GET",
      path: "/api/templates",
      status: 503,
      ok: false,
      durationMs: 8,
      traceId: "trace-fail",
    })
    expect(failedLogger.getStatus().memoryEventCount).toBe(1)
    expect(failedLogger.getStatus().lastError).toBeNull()
  })

  it("records debug events when minimumLevel is debug", async () => {
    const logger = new DiagnosticLogger({ persistence: false, minimumLevel: "debug" })
    logApiRequest(logger, {
      client: "service-api",
      method: "GET",
      path: "/api/templates",
      status: 200,
      ok: true,
      durationMs: 8,
      traceId: "trace-ok",
    })
    const events = logger.getStatus()
    expect(events.memoryEventCount).toBe(1)
    const bundle = await logger.createBundle()
    expect(bundle.events[0]?.level).toBe("debug")
    expect(logger.debug("api", DIAGNOSTIC_CODES.apiRequest, { message: "debug" })?.level).toBe(
      "debug"
    )
    expect(logger.getStatus().memoryEventCount).toBe(2)
  })

  it("resolves the verbose opt-in from query or local storage", () => {
    expect(resolveDiagnosticMinimumLevel({ search: "", storageValue: null })).toBe("info")
    expect(resolveDiagnosticMinimumLevel({ search: "?demo=true", storageValue: null })).toBe("info")
    expect(resolveDiagnosticMinimumLevel({ search: "?diagnostics=verbose" })).toBe("debug")
    expect(
      resolveDiagnosticMinimumLevel({
        search: "?demo=true&diagnostics=verbose",
        storageValue: null,
      })
    ).toBe("debug")
    expect(resolveDiagnosticMinimumLevel({ search: "", storageValue: "debug" })).toBe("debug")
    expect(resolveDiagnosticMinimumLevel({ search: "", storageValue: "verbose" })).toBe("info")
  })
})
