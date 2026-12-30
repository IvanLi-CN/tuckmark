import type {
  AssistantApprovalAction,
  AssistantApprovalItemVerdict,
  AssistantNetlistBatch,
  AssistantNetlistCandidate,
  AssistantNetlistMatch,
} from "@tuckmark/assistant"
import type { InventoryMaterial } from "@tuckmark/inventory"

import {
  isNetlistConflictAttention,
  NETLIST_MAX_COMPONENTS,
  NETLIST_MAX_INSTANCES,
  type NetlistCandidatePackage,
  type NetlistComponent,
  netlistComponentFieldConflicts,
  selectableNetlistComponents,
  validateNetlistCandidatePackage,
} from "../../../../packages/core/src/web.js"

export const NETLIST_CANDIDATE_TOOL = "inventory_netlist_candidates"

export type NetlistCandidateToolArgs = {
  readonly name: string
  readonly source: string | null
  readonly buildQuantity: number
  readonly package: NetlistCandidatePackage
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export function readNetlistCandidateToolArgs(input: unknown): NetlistCandidateToolArgs {
  const args = asRecord(input)
  if (!args) throw new Error("网表候选工具入参必须是对象。")
  const name = text(args.name)
  if (!name) throw new Error("工具入参 name 必须是非空字符串。")
  const buildQuantity = args.buildQuantity === undefined ? 1 : args.buildQuantity
  if (
    typeof buildQuantity !== "number" ||
    !Number.isSafeInteger(buildQuantity) ||
    buildQuantity < 1
  ) {
    throw new Error("工具入参 buildQuantity 必须是正整数。")
  }
  const validation = validateNetlistCandidatePackage(args.package)
  if (validation.errors.length > 0) {
    throw new Error(validation.errors.join("；"))
  }
  if (validation.package.instances.length > NETLIST_MAX_INSTANCES) {
    throw new Error(
      `netlist-limit：实例数 ${validation.package.instances.length} 超过上限 ${NETLIST_MAX_INSTANCES}。`
    )
  }
  if (validation.package.components.length > NETLIST_MAX_COMPONENTS) {
    throw new Error(
      `netlist-limit：候选数 ${validation.package.components.length} 超过上限 ${NETLIST_MAX_COMPONENTS}。`
    )
  }
  if (validation.package.components.length === 0) {
    throw new Error("未识别到任何器件候选。")
  }
  return {
    name,
    source: text(args.source) || null,
    buildQuantity,
    package: { ...validation.package, warnings: [...validation.warnings] },
  }
}

export type NetlistMatchMaterial = {
  readonly id: string
  readonly fullName: string
  readonly baseName?: string | null
  readonly packageName?: string | null
  readonly currentQuantity: number
  readonly archivedAt?: string | null
}

export function matchNetlistCandidate(
  candidate: Pick<NetlistComponent, "fullName" | "packageName">,
  materials: readonly NetlistMatchMaterial[]
): AssistantNetlistMatch {
  const name = candidate.fullName.trim()
  if (!name) {
    return {
      status: "new",
      materialId: null,
      currentQuantity: null,
      packageName: null,
      note: "缺少 fullName，无法匹配库存。",
    }
  }
  const active = materials.filter((material) => !material.archivedAt)
  const exact = active.filter((material) => material.fullName.trim() === name)
  if (exact.length === 1) {
    const material = exact[0]
    if (!material) throw new Error("unreachable")
    const packageMismatch =
      candidate.packageName.trim() &&
      material.packageName?.trim() &&
      candidate.packageName.trim() !== material.packageName.trim()
    return {
      status: "existing",
      materialId: material.id,
      currentQuantity: material.currentQuantity,
      packageName: material.packageName ?? null,
      note: packageMismatch
        ? `封装不同：候选 ${candidate.packageName.trim()}，库存 ${material.packageName?.trim() ?? "未知"}`
        : null,
    }
  }
  if (exact.length > 1) {
    return {
      status: "ambiguous",
      materialId: null,
      currentQuantity: null,
      packageName: null,
      note: `库存中有 ${exact.length} 个同名物料。`,
    }
  }
  const archivedExact = materials.filter(
    (material) => material.archivedAt && material.fullName.trim() === name
  )
  if (archivedExact.length > 0) {
    return {
      status: "ambiguous",
      materialId: null,
      currentQuantity: null,
      packageName: null,
      note: `库存中存在已归档同名物料：${archivedExact
        .map((material) => material.fullName.trim())
        .join("、")}。请先恢复该物料，或改用其他名称。`,
    }
  }
  const lower = name.toLowerCase()
  const similar = active.filter((material) => material.fullName.trim().toLowerCase() === lower)
  if (similar.length > 0) {
    return {
      status: "ambiguous",
      materialId: null,
      currentQuantity: null,
      packageName: null,
      note: `大小写不同或近似名称：${similar.map((material) => material.fullName).join("、")}`,
    }
  }
  const normalized = normalizeSpecText(name)
  const parameterSimilar =
    normalized.length > 0
      ? active.filter((material) => {
          const fullName = normalizeSpecText(material.fullName)
          const baseName = normalizeSpecText(material.baseName ?? "")
          return (
            (fullName.length > 0 && fullName === normalized) ||
            (baseName.length > 0 && baseName === normalized)
          )
        })
      : []
  if (parameterSimilar.length > 0) {
    return {
      status: "ambiguous",
      materialId: null,
      currentQuantity: null,
      packageName: null,
      note: `参数化名称近似：${parameterSimilar.map((material) => material.fullName).join("、")}`,
    }
  }
  return {
    status: "new",
    materialId: null,
    currentQuantity: null,
    packageName: null,
    note: null,
  }
}

function normalizeSpecText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/µ|μ/gu, "u")
    .replace(/[()（）]/gu, "")
    .replace(/ω|ohms?/gu, "")
    .replace(/[/\s]+/gu, " ")
    .replace(/\s*(陶瓷电容|厚膜电阻|电容|电阻|电感)$/u, "")
    .trim()
}

/** Known inventory materials derivable from the batch's read-only matches. */
export function netlistBatchMatchMaterials(batch: AssistantNetlistBatch): NetlistMatchMaterial[] {
  if (Array.isArray(batch.materials)) {
    return batch.materials.map((material) => ({
      id: material.id,
      fullName: material.fullName,
      baseName: material.baseName ?? null,
      packageName: material.packageName ?? null,
      currentQuantity: material.currentQuantity,
      archivedAt: material.archivedAt ?? null,
    }))
  }
  const byId = new Map<string, NetlistMatchMaterial>()
  for (const item of batch.items) {
    if (item.match.status !== "existing" || !item.match.materialId) continue
    const fullName = item.fullName.trim()
    if (!fullName || byId.has(item.match.materialId)) continue
    byId.set(item.match.materialId, {
      id: item.match.materialId,
      fullName,
      baseName: item.baseName,
      packageName: item.match.packageName,
      currentQuantity: item.match.currentQuantity ?? 0,
    })
  }
  return [...byId.values()]
}

function evidenceLines(
  entries: readonly { sourceName: string; locator?: string | null; excerpt: string }[]
): string[] {
  return entries.map((entry) => {
    const parts = [entry.sourceName]
    if (entry.locator) parts.push(entry.locator)
    if (entry.excerpt) parts.push(entry.excerpt)
    return parts.join(" · ")
  })
}

export function buildNetlistApprovalBatch(
  args: NetlistCandidateToolArgs,
  materials: readonly InventoryMaterial[]
): AssistantNetlistBatch {
  const instanceByDesignator = new Map(
    args.package.instances.map((instance) => [instance.designator, instance] as const)
  )
  return {
    kind: "netlist-candidates",
    source: args.source,
    name: args.name,
    buildQuantity: args.buildQuantity,
    coverage: args.package.coverage,
    warnings: args.package.warnings,
    materials: materials.map((material) => ({
      id: material.id,
      fullName: material.fullName,
      baseName: material.baseName ?? null,
      packageName: material.packageName ?? null,
      currentQuantity: material.currentQuantity,
      archivedAt: material.archivedAt ?? null,
    })),
    items: selectableNetlistComponents(args.package).map(
      (candidate): AssistantNetlistCandidate => ({
        id: candidate.id,
        fullName: candidate.fullName,
        baseName: candidate.baseName,
        variantName: candidate.variantName,
        packageName: candidate.packageName,
        description: candidate.description,
        deviceDetails: candidate.deviceDetails,
        quantity: candidate.quantity,
        designators: candidate.designators,
        instances: candidate.designators.map((designator) => {
          const instance = instanceByDesignator.get(designator)
          return {
            designator,
            partName: instance?.partName ?? "",
            value: instance?.value ?? "",
            packageName: instance?.packageName ?? candidate.packageName,
            quantity: instance?.quantity ?? 1,
            evidence: instance ? evidenceLines([instance.evidence]) : [],
          }
        }),
        needsAttention: candidate.needsAttention,
        evidence: evidenceLines(candidate.evidence),
        match: matchNetlistCandidate(candidate, materials),
      })
    ),
  }
}

export type ResolvedNetlistCandidate = {
  readonly id: string
  readonly fullName: string
  readonly baseName: string
  readonly variantName: string
  readonly packageName: string
  readonly description: string
  readonly deviceDetails: string
  readonly baseNameCleared: boolean
  readonly packageNameCleared: boolean
  readonly descriptionCleared: boolean
  readonly deviceDetailsCleared: boolean
  readonly variantNameCleared: boolean
  readonly quantity: number
  readonly designators: readonly string[]
  readonly inboundQuantity: number | null
  readonly match: AssistantNetlistMatch
}

export type ResolvedNetlistCandidates = {
  readonly action: AssistantApprovalAction
  readonly selected: readonly ResolvedNetlistCandidate[]
  readonly skipped: readonly { readonly id: string; readonly reason: string | null }[]
  readonly problems: readonly { readonly id: string; readonly reason: string | null }[]
}

function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label}必须是正整数。`)
  }
  return value
}

function designatorsFrom(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("designators 必须是字符串数组。")
  const designators = value.map((entry) => (typeof entry === "string" ? entry.trim() : ""))
  if (designators.some((entry) => entry.length === 0)) {
    throw new Error("designators 不能包含空位号。")
  }
  if (new Set(designators).size !== designators.length) {
    throw new Error("designators 不能包含重复位号。")
  }
  return designators
}

type ParsedInstanceEdit = {
  designator: string
  partName: string
  value: string
  packageName: string
  quantity: number
}

function commonInstanceField(
  instances: readonly ParsedInstanceEdit[],
  field: "partName" | "value" | "packageName"
): string {
  const values = instances.map((instance) => instance[field].trim())
  if (values.length === 0 || values.some((entry) => entry.length === 0)) return ""
  const first = values[0]
  return values.every((entry) => entry === first) ? (first ?? "") : ""
}

function instanceEditsFrom(
  value: unknown,
  rowId: string,
  originals: readonly {
    readonly designator: string
    readonly partName: string
    readonly value: string
    readonly packageName: string
    readonly quantity: number
  }[]
): ParsedInstanceEdit[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const seen = new Set<string>()
  return value.map((entry, index) => {
    const record = asRecord(entry)
    if (!record) throw new Error(`候选 ${rowId} 的第 ${index + 1} 个实例不是对象。`)
    const fallback = originals[index]
    const designator = text(record.designator) || fallback?.designator || ""
    if (!designator) throw new Error(`候选 ${rowId} 的第 ${index + 1} 个实例缺少位号。`)
    if (seen.has(designator)) throw new Error(`候选 ${rowId} 的实例位号重复：${designator}。`)
    seen.add(designator)
    const source = originals.find((instance) => instance.designator === designator) ?? fallback
    return {
      designator,
      partName: record.partName === undefined ? (source?.partName ?? "") : text(record.partName),
      value: record.value === undefined ? (source?.value ?? "") : text(record.value),
      packageName:
        record.packageName === undefined ? (source?.packageName ?? "") : text(record.packageName),
      quantity:
        record.quantity === undefined
          ? (source?.quantity ?? 1)
          : positiveInteger(record.quantity, `候选 ${rowId} 的实例 ${designator} 数量`),
    }
  })
}

function derivedNameParts(fullName: string): { baseName: string; variantName: string } | null {
  const trimmed = fullName.trim()
  if (!trimmed) return null
  const slash = trimmed.indexOf("/")
  if (slash < 0) return { baseName: trimmed, variantName: "" }
  const baseName = trimmed.slice(0, slash).trim()
  const variantName = trimmed.slice(slash + 1).trim()
  if (!baseName) return null
  return { baseName, variantName }
}

function namesDerivedFromFullName(item: {
  readonly fullName: string
  readonly baseName: string
  readonly variantName: string
}): boolean {
  const derived = derivedNameParts(item.fullName)
  if (!derived) return false
  return (
    item.baseName.trim() === derived.baseName && item.variantName.trim() === derived.variantName
  )
}

/**
 * Resolve the review card's verdicts into validated rows for one write action.
 *
 * The action is chosen by the card, never by the model: every verdict carries
 * the same action, and mixing or omitting it is refused before any write.
 */
export function resolveNetlistCandidateVerdicts(args: {
  toolArgs: NetlistCandidateToolArgs
  verdicts: readonly AssistantApprovalItemVerdict[]
  materials: readonly InventoryMaterial[]
}): ResolvedNetlistCandidates {
  const batch = buildNetlistApprovalBatch(args.toolArgs, args.materials)
  const byId = new Map(batch.items.map((item) => [item.id, item] as const))
  const verdictsByItem = new Map<string, AssistantApprovalItemVerdict[]>()
  const seenRowIds = new Set<string>()
  let action: AssistantApprovalAction | null = null
  let partialConfirmed = false
  for (const verdict of args.verdicts) {
    if (!byId.has(verdict.itemId)) {
      throw new Error(`审批结果包含本批次没有的候选 ${verdict.itemId}。`)
    }
    if (
      verdict.decision !== "add" &&
      verdict.decision !== "skip" &&
      verdict.decision !== "problem"
    ) {
      throw new Error(`候选 ${verdict.itemId} 的决定无法识别。`)
    }
    const rowId = verdictRowId(verdict, verdict.itemId)
    if (seenRowIds.has(rowId)) {
      throw new Error(`审批结果重复标记了候选 ${rowId}。`)
    }
    seenRowIds.add(rowId)
    const entries = verdictsByItem.get(verdict.itemId) ?? []
    entries.push(verdict)
    verdictsByItem.set(verdict.itemId, entries)
    const verdictAction: unknown = verdict.action
    if (verdictAction === undefined || verdictAction === null || verdictAction === "") {
      throw new Error("请选择“写入库存物料”或“生成需求草稿”，且每个候选都必须携带相同的动作。")
    }
    if (verdictAction !== "write-materials" && verdictAction !== "create-demand") {
      throw new Error(`候选 ${verdict.itemId} 的动作无法识别。`)
    }
    if (action && action !== verdictAction) {
      throw new Error("一次审批只能选择“写入库存物料”或“生成需求草稿”中的一个动作。")
    }
    action = verdictAction
    if (verdict.partialConfirmed) partialConfirmed = true
  }
  if (!action) {
    throw new Error("请选择“写入库存物料”或“生成需求草稿”。")
  }
  if (batch.coverage.partial && !partialConfirmed) {
    throw new Error("该识别结果为部分覆盖，需要显式确认后才能应用。")
  }
  for (const item of batch.items) {
    if (!verdictsByItem.has(item.id)) {
      throw new Error(`缺少候选 ${item.id} 的审批决定，不能应用未审核的候选。`)
    }
  }
  const selected: ResolvedNetlistCandidate[] = []
  const skipped: { id: string; reason: string | null }[] = []
  const problems: { id: string; reason: string | null }[] = []
  for (const item of batch.items) {
    const itemVerdicts = verdictsByItem.get(item.id)
    if (!itemVerdicts || itemVerdicts.length === 0) {
      throw new Error(`缺少候选 ${item.id} 的审批决定，不能应用未审核的候选。`)
    }
    const entries: readonly AssistantApprovalItemVerdict[] = itemVerdicts
    for (const verdict of entries) {
      const rowId = verdictRowId(verdict, item.id)
      const decision = verdict.decision
      const reason = verdict.reason?.trim() || null
      if (decision === "skip") {
        skipped.push({ id: rowId, reason })
        continue
      }
      if (decision === "problem") {
        problems.push({ id: rowId, reason })
        continue
      }
      const edits = verdict.edits ?? null
      const instanceEdits = instanceEditsFrom(edits?.instances, rowId, item.instances ?? [])
      const originalFullName = item.fullName.trim()
      const fullName = (edits?.fullName ?? item.fullName).trim()
      if (!fullName) {
        throw new Error(`候选 ${rowId} 缺少 fullName，不能应用。`)
      }
      let quantity = positiveInteger(edits?.quantity ?? item.quantity, `候选 ${rowId} 的数量`)
      let designators =
        edits?.designators === undefined ? item.designators : designatorsFrom(edits.designators)
      if (instanceEdits) {
        const instanceDesignators = instanceEdits.map((instance) => instance.designator)
        const instanceTotal = instanceEdits.reduce((sum, instance) => sum + instance.quantity, 0)
        if (edits?.designators !== undefined) {
          if (
            instanceDesignators.length !== designators.length ||
            instanceDesignators.some((designator, index) => designator !== designators[index])
          ) {
            throw new Error(`候选 ${rowId} 的位号与实例明细不一致。`)
          }
        } else {
          designators = instanceDesignators
        }
        if (edits?.quantity !== undefined && quantity !== instanceTotal) {
          throw new Error(`候选 ${rowId} 的数量与实例合计 ${instanceTotal} 不一致。`)
        }
        if (edits?.quantity === undefined) quantity = instanceTotal
      }
      if (designators.length === 0) {
        throw new Error(`候选 ${rowId} 至少需要一个位号。`)
      }
      const inboundQuantity =
        edits?.inboundQuantity === undefined || edits.inboundQuantity === null
          ? null
          : positiveInteger(edits.inboundQuantity, `候选 ${rowId} 的入库数量`)
      const packageName =
        edits?.packageName !== undefined
          ? edits.packageName.trim()
          : item.packageName.trim() || commonInstanceField(instanceEdits ?? [], "packageName")
      const effectiveInstances = instanceEdits ?? item.instances ?? []
      const conflicts = netlistComponentFieldConflicts(packageName, effectiveInstances)
      if (instanceEdits === null && edits?.packageName === undefined) {
        for (const attention of item.needsAttention) {
          if (isNetlistConflictAttention(attention) && !conflicts.includes(attention)) {
            conflicts.push(attention)
          }
        }
      }
      if (conflicts.length > 0) {
        throw new Error(`候选 ${rowId} 存在未解决冲突：${conflicts.join("；")}。请修正或选择跳过。`)
      }
      const editRecord = asRecord(edits)
      const explicitBaseName =
        editRecord && typeof editRecord.baseName === "string" ? editRecord.baseName.trim() : null
      const explicitVariantName =
        editRecord && typeof editRecord.variantName === "string"
          ? editRecord.variantName.trim()
          : null
      let baseName = explicitBaseName ?? item.baseName
      let variantName = explicitVariantName ?? item.variantName
      if (
        fullName !== originalFullName &&
        namesDerivedFromFullName({
          fullName: originalFullName,
          baseName: item.baseName,
          variantName: item.variantName,
        })
      ) {
        const derived = derivedNameParts(fullName)
        if (explicitBaseName === null) baseName = derived?.baseName ?? ""
        if (explicitVariantName === null) variantName = derived?.variantName ?? ""
      }
      const match = matchNetlistCandidate({ fullName, packageName }, args.materials)
      if (action === "write-materials" && match.status === "ambiguous") {
        const detail = match.note?.replace(/。$/u, "") ?? "请修正 fullName 或选择跳过"
        throw new Error(
          `候选 ${rowId}「${fullName}」库存匹配存在歧义：${detail}。写入库存物料前必须先消除歧义。`
        )
      }
      selected.push({
        id: rowId,
        fullName,
        baseName,
        variantName,
        packageName,
        description: (edits?.description ?? item.description).trim(),
        deviceDetails: (edits?.deviceDetails ?? item.deviceDetails).trim(),
        baseNameCleared: explicitBaseName === "" && item.baseName.trim() !== "",
        packageNameCleared:
          packageName === "" &&
          edits?.packageName !== undefined &&
          edits.packageName.trim() === "" &&
          item.packageName.trim() !== "",
        descriptionCleared:
          edits?.description !== undefined &&
          edits.description.trim() === "" &&
          item.description.trim() !== "",
        deviceDetailsCleared:
          edits?.deviceDetails !== undefined &&
          edits.deviceDetails.trim() === "" &&
          item.deviceDetails.trim() !== "",
        variantNameCleared:
          fullName !== originalFullName &&
          namesDerivedFromFullName({
            fullName: originalFullName,
            baseName: item.baseName,
            variantName: item.variantName,
          }) &&
          explicitVariantName === null &&
          variantName === "",
        quantity,
        designators,
        inboundQuantity,
        match,
      })
    }
  }
  if (selected.length === 0) {
    throw new Error("没有选中任何候选行。")
  }
  const usedFullNames = new Map<string, string>()
  for (const row of selected) {
    const previous = usedFullNames.get(row.fullName)
    if (previous !== undefined) {
      throw new Error(`候选 ${row.id} 与候选 ${previous} 的 fullName 重复：${row.fullName}。`)
    }
    usedFullNames.set(row.fullName, row.id)
  }
  const usedDesignators = new Map<string, string>()
  for (const row of selected) {
    for (const designator of row.designators) {
      const previous = usedDesignators.get(designator)
      if (previous !== undefined) {
        throw new Error(`位号 ${designator} 同时出现在候选 ${previous} 和 ${row.id} 中。`)
      }
      usedDesignators.set(designator, row.id)
    }
  }
  return { action, selected, skipped, problems }
}

function verdictRowId(verdict: AssistantApprovalItemVerdict, itemId: string): string {
  if (verdict.rowId === undefined || verdict.rowId === null) return itemId
  const rowId = verdict.rowId.trim()
  if (!rowId) throw new Error(`候选 ${itemId} 的 rowId 不能为空。`)
  return rowId
}
