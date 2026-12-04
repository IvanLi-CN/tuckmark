/**
 * Business tools of the in-product assistant.
 *
 * Every tool is a read except `templates.save`, which only records a
 * single-use approval; the write happens when the user confirms it. There is
 * no shell, file-system, archive, backup or data-directory tool, and the
 * assistant catalog rejects those names before registration.
 */
import { createHash } from "node:crypto"
import {
  type AssistantErrorCode,
  type AssistantJsonObject,
  type AssistantTool,
  defineAssistantTool,
  Type,
} from "@tuckmark/assistant"
import {
  compileCanvasDraftToDirectCanvas,
  compileUserTemplatePackageToCanvas,
  parseUserTemplatePackage,
  type TemplateDefinition,
  type UserTemplatePackage,
} from "@tuckmark/core"
import { z } from "zod"

import type { DevdDataService } from "../devd-data-service.js"
import type { ServerService } from "../index.js"
import type { AssistantAuditStore } from "./audit-store.js"
import { messageOf } from "./errors.js"

const MAX_RESULT_CHARS = 24_000
const PROBE_INTERVAL_MS = 10_000
const ARTIFACT_LIST_LIMIT = 50

const saveToolInputSchema = z
  .object({
    package: z.unknown(),
    expectedRevision: z.number().int().min(0),
  })
  .strict()

const previewToolInputSchema = z
  .object({
    package: z.unknown().optional(),
    templateId: z.string().min(1).optional(),
    input: z.record(z.string(), z.string()).optional(),
  })
  .strict()
  .refine(
    (value) => (value.package === undefined) !== (value.templateId === undefined),
    "Provide exactly one of package or templateId"
  )

export type AssistantToolDependencies = {
  readonly serverService: ServerService
  readonly dataService: DevdDataService
  readonly audit: AssistantAuditStore
  readonly now: () => number
}

type ToolResult = {
  readonly content: { readonly type: "text"; readonly text: string }[]
  readonly isError?: boolean
}

function jsonText(value: unknown): string {
  const text = JSON.stringify(value)
  return text.length <= MAX_RESULT_CHARS ? text : `${text.slice(0, MAX_RESULT_CHARS)}…`
}

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: jsonText(value) }] }
}

function failure(code: string, message: string): ToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: jsonText({ status: "error", code, message }) }],
  }
}

function fieldErrors(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length === 0 ? "package" : issue.path.join(".")
    return `${path}: ${issue.message}`
  })
}

function artifactSummary(artifact: {
  id: string
  name: string
  source: string
  templateId?: string | undefined
  createdAt: string
  width: number
  height: number
}): Record<string, unknown> {
  return {
    artifactId: artifact.id,
    name: artifact.name,
    source: artifact.source,
    ...(artifact.templateId === undefined ? {} : { templateId: artifact.templateId }),
    createdAt: artifact.createdAt,
    width: artifact.width,
    height: artifact.height,
    pngUrl: `/api/artifacts/${artifact.id}/png`,
    svgUrl: `/api/artifacts/${artifact.id}/svg`,
  }
}

function defaultInputOf(
  fields: readonly { key: string; defaultValue?: string | undefined; label: string }[]
) {
  return Object.fromEntries(fields.map((field) => [field.key, field.defaultValue ?? field.label]))
}

function templatePackageFields(templatePackage: UserTemplatePackage) {
  return templatePackage.fields.map((field) => ({
    key: field.key,
    label: field.label,
    defaultValue: field.defaultValue,
    multiline: field.multiline,
  }))
}

export function createBusinessTools(dependencies: AssistantToolDependencies): AssistantTool[] {
  const { serverService, dataService, audit, now } = dependencies
  const lastProbeAt = new Map<string, number>()

  async function record(
    tool: string,
    args: unknown,
    status: "ok" | "error" | "approval_required",
    extra: {
      code?: AssistantErrorCode
      revision?: number
      approvalId?: string
      summary?: string
    } = {}
  ): Promise<void> {
    const text = JSON.stringify(args)
    try {
      await audit.record({
        tool,
        status,
        argumentsDigest: createHash("sha256").update(text).digest("hex"),
        argumentsSummary: extra.summary ?? (text.length <= 180 ? text : `${text.slice(0, 180)}…`),
        ...(extra.code === undefined ? {} : { code: extra.code }),
        ...(extra.revision === undefined ? {} : { revision: extra.revision }),
        ...(extra.approvalId === undefined ? {} : { approvalId: extra.approvalId }),
      })
    } catch (error) {
      // Audit must never turn a successful business call into a failure.
      console.error(`assistant audit failed for ${tool}: ${messageOf(error)}`)
    }
  }

  async function readUserTemplate(templateId: string) {
    const snapshot = await dataService.readRuntimeSnapshot()
    const template = snapshot.data.templates.find((entry) => entry.id === templateId)
    if (template === undefined) return undefined
    const version = snapshot.data.versions.find((entry) => entry.id === template.currentVersionId)
    const working = snapshot.data.workingCopies.find(
      (entry) => entry.sourceKey === `user:${templateId}`
    )
    return {
      revision: snapshot.revision,
      template,
      document: working?.draft ?? version?.document ?? null,
      workingCopyUpdatedAt: working?.updatedAt ?? null,
    }
  }

  async function previewPackage(
    templatePackage: UserTemplatePackage,
    input?: Record<string, string>
  ) {
    const canvas = compileUserTemplatePackageToCanvas(templatePackage, input)
    const result = await serverService.previewCanvas({ canvas })
    return result.artifact
  }

  const templatesList = defineAssistantTool({
    name: "templates.list",
    title: "模板列表",
    description:
      "List system presets and DEVD user templates with id, name, dimensions, field count and archive state. Read-only.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({ includeArchived: Type.Optional(Type.Boolean()) }),
    execute: async (args, _api) => {
      try {
        const [systemTemplates, snapshot] = await Promise.all([
          serverService.listTemplates(),
          dataService.readRuntimeSnapshot(),
        ])
        const includeArchived = args.includeArchived ?? false
        const templates = [
          ...systemTemplates.map((template: TemplateDefinition) => ({
            id: template.id,
            source: "system",
            name: template.name,
            description: template.description,
            width: template.width,
            height: template.height,
            fieldCount: template.fields.length,
            elementCount: template.elements.length,
            tags: template.tags,
            archived: false,
            link: "/templates",
          })),
          ...snapshot.data.templates
            .filter((template) => includeArchived || !template.archivedAt)
            .map((template) => ({
              id: template.id,
              source: "user",
              name: template.name,
              description: template.description,
              width: template.width,
              height: template.height,
              fieldCount: template.fieldOrder.length,
              archived: Boolean(template.archivedAt),
              updatedAt: template.updatedAt,
              link: "/templates",
            })),
        ]
        await record("templates.list", args, "ok", {
          revision: snapshot.revision,
        })
        return ok({ revision: snapshot.revision, templates })
      } catch (error) {
        await record("templates.list", args, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const templatesGet = defineAssistantTool({
    name: "templates.get",
    title: "模板详情",
    description:
      "Read one system preset or user template, including its fields and current canvas document. Read-only.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({
      templateId: Type.String({ minLength: 1 }),
      source: Type.Optional(Type.Union([Type.Literal("system"), Type.Literal("user")])),
    }),
    execute: async (args, _api) => {
      try {
        if (args.source !== "user") {
          const systemTemplates = await serverService.listTemplates()
          const system = systemTemplates.find((template) => template.id === args.templateId)
          if (system !== undefined) {
            await record("templates.get", args, "ok", {
              summary: `${args.templateId} (system)`,
            })
            return ok({ source: "system", template: system, link: "/templates" })
          }
        }
        const user = await readUserTemplate(args.templateId)
        if (user === undefined) {
          await record("templates.get", args, "error", {
            code: "tool-error",
          })
          return failure("tool-error", `Template ${args.templateId} was not found.`)
        }
        await record("templates.get", args, "ok", {
          revision: user.revision,
          summary: `${args.templateId} (user)`,
        })
        return ok({
          source: "user",
          revision: user.revision,
          template: user.template,
          document: user.document,
          link: "/templates",
        })
      } catch (error) {
        await record("templates.get", args, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const templatesPreview = defineAssistantTool({
    name: "templates.preview",
    title: "模板预览",
    description:
      "Render a candidate package or an existing template through the deterministic renderer and return an artifact URL. Read-only; preview failures are errors, never placeholders.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({
      package: Type.Optional(Type.Unknown()),
      templateId: Type.Optional(Type.String({ minLength: 1 })),
      input: Type.Optional(Type.Record(Type.String(), Type.String())),
    }),
    execute: async (args, _api) => {
      const parsed = previewToolInputSchema.safeParse(args)
      if (!parsed.success) {
        await record("templates.preview", args, "error", {
          code: "invalid-request",
        })
        return failure("invalid-request", fieldErrors(parsed.error).join("; "))
      }
      try {
        if (parsed.data.package !== undefined) {
          const templatePackage = parseUserTemplatePackage(parsed.data.package)
          const artifact = await previewPackage(templatePackage, parsed.data.input)
          await record("templates.preview", args, "ok", {
            summary: `${templatePackage.name} (${templatePackage.id})`,
          })
          return ok({ artifact: artifactSummary(artifact), package: templatePackage.name })
        }
        const templateId = parsed.data.templateId as string
        const systemTemplates = await serverService.listTemplates()
        const system = systemTemplates.find((template) => template.id === templateId)
        if (system !== undefined) {
          const input = { ...defaultInputOf(system.fields), ...(parsed.data.input ?? {}) }
          const result = await serverService.previewTemplate({ templateId, input })
          await record("templates.preview", args, "ok", {
            summary: `${templateId} (system)`,
          })
          return ok({ artifact: artifactSummary(result.artifact) })
        }
        const user = await readUserTemplate(templateId)
        if (user === undefined || user.document === null) {
          await record("templates.preview", args, "error", {
            code: "tool-error",
          })
          return failure("tool-error", `Template ${templateId} was not found.`)
        }
        const document = user.document as {
          fields?: { key: string; label: string; defaultValue?: string }[]
        }
        const input = {
          ...defaultInputOf(document.fields ?? []),
          ...(parsed.data.input ?? {}),
        }
        const canvas = compileCanvasDraftToDirectCanvas(user.document, input)
        const result = await serverService.previewCanvas({ canvas })
        await record("templates.preview", args, "ok", {
          revision: user.revision,
          summary: `${templateId} (user)`,
        })
        return ok({ artifact: artifactSummary(result.artifact), revision: user.revision })
      } catch (error) {
        const code = error instanceof z.ZodError ? "invalid-request" : "tool-error"
        await record("templates.preview", args, "error", { code })
        if (error instanceof z.ZodError) {
          return failure("invalid-request", fieldErrors(error).join("; "))
        }
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const printersList = defineAssistantTool({
    name: "printers.list",
    title: "打印机列表",
    description: "List printers known to the local service. Does not connect to a device.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({}),
    execute: async (_args, _api) => {
      try {
        const printers = await serverService.listPrinters()
        await record("printers.list", {}, "ok")
        return ok({ printers })
      } catch (error) {
        await record("printers.list", {}, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const printersProbe = defineAssistantTool({
    name: "printers.probe",
    title: "打印机探测",
    description:
      "Probe one printer's discovery and connection. Rate-limited to one probe per printer every 10 seconds. Does not send print data.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({
      printerId: Type.String({ minLength: 1 }),
      printerName: Type.Optional(Type.String({ minLength: 1 })),
    }),
    execute: async (args, _api) => {
      const last = lastProbeAt.get(args.printerId) ?? 0
      const elapsed = now() - last
      if (elapsed < PROBE_INTERVAL_MS) {
        const waitSeconds = Math.ceil((PROBE_INTERVAL_MS - elapsed) / 1000)
        await record("printers.probe", args, "error", {
          code: "tool-error",
          summary: `${args.printerId} (rate limited)`,
        })
        return failure("tool-error", `同一打印机探测至少间隔 10 秒；请在 ${waitSeconds} 秒后重试。`)
      }
      lastProbeAt.set(args.printerId, now())
      try {
        const result = await serverService.probePrinter(args.printerId, args.printerName)
        await record("printers.probe", args, "ok", {
          summary: `${args.printerId} (${result.stage})`,
        })
        return ok(result)
      } catch (error) {
        await record("printers.probe", args, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const artifactsList = defineAssistantTool({
    name: "artifacts.list",
    title: "Artifact 列表",
    description: "List recent preview artifacts with their PNG/SVG URLs. Read-only.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }),
    execute: async (args, _api) => {
      try {
        const artifacts = await serverService.listArtifacts()
        const limit = args.limit ?? ARTIFACT_LIST_LIMIT
        await record("artifacts.list", args, "ok")
        return ok({ artifacts: artifacts.slice(0, limit).map(artifactSummary) })
      } catch (error) {
        await record("artifacts.list", args, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const artifactsGet = defineAssistantTool({
    name: "artifacts.get",
    title: "Artifact 详情",
    description:
      "Read one preview artifact: input, render options, dimensions and PNG/SVG URLs. Read-only.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({ artifactId: Type.String({ minLength: 1 }) }),
    execute: async (args, _api) => {
      try {
        const artifact = await serverService.getArtifact(args.artifactId)
        await record("artifacts.get", args, "ok", {
          summary: args.artifactId,
        })
        return ok({
          artifact: {
            ...artifactSummary(artifact),
            input: artifact.input,
            renderOptions: artifact.renderOptions,
          },
        })
      } catch (error) {
        await record("artifacts.get", args, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const inventoryList = defineAssistantTool({
    name: "inventory.list",
    title: "库存列表",
    description:
      "List inventory materials with current quantity and archive state. Read-only; never returns order files.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({
      query: Type.Optional(Type.String()),
      includeArchived: Type.Optional(Type.Boolean()),
    }),
    execute: async (args, _api) => {
      try {
        const result = await dataService.readMaterials(
          args.query ?? "",
          args.includeArchived ?? false
        )
        await record("inventory.list", args, "ok", {
          revision: result.revision,
        })
        return ok({
          revision: result.revision,
          materials: result.data.map((material) => ({
            id: material.id,
            fullName: material.fullName,
            currentQuantity: material.currentQuantity,
            archivedAt: material.archivedAt ?? null,
            updatedAt: material.updatedAt,
            link: `/inventory/${material.id}`,
          })),
        })
      } catch (error) {
        await record("inventory.list", args, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const inventoryGet = defineAssistantTool({
    name: "inventory.get",
    title: "物料详情",
    description:
      "Read one inventory material with recent adjustments. Read-only; does not change quantities.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({ materialId: Type.String({ minLength: 1 }) }),
    execute: async (args, _api) => {
      try {
        const [materials, adjustments] = await Promise.all([
          dataService.readMaterials("", true),
          dataService.readAdjustments(args.materialId),
        ])
        const material = materials.data.find((entry) => entry.id === args.materialId)
        if (material === undefined) {
          await record("inventory.get", args, "error", {
            code: "tool-error",
          })
          return failure("tool-error", `Material ${args.materialId} was not found.`)
        }
        await record("inventory.get", args, "ok", {
          revision: materials.revision,
          summary: args.materialId,
        })
        return ok({
          revision: materials.revision,
          material,
          adjustments: adjustments.data.slice(0, 20),
          link: `/inventory/${material.id}`,
        })
      } catch (error) {
        await record("inventory.get", args, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const runtimeStatus = defineAssistantTool({
    name: "runtime.status",
    title: "运行时状态",
    description:
      "Read DEVD health, data revision and entity counts. Pass the returned revision to templates.save.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({}),
    execute: async (_args, _api) => {
      try {
        const status = await dataService.status()
        await record("runtime.status", {}, "ok", {
          revision: status.revision,
        })
        return ok({
          configured: status.configured,
          health: status.health,
          revision: status.revision,
          counts: status.counts,
          link: "/system",
        })
      } catch (error) {
        await record("runtime.status", {}, "error", { code: "tool-error" })
        return failure("tool-error", messageOf(error))
      }
    },
  })

  const templatesSave = defineAssistantTool({
    name: "templates.save",
    title: "保存模板候选",
    description:
      "Validate a tuckmark.user-template-package.v1 candidate, render its preview, and request a single-use approval. Nothing is written until the user confirms. Pass the DEVD revision from runtime.status as expectedRevision.",
    kind: "write",
    replay: "unsafe",
    parameters: Type.Object({
      package: Type.Unknown(),
      expectedRevision: Type.Integer({ minimum: 0 }),
    }),
    execute: async (args, _api) => {
      const parsed = saveToolInputSchema.safeParse(args)
      if (!parsed.success) {
        await record("templates.save", args, "error", {
          code: "invalid-request",
        })
        return failure("invalid-request", fieldErrors(parsed.error).join("; "))
      }
      let templatePackage: UserTemplatePackage
      try {
        templatePackage = parseUserTemplatePackage(parsed.data.package)
      } catch (error) {
        const issues =
          error instanceof z.ZodError ? fieldErrors(error).join("; ") : messageOf(error)
        await record("templates.save", args, "error", {
          code: "invalid-request",
          summary: "candidate rejected",
        })
        return failure("invalid-request", `候选未通过校验：${issues}`)
      }
      try {
        const artifact = await previewPackage(templatePackage)
        const preview: AssistantJsonObject = {
          artifactId: artifact.id,
          pngUrl: `/api/artifacts/${artifact.id}/png`,
          svgUrl: `/api/artifacts/${artifact.id}/svg`,
          width: artifact.width,
          height: artifact.height,
          name: templatePackage.name,
          canvas: {
            width: templatePackage.canvas.width,
            height: templatePackage.canvas.height,
          },
          fields: templatePackageFields(templatePackage),
          elementCount: templatePackage.elements.length,
          expectedRevision: parsed.data.expectedRevision,
        }
        await record("templates.save", args, "approval_required", {
          revision: parsed.data.expectedRevision,
          summary: `${templatePackage.name} (${templatePackage.id})`,
        })
        return ok({
          status: "approval_required",
          expectedRevision: parsed.data.expectedRevision,
          preview,
          note: "尚未写入。等待用户在审批卡确认。",
        })
      } catch (error) {
        await record("templates.save", args, "error", {
          code: "tool-error",
          summary: "preview failed",
        })
        return failure("tool-error", `预览失败，未创建审批：${messageOf(error)}`)
      }
    },
  })

  return [
    templatesList,
    templatesGet,
    templatesPreview,
    printersList,
    printersProbe,
    artifactsList,
    artifactsGet,
    inventoryList,
    inventoryGet,
    runtimeStatus,
    templatesSave,
  ]
}
