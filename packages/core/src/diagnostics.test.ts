import { describe, expect, it } from "vitest"
import type { DiagnosticEvent } from "./diagnostics.js"
import {
  describeDiagnosticError,
  diagnosticLogFileName,
  parseDiagnosticEvent,
  parseDiagnosticLogFileName,
  sanitizeDiagnosticData,
  sanitizeDiagnosticEvent,
  sanitizeDiagnosticMessage,
  sanitizeDiagnosticRequestId,
  sanitizeDiagnosticText,
  sanitizeDiagnosticUrl,
} from "./diagnostics.js"

describe("diagnostic sanitization", () => {
  it("strips query, fragment and userinfo from URL-shaped values", () => {
    expect(
      sanitizeDiagnosticUrl("https://user:pass@example.test/v1/models?api_key=secret#frag")
    ).toBe("https://example.test/v1/models")
    expect(sanitizeDiagnosticUrl("/api/data/runtime/snapshot?revision=3#top")).toBe(
      "/api/data/runtime/snapshot"
    )
  })

  it("redacts credential-shaped values embedded in free text", () => {
    const sanitized = sanitizeDiagnosticText(
      "401 from https://api.test/v1/chat?key=abc with Bearer sk-test-abcdefg and x-tuckmark-agent-import-key: agent-secret"
    )
    expect(sanitized).not.toContain("abc")
    expect(sanitized).not.toContain("sk-test-abcdefg")
    expect(sanitized).not.toContain("agent-secret")
    expect(sanitized).toContain("https://api.test/v1/chat")
  })

  it("drops content, prompt and credential keys from event data", () => {
    const data = sanitizeDiagnosticData({
      route: "/system?token=leak",
      status: 200,
      durationMs: 12.6,
      apiKey: "sk-test-leak",
      prompt: "please save this label",
      templateText: "秘密模板内容",
      inventory: "库存内容",
      label: "标签内容",
      headers: "authorization: bearer",
      nested: { unsafe: true } as never,
      undefinedValue: undefined as never,
    })
    expect(data).toEqual({
      route: "/system",
      status: 200,
      durationMs: 12.6,
    })
  })

  it("truncates long values so a payload cannot ride along", () => {
    const long = "a".repeat(1_000)
    const value = sanitizeDiagnosticMessage(long)
    expect(value).not.toBeNull()
    expect(value?.length ?? 0).toBeLessThan(200)
  })

  it("describes errors without stack or file paths", () => {
    const error = new Error("failed to read /Users/owner/secret/label.json")
    const descriptor = describeDiagnosticError(error)
    expect(descriptor.errorName).toBe("Error")
    expect(descriptor.errorMessage).toContain("failed to read")
    expect(descriptor.errorMessage).not.toContain("/Users/owner")
    expect(descriptor.errorMessage).toContain("[path]")
  })

  it("redacts absolute paths under common server and workspace roots", () => {
    const sanitized = sanitizeDiagnosticText(
      "read /srv/app/secret.json, /data/private/label.csv, /workspace/repo/file.txt and /app/config/settings.json"
    )
    expect(sanitized).not.toContain("/srv")
    expect(sanitized).not.toContain("/data")
    expect(sanitized).not.toContain("/workspace")
    expect(sanitized).not.toContain("/app")
    expect(sanitized).toContain("[path]")
    expect(sanitizeDiagnosticText("/api/data/status")).toBe("/api/data/status")
  })

  it("redacts file URLs in values, text, events and error descriptors", () => {
    expect(sanitizeDiagnosticUrl("file:///Users/owner/secret/label.json?token=leak#frag")).toBe(
      "[path]"
    )
    expect(sanitizeDiagnosticUrl("FILE:///home/owner/secret.txt")).toBe("[path]")
    expect(sanitizeDiagnosticUrl("redirect file:///Users/owner/secret?token=leak")).toBe(
      "redirect [path]"
    )
    const text = sanitizeDiagnosticText(
      "read file:///Users/owner/secret/label.json, FILE:///home/owner/secret.txt and file:///C:/Users/owner/secret.csv"
    )
    expect(text).not.toContain("/Users")
    expect(text).not.toContain("/home")
    expect(text).not.toContain("file://")
    expect(text).toContain("[path]")
    expect(sanitizeDiagnosticText("see file:///Users/owner/My Documents/secret.json")).toBe(
      "see [path]"
    )
    expect(sanitizeDiagnosticText("see file:/Users/owner/My Documents/secret.json")).toBe(
      "see [path]"
    )
    expect(sanitizeDiagnosticMessage("/templates?token=SENTINEL")).toBe("/templates")
    expect(
      sanitizeDiagnosticData({ errorMessage: "GET /api/data/events?token=SENTINEL failed" })
    ).toEqual({ errorMessage: "GET /api/data/events failed" })
    expect(sanitizeDiagnosticMessage("request failed for ?token=SENTINEL")).toBe(
      "request failed for [redacted]"
    )
    expect(sanitizeDiagnosticMessage("/templates#token=SENTINEL")).toBe("/templates")
    expect(sanitizeDiagnosticMessage("failed at /templates#access_token=SECRET")).toBe(
      "failed at /templates"
    )
    expect(sanitizeDiagnosticMessage("请求/templates?token=SENTINEL失败")).toBe("请求/templates")
    expect(
      sanitizeDiagnosticData({ path: "file:///Users/owner/secret.json", status: 200 })
    ).toEqual({ path: "[path]", status: 200 })
    expect(
      describeDiagnosticError(new Error("failed to open file:///Users/owner/secret/label.json"))
        .errorMessage
    ).toBe("failed to open [path]")
    const event = sanitizeDiagnosticEvent({
      id: "file-url-event",
      timestamp: "2026-12-17T00:00:00.000Z",
      level: "warn",
      scope: "api",
      code: "api.request",
      message: "failed file:///Users/owner/secret/label.json",
      traceId: "file:///home/owner/secret/trace",
      data: { path: "file:///srv/private/secret.json" },
    })
    expect(JSON.stringify(event)).not.toContain("file://")
    expect(JSON.stringify(event)).not.toContain("/Users")
    expect(JSON.stringify(event)).not.toContain("/home")
    expect(JSON.stringify(event)).not.toContain("/srv")
  })

  it("re-applies filters to persisted events before export", () => {
    const event: DiagnosticEvent = {
      id: "event-1",
      timestamp: "2026-12-17T00:00:00.000Z",
      level: "error",
      scope: "api",
      code: "api.request",
      message: "Bearer sk-test-abcdefg",
      traceId: "trace-1",
      data: { path: "/api/templates", prompt: "leak" },
    }
    const sanitized = sanitizeDiagnosticEvent(event)
    expect(sanitized.message).not.toContain("sk-test-abcdefg")
    expect(sanitized.data).toEqual({ path: "/api/templates" })
  })

  it("redacts credential and path shapes in id, code and traceId", () => {
    const sanitized = sanitizeDiagnosticEvent({
      id: "sk-live-SENTINEL-ID-TOKEN",
      timestamp: "2026-12-17T00:00:00.000Z",
      level: "warn",
      scope: "api",
      code: "Bearer SENTINEL-CODE-TOKEN",
      message: "API 请求失败。",
      traceId: "/Users/owner/secret/SENTINEL-TRACE?token=SENTINEL-QUERY",
      data: {},
    })
    expect(sanitized.id).toBe("sk-[redacted]")
    expect(sanitized.code).toBe("credential [redacted]")
    expect(sanitized.traceId).toBe("[path]")
    const serialized = JSON.stringify(sanitized)
    expect(serialized).not.toContain("SENTINEL")
    expect(serialized).not.toContain("/Users/owner")
  })
})

describe("diagnostic request id and log file helpers", () => {
  it("accepts bounded opaque request ids and rejects anything else", () => {
    expect(sanitizeDiagnosticRequestId("api-m4x9-1")).toBe("api-m4x9-1")
    expect(sanitizeDiagnosticRequestId("  trace-0123-abcdef  ")).toBe("trace-0123-abcdef")
    expect(sanitizeDiagnosticRequestId("short")).toBeNull()
    expect(sanitizeDiagnosticRequestId("has spaces in it")).toBeNull()
    expect(sanitizeDiagnosticRequestId("bad/id")).toBeNull()
    expect(sanitizeDiagnosticRequestId("a".repeat(81))).toBeNull()
    expect(sanitizeDiagnosticRequestId(null)).toBeNull()
  })

  it("names daily segments and parses them back", () => {
    const date = new Date("2026-12-17T23:59:59.000Z")
    expect(diagnosticLogFileName("devd", date)).toBe("devd-20261217.jsonl")
    expect(diagnosticLogFileName("web", date, 1)).toBe("web-20261217-01.jsonl")
    expect(parseDiagnosticLogFileName("devd-20261217.jsonl")).toEqual({
      source: "devd",
      dateStamp: "20261217",
      segment: 0,
    })
    expect(parseDiagnosticLogFileName("web-20261217-12.jsonl")).toEqual({
      source: "web",
      dateStamp: "20261217",
      segment: 12,
    })
    expect(parseDiagnosticLogFileName("other-20261217.jsonl")).toBeNull()
    expect(parseDiagnosticLogFileName("../devd-20261217.jsonl")).toBeNull()
  })

  it("parses untrusted events, normalizes timestamps and drops denied data", () => {
    const parsed = parseDiagnosticEvent({
      id: "event-1",
      timestamp: "2026-12-17T08:00:00+08:00",
      level: "warn",
      scope: "api",
      code: "api.request",
      message: "Bearer SENTINEL-TOKEN",
      traceId: "trace-1",
      data: {
        method: "GET",
        path: "/api/data/status?token=SENTINEL",
        apiKey: "SENTINEL-KEY",
        headers: "SENTINEL-HEADERS",
        nested: { nope: true },
      },
    })
    expect(parsed).toEqual({
      id: "event-1",
      timestamp: "2026-12-17T00:00:00.000Z",
      level: "warn",
      scope: "api",
      code: "api.request",
      message: "credential [redacted]",
      traceId: "trace-1",
      data: { method: "GET", path: "/api/data/status" },
    })
    expect(parseDiagnosticEvent({ ...parsed, level: "critical" })).toBeNull()
    expect(parseDiagnosticEvent({ ...parsed, scope: "network" })).toBeNull()
    expect(parseDiagnosticEvent({ ...parsed, timestamp: "not-a-date" })).toBeNull()
    expect(parseDiagnosticEvent("nope")).toBeNull()
  })
})
