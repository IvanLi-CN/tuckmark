import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

export type Provider = {
  baseUrl: string
  requests: Array<{ authorization: string | null; origin: string | null; body: string }>
  /** Streams the client closed before the provider finished them. */
  aborted: number
  close: () => Promise<void>
}

export async function startProvider(options: { cors: boolean; slow?: boolean }): Promise<Provider> {
  const requests: Provider["requests"] = []
  let aborted = 0
  const server = createServer((request, response) => {
    const entry = {
      authorization: request.headers.authorization ?? null,
      origin: request.headers.origin ?? null,
      body: "",
    }
    requests.push(entry)
    // The body is what the client actually sent: a test can assert that an
    // attachment reached the provider instead of only seeing it in the UI.
    request.on("data", (chunk: Buffer) => {
      entry.body += chunk.toString("utf8")
    })
    if (request.method === "OPTIONS") {
      response.writeHead(
        options.cors ? 204 : 403,
        options.cors
          ? {
              "access-control-allow-origin": "*",
              "access-control-allow-headers": "authorization, content-type",
              "access-control-allow-methods": "GET, POST, OPTIONS",
            }
          : {}
      )
      response.end()
      return
    }
    if (request.url?.endsWith("/models")) {
      const headers: Record<string, string> = { "content-type": "application/json" }
      if (options.cors) headers["access-control-allow-origin"] = "*"
      response.writeHead(200, headers)
      response.end(JSON.stringify({ data: [{ id: "demo" }, { id: "demo-mini" }] }))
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
      let finished = false
      response.on("close", () => {
        // The client aborting mid-stream closes the socket before the
        // provider ever writes its finish chunk.
        if (!finished) aborted += 1
      })
      const complete = () => {
        finished = true
        response.write("data: " + JSON.stringify(finish) + eol + eol)
        response.write("data: [DONE]" + eol + eol)
        response.end()
      }
      if (options.slow) {
        const timer = setTimeout(complete, 15_000)
        if ("unref" in timer) timer.unref()
      } else {
        complete()
      }
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: "http://127.0.0.1:" + port + "/v1",
    requests,
    get aborted() {
      return aborted
    },
    close: async () => {
      server.close()
      server.closeAllConnections?.()
      await once(server, "close")
    },
  }
}
