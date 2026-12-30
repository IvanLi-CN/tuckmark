import { z } from "zod"

const inventoryTemplateSourceKindSchema = z.enum(["system", "user-template"])
export type InventoryTemplateSourceKind = z.infer<typeof inventoryTemplateSourceKindSchema>

export const inventoryFieldValueSchema = z.string().default("")

export const inventoryTemplateBindingSchema = z.object({
  id: z.string().min(1),
  templateSource: inventoryTemplateSourceKindSchema,
  templateId: z.string().min(1),
  templateName: z.string().min(1),
  printQuantity: z.number().int().positive().default(1),
  fieldOverrides: z.record(z.string(), inventoryFieldValueSchema).default({}),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
})
export type InventoryTemplateBinding = z.infer<typeof inventoryTemplateBindingSchema>

// Old material files can contain fields that Tuckmark no longer models. Preserve them on
// read/write so removing an obsolete field from the UI never deletes user data implicitly.
export const inventoryMaterialSchema = z
  .object({
    id: z.string().min(1),
    fullName: z.string().min(1),
    baseName: z.string().optional(),
    variantName: z.string().optional(),
    packageName: z.string().optional(),
    description: z.string().default(""),
    deviceDetails: z.string().default(""),
    matrixCode: z.string().optional(),
    packagingRemark: z.string().default(""),
    currentQuantity: z.number().int().min(0).default(0),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    archivedAt: z.string().nullable().optional(),
    labelBindings: z.array(inventoryTemplateBindingSchema).default([]),
  })
  .passthrough()
export type InventoryMaterial = z.infer<typeof inventoryMaterialSchema>

export const inventoryAdjustmentKindSchema = z.enum(["in", "out", "correction"])
export type InventoryAdjustmentKind = z.infer<typeof inventoryAdjustmentKindSchema>

export const inventoryAdjustmentSchema = z.object({
  id: z.string().min(1),
  materialId: z.string().min(1),
  kind: inventoryAdjustmentKindSchema,
  quantityDelta: z.number().int(),
  targetQuantity: z.number().int().min(0).nullable(),
  quantityAfter: z.number().int().min(0),
  note: z.string().default(""),
  actor: z.string().min(1).default("unknown"),
  createdAt: z.string().min(1),
  demandId: z.string().min(1).optional(),
  demandLineId: z.string().min(1).optional(),
})
export type InventoryAdjustment = z.infer<typeof inventoryAdjustmentSchema>

export const inventoryDemandStatusSchema = z.enum(["draft", "active", "completed", "cancelled"])
export type InventoryDemandStatus = z.infer<typeof inventoryDemandStatusSchema>

export const inventoryDemandLineSchema = z
  .object({
    id: z.string().min(1),
    demandId: z.string().min(1),
    materialId: z.string().min(1).nullable(),
    fullName: z.string().min(1),
    packageName: z.string().optional(),
    description: z.string().default(""),
    deviceDetails: z.string().default(""),
    baseQuantity: z.number().int().positive(),
    quantityOverridden: z.boolean().default(false),
    requiredQuantity: z.number().int().positive(),
    fulfilledQuantity: z.number().int().min(0).default(0),
    activeReservedQuantity: z.number().int().min(0).default(0),
    releasedQuantity: z.number().int().min(0).default(0),
    lastReservationChangedAt: z.string().min(1).nullable().optional(),
    lastReservationChangedBy: z.string().min(1).nullable().optional(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .superRefine((line, ctx) => {
    if (line.fulfilledQuantity > line.requiredQuantity) {
      ctx.addIssue({
        code: "custom",
        message: "需求行已消耗数量不能超过需求数量。",
        path: ["fulfilledQuantity"],
      })
    }
    if (line.activeReservedQuantity > line.requiredQuantity - line.fulfilledQuantity) {
      ctx.addIssue({
        code: "custom",
        message: "需求行有效预留不能超过剩余需求数量。",
        path: ["activeReservedQuantity"],
      })
    }
    if (line.materialId === null && line.activeReservedQuantity > 0) {
      ctx.addIssue({
        code: "custom",
        message: "未匹配库存的器件不能持有预留。",
        path: ["activeReservedQuantity"],
      })
    }
  })
export type InventoryDemandLine = z.infer<typeof inventoryDemandLineSchema>

export const inventoryDemandSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    source: z.string().nullable().optional(),
    idempotencyKey: z.string().min(1).optional(),
    buildQuantity: z.number().int().positive().default(1),
    status: inventoryDemandStatusSchema,
    lines: z.array(inventoryDemandLineSchema),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .superRefine((demand, ctx) => {
    const lineIds = new Set<string>()
    const materialIds = new Set<string>()
    for (const line of demand.lines) {
      if (line.demandId !== demand.id) {
        ctx.addIssue({ code: "custom", message: "需求行必须属于当前需求单。", path: ["lines"] })
      }
      if (lineIds.has(line.id)) {
        ctx.addIssue({ code: "custom", message: "需求行 ID 不能重复。", path: ["lines"] })
      }
      lineIds.add(line.id)
      if (line.materialId) {
        if (materialIds.has(line.materialId)) {
          ctx.addIssue({
            code: "custom",
            message: "同一需求单内同一物料只能绑定一条需求行。",
            path: ["lines"],
          })
        }
        materialIds.add(line.materialId)
      }
      if (
        demand.status === "draft" &&
        (line.fulfilledQuantity > 0 || line.activeReservedQuantity > 0 || line.releasedQuantity > 0)
      ) {
        ctx.addIssue({
          code: "custom",
          message: "草稿需求行不能有消耗或预留数量。",
          path: ["lines"],
        })
      }
      if (
        (demand.status === "completed" || demand.status === "cancelled") &&
        line.activeReservedQuantity > 0
      ) {
        ctx.addIssue({ code: "custom", message: "终态需求行不能保留有效预留。", path: ["lines"] })
      }
    }
  })
export type InventoryDemand = z.infer<typeof inventoryDemandSchema>

export const inventoryAdjustmentTransactionSchema = z.object({
  schema: z.literal("tuckmark.inventory-adjustment-transaction.v1"),
  material: inventoryMaterialSchema,
  adjustment: inventoryAdjustmentSchema,
  demand: inventoryDemandSchema.optional(),
})
export type InventoryAdjustmentTransaction = z.infer<typeof inventoryAdjustmentTransactionSchema>

export const inventoryDirectorySnapshotSchema = z.object({
  materials: z.array(inventoryMaterialSchema),
  adjustments: z.array(inventoryAdjustmentSchema),
  demands: z.array(inventoryDemandSchema).default([]),
})
export type InventoryDirectorySnapshot = z.infer<typeof inventoryDirectorySnapshotSchema>

export const inventoryAdjustmentInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("in"),
    quantity: z.number().int().positive(),
    note: z.string().default(""),
    actor: z.string().min(1).default("unknown"),
    createdAt: z.string().optional(),
  }),
  z.object({
    kind: z.literal("out"),
    quantity: z.number().int().positive(),
    note: z.string().default(""),
    actor: z.string().min(1).default("unknown"),
    createdAt: z.string().optional(),
    demandId: z.string().min(1).optional(),
    demandLineId: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("correction"),
    targetQuantity: z.number().int().min(0),
    note: z.string().default(""),
    actor: z.string().min(1).default("unknown"),
    createdAt: z.string().optional(),
  }),
])
export type InventoryAdjustmentInput = z.infer<typeof inventoryAdjustmentInputSchema>

function createTimestamp(value?: string): string {
  return value && value.trim().length > 0 ? value : new Date().toISOString()
}

export function sortInventoryAdjustmentsNewestFirst(
  left: InventoryAdjustment,
  right: InventoryAdjustment
): number {
  return right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id)
}

export function sortInventoryMaterialsByName(
  left: InventoryMaterial,
  right: InventoryMaterial
): number {
  return (
    left.fullName.localeCompare(right.fullName, "en", { sensitivity: "base" }) ||
    left.id.localeCompare(right.id)
  )
}

export function computeMaterialQuantityFromAdjustments(
  adjustments: readonly InventoryAdjustment[]
): number {
  return adjustments.reduce((currentQuantity, adjustment) => {
    if (adjustment.kind === "correction") {
      return adjustment.quantityAfter
    }
    return currentQuantity + adjustment.quantityDelta
  }, 0)
}

export function materialMatchesQuery(material: InventoryMaterial, query: string): boolean {
  const normalized = query.trim().toLowerCase()
  if (!normalized) {
    return true
  }
  const fields = [
    material.fullName,
    material.baseName ?? "",
    material.variantName ?? "",
    material.packageName ?? "",
    material.description,
    material.deviceDetails,
    material.matrixCode ?? "",
    material.packagingRemark,
  ]
  return fields.some((field) => field.toLowerCase().includes(normalized))
}

export function buildInventoryMaterialFieldMap(
  material: InventoryMaterial
): Record<string, string> {
  return {
    fullName: material.fullName,
    name: material.fullName,
    model: material.fullName,
    baseName: material.baseName ?? "",
    variantName: material.variantName ?? "",
    packageName: material.packageName ?? "",
    package: material.packageName ?? "",
    description: material.description,
    remark: material.description,
    deviceDetails: material.deviceDetails,
    matrixCode: material.matrixCode ?? "",
    packagingRemark: material.packagingRemark,
    quantity: String(material.currentQuantity),
    currentQuantity: String(material.currentQuantity),
  }
}

export function buildInventoryTemplateInput(
  material: InventoryMaterial,
  binding: InventoryTemplateBinding
): Record<string, string> {
  return {
    ...buildInventoryMaterialFieldMap(material),
    ...binding.fieldOverrides,
  }
}

export function sortInventoryDemandsNewestFirst(
  left: InventoryDemand,
  right: InventoryDemand
): number {
  return right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id)
}

export function getInventoryReservedQuantity(
  demands: readonly InventoryDemand[],
  materialId: string
): number {
  return demands.reduce(
    (total, demand) =>
      total +
      demand.lines.reduce(
        (lineTotal, line) =>
          line.materialId === materialId ? lineTotal + line.activeReservedQuantity : lineTotal,
        0
      ),
    0
  )
}

export function getInventoryAvailableQuantity(
  material: InventoryMaterial,
  demands: readonly InventoryDemand[]
): number {
  return material.currentQuantity - getInventoryReservedQuantity(demands, material.id)
}

export function getInventoryDemandLineShortage(line: InventoryDemandLine): number {
  return Math.max(0, line.requiredQuantity - line.fulfilledQuantity - line.activeReservedQuantity)
}

export function validateInventoryDemands(
  materials: readonly InventoryMaterial[],
  demands: readonly InventoryDemand[]
): InventoryDemand[] {
  const parsedDemands = demands.map((demand) => inventoryDemandSchema.parse(demand))
  const materialMap = new Map(materials.map((material) => [material.id, material]))
  const demandIds = new Set<string>()
  const lineIds = new Set<string>()
  const reservedByMaterial = new Map<
    string,
    Array<{ readonly demandId: string; readonly lineId: string; readonly quantity: number }>
  >()

  for (const demand of parsedDemands) {
    if (demandIds.has(demand.id)) {
      throw new Error(`需求单 ID 重复：${demand.id}。`)
    }
    demandIds.add(demand.id)
    for (const line of demand.lines) {
      if (lineIds.has(line.id)) {
        throw new Error(`需求行 ID 重复：${line.id}。`)
      }
      lineIds.add(line.id)
      if (!line.materialId) {
        continue
      }
      const material = materialMap.get(line.materialId)
      if (!material) {
        throw new Error(`需求行 ${line.id} 引用了不存在的物料 ${line.materialId}。`)
      }
      if ((demand.status === "draft" || demand.status === "active") && material.archivedAt) {
        throw new Error(`物料 ${material.fullName} 已归档，不能绑定到草稿或进行中的需求单。`)
      }
      const entries = reservedByMaterial.get(material.id) ?? []
      entries.push({
        demandId: demand.id,
        lineId: line.id,
        quantity: line.activeReservedQuantity,
      })
      reservedByMaterial.set(material.id, entries)
    }
  }

  for (const [materialId, entries] of reservedByMaterial) {
    const material = materialMap.get(materialId)
    const reserved = entries.reduce((sum, entry) => sum + entry.quantity, 0)
    if (material && reserved > material.currentQuantity) {
      const lines = entries
        .map((entry) => `${entry.demandId}/${entry.lineId}（${entry.quantity}）`)
        .join("、")
      throw new Error(`物料 ${material.fullName} 的有效预留超过当前库存：${lines}。`)
    }
  }
  return parsedDemands
}

export function validateInventoryAdjustmentLinks(
  adjustments: readonly InventoryAdjustment[],
  demands: readonly InventoryDemand[]
): void {
  const demandMap = new Map(demands.map((demand) => [demand.id, demand]))
  for (const adjustment of adjustments) {
    const demandId = adjustment.demandId
    const demandLineId = adjustment.demandLineId
    if (Boolean(demandId) !== Boolean(demandLineId)) {
      throw new Error(`库存流水 ${adjustment.id} 的需求关联字段必须成对出现。`)
    }
    if (!demandId || !demandLineId) {
      continue
    }
    if (adjustment.kind !== "out") {
      throw new Error(`库存流水 ${adjustment.id} 只有出库可以关联需求行。`)
    }
    const demand = demandMap.get(demandId)
    if (!demand) {
      throw new Error(`库存流水 ${adjustment.id} 引用了不存在的需求单 ${demandId}。`)
    }
    const line = demand.lines.find((item) => item.id === demandLineId)
    if (!line) {
      throw new Error(`库存流水 ${adjustment.id} 引用了不存在的需求行 ${demandLineId}。`)
    }
    if (line.materialId !== adjustment.materialId) {
      throw new Error(`库存流水 ${adjustment.id} 的物料与需求行不一致。`)
    }
  }
}

export function ensureInventoryMaterialDemandMutationAllowed(args: {
  materialId: string
  demands: readonly InventoryDemand[]
  action: "archive" | "delete"
}): void {
  for (const demand of args.demands) {
    for (const line of demand.lines) {
      if (line.materialId !== args.materialId) {
        continue
      }
      if (args.action === "delete") {
        throw new Error("物料仍被需求单引用，不能彻底删除。")
      }
      if (demand.status === "draft" || demand.status === "active") {
        throw new Error("物料仍被草稿或进行中的需求单引用，不能归档。")
      }
    }
  }
}

export type InventoryDemandDraftLineInput = {
  id: string
  materialId?: string | null
  fullName: string
  packageName?: string
  description?: string
  deviceDetails?: string
  baseQuantity: number
  quantityOverridden?: boolean
  requiredQuantity?: number
}

export type InventoryDemandDraftInput = {
  id: string
  name: string
  source?: string | null
  idempotencyKey?: string
  buildQuantity?: number
  lines: InventoryDemandDraftLineInput[]
  createdAt?: string
  updatedAt?: string
}

export class InventoryDemandConfirmationRequiredError extends Error {
  readonly code = "confirmation-required" as const
  readonly releaseQuantity: number

  constructor(message: string, releaseQuantity: number) {
    super(message)
    this.name = "InventoryDemandConfirmationRequiredError"
    this.releaseQuantity = releaseQuantity
  }
}

export type InventoryDemandUpdateLineInput = InventoryDemandDraftLineInput

export function updateInventoryDemand(args: {
  demand: InventoryDemand
  name?: string
  source?: string | null
  buildQuantity?: number
  lines: InventoryDemandUpdateLineInput[]
  materials: readonly InventoryMaterial[]
  demands: readonly InventoryDemand[]
  actor: string
  now?: string
  confirmReservationRelease?: boolean
}): InventoryDemand {
  const now = args.now ?? new Date().toISOString()
  const demand = inventoryDemandSchema.parse(args.demand)
  if (demand.status === "completed" || demand.status === "cancelled") {
    throw new Error("已完成或已取消的需求单不能编辑。")
  }
  const buildQuantity = args.buildQuantity ?? demand.buildQuantity
  if (!Number.isSafeInteger(buildQuantity) || buildQuantity < 1) {
    throw new Error("需求单 buildQuantity 必须是正整数。")
  }
  const name = (args.name ?? demand.name).trim()
  if (!name) {
    throw new Error("需求单名称不能为空。")
  }
  const source = args.source === undefined ? (demand.source ?? null) : args.source?.trim() || null
  const existingById = new Map(demand.lines.map((line) => [line.id, line] as const))
  const seenIds = new Set<string>()
  let releaseNeeded = 0
  const lines = args.lines.map((input, index) => {
    const id = input.id?.trim() ?? ""
    if (!id) {
      throw new Error(`第 ${index + 1} 个需求行缺少 ID。`)
    }
    if (seenIds.has(id)) {
      throw new Error(`需求行 ID 重复：${id}。`)
    }
    seenIds.add(id)
    const fullName = input.fullName.trim()
    if (!fullName) {
      throw new Error(`第 ${index + 1} 个需求行缺少名称。`)
    }
    if (!Number.isSafeInteger(input.baseQuantity) || input.baseQuantity < 1) {
      throw new Error(`第 ${index + 1} 个需求行的每 build 数量必须是正整数。`)
    }
    const existing = existingById.get(id)
    const quantityOverridden =
      input.quantityOverridden ??
      (input.requiredQuantity !== undefined ? true : (existing?.quantityOverridden ?? false))
    const requiredQuantity = quantityOverridden
      ? (input.requiredQuantity ?? existing?.requiredQuantity ?? input.baseQuantity * buildQuantity)
      : input.baseQuantity * buildQuantity
    if (!Number.isSafeInteger(requiredQuantity) || requiredQuantity < 1) {
      throw new Error(`第 ${index + 1} 个需求行的需求数量必须是正整数。`)
    }
    const materialId = input.materialId?.trim() || null
    const packageName =
      input.packageName === undefined
        ? existing?.packageName
        : input.packageName.trim() || undefined
    const description =
      input.description === undefined ? (existing?.description ?? "") : input.description.trim()
    const deviceDetails =
      input.deviceDetails === undefined
        ? (existing?.deviceDetails ?? "")
        : input.deviceDetails.trim()
    if (!existing) {
      return inventoryDemandLineSchema.parse({
        id,
        demandId: demand.id,
        materialId,
        fullName,
        packageName,
        description,
        deviceDetails,
        baseQuantity: input.baseQuantity,
        quantityOverridden,
        requiredQuantity,
        fulfilledQuantity: 0,
        activeReservedQuantity: 0,
        releasedQuantity: 0,
        createdAt: now,
        updatedAt: now,
      })
    }
    if (requiredQuantity < existing.fulfilledQuantity) {
      throw new Error(
        `第 ${index + 1} 个需求行的需求数量不能低于已消耗 ${existing.fulfilledQuantity}。`
      )
    }
    if (materialId !== existing.materialId && existing.fulfilledQuantity > 0) {
      throw new Error(`第 ${index + 1} 个需求行已有消耗，不能改绑物料。`)
    }
    let activeReservedQuantity = existing.activeReservedQuantity
    let releasedQuantity = existing.releasedQuantity
    let lastReservationChangedAt = existing.lastReservationChangedAt ?? null
    let lastReservationChangedBy = existing.lastReservationChangedBy ?? null
    if (materialId !== existing.materialId && activeReservedQuantity > 0) {
      releaseNeeded += activeReservedQuantity
      releasedQuantity += activeReservedQuantity
      activeReservedQuantity = 0
      lastReservationChangedAt = now
      lastReservationChangedBy = args.actor
    }
    const capacity = requiredQuantity - existing.fulfilledQuantity
    if (activeReservedQuantity > capacity) {
      const excess = activeReservedQuantity - capacity
      releaseNeeded += excess
      releasedQuantity += excess
      activeReservedQuantity = capacity
      lastReservationChangedAt = now
      lastReservationChangedBy = args.actor
    }
    return inventoryDemandLineSchema.parse({
      ...existing,
      materialId,
      fullName,
      packageName,
      description,
      deviceDetails,
      baseQuantity: input.baseQuantity,
      quantityOverridden,
      requiredQuantity,
      activeReservedQuantity,
      releasedQuantity,
      lastReservationChangedAt,
      lastReservationChangedBy,
      updatedAt: now,
    })
  })
  if (demand.status === "active") {
    for (const existing of demand.lines) {
      if (!seenIds.has(existing.id)) {
        throw new Error("进行中的需求单不能移除需求行。")
      }
    }
  }
  if (releaseNeeded > 0 && !args.confirmReservationRelease) {
    throw new InventoryDemandConfirmationRequiredError(
      `此修改需要释放 ${releaseNeeded} 个有效预留，请确认后继续。`,
      releaseNeeded
    )
  }
  const next = maybeAutoCompleteInventoryDemand(
    inventoryDemandSchema.parse({
      ...demand,
      name,
      source,
      buildQuantity,
      lines,
      updatedAt: now,
    }),
    args.actor,
    now
  )
  const allDemands = args.demands.some((item) => item.id === demand.id)
    ? args.demands.map((item) => (item.id === demand.id ? next : item))
    : [...args.demands, next]
  validateInventoryDemands(args.materials, allDemands)
  return next
}

export function createInventoryDemandDraft(args: InventoryDemandDraftInput): InventoryDemand {
  const createdAt = args.createdAt ?? args.updatedAt ?? new Date().toISOString()
  const updatedAt = args.updatedAt ?? createdAt
  const buildQuantity = args.buildQuantity ?? 1
  if (!Number.isSafeInteger(buildQuantity) || buildQuantity < 1) {
    throw new Error("需求单 buildQuantity 必须是正整数。")
  }
  const name = args.name.trim()
  if (!name) {
    throw new Error("需求单名称不能为空。")
  }
  const source = args.source?.trim() || null
  const idempotencyKey = args.idempotencyKey?.trim() || undefined
  const lines = args.lines.map((line, index) => {
    const id = line.id.trim()
    if (!id) {
      throw new Error(`第 ${index + 1} 个需求行缺少 ID。`)
    }
    const fullName = line.fullName.trim()
    if (!fullName) {
      throw new Error(`第 ${index + 1} 个需求行缺少名称。`)
    }
    if (!Number.isSafeInteger(line.baseQuantity) || line.baseQuantity < 1) {
      throw new Error(`第 ${index + 1} 个需求行的数量必须是正整数。`)
    }
    const quantityOverridden = line.quantityOverridden ?? line.requiredQuantity !== undefined
    const requiredQuantity = quantityOverridden
      ? (line.requiredQuantity ?? line.baseQuantity * buildQuantity)
      : line.baseQuantity * buildQuantity
    if (!Number.isSafeInteger(requiredQuantity) || requiredQuantity < 1) {
      throw new Error(`第 ${index + 1} 个需求行的需求数量必须是正整数。`)
    }
    return inventoryDemandLineSchema.parse({
      id,
      demandId: args.id,
      materialId: line.materialId?.trim() || null,
      fullName,
      packageName: line.packageName?.trim() || undefined,
      description: line.description?.trim() ?? "",
      deviceDetails: line.deviceDetails?.trim() ?? "",
      baseQuantity: line.baseQuantity,
      quantityOverridden,
      requiredQuantity,
      fulfilledQuantity: 0,
      activeReservedQuantity: 0,
      releasedQuantity: 0,
      createdAt,
      updatedAt,
    })
  })
  return inventoryDemandSchema.parse({
    id: args.id,
    name,
    source,
    buildQuantity,
    status: "draft",
    ...(idempotencyKey ? { idempotencyKey } : {}),
    lines,
    createdAt,
    updatedAt,
  })
}

export function activateInventoryDemand(args: {
  demand: InventoryDemand
  materials: readonly InventoryMaterial[]
  demands: readonly InventoryDemand[]
  actor: string
  now?: string
}): InventoryDemand {
  const now = args.now ?? new Date().toISOString()
  const demand = inventoryDemandSchema.parse(args.demand)
  if (demand.status !== "draft") {
    throw new Error("只有草稿需求单可以激活。")
  }
  if (demand.lines.length === 0) {
    throw new Error("需求单至少需要一条需求行才能激活。")
  }
  const materialMap = new Map(args.materials.map((material) => [material.id, material]))
  const allDemands = args.demands.some((item) => item.id === demand.id)
    ? args.demands.map((item) => (item.id === demand.id ? demand : item))
    : [...args.demands, demand]
  validateInventoryDemands(args.materials, allDemands)
  const lines = demand.lines.map((line) => {
    if (!line.materialId) {
      return line
    }
    const material = materialMap.get(line.materialId)
    if (!material) {
      throw new Error(`需求行引用了不存在的物料 ${line.materialId}。`)
    }
    if (material.archivedAt) {
      throw new Error(`已归档物料不能预留：${material.fullName}。`)
    }
    const available = getInventoryAvailableQuantity(material, allDemands)
    const capacity = line.requiredQuantity - line.fulfilledQuantity
    const reserve = Math.min(capacity, Math.max(0, available))
    return inventoryDemandLineSchema.parse({
      ...line,
      activeReservedQuantity: reserve,
      lastReservationChangedAt: reserve > 0 ? now : line.lastReservationChangedAt,
      lastReservationChangedBy: reserve > 0 ? args.actor : line.lastReservationChangedBy,
      updatedAt: now,
    })
  })
  const next = inventoryDemandSchema.parse({ ...demand, status: "active", lines, updatedAt: now })
  validateInventoryDemands(
    args.materials,
    allDemands.map((item) => (item.id === demand.id ? next : item))
  )
  return next
}

export function adjustInventoryDemandLineReservation(args: {
  demand: InventoryDemand
  lineId: string
  delta: number
  materials: readonly InventoryMaterial[]
  demands: readonly InventoryDemand[]
  actor: string
  now?: string
}): InventoryDemand {
  const now = args.now ?? new Date().toISOString()
  if (!Number.isSafeInteger(args.delta) || args.delta === 0) {
    throw new Error("预留调整数量必须是非零整数。")
  }
  const demand = inventoryDemandSchema.parse(args.demand)
  if (demand.status !== "active") {
    throw new Error("只有进行中的需求单可以调整预留。")
  }
  const lineIndex = demand.lines.findIndex((line) => line.id === args.lineId)
  const line = demand.lines[lineIndex]
  if (!line) {
    throw new Error(`需求行 ${args.lineId} 不存在。`)
  }
  if (!line.materialId) {
    throw new Error("未匹配库存的器件不能预留。")
  }
  const material = args.materials.find((item) => item.id === line.materialId)
  if (!material) {
    throw new Error(`物料 ${line.materialId} 不存在。`)
  }
  if (material.archivedAt) {
    throw new Error(`已归档物料不能预留：${material.fullName}。`)
  }
  const allDemands = args.demands.some((item) => item.id === demand.id)
    ? args.demands.map((item) => (item.id === demand.id ? demand : item))
    : [...args.demands, demand]
  validateInventoryDemands(args.materials, allDemands)
  let nextLine: InventoryDemandLine
  if (args.delta > 0) {
    const capacity = line.requiredQuantity - line.fulfilledQuantity
    if (line.activeReservedQuantity + args.delta > capacity) {
      throw new Error("预留数量不能超过剩余需求数量。")
    }
    const available = getInventoryAvailableQuantity(material, allDemands)
    if (args.delta > available) {
      throw new Error(`可用库存不足，当前可用 ${Math.max(0, available)}。`)
    }
    nextLine = inventoryDemandLineSchema.parse({
      ...line,
      activeReservedQuantity: line.activeReservedQuantity + args.delta,
      lastReservationChangedAt: now,
      lastReservationChangedBy: args.actor,
      updatedAt: now,
    })
  } else {
    const release = -args.delta
    if (release > line.activeReservedQuantity) {
      throw new Error("释放数量不能超过当前有效预留。")
    }
    nextLine = inventoryDemandLineSchema.parse({
      ...line,
      activeReservedQuantity: line.activeReservedQuantity - release,
      releasedQuantity: line.releasedQuantity + release,
      lastReservationChangedAt: now,
      lastReservationChangedBy: args.actor,
      updatedAt: now,
    })
  }
  const next = inventoryDemandSchema.parse({
    ...demand,
    lines: demand.lines.map((item, index) => (index === lineIndex ? nextLine : item)),
    updatedAt: now,
  })
  validateInventoryDemands(
    args.materials,
    allDemands.map((item) => (item.id === demand.id ? next : item))
  )
  return next
}

function releaseDemandReservations(
  demand: InventoryDemand,
  status: "completed" | "cancelled",
  actor: string,
  now: string
): InventoryDemand {
  const lines = demand.lines.map((line) =>
    line.activeReservedQuantity > 0
      ? inventoryDemandLineSchema.parse({
          ...line,
          releasedQuantity: line.releasedQuantity + line.activeReservedQuantity,
          activeReservedQuantity: 0,
          lastReservationChangedAt: now,
          lastReservationChangedBy: actor,
          updatedAt: now,
        })
      : line
  )
  return inventoryDemandSchema.parse({ ...demand, status, lines, updatedAt: now })
}

export function completeInventoryDemand(args: {
  demand: InventoryDemand
  actor: string
  now?: string
  force?: boolean
}): InventoryDemand {
  const now = args.now ?? new Date().toISOString()
  const demand = inventoryDemandSchema.parse(args.demand)
  if (demand.status !== "active") {
    throw new Error("只有进行中的需求单可以完成。")
  }
  if (
    !args.force &&
    (demand.lines.length === 0 ||
      demand.lines.some(
        (line) => !line.materialId || line.fulfilledQuantity !== line.requiredQuantity
      ))
  ) {
    throw new Error("需求单仍有未满足的需求行；请确认后显式完成。")
  }
  return releaseDemandReservations(demand, "completed", args.actor, now)
}

export function cancelInventoryDemand(args: {
  demand: InventoryDemand
  actor: string
  now?: string
}): InventoryDemand {
  const now = args.now ?? new Date().toISOString()
  const demand = inventoryDemandSchema.parse(args.demand)
  if (demand.status !== "active") {
    throw new Error("只有进行中的需求单可以取消。")
  }
  return releaseDemandReservations(demand, "cancelled", args.actor, now)
}

export function maybeAutoCompleteInventoryDemand(
  demand: InventoryDemand,
  actor: string,
  now = new Date().toISOString()
): InventoryDemand {
  const parsed = inventoryDemandSchema.parse(demand)
  if (
    parsed.status !== "active" ||
    parsed.lines.length === 0 ||
    parsed.lines.some(
      (line) => !line.materialId || line.fulfilledQuantity !== line.requiredQuantity
    )
  ) {
    return parsed
  }
  return completeInventoryDemand({ demand: parsed, actor, now })
}

export function applyInventoryAdjustment(args: {
  material: InventoryMaterial
  input: InventoryAdjustmentInput
  adjustmentId: string
  demands?: readonly InventoryDemand[]
  demand?: InventoryDemand
}): {
  material: InventoryMaterial
  adjustment: InventoryAdjustment
  demand?: InventoryDemand
} {
  const material = inventoryMaterialSchema.parse(args.material)
  const rawInput = args.input as InventoryAdjustmentInput & {
    demandId?: unknown
    demandLineId?: unknown
  }
  if (
    rawInput.kind !== "out" &&
    (rawInput.demandId !== undefined || rawInput.demandLineId !== undefined)
  ) {
    throw new Error("只有出库可以关联需求行。")
  }
  const input = inventoryAdjustmentInputSchema.parse(args.input)
  const createdAt = createTimestamp(input.createdAt)
  const reserved = getInventoryReservedQuantity(args.demands ?? [], material.id)
  let nextQuantity = material.currentQuantity
  let quantityDelta = 0
  let targetQuantity: number | null = null
  let nextDemand = args.demand ? inventoryDemandSchema.parse(args.demand) : undefined
  let demandId: string | undefined
  let demandLineId: string | undefined

  switch (input.kind) {
    case "in":
      quantityDelta = input.quantity
      nextQuantity = material.currentQuantity + input.quantity
      break
    case "out": {
      if (input.demandId || input.demandLineId) {
        if (!input.demandId || !input.demandLineId) {
          throw new Error("关联出库必须同时指定需求单和需求行。")
        }
        if (!nextDemand || nextDemand.id !== input.demandId) {
          throw new Error("关联出库的需求单不存在或未加载。")
        }
        if (nextDemand.status !== "active") {
          throw new Error("只有进行中的需求单可以关联出库。")
        }
        const lineIndex = nextDemand.lines.findIndex((line) => line.id === input.demandLineId)
        const line = nextDemand.lines[lineIndex]
        if (!line) {
          throw new Error(`需求行 ${input.demandLineId} 不存在。`)
        }
        if (line.materialId !== material.id) {
          throw new Error("需求行绑定的物料与出库物料不一致。")
        }
        if (input.quantity > line.activeReservedQuantity) {
          throw new Error(`需求行有效预留不足，仅剩 ${line.activeReservedQuantity}。`)
        }
        if (line.fulfilledQuantity + input.quantity > line.requiredQuantity) {
          throw new Error("出库数量不能超过需求行剩余需求。")
        }
        const nextLines = nextDemand.lines.map((item, index) =>
          index === lineIndex
            ? inventoryDemandLineSchema.parse({
                ...item,
                activeReservedQuantity: item.activeReservedQuantity - input.quantity,
                fulfilledQuantity: item.fulfilledQuantity + input.quantity,
                lastReservationChangedAt: createdAt,
                lastReservationChangedBy: input.actor,
                updatedAt: createdAt,
              })
            : item
        )
        nextDemand = maybeAutoCompleteInventoryDemand(
          inventoryDemandSchema.parse({ ...nextDemand, lines: nextLines, updatedAt: createdAt }),
          input.actor,
          createdAt
        )
        demandId = input.demandId
        demandLineId = input.demandLineId
      } else {
        const available = material.currentQuantity - reserved
        if (input.quantity > available) {
          throw new Error(`库存不足，可用 ${Math.max(0, available)}（已预留 ${reserved}）。`)
        }
      }
      quantityDelta = -input.quantity
      nextQuantity = material.currentQuantity - input.quantity
      if (nextQuantity < 0) {
        throw new Error(`库存不足，当前仅剩 ${material.currentQuantity}。`)
      }
      break
    }
    case "correction":
      if (input.targetQuantity < reserved) {
        throw new Error(`目标库存 ${input.targetQuantity} 低于已预留 ${reserved}，请先释放预留。`)
      }
      targetQuantity = input.targetQuantity
      quantityDelta = input.targetQuantity - material.currentQuantity
      nextQuantity = input.targetQuantity
      break
  }

  const adjustment = inventoryAdjustmentSchema.parse({
    id: args.adjustmentId,
    materialId: material.id,
    kind: input.kind,
    quantityDelta,
    targetQuantity,
    quantityAfter: nextQuantity,
    note: input.note,
    actor: input.actor,
    createdAt,
    ...(demandId && demandLineId ? { demandId, demandLineId } : {}),
  })

  return {
    material: inventoryMaterialSchema.parse({
      ...material,
      currentQuantity: nextQuantity,
      updatedAt: createdAt,
    }),
    adjustment,
    ...(nextDemand ? { demand: nextDemand } : {}),
  }
}

export function ensureInventoryMaterialDeletionAllowed(args: {
  material: InventoryMaterial
  adjustments: readonly InventoryAdjustment[]
}): void {
  if (args.adjustments.length > 0) {
    throw new Error("已有库存流水的物料只能归档，不能彻底删除。")
  }
}

export function ensureInventoryMaterialActive(
  material: InventoryMaterial,
  action = "执行此操作"
): void {
  if (material.archivedAt) {
    throw new Error(`已归档物料不能${action}，请先恢复。`)
  }
}
