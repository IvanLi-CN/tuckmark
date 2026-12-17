import { strFromU8, unzipSync } from "fflate"
import { describe, expect, it } from "vitest"
import { DiagnosticLogger } from "./logger.js"
import {
  DIAGNOSTICS_ENVIRONMENT_FILE,
  DIAGNOSTICS_EVENTS_FILE,
  DIAGNOSTICS_MANIFEST_FILE,
  DIAGNOSTICS_SUMMARY_FILE,
} from "./types.js"

function createLogger(): DiagnosticLogger {
  const logger = new DiagnosticLogger({ persistence: false })
  logger.setDescriptor({
    appVersion: "0.1.0",
    buildRef: "abc1234",
    surface: "browser-static",
    mode: "runtime",
    route: "/system",
  })
  return logger
}

describe("diagnostics bundle", () => {
  it("contains manifest, environment, events.jsonl and summary", async () => {
    const logger = createLogger()
    logger.info("app", "app.boot", { message: "应用已启动。", data: { surface: "browser-static" } })
    logger.warn("api", "api.request", {
      message: "API 请求失败。",
      traceId: "trace-1",
      data: { client: "service-api", method: "GET", path: "/api/printers", status: 503 },
    })
    logger.error("route", "route.error", { message: "页面路由加载失败。", data: { kind: "chunk" } })

    const bundle = await logger.createBundle()
    expect(Object.keys(bundle.files).sort()).toEqual(
      [
        DIAGNOSTICS_ENVIRONMENT_FILE,
        DIAGNOSTICS_EVENTS_FILE,
        DIAGNOSTICS_MANIFEST_FILE,
        DIAGNOSTICS_SUMMARY_FILE,
      ].sort()
    )
    expect(bundle.manifest).toMatchObject({
      schema: "tuckmark.diagnostics-bundle.v1",
      eventCount: 3,
      appVersion: "0.1.0",
      buildRef: "abc1234",
      surface: "browser-static",
      mode: "runtime",
      route: "/system",
      levelCounts: { info: 1, warn: 1, error: 1, debug: 0 },
      persistence: { mode: "disabled", reason: null },
    })
    expect(bundle.manifest.files.map((file) => file.path).sort()).toEqual(
      [DIAGNOSTICS_ENVIRONMENT_FILE, DIAGNOSTICS_EVENTS_FILE, DIAGNOSTICS_SUMMARY_FILE].sort()
    )
    for (const file of bundle.manifest.files) {
      expect(bundle.files[file.path]?.byteLength).toBe(file.bytes)
    }

    const lines = strFromU8(bundle.files[DIAGNOSTICS_EVENTS_FILE] ?? new Uint8Array())
      .trim()
      .split("\n")
    expect(lines).toHaveLength(3)
    const parsed = lines.map((line) => JSON.parse(line) as { code: string })
    expect(parsed.map((event) => event.code)).toEqual(["app.boot", "api.request", "route.error"])

    const summary = strFromU8(bundle.files[DIAGNOSTICS_SUMMARY_FILE] ?? new Uint8Array())
    expect(summary).toContain("# Tuckmark 诊断包")
    expect(summary).toContain("事件总数：3")
    expect(summary).toContain("/system")
    expect(summary).toContain("不会自动上传")

    const environment = JSON.parse(
      strFromU8(bundle.files[DIAGNOSTICS_ENVIRONMENT_FILE] ?? new Uint8Array())
    ) as { schema: string; surface: string; mode: string }
    expect(environment.schema).toBe("tuckmark.diagnostics-environment.v1")
    expect(environment.surface).toBe("browser-static")
    expect(environment.mode).toBe("runtime")

    const unzipped = unzipSync(bundle.zip)
    expect(Object.keys(unzipped).sort()).toEqual(Object.keys(bundle.files).sort())
    expect(strFromU8(unzipped[DIAGNOSTICS_MANIFEST_FILE] ?? new Uint8Array())).toContain(
      "tuckmark.diagnostics-bundle.v1"
    )
    expect(bundle.fileName).toMatch(/^tuckmark-diagnostics-.*\.zip$/u)
  })

  it("sorts events and reports the time range in the manifest", async () => {
    const logger = createLogger()
    logger.info("app", "app.boot", { message: "first" })
    logger.info("app", "route.changed", { message: "second" })
    const bundle = await logger.createBundle()
    expect(bundle.events.map((event) => event.code)).toEqual(["app.boot", "route.changed"])
    expect(bundle.manifest.oldestEventAt).toBe(bundle.events[0]?.timestamp ?? null)
    expect(bundle.manifest.newestEventAt).toBe(
      bundle.events[bundle.events.length - 1]?.timestamp ?? null
    )
  })
})
