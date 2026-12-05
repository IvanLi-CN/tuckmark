import { afterEach, describe, expect, it, vi } from "vitest"

import {
  AssistantClientError,
  DemoAssistantClient,
  HttpAssistantClient,
  normalizeAssistantStatus,
  pollAssistantSnapshot,
} from "./assistant-client.js"
import { createSnapshot, FixtureAssistantClient } from "./assistant-fixtures.js"

const fetchMock = vi.fn<typeof fetch>()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function createClient(): HttpAssistantClient {
  return new HttpAssistantClient({ apiBasePath: "/api" })
}

afterEach(() => {
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

describe("HttpAssistantClient", () => {
  it("reads status without exposing credentials", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse({
        configured: true,
        model: "gpt-4.1-mini",
        providerHost: "api.example.test",
        capabilities: { streaming: true, toolCalls: true, vision: false },
        runningTasks: 2,
        apiKey: "must-not-be-used",
      })
    )

    const status = await createClient().getStatus()

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/assistant/status",
      expect.objectContaining({ method: "GET" })
    )
    expect(status).toEqual({
      configured: true,
      model: "gpt-4.1-mini",
      providerHost: "api.example.test",
      capabilities: {
        provider: "openai-completions",
        streaming: true,
        toolCalls: true,
        vision: false,
        webSearch: false,
      },
    })
    expect(JSON.stringify(status)).not.toContain("must-not-be-used")
    expect(JSON.stringify(status)).not.toContain("runningTasks")
  })

  it("submits with the request id in both the idempotency key and body", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse(
        { conversationId: "conversation-1", submissionId: "submission-1", requestId: "req-1" },
        202
      )
    )

    const submission = await createClient().submitMessage("conversation-1", {
      requestId: "req-1",
      content: "生成一个配送标签",
    })

    expect(submission.submissionId).toBe("submission-1")
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe("/api/assistant/conversations/conversation-1/messages")
    expect(init?.method).toBe("POST")
    expect(init?.headers).toMatchObject({ "idempotency-key": "req-1" })
    expect(JSON.parse(String(init?.body))).toEqual({
      requestId: "req-1",
      content: "生成一个配送标签",
    })
  })

  it("maps contract errors to AssistantClientError", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          status: "error",
          code: "provider-rate-limit",
          message: "请求过于频繁。",
          retryable: true,
        },
        429
      )
    )

    const error = await createClient()
      .getSnapshot("conversation-1")
      .catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(AssistantClientError)
    expect(error).toMatchObject({
      code: "provider-rate-limit",
      message: "请求过于频繁。",
      retryable: true,
      httpStatus: 429,
    })
  })

  it("reports an unreachable service when fetch itself fails", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockRejectedValue(new TypeError("fetch failed"))

    await expect(createClient().getStatus()).rejects.toMatchObject({
      code: "service-unavailable",
      retryable: true,
    })
  })

  it("sends approval decisions to the approval endpoint", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse({
        approval: {
          id: "approval/1",
          conversationId: "conversation-1",
          turnId: null,
          tool: "templates.save",
          title: "保存模板候选",
          summary: "配送标签",
          inputDigest: "sha256:abc",
          status: "confirmed",
          createdAt: 1,
          expiresAt: 2,
        },
      })
    )

    const approval = await createClient().confirmApproval("conversation-1", "approval/1", "confirm")

    expect(approval.id).toBe("approval/1")
    expect(approval.status).toBe("confirmed")
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe("/api/assistant/conversations/conversation-1/approvals/approval%2F1/confirm")
    expect(JSON.parse(String(init?.body))).toEqual({ action: "confirm" })
  })

  it("unwraps usage envelopes and normalizes missing fields", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse({
        usage: {
          input: 10,
          output: 4,
          totalTokens: 14,
          requests: 1,
          models: { "fixture-model": { input: 10, output: 4, totalTokens: 14 } },
        },
      })
    )

    const usage = await createClient().getUsage()

    expect(usage.totalTokens).toBe(14)
    expect(usage.requests).toBe(1)
    expect(usage.models["fixture-model"]?.totalTokens).toBe(14)
    expect(usage.cost).toBe(0)
  })

  it("creates conversations with the flat route context the server expects", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          conversation: {
            schema: "tuckmark.assistant-conversation.v1",
            id: "conv-1",
            title: null,
            createdAt: "2026-12-04T10:00:00.000Z",
            updatedAt: "2026-12-04T10:00:00.000Z",
            status: "active",
            context: { route: "/templates", templateId: "shipping", includeDraft: false },
          },
        },
        201
      )
    )

    const conversation = await createClient().createConversation({
      context: { route: "/templates", templateId: "shipping", includeDraft: false },
    })

    expect(conversation.id).toBe("conv-1")
    const [, init] = fetchMock.mock.calls[0] ?? []
    expect(JSON.parse(String(init?.body))).toEqual({
      route: "/templates",
      templateId: "shipping",
      includeDraft: false,
    })
  })

  it("unwraps the conversation envelope around a snapshot", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse({
        conversation: {
          conversationId: "conv-1",
          sequence: 4,
          status: "idle",
          title: null,
          turns: [],
          messages: [],
          approvals: [],
          usage: {},
          updatedAt: 1,
          context: { route: "/templates", templateId: null, includeDraft: false },
        },
      })
    )

    const snapshot = await createClient().getSnapshot("conv-1")

    expect(snapshot.conversationId).toBe("conv-1")
    expect(snapshot.sequence).toBe(4)
  })

  it("reads the config view without a key", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse({
        configured: true,
        baseUrl: "https://api.example.test/v1",
        model: "gpt-4.1-mini",
        apiKeyConfigured: true,
        providerHost: "api.example.test",
        maxTurnTokens: 2_000,
        source: "file",
        apiKey: "must-not-be-used",
      })
    )

    const config = await createClient().getConfig()

    expect(config).toEqual({
      configured: true,
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4.1-mini",
      apiKeyConfigured: true,
      providerHost: "api.example.test",
      maxTurnTokens: 2_000,
      source: "file",
    })
    expect(JSON.stringify(config)).not.toContain("must-not-be-used")
  })

  it("saves the per-turn token cap with the config", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValue(
      jsonResponse({
        configured: true,
        baseUrl: "https://api.example.test/v1",
        model: "gpt-4.1-mini",
        apiKeyConfigured: true,
        providerHost: "api.example.test",
        maxTurnTokens: 500,
        source: "file",
      })
    )

    const config = await createClient().saveConfig({
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4.1-mini",
      maxTurnTokens: 500,
    })

    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe("/api/assistant/config")
    expect(init?.method).toBe("PUT")
    expect(JSON.parse(String(init?.body))).toEqual({
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4.1-mini",
      maxTurnTokens: 500,
    })
    expect(config.maxTurnTokens).toBe(500)
  })

  it("does not trust a status payload that claims capabilities of the wrong shape", () => {
    expect(normalizeAssistantStatus({ configured: true, capabilities: ["streaming"] })).toEqual({
      configured: true,
      model: null,
      providerHost: null,
      capabilities: null,
    })
  })

  it("normalizes recent tasks and clears history through the collection endpoint", async () => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        tasks: [
          {
            conversationId: "conversation-1",
            conversationTitle: "模板诊断",
            turnId: "turn-1",
            status: "failed",
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_100_000,
            modelSteps: 2,
            toolCalls: 1,
            error: { code: "budget-exceeded", message: "超限", retryable: false },
          },
          { conversationId: "bad" },
        ],
      })
    )
    fetchMock.mockResolvedValueOnce(jsonResponse({ deleted: 2 }))

    const client = createClient()
    const tasks = await client.getTasks()
    const cleared = await client.clearConversations()

    expect(tasks).toEqual([
      {
        conversationId: "conversation-1",
        conversationTitle: "模板诊断",
        turnId: "turn-1",
        status: "failed",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_100_000,
        modelSteps: 2,
        toolCalls: 1,
        error: { code: "budget-exceeded", message: "超限", retryable: false },
      },
    ])
    expect(cleared).toEqual({ deleted: 2 })
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/assistant/tasks")
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/assistant/conversations")
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("DELETE")
  })
})

describe("pollAssistantSnapshot", () => {
  it("polls a running snapshot and stops once it is idle", async () => {
    const client = new FixtureAssistantClient()
    const getSnapshot = vi.spyOn(client, "getSnapshot")
    getSnapshot
      .mockResolvedValueOnce(createSnapshot({ status: "running" }))
      .mockResolvedValueOnce(createSnapshot({ status: "idle" }))
    const statuses: string[] = []

    const stop = pollAssistantSnapshot({
      client,
      conversationId: "conversation-1",
      intervalMs: 1,
      onSnapshot: (snapshot) => statuses.push(snapshot.status),
      onError: () => undefined,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    stop()

    expect(statuses).toEqual(["running", "idle"])
    expect(getSnapshot).toHaveBeenCalledTimes(2)
  })
})

describe("DemoAssistantClient", () => {
  it("scripts a turn into a pending approval without any fetch", async () => {
    vi.stubGlobal("fetch", fetchMock)
    let now = 1_000
    const client = new DemoAssistantClient(undefined, () => now)
    const conversations = await client.listConversations()
    const conversationId = conversations[0]?.id
    if (!conversationId) {
      throw new Error("Demo client did not seed a conversation")
    }

    const submission = await client.submitMessage(conversationId, {
      requestId: "demo-request",
      content: "生成一个 50 × 30 mm 的标签",
    })
    const running = await client.getSnapshot(conversationId)
    now += 1_300
    const completed = await client.getSnapshot(conversationId)

    expect(submission.requestId).toBe("demo-request")
    expect(running.status).toBe("running")
    expect(completed.status).toBe("idle")
    expect(completed.approvals[0]?.status).toBe("pending")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("deduplicates the same request id", async () => {
    const client = new DemoAssistantClient(undefined, () => 1_000)
    const conversations = await client.listConversations()
    const conversationId = conversations[0]?.id
    if (!conversationId) {
      throw new Error("Demo client did not seed a conversation")
    }

    const first = await client.submitMessage(conversationId, {
      requestId: "same-request",
      content: "第一句",
    })
    const second = await client.submitMessage(conversationId, {
      requestId: "same-request",
      content: "第二句",
    })

    expect(second.submissionId).toBe(first.submissionId)
    const snapshot = await client.getSnapshot(conversationId)
    expect(
      snapshot.messages.filter(
        (message) =>
          message.role === "user" &&
          message.parts.some((part) => part.type === "text" && part.text === "第二句")
      )
    ).toHaveLength(0)
  })
})
