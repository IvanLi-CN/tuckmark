// @vitest-environment jsdom

import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { FixtureAssistantClient } from "./assistant-fixtures.js"
import { SystemAssistantCard } from "./system-assistant-card.js"
import type { AppContext } from "./types.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const serverContext: AppContext = {
  apiBasePath: "/api",
  basePath: "",
  surface: "server-http",
  mode: "runtime",
  capabilities: { browserDirectPrintPath: "available", serviceApiPrintPath: "available" },
}

const browserStaticContext: AppContext = {
  apiBasePath: "",
  basePath: "",
  surface: "browser-static",
  mode: "runtime",
  capabilities: { browserDirectPrintPath: "available", serviceApiPrintPath: "disabled" },
}

let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

async function renderNode(node: React.ReactNode): Promise<void> {
  document.body.innerHTML = '<div id="root"></div>'
  const rootElement = document.getElementById("root")
  if (!rootElement) {
    throw new Error("Missing root element")
  }
  await act(async () => {
    mountedRoot = ReactDOM.createRoot(rootElement)
    mountedRoot.render(node)
    await flush()
  })
}

async function waitFor(assertion: () => void, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now()
  for (;;) {
    try {
      assertion()
      return
    } catch (error) {
      if (Date.now() - startedAt > timeoutMs) {
        throw error
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        await flush(2)
      })
    }
  }
}

function findButton(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === label
  )
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Missing button: ${label}`)
  }
  return button
}

async function typeInto(element: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  if (!setter) {
    throw new Error("Missing input value setter")
  }
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    await flush()
  })
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    ;(element as HTMLElement).click()
    await flush()
  })
}

afterEach(async () => {
  if (mountedRoot) {
    await act(async () => {
      mountedRoot?.unmount()
      await flush()
    })
  }
  mountedRoot = null
  document.body.innerHTML = ""
})

describe("SystemAssistantCard", () => {
  it("renders provider status and aggregated usage", async () => {
    const client = new FixtureAssistantClient()
    await renderNode(<SystemAssistantCard context={serverContext} client={client} />)

    await waitFor(() => {
      expect(document.body.textContent).toContain("fixture-model")
    })
    expect(document.body.textContent).toContain("累计 token")
    expect(document.body.textContent).toContain("1,540")
    expect(document.body.textContent).toContain("每轮最多 8 个模型步")
    expect(client.calls.some((call) => call.method === "getUsage")).toBe(true)
  })

  it("saves configuration without echoing the api key back", async () => {
    const client = new FixtureAssistantClient()
    await renderNode(<SystemAssistantCard context={serverContext} client={client} />)

    await waitFor(() => {
      expect(document.querySelector("#assistant-base-url")).toBeInstanceOf(HTMLInputElement)
    })
    await typeInto(
      document.querySelector("#assistant-base-url") as HTMLInputElement,
      "https://api.example.test/v1"
    )
    await typeInto(
      document.querySelector("#assistant-api-key") as HTMLInputElement,
      "sk-test-secret"
    )
    await click(findButton("保存配置"))

    await waitFor(() => {
      expect(document.body.textContent).toContain("已保存，无需重启即可使用。")
    })
    expect(client.configSaves).toEqual([
      {
        baseUrl: "https://api.example.test/v1",
        model: "fixture-model",
        apiKey: "sk-test-secret",
        maxTurnTokens: null,
      },
    ])
    expect((document.querySelector("#assistant-api-key") as HTMLInputElement).value).toBe("")
    expect(document.body.textContent).not.toContain("sk-test-secret")
  })

  it("rejects a baseUrl that embeds credentials", async () => {
    const client = new FixtureAssistantClient()
    await renderNode(<SystemAssistantCard context={serverContext} client={client} />)

    await waitFor(() => {
      expect(document.querySelector("#assistant-base-url")).toBeInstanceOf(HTMLInputElement)
    })
    await typeInto(
      document.querySelector("#assistant-base-url") as HTMLInputElement,
      "https://user:pass@api.example.test/v1"
    )
    await click(findButton("保存配置"))

    await waitFor(() => {
      expect(document.body.textContent).toContain("baseUrl 不能包含凭据")
    })
    expect(client.configSaves).toHaveLength(0)
  })

  it("clears the browser-local provider config", async () => {
    const client = new FixtureAssistantClient()
    await renderNode(<SystemAssistantCard context={serverContext} client={client} />)

    await waitFor(() => {
      expect(findButton("清除配置")).toBeInstanceOf(HTMLButtonElement)
    })
    await click(findButton("清除配置"))

    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "clearConfig")).toBe(true)
      expect(document.body.textContent).toContain("provider 配置已清除。")
    })
  })

  it("loads upstream model options and keeps manual model input", async () => {
    const client = new FixtureAssistantClient()
    await renderNode(<SystemAssistantCard context={serverContext} client={client} />)

    await waitFor(() => {
      expect(findButton("刷新模型")).toBeInstanceOf(HTMLButtonElement)
    })
    await click(findButton("刷新模型"))

    await waitFor(() => {
      expect(document.querySelectorAll("#assistant-model-options option")).toHaveLength(2)
      expect(client.calls.some((call) => call.method === "listModels")).toBe(true)
    })
    const input = document.querySelector("#assistant-model") as HTMLInputElement
    expect(input.readOnly).toBe(false)
    expect(input.list?.id).toBe("assistant-model-options")
    await typeInto(input, "custom-model")
    expect(input.value).toBe("custom-model")
  })

  it("saves an optional per-turn token cap", async () => {
    const client = new FixtureAssistantClient()
    await renderNode(<SystemAssistantCard context={serverContext} client={client} />)

    await waitFor(() => {
      expect(document.querySelector("#assistant-max-turn-tokens")).toBeInstanceOf(HTMLInputElement)
    })
    await typeInto(document.querySelector("#assistant-max-turn-tokens") as HTMLInputElement, "750")
    await click(findButton("保存配置"))

    await waitFor(() => {
      expect(client.configSaves).toHaveLength(1)
    })
    expect(client.configSaves[0]?.maxTurnTokens).toBe(750)
    await waitFor(() => {
      expect(document.body.textContent).toContain("750")
    })
  })

  it("shows browser-local BYOK guidance and a config form on browser-static", async () => {
    await renderNode(<SystemAssistantCard context={browserStaticContext} client={null} />)

    expect(document.body.textContent).toContain("浏览器本地 AI")
    expect(document.body.textContent).toContain("IndexedDB")
    expect(document.querySelector("#assistant-base-url")).not.toBeNull()
    expect(document.body.textContent).toContain("用量暂不可用")
  })

  it("renders recent task status and audit entries", async () => {
    const client = new FixtureAssistantClient()
    client.tasks = [
      {
        conversationId: "conversation-1",
        conversationTitle: "模板诊断",
        turnId: "turn-1",
        status: "failed",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_100_000,
        modelSteps: 2,
        toolCalls: 1,
        error: { code: "budget-exceeded", message: "本轮 token 超限。", retryable: false },
      },
    ]
    client.audit = [
      {
        id: "audit-1",
        at: new Date(1_700_000_100_000).toISOString(),
        conversationId: "conversation-1",
        tool: "templates.save",
        status: "approval_required",
        argumentsDigest: "digest",
        argumentsSummary: "保存模板候选",
        revision: 3,
      },
    ]

    await renderNode(<SystemAssistantCard context={serverContext} client={client} />)

    await waitFor(() => {
      expect(document.body.textContent).toContain("模板诊断")
    })
    expect(document.body.textContent).toContain("失败")
    expect(document.body.textContent).toContain("本轮 token 超限。")
    expect(document.body.textContent).toContain("templates.save")
    expect(document.body.textContent).toContain("等待审批")
    expect(document.body.textContent).toContain("修订 3")
    expect(client.calls.some((call) => call.method === "getTasks")).toBe(true)
    expect(client.calls.some((call) => call.method === "getAudit")).toBe(true)
  })

  it("clears all history only after confirmation", async () => {
    const client = new FixtureAssistantClient()

    await renderNode(<SystemAssistantCard context={serverContext} client={client} />)

    await waitFor(() => {
      expect(findButton("清空全部历史")).toBeInstanceOf(HTMLButtonElement)
    })
    expect(client.calls.some((call) => call.method === "clearConversations")).toBe(false)

    await click(findButton("清空全部历史"))
    await waitFor(() => {
      expect(document.body.textContent).toContain("清空全部助手历史？")
    })
    await click(findButton("清空历史"))

    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "clearConversations")).toBe(true)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("已删除 1 条对话历史")
    })
    expect(client.conversations).toHaveLength(0)
  })
})
