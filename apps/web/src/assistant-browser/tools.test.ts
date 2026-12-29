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
  saveDemand: vi.fn(
    async (args: {
      name: string
      buildQuantity?: number
      lines: Array<{ materialId?: string | null; fullName: string; baseQuantity: number }>
    }) => ({
      id: "demand-1",
      name: args.name,
      status: "draft",
      buildQuantity: args.buildQuantity ?? 1,
      lines: args.lines.map((line, index) => ({
        id: `demand-line-${index}`,
        materialId: line.materialId ?? null,
        fullName: line.fullName,
        baseQuantity: line.baseQuantity,
      })),
    })
  ),
  adjust: vi.fn(async (args: { materialId: string; input: { quantity: number } }) => ({
    material: {
      id: args.materialId,
      fullName: "TPS62933DRLR",
      currentQuantity: args.input.quantity,
    },
    adjustment: { id: "adjustment-1" },
  })),
  batch: vi.fn(
    async (
      items: Array<{
        material: { id?: string; fullName: string }
        inboundQuantity?: number | null
      }>
    ) =>
      items.map((item) => ({
        id: item.material.id ?? `material-${item.material.fullName}`,
        fullName: item.material.fullName,
        currentQuantity: item.inboundQuantity ?? 0,
      }))
  ),
  listDemands: vi.fn(
    async () => [] as Array<{ id: string; name: string; status: string; source: string | null }>
  ),
  list: vi.fn(
    async (): Promise<
      Array<{
        id: string
        fullName: string
        packageName?: string
        description?: string
        deviceDetails?: string
      }>
    > => []
  ),
}))

vi.mock("../inventory-data-store.js", () => ({
  saveInventoryMaterial: inventoryStore.save,
  saveInventoryDemandDraft: inventoryStore.saveDemand,
  applyInventoryMaterialAdjustment: inventoryStore.adjust,
  applyInventoryMaterialBatch: inventoryStore.batch,
  listInventoryDemands: inventoryStore.listDemands,
  listInventoryMaterials: inventoryStore.list,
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
    expect(inventoryStore.batch).toHaveBeenCalledWith([
      {
        material: { fullName: "TPS62933DRLR" },
        inboundQuantity: 39,
        note: "订单数据 (3).xlsx",
        actor: "assistant",
      },
    ])
    expect(result).toMatchObject({
      saved: [{ id: "material-TPS62933DRLR", fullName: "TPS62933DRLR", quantity: 39 }],
      counts: { saved: 1 },
    })
  })

  it("creates a demand draft from components and keeps unmatched lines unresolved", async () => {
    inventoryStore.list.mockResolvedValueOnce([
      {
        id: "material-tps",
        fullName: "TPS62933DRLR",
        packageName: "SOT-583",
        description: "同步降压",
        deviceDetails: "",
      },
    ])
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const execute = tools.inventory_create_demand_draft?.execute as
      | ((input: unknown) => Promise<unknown>)
      | undefined
    const result = await execute?.({
      name: "控制板打样",
      source: "board.net",
      buildQuantity: 2,
      lines: [
        { fullName: "TPS62933DRLR", quantity: 5 },
        { fullName: "UNKNOWN-PART", packageName: "SOT-23", quantity: 1 },
      ],
    })
    expect(inventoryStore.saveDemand).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "控制板打样",
        source: "board.net",
        buildQuantity: 2,
        lines: [
          expect.objectContaining({ materialId: "material-tps", baseQuantity: 5 }),
          expect.objectContaining({
            materialId: null,
            fullName: "UNKNOWN-PART",
            baseQuantity: 1,
          }),
        ],
      })
    )
    expect(result).toMatchObject({
      demand: { id: "demand-1", status: "draft", lineCount: 2, unresolvedCount: 1 },
      link: "/inventory/demands/demand-1",
    })
  })

  it("resolves netlist candidate review into a demand draft with edits", async () => {
    inventoryStore.list.mockResolvedValueOnce([
      {
        id: "material-10k",
        fullName: "10kΩ/0402",
        packageName: "0402",
        description: "",
        deviceDetails: "",
      },
    ])
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const packageValue = {
      schema: "tuckmark.netlist-components.v1",
      source: { name: "board.enet", inputType: "text", format: "enet" },
      instances: [
        {
          designator: "R1",
          partName: "",
          value: "10k",
          packageName: "0402",
          quantity: 1,
          evidence: { sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" },
        },
        {
          designator: "R2",
          partName: "",
          value: "10k",
          packageName: "0402",
          quantity: 1,
          evidence: { sourceName: "board.enet", locator: "line 2", excerpt: "R2 10k" },
        },
      ],
      components: [
        {
          id: "c1",
          fullName: "10kΩ/0402",
          packageName: "0402",
          quantity: 2,
          designators: ["R1", "R2"],
          evidence: [{ sourceName: "board.enet", locator: "line 1-2", excerpt: "R1 R2" }],
          needsAttention: [],
        },
      ],
      coverage: {
        format: "enet",
        formatConfidence: 1,
        instanceCount: 2,
        componentCount: 1,
        declaredCount: 2,
        partial: false,
        unprocessed: [],
      },
      warnings: [],
    }
    setApprovalVerdicts("call-netlist", [
      {
        itemId: "c1",
        decision: "add",
        reason: null,
        action: "create-demand",
        edits: { fullName: "10kΩ/0402", quantity: 2, designators: ["R1", "R2"] },
      },
    ])
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    const result = await execute?.(
      { name: "控制板", source: "board.enet", buildQuantity: 2, package: packageValue },
      { toolCallId: "call-netlist" }
    )
    expect(inventoryStore.saveDemand).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "控制板",
        buildQuantity: 2,
        lines: [expect.objectContaining({ materialId: "material-10k", baseQuantity: 2 })],
      })
    )
    expect(result).toMatchObject({ action: "create-demand", demand: { id: "demand-1" } })
  })

  it("writes netlist candidates as materials without inbound stock by default", async () => {
    inventoryStore.list.mockResolvedValueOnce([])
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const packageValue = {
      schema: "tuckmark.netlist-components.v1",
      source: { name: "board.enet", inputType: "text", format: "enet" },
      instances: [
        {
          designator: "R1",
          partName: "",
          value: "10k",
          packageName: "0402",
          quantity: 1,
          evidence: { sourceName: "board.enet", locator: null, excerpt: "R1" },
        },
      ],
      components: [
        {
          id: "c1",
          fullName: "10kΩ/0402",
          packageName: "0402",
          quantity: 1,
          designators: ["R1"],
          evidence: [],
          needsAttention: [],
        },
      ],
      coverage: {
        format: "enet",
        formatConfidence: 1,
        instanceCount: 1,
        componentCount: 1,
        declaredCount: 1,
        partial: false,
        unprocessed: [],
      },
      warnings: [],
    }
    setApprovalVerdicts("call-netlist-materials", [
      {
        itemId: "c1",
        decision: "add",
        reason: null,
        action: "write-materials",
      },
    ])
    inventoryStore.adjust.mockClear()
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    const result = await execute?.(
      { name: "控制板", package: packageValue },
      { toolCallId: "call-netlist-materials" }
    )
    expect(inventoryStore.batch).toHaveBeenCalledWith([
      expect.objectContaining({
        material: expect.objectContaining({ fullName: "10kΩ/0402", packageName: "0402" }),
        inboundQuantity: null,
      }),
    ])
    expect(inventoryStore.adjust).not.toHaveBeenCalled()
    expect(result).toMatchObject({ action: "write-materials" })
  })

  it("reuses an existing draft with the same source and name", async () => {
    inventoryStore.list.mockResolvedValueOnce([])
    inventoryStore.listDemands.mockResolvedValueOnce([
      { id: "existing-draft", name: "控制板", status: "draft", source: "board.enet" },
    ])
    inventoryStore.saveDemand.mockClear()
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    setApprovalVerdicts("call-netlist-reuse", [
      { itemId: "c1", decision: "add", reason: null, action: "create-demand" },
    ])
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    const packageValue = {
      schema: "tuckmark.netlist-components.v1",
      source: { name: "board.enet", inputType: "text", format: "enet" },
      instances: [
        {
          designator: "R1",
          partName: "",
          value: "10k",
          packageName: "0402",
          quantity: 1,
          evidence: { sourceName: "board.enet", locator: null, excerpt: "R1" },
        },
      ],
      components: [
        {
          id: "c1",
          fullName: "10kΩ/0402",
          packageName: "0402",
          quantity: 1,
          designators: ["R1"],
          evidence: [],
          needsAttention: [],
        },
      ],
      coverage: {
        format: "enet",
        formatConfidence: 1,
        instanceCount: 1,
        componentCount: 1,
        declaredCount: 1,
        partial: false,
        unprocessed: [],
      },
      warnings: [],
    }
    const result = await execute?.(
      { name: "控制板", source: "board.enet", package: packageValue },
      { toolCallId: "call-netlist-reuse" }
    )
    expect(inventoryStore.saveDemand).toHaveBeenCalledWith(
      expect.objectContaining({ id: "existing-draft" })
    )
    expect(result).toMatchObject({ reused: true })
  })
})
