import { getCapability } from "@tuckmark/core/capabilities"
import { describe, expect, it, vi } from "vitest"

import type { ApiClient } from "../api-client.js"
import { setApprovalVerdicts } from "./approval-decisions.js"
import { ASSISTANT_TOOL_CAPABILITIES } from "./tool-capabilities.js"
import { createAssistantTools, WRITE_TOOL_NAMES } from "./tools.js"

const inventoryStore = vi.hoisted(() => ({
  save: vi.fn(async (args: { fullName: string }) => ({
    id: `material-${args.fullName}`,
    fullName: args.fullName,
    currentQuantity: 0,
  })),
  saveDemand: vi.fn(
    async (args: {
      id?: string
      idempotencyKey?: string
      source?: string | null
      name: string
      buildQuantity?: number
      lines: Array<{ materialId?: string | null; fullName: string; baseQuantity: number }>
    }) => ({
      id: args.id ?? "demand-1",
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
  adjust: vi.fn(
    async (args: { materialId: string; input: { quantity: number; note?: string } }) => ({
      material: {
        id: args.materialId,
        fullName: "TPS62933DRLR",
        currentQuantity: args.input.quantity,
      },
      adjustment: { id: "adjustment-1" },
    })
  ),
  listDemands: vi.fn(
    async () =>
      [] as Array<{
        id: string
        name: string
        status: string
        source: string | null
        idempotencyKey?: string
        buildQuantity?: number
        lines?: Array<{
          id?: string
          materialId?: string | null
          fullName?: string
          baseQuantity?: number
        }>
      }>
  ),
  readDemand: vi.fn(async () => null as { id: string; status: string } | null),
  listAdjustments: vi.fn(
    async () => [] as Array<{ kind: string; note: string; quantityDelta?: number }>
  ),
  list: vi.fn(
    async (): Promise<
      Array<{
        id: string
        fullName: string
        baseName?: string
        variantName?: string
        packageName?: string
        description?: string
        deviceDetails?: string
        matrixCode?: string
        packagingRemark?: string
        labelBindings?: unknown[]
        currentQuantity?: number
        archivedAt?: string | null
      }>
    > => []
  ),
}))

vi.mock("../inventory-data-store.js", () => ({
  saveInventoryMaterial: inventoryStore.save,
  saveInventoryDemandDraft: inventoryStore.saveDemand,
  applyInventoryMaterialAdjustment: inventoryStore.adjust,
  listInventoryAdjustments: inventoryStore.listAdjustments,
  listInventoryDemands: inventoryStore.listDemands,
  listInventoryMaterials: inventoryStore.list,
  readInventoryDemand: inventoryStore.readDemand,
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

function netlistPackage(components?: unknown[], instances?: unknown[]) {
  const defaultInstance = {
    designator: "R1",
    partName: "",
    value: "10k",
    packageName: "0402",
    quantity: 1,
    evidence: { sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" },
  }
  const defaultComponent = {
    id: "c1",
    fullName: "10kΩ/0402",
    packageName: "0402",
    quantity: 1,
    designators: ["R1"],
    evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
    needsAttention: [],
  }
  const rows = components ?? [defaultComponent]
  const rowInstances = instances ?? [defaultInstance]
  return {
    schema: "tuckmark.netlist-components.v1",
    source: { name: "board.enet", inputType: "text", format: "enet" },
    instances: rowInstances,
    components: rows,
    coverage: {
      format: "enet",
      formatConfidence: 1,
      instanceCount: rowInstances.length,
      componentCount: rows.length,
      declaredCount: rowInstances.length,
      partial: false,
      unprocessed: [],
    },
    warnings: [],
  }
}

describe("browser assistant tools", () => {
  it("maps every exposed tool to registered capability ids", () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getArtifact: async () => null,
    })
    expect(new Set(Object.keys(ASSISTANT_TOOL_CAPABILITIES))).toEqual(new Set(Object.keys(tools)))
    const writeTools = new Set<string>(WRITE_TOOL_NAMES)
    for (const [toolName, capabilityIds] of Object.entries(ASSISTANT_TOOL_CAPABILITIES)) {
      expect(capabilityIds.length).toBeGreaterThan(0)
      for (const capabilityId of capabilityIds) {
        const capability = getCapability(capabilityId)
        expect(capability, `unregistered capability ${capabilityId}`).toBeDefined()
        if (writeTools.has(toolName)) {
          expect(capability?.surfaces.assistant).toBe("assistant-approval")
        }
      }
    }
    expect(ASSISTANT_TOOL_CAPABILITIES.inventory_import_materials).toEqual([
      "inventory.save_material",
      "inventory.adjust",
    ])
  })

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
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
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
      input: {
        kind: "in",
        quantity: 39,
        note: "批量导入 订单数据 (3).xlsx（TPS62933DRLR / 数量 39 / 行 1 / 物料 material-TPS62933DRLR）",
        actor: "assistant",
      },
      skipIfNote:
        "批量导入 订单数据 (3).xlsx（TPS62933DRLR / 数量 39 / 行 1 / 物料 material-TPS62933DRLR）",
      skipIfNoteMatch: "exact",
    })
    expect(result).toMatchObject({
      saved: [{ id: "material-TPS62933DRLR", fullName: "TPS62933DRLR", quantity: 39 }],
      counts: { saved: 1 },
    })
  })

  it("skips inbound rows already applied by a failed import attempt on fresh approval", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async (toolCallId) =>
        toolCallId === "call-import-1" ? "approval-import-1" : "approval-import-2",
    })
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    const input = {
      source: "订单数据",
      items: [
        { id: "material-A", fullName: "A", quantity: 5 },
        { id: "material-B", fullName: "B", quantity: 3 },
      ],
    }

    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockClear()
    inventoryStore.save
      .mockResolvedValueOnce({ id: "material-A", fullName: "A", currentQuantity: 0 })
      .mockRejectedValueOnce(new Error("disk full"))
    inventoryStore.listAdjustments.mockResolvedValueOnce([])
    inventoryStore.adjust.mockResolvedValueOnce({
      material: { id: "material-A", fullName: "A", currentQuantity: 5 },
      adjustment: { id: "adjustment-1" },
    })
    setApprovalVerdicts("call-import-1", [])
    await expect(execute?.(input, { toolCallId: "call-import-1" })).rejects.toThrow(
      /第 2 行.*batchId=approval-import-1/u
    )
    const firstNote = (
      inventoryStore.adjust.mock.calls[0]?.[0] as { input?: { note?: string } } | undefined
    )?.input?.note
    expect(firstNote).toContain("批次 approval-import-1")
    expect(firstNote).toContain("物料 material-A")

    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockClear()
    inventoryStore.save
      .mockResolvedValueOnce({ id: "material-A", fullName: "A", currentQuantity: 5 })
      .mockResolvedValueOnce({ id: "material-B", fullName: "B", currentQuantity: 0 })
    inventoryStore.listAdjustments
      .mockResolvedValueOnce([{ kind: "in", note: firstNote ?? "", quantityDelta: 5 }])
      .mockResolvedValueOnce([])
    inventoryStore.adjust.mockResolvedValueOnce({
      material: { id: "material-B", fullName: "B", currentQuantity: 3 },
      adjustment: { id: "adjustment-2" },
    })
    setApprovalVerdicts("call-import-2", [])
    const retried = await execute?.(
      {
        source: "订单数据",
        batchId: "approval-import-1",
        items: [
          { fullName: "A", quantity: 5 },
          { id: "material-B", fullName: "B", quantity: 3 },
        ],
      },
      { toolCallId: "call-import-2" }
    )

    expect(inventoryStore.adjust).toHaveBeenCalledTimes(1)
    expect(inventoryStore.adjust).toHaveBeenCalledWith({
      materialId: "material-B",
      input: expect.objectContaining({ kind: "in", quantity: 3 }),
      skipIfNote: expect.any(String),
      skipIfNoteMatch: "exact",
    })
    expect(retried).toMatchObject({
      batchId: "approval-import-1",
      saved: [
        { id: "material-A", quantity: 5 },
        { id: "material-B", quantity: 3 },
      ],
    })
  })

  it("adds stock again when a new import changes the source or quantity", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async () => "approval-new",
    })
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockClear()
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-A",
      fullName: "A",
      currentQuantity: 5,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      {
        kind: "in",
        note: "批量导入 订单数据（物料 material-A / 数量 5 / 审批 approval-old）",
        quantityDelta: 5,
      },
    ])
    inventoryStore.adjust.mockResolvedValueOnce({
      material: { id: "material-A", fullName: "A", currentQuantity: 11 },
      adjustment: { id: "adjustment-new" },
    })
    setApprovalVerdicts("call-import-new", [])
    await execute?.(
      { source: "订单数据", items: [{ id: "material-A", fullName: "A", quantity: 6 }] },
      { toolCallId: "call-import-new" }
    )

    expect(inventoryStore.adjust).toHaveBeenCalledWith({
      materialId: "material-A",
      input: expect.objectContaining({ quantity: 6 }),
      skipIfNote: expect.any(String),
      skipIfNoteMatch: "exact",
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

  it("keeps duplicate active full names unresolved in demand drafts", async () => {
    inventoryStore.list.mockResolvedValueOnce([
      { id: "material-dup-1", fullName: "DUP-PART" },
      { id: "material-dup-2", fullName: "DUP-PART" },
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
    const execute = tools.inventory_create_demand_draft?.execute as
      | ((input: unknown) => Promise<unknown>)
      | undefined
    await execute?.({
      name: "重复物料",
      lines: [{ fullName: "DUP-PART", quantity: 2 }],
    })
    expect(inventoryStore.saveDemand).toHaveBeenCalledWith(
      expect.objectContaining({
        lines: [expect.objectContaining({ materialId: null, fullName: "DUP-PART" })],
      })
    )
  })

  it("keeps omitted source and buildQuantity when updating a draft demand", async () => {
    inventoryStore.list.mockResolvedValueOnce([])
    inventoryStore.readDemand.mockResolvedValueOnce({ id: "demand-1", status: "draft" })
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
    const execute = tools.inventory_create_demand_draft?.execute as
      | ((input: unknown) => Promise<unknown>)
      | undefined
    await execute?.({
      demandId: "demand-1",
      name: "控制板改版",
      lines: [{ fullName: "TPS62933DRLR", quantity: 2 }],
    })
    const saved = inventoryStore.saveDemand.mock.calls[
      inventoryStore.saveDemand.mock.calls.length - 1
    ]?.[0] as Record<string, unknown>
    expect(saved).toMatchObject({ id: "demand-1", name: "控制板改版" })
    expect(saved).not.toHaveProperty("source")
    expect(saved).not.toHaveProperty("buildQuantity")

    inventoryStore.readDemand.mockResolvedValueOnce({ id: "demand-1", status: "draft" })
    await execute?.({
      demandId: "demand-1",
      name: "控制板改版",
      source: null,
      buildQuantity: 3,
      lines: [{ fullName: "TPS62933DRLR", quantity: 2 }],
    })
    expect(inventoryStore.saveDemand).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "demand-1", source: null, buildQuantity: 3 })
    )
  })

  it("rejects updating a demand that is no longer a draft", async () => {
    inventoryStore.readDemand.mockResolvedValueOnce({ id: "demand-active", status: "active" })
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
    const execute = tools.inventory_create_demand_draft?.execute as
      | ((input: unknown) => Promise<unknown>)
      | undefined
    await expect(
      execute?.({
        demandId: "demand-active",
        name: "控制板",
        lines: [{ fullName: "TPS62933DRLR", quantity: 1 }],
      })
    ).rejects.toThrow(/只有 draft 状态/u)
    expect(inventoryStore.saveDemand).not.toHaveBeenCalled()

    inventoryStore.readDemand.mockResolvedValueOnce({ id: "demand-done", status: "completed" })
    await expect(
      execute?.({
        demandId: "demand-done",
        name: "控制板",
        lines: [{ fullName: "TPS62933DRLR", quantity: 1 }],
      })
    ).rejects.toThrow(/只有 draft 状态/u)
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
          evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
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
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    const result = await execute?.(
      { name: "控制板", package: packageValue },
      { toolCallId: "call-netlist-materials" }
    )
    expect(inventoryStore.save).toHaveBeenCalledWith(
      expect.objectContaining({ fullName: "10kΩ/0402", packageName: "0402" })
    )
    expect(inventoryStore.adjust).not.toHaveBeenCalled()
    expect(result).toMatchObject({ action: "write-materials" })
  })

  it("preserves existing material metadata and skips an already-applied inbound adjustment", async () => {
    const existing = {
      id: "material-existing",
      fullName: "10kΩ/0402",
      baseName: "10kΩ",
      variantName: "0402",
      packageName: "0402",
      description: "厚膜电阻",
      deviceDetails: "旧说明",
      matrixCode: "DM-1",
      packagingRemark: "半卷",
      currentQuantity: 5,
      labelBindings: [],
      archivedAt: null,
    }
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
      ],
      components: [
        {
          id: "c1",
          fullName: "10kΩ/0402",
          packageName: "0402",
          quantity: 1,
          designators: ["R1"],
          evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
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
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async () => "approval-1",
    })
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    const verdict = {
      itemId: "c1",
      decision: "add" as const,
      reason: null,
      action: "write-materials" as const,
      edits: {
        fullName: "10kΩ/0402",
        quantity: 1,
        designators: ["R1"],
        inboundQuantity: 2,
      },
    }
    inventoryStore.list.mockResolvedValueOnce([existing])
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-existing",
      fullName: "10kΩ/0402",
      currentQuantity: 5,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([])
    inventoryStore.adjust.mockResolvedValueOnce({
      material: { id: "material-existing", fullName: "10kΩ/0402", currentQuantity: 7 },
      adjustment: { id: "adjustment-1" },
    })
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    setApprovalVerdicts("call-netlist-inbound", [verdict])
    const first = await execute?.(
      { name: "控制板", package: packageValue },
      { toolCallId: "call-netlist-inbound" }
    )
    expect(inventoryStore.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "material-existing",
        baseName: "10kΩ",
        variantName: "0402",
        packageName: "0402",
        description: "厚膜电阻",
        deviceDetails: "旧说明",
        matrixCode: "DM-1",
        packagingRemark: "半卷",
        labelBindings: [],
      })
    )
    const note = (
      inventoryStore.adjust.mock.calls[0]?.[0] as
        | {
            input?: { note?: string }
          }
        | undefined
    )?.input?.note
    expect(note).toContain("审批 approval-1 / 行 c1 /")
    expect(first).toMatchObject({ saved: [{ quantity: 7 }] })

    inventoryStore.list.mockResolvedValueOnce([{ ...existing, currentQuantity: 7 }])
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-existing",
      fullName: "10kΩ/0402",
      currentQuantity: 7,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      { kind: "in", note: note ?? "", quantityDelta: 2 },
    ])
    inventoryStore.adjust.mockClear()
    setApprovalVerdicts("call-netlist-inbound-retry", [verdict])
    const retried = await execute?.(
      { name: "控制板", package: packageValue },
      { toolCallId: "call-netlist-inbound-retry" }
    )
    expect(inventoryStore.adjust).not.toHaveBeenCalled()
    expect(retried).toMatchObject({ saved: [{ quantity: 7 }] })
  })

  it("clears existing material fields when netlist edits explicitly empty them", async () => {
    const existing = {
      id: "material-existing",
      fullName: "10kΩ/0402",
      baseName: "10kΩ",
      variantName: "0402",
      packageName: "0402",
      description: "厚膜电阻",
      deviceDetails: "旧说明",
      currentQuantity: 5,
      labelBindings: [],
      archivedAt: null,
    }
    const base = netlistPackage()
    const packageValue = netlistPackage([
      {
        ...(base.components[0] as Record<string, unknown>),
        baseName: "10kΩ",
        description: "厚膜电阻",
        deviceDetails: "旧说明",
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
      getApprovalId: async () => "approval-clear",
    })
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    inventoryStore.list.mockResolvedValueOnce([existing])
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-existing",
      fullName: "10kΩ/0402",
      currentQuantity: 5,
    })
    inventoryStore.save.mockClear()
    setApprovalVerdicts("call-netlist-clear", [
      {
        itemId: "c1",
        decision: "add",
        reason: null,
        action: "write-materials",
        edits: {
          fullName: "10kΩ/0402",
          baseName: "",
          packageName: "",
          description: "",
          deviceDetails: "",
          quantity: 1,
          designators: ["R1"],
        },
      },
    ])
    await execute?.({ name: "控制板", package: packageValue }, { toolCallId: "call-netlist-clear" })
    expect(inventoryStore.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "material-existing",
        baseName: "",
        variantName: "0402",
        packageName: "",
        description: "",
        deviceDetails: "",
      })
    )
  })

  it("reconciles netlist inbound retries when quantity or row id changes", async () => {
    const existing = {
      id: "material-existing",
      fullName: "10kΩ/0402",
      baseName: "10kΩ",
      variantName: "0402",
      packageName: "0402",
      description: "厚膜电阻",
      deviceDetails: "旧说明",
      matrixCode: "DM-1",
      packagingRemark: "半卷",
      currentQuantity: 5,
      labelBindings: [],
      archivedAt: null,
    }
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
      ],
      components: [
        {
          id: "c1",
          fullName: "10kΩ/0402",
          packageName: "0402",
          quantity: 1,
          designators: ["R1"],
          evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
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
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async () => "approval-1",
    })
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    const verdict = (inboundQuantity: number, rowId = "c1") => ({
      itemId: "c1",
      rowId,
      decision: "add" as const,
      reason: null,
      action: "write-materials" as const,
      edits: {
        fullName: "10kΩ/0402",
        quantity: 1,
        designators: ["R1"],
        inboundQuantity,
      },
    })

    // Legacy approval-only markers must not force a second inbound write.
    inventoryStore.list.mockResolvedValueOnce([existing])
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-existing",
      fullName: "10kΩ/0402",
      currentQuantity: 5,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      {
        kind: "in",
        note: "网表 控制板（审批 approval-1 / 物料 material-existing）",
        quantityDelta: 2,
      },
    ])
    inventoryStore.adjust.mockClear()
    setApprovalVerdicts("call-netlist-row-change", [verdict(2, "c1~edited")])
    await execute?.(
      { name: "控制板", package: packageValue },
      { toolCallId: "call-netlist-row-change" }
    )
    expect(inventoryStore.adjust).not.toHaveBeenCalled()

    // Editing the requested quantity applies only the remaining delta.
    inventoryStore.list.mockResolvedValueOnce([{ ...existing, currentQuantity: 7 }])
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-existing",
      fullName: "10kΩ/0402",
      currentQuantity: 7,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      {
        kind: "in",
        note: "网表 控制板（审批 approval-1 / 行 c1 / 物料 material-existing）",
        quantityDelta: 2,
      },
    ])
    inventoryStore.adjust.mockClear()
    inventoryStore.adjust.mockResolvedValueOnce({
      material: { id: "material-existing", fullName: "10kΩ/0402", currentQuantity: 10 },
      adjustment: { id: "adjustment-delta" },
    })
    setApprovalVerdicts("call-netlist-qty-change", [verdict(5)])
    const updated = await execute?.(
      { name: "控制板", package: packageValue },
      { toolCallId: "call-netlist-qty-change" }
    )
    expect(inventoryStore.adjust).toHaveBeenCalledWith({
      materialId: "material-existing",
      input: expect.objectContaining({ kind: "in", quantity: 3 }),
      idempotentInbound: {
        marker: "（审批 approval-1 / 行 c1 /",
        legacyMarker: "（审批 approval-1 / 物料 ",
        targetQuantity: 5,
      },
    })
    expect(updated).toMatchObject({ saved: [{ quantity: 10 }] })

    // Reducing the requested quantity cannot be expressed as an inbound delta.
    inventoryStore.list.mockResolvedValueOnce([{ ...existing, currentQuantity: 10 }])
    inventoryStore.save.mockClear()
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      {
        kind: "in",
        note: "网表 控制板（审批 approval-1 / 行 c1 / 物料 material-existing）",
        quantityDelta: 5,
      },
    ])
    inventoryStore.adjust.mockClear()
    setApprovalVerdicts("call-netlist-qty-reduce", [verdict(2)])
    await expect(
      execute?.(
        { name: "控制板", package: packageValue },
        { toolCallId: "call-netlist-qty-reduce" }
      )
    ).rejects.toThrow(/不能减少到/u)
    expect(inventoryStore.adjust).not.toHaveBeenCalled()
    expect(inventoryStore.save).not.toHaveBeenCalled()
  })

  it("rejects a no-id import when multiple active materials share a name", async () => {
    inventoryStore.list.mockResolvedValueOnce([
      { id: "material-dup-1", fullName: "DUP", currentQuantity: 1, archivedAt: null },
      { id: "material-dup-2", fullName: "DUP", currentQuantity: 2, archivedAt: null },
    ])
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    setApprovalVerdicts("call-no-id-dup", [])
    await expect(
      execute?.(
        { source: "订单", items: [{ fullName: "DUP", quantity: 1 }] },
        { toolCallId: "call-no-id-dup" }
      )
    ).rejects.toThrow(/多个同名物料/u)
    expect(inventoryStore.save).not.toHaveBeenCalled()
    expect(inventoryStore.adjust).not.toHaveBeenCalled()
  })

  it("prefers a unique active material over archived duplicates in no-id imports", async () => {
    inventoryStore.list.mockResolvedValueOnce([
      { id: "material-arch-1", fullName: "DUP", currentQuantity: 1, archivedAt: "2026-01-01" },
      { id: "material-arch-2", fullName: "DUP", currentQuantity: 2, archivedAt: "2026-01-02" },
      { id: "material-active", fullName: "DUP", currentQuantity: 3, archivedAt: null },
    ])
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-active",
      fullName: "DUP",
      currentQuantity: 3,
    })
    inventoryStore.adjust.mockResolvedValueOnce({
      material: { id: "material-active", fullName: "DUP", currentQuantity: 4 },
      adjustment: { id: "adjustment-active" },
    })
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    setApprovalVerdicts("call-no-id-arch", [])
    await execute?.(
      { source: "订单", items: [{ fullName: "DUP", quantity: 1 }] },
      { toolCallId: "call-no-id-arch" }
    )
    expect(inventoryStore.save).toHaveBeenCalledWith({ id: "material-active", fullName: "DUP" })
  })

  it("creates a new draft instead of overwriting an existing draft with the same source and name", async () => {
    inventoryStore.list.mockResolvedValueOnce([])
    inventoryStore.saveDemand.mockClear()
    inventoryStore.listDemands.mockClear()
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    setApprovalVerdicts("call-netlist-new-draft", [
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
          evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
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
      { toolCallId: "call-netlist-new-draft" }
    )
    const saved = inventoryStore.saveDemand.mock.calls[
      inventoryStore.saveDemand.mock.calls.length - 1
    ]?.[0] as Record<string, unknown>
    expect(saved).toMatchObject({ name: "控制板", source: "board.enet" })
    expect(saved).not.toHaveProperty("id")
    expect(inventoryStore.listDemands).not.toHaveBeenCalled()
    expect(result).toMatchObject({ action: "create-demand", demand: { id: "demand-1" } })
    expect(result).not.toHaveProperty("reused")
  })

  it("adds stock again under a fresh approval with a different batch id", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async () => "approval-fresh",
    })
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockClear()
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-A",
      fullName: "A",
      currentQuantity: 5,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      {
        kind: "in",
        note: "批量导入 订单数据（A / 数量 5 / 行 1 / 物料 material-A / 批次 batch-old）",
        quantityDelta: 5,
      },
    ])
    inventoryStore.adjust.mockResolvedValueOnce({
      material: { id: "material-A", fullName: "A", currentQuantity: 10 },
      adjustment: { id: "adjustment-new" },
    })
    setApprovalVerdicts("call-import-fresh", [])
    await execute?.(
      {
        source: "订单数据",
        batchId: "batch-new",
        items: [{ id: "material-A", fullName: "A", quantity: 5 }],
      },
      { toolCallId: "call-import-fresh" }
    )
    expect(inventoryStore.adjust).toHaveBeenCalledWith({
      materialId: "material-A",
      input: expect.objectContaining({
        kind: "in",
        quantity: 5,
        note: expect.stringContaining("批次 batch-new"),
      }),
      skipIfNote: expect.stringContaining("批次 batch-new"),
      skipIfNoteMatch: "exact",
    })
  })

  it("retries a no-id import row by resolving the existing material and skips applied stock", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async (toolCallId) =>
        toolCallId === "call-no-id-1" ? "approval-no-id-1" : "approval-no-id-2",
    })
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockClear()
    inventoryStore.list.mockClear()
    inventoryStore.list.mockResolvedValueOnce([])
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-A",
      fullName: "A",
      currentQuantity: 0,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([])
    inventoryStore.adjust.mockResolvedValueOnce({
      material: { id: "material-A", fullName: "A", currentQuantity: 5 },
      adjustment: { id: "adjustment-1" },
    })
    setApprovalVerdicts("call-no-id-1", [])
    await execute?.(
      { source: "订单", batchId: "batch-1", items: [{ fullName: "A", quantity: 5 }] },
      { toolCallId: "call-no-id-1" }
    )
    const note = (
      inventoryStore.adjust.mock.calls[0]?.[0] as { input?: { note?: string } } | undefined
    )?.input?.note
    expect(note).toContain("批次 batch-1")
    expect(note).toContain("物料 material-A")

    inventoryStore.list.mockResolvedValueOnce([
      { id: "material-A", fullName: "A", currentQuantity: 5, archivedAt: null },
    ])
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockClear()
    inventoryStore.save.mockResolvedValueOnce({
      id: "material-A",
      fullName: "A",
      currentQuantity: 5,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      { kind: "in", note: note ?? "", quantityDelta: 5 },
    ])
    setApprovalVerdicts("call-no-id-2", [])
    const retried = await execute?.(
      { source: "订单", batchId: "batch-1", items: [{ fullName: "A", quantity: 5 }] },
      { toolCallId: "call-no-id-2" }
    )
    expect(inventoryStore.save).toHaveBeenCalledWith({ id: "material-A", fullName: "A" })
    expect(inventoryStore.adjust).not.toHaveBeenCalled()
    expect(retried).toMatchObject({ saved: [{ id: "material-A", quantity: 5 }] })

    inventoryStore.list.mockResolvedValueOnce([
      {
        id: "material-arch",
        fullName: "ARCH",
        currentQuantity: 2,
        archivedAt: "2026-01-01T00:00:00.000Z",
      },
    ])
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    setApprovalVerdicts("call-no-id-3", [])
    await expect(
      execute?.(
        { source: "订单", items: [{ fullName: "ARCH", quantity: 1 }] },
        { toolCallId: "call-no-id-3" }
      )
    ).rejects.toThrow(/已归档/u)
    expect(inventoryStore.save).not.toHaveBeenCalled()
  })

  it("keeps identical rows in one import batch distinct", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async () => "approval-dup",
    })
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockClear()
    inventoryStore.list.mockClear()
    inventoryStore.save.mockResolvedValue({
      id: "material-A",
      fullName: "A",
      currentQuantity: 0,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        kind: "in",
        note: "批量导入 订单（A / 数量 5 / 行 1 / 物料 material-A / 批次 batch-dup）",
        quantityDelta: 5,
      },
    ])
    inventoryStore.adjust.mockResolvedValue({
      material: { id: "material-A", fullName: "A", currentQuantity: 5 },
      adjustment: { id: "adjustment-dup" },
    })
    setApprovalVerdicts("call-import-dup", [])
    await execute?.(
      {
        source: "订单",
        batchId: "batch-dup",
        items: [
          { fullName: "A", quantity: 5 },
          { fullName: "A", quantity: 5 },
        ],
      },
      { toolCallId: "call-import-dup" }
    )
    expect(inventoryStore.adjust).toHaveBeenCalledTimes(2)
    const notes = inventoryStore.adjust.mock.calls.map((call) => call[0].input.note ?? "")
    expect(notes[0]).toContain("行 1")
    expect(notes[1]).toContain("行 2")
  })

  it("does not skip a failed duplicate row when retrying only that row without rowIndex", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async () => "approval-dup-retry",
    })
    const execute = tools.inventory_import_materials?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockClear()
    inventoryStore.save.mockResolvedValue({
      id: "material-A",
      fullName: "A",
      currentQuantity: 5,
    })
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      {
        kind: "in",
        note: "批量导入 订单（A / 数量 5 / 行 1 / 物料 material-A / 批次 batch-dup / 批次行数 2）",
        quantityDelta: 5,
      },
    ])
    inventoryStore.adjust.mockResolvedValue({
      material: { id: "material-A", fullName: "A", currentQuantity: 10 },
      adjustment: { id: "adjustment-retry" },
    })
    setApprovalVerdicts("call-import-subset", [])
    await execute?.(
      {
        source: "订单",
        batchId: "batch-dup",
        items: [{ id: "material-A", fullName: "A", quantity: 5 }],
      },
      { toolCallId: "call-import-subset" }
    )
    expect(inventoryStore.adjust).toHaveBeenCalledTimes(1)

    inventoryStore.adjust.mockClear()
    inventoryStore.listAdjustments.mockResolvedValueOnce([
      {
        kind: "in",
        note: "批量导入 订单（A / 数量 5 / 行 2 / 物料 material-A / 批次 batch-dup / 批次行数 2）",
        quantityDelta: 5,
      },
    ])
    setApprovalVerdicts("call-import-subset-row2", [])
    await execute?.(
      {
        source: "订单",
        batchId: "batch-dup",
        items: [{ id: "material-A", fullName: "A", quantity: 5, rowIndex: 2 }],
      },
      { toolCallId: "call-import-subset-row2" }
    )
    expect(inventoryStore.adjust).not.toHaveBeenCalled()
  })

  it("reuses a demand draft with the same approval idempotency key", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async (toolCallId) =>
        toolCallId === "call-netlist-retry-demand"
          ? "approval-demand-retry"
          : "approval-demand-new",
    })
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    inventoryStore.list.mockResolvedValueOnce([])
    inventoryStore.listDemands.mockResolvedValueOnce([
      {
        id: "draft-existing",
        name: "控制板",
        status: "draft",
        source: "board.enet",
        idempotencyKey: "approval-demand-retry",
        buildQuantity: 1,
        lines: [{ id: "line-1", materialId: null, fullName: "10kΩ/0402", baseQuantity: 2 }],
      },
    ])
    inventoryStore.saveDemand.mockClear()
    setApprovalVerdicts("call-netlist-retry-demand", [
      { itemId: "c1", decision: "add", reason: null, action: "create-demand" },
    ])
    const retried = await execute?.(
      { name: "控制板", source: "board.enet", package: netlistPackage() },
      { toolCallId: "call-netlist-retry-demand" }
    )
    expect(inventoryStore.saveDemand).toHaveBeenCalledWith(
      expect.objectContaining({ id: "draft-existing", name: "控制板" })
    )
    const retryArgs = inventoryStore.saveDemand.mock.calls[
      inventoryStore.saveDemand.mock.calls.length - 1
    ]?.[0] as Record<string, unknown>
    expect(retryArgs).not.toHaveProperty("idempotencyKey")
    expect(retried).toMatchObject({
      reused: true,
      demand: { id: "draft-existing", status: "draft" },
    })

    inventoryStore.list.mockResolvedValueOnce([])
    inventoryStore.listDemands.mockResolvedValueOnce([])
    inventoryStore.saveDemand.mockClear()
    setApprovalVerdicts("call-netlist-new-demand", [
      { itemId: "c1", decision: "add", reason: null, action: "create-demand" },
    ])
    const created = await execute?.(
      { name: "控制板", source: "board.enet", package: netlistPackage() },
      { toolCallId: "call-netlist-new-demand" }
    )
    expect(inventoryStore.saveDemand).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "approval-demand-new" })
    )
    expect(created).not.toHaveProperty("reused")
  })

  it("reuses or tags demand drafts by approval idempotency key", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async (toolCallId) =>
        toolCallId === "call-draft-reuse" ? "approval-draft-1" : "approval-draft-2",
    })
    const execute = tools.inventory_create_demand_draft?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    inventoryStore.list.mockResolvedValue([])
    inventoryStore.listDemands.mockResolvedValueOnce([
      {
        id: "draft-existing",
        name: "旧草稿",
        status: "draft",
        source: null,
        idempotencyKey: "approval-draft-1",
        buildQuantity: 1,
        lines: [],
      },
    ])
    inventoryStore.saveDemand.mockClear()
    const reused = await execute?.(
      { name: "控制板", lines: [{ fullName: "A", quantity: 1 }] },
      { toolCallId: "call-draft-reuse" }
    )
    expect(inventoryStore.saveDemand).toHaveBeenCalledWith(
      expect.objectContaining({ id: "draft-existing", name: "控制板" })
    )
    expect(reused).toMatchObject({ reused: true, demand: { id: "draft-existing" } })

    inventoryStore.listDemands.mockResolvedValueOnce([])
    inventoryStore.saveDemand.mockClear()
    const created = await execute?.(
      { name: "控制板", lines: [{ fullName: "A", quantity: 1 }] },
      { toolCallId: "call-draft-new" }
    )
    expect(inventoryStore.saveDemand).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "approval-draft-2" })
    )
    expect(created).not.toHaveProperty("reused")

    inventoryStore.listDemands.mockResolvedValueOnce([
      {
        id: "demand-done",
        name: "控制板",
        status: "completed",
        source: null,
        idempotencyKey: "approval-draft-2",
        buildQuantity: 1,
        lines: [{ id: "line-1", materialId: "material-1", fullName: "A", baseQuantity: 1 }],
      },
    ])
    inventoryStore.saveDemand.mockClear()
    const finalized = await execute?.(
      { name: "控制板", lines: [{ fullName: "A", quantity: 1 }] },
      { toolCallId: "call-draft-new" }
    )
    expect(inventoryStore.saveDemand).not.toHaveBeenCalled()
    expect(finalized).toMatchObject({
      reused: true,
      demand: { id: "demand-done", status: "completed", unresolvedCount: 0 },
    })
  })

  it("declares nullable demand source and import batchId in tool schemas", () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const demandSchema = tools.inventory_create_demand_draft?.inputSchema as unknown as {
      jsonSchema?: { properties?: Record<string, { type?: unknown }> }
    }
    expect(demandSchema.jsonSchema?.properties?.source?.type).toEqual(["string", "null"])
    const importSchema = tools.inventory_import_materials?.inputSchema as unknown as {
      jsonSchema?: { properties?: Record<string, unknown> }
    }
    expect(importSchema.jsonSchema?.properties).toHaveProperty("batchId")
  })

  it("refuses write-materials before any partial save when a row collides with an archived material", async () => {
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
      getApprovalId: async () => "approval-archived",
    })
    inventoryStore.list.mockResolvedValueOnce([
      {
        id: "material-active",
        fullName: "10kΩ/0402",
        packageName: "0402",
        currentQuantity: 1,
        archivedAt: null,
      },
      {
        id: "material-archived",
        fullName: "20kΩ/0402",
        packageName: "0402",
        currentQuantity: 2,
        archivedAt: "2026-01-01T00:00:00.000Z",
      },
    ])
    inventoryStore.save.mockClear()
    inventoryStore.adjust.mockClear()
    const packageValue = netlistPackage(
      [
        {
          id: "c1",
          fullName: "10kΩ/0402",
          packageName: "0402",
          quantity: 1,
          designators: ["R1"],
          evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
          needsAttention: [],
        },
        {
          id: "c2",
          fullName: "20kΩ/0402",
          packageName: "0402",
          quantity: 1,
          designators: ["R2"],
          evidence: [{ sourceName: "board.enet", locator: "line 2", excerpt: "R2 20k" }],
          needsAttention: [],
        },
      ],
      [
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
          value: "20k",
          packageName: "0402",
          quantity: 1,
          evidence: { sourceName: "board.enet", locator: "line 2", excerpt: "R2 20k" },
        },
      ]
    )
    setApprovalVerdicts("call-netlist-archived", [
      { itemId: "c1", decision: "add", reason: null, action: "write-materials" },
      { itemId: "c2", decision: "add", reason: null, action: "write-materials" },
    ])
    const execute = tools.inventory_netlist_candidates?.execute as
      | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
      | undefined
    await expect(
      execute?.({ name: "控制板", package: packageValue }, { toolCallId: "call-netlist-archived" })
    ).rejects.toThrow(/已归档同名物料/u)
    expect(inventoryStore.save).not.toHaveBeenCalled()
  })
})
