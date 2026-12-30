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

const NETLIST_CONFLICT_ATTENTION_PATTERN =
  /(?:实例料号冲突|实例值冲突|实例封装冲突|与实例封装冲突)：/u

/** Whether a needsAttention entry describes an unresolved field conflict. */
export function isNetlistConflictAttention(message: string): boolean {
  return NETLIST_CONFLICT_ATTENTION_PATTERN.test(message)
}

/** Field conflicts within one candidate row that must block applying it. */
export function netlistComponentFieldConflicts(
  packageName: string,
  instances: readonly {
    readonly partName?: string
    readonly value?: string
    readonly packageName?: string
  }[]
): string[] {
  const partNames = new Set<string>()
  const values = new Set<string>()
  const packageNames = new Set<string>()
  for (const instance of instances) {
    const partName = instance.partName?.trim() ?? ""
    const value = instance.value?.trim() ?? ""
    const instancePackage = instance.packageName?.trim() ?? ""
    if (partName) partNames.add(partName)
    if (value) values.add(value)
    if (instancePackage) packageNames.add(instancePackage)
  }
  const conflicts: string[] = []
  if (partNames.size > 1) {
    conflicts.push(`实例料号冲突：${[...partNames].join("、")}`)
  }
  if (values.size > 1) {
    conflicts.push(`实例值冲突：${[...values].join("、")}`)
  }
  if (packageNames.size > 1) {
    conflicts.push(`实例封装冲突：${[...packageNames].join("、")}`)
  }
  const candidatePackage = packageName.trim()
  if (
    candidatePackage &&
    packageNames.size > 0 &&
    [...packageNames].some((name) => name !== candidatePackage)
  ) {
    conflicts.push(`候选封装 ${candidatePackage} 与实例封装冲突：${[...packageNames].join("、")}`)
  }
  return conflicts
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
  const instanceByDesignator = new Map<string, NetlistInstance>()

  for (const instance of normalized.instances) {
    if (instanceByDesignator.has(instance.designator)) {
      errors.push(`实例位号重复：${instance.designator}。`)
      continue
    }
    instanceByDesignator.set(instance.designator, instance)
  }

  const claimed = new Map<string, string[]>()
  for (const component of normalized.components) {
    const seen = new Set<string>()
    for (const designator of component.designators) {
      if (seen.has(designator)) {
        errors.push(`候选 ${component.id} 的位号重复：${designator}。`)
        continue
      }
      seen.add(designator)
      const list = claimed.get(designator) ?? []
      if (!list.includes(component.id)) list.push(component.id)
      claimed.set(designator, list)
    }
  }
  for (const [designator, ids] of claimed) {
    if (ids.length > 1) {
      warnings.add(`位号 ${designator} 同时出现在多个候选中：${ids.join(", ")}。`)
    }
  }

  const components = normalized.components.map((component) => {
    if (componentIds.has(component.id)) {
      errors.push(`候选 ID 重复：${component.id}。`)
    }
    componentIds.add(component.id)
    if (!component.fullName.trim()) {
      warnings.add(`候选 ${component.id} 缺少 fullName，应用前需要补全。`)
    }
    const attention = [...component.needsAttention]
    const addAttention = (message: string) => {
      if (!attention.includes(message)) attention.push(message)
    }
    if (component.evidence.length === 0) {
      errors.push(`候选 ${component.id} 缺少证据。`)
    }
    for (const [index, evidence] of component.evidence.entries()) {
      if (!evidence.excerpt.trim() && !(evidence.locator?.trim() ?? "")) {
        errors.push(`候选 ${component.id} 的第 ${index + 1} 条证据缺少 excerpt 或 locator。`)
      }
    }
    const seen = new Set<string>()
    let total = 0
    const componentInstances: NetlistInstance[] = []
    for (const designator of component.designators) {
      if (seen.has(designator)) continue
      seen.add(designator)
      const instance = instanceByDesignator.get(designator)
      if (!instance) {
        errors.push(`候选 ${component.id} 引用了不存在的实例 ${designator}。`)
        continue
      }
      componentInstances.push(instance)
      total += instance.quantity
      if (!instance.partName.trim() && !instance.value.trim()) {
        addAttention(`实例 ${designator} 缺少料号与值`)
      }
      if (!instance.evidence.excerpt.trim() && !(instance.evidence.locator?.trim() ?? "")) {
        errors.push(`实例 ${designator} 的证据缺少 excerpt 或 locator。`)
      }
      const conflicts = claimed.get(designator) ?? []
      if (conflicts.length > 1) {
        addAttention(`位号 ${designator} 同时出现在多个候选中：${conflicts.join("、")}`)
      }
    }
    for (const conflict of netlistComponentFieldConflicts(
      component.packageName,
      componentInstances
    )) {
      addAttention(conflict)
    }
    if (total !== component.quantity) {
      errors.push(
        `候选 ${component.id} 的数量 ${component.quantity} 与位号实例合计 ${total} 不一致。`
      )
    }
    if (attention.length > 0) {
      warnings.add(`候选 ${component.id} 需要关注：${attention.join("；")}`)
    }
    return attention.length === component.needsAttention.length
      ? component
      : { ...component, needsAttention: attention }
  })
  for (const designator of instanceByDesignator.keys()) {
    if (!claimed.has(designator)) {
      errors.push(`实例 ${designator} 未被任何候选引用。`)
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

  const finalPackage = { ...normalized, components, warnings: [...warnings] }
  return { package: finalPackage, errors, warnings: [...warnings] }
}

/** Apply the package's skipped flags and return only rows that would be applied. */
export function selectableNetlistComponents(
  packageValue: NetlistCandidatePackage
): NetlistComponent[] {
  return packageValue.components.filter((component) => !component.skipped)
}

export const NETLIST_MAX_INSTANCES = 2_000
export const NETLIST_MAX_COMPONENTS = 1_000
