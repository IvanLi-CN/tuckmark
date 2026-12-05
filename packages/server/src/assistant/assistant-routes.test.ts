import { once } from "node:events"
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { createServer, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

import type { PreviewArtifact, TemplateDefinition } from "@tuckmark/core"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { DevdDataService } from "../devd-data-service.js"
import { createApp, type ServerService } from "../index.js"
import { APPROVAL_TTL_MS } from "./approval-store.js"
import { AssistantConfigService } from "./config.js"
import { ASSISTANT_RETENTION, AssistantService } from "./service.js"

type Cleanup = () => Promise<void> | void

const cleanup: Cleanup[] = []

afterEach(async () => {
  // LIFO and sequential: stop the assistant and HTTP server before removing the
  // data directory, so no cleanup step can race a directory write.
  for (const work of cleanup.splice(0).reverse()) {
    await work()
  }
})

type ProviderContext = {
  index: number
  body: Record<string, unknown>
  response: ServerResponse
}

type ProviderResponder = (context: ProviderContext) => void | Promise<void>

type ProviderServer = {
  baseUrl: string
  requests: Record<string, unknown>[]
  close: () => Promise<void>
}

async function startProvider(respond: ProviderResponder): Promise<ProviderServer> {
  const requests: Record<string, unknown>[] = []
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method !== "POST" || request.url !== "/chat/completions") {
        response.statusCode = 404
        response.end()
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
        string,
        unknown
      >
      const index = requests.length
      requests.push(body)
      await respond({ index, body, response })
    })()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  cleanup.push(async () => {
    server.closeAllConnections()
    server.close()
    await once(server, "close")
  })
  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => undefined,
  }
}

async function startJsonProvider(
  status: number,
  body: unknown
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((_request, response) => {
    response.writeHead(status, { "content-type": "application/json" })
    response.end(JSON.stringify(body))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  cleanup.push(async () => {
    server.closeAllConnections()
    server.close()
    await once(server, "close")
  })
  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => undefined,
  }
}

function beginSse(response: ServerResponse): void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  })
}

function writeChunk(response: ServerResponse, chunk: unknown): void {
  if (response.destroyed || response.writableEnded) return
  response.write(`data: ${JSON.stringify(chunk)}\n\n`)
}

function endSse(response: ServerResponse): void {
  if (response.destroyed || response.writableEnded) return
  response.write("data: [DONE]\n\n")
  response.end()
}

function finishChunk(finishReason: string): unknown {
  return {
    id: "chatcmpl-test",
    model: "fake-model",
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
  }
}

function textResponder(text: string): ProviderResponder {
  return ({ response }) => {
    beginSse(response)
    writeChunk(response, {
      id: "chatcmpl-test",
      model: "fake-model",
      choices: [{ index: 0, delta: { content: text } }],
    })
    writeChunk(response, finishChunk("stop"))
    endSse(response)
  }
}

function toolCallResponder(name: string, args: unknown): ProviderResponder {
  return ({ index, response }) => {
    beginSse(response)
    if (index === 0) {
      writeChunk(response, {
        id: "chatcmpl-test",
        model: "fake-model",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_save",
                  type: "function",
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
          },
        ],
      })
      writeChunk(response, finishChunk("tool_calls"))
      endSse(response)
      return
    }
    writeChunk(response, {
      id: "chatcmpl-test",
      model: "fake-model",
      choices: [{ index: 0, delta: { content: "候选已生成，等待确认。" } }],
    })
    writeChunk(response, finishChunk("stop"))
    endSse(response)
  }
}

function repeatedToolCallResponder(name: string, count: number): ProviderResponder {
  return ({ index, response }) => {
    beginSse(response)
    if (index < count) {
      writeChunk(response, {
        id: "chatcmpl-test",
        model: "fake-model",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: `call_${index}`,
                  type: "function",
                  function: { name, arguments: "{}" },
                },
              ],
            },
          },
        ],
      })
      writeChunk(response, finishChunk("tool_calls"))
      endSse(response)
      return
    }
    writeChunk(response, {
      id: "chatcmpl-test",
      model: "fake-model",
      choices: [{ index: 0, delta: { content: "完成。" } }],
    })
    writeChunk(response, finishChunk("stop"))
    endSse(response)
  }
}

function multiToolCallResponder(name: string, count: number): ProviderResponder {
  return ({ index, response }) => {
    beginSse(response)
    if (index === 0) {
      writeChunk(response, {
        id: "chatcmpl-test",
        model: "fake-model",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: Array.from({ length: count }, (_, callIndex) => ({
                index: callIndex,
                id: `call_${callIndex}`,
                type: "function",
                function: { name, arguments: "{}" },
              })),
            },
          },
        ],
      })
      writeChunk(response, finishChunk("tool_calls"))
      endSse(response)
      return
    }
    writeChunk(response, {
      id: "chatcmpl-test",
      model: "fake-model",
      choices: [{ index: 0, delta: { content: "完成。" } }],
    })
    writeChunk(response, finishChunk("stop"))
    endSse(response)
  }
}

type ResponderStep =
  | { readonly tool: { readonly name: string; readonly args: unknown } }
  | { readonly text: string }

function scriptedResponder(steps: readonly ResponderStep[]): ProviderResponder {
  return ({ index, response }) => {
    beginSse(response)
    const step = steps[index]
    if (step !== undefined && "tool" in step) {
      writeChunk(response, {
        id: "chatcmpl-test",
        model: "fake-model",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: `call_${index}`,
                  type: "function",
                  function: {
                    name: step.tool.name,
                    arguments: JSON.stringify(step.tool.args),
                  },
                },
              ],
            },
          },
        ],
      })
      writeChunk(response, finishChunk("tool_calls"))
      endSse(response)
      return
    }
    writeChunk(response, {
      id: "chatcmpl-test",
      model: "fake-model",
      choices: [
        {
          index: 0,
          delta: { content: step !== undefined && "text" in step ? step.text : "完成。" },
        },
      ],
    })
    writeChunk(response, finishChunk("stop"))
    endSse(response)
  }
}

function textThenToolCallResponder(text: string, name: string, args: unknown): ProviderResponder {
  return ({ index, response }) => {
    beginSse(response)
    if (index === 0) {
      writeChunk(response, {
        id: "chatcmpl-test",
        model: "fake-model",
        choices: [{ index: 0, delta: { content: text } }],
      })
      writeChunk(response, {
        id: "chatcmpl-test",
        model: "fake-model",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_slow",
                  type: "function",
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
          },
        ],
      })
      writeChunk(response, finishChunk("tool_calls"))
      endSse(response)
    }
  }
}

function artifactFor(width = 384, height = 224): PreviewArtifact {
  return {
    id: "artifact-assistant-1",
    source: "canvas",
    name: "Assistant preview",
    createdAt: "2026-12-04T00:00:00.000Z",
    renderOptions: {
      printerModel: "P2",
      printerDpi: 203,
      printWidthDots: 384,
      threshold: 150,
      xOffsetDots: 0,
      yOffsetDots: 0,
      printStrengthLevel: 0,
      paperType: "continuous",
      previewScale: 4,
    },
    input: {},
    pngPath: "/tmp/artifact-assistant-1.png",
    bitmapPath: "/tmp/artifact-assistant-1.bin",
    svgPath: "/tmp/artifact-assistant-1.svg",
    width,
    height,
  }
}

const systemTemplate: TemplateDefinition = {
  id: "shipping-compact",
  name: "Compact Shipping Label",
  description: "Preset shipping label",
  width: 384,
  height: 224,
  tags: ["preset"],
  fields: [
    {
      key: "recipient",
      label: "Recipient",
      required: true,
      multiline: false,
      defaultValue: "Koha",
    },
  ],
  elements: [],
}

function createFakeServerService(): ServerService {
  const artifact = artifactFor()
  const service = {
    listTemplates: async () => [systemTemplate],
    listPrinters: async () => [
      {
        id: "printer-1",
        name: "Mock P2",
        capabilities: {
          dpi: 203,
          printWidthDots: 384,
          supportedPaperTypes: ["continuous", "gap"],
          colors: ["mono"],
          notes: [],
        },
      },
    ],
    probePrinter: async (printerId: string, printerName?: string) => ({
      ok: true,
      printerId,
      ...(printerName === undefined ? {} : { printerName }),
      stage: "complete",
      message: "probe ok",
      log: [],
      timingsMs: {},
    }),
    listArtifacts: async () => [artifact],
    getArtifact: async (artifactId: string) => ({ ...artifact, id: artifactId }),
    previewTemplate: async () => ({ artifact }),
    previewCanvas: async (request: { canvas: { width: number; height: number } }) => ({
      artifact: { ...artifact, width: request.canvas.width, height: request.canvas.height },
    }),
  }
  return service as unknown as ServerService
}

function validPackage() {
  return {
    schema: "tuckmark.user-template-package.v1",
    id: "assistant-label",
    name: "Assistant Label",
    description: "Generated by the assistant test",
    canvas: { width: 384, height: 224 },
    fields: [{ key: "recipient", label: "Recipient", defaultValue: "Koha", multiline: false }],
    elements: [
      {
        kind: "text",
        key: "recipient",
        x: 16,
        y: 24,
        width: 200,
        fontSize: 24,
        fontFamily: "inter",
        lineHeight: 1.2,
        fontWeight: "bold",
        align: "left",
        verticalAlign: "top",
        autoWrap: true,
        verticalText: false,
        value: "Koha",
      },
    ],
    sampleInput: { recipient: "Koha" },
    renderOptions: {},
    tags: ["assistant"],
  }
}

function schemaInvalidPackage() {
  return { ...validPackage(), schema: "tuckmark.user-template-package.v0" }
}

function semanticInvalidPackage() {
  const candidate = validPackage()
  return {
    ...candidate,
    fields: [],
    sampleInput: {},
    elements: candidate.elements.map((element) => ({ ...element, value: "" })),
  }
}

type TestContext = Awaited<ReturnType<typeof setup>>

type SetupOptions = {
  now?: () => number
  budgetPollIntervalMs?: number
  retention?: { maxAgeMs?: number; maxConversations?: number }
}

async function setup(
  respond: ProviderResponder,
  options: SetupOptions = {}
): Promise<{
  baseUrl: string
  dataDir: string
  configDir: string
  dataService: DevdDataService
  assistantService: AssistantService
  provider: ProviderServer
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-assistant-routes-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const dataDir = path.join(root, "data")
  const configDir = path.join(root, "config")
  await mkdir(dataDir, { recursive: true })
  const provider = await startProvider(respond)
  const dataService = new DevdDataService(dataDir)
  const serverService = createFakeServerService()
  const assistantService = new AssistantService({
    dataDir,
    serverService,
    dataService,
    configDir,
    env: {},
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.budgetPollIntervalMs === undefined
      ? {}
      : { budgetPollIntervalMs: options.budgetPollIntervalMs }),
    ...(options.retention === undefined ? {} : { retention: options.retention }),
  })
  const app = createApp(serverService, { devdDataService: dataService, assistantService })
  const server = app.listen(0)
  await once(server, "listening")
  cleanup.push(async () => {
    server.close()
    await once(server, "close")
  })
  cleanup.push(() => assistantService.close())
  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    dataDir,
    configDir,
    dataService,
    assistantService,
    provider,
  }
}

async function call<T>(
  baseUrl: string,
  pathName: string,
  init?: RequestInit
): Promise<{ status: number; body: T; text: string }> {
  const response = await fetch(`${baseUrl}${pathName}`, init)
  const text = await response.text()
  return {
    status: response.status,
    text,
    body: (text.length === 0 ? null : JSON.parse(text)) as T,
  }
}

async function configure(
  context: TestContext,
  providerBaseUrl: string,
  apiKey = "sk-test-super-secret",
  extra: Record<string, unknown> = {}
): Promise<void> {
  const response = await call(context.baseUrl, "/api/assistant/config", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseUrl: providerBaseUrl, model: "fake-model", apiKey, ...extra }),
  })
  expect(response.status).toBe(200)
}

async function createConversation(context: TestContext): Promise<string> {
  const created = await call<{ conversation: { id: string } }>(
    context.baseUrl,
    "/api/assistant/conversations",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ route: "/templates" }),
    }
  )
  expect(created.status).toBe(201)
  return created.body.conversation.id
}

async function waitFor<T>(work: () => Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await work()
    if (value !== undefined) return value
    // Integration poll against a real HTTP server; fake timers cannot advance the
    // server process or its fetch handling, so this deliberately waits on the clock.
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error("Timed out waiting for assistant state")
}

type Snapshot = {
  status: "idle" | "running"
  title: string | null
  context: { route: string; templateId: string | null; includeDraft: boolean }
  messages: {
    role: string
    status: string
    error?: { code: string; message: string }
    parts: {
      type: string
      text?: string
      name?: string
      toolCallId?: string
      isError?: boolean
      arguments?: Record<string, unknown>
    }[]
  }[]
  turns: {
    id: string
    status: string
    error?: { code: string; message: string }
    job: { modelSteps: number; toolCalls: number }
  }[]
  approvals: {
    id: string
    tool: string
    status: string
    expectedRevision: number
    preview: { artifactId: string; width: number; height: number } | null
    result?: { status: string; data?: { revision?: number } }
  }[]
  usage: { requests: number; totalTokens: number }
}

async function snapshotOf(context: TestContext, conversationId: string): Promise<Snapshot> {
  const response = await call<{ conversation: Snapshot }>(
    context.baseUrl,
    `/api/assistant/conversations/${conversationId}`
  )
  expect(response.status).toBe(200)
  return response.body.conversation
}

async function waitForTurn(
  context: TestContext,
  conversationId: string,
  status: string
): Promise<Snapshot> {
  return await waitFor(async () => {
    const snapshot = await snapshotOf(context, conversationId)
    return snapshot.turns.at(-1)?.status === status ? snapshot : undefined
  })
}

describe("assistant HTTP surface", () => {
  it("keeps the provider key write-only and reports redacted status", async () => {
    const context = await setup(textResponder("unused"))
    const before = await call<{ configured: boolean }>(context.baseUrl, "/api/assistant/status")
    expect(before.body.configured).toBe(false)

    await configure(context, context.provider.baseUrl)
    const status = await call<Record<string, unknown>>(context.baseUrl, "/api/assistant/status")
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({
      configured: true,
      model: "fake-model",
      capabilities: { provider: "openai-completions", webSearch: false },
    })
    expect(status.text).not.toContain("sk-test-super-secret")
    expect(status.text).not.toContain(context.configDir)

    const config = await call<Record<string, unknown>>(context.baseUrl, "/api/assistant/config")
    expect(config.body).toMatchObject({
      configured: true,
      baseUrl: context.provider.baseUrl,
      model: "fake-model",
      apiKeyConfigured: true,
    })
    expect(config.text).not.toContain("sk-test-super-secret")

    const configPath = path.join(context.configDir, "ai.json")
    const mode = (await stat(configPath)).mode & 0o777
    if (process.platform !== "win32") expect(mode).toBe(0o600)
    expect(await readFile(configPath, "utf8")).toContain("sk-test-super-secret")

    const audit = await call<{ entries: unknown[] }>(context.baseUrl, "/api/assistant/audit")
    expect(audit.text).not.toContain("sk-test-super-secret")

    const rejected = await call<{ code: string }>(context.baseUrl, "/api/assistant/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        baseUrl: "http://user:pass@127.0.0.1:1",
        model: "fake-model",
        apiKey: "sk-test-super-secret",
      }),
    })
    expect(rejected.status).toBe(400)
    expect(rejected.text).not.toContain("sk-test-super-secret")
    expect(rejected.text).not.toContain("user:pass")
    const unchanged = await call<{ baseUrl: string }>(context.baseUrl, "/api/assistant/config")
    expect(unchanged.body.baseUrl).toBe(context.provider.baseUrl)
  })

  it("prefers environment values over the saved config file", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-assistant-config-"))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const configDir = path.join(root, "config")
    const config = new AssistantConfigService({
      configDir,
      env: { TUCKMARK_AI_MODEL: "env-model" },
    })
    await config.save({
      baseUrl: "http://127.0.0.1:9",
      model: "file-model",
      apiKey: "sk-file-secret",
    })
    const view = await config.view()
    expect(view.model).toBe("env-model")
    expect(view.source).toBe("mixed")
    expect(JSON.stringify(view)).not.toContain("sk-file-secret")
    const stored = await readFile(path.join(configDir, "ai.json"), "utf8")
    expect(stored).toContain("file-model")
    expect(stored).toContain("sk-file-secret")
  })

  it("classifies config test failures with stable codes", async () => {
    const context = await setup(textResponder("unused"))
    const okProvider = await startJsonProvider(200, {
      id: "chatcmpl-test",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "pong" } }],
    })
    const ok = await call<{ ok: boolean; code: string }>(
      context.baseUrl,
      "/api/assistant/config/test",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseUrl: okProvider.baseUrl, model: "fake-model", apiKey: "sk-x" }),
      }
    )
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ ok: true, code: "ok" })

    const authProvider = await startJsonProvider(401, { error: { message: "bad key" } })
    const auth = await call<{ ok: boolean; code: string }>(
      context.baseUrl,
      "/api/assistant/config/test",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          baseUrl: authProvider.baseUrl,
          model: "fake-model",
          apiKey: "sk-wrong",
        }),
      }
    )
    expect(auth.body).toMatchObject({ ok: false, code: "provider-auth" })
    expect(auth.text).not.toContain("sk-wrong")

    const missingModel = await startJsonProvider(404, {
      error: { message: "model fake-model not found" },
    })
    const model = await call<{ ok: boolean; code: string }>(
      context.baseUrl,
      "/api/assistant/config/test",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          baseUrl: missingModel.baseUrl,
          model: "fake-model",
          apiKey: "sk-x",
        }),
      }
    )
    expect(model.body).toMatchObject({ ok: false, code: "model-not-found" })

    const unreachable = await call<{ ok: boolean; code: string }>(
      context.baseUrl,
      "/api/assistant/config/test",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          baseUrl: "http://127.0.0.1:1",
          model: "fake-model",
          apiKey: "sk-x",
        }),
      }
    )
    expect(unreachable.body).toMatchObject({ ok: false, code: "provider-unreachable" })
  })

  it("submits idempotently and projects a snapshot", async () => {
    const context = await setup(textResponder("已生成标签候选。"))
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)

    const submitted = await call<{ submissionId: string; requestId: string }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "req-1" },
        body: JSON.stringify({ content: "帮我做一个 40x30 的标签" }),
      }
    )
    expect(submitted.status).toBe(202)
    expect(submitted.body.requestId).toBe("req-1")

    const snapshot = await waitForTurn(context, conversationId, "completed")
    expect(snapshot.messages.map((message) => message.role)).toEqual(["user", "assistant"])
    expect(snapshot.messages[1]?.parts.find((part) => part.type === "text")?.text).toBe(
      "已生成标签候选。"
    )
    expect(snapshot.title).toBe("帮我做一个 40x30 的标签")
    expect(snapshot.usage.requests).toBe(1)
    expect(snapshot.usage.totalTokens).toBe(14)
    expect(snapshot.status).toBe("idle")

    const usage = await call<{ usage: { requests: number }; budget: { modelSteps: number } }>(
      context.baseUrl,
      "/api/assistant/usage"
    )
    expect(usage.body.usage.requests).toBe(1)
    expect(usage.body.budget.modelSteps).toBe(8)

    const repeated = await call<{ submissionId: string }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "req-1" },
        body: JSON.stringify({ content: "帮我做一个 40x30 的标签" }),
      }
    )
    expect(repeated.status).toBe(202)
    expect(repeated.body.submissionId).toBe(submitted.body.submissionId)
    const after = await snapshotOf(context, conversationId)
    expect(after.messages).toHaveLength(2)
    expect(context.provider.requests).toHaveLength(1)
  })

  it("stops a running turn and keeps the partial answer", async () => {
    const context = await setup(({ response }) => {
      beginSse(response)
      writeChunk(response, {
        id: "chatcmpl-test",
        model: "fake-model",
        choices: [{ index: 0, delta: { content: "正在生成" } }],
      })
    })
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "开始生成" }),
    })
    await waitFor(async () => (context.provider.requests.length > 0 ? true : undefined))

    const stopped = await call<{ aborted: boolean }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/stop`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(stopped.status).toBe(200)
    expect(stopped.body.aborted).toBe(true)
    const snapshot = await waitFor(async () => {
      const value = await snapshotOf(context, conversationId)
      return value.status === "idle" ? value : undefined
    })
    expect(snapshot.turns.at(-1)?.status).toBe("aborted")
  })

  it("stops a turn at the configured token cap and preserves content", async () => {
    const context = await setup(textResponder("部分内容"), { budgetPollIntervalMs: 10 })
    await configure(context, context.provider.baseUrl, "sk-test-super-secret", {
      maxTurnTokens: 5,
    })
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "生成一段内容" }),
    })
    const snapshot = await waitFor(async () => {
      const value = await snapshotOf(context, conversationId)
      return value.turns.at(-1)?.error?.code === "budget-exceeded" ? value : undefined
    })
    const turn = snapshot.turns.at(-1)
    expect(turn?.status).toBe("failed")
    expect(turn?.error?.message).toContain("token")
    const assistant = snapshot.messages.find((message) => message.role === "assistant")
    expect(assistant?.status).toBe("failed")
    expect(assistant?.error?.code).toBe("budget-exceeded")
    expect(assistant?.parts.find((part) => part.type === "text")?.text).toBe("部分内容")
    const usage = await call<{ usage: { totalTokens: number }; budget: { maxTurnTokens: number } }>(
      context.baseUrl,
      "/api/assistant/usage"
    )
    expect(usage.body.budget.maxTurnTokens).toBe(5)
    const audit = await call<{ entries: { tool: string; code?: string }[] }>(
      context.baseUrl,
      "/api/assistant/audit"
    )
    expect(audit.body.entries).toContainEqual(
      expect.objectContaining({ tool: "assistant.budget", code: "budget-exceeded" })
    )
  }, 20_000)

  it("stops a turn after 8 model steps", async () => {
    const context = await setup(repeatedToolCallResponder("runtime.status", 9), {
      budgetPollIntervalMs: 10,
    })
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "多步诊断" }),
    })
    const snapshot = await waitFor(async () => {
      const value = await snapshotOf(context, conversationId)
      return value.turns.at(-1)?.error?.code === "budget-exceeded" ? value : undefined
    })
    const turn = snapshot.turns.at(-1)
    expect(turn?.job.modelSteps).toBeGreaterThan(8)
    expect(turn?.error?.message).toContain("模型步")
  }, 20_000)

  it("stops a turn after 12 tool calls", async () => {
    const context = await setup(multiToolCallResponder("runtime.status", 13), {
      budgetPollIntervalMs: 10,
    })
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "并行诊断" }),
    })
    const snapshot = await waitFor(async () => {
      const value = await snapshotOf(context, conversationId)
      return value.turns.at(-1)?.error?.code === "budget-exceeded" ? value : undefined
    })
    const turn = snapshot.turns.at(-1)
    expect(turn?.job.toolCalls).toBe(13)
    expect(turn?.error?.message).toContain("工具调用")
  }, 20_000)

  it("stops a turn after 5 minutes of wall-clock time", async () => {
    let clock = Date.now()
    const context = await setup(textThenToolCallResponder("已生成部分内容", "runtime.status", {}), {
      now: () => clock,
      budgetPollIntervalMs: 10,
    })
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "慢速生成" }),
    })
    await waitFor(async () => (context.provider.requests.length >= 2 ? true : undefined))
    clock += 300_001
    const snapshot = await waitFor(async () => {
      const value = await snapshotOf(context, conversationId)
      return value.turns.at(-1)?.error?.code === "budget-exceeded" ? value : undefined
    })
    const turn = snapshot.turns.at(-1)
    expect(turn?.status).toBe("failed")
    expect(turn?.error?.message).toContain("分钟")
    const assistant = snapshot.messages.find((message) => message.role === "assistant")
    expect(assistant?.parts.find((part) => part.type === "text")?.text).toBe("已生成部分内容")
  }, 20_000)

  it("prunes conversations older than 30 days and keeps aggregate usage", async () => {
    let clock = Date.now()
    const context = await setup(textResponder("用量内容"), { now: () => clock })
    await configure(context, context.provider.baseUrl)
    const oldConversation = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${oldConversation}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "产生用量" }),
    })
    await waitForTurn(context, oldConversation, "completed")
    const before = await call<{ usage: { totalTokens: number } }>(
      context.baseUrl,
      `/api/assistant/usage?conversationId=${oldConversation}`
    )
    expect(before.body.usage.totalTokens).toBe(14)

    clock += 31 * 24 * 60 * 60 * 1000
    const freshConversation = await createConversation(context)
    const gone = await call(context.baseUrl, `/api/assistant/conversations/${oldConversation}`)
    expect(gone.status).toBe(404)
    await expect(
      stat(path.join(context.dataDir, ".tuckmark", "assistant", "conversations", oldConversation))
    ).rejects.toThrow()
    const usage = await call<{ usage: { totalTokens: number } }>(
      context.baseUrl,
      "/api/assistant/usage"
    )
    expect(usage.body.usage.totalTokens).toBe(14)
    const list = await call<{ conversations: { id: string }[]; total: number }>(
      context.baseUrl,
      "/api/assistant/conversations"
    )
    expect(list.body.total).toBe(1)
    expect(list.body.conversations.map((item) => item.id)).toEqual([freshConversation])
    expect(ASSISTANT_RETENTION.maxConversations).toBe(200)
    expect(ASSISTANT_RETENTION.maxAgeMs).toBe(30 * 24 * 60 * 60 * 1000)
  })

  it("keeps at most the configured number of conversations", async () => {
    let clock = Date.now()
    const context = await setup(textResponder("unused"), {
      now: () => clock,
      retention: { maxConversations: 2 },
    })
    const ids: string[] = []
    for (let index = 0; index < 3; index += 1) {
      ids.push(await createConversation(context))
      clock += 1000
    }
    const list = await call<{ conversations: { id: string }[]; total: number }>(
      context.baseUrl,
      "/api/assistant/conversations"
    )
    expect(list.body.total).toBe(2)
    expect(list.body.conversations.map((item) => item.id)).toEqual([ids[2], ids[1]])
    const oldest = await call(context.baseUrl, `/api/assistant/conversations/${ids[0]}`)
    expect(oldest.status).toBe(404)
  })

  it("renames a conversation and keeps the title across a turn", async () => {
    const context = await setup(textResponder("回答。"))
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    const renamed = await call<{ conversation: { title: string } }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "模板诊断" }),
      }
    )
    expect(renamed.status).toBe(200)
    expect(renamed.body.conversation.title).toBe("模板诊断")
    const empty = await call(context.baseUrl, `/api/assistant/conversations/${conversationId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "" }),
    })
    expect(empty.status).toBe(400)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "诊断一下" }),
    })
    const snapshot = await waitForTurn(context, conversationId, "completed")
    expect(snapshot.title).toBe("模板诊断")
    const list = await call<{ conversations: { id: string; title: string }[] }>(
      context.baseUrl,
      "/api/assistant/conversations"
    )
    expect(list.body.conversations.find((item) => item.id === conversationId)?.title).toBe(
      "模板诊断"
    )
  })

  it("lists recent task status and clears history without touching usage or audit", async () => {
    const context = await setup(toolCallResponder("runtime.status", {}))
    await configure(context, context.provider.baseUrl)
    const first = await createConversation(context)
    const second = await createConversation(context)
    for (const conversationId of [first, second]) {
      await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "读取运行时状态" }),
      })
      await waitForTurn(context, conversationId, "completed")
    }

    const tasks = await call<{
      tasks: { conversationId: string; status: string; toolCalls: number }[]
    }>(context.baseUrl, "/api/assistant/tasks")
    expect(tasks.status).toBe(200)
    expect(tasks.body.tasks).toHaveLength(2)
    expect(tasks.body.tasks.map((task) => task.conversationId).sort()).toEqual(
      [first, second].sort()
    )
    expect(tasks.body.tasks.every((task) => task.status === "completed")).toBe(true)
    expect(tasks.body.tasks.some((task) => task.toolCalls >= 1)).toBe(true)

    const auditBefore = await call<{ entries: unknown[] }>(context.baseUrl, "/api/assistant/audit")
    expect(auditBefore.body.entries.length).toBeGreaterThan(0)
    const usageBefore = await call<{ usage: { totalTokens: number; requests: number } }>(
      context.baseUrl,
      "/api/assistant/usage"
    )

    const cleared = await call<{ deleted: number }>(
      context.baseUrl,
      "/api/assistant/conversations",
      { method: "DELETE" }
    )
    expect(cleared.status).toBe(200)
    expect(cleared.body.deleted).toBe(2)

    const list = await call<{ conversations: unknown[] }>(
      context.baseUrl,
      "/api/assistant/conversations"
    )
    expect(list.body.conversations).toHaveLength(0)
    const tasksAfter = await call<{ tasks: unknown[] }>(context.baseUrl, "/api/assistant/tasks")
    expect(tasksAfter.body.tasks).toHaveLength(0)
    const usageAfter = await call<{ usage: { totalTokens: number; requests: number } }>(
      context.baseUrl,
      "/api/assistant/usage"
    )
    expect(usageAfter.body.usage.totalTokens).toBeGreaterThanOrEqual(
      usageBefore.body.usage.totalTokens
    )
    expect(usageAfter.body.usage.requests).toBeGreaterThanOrEqual(usageBefore.body.usage.requests)
    const auditAfter = await call<{ entries: unknown[] }>(context.baseUrl, "/api/assistant/audit")
    expect(auditAfter.body.entries).toHaveLength(auditBefore.body.entries.length)
    expect(await context.dataService.currentRevision()).toBe(0)
  })

  it("creates an approval, saves once, and returns the recorded result on repeat", async () => {
    const context = await setup(
      toolCallResponder("templates.save", {
        package: validPackage(),
        expectedRevision: 0,
      })
    )
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "生成一个标签模板" }),
    })

    const snapshot = await waitFor(async () => {
      const value = await snapshotOf(context, conversationId)
      return value.approvals.length > 0 ? value : undefined
    })
    expect(snapshot.approvals).toHaveLength(1)
    const approval = snapshot.approvals[0]
    expect(approval).toMatchObject({
      tool: "templates.save",
      status: "pending",
      expectedRevision: 0,
    })
    expect(approval?.preview).toMatchObject({
      width: 384,
      height: 224,
      pngUrl: "/api/artifacts/artifact-assistant-1/png",
      svgUrl: "/api/artifacts/artifact-assistant-1/svg",
    })
    expect(await context.dataService.currentRevision()).toBe(0)

    const confirmed = await call<{ approval: { status: string; result: { status: string } } }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${approval?.id}/confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.approval.status).toBe("confirmed")
    expect(confirmed.body.approval.result.status).toBe("ok")
    const runtime = await context.dataService.readRuntimeSnapshot()
    expect(runtime.revision).toBe(1)
    expect(runtime.data.templates.map((template) => template.id)).toContain("assistant-label")

    const repeated = await call<{ approval: { status: string; result: { status: string } } }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${approval?.id}/confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(repeated.status).toBe(200)
    expect(repeated.body.approval.status).toBe("confirmed")
    expect(await context.dataService.currentRevision()).toBe(1)
    const after = await context.dataService.readRuntimeSnapshot()
    expect(after.data.versions.filter((version) => version.kind === "saved")).toHaveLength(1)

    const tools = (context.provider.requests[0]?.tools ?? []) as { function: { name: string } }[]
    const toolNames = tools.map((tool) => tool.function.name)
    expect(toolNames).toEqual([
      "templates.list",
      "templates.get",
      "templates.preview",
      "printers.list",
      "printers.probe",
      "artifacts.list",
      "artifacts.get",
      "inventory.list",
      "inventory.get",
      "runtime.status",
      "templates.save",
    ])
    for (const forbidden of [
      "read",
      "write",
      "edit",
      "bash",
      "shell",
      "exec",
      "glob",
      "grep",
      "archive.import",
      "backup.restore",
      "data-directory.update",
      "print.artifact",
      "inventory.applyAdjustment",
    ]) {
      expect(toolNames).not.toContain(forbidden)
    }
    const descriptors = await context.assistantService.toolDescriptors()
    expect(
      descriptors.filter((descriptor) => descriptor.kind === "write").map((d) => d.name)
    ).toEqual(["templates.save"])
    const audit = await call<{ entries: { tool: string; status: string }[] }>(
      context.baseUrl,
      "/api/assistant/audit"
    )
    expect(audit.body.entries).toContainEqual(
      expect.objectContaining({ tool: "templates.save", status: "ok" })
    )
    expect(audit.text).not.toContain("sk-test-super-secret")
  })

  it("returns 409 on a stale expectedRevision and keeps the candidate", async () => {
    const context = await setup(
      toolCallResponder("templates.save", {
        package: validPackage(),
        expectedRevision: 0,
      })
    )
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "生成一个标签模板" }),
    })
    const snapshot = await waitFor(async () => {
      const value = await snapshotOf(context, conversationId)
      return value.approvals.length > 0 ? value : undefined
    })
    const approval = snapshot.approvals[0]
    await context.dataService.mutateRuntime({
      command: "save-settings",
      expectedRevision: 0,
      args: { patch: { permissionNudgeSeen: true } },
    })

    const conflict = await call<{
      code: string
      approval: { status: string; result: { status: string; code: string } }
    }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${approval?.id}/confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(conflict.status).toBe(409)
    expect(conflict.body.code).toBe("revision-conflict")
    expect(conflict.body.approval.status).toBe("failed")
    expect(conflict.body.approval.result).toMatchObject({
      status: "error",
      code: "revision-conflict",
    })
    const runtime = await context.dataService.readRuntimeSnapshot()
    expect(runtime.data.templates).toHaveLength(0)
    expect(runtime.revision).toBe(1)

    const repeated = await call<{ approval: { status: string } }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${approval?.id}/confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(repeated.status).toBe(200)
    expect(repeated.body.approval.status).toBe("failed")
    expect(await context.dataService.currentRevision()).toBe(1)
  })

  it("cancels an approval without writing", async () => {
    const context = await setup(
      toolCallResponder("templates.save", {
        package: validPackage(),
        expectedRevision: 0,
      })
    )
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "生成一个标签模板" }),
    })
    const snapshot = await waitFor(async () => {
      const value = await snapshotOf(context, conversationId)
      return value.approvals.length > 0 ? value : undefined
    })
    const approval = snapshot.approvals[0]
    const cancelled = await call<{ approval: { status: string } }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${approval?.id}/confirm`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      }
    )
    expect(cancelled.status).toBe(200)
    expect(cancelled.body.approval.status).toBe("cancelled")
    expect(await context.dataService.currentRevision()).toBe(0)
    const runtime = await context.dataService.readRuntimeSnapshot()
    expect(runtime.data.templates).toHaveLength(0)
  })

  it("rejects invalid candidates without creating an approval or writing DEVD", async () => {
    const context = await setup(
      scriptedResponder([
        {
          tool: {
            name: "templates.save",
            args: { package: schemaInvalidPackage(), expectedRevision: 0 },
          },
        },
        { text: "候选无效。" },
        {
          tool: {
            name: "templates.save",
            args: { package: semanticInvalidPackage(), expectedRevision: 0 },
          },
        },
        { text: "候选仍无效。" },
      ])
    )
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    for (const content of ["生成第一个候选", "生成第二个候选"]) {
      await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content }),
      })
      await waitForTurn(context, conversationId, "completed")
    }

    const snapshot = await snapshotOf(context, conversationId)
    expect(snapshot.approvals).toHaveLength(0)
    const results = snapshot.messages
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "tool-result" && part.name === "templates.save")
    expect(results).toHaveLength(2)
    for (const result of results) expect(result.isError).toBe(true)
    const failureSchema = z.object({ code: z.string(), message: z.string() }).passthrough()
    const payloads = results.map((part) => failureSchema.parse(JSON.parse(part.text ?? "null")))
    expect(payloads[0]?.code).toBe("invalid-request")
    expect(payloads[0]?.message).toContain("候选未通过校验")
    expect(payloads[1]?.code).toBe("invalid-request")
    expect(payloads[1]?.message).toContain("unknown field")

    expect(await context.dataService.currentRevision()).toBe(0)
    const runtime = await context.dataService.readRuntimeSnapshot()
    expect(runtime.data.templates).toHaveLength(0)
    expect(runtime.data.versions).toHaveLength(0)
    const audit = await call<{ entries: { tool: string; status: string }[] }>(
      context.baseUrl,
      "/api/assistant/audit"
    )
    const saveEntries = audit.body.entries.filter((entry) => entry.tool === "templates.save")
    expect(saveEntries.length).toBeGreaterThanOrEqual(2)
    expect(saveEntries.every((entry) => entry.status === "error")).toBe(true)
  })

  it("expires a pending approval after ten minutes and allows a fresh approval", async () => {
    let clock = Date.now()
    const context = await setup(
      scriptedResponder([
        {
          tool: {
            name: "templates.save",
            args: { package: validPackage(), expectedRevision: 0 },
          },
        },
        { text: "候选已生成，等待确认。" },
        {
          tool: {
            name: "templates.save",
            args: { package: validPackage(), expectedRevision: 0 },
          },
        },
        { text: "已重新生成候选，等待确认。" },
      ]),
      { now: () => clock }
    )
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "生成一个标签模板" }),
    })
    const first = await waitFor(async () => {
      const snapshot = await snapshotOf(context, conversationId)
      return snapshot.approvals.length > 0 ? snapshot : undefined
    })
    const stale = first.approvals[0]
    expect(stale).toMatchObject({ status: "pending", expectedRevision: 0 })

    clock += APPROVAL_TTL_MS + 1
    const expired = await call<{ code: string; approval: { status: string } }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${stale?.id}/confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(expired.status).toBe(409)
    expect(expired.body.code).toBe("approval-expired")
    expect(expired.body.approval.status).toBe("expired")
    expect(await context.dataService.currentRevision()).toBe(0)
    const untouched = await context.dataService.readRuntimeSnapshot()
    expect(untouched.data.templates).toHaveLength(0)
    expect(untouched.data.versions).toHaveLength(0)

    const repeated = await call<{ approval: { status: string } }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${stale?.id}/confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(repeated.status).toBe(200)
    expect(repeated.body.approval.status).toBe("expired")
    expect(await context.dataService.currentRevision()).toBe(0)

    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "重新生成一个标签模板" }),
    })
    const second = await waitFor(async () => {
      const snapshot = await snapshotOf(context, conversationId)
      return snapshot.approvals.some((approval) => approval.status === "pending")
        ? snapshot
        : undefined
    })
    const fresh = second.approvals.find((approval) => approval.status === "pending")
    expect(fresh).toBeDefined()
    expect(fresh?.id).not.toBe(stale?.id)

    const confirmed = await call<{
      approval: { status: string; result: { status: string; data?: { revision?: number } } }
    }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${fresh?.id}/confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.approval.status).toBe("confirmed")
    expect(confirmed.body.approval.result).toMatchObject({ status: "ok" })
    expect(await context.dataService.currentRevision()).toBe(1)
    const saved = await context.dataService.readRuntimeSnapshot()
    expect(saved.data.templates.map((template) => template.id)).toContain("assistant-label")
    expect(context.provider.requests).toHaveLength(4)
  })

  it("projects read-tool citations with stable record ids and links", async () => {
    const context = await setup(
      scriptedResponder([
        { tool: { name: "templates.list", args: {} } },
        { tool: { name: "artifacts.list", args: {} } },
        { tool: { name: "inventory.list", args: {} } },
        { text: "已读取模板、artifact 与库存记录。" },
      ])
    )
    await configure(context, context.provider.baseUrl)
    const seeded = await context.dataService.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { fullName: "Citation Material" },
    })
    expect(seeded.revision).toBe(1)
    const seededMaterials = await context.dataService.readMaterials("Citation Material", false)
    const materialId = seededMaterials.data[0]?.id
    if (materialId === undefined) throw new Error("Seeded material was not found")
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "诊断模板与库存" }),
    })
    const snapshot = await waitForTurn(context, conversationId, "completed")

    const results = snapshot.messages.flatMap((message) =>
      message.parts.filter((part) => part.type === "tool-result")
    )
    const payloadOf = <T>(name: string, schema: z.ZodType<T>): T => {
      const part = results.find((entry) => entry.name === name)
      expect(part).toBeDefined()
      expect(part?.isError).toBe(false)
      return schema.parse(JSON.parse(part?.text ?? "null"))
    }
    const templateListSchema = z.object({
      templates: z.array(
        z.object({ id: z.string(), source: z.string(), link: z.string() }).passthrough()
      ),
    })
    const templates = payloadOf("templates.list", templateListSchema)
    expect(templates.templates).toContainEqual(
      expect.objectContaining({ id: "shipping-compact", source: "system", link: "/templates" })
    )
    const artifactListSchema = z.object({
      artifacts: z.array(
        z.object({ artifactId: z.string(), pngUrl: z.string(), svgUrl: z.string() }).passthrough()
      ),
    })
    const artifacts = payloadOf("artifacts.list", artifactListSchema)
    expect(artifacts.artifacts).toContainEqual(
      expect.objectContaining({
        artifactId: "artifact-assistant-1",
        pngUrl: "/api/artifacts/artifact-assistant-1/png",
        svgUrl: "/api/artifacts/artifact-assistant-1/svg",
      })
    )
    const inventoryListSchema = z.object({
      materials: z.array(z.object({ id: z.string(), link: z.string() }).passthrough()),
    })
    const inventory = payloadOf("inventory.list", inventoryListSchema)
    expect(inventory.materials).toContainEqual(
      expect.objectContaining({ id: materialId, link: `/inventory/${materialId}` })
    )

    const toolMessages = snapshot.messages.filter((message) => message.role === "tool")
    expect(toolMessages.map((message) => message.parts[0]?.name)).toEqual([
      "templates.list",
      "artifacts.list",
      "inventory.list",
    ])
  })

  it("deletes a conversation and its directory while keeping aggregate usage", async () => {
    const context = await setup(textResponder("已生成"))
    await configure(context, context.provider.baseUrl)
    const conversationId = await createConversation(context)
    await call(context.baseUrl, `/api/assistant/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "产生用量" }),
    })
    await waitForTurn(context, conversationId, "completed")

    const removed = await fetch(
      `${context.baseUrl}/api/assistant/conversations/${conversationId}`,
      { method: "DELETE" }
    )
    expect(removed.status).toBe(204)
    const missing = await call(context.baseUrl, `/api/assistant/conversations/${conversationId}`)
    expect(missing.status).toBe(404)
    const list = await call<{ conversations: unknown[] }>(
      context.baseUrl,
      "/api/assistant/conversations"
    )
    expect(list.body.conversations).toHaveLength(0)
    const usage = await call<{ usage: { totalTokens: number } }>(
      context.baseUrl,
      "/api/assistant/usage"
    )
    expect(usage.body.usage.totalTokens).toBe(14)
  })

  it("rejects cross-origin and non-loopback assistant requests", async () => {
    const context = await setup(textResponder("unused"))
    const crossOrigin = await call(context.baseUrl, "/api/assistant/status", {
      headers: { origin: "https://unrelated.example" },
    })
    expect(crossOrigin.status).toBe(403)

    const serverService = createFakeServerService()
    const remoteApp = createApp(serverService, {
      devdDataService: context.dataService,
      assistantService: context.assistantService,
      clientAddress: () => "192.0.2.45",
    })
    const remoteServer = remoteApp.listen(0)
    await once(remoteServer, "listening")
    cleanup.push(async () => {
      remoteServer.close()
      await once(remoteServer, "close")
    })
    const address = remoteServer.address() as AddressInfo
    const remote = await fetch(`http://127.0.0.1:${address.port}/api/assistant/status`, {
      headers: { host: "localhost" },
    })
    expect(remote.status).toBe(403)
  })

  it("runs config, candidate, approval save, reopen and stop end to end", async () => {
    const provider = await startProvider(({ index, response }) => {
      beginSse(response)
      if (index === 0) {
        writeChunk(response, {
          id: "chatcmpl-test",
          model: "fake-model",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_e2e_save",
                    type: "function",
                    function: {
                      name: "templates.save",
                      arguments: JSON.stringify({
                        package: validPackage(),
                        expectedRevision: 0,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })
        writeChunk(response, finishChunk("tool_calls"))
        endSse(response)
        return
      }
      if (index === 1) {
        writeChunk(response, {
          id: "chatcmpl-test",
          model: "fake-model",
          choices: [{ index: 0, delta: { content: "候选已生成，等待确认。" } }],
        })
        writeChunk(response, finishChunk("stop"))
        endSse(response)
        return
      }
      writeChunk(response, {
        id: "chatcmpl-test",
        model: "fake-model",
        choices: [{ index: 0, delta: { content: "正在生成" } }],
      })
    })

    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-assistant-e2e-"))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const dataDir = path.join(root, "data")
    const configDir = path.join(root, "config")
    await mkdir(dataDir, { recursive: true })
    const serverService = createFakeServerService()
    const dataService = new DevdDataService(dataDir)

    const startStack = async () => {
      const assistantService = new AssistantService({
        dataDir,
        serverService,
        dataService,
        configDir,
        env: {},
      })
      const app = createApp(serverService, { devdDataService: dataService, assistantService })
      const server = app.listen(0)
      await once(server, "listening")
      let closed = false
      const close = async () => {
        if (closed) return
        closed = true
        await assistantService.close()
        server.close()
        await once(server, "close")
      }
      cleanup.push(close)
      const address = server.address() as AddressInfo
      return {
        baseUrl: `http://127.0.0.1:${address.port}`,
        dataService,
        close,
      }
    }

    let stack = await startStack()
    const context = { baseUrl: stack.baseUrl } as TestContext

    await configure(context, provider.baseUrl, "sk-e2e-secret", { maxTurnTokens: 500 })
    const config = await call<{ configured: boolean; baseUrl: string; maxTurnTokens: number }>(
      context.baseUrl,
      "/api/assistant/config"
    )
    expect(config.body).toMatchObject({
      configured: true,
      baseUrl: provider.baseUrl,
      maxTurnTokens: 500,
    })
    expect(config.text).not.toContain("sk-e2e-secret")
    const status = await call<Record<string, unknown>>(context.baseUrl, "/api/assistant/status")
    expect(status.body).toMatchObject({ configured: true, model: "fake-model" })
    expect(status.text).not.toContain("sk-e2e-secret")

    const conversationId = await createConversation(context)
    const submitted = await call<{ submissionId: string; requestId: string }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "req-e2e" },
        body: JSON.stringify({ content: "生成一个标签模板" }),
      }
    )
    expect(submitted.status).toBe(202)
    expect(submitted.body.requestId).toBe("req-e2e")

    const candidate = await waitFor(async () => {
      const snapshot = await snapshotOf(context, conversationId)
      return snapshot.approvals.some((approval) => approval.status === "pending")
        ? snapshot
        : undefined
    })
    expect(candidate.approvals).toHaveLength(1)
    const approval = candidate.approvals[0]
    expect(approval).toMatchObject({
      tool: "templates.save",
      status: "pending",
      expectedRevision: 0,
    })
    expect(approval?.preview).toMatchObject({ width: 384, height: 224 })
    const parts = candidate.messages.flatMap((message) => message.parts)
    expect(
      parts.find((part) => part.type === "tool-call" && part.name === "templates.save")
    ).toMatchObject({ arguments: { expectedRevision: 0 } })
    expect(
      parts.find((part) => part.type === "tool-result" && part.name === "templates.save")
    ).toMatchObject({ isError: false })
    expect(
      parts.some((part) => part.type === "text" && part.text === "候选已生成，等待确认。")
    ).toBe(true)
    expect(await stack.dataService.currentRevision()).toBe(0)

    const confirmed = await call<{
      approval: { status: string; result: { status: string; data?: { revision?: number } } }
    }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/approvals/${approval?.id}/confirm`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.approval.status).toBe("confirmed")
    expect(confirmed.body.approval.result).toMatchObject({ status: "ok" })
    expect(confirmed.body.approval.result.data?.revision).toBe(1)
    const savedRuntime = await stack.dataService.readRuntimeSnapshot()
    expect(savedRuntime.revision).toBe(1)
    expect(savedRuntime.data.templates.map((template) => template.id)).toContain("assistant-label")

    const providerRequests = provider.requests.length
    await stack.close()
    stack = await startStack()
    context.baseUrl = stack.baseUrl

    const reopened = await snapshotOf(context, conversationId)
    expect(reopened.status).toBe("idle")
    expect(reopened.context).toMatchObject({ route: "/templates" })
    expect(reopened.messages.length).toBeGreaterThanOrEqual(4)
    expect(reopened.turns[0]?.status).toBe("completed")
    expect(reopened.approvals).toHaveLength(1)
    expect(reopened.approvals[0]).toMatchObject({
      status: "confirmed",
      result: { status: "ok" },
    })
    expect(await stack.dataService.currentRevision()).toBe(1)
    expect(provider.requests.length).toBe(providerRequests)
    const reopenedConfig = await call<{ configured: boolean; maxTurnTokens: number }>(
      context.baseUrl,
      "/api/assistant/config"
    )
    expect(reopenedConfig.body).toMatchObject({ configured: true, maxTurnTokens: 500 })
    expect(reopenedConfig.text).not.toContain("sk-e2e-secret")

    const next = await call<{ submissionId: string }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "再生成一次" }),
      }
    )
    expect(next.status).toBe(202)
    await waitFor(async () => (provider.requests.length > providerRequests ? true : undefined))
    const running = await waitFor(async () => {
      const snapshot = await snapshotOf(context, conversationId)
      return snapshot.status === "running" ? snapshot : undefined
    })
    expect(running.turns.at(-1)?.status).toBe("running")

    const startedAt = Date.now()
    const stopped = await call<{ aborted: boolean }>(
      context.baseUrl,
      `/api/assistant/conversations/${conversationId}/stop`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
    )
    const elapsed = Date.now() - startedAt
    expect(stopped.status).toBe(200)
    expect(stopped.body.aborted).toBe(true)
    expect(elapsed).toBeLessThan(1_000)
    const aborted = await waitFor(async () => {
      const snapshot = await snapshotOf(context, conversationId)
      return snapshot.status === "idle" ? snapshot : undefined
    })
    expect(aborted.turns.at(-1)?.status).toBe("aborted")
    expect(await stack.dataService.currentRevision()).toBe(1)
  }, 30_000)
})
