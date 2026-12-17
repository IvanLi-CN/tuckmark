import { describe, expect, it } from "vitest"

import {
  describeDiagnosticError,
  sanitizeDiagnosticData,
  sanitizeDiagnosticEvent,
  sanitizeDiagnosticMessage,
  sanitizeDiagnosticText,
  sanitizeDiagnosticUrl,
} from "./sanitize.js"
import type { DiagnosticEvent } from "./types.js"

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
})
