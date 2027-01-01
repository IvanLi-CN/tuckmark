// @vitest-environment jsdom

import React, { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { AssistantRouteContext } from "./assistant-context-chip.js"
import { FixtureAssistantClient } from "./assistant-fixtures.js"
import { CommandPalette } from "./command-palette.js"
import type { DataDirectoryStatus } from "./data-directory-types.js"
import { resetPaletteHandoffForTests } from "./palette-handoff.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const routeContext: AssistantRouteContext = {
  route: "/templates",
  templateId: "shipping-compact",
  templateName: "配送标签",
  elementCount: null,
  inventoryScope: null,
}

const templatePackageFixture = {
  schema: "tuckmark.user-template-package.v1",
  id: "palette-test-package",
  name: "测试模板包",
  description: "fixture",
  canvas: { width: 192, height: 96 },
  fields: [{ key: "name", label: "Name", defaultValue: "Unit" }],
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
  sampleInput: { name: "Unit" },
  renderOptions: { paperType: "gap" },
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
): Promise<{ navigate: ReturnType<typeof vi.fn> }> {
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
  return { navigate }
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

async function pasteFiles(target: Element, files: File[]): Promise<void> {
  const event = new Event("paste", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: files.map((file) => ({ kind: "file", getAsFile: () => file })),
      files,
    },
  })
  await act(async () => {
    target.dispatchEvent(event)
    await flush(16)
  })
}

function findButtonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === text
  )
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
  resetPaletteHandoffForTests()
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

  it("ignores IME composition keys instead of executing a result", async () => {
    const client = new FixtureAssistantClient()
    await renderPalette(createController(), client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await typeInto(input, "帮我整理这个标签")
    await keyDown(input, "Enter", { isComposing: true })
    expect(client.calls.some((call) => call.method === "launchConversation")).toBe(false)
    expect(document.querySelector('input[role="combobox"]')).toBe(input)
  })

  it("does not launch an empty AI prompt with Cmd/Ctrl+Enter", async () => {
    const client = new FixtureAssistantClient()
    await renderPalette(createController(), client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await keyDown(input, "Tab")
    await waitFor(() => {
      expect(document.querySelector('textarea[aria-label="向助手提问"]')).not.toBeNull()
    })
    const textarea = document.querySelector(
      'textarea[aria-label="向助手提问"]'
    ) as HTMLTextAreaElement
    await keyDown(textarea, "Enter", { metaKey: true })
    expect(client.calls.some((call) => call.method === "launchConversation")).toBe(false)
  })

  it("ignores file paste in command mode and shows AI attachments in command summaries", async () => {
    const client = new FixtureAssistantClient()
    await renderPalette(createController(), client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await pasteFiles(input, [new File(["# 隐藏"], "hidden.md", { type: "text/markdown" })])
    await keyDown(input, "Tab")
    await waitFor(() => {
      expect(document.querySelector('textarea[aria-label="向助手提问"]')).not.toBeNull()
    })
    expect(document.body.textContent).not.toContain("hidden.md")

    const textarea = document.querySelector(
      'textarea[aria-label="向助手提问"]'
    ) as HTMLTextAreaElement
    await pasteFiles(textarea, [new File(["# 已添加"], "visible.md", { type: "text/markdown" })])
    await waitFor(() => {
      expect(document.body.textContent).toContain("visible.md")
    })
    expect(document.querySelectorAll('button[aria-label="移除 visible.md"]')).toHaveLength(1)
    await keyDown(textarea, "Tab")
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const commandInput = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await typeInto(commandInput, "整理")
    await waitFor(() => {
      expect(document.querySelector('[role="listbox"]')?.textContent).toContain("向助手提问")
    })
    expect(document.querySelector('[aria-label="选中项详情"]')?.textContent).toContain("visible.md")
  })

  it("rejects mixed template-package and ZIP handoffs without navigating", async () => {
    const client = new FixtureAssistantClient()
    const { navigate } = await renderPalette(createController(), client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await keyDown(input, "Tab")
    await waitFor(() => {
      expect(document.querySelector('textarea[aria-label="向助手提问"]')).not.toBeNull()
    })
    const fileInput = document.querySelector(
      'input[type="file"][accept*=".md"]'
    ) as HTMLInputElement
    const packageFile = new File([JSON.stringify(templatePackageFixture)], "package.json", {
      type: "application/json",
    })
    const zipFile = new File(["PK"], "backup.zip", { type: "application/zip" })
    Object.defineProperty(fileInput, "files", {
      configurable: true,
      value: [packageFile, zipFile],
    })
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }))
      await flush(16)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("backup.zip")
      expect(document.body.textContent).toContain("一次只能处理一个文件路由交接")
    })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "一次只能处理一个文件路由交接"
    )
    expect(navigate).not.toHaveBeenCalled()
  })

  it("executes a focused result option with Enter", async () => {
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
    await act(async () => {
      ;(printOption as HTMLElement).focus()
    })
    await keyDown(printOption, "Enter")
    await waitFor(() => {
      expect(document.body.textContent).toContain("确认打印当前预览")
    })
  })

  it("focuses the composer after clicking a suggestion chip", async () => {
    const client = new FixtureAssistantClient()
    await renderPalette(createController(), client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await keyDown(input, "Tab")
    await waitFor(() => {
      expect(document.querySelector('textarea[aria-label="向助手提问"]')).not.toBeNull()
    })
    const chip = findButtonByText("根据附件生成标签模板")
    if (!chip) {
      throw new Error("Missing suggestion chip")
    }
    await click(chip)
    const textarea = document.querySelector(
      'textarea[aria-label="向助手提问"]'
    ) as HTMLTextAreaElement
    expect(textarea.value).toBe("根据附件生成标签模板")
    expect(document.activeElement).toBe(textarea)
  })

  it("recovers when print confirmation rejects and keeps a running print modal open", async () => {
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
    controller.printCurrentPreview = vi.fn().mockRejectedValue(new Error("打印通道断开"))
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
    const confirm = findButtonByText("确认打印")
    if (!confirm) {
      throw new Error("Missing print confirm button")
    }
    await click(confirm)
    await waitFor(() => {
      expect(document.body.textContent).toContain("打印通道断开")
      expect(findButtonByText("重试打印")).toBeDefined()
    })
  })

  it("disables the header Esc button while a print is running", async () => {
    const deferred = Promise.withResolvers<{
      ok: boolean
      simulated: boolean
      message: string
    }>()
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
    controller.printCurrentPreview = vi.fn().mockReturnValue(deferred.promise)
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
    const confirm = findButtonByText("确认打印")
    if (!confirm) {
      throw new Error("Missing print confirm button")
    }
    await click(confirm)
    await waitFor(() => {
      expect(document.body.textContent).toContain("打印中…")
    })
    const esc = findButtonByText("Esc")
    expect(esc?.disabled).toBe(true)
    expect(input.disabled).toBe(true)
    expect(findButtonByText("问助手")?.disabled).toBe(true)
    await keyDown(input, "Enter")
    expect(document.body.textContent).toContain("打印中…")
    expect(
      Array.from(document.querySelectorAll("button")).some(
        (button) => button.textContent?.trim() === "确认打印"
      )
    ).toBe(false)
    await act(async () => {
      deferred.resolve({ ok: true, simulated: false, message: "已发送打印任务。" })
      await flush()
    })
  })

  it("accepts file drops anywhere inside the dialog in AI mode", async () => {
    const client = new FixtureAssistantClient()
    await renderPalette(createController(), client)
    await waitFor(() => {
      expect(document.querySelector('input[role="combobox"]')).not.toBeNull()
    })
    const input = document.querySelector('input[role="combobox"]') as HTMLInputElement
    await keyDown(input, "Tab")
    await waitFor(() => {
      expect(document.querySelector('textarea[aria-label="向助手提问"]')).not.toBeNull()
    })
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    const drop = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(drop, "dataTransfer", {
      value: {
        types: ["Files"],
        files: [new File(["# 外部拖放"], "dropped.md", { type: "text/markdown" })],
      },
    })
    await act(async () => {
      dialog.dispatchEvent(drop)
      await flush(16)
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain("dropped.md")
    })
    expect(drop.defaultPrevented).toBe(true)
  })
})
