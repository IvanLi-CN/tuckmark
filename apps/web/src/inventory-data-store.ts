import {
  activateInventoryDemand,
  adjustInventoryDemandLineReservation,
  agentImportTransactionSchema,
  applyInventoryAdjustment,
  cancelInventoryDemand,
  completeInventoryDemand,
  createInventoryDemandDraft,
  ensureInventoryMaterialActive,
  ensureInventoryMaterialDeletionAllowed,
  ensureInventoryMaterialDemandMutationAllowed,
  type InventoryAdjustment,
  type InventoryAdjustmentInput,
  type InventoryDemand,
  type InventoryDemandDraftInput,
  type InventoryMaterial,
  inventoryAdjustmentSchema,
  inventoryAdjustmentTransactionSchema,
  inventoryDemandSchema,
  inventoryMaterialSchema,
  materialMatchesQuery,
  sortInventoryAdjustmentsNewestFirst,
  sortInventoryDemandsNewestFirst,
  sortInventoryMaterialsByName,
  updateInventoryDemand,
  validateInventoryDemands,
} from "@tuckmark/inventory"
import { getSharedCrossTabCoordinator } from "./cross-tab-coordinator.js"
import {
  collectDirectoryFilesFromDirectoryHandle,
  loadConfiguredDataDirectoryHandle,
  removeEntryIfPresentFromDirectoryHandle,
  resolveDirectoryHandleFromDirectoryHandle,
  writeTextFileToDirectoryHandle,
} from "./data-directory-service.js"
import { assertDemoWriteAllowed } from "./demo/demo-runtime.js"
import { devdDataClient, isServerHttpDataSurface } from "./devd-data-client.js"
import {
  readBrowserLocalInventorySnapshot,
  writeBrowserLocalInventorySnapshot,
} from "./inventory-browser-storage.js"

const INVENTORY_ROOT = "inventory"
const MATERIALS_ROOT = `${INVENTORY_ROOT}/materials`
const ADJUSTMENTS_ROOT = `${INVENTORY_ROOT}/adjustments`
const DEMANDS_ROOT = `${INVENTORY_ROOT}/demands`
const TRANSACTIONS_ROOT = `${INVENTORY_ROOT}/transactions`
const AGENT_IMPORT_TRANSACTIONS_ROOT = `${INVENTORY_ROOT}/agent-import-transactions`

export type InventoryMaterialSaveArgs = {
  id?: string
  fullName: string
  baseName?: string
  variantName?: string
  packageName?: string
  description?: string
  deviceDetails?: string
  matrixCode?: string
  packagingRemark?: string
  labelBindings?: InventoryMaterial["labelBindings"]
}

export type InventoryDemandSaveArgs = {
  id?: string
  name: string
  source?: string | null
  idempotencyKey?: string
  buildQuantity?: number
  lines: Array<{
    id?: string
    materialId?: string | null
    fullName: string
    packageName?: string
    description?: string
    deviceDetails?: string
    baseQuantity: number
    quantityOverridden?: boolean
    requiredQuantity?: number
  }>
  actor?: string
  confirmReservationRelease?: boolean
}

type ListInventoryMaterialsOptions = {
  includeArchived?: boolean
}

type InventoryPersistence =
  | {
      kind: "data-directory"
      handle: FileSystemDirectoryHandle
    }
  | {
      kind: "browser-local"
    }

type InventoryAdjustmentIdempotencyOptions = {
  /** Reuse an already-applied exact inbound adjustment note (import retries). */
  skipIfNote?: string
  /** Allow matching an import note after stripping a duplicate-row batch-size suffix. */
  skipIfNoteMatch?: "exact" | "normalized"
  /** Atomically apply only the missing inbound delta for one approval marker. */
  idempotentInbound?: {
    marker: string
    /** Match legacy approval-only notes written before row-scoped markers. */
    legacyMarker?: string
    targetQuantity: number
  }
}

type InventoryAdjustmentPlan =
  | { kind: "apply"; input: InventoryAdjustmentInput }
  | { kind: "reuse"; adjustment: InventoryAdjustment }

function normalizeImportAdjustmentNote(note: string): string {
  return note.replace(/ \/ 批次行数 \d+(?=）$)/u, "")
}

function planInventoryAdjustment(
  args: InventoryAdjustmentIdempotencyOptions,
  materialId: string,
  input: InventoryAdjustmentInput,
  adjustments: readonly InventoryAdjustment[]
): InventoryAdjustmentPlan {
  if (args.skipIfNote && input.kind === "in") {
    const allowNormalized = args.skipIfNoteMatch === "normalized"
    const normalizedSkipNote = allowNormalized
      ? normalizeImportAdjustmentNote(args.skipIfNote)
      : undefined
    const existing = adjustments.find(
      (adjustment) =>
        adjustment.materialId === materialId &&
        adjustment.kind === "in" &&
        (adjustment.note === args.skipIfNote ||
          (allowNormalized &&
            normalizeImportAdjustmentNote(adjustment.note) === normalizedSkipNote))
    )
    if (existing) return { kind: "reuse", adjustment: existing }
  }
  if (args.idempotentInbound) {
    if (input.kind !== "in") {
      throw new Error("idempotentInbound 只能用于入库调整。")
    }
    const { marker, legacyMarker, targetQuantity } = args.idempotentInbound
    const matching = adjustments.filter(
      (adjustment) =>
        adjustment.materialId === materialId &&
        adjustment.kind === "in" &&
        (adjustment.note.includes(marker) ||
          (legacyMarker !== undefined && adjustment.note.includes(legacyMarker)))
    )
    const applied = matching.reduce(
      (sum, adjustment) => sum + Math.max(0, adjustment.quantityDelta),
      0
    )
    const delta = targetQuantity - applied
    if (delta < 0) {
      throw new Error(`本行已应用入库 ${applied}，不能减少到 ${targetQuantity}；请改用库存调整。`)
    }
    if (delta === 0) {
      const existing = matching[0]
      if (!existing) throw new Error("找不到已应用的入库调整。")
      return { kind: "reuse", adjustment: existing }
    }
    return { kind: "apply", input: { ...input, quantity: delta } }
  }
  return { kind: "apply", input }
}

async function runInventoryAccess<T>(task: () => Promise<T>): Promise<T> {
  return await getSharedCrossTabCoordinator().runRuntimeMutation(task)
}

function createId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function parseInventoryMaterial(input: unknown): InventoryMaterial {
  return inventoryMaterialSchema.parse(input)
}

function parseInventoryAdjustment(input: unknown): InventoryAdjustment {
  return inventoryAdjustmentSchema.parse(input)
}

function parseInventoryDemand(input: unknown): InventoryDemand {
  return inventoryDemandSchema.parse(input)
}

function isMissingDirectoryError(cause: unknown): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "name" in cause &&
    (cause as { name?: unknown }).name === "NotFoundError"
  )
}

async function resolveInventoryPersistence(): Promise<InventoryPersistence> {
  const handle = await loadConfiguredDataDirectoryHandle()
  if (!handle) {
    return { kind: "browser-local" }
  }
  try {
    if ((await handle.queryPermission({ mode: "readwrite" })) === "granted") {
      return { kind: "data-directory", handle }
    }
  } catch {
    // Fall through to browser-local persistence.
  }
  return { kind: "browser-local" }
}

async function readInventoryEntries<T>(
  handle: FileSystemDirectoryHandle,
  root: string,
  parser: (input: unknown) => T
): Promise<T[]> {
  try {
    const directory = await resolveDirectoryHandleFromDirectoryHandle(handle, root)
    const files = await collectDirectoryFilesFromDirectoryHandle(directory, root)
    return Array.from(files.values()).map((raw) => parser(JSON.parse(raw)))
  } catch (cause) {
    if (isMissingDirectoryError(cause)) {
      return []
    }
    throw cause
  }
}

async function writeJsonFile(
  handle: FileSystemDirectoryHandle,
  path: string,
  value: unknown
): Promise<void> {
  await writeTextFileToDirectoryHandle(handle, path, `${JSON.stringify(value, null, 2)}\n`)
}

async function recoverInventoryAdjustmentTransactions(
  handle: FileSystemDirectoryHandle
): Promise<void> {
  const transactions = await readInventoryEntries(
    handle,
    TRANSACTIONS_ROOT,
    inventoryAdjustmentTransactionSchema.parse
  )
  for (const transaction of transactions) {
    await writeJsonFile(
      handle,
      `${MATERIALS_ROOT}/${transaction.material.id}.json`,
      transaction.material
    )
    await writeJsonFile(
      handle,
      `${ADJUSTMENTS_ROOT}/${transaction.adjustment.id}.json`,
      transaction.adjustment
    )
    if (transaction.demand) {
      await writeJsonFile(
        handle,
        `${DEMANDS_ROOT}/${transaction.demand.id}.json`,
        transaction.demand
      )
    }
    const transactionsDirectory = await resolveDirectoryHandleFromDirectoryHandle(
      handle,
      TRANSACTIONS_ROOT
    )
    await removeEntryIfPresentFromDirectoryHandle(
      transactionsDirectory,
      `${transaction.adjustment.id}.json`
    )
  }
}

function ensureAgentImportWritePath(relativePath: string): void {
  const segments = relativePath.split("/")
  if (
    (segments[0] !== "inventory" && segments[0] !== "templates") ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid agent import transaction path.")
  }
}

async function recoverAgentImportTransactions(handle: FileSystemDirectoryHandle): Promise<void> {
  let transactionsDirectory: FileSystemDirectoryHandle
  let files: Map<string, string>
  try {
    transactionsDirectory = await resolveDirectoryHandleFromDirectoryHandle(
      handle,
      AGENT_IMPORT_TRANSACTIONS_ROOT
    )
    files = await collectDirectoryFilesFromDirectoryHandle(
      transactionsDirectory,
      AGENT_IMPORT_TRANSACTIONS_ROOT
    )
  } catch (cause) {
    if (isMissingDirectoryError(cause)) {
      return
    }
    throw cause
  }

  for (const [transactionPath, raw] of files) {
    const transaction = agentImportTransactionSchema.parse(JSON.parse(raw))
    for (const write of transaction.writes) {
      ensureAgentImportWritePath(write.relativePath)
      await writeJsonFile(handle, write.relativePath, write.value)
    }
    const filename = transactionPath.split("/").pop()
    if (filename) {
      await removeEntryIfPresentFromDirectoryHandle(transactionsDirectory, filename)
    }
  }
}

async function recoverInventoryTransactions(handle: FileSystemDirectoryHandle): Promise<void> {
  await recoverAgentImportTransactions(handle)
  await recoverInventoryAdjustmentTransactions(handle)
}

async function commitInventoryAdjustmentTransaction(args: {
  handle: FileSystemDirectoryHandle
  material: InventoryMaterial
  adjustment: InventoryAdjustment
  demand?: InventoryDemand
}): Promise<void> {
  const transaction = inventoryAdjustmentTransactionSchema.parse({
    schema: "tuckmark.inventory-adjustment-transaction.v1",
    material: args.material,
    adjustment: args.adjustment,
    ...(args.demand ? { demand: args.demand } : {}),
  })
  await writeJsonFile(args.handle, `${TRANSACTIONS_ROOT}/${args.adjustment.id}.json`, transaction)
  await writeJsonFile(
    args.handle,
    `${ADJUSTMENTS_ROOT}/${args.adjustment.id}.json`,
    args.adjustment
  )
  await writeJsonFile(args.handle, `${MATERIALS_ROOT}/${args.material.id}.json`, args.material)
  if (args.demand) {
    await writeJsonFile(args.handle, `${DEMANDS_ROOT}/${args.demand.id}.json`, args.demand)
  }
  const transactionsDirectory = await resolveDirectoryHandleFromDirectoryHandle(
    args.handle,
    TRANSACTIONS_ROOT
  )
  await removeEntryIfPresentFromDirectoryHandle(transactionsDirectory, `${args.adjustment.id}.json`)
}

function sanitizeOptionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function ensureMaterialUniqueness(
  materials: readonly InventoryMaterial[],
  draft: InventoryMaterial
): void {
  const fullNameCollision = materials.find(
    (material) => material.id !== draft.id && material.fullName === draft.fullName
  )
  if (fullNameCollision) {
    throw new Error(`物料型号 ${draft.fullName} 已存在。`)
  }

  if (draft.matrixCode?.trim()) {
    const matrixCodeCollision = materials.find(
      (material) => material.id !== draft.id && material.matrixCode === draft.matrixCode
    )
    if (matrixCodeCollision) {
      throw new Error(`矩阵码 ${draft.matrixCode} 已被 ${matrixCodeCollision.fullName} 使用。`)
    }
  }
}

async function listInventoryMaterialsInternal(
  query = "",
  options: ListInventoryMaterialsOptions = {}
): Promise<InventoryMaterial[]> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.listMaterials(query, options.includeArchived ?? false)
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind === "data-directory") {
    await recoverInventoryTransactions(persistence.handle)
  }
  const materials =
    persistence.kind === "data-directory"
      ? await readInventoryEntries(persistence.handle, MATERIALS_ROOT, parseInventoryMaterial)
      : readBrowserLocalInventorySnapshot().materials
  return materials
    .filter((material) => (options.includeArchived ? true : !material.archivedAt))
    .filter((material) => materialMatchesQuery(material, query))
    .sort(sortInventoryMaterialsByName)
}

async function listInventoryAdjustmentsInternal(
  materialId?: string
): Promise<InventoryAdjustment[]> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.listAdjustments(materialId)
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind === "data-directory") {
    await recoverInventoryTransactions(persistence.handle)
  }
  const adjustments =
    persistence.kind === "data-directory"
      ? await readInventoryEntries(persistence.handle, ADJUSTMENTS_ROOT, parseInventoryAdjustment)
      : readBrowserLocalInventorySnapshot().adjustments
  return adjustments
    .filter((adjustment) => !materialId || adjustment.materialId === materialId)
    .sort(sortInventoryAdjustmentsNewestFirst)
}

async function listInventoryDemandsInternal(): Promise<InventoryDemand[]> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.listDemands()
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind === "data-directory") {
    await recoverInventoryTransactions(persistence.handle)
    const [materials, demands] = await Promise.all([
      readInventoryEntries(persistence.handle, MATERIALS_ROOT, parseInventoryMaterial),
      readInventoryEntries(persistence.handle, DEMANDS_ROOT, parseInventoryDemand),
    ])
    return validateInventoryDemands(materials, demands).sort(sortInventoryDemandsNewestFirst)
  }
  const snapshot = readBrowserLocalInventorySnapshot()
  return validateInventoryDemands(snapshot.materials, snapshot.demands).sort(
    sortInventoryDemandsNewestFirst
  )
}

async function readInventoryDemandInternal(demandId: string): Promise<InventoryDemand | null> {
  const demands = await listInventoryDemandsInternal()
  return demands.find((demand) => demand.id === demandId) ?? null
}

function buildInventoryDemandDraft(
  args: InventoryDemandSaveArgs,
  existing: InventoryDemand | null,
  now: string
): InventoryDemand {
  const id = args.id ?? existing?.id ?? createId("inventory-demand")
  const input: InventoryDemandDraftInput = {
    id,
    name: args.name,
    source: args.source === undefined ? (existing?.source ?? null) : args.source,
    idempotencyKey: existing?.idempotencyKey ?? args.idempotencyKey,
    buildQuantity: args.buildQuantity ?? existing?.buildQuantity ?? 1,
    lines: args.lines.map((line) => ({
      id: line.id ?? createId("inventory-demand-line"),
      materialId: line.materialId ?? null,
      fullName: line.fullName,
      packageName: line.packageName,
      description: line.description,
      deviceDetails: line.deviceDetails,
      baseQuantity: line.baseQuantity,
      quantityOverridden: line.quantityOverridden,
      requiredQuantity: line.requiredQuantity,
    })),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  return createInventoryDemandDraft(input)
}

async function saveInventoryDemandInternal(
  args: InventoryDemandSaveArgs
): Promise<InventoryDemand> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand<InventoryDemand>("save-demand", args)
  }
  const persistence = await resolveInventoryPersistence()
  const now = new Date().toISOString()
  if (persistence.kind === "data-directory") {
    await recoverInventoryTransactions(persistence.handle)
    const materials = await readInventoryEntries(
      persistence.handle,
      MATERIALS_ROOT,
      parseInventoryMaterial
    )
    const demands = await readInventoryEntries(
      persistence.handle,
      DEMANDS_ROOT,
      parseInventoryDemand
    )
    if (!args.id && args.idempotencyKey) {
      const existingByKey = demands.find((demand) => demand.idempotencyKey === args.idempotencyKey)
      if (existingByKey) return existingByKey
    }
    const existing = args.id ? (demands.find((demand) => demand.id === args.id) ?? null) : null
    if (args.id && !existing) {
      throw new Error("需求单不存在。")
    }
    if (existing && existing.status !== "draft" && existing.status !== "active") {
      throw new Error("已完成或已取消的需求单不能编辑。")
    }
    const next = existing
      ? updateInventoryDemand({
          demand: existing,
          name: args.name,
          source: args.source,
          buildQuantity: args.buildQuantity,
          lines: args.lines.map((line) => ({
            ...line,
            id: line.id ?? createId("inventory-demand-line"),
          })),
          materials,
          demands,
          actor: args.actor ?? "web",
          now,
          confirmReservationRelease: args.confirmReservationRelease,
        })
      : buildInventoryDemandDraft(args, null, now)
    const nextDemands = existing
      ? demands.map((demand) => (demand.id === next.id ? next : demand))
      : [...demands, next]
    validateInventoryDemands(materials, nextDemands)
    await writeJsonFile(persistence.handle, `${DEMANDS_ROOT}/${next.id}.json`, next)
    return next
  }
  const snapshot = readBrowserLocalInventorySnapshot()
  if (!args.id && args.idempotencyKey) {
    const existingByKey = snapshot.demands.find(
      (demand) => demand.idempotencyKey === args.idempotencyKey
    )
    if (existingByKey) return existingByKey
  }
  const existing = args.id
    ? (snapshot.demands.find((demand) => demand.id === args.id) ?? null)
    : null
  if (args.id && !existing) {
    throw new Error("需求单不存在。")
  }
  if (existing && existing.status !== "draft" && existing.status !== "active") {
    throw new Error("已完成或已取消的需求单不能编辑。")
  }
  const next = existing
    ? updateInventoryDemand({
        demand: existing,
        name: args.name,
        source: args.source,
        buildQuantity: args.buildQuantity,
        lines: args.lines.map((line) => ({
          ...line,
          id: line.id ?? createId("inventory-demand-line"),
        })),
        materials: snapshot.materials,
        demands: snapshot.demands,
        actor: args.actor ?? "web",
        now,
        confirmReservationRelease: args.confirmReservationRelease,
      })
    : buildInventoryDemandDraft(args, null, now)
  const nextDemands = existing
    ? snapshot.demands.map((demand) => (demand.id === next.id ? next : demand))
    : [...snapshot.demands, next]
  validateInventoryDemands(snapshot.materials, nextDemands)
  writeBrowserLocalInventorySnapshot({ ...snapshot, demands: nextDemands })
  return next
}

async function deleteInventoryDemandInternal(demandId: string): Promise<void> {
  if (isServerHttpDataSurface()) {
    await devdDataClient.inventoryCommand("delete-demand", { demandId })
    return
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind === "data-directory") {
    await recoverInventoryTransactions(persistence.handle)
    const demands = await readInventoryEntries(
      persistence.handle,
      DEMANDS_ROOT,
      parseInventoryDemand
    )
    const demand = demands.find((entry) => entry.id === demandId)
    if (!demand) {
      throw new Error("需求单不存在。")
    }
    if (demand.status !== "draft") {
      throw new Error("只有草稿需求单可以删除。")
    }
    const demandsDirectory = await resolveDirectoryHandleFromDirectoryHandle(
      persistence.handle,
      DEMANDS_ROOT
    )
    await removeEntryIfPresentFromDirectoryHandle(demandsDirectory, `${demandId}.json`)
    return
  }
  const snapshot = readBrowserLocalInventorySnapshot()
  const demand = snapshot.demands.find((entry) => entry.id === demandId)
  if (!demand) {
    throw new Error("需求单不存在。")
  }
  if (demand.status !== "draft") {
    throw new Error("只有草稿需求单可以删除。")
  }
  writeBrowserLocalInventorySnapshot({
    ...snapshot,
    demands: snapshot.demands.filter((entry) => entry.id !== demandId),
  })
}

async function updateInventoryDemandWithState(
  demandId: string,
  transform: (context: {
    demand: InventoryDemand
    materials: InventoryMaterial[]
    demands: InventoryDemand[]
  }) => InventoryDemand
): Promise<InventoryDemand> {
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind === "data-directory") {
    await recoverInventoryTransactions(persistence.handle)
    const materials = await readInventoryEntries(
      persistence.handle,
      MATERIALS_ROOT,
      parseInventoryMaterial
    )
    const demands = await readInventoryEntries(
      persistence.handle,
      DEMANDS_ROOT,
      parseInventoryDemand
    )
    const demand = demands.find((entry) => entry.id === demandId)
    if (!demand) {
      throw new Error("需求单不存在。")
    }
    const next = transform({ demand, materials, demands })
    validateInventoryDemands(
      materials,
      demands.map((entry) => (entry.id === demandId ? next : entry))
    )
    await writeJsonFile(persistence.handle, `${DEMANDS_ROOT}/${next.id}.json`, next)
    return next
  }
  const snapshot = readBrowserLocalInventorySnapshot()
  const demand = snapshot.demands.find((entry) => entry.id === demandId)
  if (!demand) {
    throw new Error("需求单不存在。")
  }
  const next = transform({ demand, materials: snapshot.materials, demands: snapshot.demands })
  validateInventoryDemands(
    snapshot.materials,
    snapshot.demands.map((entry) => (entry.id === demandId ? next : entry))
  )
  writeBrowserLocalInventorySnapshot({
    ...snapshot,
    demands: snapshot.demands.map((entry) => (entry.id === demandId ? next : entry)),
  })
  return next
}

async function activateInventoryDemandInternal(
  demandId: string,
  actor: string
): Promise<InventoryDemand> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand<InventoryDemand>("activate-demand", {
      demandId,
      actor,
    })
  }
  return await updateInventoryDemandWithState(demandId, ({ demand, materials, demands }) =>
    activateInventoryDemand({
      demand,
      materials,
      demands,
      actor,
      now: new Date().toISOString(),
    })
  )
}

async function adjustInventoryDemandReservationInternal(args: {
  demandId: string
  lineId: string
  delta: number
  actor: string
}): Promise<InventoryDemand> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand<InventoryDemand>("adjust-reservation", args)
  }
  return await updateInventoryDemandWithState(args.demandId, ({ demand, materials, demands }) =>
    adjustInventoryDemandLineReservation({
      demand,
      lineId: args.lineId,
      delta: args.delta,
      materials,
      demands,
      actor: args.actor,
      now: new Date().toISOString(),
    })
  )
}

async function completeInventoryDemandInternal(args: {
  demandId: string
  actor: string
  force?: boolean
}): Promise<InventoryDemand> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand<InventoryDemand>("complete-demand", args)
  }
  return await updateInventoryDemandWithState(args.demandId, ({ demand }) =>
    completeInventoryDemand({
      demand,
      actor: args.actor,
      force: args.force,
      now: new Date().toISOString(),
    })
  )
}

async function cancelInventoryDemandInternal(args: {
  demandId: string
  actor: string
}): Promise<InventoryDemand> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand<InventoryDemand>("cancel-demand", args)
  }
  return await updateInventoryDemandWithState(args.demandId, ({ demand }) =>
    cancelInventoryDemand({
      demand,
      actor: args.actor,
      now: new Date().toISOString(),
    })
  )
}

function buildInventoryMaterial(
  args: InventoryMaterialSaveArgs,
  existing: InventoryMaterial | null,
  now: string
): InventoryMaterial {
  if (existing) {
    ensureInventoryMaterialActive(existing, "编辑")
  }
  return inventoryMaterialSchema.parse({
    ...existing,
    id: args.id ?? createId("inventory-material"),
    fullName: args.fullName.trim(),
    baseName:
      args.baseName === undefined ? existing?.baseName : sanitizeOptionalText(args.baseName),
    variantName:
      args.variantName === undefined
        ? existing?.variantName
        : sanitizeOptionalText(args.variantName),
    packageName:
      args.packageName === undefined
        ? existing?.packageName
        : sanitizeOptionalText(args.packageName),
    description:
      args.description === undefined ? (existing?.description ?? "") : args.description.trim(),
    deviceDetails: args.deviceDetails?.trim() ?? existing?.deviceDetails ?? "",
    matrixCode:
      args.matrixCode === undefined ? existing?.matrixCode : sanitizeOptionalText(args.matrixCode),
    packagingRemark:
      args.packagingRemark === undefined
        ? (existing?.packagingRemark ?? "")
        : args.packagingRemark.trim(),
    currentQuantity: existing?.currentQuantity ?? 0,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    archivedAt: existing?.archivedAt ?? null,
    labelBindings: args.labelBindings ?? existing?.labelBindings ?? [],
  })
}

async function saveInventoryMaterialInternal(
  args: InventoryMaterialSaveArgs
): Promise<InventoryMaterial> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand<InventoryMaterial>("save-material", args)
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind !== "data-directory") {
    const snapshot = readBrowserLocalInventorySnapshot()
    const materials = snapshot.materials
    const existing = args.id
      ? (materials.find((material) => material.id === args.id) ?? null)
      : null
    const now = new Date().toISOString()
    const material = buildInventoryMaterial(args, existing, now)

    ensureMaterialUniqueness(materials, material)
    writeBrowserLocalInventorySnapshot({
      materials: materials.some((entry) => entry.id === material.id)
        ? materials.map((entry) => (entry.id === material.id ? material : entry))
        : [...materials, material],
      adjustments: snapshot.adjustments,
      demands: snapshot.demands,
    })
    return material
  }

  await recoverInventoryTransactions(persistence.handle)
  const materials = await readInventoryEntries(
    persistence.handle,
    MATERIALS_ROOT,
    parseInventoryMaterial
  )
  const existing = args.id ? (materials.find((material) => material.id === args.id) ?? null) : null
  const now = new Date().toISOString()
  const material = buildInventoryMaterial(args, existing, now)

  ensureMaterialUniqueness(materials, material)
  await writeJsonFile(persistence.handle, `${MATERIALS_ROOT}/${material.id}.json`, material)
  return material
}

async function archiveInventoryMaterialInternal(materialId: string): Promise<InventoryMaterial> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand<InventoryMaterial>("archive-material", {
      materialId,
    })
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind !== "data-directory") {
    const snapshot = readBrowserLocalInventorySnapshot()
    const materials = snapshot.materials
    const material = materials.find((entry) => entry.id === materialId)
    if (!material) {
      throw new Error("物料不存在。")
    }
    ensureInventoryMaterialActive(material, "归档")
    ensureInventoryMaterialDemandMutationAllowed({
      materialId,
      demands: snapshot.demands,
      action: "archive",
    })
    const archived = inventoryMaterialSchema.parse({
      ...material,
      archivedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    writeBrowserLocalInventorySnapshot({
      materials: materials.map((entry) => (entry.id === archived.id ? archived : entry)),
      adjustments: snapshot.adjustments,
      demands: snapshot.demands,
    })
    return archived
  }

  await recoverInventoryTransactions(persistence.handle)
  const materials = await readInventoryEntries(
    persistence.handle,
    MATERIALS_ROOT,
    parseInventoryMaterial
  )
  const material = materials.find((entry) => entry.id === materialId)
  if (!material) {
    throw new Error("物料不存在。")
  }
  ensureInventoryMaterialActive(material, "归档")
  const demands = await readInventoryEntries(persistence.handle, DEMANDS_ROOT, parseInventoryDemand)
  ensureInventoryMaterialDemandMutationAllowed({ materialId, demands, action: "archive" })
  const archived = inventoryMaterialSchema.parse({
    ...material,
    archivedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })
  await writeJsonFile(persistence.handle, `${MATERIALS_ROOT}/${archived.id}.json`, archived)
  return archived
}

async function restoreInventoryMaterialInternal(materialId: string): Promise<InventoryMaterial> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand<InventoryMaterial>("restore-material", {
      materialId,
    })
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind !== "data-directory") {
    const snapshot = readBrowserLocalInventorySnapshot()
    const materials = snapshot.materials
    const archived = materials.find((material) => material.id === materialId)
    if (!archived) {
      throw new Error("物料不存在。")
    }
    const restored = inventoryMaterialSchema.parse({
      ...archived,
      archivedAt: null,
      updatedAt: new Date().toISOString(),
    })
    ensureMaterialUniqueness(materials, restored)
    writeBrowserLocalInventorySnapshot({
      materials: materials.map((entry) => (entry.id === restored.id ? restored : entry)),
      adjustments: snapshot.adjustments,
      demands: snapshot.demands,
    })
    return restored
  }

  await recoverInventoryTransactions(persistence.handle)
  const materials = await readInventoryEntries(
    persistence.handle,
    MATERIALS_ROOT,
    parseInventoryMaterial
  )
  const archived = materials.find((material) => material.id === materialId)
  if (!archived) {
    throw new Error("物料不存在。")
  }
  const restored = inventoryMaterialSchema.parse({
    ...archived,
    archivedAt: null,
    updatedAt: new Date().toISOString(),
  })
  ensureMaterialUniqueness(materials, restored)
  await writeJsonFile(persistence.handle, `${MATERIALS_ROOT}/${restored.id}.json`, restored)
  return restored
}

async function deleteInventoryMaterialInternal(materialId: string): Promise<void> {
  if (isServerHttpDataSurface()) {
    await devdDataClient.inventoryCommand("delete-material", { materialId })
    return
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind !== "data-directory") {
    const snapshot = readBrowserLocalInventorySnapshot()
    const materials = snapshot.materials
    const material = materials.find((entry) => entry.id === materialId)
    if (!material) {
      throw new Error("物料不存在。")
    }
    const adjustments = snapshot.adjustments.filter((entry) => entry.materialId === materialId)
    ensureInventoryMaterialDemandMutationAllowed({
      materialId,
      demands: snapshot.demands,
      action: "delete",
    })
    ensureInventoryMaterialDeletionAllowed({ material, adjustments })
    writeBrowserLocalInventorySnapshot({
      materials: materials.filter((entry) => entry.id !== materialId),
      adjustments: snapshot.adjustments,
      demands: snapshot.demands,
    })
    return
  }

  await recoverInventoryTransactions(persistence.handle)
  const materials = await readInventoryEntries(
    persistence.handle,
    MATERIALS_ROOT,
    parseInventoryMaterial
  )
  const material = materials.find((entry) => entry.id === materialId)
  if (!material) {
    throw new Error("物料不存在。")
  }
  const adjustments = await listInventoryAdjustmentsInternal(materialId)
  const demands = await readInventoryEntries(persistence.handle, DEMANDS_ROOT, parseInventoryDemand)
  ensureInventoryMaterialDemandMutationAllowed({ materialId, demands, action: "delete" })
  ensureInventoryMaterialDeletionAllowed({ material, adjustments })
  const materialsDirectory = await resolveDirectoryHandleFromDirectoryHandle(
    persistence.handle,
    MATERIALS_ROOT
  )
  await removeEntryIfPresentFromDirectoryHandle(materialsDirectory, `${materialId}.json`)
}

async function applyInventoryMaterialAdjustmentInternal(
  args: {
    materialId: string
    input: InventoryAdjustmentInput
  } & InventoryAdjustmentIdempotencyOptions
): Promise<{
  material: InventoryMaterial
  adjustment: InventoryAdjustment
  demand?: InventoryDemand
  reused?: boolean
}> {
  if (isServerHttpDataSurface()) {
    return await devdDataClient.inventoryCommand("apply-adjustment", args)
  }
  const persistence = await resolveInventoryPersistence()
  if (persistence.kind !== "data-directory") {
    const snapshot = readBrowserLocalInventorySnapshot()
    const materials = snapshot.materials
    const material = materials.find((entry) => entry.id === args.materialId)
    if (!material) {
      throw new Error("物料不存在。")
    }
    ensureInventoryMaterialActive(material, "调整库存")
    const plan = planInventoryAdjustment(args, material.id, args.input, snapshot.adjustments)
    if (plan.kind === "reuse") {
      return { material, adjustment: plan.adjustment, reused: true }
    }
    const input = plan.input
    const linkedDemand =
      input.kind === "out" && input.demandId
        ? (snapshot.demands.find((demand) => demand.id === input.demandId) ?? null)
        : null
    const result = applyInventoryAdjustment({
      material,
      input,
      adjustmentId: createId("inventory-adjustment"),
      demands: snapshot.demands,
      ...(linkedDemand ? { demand: linkedDemand } : {}),
    })
    const nextDemand = result.demand
    writeBrowserLocalInventorySnapshot({
      materials: materials.map((entry) =>
        entry.id === result.material.id ? result.material : entry
      ),
      adjustments: [result.adjustment, ...snapshot.adjustments],
      demands: nextDemand
        ? snapshot.demands.map((entry) => (entry.id === nextDemand.id ? nextDemand : entry))
        : snapshot.demands,
    })
    return result
  }

  await recoverInventoryTransactions(persistence.handle)
  const materials = await readInventoryEntries(
    persistence.handle,
    MATERIALS_ROOT,
    parseInventoryMaterial
  )
  const material = materials.find((entry) => entry.id === args.materialId)
  if (!material) {
    throw new Error("物料不存在。")
  }
  ensureInventoryMaterialActive(material, "调整库存")
  const adjustments = await readInventoryEntries(
    persistence.handle,
    ADJUSTMENTS_ROOT,
    parseInventoryAdjustment
  )
  const plan = planInventoryAdjustment(args, material.id, args.input, adjustments)
  if (plan.kind === "reuse") {
    return { material, adjustment: plan.adjustment, reused: true }
  }
  const input = plan.input
  const demands = await readInventoryEntries(persistence.handle, DEMANDS_ROOT, parseInventoryDemand)
  const linkedDemand =
    input.kind === "out" && input.demandId
      ? (demands.find((demand) => demand.id === input.demandId) ?? null)
      : null
  const result = applyInventoryAdjustment({
    material,
    input,
    adjustmentId: createId("inventory-adjustment"),
    demands,
    ...(linkedDemand ? { demand: linkedDemand } : {}),
  })
  await commitInventoryAdjustmentTransaction({
    handle: persistence.handle,
    material: result.material,
    adjustment: result.adjustment,
    ...(result.demand ? { demand: result.demand } : {}),
  })
  return result
}

async function readInventoryMaterialInternal(
  materialId: string
): Promise<InventoryMaterial | null> {
  const materials = await listInventoryMaterialsInternal("", { includeArchived: true })
  return materials.find((material) => material.id === materialId) ?? null
}

async function getInventoryDataDirectoryReadyInternal(): Promise<boolean> {
  if (isServerHttpDataSurface()) {
    try {
      return (await devdDataClient.status()).health === "healthy"
    } catch {
      return false
    }
  }
  const handle = await loadConfiguredDataDirectoryHandle()
  if (!handle) {
    return false
  }
  try {
    return (await handle.queryPermission({ mode: "readwrite" })) === "granted"
  } catch {
    return false
  }
}

export async function listInventoryMaterials(
  query = "",
  options: ListInventoryMaterialsOptions = {}
): Promise<InventoryMaterial[]> {
  return await runInventoryAccess(async () => await listInventoryMaterialsInternal(query, options))
}

export async function listInventoryAdjustments(
  materialId?: string
): Promise<InventoryAdjustment[]> {
  return await runInventoryAccess(async () => await listInventoryAdjustmentsInternal(materialId))
}

export async function listInventoryDemands(): Promise<InventoryDemand[]> {
  return await runInventoryAccess(async () => await listInventoryDemandsInternal())
}

export async function readInventoryDemand(demandId: string): Promise<InventoryDemand | null> {
  return await runInventoryAccess(async () => await readInventoryDemandInternal(demandId))
}

export async function saveInventoryDemandDraft(
  args: InventoryDemandSaveArgs
): Promise<InventoryDemand> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(async () => await saveInventoryDemandInternal(args))
}

export async function deleteInventoryDemand(demandId: string): Promise<void> {
  assertDemoWriteAllowed()
  await runInventoryAccess(async () => await deleteInventoryDemandInternal(demandId))
}

export async function activateInventoryDemandById(
  demandId: string,
  actor = "web"
): Promise<InventoryDemand> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(
    async () => await activateInventoryDemandInternal(demandId, actor)
  )
}

export async function adjustInventoryDemandReservation(args: {
  demandId: string
  lineId: string
  delta: number
  actor?: string
}): Promise<InventoryDemand> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(
    async () =>
      await adjustInventoryDemandReservationInternal({ ...args, actor: args.actor ?? "web" })
  )
}

export async function completeInventoryDemandById(args: {
  demandId: string
  actor?: string
  force?: boolean
}): Promise<InventoryDemand> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(
    async () => await completeInventoryDemandInternal({ ...args, actor: args.actor ?? "web" })
  )
}

export async function cancelInventoryDemandById(args: {
  demandId: string
  actor?: string
}): Promise<InventoryDemand> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(
    async () => await cancelInventoryDemandInternal({ ...args, actor: args.actor ?? "web" })
  )
}

export async function saveInventoryMaterial(
  args: InventoryMaterialSaveArgs
): Promise<InventoryMaterial> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(async () => await saveInventoryMaterialInternal(args))
}

export async function archiveInventoryMaterial(materialId: string): Promise<InventoryMaterial> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(async () => await archiveInventoryMaterialInternal(materialId))
}

export async function restoreInventoryMaterial(materialId: string): Promise<InventoryMaterial> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(async () => await restoreInventoryMaterialInternal(materialId))
}

export async function deleteInventoryMaterial(materialId: string): Promise<void> {
  assertDemoWriteAllowed()
  await runInventoryAccess(async () => await deleteInventoryMaterialInternal(materialId))
}

export async function applyInventoryMaterialAdjustment(
  args: {
    materialId: string
    input: InventoryAdjustmentInput
  } & InventoryAdjustmentIdempotencyOptions
): Promise<{
  material: InventoryMaterial
  adjustment: InventoryAdjustment
  demand?: InventoryDemand
  reused?: boolean
}> {
  assertDemoWriteAllowed()
  return await runInventoryAccess(async () => await applyInventoryMaterialAdjustmentInternal(args))
}

export async function readInventoryMaterial(materialId: string): Promise<InventoryMaterial | null> {
  return await runInventoryAccess(async () => await readInventoryMaterialInternal(materialId))
}

export async function getInventoryDataDirectoryReady(): Promise<boolean> {
  return await runInventoryAccess(async () => await getInventoryDataDirectoryReadyInternal())
}
