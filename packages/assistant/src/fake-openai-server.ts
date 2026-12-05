/**
 * Scriptable local OpenAI-compatible HTTP server for assistant tests.
 *
 * Every request is recorded, including its parsed JSON body, so tests can
 * assert the model-visible tool list and the request shape without any real
 * network access.
 */
import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"

export type FakeCompletionRequest = {
  readonly body: Record<string, unknown>
  readonly headers: IncomingMessage["headers"]
}

export type FakeResponder = (input: {
  readonly index: number
  readonly request: FakeCompletionRequest
  readonly response: ServerResponse
}) => void | Promise<void>

export type FakeOpenAIServer = {
  readonly baseUrl: string
  readonly requests: FakeCompletionRequest[]
  close(): Promise<void>
}

export async function startFakeOpenAIServer(respond: FakeResponder): Promise<FakeOpenAIServer> {
  const requests: FakeCompletionRequest[] = []
  const server = createServer((request, response) => {
    void handleRequest(request, response, requests, respond)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      server.closeAllConnections()
      server.close()
      await once(server, "close")
    },
  }
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  requests: FakeCompletionRequest[],
  respond: FakeResponder
): Promise<void> {
  if (request.method !== "POST" || request.url !== "/chat/completions") {
    response.statusCode = 404
    response.end()
    return
  }
  const body = await readJson(request)
  const index = requests.length
  requests.push({ body, headers: request.headers })
  await respond({ index, request: { body, headers: request.headers }, response })
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks).toString("utf8")
  const parsed: unknown = raw.length === 0 ? {} : JSON.parse(raw)
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {}
}

/** Start an SSE response with the headers a provider sends. */
export function beginSse(response: ServerResponse): void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  })
}

/** Write one `data:` chunk. */
export function writeSseChunk(response: ServerResponse, chunk: unknown): void {
  if (response.destroyed || response.writableEnded) return
  response.write(`data: ${JSON.stringify(chunk)}\n\n`)
}

/** Write the terminal `[DONE]` marker and end the response. */
export function endSse(response: ServerResponse): void {
  if (response.destroyed || response.writableEnded) return
  response.write("data: [DONE]\n\n")
  response.end()
}

/** A text delta chunk. */
export function textChunk(content: string, extra: Record<string, unknown> = {}): unknown {
  return {
    id: "chatcmpl-test",
    model: "fake-model",
    choices: [{ index: 0, delta: { content } }],
    ...extra,
  }
}

/** The final chunk carrying `finish_reason` and usage. */
export function finishChunk(
  finishReason: string,
  usage: Record<string, unknown> = {
    prompt_tokens: 10,
    completion_tokens: 4,
    total_tokens: 14,
  }
): unknown {
  return {
    id: "chatcmpl-test",
    model: "fake-model",
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage,
  }
}
