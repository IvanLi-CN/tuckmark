import { strFromU8, unzipSync } from "fflate"
import { describe, expect, it } from "vitest"
import type { DiagnosticsBundle } from "./bundle.js"
import { DiagnosticLogger } from "./logger.js"
import { DIAGNOSTIC_CODES } from "./types.js"

const SECRETS = [
  "sk-test-SENTINELKEY1234",
  "SENTINEL-BEARER-TOKEN",
  "SENTINEL-AGENT-KEY",
  "SENTINEL-QUERY",
  "SENTINEL-HASH",
  "SENTINEL-PROMPT",
  "SENTINEL-TEMPLATE",
  "SENTINEL-INVENTORY",
  "SENTINEL-ORDER",
  "SENTINEL-LABEL",
  "SENTINEL-USER-INFO",
]

function collectBundleText(bundle: DiagnosticsBundle): string {
  const zipped = unzipSync(bundle.zip)
  return [
    ...Object.values(bundle.files).map((bytes) => strFromU8(bytes)),
    ...Object.values(zipped).map((bytes) => strFromU8(bytes)),
  ].join("\n")
}

describe("diagnostic privacy contract", () => {
  it("never writes sentinel secrets, prompts or business content into a bundle", async () => {
    const logger = new DiagnosticLogger({ persistence: false })
    logger.setDescriptor({
      appVersion: "0.1.0",
      buildRef: "abc1234",
      surface: "browser-static",
      mode: "runtime",
      route: "/system?token=SENTINEL-QUERY#SENTINEL-HASH",
    })

    logger.errorFrom(
      "assistant",
      DIAGNOSTIC_CODES.assistantError,
      new Error(
        `provider 401 for https://user:SENTINEL-USER-INFO@api.test/v1/chat?key=SENTINEL-QUERY#SENTINEL-HASH with Bearer SENTINEL-BEARER-TOKEN and sk-test-SENTINELKEY1234`
      ),
      {
        data: {
          provider: "openai-compatible",
          status: 401,
        },
      }
    )
    logger.info("assistant", DIAGNOSTIC_CODES.assistantTurnStarted, {
      message: "assistant turn started",
      data: {
        apiKey: SECRETS[0] ?? "",
        prompt: "SENTINEL-PROMPT",
        template: "SENTINEL-TEMPLATE",
        templateText: "SENTINEL-TEMPLATE",
        inventory: "SENTINEL-INVENTORY",
        order: "SENTINEL-ORDER",
        label: "SENTINEL-LABEL",
        "x-tuckmark-agent-import-key": "SENTINEL-AGENT-KEY",
        conversationTurns: 2,
      },
    })

    const bundle = await logger.createBundle()
    const text = collectBundleText(bundle)
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret)
    }
    expect(text).toContain("openai-compatible")
    expect(text).toContain("conversationTurns")
    expect(text).toContain("provider 401")
    expect(text).not.toContain("/Users/")
    await logger.shutdown()
  })

  it("keeps API paths but drops their query and fragment", async () => {
    const logger = new DiagnosticLogger({ persistence: false })
    logger.warn("api", DIAGNOSTIC_CODES.apiRequest, {
      message: "API 请求失败。",
      data: {
        client: "devd-data",
        method: "GET",
        path: "/api/data/runtime/snapshot?revision=4#SENTINEL-HASH",
        status: 409,
        ok: false,
        durationMs: 12,
      },
    })
    const bundle = await logger.createBundle()
    const text = collectBundleText(bundle)
    expect(text).toContain("/api/data/runtime/snapshot")
    expect(text).not.toContain("revision=4")
    expect(text).not.toContain("SENTINEL-HASH")
  })

  it("keeps DEVD events sanitized when a bundle merges them", async () => {
    const logger = new DiagnosticLogger({
      persistence: false,
      serverEventsSource: async () => ({
        state: "included",
        events: [
          {
            id: "server-event-1",
            timestamp: "2026-12-17T00:00:00.000Z",
            level: "warn",
            scope: "api",
            code: "api.request",
            message:
              "provider 401 https://user:SENTINEL-USER-INFO@api.test/v1/chat?key=SENTINEL-QUERY",
            traceId: "trace-server-1",
            data: {
              path: "/api/data/status?token=SENTINEL-QUERY",
              status: 503,
              apiKey: "sk-test-SENTINELKEY1234",
              prompt: "SENTINEL-PROMPT",
              template: "SENTINEL-TEMPLATE",
              inventory: "SENTINEL-INVENTORY",
              order: "SENTINEL-ORDER",
              label: "SENTINEL-LABEL",
            },
          },
        ],
      }),
    })
    const bundle = await logger.createBundle()
    const text = collectBundleText(bundle)
    expect(text).toContain("api.request")
    expect(text).toContain("/api/data/status")
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret)
    }
    expect(text).not.toContain("/Users/")
    await logger.shutdown()
  })

  it("sanitizes absolute paths and credentials from the captured environment route", async () => {
    const logger = new DiagnosticLogger({ persistence: false })
    logger.setDescriptor({
      route: "/workspace/SENTINEL-ENV-PATH?token=SENTINEL-ENV-QUERY#SENTINEL-ENV-HASH",
    })
    const environment = logger.captureEnvironment()
    expect(environment.route).toBe("[path]")
    expect(JSON.stringify(environment)).not.toContain("SENTINEL-ENV")

    logger.setDescriptor({ route: "/system/sk-SENTINEL-ENV-TOKEN?token=SENTINEL-ENV-QUERY" })
    const credentialEnvironment = logger.captureEnvironment()
    expect(credentialEnvironment.route).not.toContain("SENTINEL-ENV")
    expect(credentialEnvironment.route).toContain("sk-[redacted]")
  })
})
