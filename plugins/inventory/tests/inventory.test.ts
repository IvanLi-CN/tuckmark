import { describe, expect, it } from "vitest"

import {
  activateInventoryDemand,
  adjustInventoryDemandLineReservation,
  applyInventoryAdjustment,
  buildInventoryTemplateInput,
  cancelInventoryDemand,
  createInventoryDemandDraft,
  ensureInventoryMaterialActive,
  ensureInventoryMaterialDeletionAllowed,
  getInventoryAvailableQuantity,
  InventoryDemandConfirmationRequiredError,
  inventoryMaterialSchema,
  updateInventoryDemand,
} from "../src/inventory.js"

describe("inventory plugin", () => {
  const material = inventoryMaterialSchema.parse({
    id: "material-1",
    fullName: "TPS62933DRLR",
    baseName: "TPS62933",
    variantName: "DRLR",
    packageName: "SOT-583",
    description: "同步降压 28V",
    deviceDetails: "- 输入范围：4.5V 至 28V\n- 输出：3.3V",
    matrixCode: "DM-001",
    packagingRemark: "半卷",
    currentQuantity: 12,
    createdAt: "2026-07-20T00:00:00.000Z",
    updatedAt: "2026-07-20T00:00:00.000Z",
    labelBindings: [],
  })

  it("maps inventory fields into template input defaults", () => {
    const input = buildInventoryTemplateInput(material, {
      id: "binding-1",
      templateSource: "system",
      templateId: "component-bin-sot23",
      templateName: "Component Bin SOT-23",
      printQuantity: 1,
      fieldOverrides: {
        remark: "手动覆盖",
      },
      createdAt: "2026-07-20T00:00:00.000Z",
      updatedAt: "2026-07-20T00:00:00.000Z",
    })

    expect(input).toMatchObject({
      fullName: "TPS62933DRLR",
      model: "TPS62933DRLR",
      package: "SOT-583",
      remark: "手动覆盖",
      deviceDetails: "- 输入范围：4.5V 至 28V\n- 输出：3.3V",
      quantity: "12",
      currentQuantity: "12",
    })
  })

  it("reads pre-existing material records with an empty device-details string", () => {
    const legacy = inventoryMaterialSchema.parse({
      ...material,
      deviceDetails: undefined,
    })

    expect(legacy.deviceDetails).toBe("")
  })

  it("preserves unknown fields from legacy material records", () => {
    const legacy = inventoryMaterialSchema.parse({
      ...material,
      legacyMetadata: { source: "pre-v1" },
    })

    expect(legacy).toMatchObject({ legacyMetadata: { source: "pre-v1" } })
  })

  it("applies correction adjustments using an absolute target quantity", () => {
    const result = applyInventoryAdjustment({
      material,
      input: {
        kind: "correction",
        targetQuantity: 8,
        note: "盘点",
        actor: "cli",
      },
      adjustmentId: "adj-1",
    })

    expect(result.material.currentQuantity).toBe(8)
    expect(result.adjustment).toMatchObject({
      kind: "correction",
      quantityDelta: -4,
      quantityAfter: 8,
      targetQuantity: 8,
    })
  })

  it("blocks hard deletion when archived materials still have adjustment history", () => {
    expect(() =>
      ensureInventoryMaterialDeletionAllowed({
        material: {
          ...material,
          archivedAt: "2026-07-20T12:00:00.000Z",
        },
        adjustments: [
          {
            id: "adj-1",
            materialId: material.id,
            kind: "in",
            quantityDelta: 1,
            targetQuantity: null,
            quantityAfter: 13,
            note: "",
            actor: "web",
            createdAt: "2026-07-20T12:00:00.000Z",
          },
        ],
      })
    ).toThrow("已有库存流水的物料只能归档，不能彻底删除。")
  })

  it("blocks archived materials from further stock operations", () => {
    expect(() =>
      ensureInventoryMaterialActive(
        {
          ...material,
          archivedAt: "2026-07-20T12:00:00.000Z",
        },
        "调整库存"
      )
    ).toThrow("已归档物料不能调整库存，请先恢复。")
  })

  it("activates a demand, reserves stock, consumes a linked outbound, and releases on cancel", () => {
    const draft = createInventoryDemandDraft({
      id: "demand-1",
      name: "测试需求",
      buildQuantity: 2,
      lines: [
        {
          id: "demand-line-1",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 3,
        },
      ],
      createdAt: "2026-07-20T01:00:00.000Z",
    })
    expect(draft.lines[0]?.requiredQuantity).toBe(6)

    const active = activateInventoryDemand({
      demand: draft,
      materials: [material],
      demands: [draft],
      actor: "web",
      now: "2026-07-20T01:01:00.000Z",
    })
    expect(active.status).toBe("active")
    expect(active.lines[0]?.activeReservedQuantity).toBe(6)
    expect(getInventoryAvailableQuantity(material, [active])).toBe(6)
    const activeLineId = active.lines[0]?.id
    if (!activeLineId) throw new Error("missing active demand line")

    const consumed = applyInventoryAdjustment({
      material,
      input: {
        kind: "out",
        quantity: 2,
        note: "领料",
        actor: "web",
        demandId: active.id,
        demandLineId: activeLineId,
        createdAt: "2026-07-20T01:02:00.000Z",
      },
      adjustmentId: "adj-demand-1",
      demands: [active],
      demand: active,
    })
    expect(consumed.material.currentQuantity).toBe(10)
    expect(consumed.adjustment).toMatchObject({
      demandId: active.id,
      demandLineId: activeLineId,
      quantityDelta: -2,
    })
    const consumedDemand = consumed.demand
    if (!consumedDemand) throw new Error("missing consumed demand")
    expect(consumedDemand.lines[0]).toMatchObject({
      fulfilledQuantity: 2,
      activeReservedQuantity: 4,
    })
    expect(getInventoryAvailableQuantity(consumed.material, [consumedDemand])).toBe(6)

    expect(() =>
      applyInventoryAdjustment({
        material: consumed.material,
        input: { kind: "out", quantity: 7, note: "超额", actor: "web" },
        adjustmentId: "adj-over",
        demands: [consumedDemand],
      })
    ).toThrow(/已预留 4/)
    expect(() =>
      applyInventoryAdjustment({
        material: consumed.material,
        input: { kind: "correction", targetQuantity: 3, note: "盘点", actor: "web" },
        adjustmentId: "adj-correction",
        demands: [consumedDemand],
      })
    ).toThrow(/低于已预留 4/)

    const released = adjustInventoryDemandLineReservation({
      demand: consumedDemand,
      lineId: activeLineId,
      delta: -2,
      materials: [consumed.material],
      demands: [consumedDemand],
      actor: "web",
      now: "2026-07-20T01:03:00.000Z",
    })
    expect(released.lines[0]).toMatchObject({
      activeReservedQuantity: 2,
      releasedQuantity: 2,
    })

    const cancelled = cancelInventoryDemand({
      demand: released,
      actor: "web",
      now: "2026-07-20T01:04:00.000Z",
    })
    expect(cancelled.status).toBe("cancelled")
    expect(cancelled.lines[0]).toMatchObject({
      activeReservedQuantity: 0,
      releasedQuantity: 4,
      fulfilledQuantity: 2,
    })
    expect(getInventoryAvailableQuantity(consumed.material, [cancelled])).toBe(10)
  })

  it("auto-completes a demand when every line is fulfilled", () => {
    const smallMaterial = { ...material, currentQuantity: 5 }
    const draft = createInventoryDemandDraft({
      id: "demand-2",
      name: "整单完成",
      lines: [
        {
          id: "demand-line-2",
          materialId: smallMaterial.id,
          fullName: smallMaterial.fullName,
          baseQuantity: 5,
        },
      ],
      createdAt: "2026-07-20T02:00:00.000Z",
    })
    const active = activateInventoryDemand({
      demand: draft,
      materials: [smallMaterial],
      demands: [draft],
      actor: "web",
      now: "2026-07-20T02:01:00.000Z",
    })
    const activeLineId = active.lines[0]?.id
    if (!activeLineId) throw new Error("missing active demand line")
    const result = applyInventoryAdjustment({
      material: smallMaterial,
      input: {
        kind: "out",
        quantity: 5,
        note: "整单领料",
        actor: "web",
        demandId: active.id,
        demandLineId: activeLineId,
        createdAt: "2026-07-20T02:02:00.000Z",
      },
      adjustmentId: "adj-demand-2",
      demands: [active],
      demand: active,
    })
    expect(result.demand?.status).toBe("completed")
    expect(result.demand?.lines[0]).toMatchObject({
      fulfilledQuantity: 5,
      activeReservedQuantity: 0,
    })
  })

  it("rejects duplicate material lines in one demand", () => {
    expect(() =>
      createInventoryDemandDraft({
        id: "demand-3",
        name: "重复物料",
        lines: [
          { id: "line-a", materialId: material.id, fullName: material.fullName, baseQuantity: 1 },
          { id: "line-b", materialId: material.id, fullName: material.fullName, baseQuantity: 1 },
        ],
      })
    ).toThrow(/同一物料只能绑定一条需求行/)
  })

  it("edits active demand quantities, overrides, and requires confirmation to release reservations", () => {
    const draft = createInventoryDemandDraft({
      id: "demand-edit",
      name: "可编辑需求",
      buildQuantity: 2,
      lines: [
        {
          id: "demand-edit-line-1",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 3,
        },
      ],
    })
    const active = activateInventoryDemand({
      demand: draft,
      materials: [material],
      demands: [draft],
      actor: "web",
      now: "2026-07-20T03:00:00.000Z",
    })
    expect(active.lines[0]?.requiredQuantity).toBe(6)
    expect(active.lines[0]?.activeReservedQuantity).toBe(6)

    const input = {
      id: "demand-edit-line-1",
      materialId: material.id,
      fullName: material.fullName,
      baseQuantity: 3,
    }
    expect(() =>
      updateInventoryDemand({
        demand: active,
        buildQuantity: 1,
        lines: [input],
        materials: [material],
        demands: [active],
        actor: "web",
        now: "2026-07-20T03:01:00.000Z",
      })
    ).toThrow(InventoryDemandConfirmationRequiredError)

    const reduced = updateInventoryDemand({
      demand: active,
      buildQuantity: 1,
      lines: [input],
      materials: [material],
      demands: [active],
      actor: "web",
      now: "2026-07-20T03:01:00.000Z",
      confirmReservationRelease: true,
    })
    expect(reduced.lines[0]).toMatchObject({
      requiredQuantity: 3,
      activeReservedQuantity: 3,
      releasedQuantity: 3,
      lastReservationChangedBy: "web",
    })

    const overridden = updateInventoryDemand({
      demand: reduced,
      buildQuantity: 3,
      lines: [{ ...input, quantityOverridden: true, requiredQuantity: 5 }],
      materials: [material],
      demands: [reduced],
      actor: "web",
      now: "2026-07-20T03:02:00.000Z",
    })
    expect(overridden.lines[0]).toMatchObject({
      quantityOverridden: true,
      requiredQuantity: 5,
      activeReservedQuantity: 3,
    })

    const cleared = updateInventoryDemand({
      demand: overridden,
      buildQuantity: 3,
      lines: [{ ...input, quantityOverridden: false }],
      materials: [material],
      demands: [overridden],
      actor: "web",
      now: "2026-07-20T03:03:00.000Z",
    })
    expect(cleared.lines[0]).toMatchObject({
      quantityOverridden: false,
      requiredQuantity: 9,
      activeReservedQuantity: 3,
    })
  })

  it("rebinds an active line only when it has no consumption and releases its reservation", () => {
    const other = inventoryMaterialSchema.parse({
      ...material,
      id: "material-2",
      fullName: "SECOND-PART",
      currentQuantity: 4,
    })
    const draft = createInventoryDemandDraft({
      id: "demand-rebind",
      name: "改绑需求",
      lines: [
        {
          id: "demand-rebind-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 2,
        },
      ],
    })
    const active = activateInventoryDemand({
      demand: draft,
      materials: [material, other],
      demands: [draft],
      actor: "web",
      now: "2026-07-20T04:00:00.000Z",
    })
    expect(active.lines[0]?.activeReservedQuantity).toBe(2)
    expect(() =>
      updateInventoryDemand({
        demand: active,
        lines: [
          {
            id: "demand-rebind-line",
            materialId: other.id,
            fullName: other.fullName,
            baseQuantity: 2,
          },
        ],
        materials: [material, other],
        demands: [active],
        actor: "web",
      })
    ).toThrow(InventoryDemandConfirmationRequiredError)
    const rebound = updateInventoryDemand({
      demand: active,
      lines: [
        {
          id: "demand-rebind-line",
          materialId: other.id,
          fullName: other.fullName,
          baseQuantity: 2,
        },
      ],
      materials: [material, other],
      demands: [active],
      actor: "web",
      confirmReservationRelease: true,
      now: "2026-07-20T04:01:00.000Z",
    })
    expect(rebound.lines[0]).toMatchObject({
      materialId: other.id,
      activeReservedQuantity: 0,
      releasedQuantity: 2,
    })
  })

  it("auto-completes an active demand after an edit leaves every line fulfilled", () => {
    const draft = createInventoryDemandDraft({
      id: "demand-auto-complete",
      name: "编辑后自动完成",
      lines: [
        {
          id: "demand-auto-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 6,
        },
      ],
    })
    const active = activateInventoryDemand({
      demand: draft,
      materials: [material],
      demands: [draft],
      actor: "web",
      now: "2026-07-20T05:00:00.000Z",
    })
    const consumed = applyInventoryAdjustment({
      material,
      input: {
        kind: "out",
        quantity: 2,
        demandId: active.id,
        demandLineId: "demand-auto-line",
        note: "领料",
        actor: "web",
      },
      adjustmentId: "adjustment-auto-complete",
      demands: [active],
      demand: active,
    })
    const updated = updateInventoryDemand({
      demand: consumed.demand ?? active,
      lines: [
        {
          id: "demand-auto-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 6,
          quantityOverridden: true,
          requiredQuantity: 2,
        },
      ],
      materials: [material],
      demands: [consumed.demand ?? active],
      actor: "web",
      confirmReservationRelease: true,
      now: "2026-07-20T05:01:00.000Z",
    })
    expect(updated.status).toBe("completed")
    expect(updated.lines[0]).toMatchObject({
      fulfilledQuantity: 2,
      activeReservedQuantity: 0,
      releasedQuantity: 4,
    })
  })

  it("rejects demand links on non-out adjustments", () => {
    expect(() =>
      applyInventoryAdjustment({
        material,
        input: {
          kind: "in",
          quantity: 1,
          note: "",
          actor: "test",
          demandId: "demand-1",
          demandLineId: "line-1",
        } as unknown as Parameters<typeof applyInventoryAdjustment>[0]["input"],
        adjustmentId: "adjustment-invalid-link",
      })
    ).toThrow(/只有出库可以关联需求行/)
  })

  it("preserves omitted demand line metadata on update while allowing explicit clearing", () => {
    const draft = createInventoryDemandDraft({
      id: "demand-metadata",
      name: "保留元数据",
      source: "board.net",
      buildQuantity: 2,
      lines: [
        {
          id: "demand-metadata-line",
          materialId: material.id,
          fullName: material.fullName,
          packageName: "SOT-583",
          description: "同步降压",
          deviceDetails: "- 输入 28V",
          baseQuantity: 2,
          quantityOverridden: true,
          requiredQuantity: 5,
        },
      ],
      createdAt: "2026-07-20T06:00:00.000Z",
    })
    const preserved = updateInventoryDemand({
      demand: draft,
      lines: [
        {
          id: "demand-metadata-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 2,
        },
      ],
      materials: [material],
      demands: [draft],
      actor: "web",
      now: "2026-07-20T06:01:00.000Z",
    })
    expect(preserved.createdAt).toBe(draft.createdAt)
    expect(preserved.source).toBe("board.net")
    expect(preserved.lines[0]).toMatchObject({
      packageName: "SOT-583",
      description: "同步降压",
      deviceDetails: "- 输入 28V",
      quantityOverridden: true,
      requiredQuantity: 5,
      createdAt: draft.lines[0]?.createdAt,
    })

    const cleared = updateInventoryDemand({
      demand: preserved,
      source: null,
      lines: [
        {
          id: "demand-metadata-line",
          materialId: material.id,
          fullName: material.fullName,
          packageName: "",
          description: "",
          deviceDetails: "",
          baseQuantity: 2,
        },
      ],
      materials: [material],
      demands: [preserved],
      actor: "web",
      now: "2026-07-20T06:02:00.000Z",
    })
    expect(cleared.source).toBeNull()
    expect(cleared.lines[0]?.packageName).toBeUndefined()
    expect(cleared.lines[0]?.description).toBe("")
    expect(cleared.lines[0]?.deviceDetails).toBe("")
  })

  it("preserves omitted buildQuantity while applying explicit buildQuantity updates", () => {
    const draft = createInventoryDemandDraft({
      id: "demand-build-quantity",
      name: "build 数量",
      buildQuantity: 2,
      lines: [
        {
          id: "demand-build-quantity-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 3,
        },
      ],
      createdAt: "2026-07-20T06:03:00.000Z",
    })
    const preserved = updateInventoryDemand({
      demand: draft,
      lines: [
        {
          id: "demand-build-quantity-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 3,
        },
      ],
      materials: [material],
      demands: [draft],
      actor: "web",
      now: "2026-07-20T06:04:00.000Z",
    })
    expect(preserved.buildQuantity).toBe(2)
    expect(preserved.lines[0]?.requiredQuantity).toBe(6)

    const scaled = updateInventoryDemand({
      demand: preserved,
      buildQuantity: 3,
      lines: [
        {
          id: "demand-build-quantity-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 3,
        },
      ],
      materials: [material],
      demands: [preserved],
      actor: "web",
      now: "2026-07-20T06:05:00.000Z",
    })
    expect(scaled.buildQuantity).toBe(3)
    expect(scaled.lines[0]?.requiredQuantity).toBe(9)
  })

  it("stores an idempotency key on draft creation and preserves it across updates and activation", () => {
    const draft = createInventoryDemandDraft({
      id: "demand-idempotency",
      name: "幂等需求",
      idempotencyKey: "  approval-123  ",
      buildQuantity: 2,
      lines: [
        {
          id: "demand-idempotency-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 3,
        },
      ],
      createdAt: "2026-07-20T06:06:00.000Z",
    })
    expect(draft.idempotencyKey).toBe("approval-123")

    const withoutKey = createInventoryDemandDraft({
      id: "demand-without-idempotency",
      name: "无幂等需求",
      idempotencyKey: "   ",
      lines: [],
    })
    expect(withoutKey.idempotencyKey).toBeUndefined()

    const updated = updateInventoryDemand({
      demand: draft,
      lines: [
        {
          id: "demand-idempotency-line",
          materialId: material.id,
          fullName: material.fullName,
          baseQuantity: 3,
        },
      ],
      materials: [material],
      demands: [draft],
      actor: "web",
      now: "2026-07-20T06:07:00.000Z",
    })
    expect(updated.idempotencyKey).toBe("approval-123")

    const active = activateInventoryDemand({
      demand: updated,
      materials: [material],
      demands: [updated],
      actor: "web",
      now: "2026-07-20T06:08:00.000Z",
    })
    expect(active.idempotencyKey).toBe("approval-123")
  })
})
