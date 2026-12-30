import "fake-indexeddb/auto"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import type { AssistantSnapshot } from "@tuckmark/assistant"
import { afterEach, describe, expect, it } from "vitest"
import type { ApiClient } from "../api-client.js"
import { readAttachment } from "./attachments.js"
import { BrowserAssistantClient } from "./client.js"
import { createBrowserAssistantStore } from "./store.js"

const apiClient = {
  listTemplates: async () => [],
  listPrinters: async () => [],
  probePrinter: async () => {
    throw new Error("not used")
  },
  getSyncState: async () => {
    throw new Error("not used")
  },
  mergeSyncState: async () => {
    throw new Error("not used")
  },
  previewTemplate: async () => {
    throw new Error("not used")
  },
  previewCanvas: async () => {
    throw new Error("not used")
  },
  previewSafeText: async () => {
    throw new Error("not used")
  },
  printArtifact: async () => {
    throw new Error("not used")
  },
  printTemplate: async () => {
    throw new Error("not used")
  },
  printCanvas: async () => {
    throw new Error("not used")
  },
  printSafeText: async () => {
    throw new Error("not used")
  },
  readArtifactData: async () => {
    throw new Error("not used")
  },
} satisfies ApiClient

/** Per-request reply: a resume needs a different answer than the first call. */
type FakeProviderKind = "text" | "tool" | "loop" | ((index: number) => "text" | "tool")

function startFakeProvider(
  kind: FakeProviderKind = "text",
  onRequest?: (body: unknown) => void
): Promise<{
  baseUrl: string
  close: () => Promise<void>
}> {
  let requestIndex = 0
  const server = createServer((request, response) => {
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "POST, OPTIONS",
      })
      response.end()
      return
    }
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      if (onRequest) {
        try {
          onRequest(JSON.parse(Buffer.concat(chunks).toString("utf8")))
        } catch {
          onRequest(null)
        }
      }
      const requestKind = typeof kind === "function" ? kind(requestIndex) : kind
      requestIndex += 1
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "access-control-allow-origin": "*",
      })
      const chunk = {
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: Date.now(),
        model: "demo",
        choices: [
          {
            index: 0,
            delta:
              requestKind !== "text"
                ? {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call-1",
                        type: "function",
                        function: {
                          name: requestKind === "loop" ? "inventory_list" : "templates_save",
                          arguments:
                            requestKind === "loop"
                              ? "{}"
                              : JSON.stringify({
                                  package: {
                                    schema: "tuckmark.user-template-package.v1",
                                    id: "demo",
                                    name: "Demo",
                                    canvas: { width: 400, height: 240 },
                                    fields: [],
                                  },
                                }),
                        },
                      },
                    ],
                  }
                : { role: "assistant", content: "pong" },
            finish_reason: null,
          },
        ],
      }
      const finish = {
        ...chunk,
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: requestKind === "text" ? "stop" : "tool_calls",
          },
        ],
      }
      response.write(`data: ${JSON.stringify(chunk)}\n\n`)
      response.write(`data: ${JSON.stringify(finish)}\n\n`)
      response.write(
        `data: ${JSON.stringify({
          ...chunk,
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })}\n\n`
      )
      response.write("data: [DONE]\n\n")
      response.end()
    })
  })
  return (async () => {
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address() as AddressInfo
    return {
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      close: async () => {
        server.close()
        await once(server, "close")
      },
    }
  })()
}

function startFailingProvider(
  status: number,
  body: string
): Promise<{
  baseUrl: string
  close: () => Promise<void>
}> {
  const server = createServer((request, response) => {
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "POST, OPTIONS",
      })
      response.end()
      return
    }
    request.resume()
    request.on("end", () => {
      response.writeHead(status, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
      })
      response.end(body)
    })
  })
  return (async () => {
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address() as AddressInfo
    return {
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      close: async () => {
        server.close()
        await once(server, "close")
      },
    }
  })()
}

describe("browser assistant streaming", () => {
  let client: BrowserAssistantClient | null = null
  let provider: Awaited<ReturnType<typeof startFakeProvider>> | null = null

  afterEach(async () => {
    client?.close()
    client = null
    await provider?.close()
    provider = null
  })

  it("streams a provider reply into the browser snapshot and persists it", async () => {
    provider = await startFakeProvider()
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-stream-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    const streamed = new Promise<{ role: string; text: string }>((resolve, reject) => {
      client?.subscribeSnapshot?.(
        conversation.id,
        (snapshot) => {
          const assistantText = snapshot.messages
            .filter((message) => message.role === "assistant")
            .flatMap((message) => message.parts)
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("")
          if (assistantText.includes("pong")) resolve({ role: "assistant", text: assistantText })
        },
        reject
      )
    })
    await client.submitMessage(conversation.id, { requestId: "request-1", content: "ping" })
    const reply = await streamed
    expect(reply).toEqual({ role: "assistant", text: "pong" })
  })

  it("asks the provider to report token usage", async () => {
    const bodies: Array<Record<string, unknown>> = []
    provider = await startFakeProvider("text", (body) => {
      bodies.push(body as Record<string, unknown>)
    })
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-usage-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await client.submitMessage(conversation.id, { requestId: "request-usage", content: "ping" })
    // Usage is opt-in on the provider adapter: without the flag the finish chunk
    // carries no counts, so the turn budget never fires and the ledger stays 0.
    expect(bodies[0]).toMatchObject({ stream_options: { include_usage: true } })
  })

  it("never asks the provider for a zero output budget", async () => {
    const bodies: Array<Record<string, unknown>> = []
    provider = await startFakeProvider("text", (body) => {
      bodies.push(body as Record<string, unknown>)
    })
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-budget-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    // A zero budget means "no limit" to the stop conditions, but a provider
    // rejects `max_tokens: 0`, so it must not reach the request.
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: 0,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await client.submitMessage(conversation.id, { requestId: "request-budget", content: "ping" })
    const body = bodies[0] ?? {}
    const maxTokens = body.max_tokens ?? body.max_completion_tokens
    expect(typeof maxTokens).toBe("number")
    expect(maxTokens as number).toBeGreaterThanOrEqual(1)
  })

  it("classifies the step limit as budget-exceeded", async () => {
    provider = await startFakeProvider("loop")
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-step-budget-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    const failed = new Promise<AssistantSnapshot>((resolve, reject) => {
      client?.subscribeSnapshot?.(
        conversation.id,
        (snapshot) => {
          if (snapshot.turns.some((turn) => turn.status === "failed")) resolve(snapshot)
        },
        reject
      )
    })
    await client.submitMessage(conversation.id, {
      requestId: "request-step-budget",
      content: "loop",
    })
    const snapshot = await failed
    expect(snapshot.turns.find((turn) => turn.status === "failed")?.error?.code).toBe(
      "budget-exceeded"
    )
    expect(snapshot.turns.find((turn) => turn.status === "failed")?.error?.message).toContain(
      "模型步上限"
    )
  })

  it("classifies the token budget as budget-exceeded", async () => {
    provider = await startFakeProvider("loop")
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-token-budget-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: 1,
    })
    const conversation = await client.createConversation({
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    const failed = new Promise<AssistantSnapshot>((resolve, reject) => {
      client?.subscribeSnapshot?.(
        conversation.id,
        (snapshot) => {
          if (snapshot.turns.some((turn) => turn.status === "failed")) resolve(snapshot)
        },
        reject
      )
    })
    await client.submitMessage(conversation.id, {
      requestId: "request-token-budget",
      content: "loop",
    })
    const snapshot = await failed
    const turn = snapshot.turns.find((entry) => entry.status === "failed")
    expect(turn?.error?.code).toBe("budget-exceeded")
    expect(turn?.error?.message).toContain("token 上限")
  })

  it("classifies a provider image-incompatibility response as invalid-request", async () => {
    provider = await startFailingProvider(
      400,
      JSON.stringify({
        error: {
          message: "image_url is not supported by this model",
          type: "invalid_request_error",
        },
      })
    )
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-image-error-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    )
    const attachments = [await readAttachment(new File([png], "dot.png", { type: "image/png" }))]
    const failed = new Promise<AssistantSnapshot>((resolve, reject) => {
      client?.subscribeSnapshot?.(
        conversation.id,
        (snapshot) => {
          if (snapshot.turns.some((turn) => turn.status === "failed")) resolve(snapshot)
        },
        reject
      )
    })
    await client.submitMessage(conversation.id, {
      requestId: "request-image-error",
      content: "看图片",
      attachments,
    })
    const snapshot = await failed
    const turn = snapshot.turns.find((entry) => entry.status === "failed")
    expect(turn?.error?.code).toBe("invalid-request")
    expect(turn?.error?.message).toContain("不接受图片输入")
  })

  it("projects a provider 400 into a failed turn with its message", async () => {
    provider = await startFailingProvider(
      400,
      JSON.stringify({
        error: {
          message: "The model server refused the request as malformed.",
          type: "invalid_request_error",
        },
      })
    )
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-error-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    const failed = new Promise<AssistantSnapshot>((resolve, reject) => {
      client?.subscribeSnapshot?.(
        conversation.id,
        (snapshot) => {
          if (snapshot.turns.some((turn) => turn.status === "failed")) resolve(snapshot)
        },
        reject
      )
    })
    await client.submitMessage(conversation.id, { requestId: "request-error", content: "ping" })
    const snapshot = await failed
    const turn = snapshot.turns.find((entry) => entry.status === "failed")
    expect(turn?.error?.code).toBe("invalid-request")
    expect(turn?.error?.message).toContain("400")
  })

  it("pauses a write tool for approval", async () => {
    provider = await startFakeProvider("tool")
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-approval-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    const approval = new Promise<AssistantSnapshot>((resolve, reject) => {
      client?.subscribeSnapshot?.(
        conversation.id,
        (snapshot) => {
          if (snapshot.approvals.length > 0) resolve(snapshot)
        },
        reject
      )
    })
    await client.submitMessage(conversation.id, { requestId: "request-tool", content: "保存" })
    const snapshot = await approval
    expect(snapshot.approvals[0]).toMatchObject({
      tool: "templates_save",
      status: "pending",
    })
    const pendingApproval = snapshot.approvals[0]
    expect(
      (pendingApproval?.expiresAt ?? 0) - (pendingApproval?.createdAt ?? 0)
    ).toBeGreaterThanOrEqual(2 * 60 * 60 * 1000)
  })

  it("settles the resumed turn as its own job", async () => {
    provider = await startFakeProvider((index) => (index === 0 ? "tool" : "text"))
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-resume-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    const approval = new Promise<AssistantSnapshot>((resolve, reject) => {
      client?.subscribeSnapshot?.(
        conversation.id,
        (snapshot) => {
          if (snapshot.approvals.length > 0) resolve(snapshot)
        },
        reject
      )
    })
    await client.submitMessage(conversation.id, { requestId: "request-resume", content: "保存" })
    const pending = await approval
    const approvalId = pending.approvals[0]?.id
    expect(approvalId).toBeTruthy()
    await client.confirmApproval(conversation.id, approvalId ?? "", "confirm")
    // The resumed run streams on its own, so wait for both job rows to settle
    // instead of trusting the first idle snapshot, which can arrive before it starts.
    const deadline = Date.now() + 2000
    const settled = async () => {
      const jobs = await store.listJobs(conversation.id)
      return jobs.length === 2 && jobs.every((job) => job.status !== "running") ? jobs : null
    }
    let jobs = await settled()
    while (jobs === null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      jobs = await settled()
    }
    // The resumed run owns a row of its own and reaches a terminal status:
    // resuming before that row existed left it running with nothing to settle it.
    expect(jobs?.map((job) => job.status)).toEqual(["completed", "completed"])
  })

  it("tracks the resumed turn when an approval is denied", async () => {
    provider = await startFakeProvider((index) => (index === 0 ? "tool" : "text"))
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-deny-resume-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    const approval = Promise.withResolvers<AssistantSnapshot>()
    client.subscribeSnapshot(
      conversation.id,
      (snapshot) => {
        if (snapshot.approvals.length > 0) approval.resolve(snapshot)
      },
      approval.reject
    )
    await client.submitMessage(conversation.id, { requestId: "request-deny", content: "保存" })
    const pending = await approval.promise
    const approvalId = pending.approvals[0]?.id
    expect(approvalId).toBeTruthy()
    const resumed = Promise.withResolvers<AssistantSnapshot>()
    client.subscribeSnapshot(
      conversation.id,
      (snapshot) => {
        const assistantText = snapshot.messages
          .filter((message) => message.role === "assistant")
          .flatMap((message) => message.parts)
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("")
        if (snapshot.status === "idle" && assistantText.includes("pong")) resumed.resolve(snapshot)
      },
      resumed.reject
    )
    await client.confirmApproval(conversation.id, approvalId ?? "", "cancel")
    await resumed.promise
    // The resumed stream can emit its idle snapshot just before its job row
    // settles; wait for both rows instead of sampling a transient running state.
    const deadline = Date.now() + 2000
    let jobs: Awaited<ReturnType<typeof store.listJobs>> | null = null
    while (Date.now() < deadline) {
      const current = await store.listJobs(conversation.id)
      if (current.length === 2 && current.every((job) => job.status !== "running")) {
        jobs = current
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    // Denial resumes the model loop too, so it needs its own job row that is
    // settled when that stream ends instead of leaking a running task.
    expect(jobs?.map((job) => job.status)).toEqual(["completed", "completed"])
    expect((await store.getApproval(approvalId ?? ""))?.status).toBe("cancelled")
  })

  it("sends parsed documents and images with the turn", async () => {
    const bodies: Array<{
      messages?: Array<{ role?: string; content?: unknown }>
    }> = []
    provider = await startFakeProvider("text", (body) => {
      bodies.push(body as (typeof bodies)[number])
    })
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-attachment-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    )
    const attachments = [
      await readAttachment(new File(["库存规则：先入先出"], "rules.md", { type: "text/markdown" })),
      await readAttachment(new File([png], "dot.png", { type: "image/png" })),
    ]
    const streamed = new Promise<void>((resolve, reject) => {
      client?.subscribeSnapshot?.(
        conversation.id,
        (snapshot) => {
          const assistantText = snapshot.messages
            .filter((message) => message.role === "assistant")
            .flatMap((message) => message.parts)
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("")
          if (assistantText.includes("pong")) resolve()
        },
        reject
      )
    })
    await client.submitMessage(conversation.id, {
      requestId: "request-attachment",
      content: "看附件",
      attachments,
    })
    await streamed

    const user = bodies[0]?.messages?.find((message) => message.role === "user")
    const parts = Array.isArray(user?.content)
      ? (user.content as Array<Record<string, unknown>>)
      : []
    const textPart = parts.find((part) => part.type === "text")
    expect(String(textPart?.text)).toContain('<attachment name="rules.md"')
    expect(String(textPart?.text)).toContain("库存规则")
    const imagePart = parts.find((part) => part.type === "image_url")
    expect(String((imagePart?.image_url as { url?: string } | undefined)?.url)).toMatch(
      /^data:image\/png;base64,/
    )

    const snapshot = await client.getSnapshot(conversation.id)
    const userMessage = snapshot.messages.find((message) => message.role === "user")
    expect(userMessage?.parts.some((part) => part.type === "file")).toBe(true)
  })

  it("refuses an approval whose window closed", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-expiry-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    const now = Date.now()
    await store.saveApproval({
      id: "approval-expired",
      conversationId: conversation.id,
      toolCallId: "call-expired",
      toolName: "templates_save",
      inputDigest: "{}",
      title: "保存模板候选",
      summary: "过期候选",
      surface: "browser-static",
      target: "browser",
      status: "pending",
      createdAt: now - 60_000,
      expiresAt: now - 1,
      result: null,
      batch: null,
    })

    await expect(
      client.confirmApproval(conversation.id, "approval-expired", "confirm")
    ).rejects.toMatchObject({ code: "approval-expired" })
    expect((await store.getApproval("approval-expired"))?.status).toBe("expired")
    // A later snapshot must keep the expiry instead of reopening the approval.
    expect((await client.getSnapshot(conversation.id)).approvals[0]?.status).toBe("expired")
  })

  it("marks the turn failed when the reply cannot be stored", async () => {
    provider = await startFakeProvider()
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-storage-test-${crypto.randomUUID()}`,
    })
    const failingStore = Object.create(store) as typeof store
    failingStore.saveMessages = async () => {
      throw new DOMException("quota", "QuotaExceededError")
    }
    client = new BrowserAssistantClient({
      store: failingStore,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: provider.baseUrl,
      model: "demo",
      apiKey: "test-key",
      maxTurnTokens: null,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await client.submitMessage(conversation.id, { requestId: "request-storage", content: "ping" })

    const deadline = Date.now() + 5_000
    let settled = await store.listJobs(conversation.id)
    while (settled.every((job) => job.status === "running") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      settled = await store.listJobs(conversation.id)
    }
    // The answer is gone: reporting the job as completed would claim it was kept.
    expect(settled.map((job) => [job.status, job.errorCode])).toEqual([["failed", "storage-quota"]])
  })
})
