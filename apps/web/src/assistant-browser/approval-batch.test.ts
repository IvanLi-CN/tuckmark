import { describe, expect, it, vi } from "vitest"

import {
  buildInventoryImportBatch,
  describeVerdicts,
  INVENTORY_IMPORT_MAX_ITEMS,
  inventoryItemId,
  readInventoryImportItems,
  readInventoryImportSource,
  runInventoryImport,
  runInventoryImportBatch,
  tallyVerdicts,
} from "./approval-batch.js"

function material(fullName: string, extra: Record<string, unknown> = {}) {
  return { fullName, ...extra }
}

describe("inventory import batch", () => {
  it("parses items, trims text, and drops empty fields", () => {
    const items = readInventoryImportItems({
      source: "  订单数据 (3).xlsx ",
      items: [
        { id: "3317052433232025576", fullName: " TPS62933DRLR ", packageName: " SOT-583" },
        material("TPD4E05U06DQAR"),
      ],
    })
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: "3317052433232025576",
      fullName: "TPS62933DRLR",
      packageName: "SOT-583",
      baseName: "",
    })
    expect(readInventoryImportSource({ source: "  订单数据 (3).xlsx " })).toBe("订单数据 (3).xlsx")
    expect(readInventoryImportSource({})).toBeNull()
  })

  it("rejects an empty batch, an oversized batch, and a nameless row", () => {
    expect(() => readInventoryImportItems({ items: [] })).toThrow("至少需要 1 个")
    expect(() =>
      readInventoryImportItems({
        items: Array.from({ length: INVENTORY_IMPORT_MAX_ITEMS + 1 }, (_, index) =>
          material(`物料-${index}`)
        ),
      })
    ).toThrow("最多导入")
    expect(() => readInventoryImportItems({ items: [material("  ")] })).toThrow("缺少 fullName")
    expect(() => readInventoryImportItems({ items: ["not-an-object"] })).toThrow("不是对象")
  })

  it("reads a positive quantity and rejects values that cannot be stock", () => {
    const [item] = readInventoryImportItems({
      items: [material("TPS62933DRLR", { quantity: "39" })],
    })
    expect(item?.quantity).toBe(39)
    expect(readInventoryImportItems({ items: [material("TPS62933DRLR")] })[0]?.quantity).toBeNull()
    expect(() =>
      readInventoryImportItems({ items: [material("TPS62933DRLR", { quantity: 0 })] })
    ).toThrow("quantity 必须是正整数")
    expect(() =>
      readInventoryImportItems({ items: [material("TPS62933DRLR", { quantity: 1.5 })] })
    ).toThrow("quantity 必须是正整数")
    expect(() =>
      readInventoryImportItems({ items: [material("TPS62933DRLR", { quantity: "many" })] })
    ).toThrow("quantity 必须是正整数")
    expect(() =>
      readInventoryImportItems({ items: [material("TPS62933DRLR", { quantity: "0x10" })] })
    ).toThrow("quantity 必须是正整数")
    expect(() =>
      readInventoryImportItems({ items: [material("TPS62933DRLR", { quantity: "1e2" })] })
    ).toThrow("quantity 必须是正整数")
    expect(() =>
      readInventoryImportItems({
        items: [material("TPS62933DRLR", { quantity: Number.MAX_SAFE_INTEGER + 1 })],
      })
    ).toThrow("quantity 必须是正整数")
  })

  it("builds one row per item with a stable id and every non-empty field", () => {
    const batch = buildInventoryImportBatch(
      readInventoryImportItems({
        items: [
          material("TPS62933DRLR", {
            baseName: "TPS62933DRLR",
            packageName: "SOT-583",
            variantName: "原装正品",
          }),
        ],
      }),
      "订单数据 (3).xlsx"
    )
    expect(batch.kind).toBe("inventory-import")
    expect(batch.source).toBe("订单数据 (3).xlsx")
    expect(batch.items).toEqual([
      {
        id: inventoryItemId(0),
        label: "TPS62933DRLR",
        detail: "TPS62933DRLR · SOT-583 · 原装正品",
        fields: {
          fullName: "TPS62933DRLR",
          baseName: "TPS62933DRLR",
          packageName: "SOT-583",
          variantName: "原装正品",
        },
      },
    ])
  })

  it("shows the inbound quantity on the approval row", () => {
    const batch = buildInventoryImportBatch(
      readInventoryImportItems({
        items: [material("TPS62933DRLR", { packageName: "SOT-583", quantity: 39 })],
      }),
      null
    )
    expect(batch.items[0]?.fields).toMatchObject({ quantity: "39" })
    expect(batch.items[0]?.detail).toContain("数量 39")
  })

  it("counts unmarked rows as add", () => {
    const batch = buildInventoryImportBatch(
      readInventoryImportItems({ items: [material("A"), material("B"), material("C")] }),
      null
    )
    expect(tallyVerdicts(batch.items, [])).toEqual({ add: 3, skip: 0, problem: 0 })
    expect(
      tallyVerdicts(batch.items, [
        { itemId: "item-0", decision: "skip", reason: null },
        { itemId: "item-1", decision: "problem", reason: "封装不符" },
      ])
    ).toEqual({ add: 1, skip: 1, problem: 1 })
  })

  it("saves only add rows and hands skipped rows back with their reason", async () => {
    const items = readInventoryImportItems({
      items: [material("A"), material("B"), material("C")],
    })
    const save = vi.fn(async (item: { fullName: string }) => ({
      id: `material-${item.fullName}`,
      fullName: item.fullName,
    }))
    const outcome = await runInventoryImport(
      items,
      [
        { itemId: "item-0", decision: "skip", reason: "  重复型号  " },
        { itemId: "item-1", decision: "problem", reason: null },
        { itemId: "item-2", decision: "add", reason: null },
      ],
      save
    )
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]?.[0]).toMatchObject({ fullName: "C" })
    expect(outcome.saved).toEqual([{ id: "material-C", fullName: "C", quantity: null }])
    expect(outcome.skipped).toEqual([{ label: "A", reason: "重复型号" }])
    expect(outcome.problems).toEqual([{ label: "B", reason: null }])
  })

  it("writes rows the user left at their default as add", async () => {
    const items = readInventoryImportItems({ items: [material("A"), material("B")] })
    const save = vi.fn(async (item: { fullName: string }) => ({
      id: `material-${item.fullName}`,
      fullName: item.fullName,
    }))
    const outcome = await runInventoryImport(
      items,
      [{ itemId: "item-0", decision: "skip", reason: null }],
      save
    )
    // An unmarked row counts as add in the tally and in the card, so the write
    // has to agree instead of refusing the row the user never touched.
    expect(save).toHaveBeenCalledTimes(1)
    expect(outcome.saved).toEqual([{ id: "material-B", fullName: "B", quantity: null }])
    expect(outcome.skipped).toEqual([{ label: "A", reason: null }])
  })

  it("adds the inbound quantity after saving a row", async () => {
    const items = readInventoryImportItems({
      items: [material("TPS62933DRLR", { quantity: 39 })],
    })
    const save = vi.fn(async (item: { fullName: string }) => ({
      id: `material-${item.fullName}`,
      fullName: item.fullName,
    }))
    const restock = vi.fn(async (_item: unknown, stored: { id: string; fullName: string }) => ({
      ...stored,
    }))
    const outcome = await runInventoryImport(items, [], save, restock)
    expect(save).toHaveBeenCalledTimes(1)
    expect(restock).toHaveBeenCalledTimes(1)
    expect(restock.mock.calls[0]?.[1]).toEqual({
      id: "material-TPS62933DRLR",
      fullName: "TPS62933DRLR",
    })
    expect(outcome.saved).toEqual([
      { id: "material-TPS62933DRLR", fullName: "TPS62933DRLR", quantity: 39 },
    ])
  })

  it("commits all add rows through one batch call and reports a batch failure atomically", async () => {
    const items = readInventoryImportItems({
      items: [material("A", { quantity: 2 }), material("B"), material("C")],
    })
    const saveBatch = vi.fn(async (selected: readonly { fullName: string }[]) =>
      selected.map((item) => ({ id: `material-${item.fullName}`, fullName: item.fullName }))
    )
    const outcome = await runInventoryImportBatch(
      items,
      [{ itemId: "item-2", decision: "skip", reason: "不需要" }],
      saveBatch
    )
    expect(saveBatch).toHaveBeenCalledWith([
      expect.objectContaining({ fullName: "A" }),
      expect.objectContaining({ fullName: "B" }),
    ])
    expect(outcome.saved).toEqual([
      { id: "material-A", fullName: "A", quantity: 2 },
      { id: "material-B", fullName: "B", quantity: null },
    ])
    expect(outcome.skipped).toEqual([{ label: "C", reason: "不需要" }])
    expect(outcome.problems).toEqual([])

    await expect(
      runInventoryImportBatch(items, [], async () => {
        throw new Error("storage full")
      })
    ).rejects.toThrow(/本批未写入任何物料/)
  })

  it("refuses a quantity row when the batch has no stock writer", async () => {
    const items = readInventoryImportItems({
      items: [material("TPS62933DRLR", { quantity: 39 })],
    })
    const save = vi.fn(async (item: { fullName: string }) => ({
      id: `material-${item.fullName}`,
      fullName: item.fullName,
    }))
    await expect(runInventoryImport(items, [], save)).rejects.toThrow("没有配置入库数量写入")
    expect(save).not.toHaveBeenCalled()
  })

  it("reports the saved material when the stock adjustment fails", async () => {
    const items = readInventoryImportItems({
      items: [material("TPS62933DRLR", { quantity: 39 })],
    })
    const save = vi.fn(async (item: { fullName: string }) => ({
      id: `material-${item.fullName}`,
      fullName: item.fullName,
    }))
    const restock = vi.fn(async () => {
      throw new Error("DEVD unavailable")
    })
    const failure = await runInventoryImport(items, [], save, restock).then(
      () => null,
      (error: unknown) => error as Error
    )
    expect(failure?.message).toContain("DEVD unavailable")
    expect(failure?.message).toContain("material-TPS62933DRLR")
    expect(failure?.message).toContain("库存调整可能未生效")
    expect(failure?.message).toContain("重试该行时带上该物料 id")
    expect(save).toHaveBeenCalledTimes(1)
  })

  // A verdict set naming a row this batch does not have, repeating a row or
  // carrying an unreadable decision describes a different approval.
  it("refuses a verdict set that does not describe this batch", async () => {
    const items = readInventoryImportItems({ items: [material("A"), material("B")] })
    const save = vi.fn(async (item: { fullName: string }) => ({
      id: `material-${item.fullName}`,
      fullName: item.fullName,
    }))
    await expect(
      runInventoryImport(
        items,
        [
          { itemId: "item-0", decision: "skip", reason: null },
          { itemId: "item-1", decision: "add", reason: null },
          { itemId: "item-9", decision: "add", reason: null },
        ],
        save
      )
    ).rejects.toThrow(/没有的行/)
    await expect(
      runInventoryImport(
        items,
        [
          { itemId: "item-0", decision: "skip", reason: null },
          { itemId: "item-0", decision: "add", reason: null },
        ],
        save
      )
    ).rejects.toThrow(/重复标记/)
    await expect(
      runInventoryImport(
        items,
        [
          { itemId: "item-0", decision: "maybe", reason: null },
          { itemId: "item-1", decision: "add", reason: null },
        ] as never,
        save
      )
    ).rejects.toThrow(/无法识别/)
    expect(save).not.toHaveBeenCalled()
  })

  it("reports the tallied batch and every user reason to the model", () => {
    const batch = buildInventoryImportBatch(
      readInventoryImportItems({ items: [material("A"), material("B"), material("C")] }),
      null
    )
    expect(describeVerdicts(batch, [])).toBe("用户逐项决定：新增 3，跳过 0，有问题 0")
    expect(
      describeVerdicts(batch, [
        { itemId: "item-1", decision: "problem", reason: "封装与型号不符" },
        { itemId: "item-2", decision: "skip", reason: null },
      ])
    ).toBe("用户逐项决定：新增 1，跳过 1，有问题 1；B（有问题：封装与型号不符）；C（跳过）")
    expect(describeVerdicts(null, [])).toBeNull()
  })
})
