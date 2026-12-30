import type {
  AssistantApprovalAction,
  AssistantApprovalItemDecision,
  AssistantApprovalItemVerdict,
  AssistantNetlistBatch,
  AssistantNetlistCandidate,
  AssistantNetlistMatchStatus,
} from "@tuckmark/assistant"
import { Check, ChevronLeft, ChevronRight, ListChecks, TriangleAlert, X } from "lucide-react"
import React from "react"
import {
  isNetlistConflictAttention,
  netlistComponentFieldConflicts,
} from "../../../packages/core/src/web.js"
import {
  matchNetlistCandidate,
  type NetlistMatchMaterial,
  netlistBatchMatchMaterials,
} from "./assistant-browser/netlist-approval.js"
import { netlistReviewStorageKey } from "./assistant-browser/netlist-review-storage.js"
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { Input } from "./components/ui/input.js"

type EditableInstance = {
  readonly id: string
  designator: string
  partName: string
  value: string
  packageName: string
  quantity: string
  evidence: readonly string[]
}

type EditableCandidate = {
  readonly id: string
  /** Original batch item id; split rows keep it while id becomes unique. */
  readonly originId: string
  readonly baseName: string
  readonly variantName: string
  readonly match: AssistantNetlistCandidate["match"]
  readonly needsAttention: readonly string[]
  readonly evidence: readonly string[]
  fullName: string
  packageName: string
  description: string
  deviceDetails: string
  quantity: string
  designators: string
  instances: EditableInstance[]
  inboundQuantity: string
  decision: AssistantApprovalItemDecision
  reason: string
}

const PAGE_SIZE = 20

const MATCH_LABELS: Record<AssistantNetlistMatchStatus, string> = {
  existing: "库存已有",
  new: "库存没有",
  ambiguous: "匹配歧义",
}

const MATCH_VARIANTS: Record<
  AssistantNetlistMatchStatus,
  "default" | "secondary" | "outline" | "destructive"
> = {
  existing: "secondary",
  new: "outline",
  ambiguous: "destructive",
}

const DECISION_LABELS: Record<AssistantApprovalItemDecision, string> = {
  add: "应用",
  skip: "跳过",
  problem: "有问题",
}

const DEFAULT_MATCH: AssistantNetlistCandidate["match"] = {
  status: "new",
  materialId: null,
  currentQuantity: null,
  packageName: null,
  note: null,
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function parseMatch(value: unknown): AssistantNetlistCandidate["match"] | null {
  const record = asRecord(value)
  if (!record) return null
  const status = record.status
  if (status !== "existing" && status !== "new" && status !== "ambiguous") return null
  const materialId = record.materialId ?? null
  if (materialId !== null && typeof materialId !== "string") return null
  const currentQuantity = record.currentQuantity ?? null
  if (
    currentQuantity !== null &&
    (typeof currentQuantity !== "number" || !Number.isFinite(currentQuantity))
  ) {
    return null
  }
  const packageName = record.packageName ?? null
  if (packageName !== null && typeof packageName !== "string") return null
  const note = record.note ?? null
  if (note !== null && typeof note !== "string") return null
  return { status, materialId, currentQuantity, packageName, note }
}

function normalizeNameForComparison(value: string): string {
  return value
    .trim()
    .replace(/µ|μ/gu, "u")
    .replace(/\s+/gu, "")
    .replace(/Ω|ω/gu, "")
    .replace(/ohms?/giu, "")
    .replace(/[()（）]/gu, "")
}

function namesMatch(left: string, right: string): boolean {
  const normalizedLeft = normalizeNameForComparison(left)
  const normalizedRight = normalizeNameForComparison(right)
  return normalizedLeft.length > 0 && normalizedLeft === normalizedRight
}

function mergeText(left: string, right: string): string {
  const a = left.trim()
  const b = right.trim()
  if (!a) return b
  if (!b || a === b || a.includes(b)) return a
  if (b.includes(a)) return b
  return `${a}\n${b}`
}

function mergeMatch(
  left: AssistantNetlistCandidate["match"],
  right: AssistantNetlistCandidate["match"]
): AssistantNetlistCandidate["match"] {
  const notes = [
    ...new Set([left.note, right.note].filter((note): note is string => Boolean(note))),
  ]
  const note = notes.length > 0 ? notes.join("；") : null
  const base =
    left.status === "new" && right.status !== "new"
      ? right
      : left.status !== "new" && right.status === "new"
        ? left
        : left.materialId === null && right.materialId !== null
          ? right
          : left
  return { ...base, note: note ?? base.note }
}

function reconcileConflictAttention(
  attention: readonly string[],
  instances: readonly EditableInstance[],
  packageName: string
): string[] {
  const base = attention.filter((entry) => !isNetlistConflictAttention(entry))
  return [...base, ...netlistComponentFieldConflicts(packageName, instances)]
}

function recomputeMatch(
  row: Pick<EditableCandidate, "fullName" | "packageName" | "match">,
  fullName: string,
  packageName: string,
  materials: readonly NetlistMatchMaterial[]
): AssistantNetlistCandidate["match"] {
  if (fullName.trim() === row.fullName.trim() && packageName.trim() === row.packageName.trim()) {
    return row.match
  }
  return matchNetlistCandidate({ fullName, packageName }, materials)
}

function isDecision(value: unknown): value is AssistantApprovalItemDecision {
  return value === "add" || value === "skip" || value === "problem"
}

let instanceSequence = 0

function createInstanceId(): string {
  instanceSequence += 1
  return `instance-${Date.now()}-${instanceSequence}`
}

function toEditable(item: AssistantNetlistCandidate): EditableCandidate {
  const instances =
    item.instances && item.instances.length > 0
      ? item.instances.map((instance) => ({
          id: createInstanceId(),
          designator: instance.designator,
          partName: instance.partName,
          value: instance.value,
          packageName: instance.packageName,
          quantity: String(instance.quantity),
          evidence: instance.evidence,
        }))
      : createInstances(item.designators, item.quantity, item.packageName, [])
  return {
    id: item.id,
    originId: item.id,
    baseName: item.baseName,
    variantName: item.variantName,
    match: item.match,
    needsAttention: item.needsAttention,
    evidence: item.evidence,
    fullName: item.fullName,
    packageName: item.packageName,
    description: item.description,
    deviceDetails: item.deviceDetails,
    quantity: String(item.quantity),
    designators: item.designators.join(", "),
    instances,
    inboundQuantity: "",
    decision: "add",
    reason: "",
  }
}

function splitDesignators(raw: string): string[] {
  return raw
    .split(/[,\s，、]+/u)
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
}

function distributeQuantity(total: number, count: number): number[] {
  if (count <= 0) return []
  const safeTotal = Number.isSafeInteger(total) && total >= count ? total : count
  const base = Math.floor(safeTotal / count)
  const remainder = safeTotal % count
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0))
}

function createInstances(
  designators: readonly string[],
  total: number,
  packageName: string,
  previous: readonly EditableInstance[]
): EditableInstance[] {
  const previousByDesignator = new Map(
    previous.map((instance) => [instance.designator.trim(), instance] as const)
  )
  const quantities = distributeQuantity(total, designators.length)
  return designators.map((designator, index) => {
    const existing = previousByDesignator.get(designator)
    return existing
      ? {
          ...existing,
          id: existing.id || createInstanceId(),
          designator,
          quantity: String(quantities[index] ?? 1),
        }
      : {
          id: createInstanceId(),
          designator,
          partName: "",
          value: "",
          packageName,
          quantity: String(quantities[index] ?? 1),
          evidence: [],
        }
  })
}

function reconcileInstances(
  designators: readonly string[],
  packageName: string,
  previous: readonly EditableInstance[],
  fallbackTotal: number
): EditableInstance[] {
  if (previous.length === 0) {
    return createInstances(designators, fallbackTotal, packageName, [])
  }
  const byDesignator = new Map<string, number>()
  previous.forEach((instance, index) => {
    const designator = instance.designator.trim()
    if (!byDesignator.has(designator)) byDesignator.set(designator, index)
  })
  const used = new Set<number>()
  return designators.map((designator, index) => {
    const exact = byDesignator.get(designator)
    if (exact !== undefined && !used.has(exact)) {
      used.add(exact)
      const existing = previous[exact]
      if (existing) return { ...existing, id: existing.id || createInstanceId(), designator }
    }
    const positional = index < previous.length && !used.has(index) ? previous[index] : undefined
    if (positional) {
      used.add(index)
      return { ...positional, id: positional.id || createInstanceId(), designator }
    }
    return {
      id: createInstanceId(),
      designator,
      partName: "",
      value: "",
      packageName,
      quantity: "1",
      evidence: [],
    }
  })
}

function commonInstanceField(
  instances: readonly EditableInstance[],
  field: "partName" | "value" | "packageName"
): string {
  const values = instances.map((instance) => instance[field].trim())
  if (values.length === 0 || values.some((entry) => entry.length === 0)) return ""
  const first = values[0]
  return values.every((entry) => entry === first) ? (first ?? "") : ""
}

function deriveInstanceName(instances: readonly EditableInstance[]): string {
  const partName = commonInstanceField(instances, "partName")
  if (partName) return partName
  const value = commonInstanceField(instances, "value")
  if (!value) return ""
  const packageName = commonInstanceField(instances, "packageName")
  return packageName ? `${value}/${packageName}` : value
}

function validateRows(
  rows: readonly EditableCandidate[],
  partialConfirmed: boolean,
  partial: boolean,
  action?: AssistantApprovalAction
) {
  const errors: string[] = []
  if (partial && !partialConfirmed) {
    errors.push("这是部分覆盖结果，请先勾选确认后再应用。")
  }
  const selected = rows.filter((row) => row.decision === "add")
  if (selected.length === 0) {
    errors.push("至少选择一条候选行。")
  }
  if (new Set(rows.map((row) => row.id)).size !== rows.length) {
    errors.push("候选行标识重复，请重新生成候选。")
  }
  for (const row of rows) {
    if (row.decision !== "add" && row.decision !== "skip" && row.decision !== "problem") {
      errors.push(`候选 ${row.id} 的决定无法识别。`)
    }
  }
  const seenDesignators = new Set<string>()
  const seenFullNames = new Map<string, string>()
  for (const row of selected) {
    const conflicts = [
      ...netlistComponentFieldConflicts(row.packageName, row.instances),
      ...row.needsAttention.filter(isNetlistConflictAttention),
    ]
    const uniqueConflicts = [...new Set(conflicts)]
    if (uniqueConflicts.length > 0) {
      errors.push(
        `候选 ${row.id} 存在未解决冲突：${uniqueConflicts.join("；")}。请修正或选择跳过。`
      )
    }
    const fullName = row.fullName.trim()
    if (!fullName) {
      errors.push(`候选 ${row.id} 缺少 fullName。`)
    } else {
      const previous = seenFullNames.get(fullName)
      if (previous) {
        errors.push(`候选 ${row.id} 与候选 ${previous} 的 fullName 重复：${fullName}。`)
      } else {
        seenFullNames.set(fullName, row.id)
      }
    }
    if (action === "write-materials" && row.match.status === "ambiguous") {
      const detail = row.match.note?.replace(/。$/u, "") ?? "请修正 fullName 或选择跳过"
      errors.push(
        `候选 ${row.id}「${fullName || row.fullName.trim()}」库存匹配存在歧义：${detail}。写入库存物料前必须先消除歧义。`
      )
    }
    const quantity = Number(row.quantity)
    if (!row.quantity.trim() || !Number.isSafeInteger(quantity) || quantity < 1) {
      errors.push(`候选 ${row.id} 的数量必须是正整数。`)
    }
    const designators = splitDesignators(row.designators)
    if (designators.length === 0) errors.push(`候选 ${row.id} 至少需要一个位号。`)
    if (new Set(designators).size !== designators.length) {
      errors.push(`候选 ${row.id} 的位号不能重复。`)
    }
    for (const designator of designators) {
      if (seenDesignators.has(designator)) {
        errors.push(`位号 ${designator} 被多个候选行重复使用。`)
      }
      seenDesignators.add(designator)
    }
    if (row.instances.length > 0) {
      const instanceDesignators = new Set<string>()
      let instanceTotal = 0
      for (const instance of row.instances) {
        const designator = instance.designator.trim()
        if (!designator) {
          errors.push(`候选 ${row.id} 的实例缺少位号。`)
          continue
        }
        if (instanceDesignators.has(designator)) {
          errors.push(`候选 ${row.id} 的实例位号重复：${designator}。`)
        }
        instanceDesignators.add(designator)
        const instanceQuantity = Number(instance.quantity)
        if (
          !instance.quantity.trim() ||
          !Number.isSafeInteger(instanceQuantity) ||
          instanceQuantity < 1
        ) {
          errors.push(`候选 ${row.id} 的实例 ${designator} 数量必须是正整数。`)
        } else {
          instanceTotal += instanceQuantity
        }
      }
      const designatorSet = new Set(designators)
      if (
        instanceDesignators.size !== designatorSet.size ||
        [...instanceDesignators].some((designator) => !designatorSet.has(designator))
      ) {
        errors.push(`候选 ${row.id} 的位号与实例明细不一致。`)
      }
      if (Number.isSafeInteger(quantity) && quantity !== instanceTotal) {
        errors.push(`候选 ${row.id} 的数量与实例合计 ${instanceTotal} 不一致。`)
      }
    }
    if (row.inboundQuantity.trim()) {
      const inbound = Number(row.inboundQuantity)
      if (!Number.isSafeInteger(inbound) || inbound < 1) {
        errors.push(`候选 ${row.id} 的入库数量必须是正整数或留空。`)
      }
    }
  }
  return errors
}

type StoredNetlistReview = {
  readonly rows: EditableCandidate[]
  readonly partialConfirmed: boolean
}

function draftFingerprint(value: unknown): string {
  if (value === undefined || value === null) return "null"
  try {
    return typeof value === "string" ? value : JSON.stringify(value)
  } catch {
    return `unserializable:${String(value)}`
  }
}

function parseStoredReview(
  value: unknown,
  batch: AssistantNetlistBatch
): StoredNetlistReview | null {
  try {
    const parsed = (
      typeof value === "string" ? JSON.parse(value) : value
    ) as Partial<StoredNetlistReview> | null
    if (!parsed || typeof parsed !== "object") return null
    if (!Array.isArray(parsed.rows)) return null
    const expected = new Set(batch.items.map((item) => item.id))
    const rows = parsed.rows.map((row): EditableCandidate | null => {
      if (typeof row !== "object" || row === null) return null
      const candidate = row as Partial<EditableCandidate>
      if (
        typeof candidate.id !== "string" ||
        candidate.id.length === 0 ||
        typeof candidate.fullName !== "string" ||
        typeof candidate.packageName !== "string" ||
        typeof candidate.description !== "string" ||
        typeof candidate.deviceDetails !== "string" ||
        typeof candidate.quantity !== "string" ||
        typeof candidate.designators !== "string" ||
        typeof candidate.inboundQuantity !== "string" ||
        !isDecision(candidate.decision) ||
        typeof candidate.reason !== "string"
      ) {
        return null
      }
      const originId =
        typeof candidate.originId === "string" && expected.has(candidate.originId)
          ? candidate.originId
          : expected.has(candidate.id)
            ? candidate.id
            : null
      if (!originId) return null
      const parsedInstances = Array.isArray(candidate.instances)
        ? candidate.instances.map((entry): EditableInstance | null => {
            if (typeof entry !== "object" || entry === null) return null
            const instance = entry as Partial<EditableInstance>
            if (
              typeof instance.designator !== "string" ||
              typeof instance.partName !== "string" ||
              typeof instance.value !== "string" ||
              typeof instance.packageName !== "string" ||
              typeof instance.quantity !== "string"
            ) {
              return null
            }
            return {
              id:
                typeof instance.id === "string" && instance.id.length > 0
                  ? instance.id
                  : createInstanceId(),
              designator: instance.designator,
              partName: instance.partName,
              value: instance.value,
              packageName: instance.packageName,
              quantity: instance.quantity,
              evidence: Array.isArray(instance.evidence)
                ? instance.evidence.filter((item): item is string => typeof item === "string")
                : [],
            }
          })
        : null
      const instances =
        parsedInstances &&
        parsedInstances.length > 0 &&
        parsedInstances.every((entry): entry is EditableInstance => entry !== null)
          ? parsedInstances
          : createInstances(
              splitDesignators(candidate.designators),
              Number(candidate.quantity),
              candidate.packageName,
              []
            )
      if (instances.length === 0) return null
      return {
        id: candidate.id,
        originId,
        baseName: typeof candidate.baseName === "string" ? candidate.baseName : "",
        variantName: typeof candidate.variantName === "string" ? candidate.variantName : "",
        match:
          parseMatch(candidate.match) ??
          parseMatch(batch.items.find((item) => item.id === originId)?.match) ??
          DEFAULT_MATCH,
        needsAttention: reconcileConflictAttention(
          Array.isArray(candidate.needsAttention)
            ? candidate.needsAttention.filter((entry): entry is string => typeof entry === "string")
            : [],
          instances,
          candidate.packageName
        ),
        evidence: Array.isArray(candidate.evidence)
          ? candidate.evidence.filter((entry): entry is string => typeof entry === "string")
          : [],
        fullName: candidate.fullName,
        packageName: candidate.packageName,
        description: candidate.description,
        deviceDetails: candidate.deviceDetails,
        quantity: candidate.quantity,
        designators: candidate.designators,
        instances,
        inboundQuantity: candidate.inboundQuantity,
        decision: candidate.decision,
        reason: candidate.reason,
      }
    })
    if (rows.length === 0 || rows.some((row) => row === null)) return null
    const validRows = rows as EditableCandidate[]
    if (new Set(validRows.map((row) => row.id)).size !== validRows.length) return null
    return {
      rows: validRows,
      partialConfirmed: parsed.partialConfirmed === true,
    }
  } catch {
    return null
  }
}

function readStoredReview(
  approvalId: string | undefined,
  batch: AssistantNetlistBatch,
  initialDraft: unknown
): StoredNetlistReview | null {
  if (initialDraft !== undefined && initialDraft !== null) {
    return parseStoredReview(initialDraft, batch)
  }
  if (!approvalId) return null
  try {
    if (typeof localStorage === "undefined") return null
    const raw = localStorage.getItem(netlistReviewStorageKey(approvalId))
    return raw ? parseStoredReview(raw, batch) : null
  } catch {
    return null
  }
}

export function AssistantNetlistApproval({
  batch,
  approvalId,
  initialDraft = null,
  disabled = false,
  retry = false,
  onDraftChange,
  onConfirm,
  onCancel,
}: {
  batch: AssistantNetlistBatch
  approvalId?: string
  initialDraft?: unknown
  disabled?: boolean
  retry?: boolean
  onDraftChange?: (draft: StoredNetlistReview) => void
  onConfirm: (verdicts: readonly AssistantApprovalItemVerdict[]) => void
  onCancel?: () => void
}) {
  const stored = React.useMemo(
    () => readStoredReview(approvalId, batch, initialDraft),
    [approvalId, batch, initialDraft]
  )
  const [rows, setRows] = React.useState<EditableCandidate[]>(
    () => stored?.rows ?? batch.items.map((item) => toEditable(item))
  )
  const [page, setPage] = React.useState(0)
  const [partialConfirmed, setPartialConfirmed] = React.useState(
    stored?.partialConfirmed ?? !batch.coverage.partial
  )
  const [error, setError] = React.useState<string | null>(null)
  const [cursor, setCursor] = React.useState(0)
  const [focusRequest, setFocusRequest] = React.useState<string | null>(null)
  const sectionRef = React.useRef<HTMLElement | null>(null)
  const knownMaterials = React.useMemo(() => netlistBatchMatchMaterials(batch), [batch])
  const touchedRef = React.useRef(false)
  const initialDraftFingerprintRef = React.useRef<string | undefined>(undefined)
  if (initialDraftFingerprintRef.current === undefined) {
    initialDraftFingerprintRef.current = draftFingerprint(initialDraft)
  }
  React.useEffect(() => {
    const fingerprint = draftFingerprint(initialDraft)
    if (fingerprint === initialDraftFingerprintRef.current) return
    initialDraftFingerprintRef.current = fingerprint
    if (initialDraft === undefined || initialDraft === null) return
    if (touchedRef.current) return
    const restored = parseStoredReview(initialDraft, batch)
    if (!restored) return
    setRows(restored.rows)
    setPartialConfirmed(restored.partialConfirmed)
    setError(null)
  }, [batch, initialDraft])
  const onDraftChangeRef = React.useRef(onDraftChange)
  onDraftChangeRef.current = onDraftChange
  React.useEffect(() => {
    const draft = { rows, partialConfirmed } satisfies StoredNetlistReview
    if (onDraftChangeRef.current) {
      onDraftChangeRef.current(draft)
      return
    }
    if (!approvalId) return
    try {
      if (typeof localStorage === "undefined") return
      localStorage.setItem(netlistReviewStorageKey(approvalId), JSON.stringify(draft))
    } catch {
      // Storage quota is not a reason to block review; the approval still works in memory.
    }
  }, [approvalId, partialConfirmed, rows])
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const visible = rows.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)
  const reviewedInstanceCount = batch.items.reduce(
    (sum, item) => sum + (item.instances?.length || item.designators.length),
    0
  )

  const update = (id: string, patch: Partial<EditableCandidate>) => {
    touchedRef.current = true
    setRows((current) =>
      current.map((row) => {
        if (row.id !== id) return row
        let next: EditableCandidate = { ...row, ...patch }
        if (patch.designators !== undefined) {
          const designators = splitDesignators(patch.designators)
          const quantity = Number(next.quantity)
          const fallbackTotal =
            Number.isSafeInteger(quantity) && quantity >= designators.length
              ? quantity
              : designators.length
          const instances = reconcileInstances(
            designators,
            next.packageName,
            row.instances,
            fallbackTotal
          )
          const quantities = instances.map((instance) => Number(instance.quantity))
          const total = quantities.every((entry) => Number.isSafeInteger(entry) && entry >= 1)
            ? quantities.reduce((sum, entry) => sum + entry, 0)
            : fallbackTotal
          next = { ...next, instances, quantity: String(total) }
        } else if (patch.quantity !== undefined) {
          const quantity = Number(patch.quantity)
          if (Number.isSafeInteger(quantity) && quantity >= row.instances.length) {
            next = {
              ...next,
              instances: createInstances(
                splitDesignators(next.designators),
                quantity,
                next.packageName,
                row.instances
              ),
            }
          }
        }
        if (patch.packageName !== undefined && patch.packageName.trim() === "") {
          next = {
            ...next,
            instances: next.instances.map((instance) =>
              instance.packageName.trim().length > 0 ? { ...instance, packageName: "" } : instance
            ),
          }
        }
        return {
          ...next,
          needsAttention: reconcileConflictAttention(
            row.needsAttention,
            next.instances,
            next.packageName
          ),
          match: recomputeMatch(row, next.fullName, next.packageName, knownMaterials),
        }
      })
    )
    setError(null)
  }

  const updateInstance = (id: string, index: number, patch: Partial<EditableInstance>) => {
    touchedRef.current = true
    setRows((current) =>
      current.map((row) => {
        if (row.id !== id) return row
        const previousDerivedName = deriveInstanceName(row.instances)
        const previousFullName = row.fullName.trim()
        const previousPackage = commonInstanceField(row.instances, "packageName")
        const instances = row.instances.map((instance, entryIndex) =>
          entryIndex === index ? { ...instance, ...patch } : instance
        )
        const quantities = instances.map((instance) => Number(instance.quantity))
        const quantityValid =
          quantities.length > 0 &&
          quantities.every((quantity) => Number.isSafeInteger(quantity) && quantity >= 1)
        const nextDerivedName = deriveInstanceName(instances)
        const allPackagesCleared =
          instances.length > 0 &&
          instances.every((instance) => instance.packageName.trim().length === 0)
        const nextPackage = allPackagesCleared ? "" : commonInstanceField(instances, "packageName")
        const fullNameShouldSync =
          !previousFullName ||
          previousFullName === previousDerivedName ||
          namesMatch(previousFullName, previousDerivedName)
        const fullName = fullNameShouldSync ? nextDerivedName : row.fullName
        const packageName = allPackagesCleared
          ? ""
          : nextPackage &&
              (!row.packageName.trim() ||
                row.packageName.trim() === previousPackage ||
                namesMatch(row.packageName, previousPackage))
            ? nextPackage
            : row.packageName
        return {
          ...row,
          instances,
          designators: instances.map((instance) => instance.designator.trim()).join(", "),
          fullName,
          packageName,
          needsAttention: reconcileConflictAttention(row.needsAttention, instances, packageName),
          match: recomputeMatch(row, fullName, packageName, knownMaterials),
          ...(quantityValid
            ? { quantity: String(quantities.reduce((sum, quantity) => sum + quantity, 0)) }
            : {}),
        }
      })
    )
    setError(null)
  }

  const requestRowFocus = (id: string, index: number) => {
    setCursor(index)
    const targetPage = Math.floor(index / PAGE_SIZE)
    if (targetPage !== safePage) setPage(targetPage)
    setFocusRequest(id)
  }

  const mergeWithPrevious = (index: number) => {
    if (index <= 0) return
    const previous = rows[index - 1]
    const row = rows[index]
    if (!previous || !row) return
    const previousInstances =
      previous.instances.length > 0
        ? previous.instances
        : createInstances(
            splitDesignators(previous.designators),
            Number(previous.quantity),
            previous.packageName,
            []
          )
    const rowInstances =
      row.instances.length > 0
        ? row.instances
        : createInstances(
            splitDesignators(row.designators),
            Number(row.quantity),
            row.packageName,
            []
          )
    const instances = [...previousInstances, ...rowInstances]
    const designators = instances.map((instance) => instance.designator.trim())
    if (new Set(designators).size !== designators.length) {
      setError("合并失败：两个候选存在重复位号。")
      return
    }
    const quantity = instances.reduce((sum, instance) => sum + Number(instance.quantity), 0)
    if (!Number.isSafeInteger(quantity)) {
      setError("合并失败：合并后的数量不是安全整数。")
      return
    }
    const previousInbound = previous.inboundQuantity.trim()
    const rowInbound = row.inboundQuantity.trim()
    if (previousInbound && rowInbound && previousInbound !== rowInbound) {
      setError("合并失败：两个候选的入库数量不同，请先统一后再合并。")
      return
    }
    const previousFullName = previous.fullName.trim()
    const rowFullName = row.fullName.trim()
    if (
      previousFullName &&
      rowFullName &&
      previousFullName !== rowFullName &&
      !namesMatch(previousFullName, rowFullName)
    ) {
      setError(
        `合并失败：两个候选的 fullName 不同（${previousFullName} / ${rowFullName}），请先统一后再合并。`
      )
      return
    }
    const previousPackage = previous.packageName.trim()
    const rowPackage = row.packageName.trim()
    if (
      previousPackage &&
      rowPackage &&
      previousPackage !== rowPackage &&
      !namesMatch(previousPackage, rowPackage)
    ) {
      setError(
        `合并失败：两个候选的封装不同（${previousPackage} / ${rowPackage}），请先统一后再合并。`
      )
      return
    }
    const decision = previous.decision === "add" ? row.decision : previous.decision
    const reasons = [previous.reason.trim(), row.reason.trim()].filter(
      (reason) => reason.length > 0
    )
    const reason = [...new Set(reasons)].join("；")
    const sameIdentity = previousFullName === rowFullName && previousPackage === rowPackage
    const useRowIdentity =
      rowFullName.length > 0 &&
      (!previousFullName ||
        (previousFullName !== rowFullName &&
          previous.match.status !== "existing" &&
          row.match.status === "existing"))
    const mergedFullName = useRowIdentity ? rowFullName : previousFullName || rowFullName
    const mergedPackage = previousPackage || rowPackage
    const mergedMatch = sameIdentity
      ? mergeMatch(previous.match, row.match)
      : useRowIdentity
        ? row.match
        : previousFullName
          ? previous.match
          : row.match
    touchedRef.current = true
    setRows((current) =>
      current
        .map((entry, entryIndex) =>
          entryIndex === index - 1
            ? {
                ...entry,
                ...(useRowIdentity
                  ? {
                      originId: row.originId,
                      baseName: row.baseName,
                      variantName: row.variantName,
                    }
                  : {}),
                fullName: mergedFullName,
                packageName: mergedPackage,
                description: mergeText(previous.description, row.description),
                deviceDetails: mergeText(previous.deviceDetails, row.deviceDetails),
                evidence: [...new Set([...previous.evidence, ...row.evidence])],
                needsAttention: reconcileConflictAttention(
                  [...new Set([...previous.needsAttention, ...row.needsAttention])],
                  instances,
                  mergedPackage
                ),
                match: mergedMatch,
                designators: designators.join(", "),
                instances,
                quantity: String(quantity),
                decision,
                reason,
                inboundQuantity: previousInbound || rowInbound,
              }
            : entry
        )
        .filter((_, entryIndex) => entryIndex !== index)
    )
    requestRowFocus(previous.id, index - 1)
    setError(null)
  }

  const splitRow = (index: number) => {
    const row = rows[index]
    if (!row) return
    const designators = splitDesignators(row.designators)
    if (designators.length <= 1) return
    if (row.inboundQuantity.trim()) {
      setError("拆分失败：请先清空入库数量后再拆分。")
      return
    }
    const total = Number(row.quantity)
    if (!Number.isSafeInteger(total) || total < designators.length) {
      setError("拆分失败：数量必须不小于位号数，请先调整数量。")
      return
    }
    const fallbackQuantities = distributeQuantity(total, designators.length)
    const instanceByDesignator = new Map(
      row.instances.map((instance) => [instance.designator.trim(), instance] as const)
    )
    const usedIds = new Set(rows.map((entry) => entry.id))
    const parts = designators.map((designator, partIndex) => {
      let suffix = 1
      let id = `${row.originId}~${suffix}`
      while (usedIds.has(id)) {
        suffix += 1
        id = `${row.originId}~${suffix}`
      }
      usedIds.add(id)
      const existing = instanceByDesignator.get(designator)
      const existingQuantity = Number(existing?.quantity)
      const quantity =
        existing && Number.isSafeInteger(existingQuantity) && existingQuantity >= 1
          ? existingQuantity
          : (fallbackQuantities[partIndex] ?? 1)
      const instance: EditableInstance = existing
        ? { ...existing, designator, quantity: String(quantity) }
        : {
            id: createInstanceId(),
            designator,
            partName: "",
            value: "",
            packageName: row.packageName,
            quantity: String(quantity),
            evidence: [],
          }
      return {
        ...row,
        id,
        designators: designator,
        instances: [instance],
        quantity: String(quantity),
        inboundQuantity: "",
        needsAttention: reconcileConflictAttention(row.needsAttention, [instance], row.packageName),
      }
    })
    touchedRef.current = true
    setRows((current) => [...current.slice(0, index), ...parts, ...current.slice(index + 1)])
    const first = parts[0]
    if (first) requestRowFocus(first.id, index)
    setError(null)
  }

  const submit = (action: AssistantApprovalAction) => {
    if (disabled) return
    touchedRef.current = true
    const errors = validateRows(rows, partialConfirmed, batch.coverage.partial, action)
    if (errors.length > 0) {
      setError(errors[0] ?? "候选校验失败。")
      return
    }
    const verdicts: AssistantApprovalItemVerdict[] = rows.map((row) => ({
      itemId: row.originId,
      rowId: row.id,
      decision: row.decision,
      reason: row.decision === "add" ? null : row.reason.trim() || null,
      action,
      partialConfirmed,
      edits:
        row.decision === "add"
          ? {
              fullName: row.fullName.trim(),
              packageName: row.packageName.trim(),
              description: row.description.trim(),
              deviceDetails: row.deviceDetails.trim(),
              quantity: Number(row.quantity),
              designators: splitDesignators(row.designators),
              instances: row.instances.map((instance) => ({
                designator: instance.designator.trim(),
                partName: instance.partName.trim(),
                value: instance.value.trim(),
                packageName: instance.packageName.trim(),
                quantity: Number(instance.quantity),
              })),
              inboundQuantity: row.inboundQuantity.trim() ? Number(row.inboundQuantity) : null,
            }
          : null,
    }))
    const visibleOrigins = new Set(rows.map((row) => row.originId))
    for (const item of batch.items) {
      if (visibleOrigins.has(item.id)) continue
      verdicts.push({
        itemId: item.id,
        rowId: item.id,
        decision: "skip",
        reason: "已合并到上一行",
        action,
        partialConfirmed,
        edits: null,
      })
    }
    const draft = { rows, partialConfirmed } satisfies StoredNetlistReview
    if (onDraftChange) {
      onDraftChange(draft)
    } else if (approvalId) {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(netlistReviewStorageKey(approvalId), JSON.stringify(draft))
        }
      } catch {
        // Keep the in-memory review usable even if storage is full.
      }
    }
    onConfirm(verdicts)
  }

  React.useEffect(() => {
    if (!focusRequest) return
    const row = Array.from(
      sectionRef.current?.querySelectorAll<HTMLElement>("[data-netlist-row]") ?? []
    ).find((entry) => entry.dataset.netlistRow === focusRequest)
    if (!row) return
    row.focus()
    setFocusRequest(null)
  }, [focusRequest])

  const focusRow = (index: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, index))
    const target = rows[next]
    if (!target) return
    requestRowFocus(target.id, next)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (disabled || event.nativeEvent.isComposing) return
    if (event.metaKey || event.ctrlKey) {
      if (event.key === "Enter") {
        event.preventDefault()
        submit(event.shiftKey ? "write-materials" : "create-demand")
      }
      return
    }
    const activeRow =
      event.target instanceof HTMLElement
        ? (event.target.closest<HTMLElement>("[data-netlist-row]") ??
          event.target.closest<HTMLElement>("[data-netlist-detail-for]"))
        : null
    const activeId = activeRow?.dataset.netlistRow ?? activeRow?.dataset.netlistDetailFor
    const activeIndex = activeId ? rows.findIndex((row) => row.id === activeId) : -1
    const index = activeIndex >= 0 ? activeIndex : cursor
    const row = rows[index]
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
      if (event.key === "Escape") {
        event.preventDefault()
        event.target.blur()
        if (row) setFocusRequest(row.id)
      }
      return
    }
    if (event.key === "j" || event.key === "ArrowDown") {
      event.preventDefault()
      focusRow(index + 1)
      return
    }
    if (event.key === "k" || event.key === "ArrowUp") {
      event.preventDefault()
      focusRow(index - 1)
      return
    }
    if (row && (event.key === "1" || event.key === "2" || event.key === "3")) {
      event.preventDefault()
      const decision: AssistantApprovalItemDecision =
        event.key === "1" ? "add" : event.key === "2" ? "skip" : "problem"
      update(row.id, { decision })
      setCursor(index)
      setFocusRequest(row.id)
    }
  }

  return (
    <div className="grid gap-3 rounded-lg border border-border/70 bg-background/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium">
          <ListChecks className="size-3.5 text-primary" />
          {batch.name} · 审核 {batch.items.length} 个候选 / {reviewedInstanceCount} 个实例 · 覆盖{" "}
          {batch.coverage.componentCount} 个候选 / {batch.coverage.instanceCount} 个实例 · build ×{" "}
          {batch.buildQuantity}
        </span>
        <Badge variant={batch.coverage.partial ? "destructive" : "secondary"}>
          {batch.coverage.format} · {Math.round(batch.coverage.formatConfidence * 100)}%
        </Badge>
      </div>

      {batch.coverage.partial ? (
        <Alert variant="destructive">
          <TriangleAlert className="mt-0.5 size-4" />
          <AlertTitle>部分覆盖结果</AlertTitle>
          <AlertDescription>
            未处理：{batch.coverage.unprocessed.join("、") || "未说明"}。应用前必须显式确认。
          </AlertDescription>
        </Alert>
      ) : null}

      {batch.warnings.length > 0 ? (
        <ul className="grid gap-1 text-xs text-muted-foreground">
          {batch.warnings.slice(0, 6).map((warning) => (
            <li key={warning}>· {warning}</li>
          ))}
          {batch.warnings.length > 6 ? <li>· 还有 {batch.warnings.length - 6} 条警告</li> : null}
        </ul>
      ) : null}

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>候选校验失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <section
        ref={sectionRef}
        className="tm-netlist-review"
        aria-label="网表候选审核表"
        aria-keyshortcuts="j k 1 2 3 Control+Enter Meta+Enter Shift+Control+Enter Shift+Meta+Enter"
        onKeyDown={handleKeyDown}
      >
        <table className="tm-netlist-review__table">
          <thead>
            <tr>
              <th scope="col">候选 / 位号</th>
              <th scope="col">封装 / 数量</th>
              <th scope="col">库存匹配</th>
              <th scope="col">决定</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const index = rows.findIndex((entry) => entry.id === row.id)
              return (
                <React.Fragment key={row.id}>
                  <tr data-netlist-row={row.id} tabIndex={-1}>
                    <td data-label="候选 / 位号">
                      <Input
                        aria-label={`候选 ${row.id} fullName`}
                        value={row.fullName}
                        disabled={disabled}
                        onChange={(event) => update(row.id, { fullName: event.target.value })}
                      />
                      <Input
                        aria-label={`候选 ${row.id} 位号`}
                        value={row.designators}
                        disabled={disabled}
                        onChange={(event) => update(row.id, { designators: event.target.value })}
                      />
                      <div className="flex flex-wrap gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={disabled || index <= 0}
                          onClick={() => mergeWithPrevious(index)}
                        >
                          合并到上一行
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={disabled || splitDesignators(row.designators).length <= 1}
                          onClick={() => splitRow(index)}
                        >
                          拆分
                        </Button>
                      </div>
                    </td>
                    <td data-label="封装 / 数量">
                      <Input
                        aria-label={`候选 ${row.id} 封装`}
                        value={row.packageName}
                        disabled={disabled}
                        onChange={(event) => update(row.id, { packageName: event.target.value })}
                      />
                      <Input
                        aria-label={`候选 ${row.id} 数量`}
                        type="number"
                        min={1}
                        value={row.quantity}
                        disabled={disabled}
                        onChange={(event) => update(row.id, { quantity: event.target.value })}
                      />
                      <Input
                        aria-label={`候选 ${row.id} 入库数量`}
                        type="number"
                        min={1}
                        placeholder="入库数量（可选）"
                        value={row.inboundQuantity}
                        disabled={disabled}
                        onChange={(event) =>
                          update(row.id, { inboundQuantity: event.target.value })
                        }
                      />
                    </td>
                    <td data-label="库存匹配">
                      <Badge variant={MATCH_VARIANTS[row.match.status]}>
                        {MATCH_LABELS[row.match.status]}
                      </Badge>
                      {row.match.currentQuantity !== null ? (
                        <small>在库 {row.match.currentQuantity}</small>
                      ) : null}
                      {row.match.note ? <small>{row.match.note}</small> : null}
                      {row.needsAttention.length > 0 ? (
                        <small>需关注：{row.needsAttention.join("；")}</small>
                      ) : null}
                    </td>
                    <td data-label="决定">
                      <div className="flex flex-wrap gap-1">
                        {(["add", "skip", "problem"] as const).map((decision) => (
                          <Button
                            key={decision}
                            type="button"
                            size="sm"
                            variant={row.decision === decision ? "default" : "outline"}
                            aria-pressed={row.decision === decision}
                            aria-label={`候选 ${row.id} ${DECISION_LABELS[decision]}`}
                            disabled={disabled}
                            onClick={() => update(row.id, { decision })}
                          >
                            {DECISION_LABELS[decision]}
                          </Button>
                        ))}
                      </div>
                      {row.decision !== "add" ? (
                        <Input
                          aria-label={`候选 ${row.id} 原因`}
                          placeholder="原因（可选）"
                          value={row.reason}
                          disabled={disabled}
                          onChange={(event) => update(row.id, { reason: event.target.value })}
                        />
                      ) : null}
                    </td>
                  </tr>
                  {row.description ||
                  row.deviceDetails ||
                  row.evidence.length > 0 ||
                  row.instances.length > 0 ? (
                    <tr className="tm-netlist-review__detail" data-netlist-detail-for={row.id}>
                      <td colSpan={4}>
                        <details>
                          <summary>说明与证据</summary>
                          {row.instances.length > 0 ? (
                            <div className="tm-netlist-review__instances">
                              <p>designator 级实例</p>
                              {row.instances.map((instance, instanceIndex) => (
                                <div key={instance.id} className="tm-netlist-review__instance">
                                  <Input
                                    aria-label={`候选 ${row.id} 实例 ${instanceIndex + 1} 位号`}
                                    value={instance.designator}
                                    disabled={disabled}
                                    onChange={(event) =>
                                      updateInstance(row.id, instanceIndex, {
                                        designator: event.target.value,
                                      })
                                    }
                                  />
                                  <Input
                                    aria-label={`候选 ${row.id} 实例 ${instanceIndex + 1} 型号`}
                                    placeholder="partName"
                                    value={instance.partName}
                                    disabled={disabled}
                                    onChange={(event) =>
                                      updateInstance(row.id, instanceIndex, {
                                        partName: event.target.value,
                                      })
                                    }
                                  />
                                  <Input
                                    aria-label={`候选 ${row.id} 实例 ${instanceIndex + 1} 值`}
                                    placeholder="value"
                                    value={instance.value}
                                    disabled={disabled}
                                    onChange={(event) =>
                                      updateInstance(row.id, instanceIndex, {
                                        value: event.target.value,
                                      })
                                    }
                                  />
                                  <Input
                                    aria-label={`候选 ${row.id} 实例 ${instanceIndex + 1} 封装`}
                                    placeholder="packageName"
                                    value={instance.packageName}
                                    disabled={disabled}
                                    onChange={(event) =>
                                      updateInstance(row.id, instanceIndex, {
                                        packageName: event.target.value,
                                      })
                                    }
                                  />
                                  <Input
                                    aria-label={`候选 ${row.id} 实例 ${instanceIndex + 1} 数量`}
                                    type="number"
                                    min={1}
                                    value={instance.quantity}
                                    disabled={disabled}
                                    onChange={(event) =>
                                      updateInstance(row.id, instanceIndex, {
                                        quantity: event.target.value,
                                      })
                                    }
                                  />
                                  {instance.evidence.length > 0 ? (
                                    <ul>
                                      {instance.evidence.map((evidence) => (
                                        <li key={`${instance.id}-${evidence}`}>{evidence}</li>
                                      ))}
                                    </ul>
                                  ) : null}
                                </div>
                              ))}
                            </div>
                          ) : null}
                          {row.description ? <p>{row.description}</p> : null}
                          {row.deviceDetails ? <p>{row.deviceDetails}</p> : null}
                          {row.evidence.length > 0 ? (
                            <ul>
                              {row.evidence.map((evidence) => (
                                <li key={`${row.id}-${evidence}`}>{evidence}</li>
                              ))}
                            </ul>
                          ) : null}
                        </details>
                      </td>
                    </tr>
                  ) : null}
                </React.Fragment>
              )
            })}
          </tbody>
        </table>
      </section>

      {pageCount > 1 ? (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || safePage <= 0}
            onClick={() => setPage(Math.max(0, safePage - 1))}
          >
            <ChevronLeft className="size-4" />
            上一页
          </Button>
          <span>
            第 {safePage + 1} / {pageCount} 页 · 共 {rows.length} 条
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || safePage >= pageCount - 1}
            onClick={() => setPage(Math.min(pageCount - 1, safePage + 1))}
          >
            下一页
            <ChevronRight className="size-4" />
          </Button>
        </div>
      ) : null}

      {batch.coverage.partial ? (
        <label className="flex items-start gap-2 text-xs">
          <input
            type="checkbox"
            checked={partialConfirmed}
            disabled={disabled}
            onChange={(event) => {
              touchedRef.current = true
              setPartialConfirmed(event.target.checked)
            }}
          />
          <span>我确认这是部分覆盖结果，仍要应用选中的候选行。</span>
        </label>
      ) : null}

      {retry ? (
        <p className="text-xs text-muted-foreground">
          上次提交失败，候选与编辑已保留；修改后可直接重新提交。
        </p>
      ) : null}

      <p className="text-[11px] text-muted-foreground">
        键盘：j/k 或方向键切换行，1/2/3 设置应用/跳过/有问题，Cmd/Ctrl+Enter
        生成需求草稿，Shift+Cmd/Ctrl+Enter 写入库存物料。
      </p>

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={disabled} onClick={() => submit("create-demand")}>
          <Check className="size-4" />
          <span>{retry ? "重新提交生成需求草稿" : "生成需求草稿"}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => submit("write-materials")}
        >
          <Check className="size-4" />
          <span>{retry ? "重新提交写入库存物料" : "写入库存物料"}</span>
        </Button>
        {onCancel ? (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onCancel}>
            <X className="size-4" />
            <span>取消</span>
          </Button>
        ) : null}
      </div>
    </div>
  )
}
