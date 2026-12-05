import "fake-indexeddb/auto"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"

import type { ApiClient } from "../api-client.js"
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

function startFakeProvider(): Promise<{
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
        choices: [{ index: 0, delta: { role: "assistant", content: "pong" }, finish_reason: null }],
      }
      const finish = {
        ...chunk,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      }
      response.write(`data: ${JSON.stringify(chunk)}\n\n`)
      response.write(`data: ${JSON.stringify(finish)}\n\n`)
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
})
