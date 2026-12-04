/**
 * Single-use approvals of assistant write tools.
 *
 * One JSON file per approval lives beside the harness directory:
 * `.tuckmark/assistant/conversations/<id>/approvals/<approvalId>.json`.
 * Approvals bind the conversation, tool, input digest and captured DEVD
 * revision; confirmation executes the stored input once and records the result.
 * Repeated confirmation returns that recorded result without executing again.
 */
import { createHash, randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import type {
  AssistantApproval,
  AssistantApprovalResult,
  AssistantApprovalStatus,
  AssistantJson,
  AssistantJsonObject,
  AssistantLayout,
  AssistantTurnId,
} from "@tuckmark/assistant"

import { AssistantHttpError, messageOf } from "./errors.js"

export const APPROVAL_TTL_MS = 10 * 60 * 1000

const APPROVAL_SCHEMA = "tuckmark.assistant-approval.v1"
const APPROVAL_ID_PATTERN = /^approval-[a-zA-Z0-9-]{8,80}$/

export type StoredAssistantApproval = AssistantApproval & {
  readonly schema: typeof APPROVAL_SCHEMA
  readonly input: AssistantJsonObject
  readonly preview: AssistantJsonObject | null
  readonly expectedRevision: number
}

export type CreateApprovalInput = {
  /** Deterministic id, so projecting the same tool call twice is idempotent. */
  readonly id?: string
  readonly conversationId: string
  readonly turnId: AssistantTurnId | null
  readonly tool: string
  readonly title: string
  readonly summary: string
  readonly input: AssistantJsonObject
  readonly preview: AssistantJsonObject | null
  readonly expectedRevision: number
}

export type ApprovalDecision = "confirm" | "cancel"

export type ApprovalConfirmResult = {
  readonly approval: StoredAssistantApproval
  readonly failure?: {
    readonly status: number
    readonly code: AssistantHttpError["code"]
    readonly message: string
  }
}

export type ApprovalExecutor = (approval: StoredAssistantApproval) => Promise<AssistantJson>

function approvalDirectory(layout: AssistantLayout, conversationId: string): string {
  return path.join(layout.conversationDir(conversationId), "approvals")
}

function approvalPath(layout: AssistantLayout, conversationId: string, approvalId: string): string {
  return path.join(approvalDirectory(layout, conversationId), `${approvalId}.json`)
}

function isApproval(value: unknown): value is StoredAssistantApproval {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  return (
    record.schema === APPROVAL_SCHEMA &&
    typeof record.id === "string" &&
    typeof record.conversationId === "string" &&
    typeof record.tool === "string" &&
    typeof record.title === "string" &&
    typeof record.summary === "string" &&
    typeof record.inputDigest === "string" &&
    typeof record.expectedRevision === "number" &&
    typeof record.createdAt === "number" &&
    typeof record.expiresAt === "number" &&
    (record.status === "pending" ||
      record.status === "confirmed" ||
      record.status === "failed" ||
      record.status === "expired" ||
      record.status === "cancelled") &&
    typeof record.input === "object" &&
    record.input !== null
  )
}

export class AssistantApprovalStore {
  readonly #locks = new Map<string, Promise<unknown>>()

  constructor(
    private readonly layout: AssistantLayout,
    private readonly now: () => number = Date.now
  ) {}

  async create(input: CreateApprovalInput): Promise<StoredAssistantApproval> {
    const approvalId = input.id ?? `approval-${randomUUID()}`
    const existing = await this.get(input.conversationId, approvalId)
    if (existing !== undefined) return existing
    const createdAt = this.now()
    const approval: StoredAssistantApproval = {
      schema: APPROVAL_SCHEMA,
      id: approvalId,
      conversationId: input.conversationId,
      turnId: input.turnId,
      tool: input.tool,
      title: input.title,
      summary: input.summary,
      inputDigest: createHash("sha256")
        .update(JSON.stringify({ tool: input.tool, input: input.input }))
        .digest("hex"),
      input: input.input,
      preview: input.preview,
      expectedRevision: input.expectedRevision,
      status: "pending",
      createdAt,
      expiresAt: createdAt + APPROVAL_TTL_MS,
    }
    await this.#write(approval)
    return approval
  }

  async list(conversationId: string): Promise<StoredAssistantApproval[]> {
    const directory = approvalDirectory(this.layout, conversationId)
    let entries: string[]
    try {
      entries = await readdir(directory)
    } catch {
      return []
    }
    const approvals = await Promise.all(
      entries
        .filter((entry) => entry.endsWith(".json"))
        .map(async (entry) => await this.#readFile(path.join(directory, entry)))
    )
    return approvals
      .filter((approval): approval is StoredAssistantApproval => approval !== undefined)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  /** Mark a pending approval expired without executing it. */
  async expire(conversationId: string, approvalId: string): Promise<void> {
    await this.#withLock(approvalId, async () => {
      const approval = await this.get(conversationId, approvalId)
      if (approval === undefined || approval.status !== "pending") return
      await this.#settle(approval, "expired")
    })
  }

  async get(
    conversationId: string,
    approvalId: string
  ): Promise<StoredAssistantApproval | undefined> {
    if (!APPROVAL_ID_PATTERN.test(approvalId)) return undefined
    return await this.#readFile(approvalPath(this.layout, conversationId, approvalId))
  }

  /**
   * Confirm or cancel one approval.
   *
   * A pending approval becomes terminal exactly once. Repeating the call
   * returns the recorded approval; it never executes the write again.
   */
  async decide(
    conversationId: string,
    approvalId: string,
    decision: ApprovalDecision,
    execute: ApprovalExecutor
  ): Promise<ApprovalConfirmResult> {
    const current = await this.get(conversationId, approvalId)
    if (current === undefined) {
      throw new AssistantHttpError(404, "invalid-request", "审批记录不存在或已被清理。")
    }
    return await this.#withLock(approvalId, async () => {
      const approval = await this.get(conversationId, approvalId)
      if (approval === undefined) {
        throw new AssistantHttpError(404, "invalid-request", "审批记录不存在或已被清理。")
      }
      if (approval.status !== "pending") {
        return { approval }
      }
      if (this.now() >= approval.expiresAt) {
        const expired = await this.#settle(approval, "expired")
        return {
          approval: expired,
          failure: {
            status: 409,
            code: "approval-expired",
            message: "审批已过期，未执行任何写入；请重新生成候选并审批。",
          },
        }
      }
      if (decision === "cancel") {
        return { approval: await this.#settle(approval, "cancelled") }
      }
      try {
        const data = await execute(approval)
        const confirmed = await this.#settle(approval, "confirmed", { status: "ok", data })
        return { approval: confirmed }
      } catch (error) {
        const failure = classifyFailure(error)
        const failed = await this.#settle(approval, "failed", {
          status: "error",
          code: failure.code,
          message: failure.message,
        })
        return { approval: failed, failure }
      }
    })
  }

  async #settle(
    approval: StoredAssistantApproval,
    status: Exclude<AssistantApprovalStatus, "pending">,
    result?: AssistantApprovalResult
  ): Promise<StoredAssistantApproval> {
    const next: StoredAssistantApproval = {
      ...approval,
      status,
      ...(result === undefined ? {} : { result }),
    }
    await this.#write(next)
    return next
  }

  async #write(approval: StoredAssistantApproval): Promise<void> {
    const target = approvalPath(this.layout, approval.conversationId, approval.id)
    await mkdir(path.dirname(target), { recursive: true })
    const temporary = `${target}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(approval, null, 2)}\n`, "utf8")
    await rename(temporary, target)
  }

  async #readFile(target: string): Promise<StoredAssistantApproval | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(target, "utf8"))
      return isApproval(parsed) ? parsed : undefined
    } catch {
      return undefined
    }
  }

  async #withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve()
    const next = previous.then(work, work)
    const tracked = next.catch(() => undefined)
    this.#locks.set(key, tracked)
    try {
      return await next
    } finally {
      if (this.#locks.get(key) === tracked) this.#locks.delete(key)
    }
  }
}

function classifyFailure(error: unknown): {
  status: number
  code: AssistantHttpError["code"]
  message: string
} {
  if (error instanceof AssistantHttpError) {
    return { status: error.status, code: error.code, message: error.message }
  }
  return { status: 500, code: "tool-error", message: messageOf(error) }
}
