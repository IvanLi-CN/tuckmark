// @vitest-environment jsdom

import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"

import { AssistantDemoInspector } from "./assistant-demo-inspector.js"
import { ASSISTANT_DEMO_PRESETS } from "./assistant-demo-presets.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 12): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

async function renderInspector(initialPresetId: string): Promise<void> {
  document.body.innerHTML = '<div id="root"></div>'
  const rootElement = document.getElementById("root")
  if (!rootElement) {
    throw new Error("Missing root element")
  }
  await act(async () => {
    mountedRoot = ReactDOM.createRoot(rootElement)
    mountedRoot.render(<AssistantDemoInspector initialPresetId={initialPresetId} />)
    await flush()
  })
}

async function waitFor(assertion: () => void, timeoutMs = 3_000): Promise<void> {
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
        await flush(3)
      })
    }
  }
}

function activePresetId(): string | null {
  return (
    document.querySelector('[data-demo-preset-active="true"]')?.getAttribute("data-demo-preset") ??
    null
  )
}

afterEach(async () => {
  await act(async () => {
    mountedRoot?.unmount()
    mountedRoot = null
  })
  document.body.innerHTML = ""
})

describe("AssistantDemoInspector", () => {
  it("lists every presets and marks the requested one active", async () => {
    await renderInspector("approval")
    expect(document.querySelectorAll("[data-demo-preset]")).toHaveLength(
      ASSISTANT_DEMO_PRESETS.length
    )
    await waitFor(() => {
      expect(activePresetId()).toBe("approval")
    })
  })

  it("renders the pending approval scenario with its preview and actions", async () => {
    await renderInspector("approval")
    await waitFor(() => {
      expect(document.body.textContent).toContain("保存模板候选")
    })
    expect(document.body.textContent).toContain("等待确认")
    expect(document.body.textContent).toContain("批准并保存")
    expect(document.querySelector('[data-assistant-approval-preview="ready"]')).not.toBeNull()
    expect(activePresetId()).toBe("approval")
  })

  it("renders the provider failure scenario with a readable error", async () => {
    await renderInspector("provider-error")
    await waitFor(() => {
      expect(document.body.textContent).toContain("The model server refused the request")
    })
    expect(activePresetId()).toBe("provider-error")
  })

  it("renders the unconfigured scenario with a disabled composer", async () => {
    await renderInspector("unconfigured")
    await waitFor(() => {
      expect(document.body.textContent).toContain("尚未配置 AI 服务")
    })
    const textarea = document.querySelector("textarea")
    expect((textarea as HTMLTextAreaElement).disabled).toBe(true)
  })

  it("renders the streaming scenario in the running state", async () => {
    await renderInspector("streaming")
    await waitFor(() => {
      expect(document.body.textContent).toContain("生成中")
    })
    expect(document.body.textContent).toContain("停止")
  })

  it("marks an aborted reply so it cannot pass as a finished answer", async () => {
    await renderInspector("interrupted")
    await waitFor(() => {
      expect(document.body.textContent).toContain("已中断")
    })
    expect(document.body.textContent).toContain("未生成完整回复")
  })

  it("switching preset swaps the rendered scenario", async () => {
    await renderInspector("ready")
    await waitFor(() => {
      expect(activePresetId()).toBe("ready")
    })
    const target = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("切换到该场景")
    )
    expect(target).toBeDefined()

    const unconfiguredCard = document.querySelector('[data-demo-preset="unconfigured"]')
    const button = Array.from(unconfiguredCard?.querySelectorAll("button") ?? []).find((entry) =>
      entry.textContent?.includes("切换到该场景")
    )
    expect(button).toBeDefined()
    await act(async () => {
      ;(button as HTMLButtonElement).click()
      await flush()
    })
    await waitFor(() => {
      expect(activePresetId()).toBe("unconfigured")
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("尚未配置 AI 服务")
    })
  })

  it("starts a switched-to preset on its own tab", async () => {
    // The batch preset is the only one that opens the 批量 tab, and the panel
    // body keeps that mode locally: without a fresh instance the next preset
    // would render on the tab the previous scenario left behind.
    await renderInspector("batch")
    await waitFor(() => {
      expect(activePresetId()).toBe("batch")
    })
    expect(document.querySelector('[role="log"]')).toBeNull()
    const readyCard = document.querySelector('[data-demo-preset="ready"]')
    const button = Array.from(readyCard?.querySelectorAll("button") ?? []).find((entry) =>
      entry.textContent?.includes("切换到该场景")
    )
    expect(button).toBeDefined()
    await act(async () => {
      ;(button as HTMLButtonElement).click()
      await flush()
    })
    await waitFor(() => {
      expect(activePresetId()).toBe("ready")
      expect(document.querySelector('[role="log"]')).not.toBeNull()
    })
  })
})
