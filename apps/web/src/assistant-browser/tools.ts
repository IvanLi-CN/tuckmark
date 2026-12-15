import { inventoryAdjustmentInputSchema } from "@tuckmark/inventory"
import { jsonSchema, type ToolSet, tool } from "ai"

import { parseUserTemplatePackage } from "../../../../packages/core/src/web.js"
import type { ApiClient } from "../api-client.js"
import {
  applyInventoryMaterialAdjustment,
  type InventoryMaterialSaveArgs,
  listInventoryMaterials,
  readInventoryMaterial,
  saveInventoryMaterial,
} from "../inventory-data-store.js"
import type { CanvasDraftDocument, PreviewArtifact, PreviewResult } from "../types.js"
import { listUserTemplates, readUserTemplate, saveUserTemplate } from "../user-template-store.js"
import {
  INVENTORY_IMPORT_MAX_ITEMS,
  type InventoryImportItem,
  readInventoryImportItems,
  readInventoryImportSource,
  runInventoryImport,
} from "./approval-batch.js"
import { takeApprovalVerdicts } from "./approval-decisions.js"
import { createDraftFromUserTemplatePackage } from "./template-draft.js"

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
   * Resolve an artifact from the local store of a surface that keeps one.
   *
   * Only `browser-static` has a local artifact store and passes this; the
   * DEVD surface leaves it out because the print endpoint owns the lookup and
   * rejects an id the server never produced.
   */
  getArtifact?: (artifactId: string) => Promise<PreviewArtifact | null>
}

function json(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>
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
  return value
}

function optionalText(input: unknown, key: string): string | undefined {
  const value = asRecord(input)?.[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") {
    throw new Error(`工具入参 ${key} 必须是字符串。`)
  }
  return value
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

export function createAssistantTools(runtime: AssistantToolRuntime): ToolSet {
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
              link: `/templates?template=${encodeURIComponent(template.id)}`,
            })),
            ...system.map((template) => ({
              id: template.id,
              name: template.name,
              source: "system-template",
              width: template.width,
              height: template.height,
              fields: template.fields.map((field) => field.key),
              link: `/templates?template=${encodeURIComponent(template.id)}`,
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
              link: `/templates?template=${encodeURIComponent(user.id)}`,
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
            link: `/templates?template=${encodeURIComponent(system.id)}`,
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
          artifact: artifactSummary(result.artifact),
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
          link: `/templates?template=${encodeURIComponent(result.template.id)}`,
          surface: runtime.surface,
        })
      },
    }),

    inventory_list: tool({
      description:
        "List inventory materials. Read-only. Returns stable IDs, stock, bindings and inventory links.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          query: { type: "string" },
          includeArchived: { type: "boolean" },
        },
        additionalProperties: false,
      }),
      execute: async (input) => {
        const query = optionalText(input, "query") ?? ""
        const materials = await listInventoryMaterials(query, {
          includeArchived: optionalBoolean(input, "includeArchived") ?? false,
        })
        return json({
          materials: materials.map((material) => ({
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
        "Create or update several inventory materials in one approved batch. The user reviews every row in the approval card and marks it add, skip, or problem with an optional reason; only add rows are saved, and skipped or problem rows come back with the user's reason so the corrected row can be resubmitted. Prefer this over repeated inventory_save_material calls whenever a turn creates or updates more than one material. Requires user approval before execution.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          source: { type: "string" },
          items: {
            type: "array",
            minItems: 1,
            maxItems: INVENTORY_IMPORT_MAX_ITEMS,
            items: {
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
        const outcome = await runInventoryImport(items, verdicts, (item) =>
          saveInventoryMaterial(toInventorySaveArgs(item))
        )
        return json({
          source: readInventoryImportSource(input),
          saved: outcome.saved.map((material) => ({
            id: material.id,
            fullName: material.fullName,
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
          actor: { type: "string" },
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
          actor: optionalText(input, "actor") ?? "assistant",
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
        "Probe one printer for readiness. Read-only; the same printer is rate-limited to once every 10 seconds by the UI.",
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
        return json({ artifact: artifactSummary(artifact), data })
      },
    })
  }

  return tools
}

function artifactSummary(artifact: PreviewArtifact): Record<string, unknown> {
  return {
    id: artifact.id,
    name: artifact.name,
    source: artifact.source ?? null,
    width: artifact.width,
    height: artifact.height,
    pngUrl: `/api/artifacts/${encodeURIComponent(artifact.id)}/png`,
    svgUrl: `/api/artifacts/${encodeURIComponent(artifact.id)}/svg`,
  }
}
