import {
  type InventoryAdjustment,
  type InventoryDemand,
  type InventoryMaterial,
  inventoryAdjustmentInputSchema,
} from "@tuckmark/inventory"
import { jsonSchema, type ToolSet, tool } from "ai"

import { parseUserTemplatePackage } from "../../../../packages/core/src/web.js"
import type { ApiClient } from "../api-client.js"
import {
  applyInventoryMaterialAdjustment,
  type InventoryMaterialSaveArgs,
  listInventoryAdjustments,
  listInventoryDemands,
  listInventoryMaterials,
  readInventoryDemand,
  readInventoryMaterial,
  saveInventoryDemandDraft,
  saveInventoryMaterial,
} from "../inventory-data-store.js"
import type { CanvasDraftDocument, PreviewArtifact, PreviewResult } from "../types.js"
import { listUserTemplates, readUserTemplate, saveUserTemplate } from "../user-template-store.js"
import {
  INVENTORY_IMPORT_MAX_ITEMS,
  type InventoryImportItem,
  readInventoryImportBatchId,
  readInventoryImportItems,
  readInventoryImportSource,
  runInventoryImport,
} from "./approval-batch.js"
import { takeApprovalVerdicts } from "./approval-decisions.js"
import {
  NETLIST_CANDIDATE_TOOL,
  readNetlistCandidateToolArgs,
  resolveNetlistCandidateVerdicts,
} from "./netlist-approval.js"
import { createDraftFromUserTemplatePackage } from "./template-draft.js"

/**
 * Tools that must never run without the user confirming them.
 *
 * The transport turns this list into per-tool approval rules and the approval
 * card titles below are keyed by the same names; `tools.test.ts` asserts the
 * catalog cannot ship a write tool that is missing here.
 */
export const WRITE_TOOL_NAMES = [
  "templates_save",
  "inventory_save_material",
  "inventory_import_materials",
  "inventory_create_demand_draft",
  "inventory_netlist_candidates",
  "inventory_apply_adjustment",
  "print_execute",
] as const

/** One printer as the assistant reports it, whichever surface supplied it. */
export type AssistantPrinterSummary = {
  id: string
  name: string
  model: string | null
  dpi: number | null
  printWidthDots: number | null
  supportedPaperTypes: string[]
}

export type AssistantToolRuntime = {
  surface: "browser-static" | "server-http"
  apiClient: ApiClient
  previewCandidate(packageValue: unknown): Promise<PreviewResult>
  printArtifact(input: {
    artifactId: string
    printerId: string
    printerName?: string
  }): Promise<unknown>
  getRuntimeStatus(): Promise<Record<string, unknown>>
  /**
   * Printers the surface can print to when `apiClient` cannot enumerate them.
   *
   * `browser-static` prints over Bluetooth and its API client reports no
   * service-api printers at all, so the connected device would otherwise be
   * invisible to a tool that the same runtime reports through `runtime_status`.
   */
  listPrinters?: () => Promise<AssistantPrinterSummary[]>
  /**
   * Resolve an artifact from the local store of a surface that keeps one.
   *
   * Only `browser-static` has a local artifact store and passes this; the
   * DEVD surface leaves it out because the print endpoint owns the lookup and
   * rejects an id the server never produced.
   */
  getArtifact?: (artifactId: string) => Promise<PreviewArtifact | null>
  /** Resolve the approval id for one tool call so retries can be idempotent. */
  getApprovalId?: (toolCallId: string) => Promise<string | undefined> | string | undefined
}

function json(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>
}

/**
 * Site link that opens one template.
 *
 * The templates route does not read a `template` query, so a link to it would
 * only ever show the first entry; the canvas route resolves both kinds by id.
 */
function templateLink(id: string, source: "user-template" | "system-template"): string {
  const kind = source === "user-template" ? "user-template" : "preset-template"
  return `/canvas?source=${kind}&templateId=${encodeURIComponent(id)}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Read one required string argument.
 *
 * The declared `jsonSchema` only tells the model what to send; the model's
 * output is not validated against it. Every executor reads the fields it
 * forwards, so a malformed call fails here instead of inside a store.
 */
function requireText(input: unknown, key: string): string {
  const value = asRecord(input)?.[key]
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`工具入参 ${key} 必须是非空字符串。`)
  }
  // Ids and names are used as exact lookup keys: a stray space the model
  // echoed back must not turn a found record into "not found".
  return value.trim()
}

function optionalText(input: unknown, key: string): string | undefined {
  const value = asRecord(input)?.[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") {
    throw new Error(`工具入参 ${key} 必须是字符串。`)
  }
  return value
}

/** Distinguish an omitted field (keep existing) from an explicit null (clear). */
function optionalNullableText(input: unknown, key: string): string | null | undefined {
  const value = asRecord(input)?.[key]
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== "string") {
    throw new Error(`工具入参 ${key} 必须是字符串或 null。`)
  }
  return value.trim() || null
}

function optionalNumber(input: unknown, key: string): number | undefined {
  const value = asRecord(input)?.[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`工具入参 ${key} 必须是有限数字。`)
  }
  return value
}

function optionalBoolean(input: unknown, key: string): boolean | undefined {
  const value = asRecord(input)?.[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== "boolean") {
    throw new Error(`工具入参 ${key} 必须是布尔值。`)
  }
  return value
}

const DEMAND_DRAFT_MAX_LINES = 200

type DemandDraftToolLine = {
  fullName: string
  packageName?: string
  description?: string
  deviceDetails?: string
  quantity: number
}

function readDemandDraftArgs(input: unknown): {
  demandId: string | undefined
  name: string
  source: string | null | undefined
  buildQuantity: number | undefined
  lines: DemandDraftToolLine[]
} {
  const args = asRecord(input)
  const demandId = optionalText(input, "demandId")?.trim() || undefined
  const name = requireText(input, "name")
  const source = optionalNullableText(input, "source")
  const rawBuildQuantity = args?.buildQuantity
  let buildQuantity: number | undefined
  if (rawBuildQuantity !== undefined && rawBuildQuantity !== null) {
    buildQuantity = optionalNumber(input, "buildQuantity")
    if (buildQuantity === undefined || !Number.isSafeInteger(buildQuantity) || buildQuantity < 1) {
      throw new Error("工具入参 buildQuantity 必须是正整数。")
    }
  }
  const rawLines = args && Array.isArray(args.lines) ? args.lines : []
  if (rawLines.length === 0) {
    throw new Error("生成需求草稿至少需要一条器件行。")
  }
  if (rawLines.length > DEMAND_DRAFT_MAX_LINES) {
    throw new Error(`一次最多生成 ${DEMAND_DRAFT_MAX_LINES} 条需求行，请分批处理。`)
  }
  const lines = rawLines.map((raw, index) => {
    const row = asRecord(raw)
    if (!row) throw new Error(`第 ${index + 1} 条器件行不是对象。`)
    const fullName = requireText(row, "fullName")
    const quantity = optionalNumber(row, "quantity")
    if (quantity === undefined || !Number.isSafeInteger(quantity) || quantity < 1) {
      throw new Error(`第 ${index + 1} 条器件行的 quantity 必须是正整数。`)
    }
    return {
      fullName,
      packageName: optionalText(row, "packageName")?.trim() || undefined,
      description: optionalText(row, "description")?.trim() || undefined,
      deviceDetails: optionalText(row, "deviceDetails")?.trim() || undefined,
      quantity,
    }
  })
  return { demandId, name, source, buildQuantity, lines }
}

/**
 * Stable row marker for an import batch.
 *
 * The effective batch id (explicit batchId or approval id) plus the row index
 * identify one applied inbound adjustment. Retrying the same batch skips rows
 * that already landed, while a fresh approval with a new batch id adds stock
 * again; two identical rows in one batch stay distinct through the row index.
 */
function importRowNote(
  source: string | null,
  item: InventoryImportItem,
  index: number,
  batchId: string | null,
  materialId?: string,
  options?: { readonly batchSize?: number; readonly includeBatchSize?: boolean }
): string {
  const sourceLabel = source?.trim() || "未命名来源"
  const identity = materialId || item.id
  const rowNumber = item.rowIndex ?? index + 1
  const segments = [
    `${item.fullName} / 数量 ${item.quantity ?? "未指定"}`,
    `行 ${rowNumber}`,
    ...(identity ? [`物料 ${identity}`] : []),
    ...(batchId ? [`批次 ${batchId}`] : []),
    ...(options?.includeBatchSize && options.batchSize && options.batchSize > 1
      ? [`批次行数 ${options.batchSize}`]
      : []),
  ]
  return `批量导入 ${sourceLabel}（${segments.join(" / ")}）`
}

function hasDuplicateImportRows(items: readonly InventoryImportItem[]): boolean {
  const seen = new Set<string>()
  for (const item of items) {
    const key = `${item.id ?? ""}\u0000${item.fullName.trim()}\u0000${item.quantity ?? ""}`
    if (seen.has(key)) return true
    seen.add(key)
  }
  return false
}

/** Names that resolve to exactly one active material; duplicates stay unlinked. */
function uniqueActiveMaterialsByName(
  materials: readonly InventoryMaterial[]
): Map<string, InventoryMaterial | null> {
  const byName = new Map<string, InventoryMaterial | null>()
  for (const material of materials) {
    if (material.archivedAt) continue
    const key = material.fullName.trim()
    if (byName.has(key)) {
      byName.set(key, null)
    } else {
      byName.set(key, material)
    }
  }
  return byName
}

function importRowAlreadyApplied(
  source: string | null,
  item: InventoryImportItem,
  index: number,
  batchId: string | null,
  materialId: string,
  adjustments: readonly InventoryAdjustment[],
  batchSize: number,
  duplicateRows: boolean
): boolean {
  if (!batchId) return false
  const marker = importRowNote(source, item, index, batchId, materialId, {
    batchSize,
    includeBatchSize: duplicateRows && item.rowIndex === null,
  })
  return adjustments.some((adjustment) => {
    if (adjustment.kind !== "in") return false
    if (adjustment.note === marker) return true
    if (item.rowIndex === null) return false
    const normalized = importRowNote(source, item, index, batchId, materialId, {
      batchSize,
      includeBatchSize: false,
    })
    return adjustment.note?.replace(/ \/ 批次行数 \d+(?=）$)/u, "") === normalized
  })
}

function appliedInboundQuantity(
  adjustments: readonly InventoryAdjustment[],
  approvalId: string,
  rowId: string
): number {
  const marker = `（审批 ${approvalId} / 行 ${rowId} /`
  const legacyMarker = `（审批 ${approvalId} / 物料 `
  return adjustments
    .filter(
      (adjustment) =>
        adjustment.kind === "in" &&
        (adjustment.note.includes(marker) || adjustment.note.includes(legacyMarker))
    )
    .reduce(
      (sum, adjustment) =>
        sum +
        Math.max(0, typeof adjustment.quantityDelta === "number" ? adjustment.quantityDelta : 0),
      0
    )
}

const SAVE_ARG_KEYS = [
  "id",
  "baseName",
  "variantName",
  "packageName",
  "description",
  "deviceDetails",
  "matrixCode",
  "packagingRemark",
] as const

/** Validate a single-material save call field by field. */
function readInventorySaveArgs(input: unknown): InventoryMaterialSaveArgs {
  const args: InventoryMaterialSaveArgs = { fullName: requireText(input, "fullName") }
  const mutable = args as unknown as Record<string, string | undefined>
  for (const key of SAVE_ARG_KEYS) {
    const value = optionalText(input, key)?.trim()
    if (value) mutable[key] = value
  }
  return args
}

/**
 * Drop empty optional fields: the store treats a missing key and an empty
 * string differently when it merges an existing material.
 */
function toInventorySaveArgs(item: InventoryImportItem): InventoryMaterialSaveArgs {
  const args: InventoryMaterialSaveArgs = { fullName: item.fullName }
  const mutable = args as {
    id?: string
    baseName?: string
    variantName?: string
    packageName?: string
    description?: string
    deviceDetails?: string
    matrixCode?: string
    packagingRemark?: string
  }
  if (item.id) mutable.id = item.id
  if (item.baseName) mutable.baseName = item.baseName
  if (item.variantName) mutable.variantName = item.variantName
  if (item.packageName) mutable.packageName = item.packageName
  if (item.description) mutable.description = item.description
  if (item.deviceDetails) mutable.deviceDetails = item.deviceDetails
  if (item.matrixCode) mutable.matrixCode = item.matrixCode
  if (item.packagingRemark) mutable.packagingRemark = item.packagingRemark
  return args
}

function demandSummary(demand: InventoryDemand) {
  return {
    id: demand.id,
    name: demand.name,
    status: demand.status,
    buildQuantity: demand.buildQuantity,
    lineCount: demand.lines.length,
    unresolvedCount: demand.lines.filter((line) => !line.materialId).length,
  }
}

async function findDemandByIdempotencyKey(
  idempotencyKey: string | undefined
): Promise<InventoryDemand | null> {
  if (!idempotencyKey) return null
  const demands = await listInventoryDemands()
  return demands.find((demand) => demand.idempotencyKey === idempotencyKey) ?? null
}

export function createAssistantTools(runtime: AssistantToolRuntime): ToolSet {
  /** Last probe per printer, so the tool cannot hammer a device the UI throttles. */
  const lastProbeAt = new Map<string, number>()
  const PROBE_INTERVAL_MS = 10_000
  const tools: ToolSet = {
    templates_list: tool({
      description:
        "List system templates and browser-local user templates. Read-only. Returns stable IDs, dimensions, fields and site links.",
      inputSchema: jsonSchema({ type: "object", properties: {}, additionalProperties: false }),
      execute: async () => {
        const [system, user] = await Promise.all([
          runtime.apiClient.listTemplates(),
          listUserTemplates(),
        ])
        return json({
          templates: [
            ...user.map((template) => ({
              id: template.id,
              name: template.name,
              source: "user-template",
              width: template.width,
              height: template.height,
              fields: template.fieldOrder,
              link: templateLink(template.id, "user-template"),
            })),
            ...system.map((template) => ({
              id: template.id,
              name: template.name,
              source: "system-template",
              width: template.width,
              height: template.height,
              fields: template.fields.map((field) => field.key),
              link: templateLink(template.id, "system-template"),
            })),
          ],
        })
      },
    }),

    templates_get: tool({
      description:
        "Get one template summary by ID. Read-only. Returns source, dimensions, fields and a site link.",
      inputSchema: jsonSchema({
        type: "object",
        properties: { templateId: { type: "string", minLength: 1 } },
        required: ["templateId"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const templateId = requireText(input, "templateId")
        const user = await readUserTemplate(templateId)
        if (user) {
          return json({
            template: {
              id: user.id,
              name: user.name,
              source: "user-template",
              width: user.width,
              height: user.height,
              fields: user.fieldOrder,
              link: templateLink(user.id, "user-template"),
            },
          })
        }
        const system = (await runtime.apiClient.listTemplates()).find(
          (template) => template.id === templateId
        )
        if (!system) {
          throw new Error(`Template ${templateId} was not found.`)
        }
        return json({
          template: {
            id: system.id,
            name: system.name,
            source: "system-template",
            width: system.width,
            height: system.height,
            fields: system.fields.map((field) => field.key),
            link: templateLink(system.id, "system-template"),
          },
        })
      },
    }),

    templates_preview: tool({
      description:
        "Validate and preview a tuckmark.user-template-package.v1 candidate through the deterministic renderer. Read-only; no save.",
      inputSchema: jsonSchema({
        type: "object",
        properties: { package: { type: "object" } },
        required: ["package"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const candidate = parseUserTemplatePackage(asRecord(input)?.package)
        const result = await runtime.previewCandidate(candidate)
        return json({
          artifact: artifactSummary(result.artifact, runtime.surface),
          package: {
            id: candidate.id,
            name: candidate.name,
            width: candidate.canvas.width,
            height: candidate.canvas.height,
            fields: candidate.fields,
          },
        })
      },
    }),

    templates_save: tool({
      description:
        "Save a validated tuckmark.user-template-package.v1 candidate. Requires user approval before execution. Pass templateId only when updating an existing user template.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          package: { type: "object" },
          templateId: { type: "string", minLength: 1 },
        },
        required: ["package"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const candidate = parseUserTemplatePackage(asRecord(input)?.package)
        const templateId = optionalText(input, "templateId")?.trim() || undefined
        if (templateId !== undefined) {
          const existing = await readUserTemplate(templateId)
          // Without this the store treats a miss as a create, so an echoed
          // system id or a stale id would mint a user template under it and
          // then shadow the system template the model named.
          if (!existing) {
            throw new Error(`用户模板 ${templateId} 不存在；新建模板时请省略 templateId。`)
          }
          if (existing.archivedAt) {
            throw new Error(`用户模板 ${templateId} 已归档；请先恢复它，或省略 templateId 新建。`)
          }
        }
        const document = createDraftFromUserTemplatePackage(
          candidate
        ) as unknown as CanvasDraftDocument
        const result = await saveUserTemplate({
          name: candidate.name,
          description: candidate.description,
          document,
          ...(templateId === undefined ? {} : { templateId }),
        })
        return json({
          template: result.template,
          versionId: result.version.id,
          link: templateLink(result.template.id, "user-template"),
          surface: runtime.surface,
        })
      },
    }),

    inventory_list: tool({
      description:
        "List inventory materials. Read-only. Returns stable IDs, stock, bindings and inventory links. Paged: narrow with query, or raise limit up to 200.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          query: { type: "string" },
          includeArchived: { type: "boolean" },
          limit: { type: "number", minimum: 1, maximum: 200 },
        },
        additionalProperties: false,
      }),
      execute: async (input) => {
        const query = optionalText(input, "query") ?? ""
        const materials = await listInventoryMaterials(query, {
          includeArchived: optionalBoolean(input, "includeArchived") ?? false,
        })
        // A whole inventory in one result would flood the turn budget; the total
        // tells the model to narrow instead of re-listing.
        const limit = Math.min(Math.max(1, Math.trunc(optionalNumber(input, "limit") ?? 50)), 200)
        const page = materials.slice(0, limit)
        return json({
          total: materials.length,
          returned: page.length,
          materials: page.map((material) => ({
            id: material.id,
            fullName: material.fullName,
            quantity: material.currentQuantity,
            archivedAt: material.archivedAt ?? null,
            link: `/inventory/${encodeURIComponent(material.id)}`,
          })),
        })
      },
    }),

    inventory_get: tool({
      description: "Get one inventory material by ID. Read-only.",
      inputSchema: jsonSchema({
        type: "object",
        properties: { materialId: { type: "string", minLength: 1 } },
        required: ["materialId"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const materialId = requireText(input, "materialId")
        const material = await readInventoryMaterial(materialId)
        if (!material) throw new Error(`Inventory material ${materialId} was not found.`)
        return json({
          material,
          link: `/inventory/${encodeURIComponent(material.id)}`,
        })
      },
    }),

    inventory_save_material: tool({
      description:
        "Create or update an inventory material. Requires user approval before execution. Does not archive or delete.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          id: { type: "string" },
          fullName: { type: "string", minLength: 1 },
          baseName: { type: "string" },
          variantName: { type: "string" },
          packageName: { type: "string" },
          description: { type: "string" },
          deviceDetails: { type: "string" },
          matrixCode: { type: "string" },
          packagingRemark: { type: "string" },
        },
        required: ["fullName"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const material = await saveInventoryMaterial(readInventorySaveArgs(input))
        return json({
          material,
          link: `/inventory/${encodeURIComponent(material.id)}`,
          surface: runtime.surface,
        })
      },
    }),

    inventory_import_materials: tool({
      description:
        "Create or update several inventory materials in one approved batch. Each item may carry a positive quantity, which is recorded as an inbound stock adjustment after the material is saved; omit it for metadata-only rows. The user reviews every row in the approval card and marks it add, skip, or problem with an optional reason; only add rows are written, and skipped or problem rows come back with the user's reason so the corrected row can be resubmitted. Retrying the same approval skips rows whose inbound adjustment was already applied; when retrying a failed batch under a fresh approval, pass the same batchId shown in the failure message so already-applied rows are skipped. A fresh import with a different batchId or approval adds stock again. Prefer this over repeated inventory_save_material calls whenever a turn creates or updates more than one material. Requires user approval before execution.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          source: { type: "string" },
          batchId: { type: "string", minLength: 1 },
          items: {
            type: "array",
            minItems: 1,
            maxItems: INVENTORY_IMPORT_MAX_ITEMS,
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                rowIndex: { type: "integer", minimum: 1 },
                fullName: { type: "string", minLength: 1 },
                baseName: { type: "string" },
                variantName: { type: "string" },
                packageName: { type: "string" },
                description: { type: "string" },
                deviceDetails: { type: "string" },
                matrixCode: { type: "string" },
                packagingRemark: { type: "string" },
                quantity: { type: "integer", minimum: 1 },
              },
              required: ["fullName"],
              additionalProperties: false,
            },
          },
        },
        required: ["items"],
        additionalProperties: false,
      }),
      execute: async (input, options) => {
        const items = readInventoryImportItems(input)
        // Claiming removes the verdicts: a second execution of this call cannot
        // replay the approved batch, and a half-applied batch is never re-run.
        const verdicts = takeApprovalVerdicts(options.toolCallId)
        if (verdicts === null) {
          // Without the per-row verdicts every row would be written as "add",
          // silently dropping the user's skip and problem marks.
          throw new Error(
            "批量审批的逐项结果已失效，未写入任何物料。请重新生成候选后让用户再次确认。"
          )
        }
        // A batch can stop halfway and the error names how far it got; the
        // verdicts are already gone, so retrying needs a fresh approval.
        const source = readInventoryImportSource(input)
        const approvalId = await runtime.getApprovalId?.(options.toolCallId)
        const batchId = readInventoryImportBatchId(input) ?? approvalId ?? null
        const existingByName = new Map<
          string,
          { id: string; fullName: string; archivedAt?: string | null } | null
        >()
        if (items.some((item) => !item.id)) {
          const materials = await listInventoryMaterials("", { includeArchived: true })
          for (const [key, material] of uniqueActiveMaterialsByName(materials)) {
            existingByName.set(key, material)
          }
          const archivedByName = new Map<
            string,
            { id: string; fullName: string; archivedAt?: string | null } | null
          >()
          for (const material of materials) {
            if (!material.archivedAt) continue
            const key = material.fullName.trim()
            archivedByName.set(key, archivedByName.has(key) ? null : material)
          }
          for (const [key, material] of archivedByName) {
            if (!existingByName.has(key)) existingByName.set(key, material)
          }
        }
        const duplicateRows = hasDuplicateImportRows(items)
        const outcome = await runInventoryImport(
          items,
          verdicts,
          async (item) => {
            const saveArgs = toInventorySaveArgs(item)
            if (!item.id) {
              const existing = existingByName.get(item.fullName.trim())
              if (existing === null) {
                throw new Error(
                  `库存中存在多个同名物料 ${item.fullName}，无法自动匹配；请提供物料 id。`
                )
              }
              if (existing) {
                if (existing.archivedAt) {
                  throw new Error(
                    `物料 ${existing.fullName} 已归档，不能导入更新；请先恢复该物料，或改用其他名称。`
                  )
                }
                saveArgs.id = existing.id
              }
            }
            const saved = await saveInventoryMaterial(saveArgs)
            const savedKey = saved.fullName.trim()
            if (existingByName.get(savedKey) !== null) {
              existingByName.set(savedKey, {
                id: saved.id,
                fullName: saved.fullName,
                archivedAt: null,
              })
            }
            return saved
          },
          async (item, material, index) => {
            if (item.quantity === null) {
              return material
            }
            const note = importRowNote(source, item, index, batchId, material.id, {
              batchSize: items.length,
              includeBatchSize: duplicateRows && item.rowIndex === null,
            })
            const alreadyApplied = importRowAlreadyApplied(
              source,
              item,
              index,
              batchId,
              material.id,
              await listInventoryAdjustments(material.id),
              items.length,
              duplicateRows
            )
            if (alreadyApplied) {
              return material
            }
            const adjusted = await applyInventoryMaterialAdjustment({
              materialId: material.id,
              input: {
                kind: "in",
                quantity: item.quantity,
                note,
                actor: "assistant",
              },
              skipIfNote: note,
              skipIfNoteMatch: item.rowIndex !== null ? "normalized" : "exact",
            })
            return adjusted.material
          },
          { batchId }
        )
        return json({
          source,
          batchId,
          saved: outcome.saved.map((material) => ({
            id: material.id,
            fullName: material.fullName,
            quantity: material.quantity,
            link: `/inventory/${encodeURIComponent(material.id)}`,
          })),
          skipped: outcome.skipped,
          problems: outcome.problems,
          counts: {
            saved: outcome.saved.length,
            skipped: outcome.skipped.length,
            problems: outcome.problems.length,
          },
          surface: runtime.surface,
        })
      },
    }),

    inventory_create_demand_draft: tool({
      description:
        "Create or update a draft demand from netlist or BOM components. Pass demandId only when updating an existing draft; only draft demands can be changed here, while active or terminal demands are rejected. Omitted source and buildQuantity keep the existing draft values; pass source: null to clear it. For resistors, capacitors, and inductors, express fullName as slash-separated key parameters (value/package/tolerance/voltage/power/dielectric) so equivalent parts group together; keep missing specs explicit. Requires user approval before execution. Match each component fullName exactly against current inventory; unmatched components stay unresolved. This only creates or updates a draft and never activates, reserves, or cancels stock.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          demandId: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          source: { type: ["string", "null"] },
          buildQuantity: { type: "integer", minimum: 1 },
          lines: {
            type: "array",
            minItems: 1,
            maxItems: DEMAND_DRAFT_MAX_LINES,
            items: {
              type: "object",
              properties: {
                fullName: { type: "string", minLength: 1 },
                packageName: { type: "string" },
                description: { type: "string" },
                deviceDetails: { type: "string" },
                quantity: { type: "integer", minimum: 1 },
              },
              required: ["fullName", "quantity"],
              additionalProperties: false,
            },
          },
        },
        required: ["name", "lines"],
        additionalProperties: false,
      }),
      execute: async (input, options) => {
        const toolCallId =
          options && typeof options.toolCallId === "string" ? options.toolCallId : undefined
        const approvalId = toolCallId ? await runtime.getApprovalId?.(toolCallId) : undefined
        const idempotencyKey = approvalId?.trim() || undefined
        const args = readDemandDraftArgs(input)
        let demandId = args.demandId
        let reused = false
        if (args.demandId) {
          const existing = await readInventoryDemand(args.demandId)
          if (!existing) {
            throw new Error(`需求草稿 ${args.demandId} 不存在；新建需求草稿时请省略 demandId。`)
          }
          if (existing.status !== "draft") {
            throw new Error(
              `需求 ${args.demandId} 当前状态为 ${existing.status}，只有 draft 状态的需求草稿可以在此更新。`
            )
          }
        } else if (idempotencyKey) {
          const existing = await findDemandByIdempotencyKey(idempotencyKey)
          if (existing) {
            if (existing.status !== "draft") {
              return json({
                demand: demandSummary(existing),
                reused: true,
                link: `/inventory/demands/${encodeURIComponent(existing.id)}`,
                surface: runtime.surface,
              })
            }
            demandId = existing.id
            reused = true
          }
        }
        const materials = await listInventoryMaterials("", { includeArchived: false })
        const materialByName = uniqueActiveMaterialsByName(materials)
        const demand = await saveInventoryDemandDraft({
          ...(demandId ? { id: demandId } : {}),
          ...(demandId || !idempotencyKey ? {} : { idempotencyKey }),
          name: args.name,
          ...(args.source === undefined ? {} : { source: args.source }),
          ...(args.buildQuantity === undefined
            ? demandId
              ? {}
              : { buildQuantity: 1 }
            : { buildQuantity: args.buildQuantity }),
          lines: args.lines.map((line) => {
            const material = materialByName.get(line.fullName.trim()) ?? null
            return {
              materialId: material?.id ?? null,
              fullName: material?.fullName ?? line.fullName,
              packageName: line.packageName ?? material?.packageName,
              description: line.description ?? material?.description,
              deviceDetails: line.deviceDetails ?? material?.deviceDetails,
              baseQuantity: line.quantity,
            }
          }),
        })
        return json({
          demand: demandSummary(demand),
          ...(reused ? { reused: true } : {}),
          link: `/inventory/demands/${encodeURIComponent(demand.id)}`,
          surface: runtime.surface,
        })
      },
    }),

    [NETLIST_CANDIDATE_TOOL]: tool({
      description:
        "Review structured netlist candidates and let the user choose one independent action: write inventory materials or create a demand draft. Requires user approval. Input.package MUST be a tuckmark.netlist-components.v1 object with schema, source {name,inputType,format}, instances [{designator,partName,value,packageName,quantity,evidence:{sourceName,locator,excerpt}}], components [{id,fullName,baseName,variantName,packageName,description,deviceDetails,quantity,designators,evidence,needsAttention}], coverage {format,formatConfidence,instanceCount,componentCount,declaredCount,partial,unprocessed}, and warnings. Never auto-activates, reserves stock, or writes inbound stock unless the user explicitly enters an inbound quantity.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          name: { type: "string", minLength: 1 },
          source: { type: "string" },
          buildQuantity: { type: "integer", minimum: 1 },
          package: {
            type: "object",
            description:
              "tuckmark.netlist-components.v1 candidate package: schema, source, instances, components, coverage, warnings.",
            properties: {
              schema: { const: "tuckmark.netlist-components.v1" },
              source: { type: "object" },
              instances: { type: "array", items: { type: "object" } },
              components: { type: "array", items: { type: "object" } },
              coverage: { type: "object" },
              warnings: { type: "array", items: { type: "string" } },
            },
            required: ["schema", "source", "instances", "components", "coverage"],
          },
        },
        required: ["name", "package"],
        additionalProperties: false,
      }),
      execute: async (input, options) => {
        const toolArgs = readNetlistCandidateToolArgs(input)
        const verdicts = takeApprovalVerdicts(options.toolCallId)
        if (verdicts === null) {
          throw new Error("网表候选审批结果已失效，未写入任何数据。请重新生成候选并再次确认。")
        }
        const materials = await listInventoryMaterials("", { includeArchived: true })
        const resolved = resolveNetlistCandidateVerdicts({ toolArgs, verdicts, materials })
        const approvalId = await runtime.getApprovalId?.(options.toolCallId)
        const idempotencyKey = approvalId?.trim() || undefined
        if (resolved.action === "create-demand") {
          const existingByIdempotency = await findDemandByIdempotencyKey(idempotencyKey)
          let demand: InventoryDemand
          let reused = false
          if (existingByIdempotency && existingByIdempotency.status !== "draft") {
            demand = existingByIdempotency
            reused = true
          } else {
            const activeByName = uniqueActiveMaterialsByName(materials)
            const reusedDraftId = existingByIdempotency?.id
            reused = Boolean(reusedDraftId)
            demand = await saveInventoryDemandDraft({
              ...(reusedDraftId ? { id: reusedDraftId } : {}),
              ...(reusedDraftId || !idempotencyKey ? {} : { idempotencyKey }),
              name: toolArgs.name,
              source: toolArgs.source,
              buildQuantity: toolArgs.buildQuantity,
              lines: resolved.selected.map((row) => {
                const material =
                  row.match.status === "existing"
                    ? (activeByName.get(row.fullName.trim()) ?? null)
                    : null
                return {
                  materialId: material?.id ?? null,
                  fullName: material?.fullName ?? row.fullName,
                  packageName: row.packageName || material?.packageName,
                  description: row.description || material?.description,
                  deviceDetails: row.deviceDetails || material?.deviceDetails,
                  baseQuantity: row.quantity,
                }
              }),
            })
          }
          return json({
            action: resolved.action,
            demand: demandSummary(demand),
            ...(reused ? { reused: true } : {}),
            skipped: resolved.skipped,
            problems: resolved.problems,
            link: `/inventory/demands/${encodeURIComponent(demand.id)}`,
            surface: runtime.surface,
          })
        }
        const names = new Set<string>()
        for (const row of resolved.selected) {
          if (names.has(row.fullName)) {
            throw new Error(`候选 fullName 重复：${row.fullName}。`)
          }
          names.add(row.fullName)
        }
        const activeByName = uniqueActiveMaterialsByName(materials)
        const saved: Array<{
          id: string
          fullName: string
          quantity: number
          link: string
        }> = []
        for (const [index, row] of resolved.selected.entries()) {
          const existing = activeByName.get(row.fullName.trim()) ?? null
          try {
            const appliedBefore =
              row.inboundQuantity !== null && approvalId && existing
                ? appliedInboundQuantity(
                    await listInventoryAdjustments(existing.id),
                    approvalId,
                    row.id
                  )
                : 0
            if (row.inboundQuantity !== null && row.inboundQuantity < appliedBefore) {
              throw new Error(
                `本行已应用入库 ${appliedBefore}，不能减少到 ${row.inboundQuantity}；请改用库存调整。`
              )
            }
            const materialArgs: InventoryMaterialSaveArgs = existing
              ? {
                  id: existing.id,
                  fullName: row.fullName,
                  baseName: row.baseNameCleared ? "" : row.baseName || existing.baseName,
                  variantName: row.variantNameCleared
                    ? ""
                    : row.variantName || existing.variantName,
                  packageName: row.packageNameCleared
                    ? ""
                    : row.packageName || existing.packageName,
                  description: row.descriptionCleared
                    ? ""
                    : row.description || existing.description,
                  deviceDetails: row.deviceDetailsCleared
                    ? ""
                    : row.deviceDetails || existing.deviceDetails,
                  matrixCode: existing.matrixCode,
                  packagingRemark: existing.packagingRemark,
                  labelBindings: existing.labelBindings,
                }
              : {
                  fullName: row.fullName,
                  ...(row.baseName ? { baseName: row.baseName } : {}),
                  ...(row.variantName ? { variantName: row.variantName } : {}),
                  ...(row.packageName ? { packageName: row.packageName } : {}),
                  ...(row.description ? { description: row.description } : {}),
                  ...(row.deviceDetails ? { deviceDetails: row.deviceDetails } : {}),
                }
            let material = await saveInventoryMaterial(materialArgs)
            if (row.inboundQuantity !== null) {
              const note = approvalId
                ? `网表 ${toolArgs.source ?? toolArgs.name}（审批 ${approvalId} / 行 ${row.id} / 物料 ${material.id}）`
                : `网表 ${toolArgs.source ?? toolArgs.name}`
              const applied = approvalId ? appliedBefore : 0
              const delta = row.inboundQuantity - applied
              if (delta < 0) {
                throw new Error(
                  `本行已应用入库 ${applied}，不能减少到 ${row.inboundQuantity}；请改用库存调整。`
                )
              }
              if (!approvalId || delta > 0) {
                const adjusted = await applyInventoryMaterialAdjustment({
                  materialId: material.id,
                  input: {
                    kind: "in",
                    quantity: approvalId ? delta : row.inboundQuantity,
                    note,
                    actor: "assistant",
                  },
                  ...(approvalId
                    ? {
                        idempotentInbound: {
                          marker: `（审批 ${approvalId} / 行 ${row.id} /`,
                          legacyMarker: `（审批 ${approvalId} / 物料 `,
                          targetQuantity: row.inboundQuantity,
                        },
                      }
                    : {}),
                })
                material = adjusted.material
              }
            }
            saved.push({
              id: material.id,
              fullName: material.fullName,
              quantity: material.currentQuantity,
              link: `/inventory/${encodeURIComponent(material.id)}`,
            })
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            throw new Error(
              `第 ${index + 1} 行「${row.fullName}」写入失败：${detail}。` +
                `此前已写入 ${saved.length} 项，本批其余行未写入。请核对物料列表后再决定是否重试。`
            )
          }
        }
        return json({
          action: resolved.action,
          saved,
          skipped: resolved.skipped,
          problems: resolved.problems,
          surface: runtime.surface,
        })
      },
    }),

    inventory_apply_adjustment: tool({
      description:
        "Apply an inventory adjustment (in, out, or correction). Requires user approval before execution.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          materialId: { type: "string", minLength: 1 },
          kind: { type: "string", enum: ["in", "out", "correction"] },
          quantity: { type: "number" },
          targetQuantity: { type: "number" },
          note: { type: "string" },
        },
        required: ["materialId", "kind"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const kindText = requireText(input, "kind")
        if (kindText !== "in" && kindText !== "out" && kindText !== "correction") {
          throw new Error("工具入参 kind 必须是 in、out 或 correction。")
        }
        const kind = kindText
        const parsed = inventoryAdjustmentInputSchema.safeParse({
          kind,
          quantity: optionalNumber(input, "quantity"),
          targetQuantity: optionalNumber(input, "targetQuantity"),
          note: optionalText(input, "note") ?? "",
          // The operator is fixed, never model-supplied: a stock movement must
          // not be attributable to a person the model made up.
          actor: "assistant",
        })
        if (!parsed.success) {
          throw new Error(parsed.error.issues.map((issue) => issue.message).join("; "))
        }
        const result = await applyInventoryMaterialAdjustment({
          materialId: requireText(input, "materialId"),
          input: parsed.data,
        })
        return json({
          material: result.material,
          adjustment: result.adjustment,
          link: `/inventory/${encodeURIComponent(result.material.id)}`,
          surface: runtime.surface,
        })
      },
    }),

    printers_list: tool({
      description: "List printers known to the active runtime. Read-only.",
      inputSchema: jsonSchema({ type: "object", properties: {}, additionalProperties: false }),
      execute: async () => {
        try {
          // The surface's own printers come first: on browser-static the API
          // client enumerates none, and an empty list next to a connected
          // device would contradict what runtime_status reports.
          if (runtime.listPrinters) {
            return json({ printers: await runtime.listPrinters() })
          }
          const printers = await runtime.apiClient.listPrinters()
          return json({
            printers: printers.map((printer) => ({
              id: printer.id,
              name: printer.name ?? printer.id,
              model: printer.model ?? null,
              dpi: printer.capabilities.dpi ?? null,
              printWidthDots: printer.capabilities.printWidthDots,
              supportedPaperTypes: printer.capabilities.supportedPaperTypes,
            })),
          })
        } catch (error) {
          return json({ printers: [], error: errorMessage(error) })
        }
      },
    }),

    printers_probe: tool({
      description:
        "Probe one printer for readiness. Read-only; the same printer is probed at most once every 10 seconds.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          printerId: { type: "string", minLength: 1 },
          printerName: { type: "string" },
        },
        required: ["printerId"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const args = { printerId: requireText(input, "printerId") }
        const printerName = optionalText(input, "printerName")
        const now = Date.now()
        const previous = lastProbeAt.get(args.printerId)
        if (previous !== undefined && now - previous < PROBE_INTERVAL_MS) {
          const wait = Math.ceil((PROBE_INTERVAL_MS - (now - previous)) / 1000)
          return json({ ok: false, message: `该打印机刚探测过，请 ${wait} 秒后再试。` })
        }
        lastProbeAt.set(args.printerId, now)
        try {
          const result = await runtime.apiClient.probePrinter({
            ...args,
            ...(printerName === undefined ? {} : { printerName }),
          })
          return json(result)
        } catch (error) {
          return json({ ok: false, message: errorMessage(error) })
        }
      },
    }),

    runtime_status: tool({
      description:
        "Read the active runtime surface, data readiness and assistant provider state. Read-only.",
      inputSchema: jsonSchema({ type: "object", properties: {}, additionalProperties: false }),
      execute: async () => json(await runtime.getRuntimeStatus()),
    }),

    print_execute: tool({
      description:
        "Print an existing preview artifact to a printer. Requires user approval before execution; never auto-prints.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          artifactId: { type: "string", minLength: 1 },
          printerId: { type: "string", minLength: 1 },
          printerName: { type: "string" },
        },
        required: ["artifactId", "printerId"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const artifactId = requireText(input, "artifactId")
        const printerId = requireText(input, "printerId")
        const printerName = optionalText(input, "printerName")
        if (runtime.getArtifact) {
          // Print only an artifact this runtime can still resolve: an id that
          // was never produced here, or was cleaned up, must not reach a printer.
          const artifact = await runtime.getArtifact(artifactId)
          if (!artifact) {
            throw new Error(`找不到可打印的 artifact ${artifactId}，未发送打印任务。`)
          }
        }
        const result = await runtime.printArtifact({
          artifactId,
          printerId,
          ...(printerName === undefined ? {} : { printerName }),
        })
        return json({ result, surface: runtime.surface })
      },
    }),
  }

  if (runtime.getArtifact) {
    tools.artifacts_get = tool({
      description:
        "Get one preview artifact by ID, including PNG/SVG links and packet availability. Read-only.",
      inputSchema: jsonSchema({
        type: "object",
        properties: { artifactId: { type: "string", minLength: 1 } },
        required: ["artifactId"],
        additionalProperties: false,
      }),
      execute: async (input) => {
        const artifactId = requireText(input, "artifactId")
        const artifact = await runtime.getArtifact?.(artifactId)
        if (!artifact) throw new Error(`Artifact ${artifactId} was not found.`)
        const data = await runtime.apiClient.readArtifactData(artifact)
        // The preview image and the print packets are megabytes: report their
        // shape instead of copying them into the turn.
        return json({
          artifact: artifactSummary(artifact, runtime.surface),
          preview: { kind: data.preview.kind },
          packets: {
            available: (data.packets?.packetCount ?? 0) > 0,
            count: data.packets?.packetCount ?? 0,
            totalBytes: data.packets?.totalBytes ?? 0,
          },
        })
      },
    })
  }

  return tools
}

function artifactSummary(
  artifact: PreviewArtifact,
  surface: AssistantToolRuntime["surface"]
): Record<string, unknown> {
  return {
    id: artifact.id,
    name: artifact.name,
    source: artifact.source ?? null,
    width: artifact.width,
    height: artifact.height,
    // Only the DEVD surface serves artifact bytes over HTTP; on browser-static
    // the artifact lives in the local store, so an /api URL would never resolve.
    ...(surface === "browser-static"
      ? {}
      : {
          pngUrl: `/api/artifacts/${encodeURIComponent(artifact.id)}/png`,
          svgUrl: `/api/artifacts/${encodeURIComponent(artifact.id)}/svg`,
        }),
  }
}
