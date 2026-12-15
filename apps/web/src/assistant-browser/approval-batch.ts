import type {
  AssistantApprovalBatch,
  AssistantApprovalItem,
  AssistantApprovalItemVerdict,
} from "@tuckmark/assistant"

export const INVENTORY_IMPORT_MAX_ITEMS = 50
const REASON_MAX_LENGTH = 200

/** One material of an `inventory_import_materials` call, normalized to text. */
export type InventoryImportItem = {
  readonly id: string | null
  readonly fullName: string
  readonly baseName: string
  readonly variantName: string
  readonly packageName: string
  readonly description: string
  readonly deviceDetails: string
  readonly matrixCode: string
  readonly packagingRemark: string
}

const ITEM_TEXT_FIELDS = [
  "fullName",
  "baseName",
  "variantName",
  "packageName",
  "deviceDetails",
  "description",
  "matrixCode",
  "packagingRemark",
] as const

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

/** Row identity inside one batch; the view and the verdicts share it. */
export function inventoryItemId(index: number): string {
  return `item-${index}`
}

/**
 * Parse the tool arguments into save-ready items.
 *
 * Throws on the shapes the model must never emit: an empty batch, more rows
 * than the cap, or a row without a name. The message is user-facing because it
 * ends up in the approval card when the batch cannot be built.
 */
export function readInventoryImportItems(input: unknown): InventoryImportItem[] {
  const args = asRecord(input)
  const rawItems = args && Array.isArray(args.items) ? args.items : []
  if (rawItems.length === 0) {
    throw new Error("批量导入至少需要 1 个物料条目。")
  }
  if (rawItems.length > INVENTORY_IMPORT_MAX_ITEMS) {
    throw new Error(`一次最多导入 ${INVENTORY_IMPORT_MAX_ITEMS} 个物料，请拆成多批。`)
  }
  return rawItems.map((raw, index) => {
    const row = asRecord(raw)
    if (!row) {
      throw new Error(`第 ${index + 1} 个条目不是对象。`)
    }
    const fullName = readText(row.fullName)
    if (!fullName) {
      throw new Error(`第 ${index + 1} 个条目缺少 fullName。`)
    }
    return {
      id: readText(row.id) || null,
      fullName,
      baseName: readText(row.baseName),
      variantName: readText(row.variantName),
      packageName: readText(row.packageName),
      description: readText(row.description),
      deviceDetails: readText(row.deviceDetails),
      matrixCode: readText(row.matrixCode),
      packagingRemark: readText(row.packagingRemark),
    }
  })
}

/** Free-text origin of the batch, e.g. the order export the model parsed. */
export function readInventoryImportSource(input: unknown): string | null {
  const args = asRecord(input)
  return (args && readText(args.source)) || null
}

/** Turn the parsed items into the rows the approval card renders. */
export function buildInventoryImportBatch(
  items: readonly InventoryImportItem[],
  source: string | null
): AssistantApprovalBatch {
  return {
    kind: "inventory-import",
    source,
    items: items.map((item, index): AssistantApprovalItem => {
      const detail = [item.baseName, item.packageName, item.variantName]
        .filter((value) => value.length > 0)
        .join(" · ")
      const fields: Record<string, string> = {}
      if (item.id) {
        fields.id = item.id
      }
      for (const key of ITEM_TEXT_FIELDS) {
        const value = item[key]
        if (value) {
          fields[key] = value
        }
      }
      return { id: inventoryItemId(index), label: item.fullName, detail: detail || null, fields }
    }),
  }
}

export type InventoryImportTally = {
  readonly add: number
  readonly skip: number
  readonly problem: number
}

function cleanReason(value: string | null | undefined): string | null {
  const text = (value ?? "").trim()
  return text.length === 0 ? null : text.slice(0, REASON_MAX_LENGTH)
}

/** Count the verdicts of one batch; rows without a verdict count as add. */
export function tallyVerdicts(
  items: readonly AssistantApprovalItem[],
  verdicts: readonly AssistantApprovalItemVerdict[]
): InventoryImportTally {
  const byItem = new Map(verdicts.map((verdict) => [verdict.itemId, verdict]))
  let add = 0
  let skip = 0
  let problem = 0
  for (const item of items) {
    const decision = byItem.get(item.id)?.decision ?? "add"
    if (decision === "skip") {
      skip += 1
    } else if (decision === "problem") {
      problem += 1
    } else {
      add += 1
    }
  }
  return { add, skip, problem }
}

export type InventoryImportOutcome = {
  readonly saved: readonly { readonly id: string; readonly fullName: string }[]
  readonly skipped: readonly { readonly label: string; readonly reason: string | null }[]
  readonly problems: readonly { readonly label: string; readonly reason: string | null }[]
}

/**
 * Save only the rows the user marked add.
 *
 * Skipped and problem rows are never written; both come back with the label and
 * the user's reason so the model can correct the row and resubmit it.
 */
export async function runInventoryImport(
  items: readonly InventoryImportItem[],
  verdicts: readonly AssistantApprovalItemVerdict[],
  save: (item: InventoryImportItem) => Promise<{ readonly id: string; readonly fullName: string }>
): Promise<InventoryImportOutcome> {
  const batch = buildInventoryImportBatch(items, null)
  const byItem = new Map(verdicts.map((verdict) => [verdict.itemId, verdict]))
  const saved: { id: string; fullName: string }[] = []
  const skipped: { label: string; reason: string | null }[] = []
  const problems: { label: string; reason: string | null }[] = []
  for (const [index, item] of items.entries()) {
    const row = batch.items[index]
    const verdict = byItem.get(row.id)
    const reason = cleanReason(verdict?.reason)
    if (verdict?.decision === "skip") {
      skipped.push({ label: row.label, reason })
    } else if (verdict?.decision === "problem") {
      problems.push({ label: row.label, reason })
    } else {
      const material = await save(item)
      saved.push({ id: material.id, fullName: material.fullName })
    }
  }
  return { saved, skipped, problems }
}

/**
 * One-line summary of a triaged batch, sent as the approval reason.
 *
 * The model sees the counts plus every reason the user typed, which is what it
 * needs to fix the problem rows instead of resubmitting them unchanged.
 */
export function describeVerdicts(
  batch: AssistantApprovalBatch | null | undefined,
  verdicts: readonly AssistantApprovalItemVerdict[]
): string | null {
  if (!batch) {
    return null
  }
  const tally = tallyVerdicts(batch.items, verdicts)
  const labels = new Map(batch.items.map((item) => [item.id, item.label]))
  const details = verdicts
    .filter((verdict) => verdict.decision !== "add")
    .map((verdict) => {
      const label = labels.get(verdict.itemId) ?? verdict.itemId
      const reason = cleanReason(verdict.reason)
      return reason
        ? `${label}（${verdict.decision === "skip" ? "跳过" : "有问题"}：${reason}）`
        : `${label}（${verdict.decision === "skip" ? "跳过" : "有问题"}）`
    })
  const head = `用户逐项决定：新增 ${tally.add}，跳过 ${tally.skip}，有问题 ${tally.problem}`
  return details.length === 0 ? head : `${head}；${details.join("；")}`.slice(0, 400)
}
