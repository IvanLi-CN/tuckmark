import { describe, expect, it } from "vitest"

import { DiagnosticLogger } from "./logger.js"
import { DIAGNOSTIC_CODES } from "./types.js"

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
})
