import { afterEach, describe, expect, it } from "vitest"

import {
  type AssistantBatchApplyPayload,
  type AssistantBatchTemplate,
  parseAssistantBatch,
  requestAssistantBatchApply,
  resetAssistantBatchApply,
  subscribeAssistantBatchApply,
  tokenizeAssistantBatch,
} from "./assistant-batch.js"

const template: AssistantBatchTemplate = {
  id: "shipping-compact",
  name: "配送标签",
  fields: [
    { key: "recipient", label: "收件人", required: true },
    { key: "address", label: "地址", required: true },
    { key: "tracking", label: "追踪号", required: false },
  ],
}

afterEach(() => {
  resetAssistantBatchApply()
})

describe("parseAssistantBatch", () => {
  it("maps a CSV header and reports missing, duplicate, overlong and unknown columns", () => {
    const csv = [
      "收件人,地址,追踪号,备注",
      "Koha,Tokyo,TRK-001,加急",
      "Sora,,TRK-002,",
      "Koha,Tokyo,TRK-001,加急",
      `${"x".repeat(130)},Osaka,TRK-003,`,
    ].join("\n")

    const result = parseAssistantBatch(csv, template)

    expect(result.delimiter).toBe(",")
    expect(result.hasHeader).toBe(true)
    expect(result.totalRows).toBe(4)
    expect(result.columns).toEqual([
      { index: 0, header: "收件人", fieldKey: "recipient" },
      { index: 1, header: "地址", fieldKey: "address" },
      { index: 2, header: "追踪号", fieldKey: "tracking" },
      { index: 3, header: "备注", fieldKey: null },
    ])
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "unknown", row: null, column: 4 }),
        expect.objectContaining({ kind: "missing", row: 2, fieldKey: "address" }),
        expect.objectContaining({ kind: "duplicate", row: 3 }),
        expect.objectContaining({ kind: "overlong", row: 4, fieldKey: "recipient" }),
      ])
    )
    expect(result.rows[1]?.values).toEqual({ recipient: "Sora", address: "", tracking: "TRK-002" })
    expect(result.previewRows).toHaveLength(4)
  })

  it("detects tabs and maps columns positionally without a header", () => {
    const result = parseAssistantBatch("Koha\tTokyo\nSora\tOsaka", template)

    expect(result.delimiter).toBe("\t")
    expect(result.delimiterLabel).toBe("制表符")
    expect(result.hasHeader).toBe(false)
    expect(result.columns.map((column) => column.fieldKey)).toEqual(["recipient", "address"])
    expect(result.rows[0]?.values).toEqual({ recipient: "Koha", address: "Tokyo", tracking: "" })
    expect(result.issues.some((issue) => issue.kind === "unknown")).toBe(false)
  })

  it("keeps quoted commas and newlines and treats common empty tokens as empty", () => {
    const csv = '收件人,地址\n"Koha, Jr.","Tokyo\nShibuya"\nN/A,n/a'
    const result = parseAssistantBatch(csv, template)

    expect(result.rows[0]?.values.address).toBe("Tokyo\nShibuya")
    expect(result.rows[0]?.values.recipient).toBe("Koha, Jr.")
    expect(result.rows[1]?.values.recipient).toBe("")
    expect(result.issues.filter((issue) => issue.kind === "missing")).toHaveLength(2)
  })

  it("honours an explicit header override", () => {
    const result = parseAssistantBatch("Koha,Tokyo\nSora,Osaka", template, { hasHeader: false })

    expect(result.totalRows).toBe(2)
    expect(result.rows[0]?.values.recipient).toBe("Koha")
  })

  it("flags columns that map to the same field twice", () => {
    const result = parseAssistantBatch("收件人,收件人\nKoha,Sora", template)

    expect(result.columns[1]?.fieldKey).toBeNull()
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "unknown", column: 2, fieldKey: "recipient" }),
      ])
    )
  })

  it("stops at the row limit and marks the result truncated", () => {
    const rows = Array.from({ length: 502 }, (_, index) => `name-${index},address-${index}`)
    const result = parseAssistantBatch(rows.join("\n"), template, { hasHeader: false })

    expect(result.totalRows).toBe(500)
    expect(result.truncated).toBe(true)
  })
})

describe("tokenizeAssistantBatch", () => {
  it("keeps escaped quotes inside a cell", () => {
    expect(tokenizeAssistantBatch('a,"b""c"\nd,e', ",")).toEqual([
      ["a", 'b"c'],
      ["d", "e"],
    ])
  })
})

describe("assistant batch apply channel", () => {
  it("delivers to a mounted listener and queues while unmounted", () => {
    const payload: AssistantBatchApplyPayload = {
      templateId: "shipping-compact",
      rows: [{ values: { recipient: "Koha" } }],
    }
    const seen: AssistantBatchApplyPayload[] = []
    const unsubscribe = subscribeAssistantBatchApply((entry) => seen.push(entry))
    requestAssistantBatchApply(payload)
    expect(seen).toEqual([payload])
    unsubscribe()

    requestAssistantBatchApply(payload)
    const late: AssistantBatchApplyPayload[] = []
    const lateUnsubscribe = subscribeAssistantBatchApply((entry) => late.push(entry))
    expect(late).toEqual([payload])
    lateUnsubscribe()
  })
})
