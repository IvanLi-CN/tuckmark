// @vitest-environment jsdom

import { act, StrictMode } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { AssistantBatchApplyPayload } from "./assistant-batch.js"
import { AssistantClientError } from "./assistant-client.js"
import type { AssistantRouteContext } from "./assistant-context-chip.js"
import { AssistantContextChip } from "./assistant-context-chip.js"
import {
  createAssistantMessage,
  createAssistantStatus,
  createPendingApproval,
  createSnapshot,
  createTurn,
  createUserMessage,
  FixtureAssistantClient,
} from "./assistant-fixtures.js"
import { AssistantPanel, WorkbenchAssistant } from "./assistant-panel.js"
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

const routeContext: AssistantRouteContext = {
  route: "/templates",
  templateId: "shipping-compact",
  templateName: "配送标签",
  elementCount: null,
  inventoryScope: null,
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

async function click(element: Element): Promise<void> {
  await act(async () => {
    ;(element as HTMLElement).click()
    await flush()
  })
}

async function typeInto(element: HTMLTextAreaElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set
  if (!setter) {
    throw new Error("Missing textarea value setter")
  }
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    await flush()
  })
}

beforeAll(() => {
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    })
  }
  if (!("ResizeObserver" in globalThis)) {
    class ResizeObserverStub {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      value: ResizeObserverStub,
    })
  }
})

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

describe("AssistantPanel", () => {
  it("opens from Ctrl+J and explains that the static surface needs the local service", async () => {
    await renderNode(
      <WorkbenchAssistant
        context={browserStaticContext}
        routeContext={routeContext}
        client={null}
      />
    )

    expect(document.querySelector("[role='dialog']")).toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }))
      await flush()
    })

    await waitFor(() => {
      expect(document.body.textContent).toContain("AI 当前不可用")
      expect(document.body.textContent).toContain("IndexedDB")
    })
    expect(document.querySelector("textarea")).toBeNull()
  })

  it("loads the conversation inside React StrictMode", async () => {
    const client = new FixtureAssistantClient()

    await renderNode(
      <StrictMode>
        <AssistantPanel
          open
          onOpenChange={() => undefined}
          context={serverContext}
          routeContext={routeContext}
          client={client}
        />
      </StrictMode>
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("可以。请告诉我尺寸和字段。")
    })
  })

  it("disables input and offers the config entry when the provider is unconfigured", async () => {
    const client = new FixtureAssistantClient()
    client.status = createAssistantStatus({ configured: false, model: null, providerHost: null })
    const onOpenSystem = vi.fn()

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
        onOpenSystem={onOpenSystem}
      />
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("尚未配置 AI 服务")
    })
    const textarea = document.querySelector("textarea")
    expect(textarea).toBeInstanceOf(HTMLTextAreaElement)
    expect((textarea as HTMLTextAreaElement).disabled).toBe(true)

    await click(findButton("前往 /system 配置"))
    expect(onOpenSystem).toHaveBeenCalledTimes(1)
  })

  it("does not show an optimistic user bubble before the snapshot contains it", async () => {
    const client = new FixtureAssistantClient()
    const prompt = "生成一个 50 × 30 mm 的标签"
    client.deferNextSubmit()
    client.onSubmit = (conversationId, input) => {
      const snapshot = client.snapshots.get(conversationId)
      if (!snapshot) {
        return
      }
      client.snapshots.set(conversationId, {
        ...snapshot,
        messages: [
          ...snapshot.messages,
          createUserMessage(input.content, { id: "message-new-user", createdAt: 3_000 }),
        ],
      })
    }

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      const textarea = document.querySelector("textarea")
      expect(textarea).toBeInstanceOf(HTMLTextAreaElement)
      expect((textarea as HTMLTextAreaElement).disabled).toBe(false)
    })
    const textarea = document.querySelector("textarea") as HTMLTextAreaElement
    await typeInto(textarea, prompt)
    await click(findButton("发送"))

    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "submitMessage")).toBe(true)
    })
    expect(document.querySelectorAll("[data-assistant-role='user']")).toHaveLength(1)

    client.releaseSubmit()
    await waitFor(() => {
      const bubbles = document.querySelectorAll("[data-assistant-role='user']")
      expect(bubbles).toHaveLength(2)
      expect(bubbles[1]?.textContent).toContain(prompt)
    })
  })

  it("clears the composer as soon as the message is submitted", async () => {
    const client = new FixtureAssistantClient()
    client.deferNextSubmit()

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      const textarea = document.querySelector("textarea")
      expect((textarea as HTMLTextAreaElement).disabled).toBe(false)
    })
    const textarea = document.querySelector("textarea") as HTMLTextAreaElement
    await typeInto(textarea, "生成一个标签")
    await click(findButton("发送"))

    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "submitMessage")).toBe(true)
    })
    // The provider has not answered yet, but the text must already be gone.
    expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe("")

    client.releaseSubmit()
  })

  it("shows a failed turn from the snapshot with a retry action", async () => {
    const client = new FixtureAssistantClient()
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        messages: [createUserMessage("你能做什么？")],
        turns: [
          createTurn({
            id: "turn-failed",
            status: "failed",
            assistantMessageIds: [],
            error: {
              code: "provider-invalid-response",
              message: "Provider 返回 400：invalid_request",
              retryable: true,
            },
          }),
        ],
      })
    )

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("Provider 返回格式不兼容")
    })
    expect(document.body.textContent).toContain("Provider 返回 400")
  })

  it("stops a running turn through the stop endpoint", async () => {
    const client = new FixtureAssistantClient()
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        status: "running",
        messages: [
          createUserMessage("生成一个标签"),
          createAssistantMessage("正在整理模板候选…", { status: "streaming" }),
        ],
        turns: [
          {
            id: "turn-running",
            status: "running",
            userMessageId: "message-user",
            assistantMessageIds: ["message-assistant"],
            job: {
              id: "turn-running",
              status: "running",
              modelSteps: 1,
              toolCalls: 0,
              startedAt: 1_000,
              settledAt: null,
            },
            createdAt: 1_000,
            updatedAt: 1_000,
          },
        ],
      })
    )

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      expect(findButton("停止")).toBeInstanceOf(HTMLButtonElement)
    })
    await click(findButton("停止"))
    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "stop")).toBe(true)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("已就绪")
    })
  })

  it("confirms a pending approval exactly once", async () => {
    const client = new FixtureAssistantClient()
    client.snapshots.set("conversation-1", createSnapshot({ approvals: [createPendingApproval()] }))

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("保存模板候选")
    })
    expect(document.body.textContent).toContain("此审批没有预览 artifact")
    await click(findButton("批准并保存"))

    await waitFor(() => {
      expect(
        client.calls.some(
          (call) =>
            call.method === "confirmApproval" &&
            call.args[1] === "approval-1" &&
            call.args[2] === "confirm"
        )
      ).toBe(true)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("已确认")
    })
  })

  it("pulls the terminal approval state after a failed confirmation", async () => {
    const client = new FixtureAssistantClient()
    const pending = createPendingApproval()
    client.snapshots.set("conversation-1", createSnapshot({ approvals: [pending] }))
    const confirm = vi
      .spyOn(client, "confirmApproval")
      .mockImplementation(async (conversationId, approvalId) => {
        const snapshot = client.snapshots.get(conversationId)
        if (snapshot) {
          client.snapshots.set(conversationId, {
            ...snapshot,
            approvals: snapshot.approvals.map((entry) =>
              entry.id === approvalId
                ? {
                    ...entry,
                    status: "failed",
                    result: {
                      status: "error",
                      code: "revision-conflict",
                      message: "模板已被修改。",
                    },
                  }
                : entry
            ),
          })
        }
        throw new AssistantClientError("revision-conflict", "模板已被修改。", false, 409)
      })

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("保存模板候选")
    })
    await click(findButton("批准并保存"))

    await waitFor(() => {
      expect(document.body.textContent).toContain("操作失败")
    })
    expect(document.body.textContent).toContain("revision-conflict")
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it("shows a service error and keeps history readable while disabling input", async () => {
    const client = new FixtureAssistantClient()
    client.status = new AssistantClientError("service-unavailable", "本地助手服务未启动。", true)

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("无法连接本地助手服务")
    })
    expect(document.body.textContent).toContain("可以。请告诉我尺寸和字段。")
    const textarea = document.querySelector("textarea") as HTMLTextAreaElement
    expect(textarea.disabled).toBe(true)

    const initialCalls = client.calls.filter((call) => call.method === "getStatus").length
    await click(findButton("重试"))
    await waitFor(() => {
      expect(client.calls.filter((call) => call.method === "getStatus").length).toBeGreaterThan(
        initialCalls
      )
    })
  })

  it("retries a failed submit with the same request id", async () => {
    const client = new FixtureAssistantClient()
    client.submitError = new AssistantClientError("provider-timeout", "请求超时。", true)

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      const textarea = document.querySelector("textarea")
      expect((textarea as HTMLTextAreaElement).disabled).toBe(false)
    })
    await typeInto(document.querySelector("textarea") as HTMLTextAreaElement, "生成一个标签")
    await click(findButton("发送"))
    await waitFor(() => {
      expect(document.body.textContent).toContain("请求超时")
    })

    await click(findButton("重试"))
    await waitFor(() => {
      const submissions = client.calls.filter((call) => call.method === "submitMessage")
      expect(submissions).toHaveLength(2)
      const first = submissions[0]?.args[1] as { requestId: string }
      const second = submissions[1]?.args[1] as { requestId: string }
      expect(second.requestId).toBe(first.requestId)
    })
  })

  it("renders the approval preview artifact and falls back when the image fails", async () => {
    const client = new FixtureAssistantClient()
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        approvals: [
          createPendingApproval({
            preview: {
              artifactId: "artifact-1",
              pngUrl: "/api/artifacts/artifact-1/png",
              width: 384,
              height: 224,
              canvas: { width: 100, height: 58 },
              fields: [{ key: "recipient" }],
              elementCount: 2,
            },
          }),
        ],
      })
    )

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("384 × 224 dots")
    })
    const image = document.querySelector("img")
    expect(image?.getAttribute("src")).toBe("/api/artifacts/artifact-1/png")
    expect(document.body.textContent).toContain("100 × 58 mm")
    expect(document.body.textContent).toContain("1 个字段")

    await act(async () => {
      image?.dispatchEvent(new Event("error"))
      await flush()
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("预览图加载失败")
    })
  })

  it("parses pasted rows and applies them to the batch table", async () => {
    const client = new FixtureAssistantClient()
    const onApply = vi.fn<(payload: AssistantBatchApplyPayload) => void>()
    const batchTemplates = [
      {
        id: "shipping-compact",
        name: "配送标签",
        fields: [
          { key: "recipient", label: "收件人", required: true },
          { key: "address", label: "地址", required: true },
        ],
      },
    ]

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
        batchTemplates={batchTemplates}
        onApplyBatchRows={onApply}
      />
    )

    await waitFor(() => {
      expect(findButton("批量")).toBeInstanceOf(HTMLButtonElement)
    })
    await click(findButton("批量"))
    await waitFor(() => {
      expect(document.querySelector("#assistant-batch-input")).toBeInstanceOf(HTMLTextAreaElement)
    })
    await typeInto(
      document.querySelector("#assistant-batch-input") as HTMLTextAreaElement,
      "收件人,地址\nKoha,Tokyo\n,Osaka"
    )
    await click(findButton("解析预览"))
    await waitFor(() => {
      expect(document.body.textContent).toContain("2 行")
    })
    expect(document.body.textContent).toContain("字段映射")
    expect(document.body.textContent).toContain("缺失")

    await click(findButton("应用到批量表"))
    expect(onApply).toHaveBeenCalledTimes(1)
    const payload = onApply.mock.calls[0]?.[0]
    expect(payload?.templateId).toBe("shipping-compact")
    expect(payload?.rows).toHaveLength(2)
    expect(payload?.rows[1]?.values).toEqual({ recipient: "", address: "Osaka" })
    await waitFor(() => {
      expect(document.body.textContent).toContain("已填充 2 行")
    })
  })

  it("announces snapshot updates in a live region while keeping the running indicator", async () => {
    const client = new FixtureAssistantClient()
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        status: "running",
        messages: [
          createUserMessage("生成一个标签"),
          createAssistantMessage("正在整理模板候选…", { status: "streaming" }),
        ],
        turns: [
          createTurn({
            id: "turn-running",
            status: "running",
            job: {
              id: "turn-running",
              status: "running",
              modelSteps: 1,
              toolCalls: 0,
              startedAt: 1_000,
              settledAt: null,
            },
          }),
        ],
      })
    )

    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
      />
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("生成中…")
    })
    const log = document.querySelector("[role='log']")
    expect(log?.getAttribute("aria-live")).toBe("polite")
    expect(log?.getAttribute("aria-relevant")).toContain("text")
    expect(findButton("停止")).toBeInstanceOf(HTMLButtonElement)
  })
})

describe("AssistantContextChip", () => {
  it("lists exactly what is sent and what is withheld", async () => {
    await renderNode(<AssistantContextChip context={routeContext} message="帮我生成标签" />)

    await click(findButton("本次发送了什么"))
    await waitFor(() => {
      expect(document.body.textContent).toContain("不会发送")
    })
    expect(document.body.textContent).toContain("完整草稿")
    expect(document.body.textContent).toContain("帮我生成标签")
  })
})
