// @vitest-environment jsdom

import type { InventoryDemand, InventoryDemandLine, InventoryMaterial } from "@tuckmark/inventory"
import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

const inventoryStoreMocks = vi.hoisted(() => ({
  activateInventoryDemandById: vi.fn(),
  adjustInventoryDemandReservation: vi.fn(),
  applyInventoryMaterialAdjustment: vi.fn(),
  cancelInventoryDemandById: vi.fn(),
  completeInventoryDemandById: vi.fn(),
  deleteInventoryDemand: vi.fn(),
  listInventoryDemands: vi.fn(),
  listInventoryMaterials: vi.fn(),
  saveInventoryDemandDraft: vi.fn(),
}))

vi.mock("./inventory-data-store.js", () => inventoryStoreMocks)

vi.mock("./workbench-navigation.js", () => ({
  useWorkbenchNavigate: () => vi.fn(),
}))

import WorkbenchInventoryDemands from "./workbench-inventory-demands.js"

let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 2): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

function createFixtures(): {
  material: InventoryMaterial
  line: InventoryDemandLine
  demand: InventoryDemand
} {
  const material: InventoryMaterial = {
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
  const line: InventoryDemandLine = {
    id: "demand-line-1",
    demandId: "demand-1",
    materialId: material.id,
    fullName: material.fullName,
    packageName: material.packageName,
    description: "",
    deviceDetails: "",
    baseQuantity: 5,
    quantityOverridden: false,
    requiredQuantity: 10,
    fulfilledQuantity: 0,
    activeReservedQuantity: 5,
    releasedQuantity: 0,
    createdAt: "2026-07-20T09:00:00.000Z",
    updatedAt: "2026-07-20T09:00:00.000Z",
  }
  const demand: InventoryDemand = {
    id: "demand-1",
    name: "控制板打样",
    source: "board.net",
    buildQuantity: 1,
    status: "active",
    lines: [line],
    createdAt: "2026-07-20T09:00:00.000Z",
    updatedAt: "2026-07-20T09:00:00.000Z",
  }
  return { material, line, demand }
}

async function renderDemand(
  demand: InventoryDemand,
  material: InventoryMaterial,
  additionalMaterials: InventoryMaterial[] = []
) {
  document.body.innerHTML = '<div id="root"></div>'
  const rootElement = document.getElementById("root")
  if (!rootElement) {
    throw new Error("Missing root element")
  }
  await act(async () => {
    mountedRoot = ReactDOM.createRoot(rootElement)
    mountedRoot.render(
      <WorkbenchInventoryDemands
        controller={
          {
            inventoryStoryState: {
              materials: [material, ...additionalMaterials],
              adjustments: [],
              demands: [demand],
            },
          } as never
        }
        demandId={demand.id}
      />
    )
    await flush(6)
  })
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  setValue?.call(input, value)
}

function findButton(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll("button")).find((entry) =>
    entry.textContent?.includes(label)
  )
  if (!button) {
    throw new Error(`Missing button: ${label}`)
  }
  return button
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

describe("WorkbenchInventoryDemands", () => {
  it("resets the line quantity input after a successful linked outbound", async () => {
    const { demand, material, line } = createFixtures()
    inventoryStoreMocks.applyInventoryMaterialAdjustment.mockResolvedValue({
      material: { ...material, currentQuantity: 9 },
      adjustment: { id: "adjustment-1" },
      demand: {
        ...demand,
        lines: [{ ...line, fulfilledQuantity: 1, activeReservedQuantity: 4 }],
      },
    })

    await renderDemand(demand, material)
    const input = document.querySelector<HTMLInputElement>(`#demand-line-value-${line.id}`)
    if (!input) {
      throw new Error("Missing demand line quantity input")
    }
    expect(input.value).toBe("1")

    await act(async () => {
      setInputValue(input, "3")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await flush()
    })
    expect(input.value).toBe("3")

    await act(async () => {
      findButton("关联出库").click()
      await flush()
    })

    expect(inventoryStoreMocks.applyInventoryMaterialAdjustment).toHaveBeenCalledWith(
      expect.objectContaining({
        materialId: material.id,
        input: expect.objectContaining({
          kind: "out",
          quantity: 3,
          demandId: demand.id,
          demandLineId: line.id,
        }),
      })
    )
    expect(document.querySelector<HTMLInputElement>(`#demand-line-value-${line.id}`)?.value).toBe(
      "1"
    )
  })

  it("resets the line quantity input after a successful reservation adjustment", async () => {
    const { demand, material, line } = createFixtures()
    inventoryStoreMocks.adjustInventoryDemandReservation.mockResolvedValue({
      ...demand,
      lines: [{ ...line, activeReservedQuantity: 7 }],
    })

    await renderDemand(demand, material)
    const input = document.querySelector<HTMLInputElement>(`#demand-line-value-${line.id}`)
    if (!input) {
      throw new Error("Missing demand line quantity input")
    }

    await act(async () => {
      setInputValue(input, "2")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await flush()
    })
    expect(input.value).toBe("2")

    await act(async () => {
      findButton("增加预留").click()
      await flush()
    })

    expect(inventoryStoreMocks.adjustInventoryDemandReservation).toHaveBeenCalledWith(
      expect.objectContaining({
        demandId: demand.id,
        lineId: line.id,
        delta: 2,
        actor: "web",
      })
    )
    expect(document.querySelector<HTMLInputElement>(`#demand-line-value-${line.id}`)?.value).toBe(
      "1"
    )
  })

  it("clears an edited package name with an explicit empty string and keeps untouched metadata", async () => {
    const { demand, material, line } = createFixtures()
    const demandWithMetadata: InventoryDemand = {
      ...demand,
      lines: [
        {
          ...line,
          packageName: "SOT-583",
          description: "同步降压",
          deviceDetails: "- 输入 28V",
        },
      ],
    }
    inventoryStoreMocks.saveInventoryDemandDraft.mockResolvedValue({
      ...demandWithMetadata,
      lines: [
        {
          ...line,
          packageName: undefined,
          description: "同步降压",
          deviceDetails: "- 输入 28V",
        },
      ],
    })

    await renderDemand(demandWithMetadata, material)
    await act(async () => {
      findButton("编辑需求").click()
      await flush()
    })
    const packageInput = document.querySelector<HTMLInputElement>("#demand-line-package-0")
    if (!packageInput) {
      throw new Error("Missing demand line package input")
    }
    expect(packageInput.value).toBe("SOT-583")

    await act(async () => {
      setInputValue(packageInput, "")
      packageInput.dispatchEvent(new Event("input", { bubbles: true }))
      await flush()
    })
    await act(async () => {
      findButton("保存修改").click()
      await flush(6)
    })

    expect(inventoryStoreMocks.saveInventoryDemandDraft).toHaveBeenCalledTimes(1)
    const saved = inventoryStoreMocks.saveInventoryDemandDraft.mock.calls[0]?.[0] as {
      lines: Array<Record<string, unknown>>
    }
    expect(saved.lines[0]).toMatchObject({
      packageName: "",
      description: "同步降压",
      deviceDetails: "- 输入 28V",
    })
  })

  it("omits untouched package name metadata when saving a demand line", async () => {
    const { demand, material, line } = createFixtures()
    const demandWithoutPackage: InventoryDemand = {
      ...demand,
      lines: [{ ...line, packageName: undefined }],
    }
    inventoryStoreMocks.saveInventoryDemandDraft.mockResolvedValue(demandWithoutPackage)

    await renderDemand(demandWithoutPackage, material)
    await act(async () => {
      findButton("编辑需求").click()
      await flush()
    })
    await act(async () => {
      findButton("保存修改").click()
      await flush(6)
    })

    expect(inventoryStoreMocks.saveInventoryDemandDraft).toHaveBeenCalledTimes(1)
    const saved = inventoryStoreMocks.saveInventoryDemandDraft.mock.calls[0]?.[0] as {
      lines: Array<Record<string, unknown>>
    }
    expect(saved.lines[0]).not.toHaveProperty("packageName")
  })

  it("disables archived materials in the draft line selector while keeping a selected archived material visible", async () => {
    const { demand, material, line } = createFixtures()
    const archivedMaterial: InventoryMaterial = {
      ...material,
      id: "inventory-material-archived",
      fullName: "ARCHIVED-PART",
      archivedAt: "2026-07-21T00:00:00.000Z",
    }
    const draftDemand: InventoryDemand = {
      ...demand,
      status: "draft",
      lines: [
        { ...line, activeReservedQuantity: 0 },
        {
          ...line,
          id: "demand-line-2",
          materialId: archivedMaterial.id,
          fullName: archivedMaterial.fullName,
          packageName: archivedMaterial.packageName,
          activeReservedQuantity: 0,
        },
      ],
    }

    await renderDemand(draftDemand, material, [archivedMaterial])

    const activeSelect = document.querySelector<HTMLSelectElement>("#demand-line-material-0")
    const archivedSelect = document.querySelector<HTMLSelectElement>("#demand-line-material-1")
    if (!activeSelect || !archivedSelect) {
      throw new Error("Missing demand line material selectors")
    }
    const activeOption = activeSelect.querySelector<HTMLOptionElement>(
      `option[value="${material.id}"]`
    )
    const archivedOption = activeSelect.querySelector<HTMLOptionElement>(
      `option[value="${archivedMaterial.id}"]`
    )
    if (!activeOption || !archivedOption) {
      throw new Error("Missing demand line material options")
    }
    expect(activeOption.disabled).toBe(false)
    expect(archivedOption.disabled).toBe(true)
    expect(archivedOption.textContent).toContain("（已归档）")

    expect(archivedSelect.value).toBe(archivedMaterial.id)
    const selectedArchivedOption = archivedSelect.querySelector<HTMLOptionElement>(
      `option[value="${archivedMaterial.id}"]`
    )
    expect(selectedArchivedOption).not.toBeNull()
    expect(selectedArchivedOption?.disabled).toBe(true)
    expect(selectedArchivedOption?.textContent).toContain("（已归档）")
  })
})
