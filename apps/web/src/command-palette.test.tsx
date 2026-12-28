// @vitest-environment jsdom

import React, { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { AssistantRouteContext } from "./assistant-context-chip.js"
import { FixtureAssistantClient } from "./assistant-fixtures.js"
import { CommandPalette } from "./command-palette.js"
import type { DataDirectoryStatus } from "./data-directory-types.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const routeContext: AssistantRouteContext = {
  route: "/templates",
  templateId: "shipping-compact",
  templateName: "配送标签",
  elementCount: null,
  inventoryScope: null,
}

const dataDirectoryStatus: DataDirectoryStatus = {
  supported: true,
  configured: true,
  directoryName: "TuckmarkData",
  permissionState: "granted",
  health: "healthy",
  manifest: null,
  lastSyncAt: null,
  lastError: null,
  backups: [],
  leaseRole: "writer",
  leaseExpiresAt: null,
  runtimeSummary: {
    exportedAt: "2026-12-28T00:00:00.000Z",
    snapshotUpdatedAt: null,
    templates: 1,
    versions: 1,
    workingCopies: 0,
    materials: 1,
    adjustments: 0,
  },
}

function createController(overrides: Record<string, unknown> = {}) {
  return {
    context: {
      apiBasePath: "/api",
      basePath: "",
      surface: "browser-static",
      mode: "runtime",
    },
    inventoryStoryState: {
      configured: true,
      materials: [
        {
          id: "mat-1",
          fullName: "0603 电阻",
          description: "10k 1%",
          packageName: "0603",
          matrixCode: "R-0603",
          currentQuantity: 120,
          archivedAt: null,
          labelBindings: [],
        },
      ],
      adjustments: [],
    },
    templates: [
      {
        id: "shipping-compact",
        name: "配送标签",
        description: "收件人与地址",
        width: 100,
        height: 60,
        fields: [{ key: "recipient", label: "收件人", required: true }],
      },
    ],
    userTemplates: [],
    recentActivity: {
      templates: [
        {
          id: "shipping-compact",
          name: "配送标签",
          description: "收件人与地址",
          usedAt: "2026-12-28T00:00:00.000Z",
        },
      ],
      prints: [],
    },
    serviceApiPathState: "disabled",
    browserDirectPathState: "available",
    serviceApiUsable: false,
    hasServerPrinterFlow: false,
    browserDirectAvailable: true,
    selectedPrinter: null,
    browserPrinter: { deviceId: "printer-1", name: "Studio P2" },
    preview: null,
    dataDirectoryStatus,
    refreshDataDirectoryStatus: vi.fn().mockResolvedValue(dataDirectoryStatus),
    refreshSetup: vi.fn().mockResolvedValue({ printers: [], selectedPrinter: null }),
    probeSelectedPrinter: vi.fn().mockResolvedValue(null),
    getLastOperationError: () => null,
    printCurrentPreview: vi.fn().mockResolvedValue({
      ok: true,
      simulated: false,
      message: "已发送打印任务。",
    }),
    ...overrides,
  }
}

let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  window.setTimeout(resolve, ms)
  return promise
}

function requestIdOfCall(call: { args: unknown[] } | undefined): string {
  const input = call?.args[0]
  if (typeof input === "object" && input !== null && "requestId" in input) {
    const requestId = input.requestId
    if (typeof requestId === "string") {
      return requestId
    }
  }
  throw new Error("Launch call is missing a requestId")
}

async function renderPalette(
  controller: ReturnType<typeof createController>,
  client: FixtureAssistantClient,
  initialOpen = true
): Promise<void> {
  document.body.innerHTML = '<div id="root"></div>'
  const rootElement = document.getElementById("root")
  if (!rootElement) {
    throw new Error("Missing root element")
  }
  const navigate = vi.fn()
  const openDeviceDrawer = vi.fn()
  const openAssistant = vi.fn()
  function Harness() {
    const [open, setOpen] = React.useState(initialOpen)
    return (
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        controller={controller as never}
        routeContext={routeContext}
        currentPathname="/templates"
        client={client}
        onNavigate={navigate}
        onOpenDeviceDrawer={openDeviceDrawer}
        onOpenAssistant={openAssistant}
      />
    )
  }
  await act(async () => {
    mountedRoot = ReactDOM.createRoot(rootElement)
    mountedRoot.render(<Harness />)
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
        await delay(10)
        await flush(2)
      })
    }
  }
}

async function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set
  if (!setter) {
    throw new Error("Missing value setter")
  }
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    await flush()
  })
}

async function keyDown(
  element: Element,
  key: string,
  options: KeyboardEventInit = {}
): Promise<void> {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })
    )
    await flush()
  })
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    ;(element as HTMLElement).click()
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
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    })
  }
  if (typeof HTMLElement.prototype.scrollIntoView !== "function") {
    HTMLElement.prototype.scrollIntoView = () => undefined
  }
})

afterEach(async () => {
  await act(async () => {
    mountedRoot?.unmount()
  })
  mountedRoot = null
  document.body.innerHTML = ""
})

describe("CommandPalette", () => {
  it("enters AI mode on an empty query without creating a conversation", async () => {
    const client = new FixtureAssistantClient()
    await renderPalette(createController(), client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await keyDown(input, "Enter")
    await waitFor(() => {
      expect(document.querySelector('textarea[aria-label="向助手提问"]')).not.toBeNull()
    })
    expect(client.calls.some((call) => call.method === "launchConversation")).toBe(false)
  })

  it("preserves text across Tab mode switch and reuses request id on retry", async () => {
    const client = new FixtureAssistantClient()
    client.submitError = new Error("temporary failure")
    await renderPalette(createController(), client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await typeInto(input, "帮我整理这个标签")
    await keyDown(input, "Tab")
    await waitFor(() => {
      expect(document.querySelector('textarea[aria-label="向助手提问"]')).not.toBeNull()
    })
    const textarea = document.querySelector(
      'textarea[aria-label="向助手提问"]'
    ) as HTMLTextAreaElement
    expect(textarea.value).toBe("帮我整理这个标签")
    await keyDown(textarea, "Enter", { metaKey: true })
    await waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("启动失败")
    })
    const launches = () => client.calls.filter((call) => call.method === "launchConversation")
    expect(launches()).toHaveLength(1)
    const firstRequestId = requestIdOfCall(launches()[0])
    const retry = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "重试"
    )
    if (!retry) {
      throw new Error("Missing retry button")
    }
    await click(retry)
    await waitFor(() => {
      expect(launches().length).toBeGreaterThanOrEqual(2)
    })
    const secondRequestId = requestIdOfCall(launches()[1])
    expect(secondRequestId).toBe(firstRequestId)
  })

  it("hides print without a preview and confirms print with a preview", async () => {
    const controller = createController()
    const client = new FixtureAssistantClient()
    await renderPalette(controller, client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await typeInto(input, "当前预览")
    await waitFor(() => {
      expect(document.querySelector('[role="listbox"]')).not.toBeNull()
    })
    expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain("打印当前预览")
  })

  it("runs print confirmation when a preview exists", async () => {
    const controller = createController({
      preview: {
        artifact: {
          id: "artifact-1",
          name: "配送标签",
          width: 100,
          height: 60,
        },
      },
    })
    const client = new FixtureAssistantClient()
    await renderPalette(controller, client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await typeInto(input, "当前预览")
    await waitFor(() => {
      expect(document.querySelector('[role="listbox"]')?.textContent).toContain("打印当前预览")
    })
    const printOption = Array.from(document.querySelectorAll('[role="option"]')).find((option) =>
      option.textContent?.includes("打印当前预览")
    )
    if (!printOption) {
      throw new Error("Missing print option")
    }
    await click(printOption)
    const detailButton = Array.from(
      document.querySelectorAll('[aria-label="选中项详情"] button')
    ).find((button) => button.textContent?.trim() === "打印当前预览…")
    if (!detailButton) {
      throw new Error("Missing print detail button")
    }
    await click(detailButton)
    await waitFor(() => {
      expect(document.body.textContent).toContain("确认打印当前预览")
    })
    const confirm = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "确认打印"
    )
    if (!confirm) {
      throw new Error("Missing print confirm button")
    }
    await click(confirm)
    await waitFor(() => {
      expect(controller.printCurrentPreview).toHaveBeenCalledTimes(1)
      expect(document.body.textContent).toContain("已发送打印任务")
    })
  })

  it("opens from Cmd/Ctrl+K and shows file-level attachment errors in AI mode", async () => {
    const controller = createController()
    const client = new FixtureAssistantClient()
    await renderPalette(controller, client, false)
    await waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true })
      )
      await flush()
    })
    await waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await keyDown(input, "Tab")
    await waitFor(() => {
      expect(document.querySelector('textarea[aria-label="向助手提问"]')).not.toBeNull()
    })
    const fileInput = document.querySelector(
      'input[type="file"][accept*=".md"]'
    ) as HTMLInputElement
    if (!fileInput) {
      throw new Error("Missing attachment input")
    }
    const badFile = new File(["<p>bad</p>"], "page.html", { type: "text/html" })
    Object.defineProperty(fileInput, "files", { configurable: true, value: [badFile] })
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }))
      await flush(12)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("page.html")
    })
  })
})
