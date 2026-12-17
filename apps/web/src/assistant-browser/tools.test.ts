import { describe, expect, it, vi } from "vitest"

import type { ApiClient } from "../api-client.js"
import { setApprovalVerdicts } from "./approval-decisions.js"
import { createAssistantTools, WRITE_TOOL_NAMES } from "./tools.js"

const inventoryStore = vi.hoisted(() => ({
  save: vi.fn(async (args: { fullName: string }) => ({
    id: `material-${args.fullName}`,
    fullName: args.fullName,
    currentQuantity: 0,
  })),
  adjust: vi.fn(async (args: { materialId: string; input: { quantity: number } }) => ({
    material: {
      id: args.materialId,
      fullName: "TPS62933DRLR",
      currentQuantity: args.input.quantity,
    },
    adjustment: { id: "adjustment-1" },
  })),
}))

vi.mock("../inventory-data-store.js", () => ({
  saveInventoryMaterial: inventoryStore.save,
  applyInventoryMaterialAdjustment: inventoryStore.adjust,
  listInventoryMaterials: vi.fn(async () => []),
  readInventoryMaterial: vi.fn(async () => null),
}))

/** Every write tool says so in its own description. */
const APPROVAL_MARKER = "Requires user approval"

/** Smallest valid package, so the save guard is what a test exercises. */
const TEMPLATE_PACKAGE = {
  schema: "tuckmark.user-template-package.v1",
  id: "unit-label",
  name: "Unit Label",
  description: "Unit test label",
  canvas: { width: 192, height: 96 },
  fields: [{ key: "name", label: "Name", defaultValue: "Unit", multiline: false }],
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
  tags: ["unit"],
}

describe("browser assistant tools", () => {
  it("ships every write tool in the approval list", () => {
    // The transport derives its approval rules from this list: a renamed or
    // missing write tool would silently run without asking the user. The
    // catalog is checked against what each tool says about itself, so a new
    // write tool that forgets this list fails here instead of in production.
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const declared = Object.entries(tools)
      .filter(([, definition]) => {
        const description = definition.description
        return typeof description === "string" && description.includes(APPROVAL_MARKER)
      })
      .map(([name]) => name)
    expect(new Set(declared)).toEqual(new Set(WRITE_TOOL_NAMES))
  })

  it("delegates print.execute to the active runtime print path", async () => {
    const printArtifact = vi.fn(async () => ({ status: "ready" }))
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact,
      getRuntimeStatus: async () => ({}),
    })
    const execute = tools.print_execute?.execute as
      | ((input: unknown) => Promise<unknown>)
      | undefined
    expect(execute).toBeTypeOf("function")
    const result = await execute?.({ artifactId: "artifact-1", printerId: "printer-1" })
    expect(printArtifact).toHaveBeenCalledWith({
      artifactId: "artifact-1",
      printerId: "printer-1",
    })
    expect(result).toMatchObject({
      result: { status: "ready" },
      surface: "browser-static",
    })
  })

  it("lists the surface's own printers when the API client enumerates none", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: { listPrinters: async () => [] } as unknown as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      // browser-static prints over Bluetooth: the device is the whole list,
      // and reporting an empty one would contradict runtime_status.
      listPrinters: async () => [
        {
          id: "device-1",
          name: "TM-P80",
          model: null,
          dpi: null,
          printWidthDots: null,
          supportedPaperTypes: [],
        },
      ],
    })
    const execute = tools.printers_list?.execute as
      | ((input: unknown) => Promise<unknown>)
      | undefined
    await expect(execute?.({})).resolves.toMatchObject({
      printers: [{ id: "device-1", name: "TM-P80" }],
    })
  })

  it("refuses to save into an id that is not a user template", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const execute = tools.templates_save?.execute as
      | ((input: unknown) => Promise<unknown>)
      | undefined
    // A system id would otherwise be created as a user template under that
    // id, shadowing the system template the model named.
    await expect(
      execute?.({ package: TEMPLATE_PACKAGE, templateId: "shipping-compact" })
    ).rejects.toThrow(/不存在/u)
  })

  it("records the imported quantity after saving the material", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    setApprovalVerdicts("call-import", [])
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: unknown) => Promise<unknown>)
      | undefined
    const result = await execute?.(
      { source: "订单数据 (3).xlsx", items: [{ fullName: "TPS62933DRLR", quantity: 39 }] },
      { toolCallId: "call-import" }
    )
    expect(inventoryStore.save).toHaveBeenCalledWith({ fullName: "TPS62933DRLR" })
    expect(inventoryStore.adjust).toHaveBeenCalledWith({
      materialId: "material-TPS62933DRLR",
      input: { kind: "in", quantity: 39, note: "订单数据 (3).xlsx", actor: "assistant" },
    })
    expect(result).toMatchObject({
      saved: [{ id: "material-TPS62933DRLR", fullName: "TPS62933DRLR", quantity: 39 }],
      counts: { saved: 1 },
    })
  })
})
