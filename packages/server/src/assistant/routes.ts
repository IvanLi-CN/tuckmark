/**
 * HTTP surface of the in-product assistant.
 *
 * The routes are mounted under the same loopback + origin guard as
 * `/api/data`; `createApp` applies that guard before registering them.
 */
import { randomUUID } from "node:crypto"

import type express from "express"
import { z } from "zod"

import { AssistantHttpError, messageOf } from "./errors.js"
import type { AssistantService } from "./service.js"

const configSchema = z
  .object({
    baseUrl: z.string().min(1),
    model: z.string().min(1),
    apiKey: z.string().optional(),
    maxTurnTokens: z.number().int().min(1).max(10_000_000).nullable().optional(),
  })
  .strict()

const configTestSchema = z
  .object({
    baseUrl: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    apiKey: z.string().optional(),
  })
  .strict()

const createConversationSchema = z
  .object({
    route: z.string().max(500).optional(),
    templateId: z.string().min(1).max(200).nullable().optional(),
    includeDraft: z.boolean().optional(),
  })
  .strict()

const submitMessageSchema = z
  .object({
    content: z.string().min(1).max(20_000),
    requestId: z.string().min(1).max(200).optional(),
  })
  .strict()

const approvalDecisionSchema = z
  .object({ action: z.enum(["confirm", "cancel"]).optional() })
  .strict()

const renameConversationSchema = z.object({ title: z.string().min(1).max(120) }).strict()

function queryInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "string" || value.trim().length === 0) return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}

function sendError(res: express.Response, error: unknown): void {
  if (error instanceof AssistantHttpError) {
    res.status(error.status).json({
      status: "error",
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...error.extra,
    })
    return
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({
      status: "error",
      code: "invalid-request",
      message: error.issues
        .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
        .join("; "),
      retryable: false,
    })
    return
  }
  res.status(500).json({
    status: "error",
    code: "storage-error",
    message: messageOf(error),
    retryable: false,
  })
}

export function registerAssistantRoutes(
  app: express.Express,
  service: AssistantService | null
): void {
  if (service === null) {
    app.use("/api/assistant", (_req, res) => {
      res.status(503).json({
        status: "error",
        code: "assistant-unavailable",
        message: "内置助手需要本地 DEVD 服务与数据目录。",
        retryable: false,
      })
    })
    return
  }

  app.get("/api/assistant/status", async (_req, res) => {
    try {
      res.json(await service.status())
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/assistant/config", async (_req, res) => {
    try {
      res.json(await service.configView())
    } catch (error) {
      sendError(res, error)
    }
  })

  app.put("/api/assistant/config", async (req, res) => {
    try {
      const payload = configSchema.parse(req.body)
      res.json(
        await service.saveConfig({
          baseUrl: payload.baseUrl,
          model: payload.model,
          ...(payload.apiKey === undefined ? {} : { apiKey: payload.apiKey }),
          ...(payload.maxTurnTokens === undefined ? {} : { maxTurnTokens: payload.maxTurnTokens }),
        })
      )
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/assistant/config/test", async (req, res) => {
    try {
      const payload = configTestSchema.parse(req.body ?? {})
      res.json(
        await service.testConfig({
          ...(payload.baseUrl === undefined ? {} : { baseUrl: payload.baseUrl }),
          ...(payload.model === undefined ? {} : { model: payload.model }),
          ...(payload.apiKey === undefined ? {} : { apiKey: payload.apiKey }),
        })
      )
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/assistant/conversations", async (req, res) => {
    try {
      res.json(
        await service.listConversations({
          limit: queryInt(req.query.limit, 50, 1, 200),
          offset: queryInt(req.query.offset, 0, 0, 1_000_000),
        })
      )
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/assistant/conversations", async (req, res) => {
    try {
      const payload = createConversationSchema.parse(req.body ?? {})
      res.status(201).json({
        conversation: await service.createConversation({
          ...(payload.route === undefined ? {} : { route: payload.route }),
          ...(payload.templateId === undefined ? {} : { templateId: payload.templateId }),
          ...(payload.includeDraft === undefined ? {} : { includeDraft: payload.includeDraft }),
        }),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.patch("/api/assistant/conversations/:conversationId", async (req, res) => {
    try {
      const payload = renameConversationSchema.parse(req.body)
      res.json({
        conversation: await service.renameConversation(req.params.conversationId, payload.title),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/assistant/conversations/:conversationId", async (req, res) => {
    try {
      res.json({
        conversation: await service.conversationSnapshot(req.params.conversationId),
      })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.delete("/api/assistant/conversations/:conversationId", async (req, res) => {
    try {
      await service.deleteConversation(req.params.conversationId)
      res.status(204).end()
    } catch (error) {
      sendError(res, error)
    }
  })

  app.delete("/api/assistant/conversations", async (_req, res) => {
    try {
      res.json(await service.clearConversations())
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/assistant/conversations/:conversationId/messages", async (req, res) => {
    try {
      const payload = submitMessageSchema.parse(req.body)
      const headerRequestId = req.header("idempotency-key")?.trim()
      const requestId =
        payload.requestId ??
        (headerRequestId && headerRequestId.length > 0 ? headerRequestId : randomUUID())
      if (requestId.length > 200) {
        throw new AssistantHttpError(400, "invalid-request", "requestId 不能超过 200 个字符。")
      }
      res.status(202).json(
        await service.submit(req.params.conversationId, {
          content: payload.content,
          requestId,
        })
      )
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post("/api/assistant/conversations/:conversationId/stop", async (req, res) => {
    try {
      res.json(await service.stop(req.params.conversationId))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.post(
    "/api/assistant/conversations/:conversationId/approvals/:approvalId/confirm",
    async (req, res) => {
      try {
        const payload = approvalDecisionSchema.parse(req.body ?? {})
        res.json({
          approval: await service.decideApproval(
            req.params.conversationId,
            req.params.approvalId,
            payload.action ?? "confirm"
          ),
        })
      } catch (error) {
        sendError(res, error)
      }
    }
  )

  app.get("/api/assistant/usage", async (req, res) => {
    try {
      const conversationId =
        typeof req.query.conversationId === "string" ? req.query.conversationId : undefined
      res.json(await service.usage(conversationId))
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/assistant/tasks", async (req, res) => {
    try {
      res.json({ tasks: await service.recentTasks(queryInt(req.query.limit, 20, 1, 50)) })
    } catch (error) {
      sendError(res, error)
    }
  })

  app.get("/api/assistant/audit", async (req, res) => {
    try {
      res.json({ entries: await service.auditEntries(queryInt(req.query.limit, 100, 1, 500)) })
    } catch (error) {
      sendError(res, error)
    }
  })
}
