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
  createConversationMeta,
  createPendingApproval,
  createSnapshot,
  createTurn,
  createUserMessage,
  FixtureAssistantClient,
} from "./assistant-fixtures.js"
import { AssistantPage, AssistantPanel, WorkbenchAssistant } from "./assistant-panel.js"
import { requestAssistantConversationOpen, requestAssistantPanelOpen } from "./assistant-runtime.js"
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
  if (mountedRoot) {
    await act(async () => {
      mountedRoot?.unmount()
      await flush()
    })
    mountedRoot = null
  }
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

async function rerenderNode(node: React.ReactNode): Promise<void> {
  if (!mountedRoot) {
    throw new Error("Missing mounted root")
  }
  await act(async () => {
    mountedRoot?.render(node)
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

  it("drags the floating panel from its header and leaves header buttons alone", async () => {
    const client = new FixtureAssistantClient()
    window.localStorage.removeItem("tuckmark.assistant.panelPosition")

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
      expect(document.querySelector('[data-assistant-drag-handle="true"]')).toBeInstanceOf(
        HTMLElement
      )
    })
    const panel = document.querySelector("#assistant-panel") as HTMLElement
    const header = document.querySelector('[data-assistant-drag-handle="true"]') as HTMLElement

    // A header button keeps its own interaction: pressing it must not move the panel.
    const newConversationButton = document.querySelector('button[aria-label="新建对话"]')
    expect(newConversationButton).toBeInstanceOf(HTMLButtonElement)
    await act(async () => {
      newConversationButton?.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 200, clientY: 200 })
      )
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 260, clientY: 240 }))
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 260, clientY: 240 }))
      await flush()
    })
    expect(panel.style.left).toBe("")
    expect(panel.style.right).toBe("16px")

    // The header itself moves the whole panel by the pointer delta.
    await act(async () => {
      header.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 200, clientY: 200 })
      )
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 260, clientY: 240 }))
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 260, clientY: 240 }))
      await flush()
    })
    expect(panel.style.left).toBe("60px")
    expect(panel.style.top).toBe("40px")
    expect(panel.style.right).toBe("")

    // The moved position survives closing and reopening the surface.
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
      expect(document.querySelector("#assistant-panel")).toBeInstanceOf(HTMLElement)
    })
    const reopened = document.querySelector("#assistant-panel") as HTMLElement
    expect(reopened.style.left).toBe("60px")
    expect(reopened.style.top).toBe("40px")
  })

  it("keeps one header on the full page and returns to the floating panel from it", async () => {
    const client = new FixtureAssistantClient()
    const onOpenPanel = vi.fn()

    await renderNode(
      <AssistantPage
        apiBasePath="/api"
        routeContext={routeContext}
        client={client}
        onOpenPanel={onOpenPanel}
      />
    )

    await waitFor(() => {
      expect(document.body.textContent).toContain("Tuckmark 助手")
    })
    // The page used to repeat its own title above the conversation header.
    expect(document.querySelectorAll("h1").length).toBe(0)
    expect(document.querySelectorAll("h2").length).toBe(1)
    expect(document.body.textContent).not.toContain("切回面板不会丢历史")
    // Page surfaces are not draggable and cannot resize their own frame.
    expect(document.querySelector('[data-assistant-drag-handle="true"]')).toBeNull()
    expect(document.querySelector('[data-assistant-resize-handle="true"]')).toBeNull()

    await act(async () => {
      ;(document.querySelector('button[aria-label="悬浮面板"]') as HTMLButtonElement).click()
      await flush()
    })
    expect(onOpenPanel).toHaveBeenCalledTimes(1)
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

  it("parses a dropped document into an attachment and sends it", async () => {
    const client = new FixtureAssistantClient()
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
    const dropTarget = document.querySelector('[aria-label="消息附件投放区"]')
    if (!(dropTarget instanceof HTMLElement)) {
      throw new Error("Missing composer container")
    }
    const file = new File(["# 规则\n先入先出"], "rules.md", { type: "text/markdown" })
    const dataTransfer = { files: [file], types: ["Files"] }
    const dragEnter = new Event("dragenter", { bubbles: true, cancelable: true })
    Object.defineProperty(dragEnter, "dataTransfer", { value: dataTransfer })
    const dragOver = new Event("dragover", { bubbles: true, cancelable: true })
    Object.defineProperty(dragOver, "dataTransfer", { value: dataTransfer })
    await act(async () => {
      dropTarget.dispatchEvent(dragEnter)
      dropTarget.dispatchEvent(dragOver)
      await flush()
    })
    await waitFor(() => {
      expect(document.querySelector("[data-assistant-drop-hint]")).not.toBeNull()
    })
    const drop = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(drop, "dataTransfer", { value: dataTransfer })
    await act(async () => {
      dropTarget.dispatchEvent(drop)
      await flush()
    })

    await waitFor(() => {
      expect(document.body.textContent).toContain("rules.md")
    })
    expect(document.querySelector("[data-assistant-drop-hint]")).toBeNull()
    expect(findButton("发送").disabled).toBe(false)
    await click(findButton("发送"))

    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "submitMessage")).toBe(true)
    })
    const submit = client.calls.find((call) => call.method === "submitMessage")
    const input = submit?.args[1] as {
      content: string
      attachments?: Array<{ name: string; kind: string }>
    }
    expect(input.content).toBe("")
    expect(input.attachments?.map((attachment) => attachment.name)).toEqual(["rules.md"])
    expect(input.attachments?.[0]?.kind).toBe("text")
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

  it("sends per-row verdicts when a batch approval is confirmed", async () => {
    const client = new FixtureAssistantClient()
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        approvals: [
          createPendingApproval({
            id: "approval-batch",
            tool: "inventory_import_materials",
            title: "批量保存物料",
            summary: "订单数据 (3).xlsx · 2 项",
            batch: {
              kind: "inventory-import",
              source: "订单数据 (3).xlsx",
              items: [
                {
                  id: "item-0",
                  label: "TPS62933DRLR",
                  detail: "SOT-583",
                  fields: { fullName: "TPS62933DRLR" },
                },
                {
                  id: "item-1",
                  label: "TPD4E05U06DQAR",
                  detail: "USON-10",
                  fields: { fullName: "TPD4E05U06DQAR" },
                },
              ],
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
      expect(document.body.textContent).toContain("批量保存物料")
    })
    await click(findButton("跳过"))
    await click(findButton("确认导入 1 项"))

    await waitFor(() => {
      const call = client.calls.find(
        (entry) => entry.method === "confirmApproval" && entry.args[1] === "approval-batch"
      )
      expect(call?.args[2]).toBe("confirm")
      expect(call?.args[3]).toEqual([
        { itemId: "item-0", decision: "skip", reason: null },
        { itemId: "item-1", decision: "add", reason: null },
      ])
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

  it("keeps the draft and shows an error when removing a netlist lowers the attachment budget", async () => {
    const client = new FixtureAssistantClient()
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
      expect(textarea instanceof HTMLTextAreaElement && !textarea.disabled).toBe(true)
    })
    const dropTarget = document.querySelector('[aria-label="消息附件投放区"]')
    if (!(dropTarget instanceof HTMLElement)) {
      throw new Error("Missing composer container")
    }
    const files = [
      new File(["R1 10k"], "board.enet", { type: "" }),
      ...Array.from(
        { length: 4 },
        (_, index) => new File(["a".repeat(40_000)], `note-${index}.md`, { type: "text/markdown" })
      ),
    ]
    const drop = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(drop, "dataTransfer", { value: { files, types: ["Files"] } })
    await act(async () => {
      dropTarget.dispatchEvent(drop)
      await flush()
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("board.enet")
      expect(document.body.textContent).toContain("note-3.md")
    })
    const remove = document.querySelector('button[aria-label="移除 board.enet"]')
    if (!(remove instanceof HTMLButtonElement)) throw new Error("Missing remove button")
    await click(remove)
    await waitFor(() => {
      expect(document.body.textContent).not.toContain("board.enet")
      expect(document.body.textContent).toContain("120000")
    })
    const textarea = document.querySelector("textarea") as HTMLTextAreaElement
    await typeInto(textarea, "请整理附件")
    await click(findButton("发送"))
    await act(async () => {
      await flush(20)
    })
    expect(client.calls.some((call) => call.method === "submitMessage")).toBe(false)
    expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe("请整理附件")
    expect(document.body.textContent).toContain("note-0.md")
    expect(document.body.textContent).toContain("120000")
  })

  it("does not restore a failed submission into a conversation the user switched to", async () => {
    const client = new FixtureAssistantClient()
    client.deferNextSubmit()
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
      expect(textarea instanceof HTMLTextAreaElement && !textarea.disabled).toBe(true)
    })
    const dropTarget = document.querySelector('[aria-label="消息附件投放区"]')
    if (!(dropTarget instanceof HTMLElement)) {
      throw new Error("Missing composer container")
    }
    const file = new File(["# 规则"], "rules.md", { type: "text/markdown" })
    const drop = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file], types: ["Files"] } })
    await act(async () => {
      dropTarget.dispatchEvent(drop)
      await flush()
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("rules.md")
    })
    await typeInto(document.querySelector("textarea") as HTMLTextAreaElement, "旧会话消息")
    await click(findButton("发送"))
    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "submitMessage")).toBe(true)
    })
    const newConversation = document.querySelector('button[aria-label="新建对话"]')
    if (!(newConversation instanceof HTMLButtonElement)) {
      throw new Error("Missing new conversation button")
    }
    await click(newConversation)
    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "createConversation")).toBe(true)
    })
    client.releaseSubmit()
    await act(async () => {
      await flush(30)
    })
    expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe("")
    expect(document.body.textContent).not.toContain("rules.md")
    expect(document.body.textContent).not.toContain("旧会话消息")
    expect(document.body.textContent).not.toContain("请求超时")
  })

  it("pastes files through the shared attachment intake", async () => {
    const client = new FixtureAssistantClient()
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
      expect(document.querySelector('textarea[aria-label="助手消息"]')).not.toBeNull()
    })
    const textarea = document.querySelector(
      'textarea[aria-label="助手消息"]'
    ) as HTMLTextAreaElement
    const pasted = new File(["# 粘贴规则"], "pasted.md", { type: "text/markdown" })
    const paste = new Event("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(paste, "clipboardData", {
      value: {
        items: [{ kind: "file", getAsFile: () => pasted }],
        files: [],
      },
    })
    await act(async () => {
      textarea.dispatchEvent(paste)
      await flush(12)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("pasted.md")
    })
    expect(document.querySelector('button[aria-label="移除 pasted.md"]')).toBeInstanceOf(
      HTMLButtonElement
    )
  })

  it("reports file-level failures and hands template packages to the shell", async () => {
    const client = new FixtureAssistantClient()
    const onFileHandoff = vi.fn()
    await renderNode(
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={serverContext}
        routeContext={routeContext}
        client={client}
        onFileHandoff={onFileHandoff}
      />
    )
    await waitFor(() => {
      expect(document.querySelector('[aria-label="消息附件投放区"]')).not.toBeNull()
    })
    const dropTarget = document.querySelector('[aria-label="消息附件投放区"]') as HTMLElement
    const oldSheet = new File(["old"], "old.xls")
    const packageFile = new File(
      [
        JSON.stringify({
          schema: "tuckmark.user-template-package.v1",
          id: "paste-package",
          name: "粘贴模板包",
          canvas: { width: 192, height: 96 },
          fields: [{ key: "asset", label: "资产", defaultValue: "A-1" }],
          elements: [
            {
              kind: "text",
              key: "asset",
              x: 12,
              y: 38,
              width: 168,
              fontSize: 20,
              fontWeight: "bold",
              align: "center",
              maxLines: 1,
              rotation: 0,
            },
          ],
        }),
      ],
      "asset.json",
      { type: "application/json" }
    )
    const drop = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(drop, "dataTransfer", {
      value: {
        types: ["Files"],
        files: [oldSheet, packageFile],
      },
    })
    await act(async () => {
      dropTarget.dispatchEvent(drop)
      await flush(16)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("old.xls")
      expect(onFileHandoff).toHaveBeenCalledTimes(1)
    })
    expect(onFileHandoff.mock.calls[0]?.[0]).toMatchObject({ kind: "template-package" })
  })

  it("selects a conversation created by the command palette", async () => {
    const client = new FixtureAssistantClient()
    client.conversations = [
      ...client.conversations,
      createConversationMeta({ id: "conversation-launched", title: "新对话" }),
    ]
    client.snapshots.set(
      "conversation-launched",
      createSnapshot({
        conversationId: "conversation-launched",
        messages: [createAssistantMessage("来自命令面板的新对话")],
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
      expect(document.body.textContent).toContain("可以。请告诉我尺寸和字段。")
    })
    await act(async () => {
      requestAssistantConversationOpen(
        createConversationMeta({ id: "conversation-launched", title: "新对话" })
      )
      await flush(12)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("来自命令面板的新对话")
    })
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

  it("does not carry a hidden-surface open request into the floating panel", async () => {
    const client = new FixtureAssistantClient()
    await renderNode(
      <WorkbenchAssistant
        context={serverContext}
        routeContext={routeContext}
        client={client}
        hidden
      />
    )
    await act(async () => {
      requestAssistantPanelOpen()
      await flush(12)
    })
    expect(document.querySelector("#assistant-panel")).toBeNull()
    await rerenderNode(
      <WorkbenchAssistant context={serverContext} routeContext={routeContext} client={client} />
    )
    expect(document.querySelector("#assistant-panel")).toBeNull()
    await act(async () => {
      requestAssistantPanelOpen()
      await flush(12)
    })
    await waitFor(() => {
      expect(document.querySelector("#assistant-panel")).not.toBeNull()
    })
  })

  it("keeps file-handoff failures out of the model prompt", async () => {
    const client = new FixtureAssistantClient()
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
      expect(document.querySelector('[aria-label="消息附件投放区"]')).not.toBeNull()
    })
    const dropTarget = document.querySelector('[aria-label="消息附件投放区"]') as HTMLElement
    const packageBody = JSON.stringify({
      schema: "tuckmark.user-template-package.v1",
      id: "asset-tag",
      name: "资产标签",
      canvas: { width: 192, height: 96 },
      fields: [{ key: "asset", label: "资产", defaultValue: "A-1" }],
      elements: [
        {
          kind: "text",
          key: "asset",
          x: 12,
          y: 38,
          width: 168,
          fontSize: 20,
          fontWeight: "bold",
          align: "center",
          maxLines: 1,
          rotation: 0,
        },
      ],
    })
    const drop = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(drop, "dataTransfer", {
      value: {
        types: ["Files"],
        files: [
          new File([packageBody], "one.json", { type: "application/json" }),
          new File([packageBody], "two.json", { type: "application/json" }),
          new File(["# 备注"], "note.md", { type: "text/markdown" }),
        ],
      },
    })
    await act(async () => {
      dropTarget.dispatchEvent(drop)
      await flush(16)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("一次只能处理一个文件路由交接")
      expect(document.body.textContent).toContain("note.md")
    })
    const textarea = document.querySelector("textarea") as HTMLTextAreaElement
    await typeInto(textarea, "请整理附件")
    await click(findButton("发送"))
    await waitFor(() => {
      expect(client.calls.some((call) => call.method === "submitMessage")).toBe(true)
    })
    const submit = client.calls.find((call) => call.method === "submitMessage")
    const input = submit?.args[1] as { content: string }
    expect(input.content).toContain("请整理附件")
    expect(input.content).not.toContain("一次只能处理一个文件路由交接")
  })

  it("selects a launched conversation missing from the initial list", async () => {
    const client = new FixtureAssistantClient()
    client.conversations = []
    client.snapshots.set(
      "conversation-launched",
      createSnapshot({
        conversationId: "conversation-launched",
        messages: [createAssistantMessage("来自命令面板的新对话")],
      })
    )
    requestAssistantConversationOpen(
      createConversationMeta({ id: "conversation-launched", title: "新对话" })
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
      expect(document.body.textContent).toContain("来自命令面板的新对话")
    })
    expect(client.calls.some((call) => call.method === "createConversation")).toBe(false)
  })
})
