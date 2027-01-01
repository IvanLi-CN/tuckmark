// @vitest-environment jsdom

import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const inventoryStoreMocks = vi.hoisted(() => ({
  activateInventoryDemandById: vi.fn(),
  adjustInventoryDemandReservation: vi.fn(),
  applyInventoryMaterialAdjustment: vi.fn(),
  archiveInventoryMaterial: vi.fn(),
  cancelInventoryDemandById: vi.fn(),
  completeInventoryDemandById: vi.fn(),
  deleteInventoryMaterial: vi.fn(),
  deleteInventoryDemand: vi.fn(),
  getInventoryDataDirectoryReady: vi.fn(),
  listInventoryAdjustments: vi.fn(),
  listInventoryDemands: vi.fn(),
  listInventoryMaterials: vi.fn(),
  restoreInventoryMaterial: vi.fn(),
  saveInventoryDemandDraft: vi.fn(),
  saveInventoryMaterial: vi.fn(),
}))

const navigationMocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
}))

const workbenchAppMocks = vi.hoisted(() => ({
  createTemplatePrintSource: vi.fn((template: unknown, row: unknown) => ({ template, row })),
  createUserTemplatePrintSource: vi.fn(),
}))

vi.mock("./inventory-data-store.js", () => inventoryStoreMocks)

vi.mock("./workbench-app.js", () => ({
  EmptyMini: ({ text }: { text: string }) => <div>{text}</div>,
  PaneHeader: ({ title }: { title: string }) => <div>{title}</div>,
  PreviewCard: ({ emptyText }: { emptyText: string }) => (
    <div>
      <div>打印预览</div>
      <div>{emptyText}</div>
    </div>
  ),
  createTemplatePrintSource: workbenchAppMocks.createTemplatePrintSource,
  createUserTemplatePrintSource: workbenchAppMocks.createUserTemplatePrintSource,
}))

vi.mock("./user-template-store.js", () => ({
  loadWorkingCopy: vi.fn().mockResolvedValue(null),
  readUserTemplateHistory: vi.fn().mockResolvedValue(null),
}))

vi.mock("./workbench-navigation.js", () => ({
  useWorkbenchNavigate: () => vi.fn(),
  useWorkbenchSearchParams: () => navigationMocks.searchParams,
}))

import WorkbenchInventoryRoute from "./workbench-inventory-route.js"

let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 2): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

async function renderNode(node: React.ReactNode) {
  document.body.innerHTML = '<div id="root"></div>'
  const rootElement = document.getElementById("root")
  if (!rootElement) {
    throw new Error("Missing root element")
  }
  await act(async () => {
    mountedRoot = ReactDOM.createRoot(rootElement)
    mountedRoot.render(node)
    await flush(6)
  })
}

async function rerenderNode(node: React.ReactNode) {
  if (!mountedRoot) {
    throw new Error("Missing mounted root")
  }
  await act(async () => {
    mountedRoot?.render(node)
    await flush(6)
  })
}

function createInventoryRouteNode(controller: Record<string, unknown>, path = "/inventory") {
  const materialId = path.startsWith("/inventory/")
    ? decodeURIComponent(path.slice("/inventory/".length))
    : undefined
  return <WorkbenchInventoryRoute controller={controller as never} materialId={materialId} />
}

function createController(overrides: Record<string, unknown> = {}) {
  return {
    chooseDataDirectory: vi.fn(),
    inventoryStoryState: null,
    printSourceDirect: vi.fn(),
    renderOptions: {
      paperType: "continuous",
      printWidthDots: 384,
      threshold: 128,
      xOffsetDots: 0,
    },
    startupSyncReady: true,
    templates: [],
    userTemplates: [],
    ...overrides,
  }
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  navigationMocks.searchParams = new URLSearchParams()
  inventoryStoreMocks.listInventoryDemands.mockResolvedValue([])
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
  vi.clearAllMocks()
})

describe("WorkbenchInventoryRoute", () => {
  it("waits for startup readiness before scanning the inventory directory", async () => {
    const controller = createController({ startupSyncReady: false })

    await renderNode(createInventoryRouteNode(controller))

    expect(inventoryStoreMocks.listInventoryMaterials).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("正在初始化库存工作台")
  })

  it("loads materials first and then loads adjustments after startup is ready", async () => {
    inventoryStoreMocks.listInventoryMaterials.mockResolvedValue([
      {
        id: "inventory-material-1",
        fullName: "TPS62933DRLR",
        baseName: "TPS62933",
        variantName: "DRLR",
        packageName: "SOT-583",
        description: "同步降压 28V",
        matrixCode: "P2-Y404125469",
        packagingRemark: "编带一盘 3000pcs",
        currentQuantity: 128,
        createdAt: "2026-07-20T09:00:00.000Z",
        updatedAt: "2026-07-20T10:30:00.000Z",
        archivedAt: null,
        labelBindings: [],
      },
    ])
    inventoryStoreMocks.listInventoryAdjustments.mockResolvedValue([
      {
        id: "inventory-adjustment-1",
        materialId: "inventory-material-1",
        kind: "in",
        quantityDelta: 4,
        targetQuantity: null,
        quantityAfter: 128,
        note: "补货",
        actor: "web",
        createdAt: "2026-07-20T10:32:00.000Z",
      },
    ])

    const controller = createController({ startupSyncReady: false })
    await renderNode(createInventoryRouteNode(controller, "/inventory/inventory-material-1"))

    await rerenderNode(
      createInventoryRouteNode(
        createController({ startupSyncReady: true }),
        "/inventory/inventory-material-1"
      )
    )

    expect(inventoryStoreMocks.listInventoryMaterials).toHaveBeenCalledTimes(1)
    expect(inventoryStoreMocks.listInventoryAdjustments).toHaveBeenCalledWith(
      "inventory-material-1"
    )
    expect(document.body.textContent).toContain("TPS62933DRLR")
  })

  it("refreshes adjustment history after an inventory revision event", async () => {
    const material = {
      id: "inventory-material-1",
      fullName: "TPS62933DRLR",
      description: "同步降压 28V",
      packagingRemark: "编带一盘 3000pcs",
      currentQuantity: 128,
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T10:30:00.000Z",
      archivedAt: null,
      labelBindings: [],
    }
    inventoryStoreMocks.listInventoryMaterials.mockResolvedValue([material])
    inventoryStoreMocks.listInventoryAdjustments.mockResolvedValue([])

    await renderNode(
      createInventoryRouteNode(
        createController({ context: { surface: "server-http" } }),
        "/inventory/inventory-material-1"
      )
    )

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("tuckmark:devd-data-revision", {
          detail: { domains: ["inventory"] },
        })
      )
      await flush(6)
    })

    expect(inventoryStoreMocks.listInventoryMaterials).toHaveBeenCalledTimes(2)
    expect(inventoryStoreMocks.listInventoryAdjustments).toHaveBeenCalledTimes(2)
  })

  it("keeps the inventory page free of data-directory setup prompts", async () => {
    inventoryStoreMocks.listInventoryMaterials.mockResolvedValue([])

    await renderNode(createInventoryRouteNode(createController({ startupSyncReady: true })))

    expect(document.body.textContent).toContain("还没有库存物料。")
    expect(document.body.textContent).not.toContain("配置数据目录")
    expect(document.body.textContent).not.toContain("本地数据目录未就绪")
  })

  it("renders the material detail page when opened with a material route", async () => {
    inventoryStoreMocks.listInventoryMaterials.mockResolvedValue([
      {
        id: "inventory-material-1",
        fullName: "TPS62933DRLR",
        baseName: "TPS62933",
        variantName: "DRLR",
        packageName: "SOT-583",
        description: "同步降压 28V",
        matrixCode: "P2-Y404125469",
        packagingRemark: "编带一盘 3000pcs",
        currentQuantity: 128,
        createdAt: "2026-07-20T09:00:00.000Z",
        updatedAt: "2026-07-20T10:30:00.000Z",
        archivedAt: null,
        labelBindings: [],
      },
    ])
    inventoryStoreMocks.listInventoryAdjustments.mockResolvedValue([])

    await renderNode(
      createInventoryRouteNode(
        createController({ startupSyncReady: true }),
        "/inventory/inventory-material-1"
      )
    )

    expect(document.body.textContent).toContain("返回列表")
    expect(document.body.textContent).toContain("库存详情")
    expect(document.body.textContent).toContain("物料信息")
    expect(document.body.textContent).toContain("标签模板关联")
    expect(document.body.textContent).toContain("库存调整")
    expect(document.body.textContent).toContain("手动打印标签")
    expect(document.body.textContent).toContain("打印预览")
    expect(document.body.textContent).toContain("先打印当前标签后查看预览。")
  })

  it("rejects fractional inventory adjustment input instead of truncating it", async () => {
    const material = {
      id: "inventory-material-1",
      fullName: "TPS62933DRLR",
      description: "同步降压 28V",
      packagingRemark: "编带",
      currentQuantity: 12,
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T10:30:00.000Z",
      archivedAt: null,
      labelBindings: [],
    }
    await renderNode(
      createInventoryRouteNode(
        createController({ inventoryStoryState: { materials: [material], adjustments: [] } }),
        "/inventory/inventory-material-1"
      )
    )

    const quantityInput = document.querySelector<HTMLInputElement>("#inventory-adjustment-value")
    const submitButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("提交库存调整")
    )
    if (!quantityInput || !submitButton) {
      throw new Error("Missing inventory adjustment controls")
    }
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    setValue?.call(quantityInput, "1.5")
    await act(async () => {
      quantityInput.dispatchEvent(new Event("input", { bubbles: true }))
      await flush()
    })
    await act(async () => {
      submitButton.click()
      await flush()
    })

    expect(inventoryStoreMocks.applyInventoryMaterialAdjustment).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("调整数量必须是正整数。")
  })

  it("submits the requested manual label copy count to the print controller", async () => {
    const material = {
      id: "inventory-material-1",
      fullName: "TPS62933DRLR",
      description: "同步降压 28V",
      packagingRemark: "编带",
      currentQuantity: 12,
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T10:30:00.000Z",
      archivedAt: null,
      labelBindings: [
        {
          id: "binding-1",
          templateSource: "system" as const,
          templateId: "cable-tag",
          templateName: "Cable Tag",
          printQuantity: 3,
          fieldOverrides: {},
          createdAt: "2026-07-20T09:00:00.000Z",
          updatedAt: "2026-07-20T10:30:00.000Z",
        },
      ],
    }
    const controller = createController({
      inventoryStoryState: { materials: [material], adjustments: [] },
      templates: [
        {
          id: "cable-tag",
          name: "Cable Tag",
          description: "",
          fields: [],
        },
      ],
    })

    await renderNode(createInventoryRouteNode(controller, "/inventory/inventory-material-1"))

    const printButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("打印当前标签")
    )
    if (!printButton) {
      throw new Error("Missing inventory print button")
    }
    await act(async () => {
      printButton.click()
      await flush()
    })

    expect(controller.printSourceDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        row: expect.objectContaining({
          values: expect.objectContaining({ quantity: "12", currentQuantity: "12" }),
        }),
      }),
      3
    )
  })

  it("lists demands and consumes a demand line through the active detail view", async () => {
    const material = {
      id: "inventory-material-1",
      fullName: "TPS62933DRLR",
      packageName: "SOT-583",
      description: "同步降压 28V",
      deviceDetails: "",
      packagingRemark: "",
      currentQuantity: 10,
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T10:30:00.000Z",
      archivedAt: null,
      labelBindings: [],
    }
    const demand = {
      id: "demand-1",
      name: "控制板打样",
      source: "board.net",
      buildQuantity: 1,
      status: "active" as const,
      lines: [
        {
          id: "demand-line-1",
          demandId: "demand-1",
          materialId: material.id,
          fullName: material.fullName,
          packageName: material.packageName,
          description: "",
          deviceDetails: "",
          baseQuantity: 5,
          quantityOverridden: false,
          requiredQuantity: 5,
          fulfilledQuantity: 0,
          activeReservedQuantity: 5,
          releasedQuantity: 0,
          createdAt: "2026-07-20T09:00:00.000Z",
          updatedAt: "2026-07-20T09:00:00.000Z",
        },
      ],
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T09:00:00.000Z",
    }
    const controller = createController({
      inventoryStoryState: { materials: [material], adjustments: [], demands: [demand] },
    })

    await renderNode(createInventoryRouteNode(controller, "/inventory/demands"))
    expect(document.body.textContent).toContain("需求列表")
    expect(document.body.textContent).toContain("控制板打样")
    const listTable = document.querySelector(".tm-demand-table")
    expect(listTable).not.toBeNull()
    expect(listTable?.textContent).toContain("需求行")
    expect(listTable?.textContent).toContain("缺料")
    expect(listTable?.textContent).toContain("进行中")

    inventoryStoreMocks.applyInventoryMaterialAdjustment.mockResolvedValue({
      material: { ...material, currentQuantity: 9 },
      adjustment: { id: "adj-1" },
      demand: {
        ...demand,
        lines: [{ ...demand.lines[0], fulfilledQuantity: 1, activeReservedQuantity: 4 }],
      },
    })
    await rerenderNode(createInventoryRouteNode(controller, "/inventory/demands/demand-1"))
    const lineRow = Array.from(document.querySelectorAll(".tm-demand-table--lines tbody tr")).find(
      (row) => row.textContent?.includes("TPS62933DRLR")
    )
    expect(lineRow).not.toBeNull()
    expect(lineRow?.querySelector('[data-label="需求"]')?.textContent).toBe("5")
    expect(lineRow?.querySelector('[data-label="有效预留"]')?.textContent).toBe("5")

    const consumeButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("关联出库")
    )
    if (!consumeButton) {
      throw new Error("Missing demand consume button")
    }
    await act(async () => {
      consumeButton.click()
      await flush()
    })
    expect(inventoryStoreMocks.applyInventoryMaterialAdjustment).toHaveBeenCalledWith(
      expect.objectContaining({
        materialId: material.id,
        input: expect.objectContaining({
          kind: "out",
          quantity: 1,
          demandId: demand.id,
          demandLineId: demand.lines[0]?.id,
        }),
      })
    )
  })

  it("initializes the archived filter from the URL", async () => {
    navigationMocks.searchParams = new URLSearchParams("archived=1")
    inventoryStoreMocks.listInventoryMaterials.mockResolvedValue([])
    const controller = createController({ startupSyncReady: true })

    await renderNode(createInventoryRouteNode(controller, "/inventory"))
    await act(async () => {
      await flush(8)
    })

    expect(inventoryStoreMocks.listInventoryMaterials).toHaveBeenCalledWith("", {
      includeArchived: true,
    })
    expect(document.body.textContent).toContain("隐藏已归档")
  })
})
