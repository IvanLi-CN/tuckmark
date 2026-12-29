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
  activateInventoryDemandById,
  adjustInventoryDemandReservation,
  applyInventoryMaterialAdjustment,
  applyInventoryMaterialBatch,
  cancelInventoryDemandById,
  listInventoryAdjustments,
  listInventoryDemands,
  listInventoryMaterials,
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

  it("commits a material batch atomically and rolls back on a duplicate name", async () => {
    dataDirectoryServiceMocks.loadConfiguredDataDirectoryHandle.mockResolvedValue(null)
    await expect(
      applyInventoryMaterialBatch([
        { material: { fullName: "BATCH-A" }, inboundQuantity: 4, note: "网表", actor: "assistant" },
        { material: { fullName: "BATCH-A" } },
      ])
    ).rejects.toThrow(/已存在/)
    expect(await listInventoryMaterials()).toEqual([])
    expect(await listInventoryAdjustments()).toEqual([])

    const results = await applyInventoryMaterialBatch([
      { material: { fullName: "BATCH-A" }, inboundQuantity: 4, note: "网表", actor: "assistant" },
      { material: { fullName: "BATCH-B" }, inboundQuantity: null },
    ])
    expect(results).toEqual([
      { id: expect.any(String), fullName: "BATCH-A", currentQuantity: 4 },
      { id: expect.any(String), fullName: "BATCH-B", currentQuantity: 0 },
    ])
    expect(await listInventoryMaterials()).toHaveLength(2)
    expect(await listInventoryAdjustments()).toHaveLength(1)
  })
})
