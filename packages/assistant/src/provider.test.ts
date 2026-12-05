import type {
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Model,
} from "@earendil-works/pi-ai"
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript"
import { afterEach, describe, expect, it } from "vitest"

import {
  beginSse,
  endSse,
  type FakeOpenAIServer,
  finishChunk,
  startFakeOpenAIServer,
  textChunk,
  writeSseChunk,
} from "./fake-openai-server.js"
import {
  AssistantProviderError,
  createOpenAICompletionsProvider,
  normalizeOpenAIBaseUrl,
  streamOpenAICompletions,
} from "./provider.js"

const servers: FakeOpenAIServer[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

function modelFor(baseUrl: string): Model<"openai-completions"> {
  return {
    id: "fake-model",
    name: "fake-model",
    api: "openai-completions",
    provider: "tuckmark-openai-compatible",
    baseUrl,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 8192,
    maxTokens: 1024,
    reasoning: false,
  }
}

function context() {
  return normalizeContext({
    systemPrompt: "Be brief.",
    messages: [{ role: "user", content: "hi", timestamp: 0 }],
  })
}

async function collect(stream: AssistantMessageEventStream) {
  const events: AssistantMessageEvent[] = []
  for await (const event of stream) {
    events.push(event)
  }
  return { events, message: await stream.result() }
}

async function startServer(
  respond: Parameters<typeof startFakeOpenAIServer>[0]
): Promise<FakeOpenAIServer> {
  const server = await startFakeOpenAIServer(respond)
  servers.push(server)
  return server
}

describe("openai-completions provider", () => {
  it("streams text and normalizes usage in one request", async () => {
    const server = await startServer(({ response }) => {
      beginSse(response)
      writeSseChunk(response, textChunk("你好"))
      writeSseChunk(response, textChunk("，世界"))
      writeSseChunk(response, finishChunk("stop"))
      endSse(response)
    })

    const { events, message } = await collect(
      streamOpenAICompletions(modelFor(server.baseUrl), context(), { apiKey: "test-key" })
    )

    expect(events[0]?.type).toBe("start")
    expect(
      events
        .filter((event) => event.type === "text_delta")
        .map((event) => event.delta)
        .join("")
    ).toBe("你好，世界")
    expect(events.at(-1)?.type).toBe("done")
    expect(message.stopReason).toBe("stop")
    expect(message.content).toEqual([{ type: "text", text: "你好，世界" }])
    expect(message.usage).toMatchObject({ input: 10, output: 4, totalTokens: 14 })

    expect(server.requests).toHaveLength(1)
    const request = server.requests[0]
    expect(request?.body.model).toBe("fake-model")
    expect(request?.body.stream).toBe(true)
    expect(request?.body.tools).toBeUndefined()
    expect(request?.headers.authorization).toBe("Bearer test-key")
    const messages = request?.body.messages as Array<Record<string, unknown>>
    expect(messages[0]).toMatchObject({ role: "system", content: "Be brief." })
    expect(messages[1]).toMatchObject({ role: "user", content: "hi" })
  })

  it("assembles streamed tool-call arguments", async () => {
    const server = await startServer(({ response }) => {
      beginSse(response)
      writeSseChunk(response, {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "assistant.echo", arguments: '{"text":"hi' },
                },
              ],
            },
          },
        ],
      })
      writeSseChunk(response, {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: '"}' } }] },
          },
        ],
      })
      writeSseChunk(response, finishChunk("tool_calls"))
      endSse(response)
    })

    const { events, message } = await collect(
      streamOpenAICompletions(modelFor(server.baseUrl), context(), { apiKey: "test-key" })
    )

    expect(events.filter((event) => event.type === "toolcall_start")).toHaveLength(1)
    expect(events.filter((event) => event.type === "toolcall_end")).toHaveLength(1)
    expect(message.stopReason).toBe("toolUse")
    expect(message.content).toEqual([
      {
        type: "toolCall",
        id: "call_1",
        name: "assistant.echo",
        arguments: { text: "hi" },
      },
    ])
  })

  it("aborts the in-flight request without retrying", async () => {
    const server = await startServer(({ response }) => {
      beginSse(response)
      writeSseChunk(response, textChunk("partial"))
    })
    const controller = new AbortController()
    const stream = streamOpenAICompletions(modelFor(server.baseUrl), context(), {
      apiKey: "test-key",
      signal: controller.signal,
    })

    const events: AssistantMessageEvent[] = []
    for await (const event of stream) {
      events.push(event)
      if (event.type === "text_delta") controller.abort()
    }
    const message = await stream.result()

    expect(events.at(-1)?.type).toBe("error")
    expect(message.stopReason).toBe("aborted")
    expect(message.errorMessage).toMatch(/^interrupted: /)
    expect(server.requests).toHaveLength(1)
  })

  it("classifies an authentication failure and does not retry", async () => {
    const server = await startServer(({ response }) => {
      response.writeHead(401, { "content-type": "application/json" })
      response.end(JSON.stringify({ error: { message: "invalid api key" } }))
    })

    const { message } = await collect(
      streamOpenAICompletions(modelFor(server.baseUrl), context(), { apiKey: "bad-key" })
    )

    expect(message.stopReason).toBe("error")
    expect(message.errorMessage).toMatch(/^provider-auth: HTTP 401/)
    expect(server.requests).toHaveLength(1)
  })

  it("registers exactly one OpenAI-completions model", () => {
    const provider = createOpenAICompletionsProvider({
      model: "fake-model",
      resolve: async () => ({
        baseUrl: "https://example.test/v1",
        apiKey: "key",
        model: "fake-model",
      }),
    })
    expect(provider.getModels().map((model) => model.id)).toEqual(["fake-model"])
    expect(provider.getModels()[0]?.api).toBe("openai-completions")
  })

  it("rejects non-http and credential-bearing base URLs", () => {
    expect(() => normalizeOpenAIBaseUrl("ftp://example.test")).toThrow(AssistantProviderError)
    expect(() => normalizeOpenAIBaseUrl("https://user:secret@example.test")).toThrow(/credentials/)
    expect(() => normalizeOpenAIBaseUrl("https://example.test/?key=secret")).toThrow(/query/)
    expect(normalizeOpenAIBaseUrl("https://example.test/v1/")).toBe("https://example.test/v1")
  })
})
