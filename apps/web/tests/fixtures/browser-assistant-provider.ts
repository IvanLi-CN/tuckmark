import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

export type Provider = {
  baseUrl: string
  requests: Array<{ authorization: string | null; origin: string | null }>
  close: () => Promise<void>
}

export async function startProvider(options: { cors: boolean }): Promise<Provider> {
  const requests: Provider["requests"] = []
  const server = createServer((request, response) => {
    requests.push({
      authorization: request.headers.authorization ?? null,
      origin: request.headers.origin ?? null,
    })
    if (request.method === "OPTIONS") {
      response.writeHead(
        options.cors ? 204 : 403,
        options.cors
          ? {
              "access-control-allow-origin": "*",
              "access-control-allow-headers": "authorization, content-type",
              "access-control-allow-methods": "POST, OPTIONS",
            }
          : {}
      )
      response.end()
      return
    }
    request.resume()
    request.on("end", () => {
      const headers: Record<string, string> = {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      }
      if (options.cors) headers["access-control-allow-origin"] = "*"
      response.writeHead(200, headers)
      const chunk = {
        id: "chatcmpl-e2e",
        object: "chat.completion.chunk",
        created: Date.now(),
        model: "demo",
        choices: [{ index: 0, delta: { role: "assistant", content: "pong" }, finish_reason: null }],
      }
      const finish = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }
      const eol = String.fromCharCode(10)
      response.write("data: " + JSON.stringify(chunk) + eol + eol)
      response.write("data: " + JSON.stringify(finish) + eol + eol)
      response.write("data: [DONE]" + eol + eol)
      response.end()
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: "http://127.0.0.1:" + port + "/v1",
    requests,
    close: async () => {
      server.close()
      await once(server, "close")
    },
  }
}
