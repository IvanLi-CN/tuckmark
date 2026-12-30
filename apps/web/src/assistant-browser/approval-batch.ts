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
  /** Original 1-based row number when retrying a subset of a batch. */
  readonly rowIndex: number | null
  readonly fullName: string
  readonly baseName: string
  readonly variantName: string
  readonly packageName: string
  readonly description: string
  readonly deviceDetails: string
  readonly matrixCode: string
  readonly packagingRemark: string
  /** Inbound stock to add after the material is saved; null means metadata only. */
  readonly quantity: number | null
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

function readQuantity(value: unknown, index: number): number | null {
  if (value === null || value === undefined || value === "") {
    return null
  }
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/u.test(value.trim()))) {
    throw new Error(`第 ${index + 1} 个条目的 quantity 必须是正整数。`)
  }
  const quantity = typeof value === "number" ? value : Number(value.trim())
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new Error(`第 ${index + 1} 个条目的 quantity 必须是正整数。`)
  }
  return quantity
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
    const rawRowIndex = row.rowIndex
    let rowIndex: number | null = null
    if (rawRowIndex !== undefined && rawRowIndex !== null && rawRowIndex !== "") {
      const parsedRowIndex =
        typeof rawRowIndex === "number" ? rawRowIndex : Number(String(rawRowIndex).trim())
      if (!Number.isSafeInteger(parsedRowIndex) || parsedRowIndex < 1) {
        throw new Error(`第 ${index + 1} 个条目的 rowIndex 必须是正整数。`)
      }
      rowIndex = parsedRowIndex
    }
    return {
      id: readText(row.id) || null,
      rowIndex,
      fullName,
      baseName: readText(row.baseName),
      variantName: readText(row.variantName),
      packageName: readText(row.packageName),
      description: readText(row.description),
      deviceDetails: readText(row.deviceDetails),
      matrixCode: readText(row.matrixCode),
      packagingRemark: readText(row.packagingRemark),
      quantity: readQuantity(row.quantity, index),
    }
  })
}

/** Free-text origin of the batch, e.g. the order export the model parsed. */
export function readInventoryImportSource(input: unknown): string | null {
  const args = asRecord(input)
  return (args && readText(args.source)) || null
}

/** Caller-chosen batch id so retries across fresh approvals stay idempotent. */
export function readInventoryImportBatchId(input: unknown): string | null {
  const args = asRecord(input)
  return (args && readText(args.batchId)) || null
}

/** Turn the parsed items into the rows the approval card renders. */
export function buildInventoryImportBatch(
  items: readonly InventoryImportItem[],
  source: string | null
): Extract<AssistantApprovalBatch, { kind: "inventory-import" }> {
  return {
    kind: "inventory-import",
    source,
    items: items.map((item, index): AssistantApprovalItem => {
      const detail = [
        item.baseName,
        item.packageName,
        item.variantName,
        item.quantity === null ? "" : `数量 ${item.quantity}`,
      ]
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
      if (item.quantity !== null) {
        fields.quantity = String(item.quantity)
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
  items: readonly { readonly id: string }[],
  verdicts: readonly AssistantApprovalItemVerdict[]
): InventoryImportTally {
  const byItem = new Map<string, AssistantApprovalItemVerdict[]>()
  for (const verdict of verdicts) {
    const entries = byItem.get(verdict.itemId) ?? []
    entries.push(verdict)
    byItem.set(verdict.itemId, entries)
  }
  const seenRows = new Set<string>()
  let add = 0
  let skip = 0
  let problem = 0
  for (const item of items) {
    const entries = byItem.get(item.id)
    if (!entries || entries.length === 0) {
      add += 1
      continue
    }
    for (const verdict of entries) {
      const rowId = verdict.rowId?.trim() || verdict.itemId
      if (seenRows.has(rowId)) continue
      seenRows.add(rowId)
      if (verdict.decision === "skip") {
        skip += 1
      } else if (verdict.decision === "problem") {
        problem += 1
      } else {
        add += 1
      }
    }
  }
  return { add, skip, problem }
}

export type InventoryImportOutcome = {
  readonly saved: readonly {
    readonly id: string
    readonly fullName: string
    readonly quantity: number | null
  }[]
  readonly skipped: readonly { readonly label: string; readonly reason: string | null }[]
  readonly problems: readonly { readonly label: string; readonly reason: string | null }[]
}

/**
 * Index the verdicts of one batch by row id, refusing anything that cannot
 * describe the rows on screen.
 *
 * A verdict set that carries an unknown id or repeats one describes a
 * different batch than the one being written, so it throws and nothing is
 * saved. A row without a verdict counts as add: that is the default the card
 * shows and the rule `tallyVerdicts` applies, so the reason sent to the model
 * can never promise a different outcome than the write produces.
 */
function verdictsByRow(
  items: readonly AssistantApprovalItem[],
  verdicts: readonly AssistantApprovalItemVerdict[]
): Map<string, AssistantApprovalItemVerdict> {
  const known = new Set(items.map((item) => item.id))
  const byItem = new Map<string, AssistantApprovalItemVerdict>()
  for (const verdict of verdicts) {
    if (
      verdict.decision !== "add" &&
      verdict.decision !== "skip" &&
      verdict.decision !== "problem"
    ) {
      throw new Error(`审批结果第 ${verdict.itemId} 行的决定无法识别，未写入任何物料。`)
    }
    if (!known.has(verdict.itemId)) {
      throw new Error(`审批结果包含本批次没有的行 ${verdict.itemId}，未写入任何物料。`)
    }
    if (byItem.has(verdict.itemId)) {
      throw new Error(`审批结果重复标记了第 ${verdict.itemId} 行，未写入任何物料。`)
    }
    byItem.set(verdict.itemId, verdict)
  }
  return byItem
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
  save: (item: InventoryImportItem) => Promise<{ readonly id: string; readonly fullName: string }>,
  restock?: (
    item: InventoryImportItem,
    material: { readonly id: string; readonly fullName: string },
    index: number
  ) => Promise<{ readonly id: string; readonly fullName: string }>,
  options?: { readonly batchId?: string | null }
): Promise<InventoryImportOutcome> {
  const batch = buildInventoryImportBatch(items, null)
  const byItem = verdictsByRow(batch.items, verdicts)
  const saved: { id: string; fullName: string; quantity: number | null }[] = []
  const skipped: { label: string; reason: string | null }[] = []
  const problems: { label: string; reason: string | null }[] = []
  for (const [index, item] of items.entries()) {
    const row = batch.items[index]
    const verdict = byItem.get(row.id) ?? { itemId: row.id, decision: "add", reason: null }
    const reason = cleanReason(verdict.reason)
    if (verdict.decision === "skip") {
      skipped.push({ label: row.label, reason })
    } else if (verdict.decision === "problem") {
      problems.push({ label: row.label, reason })
    } else if (verdict.decision === "add") {
      let material: { id: string; fullName: string } | undefined
      try {
        if (item.quantity !== null && restock === undefined) {
          throw new Error("该批次没有配置入库数量写入。")
        }
        material = await save(item)
        const stored =
          item.quantity === null || restock === undefined
            ? material
            : await restock(item, material, index)
        saved.push({ id: stored.id, fullName: stored.fullName, quantity: item.quantity })
      } catch (error) {
        // A batch is not one transaction: the rows before this one are already
        // stored. Say exactly how far it got so the next step is a check of the
        // material list, not a blind replay that writes those rows twice.
        const detail = error instanceof Error ? error.message : String(error)
        const current =
          material === undefined
            ? "本行未写入。"
            : `本行物料 ${material.id} 已保存，库存调整可能未生效；请先核对物料当前库存，重试该行时带上该物料 id。`
        const batchHint = options?.batchId
          ? `重试时请在同一批次标识 batchId=${options.batchId} 下提交；如只重试部分行，请同时保留原始 rowIndex，已生效的行会自动跳过。`
          : ""
        throw new Error(
          `第 ${index + 1} 行「${row.label}」写入失败：${detail}。` +
            `此前已写入 ${saved.length} 项，本批其余行未写入。${current}请核对物料列表后再决定是否重试。${batchHint}`
        )
      }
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
  const labels = new Map(
    batch.kind === "netlist-candidates"
      ? batch.items.map((item) => [item.id, item.fullName] as const)
      : batch.items.map((item) => [item.id, item.label] as const)
  )
  const details = verdicts
    .filter((verdict) => verdict.decision !== "add")
    .map((verdict) => {
      const editedLabel =
        batch.kind === "netlist-candidates" ? verdict.edits?.fullName?.trim() : undefined
      const label = editedLabel || labels.get(verdict.itemId) || verdict.itemId
      const reason = cleanReason(verdict.reason)
      return reason
        ? `${label}（${verdict.decision === "skip" ? "跳过" : "有问题"}：${reason}）`
        : `${label}（${verdict.decision === "skip" ? "跳过" : "有问题"}）`
    })
  const action = verdicts.find((verdict) => verdict.action)?.action
  const actionLabel =
    action === "create-demand"
      ? "生成需求草稿"
      : action === "write-materials"
        ? "写入库存物料"
        : null
  const head = `用户逐项决定${actionLabel ? `（${actionLabel}）` : ""}：新增 ${tally.add}，跳过 ${tally.skip}，有问题 ${tally.problem}`
  // Every reason the user typed reaches the model: silently dropping the
  // tail used to make later problem rows look unchanged.
  return details.length === 0 ? head : `${head}；${details.join("；")}`
}
