// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest"

const dataDirectoryServiceMocks = vi.hoisted(() => ({
  collectDirectoryFilesFromDirectoryHandle: vi.fn(),
  loadConfiguredDataDirectoryHandle: vi.fn(),
  removeEntryIfPresentFromDirectoryHandle: vi.fn(),
  resolveDirectoryHandleFromDirectoryHandle: vi.fn(),
  writeTextFileToDirectoryHandle: vi.fn(),
}))

vi.mock("./data-directory-service.js", () => dataDirectoryServiceMocks)

import {
  readBrowserLocalInventorySnapshot,
  writeBrowserLocalInventorySnapshot,
} from "./inventory-browser-storage.js"
import {
  activateInventoryDemandById,
  adjustInventoryDemandReservation,
  applyInventoryMaterialAdjustment,
  cancelInventoryDemandById,
  listInventoryAdjustments,
  listInventoryDemands,
  listInventoryMaterials,
  readInventoryDemand,
  saveInventoryDemandDraft,
  saveInventoryMaterial,
} from "./inventory-data-store.js"

const localStorageState = new Map<string, string>()
const fakeLocalStorage = {
  get length() {
    return localStorageState.size
  },
  clear() {
    localStorageState.clear()
  },
  getItem(key: string) {
    return localStorageState.get(key) ?? null
  },
  key(index: number) {
    return Array.from(localStorageState.keys())[index] ?? null
  },
  removeItem(key: string) {
    localStorageState.delete(key)
  },
  setItem(key: string, value: string) {
    localStorageState.set(key, value)
  },
} satisfies Storage

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: fakeLocalStorage,
})
if (typeof window !== "undefined") {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: fakeLocalStorage,
  })
}

afterEach(() => {
  dataDirectoryServiceMocks.collectDirectoryFilesFromDirectoryHandle.mockReset()
  dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockReset()
  dataDirectoryServiceMocks.removeEntryIfPresentFromDirectoryHandle.mockReset()
  dataDirectoryServiceMocks.resolveDirectoryHandleFromDirectoryHandle.mockReset()
  dataDirectoryServiceMocks.writeTextFileToDirectoryHandle.mockReset()
  localStorageState.clear()
})

describe("inventory-data-store", () => {
  it("falls back to browser-local inventory storage when no data directory is configured", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)

    await saveInventoryMaterial({
      fullName: "TPS62933DRLR",
      baseName: "TPS62933",
      variantName: "DRLR",
      packageName: "SOT-583",
      description: "同步降压 28V",
      matrixCode: "P2-Y404125469",
      packagingRemark: "编带一盘 3000pcs",
      labelBindings: [],
    })

    const materials = await listInventoryMaterials()
    expect(materials).toHaveLength(1)
    expect(materials[0]?.fullName).toBe("TPS62933DRLR")
    expect(materials[0]?.currentQuantity).toBe(0)
  })

  it("persists local inventory adjustments and updates the cached quantity", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)

    const material = await saveInventoryMaterial({
      fullName: "XT60H-F",
      baseName: "XT60H",
      variantName: "F",
      packageName: "Connector",
      description: "黄铜镀金母头",
      packagingRemark: "散装备件",
      labelBindings: [],
    })

    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: {
        kind: "in",
        quantity: 12,
        note: "补货",
        actor: "web",
      },
    })

    const materials = await listInventoryMaterials()
    const adjustments = await listInventoryAdjustments(material.id)

    expect(materials[0]?.currentQuantity).toBe(12)
    expect(adjustments).toHaveLength(1)
    expect(adjustments[0]?.quantityAfter).toBe(12)
    expect(adjustments[0]?.note).toBe("补货")
  })

  it("applies an idempotent inbound delta only once per approval marker", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const material = await saveInventoryMaterial({ fullName: "IDEMPOTENT-PART" })
    const marker = "（审批 approval-inbound /"
    const input = {
      kind: "in" as const,
      quantity: 5,
      note: `网表 控制板${marker} 物料 ${material.id}）`,
      actor: "assistant" as const,
    }
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input,
      idempotentInbound: { marker, targetQuantity: 5 },
    })
    const reused = await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input,
      idempotentInbound: { marker, targetQuantity: 5 },
    })
    expect(reused.reused).toBe(true)
    expect((await listInventoryMaterials())[0]?.currentQuantity).toBe(5)
    expect(await listInventoryAdjustments(material.id)).toHaveLength(1)

    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input,
      idempotentInbound: { marker, targetQuantity: 8 },
    })
    expect((await listInventoryMaterials())[0]?.currentQuantity).toBe(8)
    expect(await listInventoryAdjustments(material.id)).toHaveLength(2)
    await expect(
      applyInventoryMaterialAdjustment({
        materialId: material.id,
        input,
        idempotentInbound: { marker, targetQuantity: 4 },
      })
    ).rejects.toThrow(/不能减少到/u)
  })

  it("preserves device details when a material is later edited", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const created = await saveInventoryMaterial({
      fullName: "Mock imported regulator",
      description: "initial description",
      deviceDetails: "- Input range\n- Package evidence",
      packagingRemark: "reel",
      labelBindings: [],
    })

    const edited = await saveInventoryMaterial({
      id: created.id,
      fullName: created.fullName,
      description: "edited description",
      packagingRemark: created.packagingRemark,
      labelBindings: created.labelBindings,
    })

    expect(edited.deviceDetails).toBe(created.deviceDetails)
  })

  it("preserves omitted material metadata on update and clears it with explicit empty strings", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const created = await saveInventoryMaterial({
      fullName: "METADATA-PART",
      baseName: "METADATA",
      variantName: "PART",
      packageName: "SOT-583",
      description: "初始说明",
      deviceDetails: "- 输入 28V",
      matrixCode: "META-001",
      packagingRemark: "编带",
      labelBindings: [],
    })

    const preserved = await saveInventoryMaterial({
      id: created.id,
      fullName: created.fullName,
    })
    expect(preserved).toMatchObject({
      baseName: "METADATA",
      variantName: "PART",
      packageName: "SOT-583",
      description: "初始说明",
      deviceDetails: "- 输入 28V",
      matrixCode: "META-001",
      packagingRemark: "编带",
    })

    const cleared = await saveInventoryMaterial({
      id: created.id,
      fullName: created.fullName,
      baseName: "",
      variantName: "",
      packageName: "",
      description: "",
      deviceDetails: "",
      matrixCode: "",
      packagingRemark: "",
    })
    expect(cleared.baseName).toBeUndefined()
    expect(cleared.variantName).toBeUndefined()
    expect(cleared.packageName).toBeUndefined()
    expect(cleared.description).toBe("")
    expect(cleared.deviceDetails).toBe("")
    expect(cleared.matrixCode).toBeUndefined()
    expect(cleared.packagingRemark).toBe("")
  })

  it("propagates directory read failures instead of treating them as an empty inventory", async () => {
    const handle = {
      queryPermission: vi.fn().mockResolvedValue("granted"),
    } as unknown as FileSystemDirectoryHandle
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(handle)
    dataDirectoryServiceMocks.resolveDirectoryHandleFromDirectoryHandle.mockRejectedValue(
      Object.assign(new Error("permission denied"), { name: "NotAllowedError" })
    )

    await expect(listInventoryMaterials()).rejects.toThrow("permission denied")
  })

  it("replays a pending adjustment transaction before serving directory inventory", async () => {
    const handle = {
      queryPermission: vi.fn().mockResolvedValue("granted"),
    } as unknown as FileSystemDirectoryHandle
    const material = {
      id: "inventory-material-pending",
      fullName: "PENDING-TEST",
      description: "",
      packagingRemark: "",
      currentQuantity: 6,
      createdAt: "2026-07-27T00:00:00.000Z",
      updatedAt: "2026-07-27T00:00:00.000Z",
      archivedAt: null,
      labelBindings: [],
    }
    const adjustment = {
      id: "inventory-adjustment-pending",
      materialId: material.id,
      kind: "in",
      quantityDelta: 6,
      targetQuantity: null,
      quantityAfter: 6,
      note: "恢复",
      actor: "web",
      createdAt: "2026-07-27T00:00:00.000Z",
    }
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(handle)
    dataDirectoryServiceMocks.resolveDirectoryHandleFromDirectoryHandle.mockResolvedValue(
      {} as FileSystemDirectoryHandle
    )
    dataDirectoryServiceMocks.collectDirectoryFilesFromDirectoryHandle
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(
        new Map([
          [
            "inventory/transactions/inventory-adjustment-pending.json",
            JSON.stringify({
              schema: "tuckmark.inventory-adjustment-transaction.v1",
              material,
              adjustment,
            }),
          ],
        ])
      )
      .mockResolvedValueOnce(
        new Map([["inventory/materials/inventory-material-pending.json", JSON.stringify(material)]])
      )

    await expect(listInventoryMaterials()).resolves.toEqual([expect.objectContaining(material)])
    expect(dataDirectoryServiceMocks.writeTextFileToDirectoryHandle).toHaveBeenNthCalledWith(
      1,
      handle,
      `inventory/materials/${material.id}.json`,
      expect.any(String)
    )
    expect(dataDirectoryServiceMocks.writeTextFileToDirectoryHandle).toHaveBeenNthCalledWith(
      2,
      handle,
      `inventory/adjustments/${adjustment.id}.json`,
      expect.any(String)
    )
    expect(dataDirectoryServiceMocks.removeEntryIfPresentFromDirectoryHandle).toHaveBeenCalledWith(
      expect.anything(),
      `${adjustment.id}.json`
    )
  })

  it("replays a pending Agent import before serving directory inventory", async () => {
    const handle = {
      queryPermission: vi.fn().mockResolvedValue("granted"),
    } as unknown as FileSystemDirectoryHandle
    const material = {
      id: "inventory-material-agent-import-pending",
      fullName: "PENDING-AGENT-IMPORT",
      description: "",
      packagingRemark: "",
      currentQuantity: 4,
      createdAt: "2026-07-27T00:00:00.000Z",
      updatedAt: "2026-07-27T00:00:00.000Z",
      archivedAt: null,
      labelBindings: [],
    }
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(handle)
    dataDirectoryServiceMocks.resolveDirectoryHandleFromDirectoryHandle.mockResolvedValue(
      {} as FileSystemDirectoryHandle
    )
    dataDirectoryServiceMocks.collectDirectoryFilesFromDirectoryHandle
      .mockResolvedValueOnce(
        new Map([
          [
            "inventory/agent-import-transactions/recover.json",
            JSON.stringify({
              schema: "tuckmark.agent-import-transaction.v1",
              writes: [
                {
                  relativePath: `inventory/materials/${material.id}.json`,
                  value: material,
                },
              ],
            }),
          ],
        ])
      )
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(
        new Map([[`inventory/materials/${material.id}.json`, JSON.stringify(material)]])
      )

    await expect(listInventoryMaterials()).resolves.toEqual([expect.objectContaining(material)])
    expect(dataDirectoryServiceMocks.writeTextFileToDirectoryHandle).toHaveBeenCalledWith(
      handle,
      `inventory/materials/${material.id}.json`,
      expect.any(String)
    )
    expect(dataDirectoryServiceMocks.removeEntryIfPresentFromDirectoryHandle).toHaveBeenCalledWith(
      expect.anything(),
      "recover.json"
    )
  })

  it("activates a demand, consumes reserved stock, and releases the remainder on cancel", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const material = await saveInventoryMaterial({
      fullName: "TPS62933DRLR",
      packageName: "SOT-583",
      labelBindings: [],
    })
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 10, note: "补货", actor: "web" },
    })

    const draft = await saveInventoryDemandDraft({
      name: "控制板打样",
      buildQuantity: 1,
      lines: [
        {
          materialId: material.id,
          fullName: material.fullName,
          packageName: material.packageName,
          baseQuantity: 5,
        },
      ],
    })
    expect(draft.status).toBe("draft")

    const active = await activateInventoryDemandById(draft.id, "web")
    expect(active.lines[0]?.activeReservedQuantity).toBe(5)
    const activeLineId = active.lines[0]?.id
    if (!activeLineId) throw new Error("missing active demand line")

    const consumed = await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: {
        kind: "out",
        quantity: 2,
        note: "领料",
        actor: "web",
        demandId: active.id,
        demandLineId: activeLineId,
      },
    })
    expect(consumed.material.currentQuantity).toBe(8)
    expect(consumed.demand?.lines[0]).toMatchObject({
      fulfilledQuantity: 2,
      activeReservedQuantity: 3,
    })

    const released = await adjustInventoryDemandReservation({
      demandId: active.id,
      lineId: activeLineId,
      delta: -1,
      actor: "web",
    })
    expect(released.lines[0]).toMatchObject({
      activeReservedQuantity: 2,
      releasedQuantity: 1,
    })

    await expect(
      applyInventoryMaterialAdjustment({
        materialId: material.id,
        input: { kind: "out", quantity: 7, note: "超额", actor: "web" },
      })
    ).rejects.toThrow(/已预留 2/)

    const cancelled = await cancelInventoryDemandById({ demandId: active.id, actor: "web" })
    expect(cancelled.status).toBe("cancelled")
    expect(cancelled.lines[0]).toMatchObject({
      activeReservedQuantity: 0,
      releasedQuantity: 3,
    })
    const demands = await listInventoryDemands()
    expect(demands[0]?.status).toBe("cancelled")
  })

  it("edits an active demand and requires confirmation before releasing reservations", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const material = await saveInventoryMaterial({
      fullName: "ACTIVE-EDIT-PART",
      labelBindings: [],
    })
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 10, note: "补货", actor: "web" },
    })
    const draft = await saveInventoryDemandDraft({
      name: "可编辑需求",
      buildQuantity: 2,
      lines: [
        {
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 2,
        },
      ],
    })
    const active = await activateInventoryDemandById(draft.id, "web")
    const line = active.lines[0]
    if (!line) throw new Error("missing active line")

    await expect(
      saveInventoryDemandDraft({
        id: active.id,
        name: active.name,
        buildQuantity: 1,
        lines: [
          {
            id: line.id,
            materialId: material.id,
            fullName: material.fullName,
            baseQuantity: 2,
          },
        ],
        actor: "web",
      })
    ).rejects.toThrow(/需要释放 2 个有效预留/)

    const reduced = await saveInventoryDemandDraft({
      id: active.id,
      name: active.name,
      buildQuantity: 1,
      lines: [
        {
          id: line.id,
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 2,
        },
      ],
      actor: "web",
      confirmReservationRelease: true,
    })
    expect(reduced.status).toBe("active")
    expect(reduced.lines[0]).toMatchObject({
      requiredQuantity: 2,
      activeReservedQuantity: 2,
      releasedQuantity: 2,
    })
  })

  it("preserves omitted demand metadata, source, createdAt, and overrides on browser-local update", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const draft = await saveInventoryDemandDraft({
      name: "元数据需求",
      source: "board.net",
      buildQuantity: 2,
      lines: [
        {
          fullName: "TPS62933DRLR",
          packageName: "SOT-583",
          description: "同步降压",
          deviceDetails: "- 输入 28V",
          baseQuantity: 2,
          quantityOverridden: true,
          requiredQuantity: 5,
        },
      ],
    })
    const line = draft.lines[0]
    if (!line) throw new Error("missing demand line")

    const preserved = await saveInventoryDemandDraft({
      id: draft.id,
      name: draft.name,
      lines: [{ id: line.id, fullName: line.fullName, baseQuantity: 2 }],
    })
    expect(preserved.createdAt).toBe(draft.createdAt)
    expect(preserved.source).toBe("board.net")
    expect(preserved.buildQuantity).toBe(2)
    expect(preserved.lines[0]).toMatchObject({
      packageName: "SOT-583",
      description: "同步降压",
      deviceDetails: "- 输入 28V",
      quantityOverridden: true,
      requiredQuantity: 5,
      createdAt: line.createdAt,
    })

    const cleared = await saveInventoryDemandDraft({
      id: draft.id,
      name: draft.name,
      source: null,
      buildQuantity: 2,
      lines: [
        {
          id: line.id,
          fullName: line.fullName,
          packageName: "",
          description: "",
          deviceDetails: "",
          baseQuantity: 2,
        },
      ],
    })
    expect(cleared.source).toBeNull()
    expect(cleared.lines[0]?.packageName).toBeUndefined()
    expect(cleared.lines[0]?.description).toBe("")
    expect(cleared.lines[0]?.deviceDetails).toBe("")
  })

  it("stores demand idempotency keys on creation and preserves them on update", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const draft = await saveInventoryDemandDraft({
      name: "幂等需求",
      idempotencyKey: "  approval-456  ",
      lines: [{ fullName: "TPS62933DRLR", baseQuantity: 1 }],
    })
    expect(draft.idempotencyKey).toBe("approval-456")
    expect((await readInventoryDemand(draft.id))?.idempotencyKey).toBe("approval-456")
    const line = draft.lines[0]
    if (!line) throw new Error("missing demand line")

    const updated = await saveInventoryDemandDraft({
      id: draft.id,
      name: draft.name,
      idempotencyKey: "overwrite-attempt",
      lines: [{ id: line.id, fullName: line.fullName, baseQuantity: 1 }],
    })
    expect(updated.idempotencyKey).toBe("approval-456")
    expect((await listInventoryDemands())[0]?.idempotencyKey).toBe("approval-456")
  })

  it("reuses an existing draft by idempotency key inside storage", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const first = await saveInventoryDemandDraft({
      name: "幂等需求",
      idempotencyKey: "approval-race",
      lines: [{ fullName: "TPS62933DRLR", baseQuantity: 1 }],
    })
    const second = await saveInventoryDemandDraft({
      name: "并发重试",
      idempotencyKey: "approval-race",
      lines: [{ fullName: "TPS62933DRLR", baseQuantity: 1 }],
    })
    expect(second.id).toBe(first.id)
    expect(await listInventoryDemands()).toHaveLength(1)
  })

  it("only normalizes duplicate-row import notes when the retry has a stable row", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const material = await saveInventoryMaterial({ fullName: "IMPORT-DUP-PART" })
    const baseNote = `批量导入 订单（IMPORT-DUP-PART / 数量 5 / 行 1 / 物料 ${material.id} / 批次 batch-dup）`
    const initialNote = `${baseNote.slice(0, -1)} / 批次行数 2）`
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 5, note: initialNote, actor: "assistant" },
    })
    const exact = await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 5, note: baseNote, actor: "assistant" },
      skipIfNote: baseNote,
      skipIfNoteMatch: "exact",
    })
    expect(exact.reused).toBeUndefined()
    expect((await listInventoryMaterials())[0]?.currentQuantity).toBe(10)

    const normalized = await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 5, note: baseNote, actor: "assistant" },
      skipIfNote: baseNote,
      skipIfNoteMatch: "normalized",
    })
    expect(normalized.reused).toBe(true)
    expect((await listInventoryMaterials())[0]?.currentQuantity).toBe(10)
  })

  it("does not reuse inbound notes for outbound adjustments", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const material = await saveInventoryMaterial({ fullName: "OUTBOUND-NOTE-PART" })
    const note = `批量导入 订单（OUTBOUND-NOTE-PART / 数量 5 / 行 1 / 物料 ${material.id} / 批次 batch-out）`
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 5, note, actor: "assistant" },
    })
    const result = await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "out", quantity: 2, note, actor: "assistant" },
      skipIfNote: note,
      skipIfNoteMatch: "exact",
    })
    expect(result.reused).toBeUndefined()
    expect(result.adjustment.kind).toBe("out")
    expect((await listInventoryMaterials())[0]?.currentQuantity).toBe(3)
  })

  it("preserves demand metadata and source when updating a data-directory draft", async () => {
    const handle = {
      queryPermission: vi.fn().mockResolvedValue("granted"),
    } as unknown as FileSystemDirectoryHandle
    const material = {
      id: "inventory-material-directory",
      fullName: "DIRECTORY-PART",
      description: "",
      deviceDetails: "",
      packagingRemark: "",
      currentQuantity: 0,
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T09:00:00.000Z",
      archivedAt: null,
      labelBindings: [],
    }
    const demand = {
      id: "inventory-demand-directory",
      name: "目录需求",
      source: "directory.net",
      idempotencyKey: "directory-key",
      buildQuantity: 2,
      status: "draft" as const,
      lines: [
        {
          id: "inventory-demand-line-directory",
          demandId: "inventory-demand-directory",
          materialId: material.id,
          fullName: material.fullName,
          packageName: "SOT-583",
          description: "目录说明",
          deviceDetails: "目录详情",
          baseQuantity: 2,
          quantityOverridden: true,
          requiredQuantity: 5,
          fulfilledQuantity: 0,
          activeReservedQuantity: 0,
          releasedQuantity: 0,
          createdAt: "2026-07-20T09:00:00.000Z",
          updatedAt: "2026-07-20T09:00:00.000Z",
        },
      ],
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T09:00:00.000Z",
    }
    const demandLine = demand.lines[0]
    if (!demandLine) throw new Error("missing demand line")
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(handle)
    dataDirectoryServiceMocks.resolveDirectoryHandleFromDirectoryHandle.mockImplementation(
      async (_handle: FileSystemDirectoryHandle, root: string) => {
        if (root === "inventory/agent-import-transactions" || root === "inventory/transactions") {
          throw Object.assign(new Error("missing"), { name: "NotFoundError" })
        }
        return {} as FileSystemDirectoryHandle
      }
    )
    dataDirectoryServiceMocks.collectDirectoryFilesFromDirectoryHandle.mockImplementation(
      async (_directory: FileSystemDirectoryHandle, root: string) => {
        if (root === "inventory/materials") {
          return new Map([[`inventory/materials/${material.id}.json`, JSON.stringify(material)]])
        }
        if (root === "inventory/demands") {
          return new Map([[`inventory/demands/${demand.id}.json`, JSON.stringify(demand)]])
        }
        return new Map()
      }
    )

    const preserved = await saveInventoryDemandDraft({
      id: demand.id,
      name: demand.name,
      idempotencyKey: "overwrite-attempt",
      buildQuantity: demand.buildQuantity,
      lines: [
        {
          id: demandLine.id,
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 2,
        },
      ],
    })
    expect(preserved.createdAt).toBe(demand.createdAt)
    expect(preserved.source).toBe("directory.net")
    expect(preserved.idempotencyKey).toBe("directory-key")
    expect(preserved.lines[0]).toMatchObject({
      packageName: "SOT-583",
      description: "目录说明",
      deviceDetails: "目录详情",
      quantityOverridden: true,
      requiredQuantity: 5,
      createdAt: demandLine.createdAt,
    })
    const firstWrite = dataDirectoryServiceMocks.writeTextFileToDirectoryHandle.mock.calls.find(
      ([, filePath]) => filePath === `inventory/demands/${demand.id}.json`
    )
    expect(firstWrite).toBeDefined()
    expect(JSON.parse(String(firstWrite?.[2]))).toMatchObject({
      source: "directory.net",
      idempotencyKey: "directory-key",
      createdAt: demand.createdAt,
      lines: [
        {
          packageName: "SOT-583",
          description: "目录说明",
          deviceDetails: "目录详情",
          quantityOverridden: true,
          requiredQuantity: 5,
        },
      ],
    })

    const cleared = await saveInventoryDemandDraft({
      id: demand.id,
      name: demand.name,
      source: null,
      buildQuantity: demand.buildQuantity,
      lines: [
        {
          id: demandLine.id,
          materialId: material.id,
          fullName: material.fullName,
          packageName: "",
          description: "",
          deviceDetails: "",
          baseQuantity: 2,
        },
      ],
    })
    expect(cleared.source).toBeNull()
    expect(cleared.lines[0]?.packageName).toBeUndefined()
    expect(cleared.lines[0]?.description).toBe("")
    expect(cleared.lines[0]?.deviceDetails).toBe("")

    const created = await saveInventoryDemandDraft({
      name: "新目录需求",
      idempotencyKey: "new-directory-key",
      lines: [{ fullName: "DIRECTORY-PART", baseQuantity: 1 }],
    })
    expect(created.idempotencyKey).toBe("new-directory-key")
    const createdWrite = dataDirectoryServiceMocks.writeTextFileToDirectoryHandle.mock.calls.find(
      ([, filePath]) => filePath === `inventory/demands/${created.id}.json`
    )
    expect(createdWrite).toBeDefined()
    expect(JSON.parse(String(createdWrite?.[2]))).toMatchObject({
      idempotencyKey: "new-directory-key",
    })
  })

  it("auto-completes an active demand after an edit leaves every line fulfilled", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const material = await saveInventoryMaterial({
      fullName: "AUTO-COMPLETE-PART",
      labelBindings: [],
    })
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 10, note: "补货", actor: "web" },
    })
    const draft = await saveInventoryDemandDraft({
      name: "自动完成需求",
      buildQuantity: 1,
      lines: [{ materialId: material.id, fullName: material.fullName, baseQuantity: 6 }],
    })
    const active = await activateInventoryDemandById(draft.id, "web")
    const line = active.lines[0]
    if (!line) throw new Error("missing active demand line")
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: {
        kind: "out",
        quantity: 2,
        note: "领料",
        actor: "web",
        demandId: active.id,
        demandLineId: line.id,
      },
    })
    const completed = await saveInventoryDemandDraft({
      id: active.id,
      name: active.name,
      buildQuantity: 1,
      lines: [
        {
          id: line.id,
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 6,
          quantityOverridden: true,
          requiredQuantity: 2,
        },
      ],
      actor: "web",
      confirmReservationRelease: true,
    })
    expect(completed.status).toBe("completed")
    expect(completed.lines[0]).toMatchObject({
      fulfilledQuantity: 2,
      activeReservedQuantity: 0,
      releasedQuantity: 4,
    })
  })

  it("rejects demand links on non-out adjustments without writing inventory", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const material = await saveInventoryMaterial({
      fullName: "LINK-VALIDATION-PART",
      labelBindings: [],
    })
    const draft = await saveInventoryDemandDraft({
      name: "链接校验需求",
      lines: [{ materialId: material.id, fullName: material.fullName, baseQuantity: 1 }],
    })
    const line = draft.lines[0]
    if (!line) throw new Error("missing demand line")
    await expect(
      applyInventoryMaterialAdjustment({
        materialId: material.id,
        input: {
          kind: "in",
          quantity: 1,
          note: "",
          actor: "web",
          demandId: draft.id,
          demandLineId: line.id,
        } as unknown as Parameters<typeof applyInventoryMaterialAdjustment>[0]["input"],
      })
    ).rejects.toThrow(/只有出库可以关联需求行/)
    expect(await listInventoryAdjustments(material.id)).toHaveLength(0)
    expect((await listInventoryMaterials())[0]?.currentQuantity).toBe(0)
  })

  it("rejects invalid demand reservation aggregates in browser-local demand reads", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    await expect(listInventoryDemands()).resolves.toEqual([])
    const material = await saveInventoryMaterial({
      fullName: "LOCAL-AGGREGATE-PART",
      labelBindings: [],
    })
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 2, note: "", actor: "web" },
    })
    const draft = await saveInventoryDemandDraft({
      name: "本地聚合校验",
      lines: [{ materialId: material.id, fullName: material.fullName, baseQuantity: 5 }],
    })
    const active = await activateInventoryDemandById(draft.id, "web")
    expect(active.lines[0]?.activeReservedQuantity).toBe(2)

    const snapshot = readBrowserLocalInventorySnapshot()
    writeBrowserLocalInventorySnapshot({
      ...snapshot,
      demands: snapshot.demands.map((demand) => ({
        ...demand,
        lines: demand.lines.map((line) => ({ ...line, activeReservedQuantity: 3 })),
      })),
    })
    await expect(listInventoryDemands()).rejects.toThrow(/有效预留超过当前库存/)
    await expect(readInventoryDemand(active.id)).rejects.toThrow(/有效预留超过当前库存/)
  })

  it("rejects invalid demand reservation aggregates in data-directory demand reads", async () => {
    const handle = {
      queryPermission: vi.fn().mockResolvedValue("granted"),
    } as unknown as FileSystemDirectoryHandle
    const material = {
      id: "inventory-material-directory-aggregate",
      fullName: "DIRECTORY-AGGREGATE-PART",
      description: "",
      deviceDetails: "",
      packagingRemark: "",
      currentQuantity: 2,
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T09:00:00.000Z",
      archivedAt: null,
      labelBindings: [],
    }
    const demand = {
      id: "inventory-demand-directory-aggregate",
      name: "目录聚合校验",
      buildQuantity: 1,
      status: "active" as const,
      lines: [
        {
          id: "inventory-demand-line-directory-aggregate",
          demandId: "inventory-demand-directory-aggregate",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 5,
          requiredQuantity: 5,
          fulfilledQuantity: 0,
          activeReservedQuantity: 3,
          releasedQuantity: 0,
          createdAt: "2026-07-20T09:00:00.000Z",
          updatedAt: "2026-07-20T09:00:00.000Z",
        },
      ],
      createdAt: "2026-07-20T09:00:00.000Z",
      updatedAt: "2026-07-20T09:00:00.000Z",
    }
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(handle)
    dataDirectoryServiceMocks.resolveDirectoryHandleFromDirectoryHandle.mockImplementation(
      async (_handle: FileSystemDirectoryHandle, root: string) => {
        if (root === "inventory/agent-import-transactions" || root === "inventory/transactions") {
          throw Object.assign(new Error("missing"), { name: "NotFoundError" })
        }
        return {} as FileSystemDirectoryHandle
      }
    )
    dataDirectoryServiceMocks.collectDirectoryFilesFromDirectoryHandle.mockImplementation(
      async (_directory: FileSystemDirectoryHandle, root: string) => {
        if (root === "inventory/materials") {
          return new Map([[`inventory/materials/${material.id}.json`, JSON.stringify(material)]])
        }
        if (root === "inventory/demands") {
          return new Map([[`inventory/demands/${demand.id}.json`, JSON.stringify(demand)]])
        }
        return new Map()
      }
    )

    await expect(listInventoryDemands()).rejects.toThrow(/有效预留超过当前库存/)
    await expect(readInventoryDemand(demand.id)).rejects.toThrow(/有效预留超过当前库存/)
  })

  it("serializes concurrent demand activation and linked outbound consumption", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    const material = await saveInventoryMaterial({
      fullName: "CONCURRENT-PART",
      labelBindings: [],
    })
    await applyInventoryMaterialAdjustment({
      materialId: material.id,
      input: { kind: "in", quantity: 10, note: "补货", actor: "web" },
    })
    const draft = await saveInventoryDemandDraft({
      name: "并发需求",
      buildQuantity: 1,
      lines: [{ materialId: material.id, fullName: material.fullName, baseQuantity: 5 }],
    })

    const activations = await Promise.allSettled([
      activateInventoryDemandById(draft.id, "tab-a"),
      activateInventoryDemandById(draft.id, "tab-b"),
    ])
    expect(activations.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    const active = activations.find((result) => result.status === "fulfilled")
    if (!active || active.status !== "fulfilled") throw new Error("activation failed")
    const line = active.value.lines[0]
    if (!line) throw new Error("missing demand line")
    expect(line.activeReservedQuantity).toBe(5)

    const adjustments = await Promise.all([
      applyInventoryMaterialAdjustment({
        materialId: material.id,
        input: {
          kind: "out",
          quantity: 2,
          note: "",
          actor: "tab-a",
          demandId: active.value.id,
          demandLineId: line.id,
        },
      }),
      applyInventoryMaterialAdjustment({
        materialId: material.id,
        input: {
          kind: "out",
          quantity: 2,
          note: "",
          actor: "tab-b",
          demandId: active.value.id,
          demandLineId: line.id,
        },
      }),
    ])
    expect(adjustments.map((entry) => entry.material.currentQuantity).sort()).toEqual([6, 8])
    const demands = await listInventoryDemands()
    expect(demands[0]?.lines[0]).toMatchObject({
      fulfilledQuantity: 4,
      activeReservedQuantity: 1,
      releasedQuantity: 0,
    })
    expect((await listInventoryMaterials())[0]?.currentQuantity).toBe(6)
  })
})
