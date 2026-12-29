import { z } from "zod"

export const NETLIST_CANDIDATE_SCHEMA = "tuckmark.netlist-components.v1" as const

export const netlistEvidenceSchema = z.object({
  sourceName: z.string().min(1),
  locator: z.string().nullable().optional(),
  excerpt: z.string().default(""),
})
export type NetlistEvidence = z.infer<typeof netlistEvidenceSchema>

export const netlistInstanceSchema = z.object({
  designator: z.string().min(1),
  partName: z.string().default(""),
  value: z.string().default(""),
  packageName: z.string().default(""),
  quantity: z.number().int().positive().default(1),
  evidence: netlistEvidenceSchema,
})
export type NetlistInstance = z.infer<typeof netlistInstanceSchema>

export const netlistComponentSchema = z.object({
  id: z.string().min(1),
  fullName: z.string().default(""),
  baseName: z.string().default(""),
  variantName: z.string().default(""),
  packageName: z.string().default(""),
  description: z.string().default(""),
  deviceDetails: z.string().default(""),
  quantity: z.number().int().positive(),
  designators: z.array(z.string().min(1)).min(1),
  evidence: z.array(netlistEvidenceSchema).default([]),
  needsAttention: z.array(z.string()).default([]),
  skipped: z.boolean().default(false),
})
export type NetlistComponent = z.infer<typeof netlistComponentSchema>

export const netlistCoverageSchema = z.object({
  format: z.string().min(1),
  formatConfidence: z.number().min(0).max(1).default(0.5),
  instanceCount: z.number().int().min(0),
  componentCount: z.number().int().min(0),
  declaredCount: z.number().int().min(0).nullable().default(null),
  partial: z.boolean().default(false),
  unprocessed: z.array(z.string()).default([]),
})
export type NetlistCoverage = z.infer<typeof netlistCoverageSchema>

export const netlistCandidatePackageSchema = z.object({
  schema: z.literal(NETLIST_CANDIDATE_SCHEMA),
  source: z.object({
    name: z.string().min(1),
    inputType: z.string().min(1),
    format: z.string().min(1),
  }),
  instances: z.array(netlistInstanceSchema),
  components: z.array(netlistComponentSchema),
  coverage: netlistCoverageSchema,
  warnings: z.array(z.string()).default([]),
})
export type NetlistCandidatePackage = z.infer<typeof netlistCandidatePackageSchema>

export type NetlistCandidateValidation = {
  readonly package: NetlistCandidatePackage
  readonly errors: readonly string[]
  readonly warnings: readonly string[]
}

/** Parse a candidate package and report structural and business-rule errors. */
export function validateNetlistCandidatePackage(input: unknown): NetlistCandidateValidation {
  const parsed = netlistCandidatePackageSchema.parse(input)
  const errors: string[] = []
  const warnings = new Set(parsed.warnings)
  const unprocessed = [...parsed.coverage.unprocessed]
  let partial = parsed.coverage.partial
  if (
    parsed.coverage.declaredCount !== null &&
    parsed.instances.length < parsed.coverage.declaredCount
  ) {
    partial = true
    const gap = `声明 ${parsed.coverage.declaredCount} 个实例，实际识别 ${parsed.instances.length} 个`
    if (!unprocessed.includes(gap)) unprocessed.push(gap)
  }
  if (unprocessed.length > 0 && !partial) {
    partial = true
    warnings.add("coverage.unprocessed 非空，已自动标记为部分覆盖。")
  }
  if (partial && unprocessed.length === 0) {
    unprocessed.push("模型未说明未处理范围")
  }
  const normalized = {
    ...parsed,
    coverage: { ...parsed.coverage, partial, unprocessed },
  }
  const componentIds = new Set<string>()
  const designators = new Map<string, number>()

  for (const instance of normalized.instances) {
    if (designators.has(instance.designator)) {
      warnings.add(`实例位号重复：${instance.designator}，请核对冲突。`)
    }
    designators.set(instance.designator, instance.quantity)
  }

  for (const component of normalized.components) {
    if (componentIds.has(component.id)) {
      errors.push(`候选 ID 重复：${component.id}。`)
    }
    componentIds.add(component.id)
    if (!component.fullName.trim()) {
      warnings.add(`候选 ${component.id} 缺少 fullName，应用前需要补全。`)
    }
    const seen = new Set<string>()
    let total = 0
    for (const designator of component.designators) {
      if (seen.has(designator)) {
        errors.push(`候选 ${component.id} 的位号重复：${designator}。`)
        continue
      }
      seen.add(designator)
      const quantity = designators.get(designator)
      if (quantity === undefined) {
        errors.push(`候选 ${component.id} 引用了不存在的实例 ${designator}。`)
        continue
      }
      total += quantity
    }
    if (total !== component.quantity) {
      errors.push(
        `候选 ${component.id} 的数量 ${component.quantity} 与位号实例合计 ${total} 不一致。`
      )
    }
    if (component.needsAttention.length > 0) {
      warnings.add(`候选 ${component.id} 需要关注：${component.needsAttention.join("；")}`)
    }
  }

  const claimed = new Map<string, string[]>()
  for (const component of normalized.components) {
    for (const designator of component.designators) {
      const list = claimed.get(designator) ?? []
      list.push(component.id)
      claimed.set(designator, list)
    }
  }
  for (const [designator, ids] of claimed) {
    if (ids.length > 1) {
      warnings.add(`位号 ${designator} 同时出现在多个候选中：${ids.join(", ")}。`)
    }
  }

  if (normalized.coverage.instanceCount !== normalized.instances.length) {
    errors.push(
      `coverage.instanceCount=${normalized.coverage.instanceCount} 与实际实例数 ${normalized.instances.length} 不一致。`
    )
  }
  if (normalized.coverage.componentCount !== normalized.components.length) {
    errors.push(
      `coverage.componentCount=${normalized.coverage.componentCount} 与实际候选数 ${normalized.components.length} 不一致。`
    )
  }
  if (
    normalized.coverage.declaredCount !== null &&
    normalized.coverage.declaredCount !== normalized.instances.length
  ) {
    warnings.add(
      `源文件声明 ${normalized.coverage.declaredCount} 个器件，实际识别 ${normalized.instances.length} 个实例。`
    )
  }
  if (parsed.coverage.partial && parsed.coverage.unprocessed.length === 0) {
    warnings.add("识别结果标记为部分覆盖，但未列出未处理内容。")
  }

  return { package: normalized, errors, warnings: [...warnings] }
}

/** Apply the package's skipped flags and return only rows that would be applied. */
export function selectableNetlistComponents(
  packageValue: NetlistCandidatePackage
): NetlistComponent[] {
  return packageValue.components.filter((component) => !component.skipped)
}

export const NETLIST_MAX_INSTANCES = 2_000
export const NETLIST_MAX_COMPONENTS = 1_000
