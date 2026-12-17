import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

export type ToolMode =
  | "templates_save"
  | "inventory_save_material"
  | "inventory_import_materials"
  | "print_execute"
  | "templates_list"

export type ToolProvider = {
  baseUrl: string
  requests: Array<{ authorization: string | null; origin: string | null; body: string }>
  close: () => Promise<void>
}

const TEMPLATE_PACKAGE = {
  schema: "tuckmark.user-template-package.v1",
  id: "e2e-label",
  name: "E2E Label",
  description: "Browser E2E label",
  canvas: { width: 192, height: 96 },
  fields: [{ key: "name", label: "Name", defaultValue: "E2E", multiline: false }],
  elements: [
    {
      kind: "text",
      key: "name",
      x: 10,
      y: 10,
      width: 120,
      height: 24,
      fontSize: 12,
      fontWeight: "bold",
      align: "center",
      maxLines: 1,
      rotation: 0,
    },
  ],
  sampleInput: { name: "E2E" },
  renderOptions: { paperType: "gap" },
  tags: ["e2e"],
}

export async function startToolProvider(mode: ToolMode): Promise<ToolProvider> {
  const requests: ToolProvider["requests"] = []
  let chatCount = 0
  const server = createServer((request, response) => {
    const entry = {
      authorization: request.headers.authorization ?? null,
      origin: request.headers.origin ?? null,
      body: "",
    }
    requests.push(entry)
    request.on("data", (chunk: Buffer) => {
      entry.body += chunk.toString("utf8")
    })
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-allow-methods": "POST, OPTIONS",
      })
      response.end()
      return
    }
    request.resume()
    request.on("end", () => {
      chatCount += 1
      const eol = String.fromCharCode(10)
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "access-control-allow-origin": "*",
      })
      if (chatCount === 1) {
        const args =
          mode === "templates_save"
            ? { package: TEMPLATE_PACKAGE }
            : mode === "print_execute"
              ? // `print_execute` takes an artifact and a printer; the inventory
                // arguments below would fail schema use before the print path.
                { artifactId: "e2e-artifact", printerId: "e2e-printer" }
              : mode === "inventory_import_materials"
                ? {
                    source: "e2e-orders.xlsx",
                    items: [
                      {
                        fullName: "E2E Imported Material",
                        baseName: "E2E-IMPORT",
                        packageName: "SOT-23",
                        quantity: 39,
                      },
                    ],
                  }
                : { fullName: "E2E Material", baseName: "E2E" }
        const chunk = {
          id: "chatcmpl-tool-e2e",
          object: "chat.completion.chunk",
          created: Date.now(),
          model: "demo",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call-e2e",
                    type: "function",
                    function: { name: mode, arguments: JSON.stringify(args) },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }
        const finish = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }
        response.write("data: " + JSON.stringify(chunk) + eol + eol)
        response.write("data: " + JSON.stringify(finish) + eol + eol)
      } else {
        const chunk = {
          id: "chatcmpl-tool-e2e",
          object: "chat.completion.chunk",
          created: Date.now(),
          model: "demo",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content:
                  mode === "templates_list"
                    ? "引用：/canvas?source=preset-template&templateId=shipping-compact"
                    : "saved",
              },
              finish_reason: null,
            },
          ],
        }
        const finish = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }
        response.write("data: " + JSON.stringify(chunk) + eol + eol)
        response.write("data: " + JSON.stringify(finish) + eol + eol)
      }
      const done = String.fromCharCode(91) + "DONE" + String.fromCharCode(93)
      response.write("data: " + done + eol + eol)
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
