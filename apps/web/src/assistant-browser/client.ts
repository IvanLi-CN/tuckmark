import { Chat } from "@ai-sdk/react"
import type {
  AssistantAbortResult,
  AssistantApproval,
  AssistantApprovalBatch,
  AssistantApprovalItemVerdict,
  AssistantAuditEntry,
  AssistantAuditStatus,
  AssistantConfigTestResult,
  AssistantConfigView,
  AssistantConversationMeta,
  AssistantError,
  AssistantErrorCode,
  AssistantMessage,
  AssistantMessagePart,
  AssistantSnapshot,
  AssistantSubmission,
  AssistantTaskSummary,
  AssistantTurn,
  AssistantUsage,
  AssistantUsageBucket,
} from "@tuckmark/assistant"
import {
  getToolName,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type ToolSet,
  type UIMessage,
} from "ai"

import type {
  AssistantApprovalDecision,
  AssistantClient,
  AssistantConfigInput,
  AssistantLaunchInput,
  AssistantLaunchResult,
  AssistantSubmitInput,
  AssistantSubmitOptions,
} from "../assistant-client.js"
import { AssistantClientError } from "../assistant-client.js"
import { isServerHttpDataSurface } from "../devd-data-client.js"
import { listInventoryMaterials } from "../inventory-data-store.js"
import { diagnostics } from "../logging/index.js"
import { DIAGNOSTIC_CODES } from "../logging/types.js"
import {
  buildInventoryImportBatch,
  describeVerdicts,
  readInventoryImportItems,
  readInventoryImportSource,
} from "./approval-batch.js"
import { setApprovalVerdicts } from "./approval-decisions.js"
import { composeMessageText } from "./attachments.js"
import {
  type AssistantSurface,
  type BrowserApproval,
  type BrowserAssistantStore,
  type BrowserConversation,
  type BrowserJob,
  type BrowserProviderConfig,
  type BrowserUsage,
  isRetryableSettledJobStatus,
} from "./contracts.js"
import { randomId } from "./ids.js"
import {
  buildNetlistApprovalBatch,
  NETLIST_CANDIDATE_TOOL,
  readNetlistCandidateToolArgs,
} from "./netlist-approval.js"
import { clearAllNetlistReviewDrafts, clearNetlistReviewDraft } from "./netlist-review-storage.js"
import {
  AssistantProviderError,
  listBrowserModels,
  providerHost,
  testBrowserProvider,
} from "./provider.js"
import { createBrowserAssistantStore } from "./store.js"
import { type AssistantToolRuntime, createAssistantTools } from "./tools.js"
import { type BrowserChatTransport, createBrowserChatTransport } from "./transport.js"

// Project-local assistant: keep the pending approval window open for at least two hours.
const APPROVAL_TTL_MS = 2 * 60 * 60 * 1000
/** Shown when a claimed manual retry never reported a result (page reload/crash). */
const RETRY_INTERRUPTED_MESSAGE = "上次重试已中断，请重新提交。"
/** A retry claim whose heartbeat is older than this is treated as abandoned. */
const RETRY_STALE_MS = 5 * 60 * 1000
/** How often an in-flight retry refreshes its lease while the tool runs. */
const RETRY_HEARTBEAT_MS = 30 * 1000

function isRecentRetryClaim(
  approval: Pick<BrowserApproval, "retryingAt">,
  now = Date.now()
): boolean {
  return typeof approval.retryingAt === "number" && now - approval.retryingAt < RETRY_STALE_MS
}
const WRITE_TOOL_TITLES: Record<string, string> = {
  templates_save: "保存模板候选",
  inventory_save_material: "保存物料",
  inventory_import_materials: "批量导入物料",
  inventory_create_demand_draft: "生成需求草稿",
  inventory_netlist_candidates: "网表候选审核",
  inventory_apply_adjustment: "库存调整",
  print_execute: "打印 artifact",
}

type Runtime = {
  conversation: BrowserConversation
  chat: Chat<UIMessage>
  /** The job this page submitted for the conversation; the object is shared
   * with the chat callbacks, which run after the runtime is built. */
  job: { id: string | null }
  sequence: number
  unsubscribe: (() => void)[]
  /** Assistant messages the user aborted, so the projection can say so. */
  abortedMessageIds: readonly string[]
}

export type BrowserAssistantClientOptions = {
  store?: BrowserAssistantStore
  toolRuntime: AssistantToolRuntime
  surface?: AssistantSurface
  tabId?: string
  pageId?: string
}

function createId(): string {
  return randomId()
}

function toConversationMeta(conversation: BrowserConversation): AssistantConversationMeta {
  return {
    schema: "tuckmark.assistant-conversation.v1",
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    status: "active",
    context: conversation.context,
  }
}

function readTabId(): string {
  try {
    const existing = window.sessionStorage.getItem("tuckmark.assistant.tab")
    if (existing) return existing
    const id = randomId()
    window.sessionStorage.setItem("tuckmark.assistant.tab", id)
    return id
  } catch {
    return randomId()
  }
}

function emptyUsageBucket(): AssistantUsageBucket {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
    cost: 0,
  }
}

function toAssistantUsage(usage: BrowserUsage): AssistantUsage {
  const models = Object.fromEntries(
    Object.entries(usage.models).map(([model, count]) => [
      model,
      { ...emptyUsageBucket(), requests: count },
    ])
  )
  const tools = Object.fromEntries(
    Object.entries(usage.tools).map(([tool, count]) => [
      tool,
      { ...emptyUsageBucket(), requests: count },
    ])
  )
  return {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    reasoning: usage.reasoning,
    totalTokens: usage.totalTokens,
    requests: usage.requests,
    cost: 0,
    models,
    tools,
  }
}

function digest(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text.length > 160 ? `${text.slice(0, 157)}…` : text
  } catch {
    return "unserializable"
  }
}

/** Stable, non-reversible fingerprint for approval and audit metadata. */
function inputDigest(value: unknown): string {
  let text: string
  try {
    text = JSON.stringify(value) ?? "null"
  } catch {
    text = "unserializable"
  }
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, "0")}`
}

/** Audit summaries never contain netlist text, candidate names or provider payloads. */
function auditSummaryForTool(tool: string): string {
  return WRITE_TOOL_TITLES[tool] ?? tool
}

/**
 * Maps a chat/runtime error into the projection contract so the panel can show
 * it. Without this the browser runtime swallows every provider failure into
 * `chat.error`, which no surface reads.
 */
function classifyRuntimeError(raw: unknown): AssistantError {
  const error = raw instanceof Error ? raw : new Error(String(raw))
  if (isBudgetExceededError(error)) {
    return { code: "budget-exceeded", message: error.message, retryable: false }
  }
  if (error instanceof AssistantProviderError) {
    const code = mapProviderCode(error.code)
    // Wrong credentials or missing configuration fail the same way again:
    // offering a retry there loops the user instead of sending them to settings.
    return { code, message: error.message, retryable: RETRYABLE_ERROR_CODES.has(code) }
  }
  const status = (error as { statusCode?: unknown }).statusCode
  const body = (error as { responseBody?: unknown }).responseBody
  const detail = typeof body === "string" && body.trim().length > 0 ? `：${body.slice(0, 240)}` : ""
  if (typeof status === "number") {
    if (status === 401 || status === 403) {
      return { code: "provider-auth", message: `Provider 拒绝了凭据${detail}`, retryable: false }
    }
    if (status === 429) {
      return { code: "provider-rate-limit", message: `Provider 限流${detail}`, retryable: true }
    }
    if (status >= 500) {
      return {
        code: "provider-invalid-response",
        message: `Provider 返回 ${status}${detail}`,
        retryable: true,
      }
    }
    if (
      (status === 400 || status === 415 || status === 422) &&
      /image|vision|multimodal|image_url|content[ -]?type/iu.test(`${detail} ${error.message}`)
    ) {
      return {
        code: "invalid-request",
        message:
          "当前 provider/model 不接受图片输入，请改用文本网表、CSV/XLSX，或切换支持视觉的模型。",
        retryable: false,
      }
    }
    return {
      code: "invalid-request",
      message: `Provider 返回 ${status}${detail}`,
      retryable: false,
    }
  }
  const lower = error.message.toLowerCase()
  // A bare `TypeError` is not evidence of a network failure: tool runtimes and
  // part mapping throw them too. Only the shapes browsers use for a blocked or
  // unreachable cross-origin request are reported as connectivity.
  const networkShaped =
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("load failed") ||
    lower.includes("cors")
  if (networkShaped) {
    return {
      code: "provider-invalid-response",
      message: "浏览器无法直连 provider。",
      retryable: true,
    }
  }
  if (lower.includes("timeout") || lower.includes("aborted")) {
    return { code: "provider-timeout", message: "Provider 请求超时。", retryable: true }
  }
  return { code: "provider-invalid-response", message: error.message, retryable: true }
}

function isBudgetExceededError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "AssistantBudgetExceededError") ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "budget-exceeded")
  )
}

/** Failures a plain retry can fix; the rest need the user to change a setting. */
const RETRYABLE_ERROR_CODES: ReadonlySet<AssistantErrorCode> = new Set([
  "provider-rate-limit",
  "provider-timeout",
  "provider-invalid-response",
])

function mapProviderCode(code: string): AssistantErrorCode {
  switch (code) {
    case "provider-auth":
    case "provider-rate-limit":
    case "provider-timeout":
    case "provider-invalid-response":
    case "provider-unconfigured":
      return code
    case "model-not-found":
      return "invalid-request"
    default:
      return "provider-invalid-response"
  }
}

function isQuotaError(error: unknown): boolean {
  return (
    typeof DOMException !== "undefined" &&
    error instanceof DOMException &&
    (error.name === "QuotaExceededError" || error.code === 22)
  )
}

/** Assistant error code of a store failure that must reach the user. */
function storageErrorCode(error: unknown): string {
  return isQuotaError(error) ? "storage-quota" : "storage-error"
}

function throwStorageError(error: unknown): never {
  if (isQuotaError(error)) {
    throw new AssistantClientError(
      "storage-quota",
      "浏览器存储空间不足，请清理站点数据后重试。",
      false
    )
  }
  throw error
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function summaryForTool(tool: string, input: unknown): string {
  const args = asObject(input)
  if (tool === "templates_save") {
    const pkg = asObject(args.package)
    const canvas = asObject(pkg.canvas)
    const fields = Array.isArray(pkg.fields) ? pkg.fields.length : 0
    const templateId = typeof args.templateId === "string" ? args.templateId.trim() : ""
    const action = templateId ? `更新模板 ${templateId}` : "新建模板"
    return `${action} · ${String(pkg.name ?? "候选")} · ${String(canvas.width ?? "?")} × ${String(
      canvas.height ?? "?"
    )} mm · ${fields} 个字段`
  }
  if (tool === "inventory_save_material") {
    return `${String(args.fullName ?? "物料")}${args.id ? ` · ${String(args.id)}` : ""}`
  }
  if (tool === "inventory_import_materials") {
    const items = Array.isArray(args.items) ? args.items.length : 0
    const source =
      typeof args.source === "string" && args.source.trim() ? ` · ${args.source.trim()}` : ""
    return `${items} 个物料${source}`
  }
  if (tool === "inventory_create_demand_draft") {
    const lines = Array.isArray(args.lines) ? args.lines.length : 0
    const source =
      typeof args.source === "string" && args.source.trim() ? ` · ${args.source.trim()}` : ""
    const demandId = typeof args.demandId === "string" ? args.demandId.trim() : ""
    const action = demandId ? `更新需求草稿 ${demandId}` : "新建需求草稿"
    return `${action} · ${String(args.name ?? "需求草稿")} · ${lines} 行${source}`
  }
  if (tool === NETLIST_CANDIDATE_TOOL) {
    const pkg = asObject(args.package)
    const components = Array.isArray(pkg.components) ? pkg.components.length : 0
    const instances = Array.isArray(pkg.instances) ? pkg.instances.length : 0
    const source =
      typeof args.source === "string" && args.source.trim() ? ` · ${args.source.trim()}` : ""
    return `${String(args.name ?? "网表候选")} · ${components} 个候选 / ${instances} 个实例${source}`
  }
  if (tool === "inventory_apply_adjustment") {
    return `${String(args.kind ?? "调整")} · ${String(args.materialId ?? "物料")} · ${
      args.quantity ?? args.targetQuantity ?? "?"
    }`
  }
  if (tool === "print_execute") {
    return `artifact ${String(args.artifactId ?? "?")} → ${String(args.printerId ?? "?")}`
  }
  return digest(input)
}

function previewForTool(tool: string, input: unknown): AssistantApproval["preview"] {
  if (tool !== "templates_save") return null
  const pkg = asObject(asObject(input).package)
  const canvas = asObject(pkg.canvas)
  const fields = Array.isArray(pkg.fields) ? pkg.fields : []
  const elements = Array.isArray(pkg.elements) ? pkg.elements : []
  return {
    width: typeof canvas.width === "number" ? canvas.width : null,
    height: typeof canvas.height === "number" ? canvas.height : null,
    fields,
    fieldCount: fields.length,
    elementCount: elements.length,
    canvasWidth: typeof canvas.width === "number" ? canvas.width : null,
    canvasHeight: typeof canvas.height === "number" ? canvas.height : null,
  }
}

/**
 * Rows of a batch write, or null when the tool input cannot be read.
 *
 * The approval card needs the rows before the tool runs, so they are built
 * here from the same parser the tool uses and persisted with the approval.
 */
async function batchForTool(tool: string, input: unknown): Promise<AssistantApprovalBatch | null> {
  if (tool === "inventory_import_materials") {
    try {
      return buildInventoryImportBatch(
        readInventoryImportItems(input),
        readInventoryImportSource(input)
      )
    } catch {
      return null
    }
  }
  if (tool === NETLIST_CANDIDATE_TOOL) {
    try {
      const args = readNetlistCandidateToolArgs(input)
      const materials = await listInventoryMaterials("", { includeArchived: true })
      return buildNetlistApprovalBatch(args, materials)
    } catch {
      return null
    }
  }
  return null
}

function targetForTool(tool: string, surface: AssistantSurface): string {
  if (tool.startsWith("inventory_") || tool === "templates_save") {
    return surface === "browser-static" ? "浏览器本地" : "DEVD"
  }
  return surface === "browser-static" ? "browser-direct" : "活动打印路径"
}

type AnyUIMessagePart = UIMessage["parts"][number]

function mapPart(
  part: AnyUIMessagePart,
  retriedToolCalls?: ReadonlyMap<string, string>
): AssistantMessagePart | null {
  if (part.type === "text") {
    return { type: "text", text: part.text }
  }
  if (part.type === "file") {
    return {
      type: "file",
      mediaType: part.mediaType,
      filename: part.filename ?? null,
      url: part.url,
    }
  }
  if (isToolUIPart(part)) {
    const tool = getToolName(part)
    if (part.state === "input-available" || part.state === "input-streaming") {
      return {
        type: "tool-call",
        id: part.toolCallId,
        name: tool,
        arguments: asObject(part.input) as never,
      }
    }
    if (part.state === "output-denied") {
      const reason = part.approval.reason?.trim()
      return {
        type: "tool-result",
        toolCallId: part.toolCallId,
        name: tool,
        isError: true,
        text: reason ? `已拒绝执行：${reason}` : "已拒绝执行",
      }
    }
    if (part.state === "output-available" || part.state === "output-error") {
      const retriedResult = retriedToolCalls?.get(part.toolCallId)
      if (part.state === "output-error" && retriedResult !== undefined) {
        return {
          type: "tool-result",
          toolCallId: part.toolCallId,
          name: tool,
          isError: false,
          text: retriedResult,
        }
      }
      return {
        type: "tool-result",
        toolCallId: part.toolCallId,
        name: tool,
        isError: part.state === "output-error",
        text:
          part.state === "output-error"
            ? String(part.errorText ?? "tool error")
            : JSON.stringify(part.output ?? null),
      }
    }
  }
  return null
}

/**
 * The assistant message an abort interrupted, or null.
 *
 * Only the tail counts: an abort that lands before this turn appended an
 * assistant message would otherwise mark the previous turn's answer aborted.
 */
function interruptedMessageId(messages: readonly UIMessage[]): string | null {
  const last = messages[messages.length - 1]
  return last?.role === "assistant" ? last.id : null
}

function mapMessage(
  message: UIMessage,
  index: number,
  running: boolean,
  abortedMessageIds: ReadonlySet<string>,
  retriedToolCalls?: ReadonlyMap<string, string>
): AssistantMessage {
  const parts = message.parts
    .map((part) => mapPart(part, retriedToolCalls))
    .filter((part): part is AssistantMessagePart => part !== null)
  const hasTextStreaming = message.parts.some(
    (part) => part.type === "text" && part.state === "streaming"
  )
  const hasToolError = message.parts.some(
    (part) =>
      isToolUIPart(part) &&
      part.state === "output-error" &&
      retriedToolCalls?.get(part.toolCallId) === undefined
  )
  return {
    id: message.id,
    role: message.role === "user" ? "user" : "assistant",
    // A tool error is a part-level fact: while the turn is still streaming the
    // model may recover in the next step, so it must not settle the message.
    // An aborted turn keeps its partial text, so the abort flag outranks the
    // parts: without it a stopped answer would be projected as complete.
    status: abortedMessageIds.has(message.id)
      ? "aborted"
      : hasToolError && !running
        ? "failed"
        : hasTextStreaming && running
          ? "streaming"
          : "complete",
    parts: parts.length > 0 ? parts : [{ type: "text", text: "" }],
    createdAt: Date.now() - (index + 1),
  }
}

function mapTurns(messages: AssistantMessage[], chatError?: unknown): AssistantTurn[] {
  const turns: AssistantTurn[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const assistant = messages[index]
    if (assistant.role !== "assistant") continue
    let userIndex = index - 1
    while (userIndex >= 0 && messages[userIndex].role !== "user") userIndex -= 1
    if (userIndex < 0) continue
    const user = messages[userIndex]
    const now = assistant.createdAt
    turns.push({
      id: `turn-${assistant.id}`,
      status:
        assistant.status === "streaming"
          ? "running"
          : assistant.status === "failed"
            ? "failed"
            : assistant.status === "aborted"
              ? "aborted"
              : "completed",
      userMessageId: user.id,
      assistantMessageIds: [assistant.id],
      job: {
        id: `job-${assistant.id}`,
        status:
          assistant.status === "streaming"
            ? "running"
            : assistant.status === "failed"
              ? "failed"
              : assistant.status === "aborted"
                ? "aborted"
                : "completed",
        // One assistant message is one model step; its parts count the tool
        // calls that step dispatched, in both the shapes a call takes: still
        // awaiting its result, or already carrying one.
        modelSteps: 1,
        toolCalls: new Set(
          assistant.parts.flatMap((part) =>
            part.type === "tool-call"
              ? [part.id]
              : part.type === "tool-result"
                ? [part.toolCallId]
                : []
          )
        ).size,
        startedAt: now,
        settledAt: assistant.status === "streaming" ? null : now,
      },
      createdAt: now,
      updatedAt: now,
    })
  }
  if (chatError) {
    const error = classifyRuntimeError(chatError)
    const lastMessage = messages[messages.length - 1]
    // A provider failure before any assistant output leaves the user message
    // last, so the turn projection would otherwise be empty and the panel
    // showed nothing at all.
    const pendingUser = lastMessage?.role === "user" ? lastMessage : null
    if (pendingUser) {
      // The provider failed before any assistant message existed, so the turn
      // has no projection of its own. Synthesize one so the panel shows the
      // failure with its retry action instead of a silent stuck composer.
      const now = pendingUser.createdAt
      turns.push({
        id: `turn-pending-${pendingUser.id}`,
        status: "failed",
        userMessageId: pendingUser.id,
        assistantMessageIds: [],
        job: {
          id: `job-pending-${pendingUser.id}`,
          status: "failed",
          modelSteps: 0,
          toolCalls: 0,
          startedAt: now,
          settledAt: now,
        },
        createdAt: now,
        updatedAt: now,
        error,
      })
    } else {
      const last = turns[turns.length - 1]
      if (last) {
        turns[turns.length - 1] = {
          ...last,
          status: "failed",
          job: last.job
            ? { ...last.job, status: "failed", settledAt: last.job.settledAt ?? last.updatedAt }
            : last.job,
          error,
        }
      }
    }
  }
  return turns
}

export class BrowserAssistantClient implements AssistantClient {
  private readonly store: BrowserAssistantStore
  private readonly surface: AssistantSurface
  private readonly tools: ToolSet
  private readonly toolRuntime: AssistantToolRuntime
  private readonly tabId: string
  private readonly pageId: string
  private readonly runtimes = new Map<string, Promise<Runtime>>()
  private readonly subscribers = new Map<string, Set<() => void>>()
  private readonly approvalPreviews = new Map<string, AssistantApproval["preview"]>()
  /** Maps a tool call to its approval so write retries can be idempotent. */
  private readonly approvalIdByToolCallId = new Map<string, string>()
  /** Last raw provider failure per conversation; cleared when a turn settles. */
  private readonly providerErrors = new Map<string, unknown>()
  /** Jobs this page already settled, so `stop()` cannot rewrite their status. */
  private readonly settledJobs = new Set<string>()
  /** Running job per conversation, so a step callback can count into it. */
  private readonly activeJobs = new Map<string, string>()
  /** Conversations with a submit in flight, claimed before the first await. */
  private readonly submitting = new Set<string>()
  /** In-flight idempotent launches, keyed by request id. */
  private readonly launches = new Map<string, Promise<AssistantLaunchResult>>()
  /** Fallback launch mapping for stores without durable launch claims. */
  private readonly launchConversations = new Map<string, string>()
  /** Set by `close()`: a snapshot started before teardown must not report. */
  private closed = false

  constructor(options: BrowserAssistantClientOptions) {
    this.store = options.store ?? createBrowserAssistantStore()
    this.surface = options.surface ?? (isServerHttpDataSurface() ? "server-http" : "browser-static")
    this.toolRuntime = options.toolRuntime
    this.tabId = options.tabId ?? readTabId()
    this.pageId = options.pageId ?? randomId()
    this.tools = createAssistantTools({
      ...options.toolRuntime,
      getApprovalId: async (toolCallId) => this.approvalIdByToolCallId.get(toolCallId),
    })
    // Retention runs on open: nothing else deletes old conversations, so the
    // database would only grow and the 30-day / 200-conversation limits would
    // never hold.
    void this.store.prune(Date.now()).catch(() => undefined)
    this.transport = createBrowserChatTransport({
      surface: this.surface,
      tools: this.tools,
      getConfig: () => this.store.getProviderConfig(),
      // The chat id is the conversation the request belongs to: reading the
      // conversation the UI happens to show would attribute a failure to a
      // different thread, or to none before the first snapshot.
      onProviderError: (error, chatId) => {
        this.providerErrors.set(chatId, error)
      },
      onUsage: (usage) => {
        // Usage is a ledger, not the turn: a quota failure here must not become
        // an unhandled rejection, and the turn's own persistence reports it.
        void this.store
          .addUsage({
            input: usage.input,
            output: usage.output,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0,
            totalTokens: usage.totalTokens,
            requests: 1,
            models: { [usage.model]: 1 },
            tools: {},
          })
          .catch(() => undefined)
        // What the turn actually did, for the task list: the counters live on
        // the job row because that projection is rebuilt from the store.
        void this.countStep(usage.chatId, usage.toolCalls).catch(() => undefined)
      },
      onToolResults: (step, chatId) => {
        for (const result of step.toolResults) {
          const tool = String(result.toolName)
          const call = step.toolCalls.find((entry) => entry.toolCallId === result.toolCallId)
          const outputType = (result.output as { type?: unknown } | null | undefined)?.type
          const failed = typeof outputType === "string" && outputType.startsWith("error")
          void this.store
            .addAudit({
              id: createId(),
              conversationId: chatId,
              toolName: tool,
              // The receipt describes what was requested; the result carries
              // its own success flag instead of being stored as an input digest.
              inputDigest: inputDigest(call?.input ?? null),
              summary: auditSummaryForTool(tool),
              status: failed ? "error" : "ok",
              surface: this.surface,
              target: targetForTool(tool, this.surface),
              revision: null,
              createdAt: Date.now(),
            })
            .catch(() => undefined)
        }
      },
    })
  }

  private readonly transport: BrowserChatTransport
  /** Approvals this page is executing, so a double click cannot run one twice. */
  private readonly confirming = new Set<string>()
  /** Serializes draft writes per approval so an older keystroke cannot win. */
  private readonly reviewDraftWrites = new Map<string, Promise<void>>()

  /** Serializes draft deletion behind any queued write so stale edits cannot win. */
  private async deleteReviewDraftSerialized(approvalId: string): Promise<void> {
    const previous = this.reviewDraftWrites.get(approvalId) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        await this.store.deleteReviewDraft(approvalId).catch(() => undefined)
      })
    this.reviewDraftWrites.set(approvalId, next)
    try {
      await next
    } finally {
      if (this.reviewDraftWrites.get(approvalId) === next) {
        this.reviewDraftWrites.delete(approvalId)
      }
    }
  }

  /**
   * Remove both copies of a review draft: the IndexedDB row and the local
   * fallback kept by the netlist review card.
   */
  private async clearReviewDraft(approvalId: string): Promise<void> {
    clearNetlistReviewDraft(approvalId)
    await this.deleteReviewDraftSerialized(approvalId)
  }

  /** Refresh the retry lease while the tool runs; stop if another page took over. */
  private startRetryHeartbeat(approvalId: string): () => void {
    const handle = globalThis.setInterval(() => {
      void this.store
        .updateApproval(approvalId, { retryingAt: Date.now() }, "retrying", {
          retryingBy: this.pageId,
        })
        .then((updated) => {
          if (!updated) globalThis.clearInterval(handle)
        })
        .catch(() => undefined)
    }, RETRY_HEARTBEAT_MS)
    return () => globalThis.clearInterval(handle)
  }

  private async ensureRuntime(conversationId: string): Promise<Runtime> {
    const existing = this.runtimes.get(conversationId)
    if (existing) return existing
    const created = (async () => {
      const conversation = await this.store.getConversation(conversationId)
      if (!conversation) {
        throw new AssistantClientError("conversation-not-found", "会话不存在。", false, 404)
      }
      const record = await this.store.loadMessageRecord(conversationId)
      const history = record.messages as UIMessage[]
      const job = { id: null as string | null }
      const chat = new Chat<UIMessage>({
        id: conversationId,
        messages: history,
        transport: this.transport,
        sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
        onFinish: ({ messages, isAbort, isError }) => {
          void this.persistFinished(conversationId, job.id, messages, isAbort, isError)
        },
        onError: (error) => {
          void this.persistError(conversationId, job.id, error)
        },
      })
      const unsubscribers = [
        chat["~registerMessagesCallback"](() => this.notify(conversationId)),
        chat["~registerStatusCallback"](() => this.notify(conversationId)),
        chat["~registerErrorCallback"](() => this.notify(conversationId)),
      ]
      return {
        conversation,
        chat,
        job,
        sequence: 0,
        unsubscribe: unsubscribers,
        abortedMessageIds: record.abortedMessageIds,
      }
    })()
    // A failed first load (blocked IndexedDB, missing conversation) must not
    // poison the conversation for the life of the page: drop the rejected
    // promise so the next call retries instead of rethrowing forever.
    created.catch(() => {
      if (this.runtimes.get(conversationId) === created) {
        this.runtimes.delete(conversationId)
      }
    })
    this.runtimes.set(conversationId, created)
    return created
  }

  private notify(conversationId: string): void {
    if (this.closed) return
    for (const subscriber of this.subscribers.get(conversationId) ?? []) {
      subscriber()
    }
  }

  /**
   * Add one step of a turn to its job row.
   *
   * The chat callbacks only know the conversation they belong to, so the job id
   * is remembered per conversation; a settled job is not counted further.
   */
  private async countStep(conversationId: string, toolCalls: number): Promise<void> {
    const jobId = this.activeJobs.get(conversationId)
    if (jobId === undefined) return
    const job = await this.store.getJob(jobId)
    if (!job || (job.status !== "running" && job.status !== "queued")) return
    await this.store.saveJob({
      ...job,
      modelSteps: (job.modelSteps ?? 0) + 1,
      toolCalls: (job.toolCalls ?? 0) + toolCalls,
    })
  }

  /**
   * Move the conversation's open job to one terminal status, once.
   *
   * Completion and an abort can race: the stream may finish while the stop
   * request is in flight. Whichever arrives first claims the job, so the
   * persisted status reflects what happened instead of who wrote last.
   */
  private async settleJob(
    conversationId: string,
    jobId: string | null,
    status: BrowserJob["status"],
    errorCode: string | null
  ): Promise<boolean> {
    if (jobId === null) {
      // Nothing here belongs to this page. Settling "the first open job" would
      // rewrite another tab's live turn and hide its real outcome.
      return false
    }
    const jobs = await this.store.listJobs(conversationId)
    // Only this page's job settles here: another tab can be running its own
    // turn for the same conversation, and "the first open job" would settle
    // that one instead of the one that just finished.
    const claimed = jobs.find(
      (job) => job.id === jobId && (job.status === "running" || job.status === "queued")
    )
    if (!claimed || this.settledJobs.has(claimed.id)) return false
    this.settledJobs.add(claimed.id)
    if (this.activeJobs.get(conversationId) === claimed.id) {
      this.activeJobs.delete(conversationId)
    }
    await this.store.saveJob({ ...claimed, status, settledAt: Date.now(), errorCode })
    const safeErrorCode =
      errorCode === null
        ? null
        : /^[a-z][a-z0-9-]{0,40}$/u.test(errorCode)
          ? errorCode
          : "unclassified"
    diagnostics.info("assistant", DIAGNOSTIC_CODES.assistantTurnSettled, {
      message: "助手回合已结束。",
      data: {
        status,
        errorCode: safeErrorCode,
        modelSteps: claimed.modelSteps ?? 0,
        toolCalls: claimed.toolCalls ?? 0,
      },
    })
    return true
  }

  private async persistFinished(
    conversationId: string,
    jobId: string | null,
    messages: UIMessage[],
    isAbort: boolean,
    isError: boolean
  ): Promise<void> {
    const budgetExceeded = isBudgetExceededError(this.providerErrors.get(conversationId))
    if (!isError && !budgetExceeded) {
      this.providerErrors.delete(conversationId)
    }
    const pending = this.runtimes.get(conversationId)
    const runtime = pending ? await pending.catch(() => null) : null
    // Carry every marker whose message is still in the transcript: a later turn
    // finishing does not make an earlier stopped answer complete.
    const present = new Set(messages.map((message) => message.id))
    const carried = (runtime?.abortedMessageIds ?? []).filter((id) => present.has(id))
    const abortedId = isAbort ? interruptedMessageId(messages) : null
    const abortedMessageIds =
      abortedId === null || carried.includes(abortedId) ? carried : [...carried, abortedId]
    try {
      await this.store.saveMessages(conversationId, messages, abortedMessageIds)
    } catch (error) {
      // The user can delete the conversation while its turn is still streaming:
      // the deletion wins and there is no row left to update.
      if ((await this.store.getConversation(conversationId)) !== null) {
        // Anything else is a real storage failure. Reporting the turn as
        // completed would tell the user the answer was kept when it was not.
        await this.settleJob(conversationId, jobId, "failed", storageErrorCode(error)).catch(
          () => {}
        )
        this.notify(conversationId)
        return
      }
    }
    // The snapshot reads the markers from the runtime, so an abort in this page
    // shows before the next reload re-reads the record.
    if (runtime) runtime.abortedMessageIds = abortedMessageIds
    await this.settleJob(
      conversationId,
      jobId,
      isAbort ? "aborted" : isError || budgetExceeded ? "failed" : "completed",
      isError ? "tool-error" : budgetExceeded ? "budget-exceeded" : isAbort ? "interrupted" : null
    )
    this.notify(conversationId)
  }

  private async persistError(
    conversationId: string,
    jobId: string | null,
    error: Error
  ): Promise<void> {
    diagnostics.errorFrom("assistant", DIAGNOSTIC_CODES.assistantError, error, {
      message: "助手生成失败。",
      data: { phase: "turn" },
    })
    await this.settleJob(
      conversationId,
      jobId,
      "failed",
      error.name === "AssistantProviderError" ? error.message : "tool-error"
    )
    this.notify(conversationId)
  }

  private async syncApprovals(conversationId: string, messages: UIMessage[]): Promise<void> {
    const existing = await this.store.listApprovals(conversationId)
    const known = new Map(existing.map((approval) => [approval.id, approval]))
    const now = Date.now()
    for (const message of messages) {
      for (const part of message.parts) {
        if (!isToolUIPart(part)) continue
        // Executed parts keep their approval, so the stored row is also updated
        // with what the tool reported back, not only with the decision.
        const approval = part.approval
        if (!approval) continue
        const approvalId = approval.id
        const previous = known.get(approvalId)
        const tool = getToolName(part)
        if (
          tool === "templates_save" &&
          part.state === "approval-requested" &&
          !this.approvalPreviews.has(approvalId)
        ) {
          try {
            const result = await this.toolRuntime.previewCandidate(asObject(part.input).package)
            const artifact = result.artifact
            let pngUrl: string | null = null
            try {
              const data = await this.toolRuntime.apiClient.readArtifactData(artifact)
              if (data.preview.kind === "url") pngUrl = data.preview.url
              if (data.preview.kind === "data-url") pngUrl = data.preview.dataUrl
            } catch {
              pngUrl = null
            }
            this.approvalPreviews.set(approvalId, {
              ...(previewForTool(tool, part.input) ?? {}),
              ...(this.surface === "server-http" ? { artifactId: artifact.id } : {}),
              width: artifact.width,
              height: artifact.height,
              pngUrl,
            })
          } catch {
            this.approvalPreviews.set(approvalId, null)
          }
        }
        const decided =
          part.state === "approval-requested"
            ? "pending"
            : approval.approved === false
              ? "cancelled"
              : "confirmed"
        // What the tool actually returned. The card may only claim success from
        // this, never from the decision that started the run.
        const output =
          part.state === "output-available"
            ? digest(part.output)
            : part.state === "output-error"
              ? part.errorText
              : null
        // A decision or an expiry is final: the stored status wins over the
        // part state, which stays "approval-requested" after an expiry. A run
        // that failed is the exception: a confirmed row must not keep reading
        // as if it succeeded.
        // A retried write is only a success once its own result was stored;
        // a claimed retry without a result is either still running in this
        // page or was interrupted, never a confirmed ok receipt.
        const retriedSucceeded =
          previous?.retried === true && previous.status === "confirmed" && previous.result !== null
        let status: BrowserApproval["status"]
        let result: string | null
        if (previous?.status === "retrying") {
          if (this.confirming.has(approvalId) || isRecentRetryClaim(previous)) {
            status = "retrying"
            result = previous.result
          } else {
            // The page that claimed the retry is gone (reload/crash); hand the
            // approval back as a retryable failure instead of leaving it stuck.
            status = "failed"
            result = RETRY_INTERRUPTED_MESSAGE
          }
        } else if (retriedSucceeded) {
          status = "confirmed"
          result = previous.result
        } else if (
          previous?.status === "confirmed" &&
          previous.result === null &&
          (previous.retried === true || part.state === "output-error")
        ) {
          status = "failed"
          result =
            previous.retried === true
              ? (output ?? RETRY_INTERRUPTED_MESSAGE)
              : (output ?? previous.result ?? null)
        } else {
          status =
            previous !== undefined && previous.status !== "pending" ? previous.status : decided
          result =
            previous?.status === "failed" && previous.result !== null
              ? previous.result
              : (output ?? previous?.result ?? null)
        }
        if (
          status === "pending" ||
          status === "retrying" ||
          (status === "confirmed" && result === null)
        ) {
          this.approvalIdByToolCallId.set(part.toolCallId, approvalId)
        } else if (this.approvalIdByToolCallId.get(part.toolCallId) === approvalId) {
          this.approvalIdByToolCallId.delete(part.toolCallId)
        }
        if (
          part.state === "output-error" &&
          previous?.status !== "failed" &&
          !retriedSucceeded &&
          previous?.status !== "retrying"
        ) {
          diagnostics.error("assistant", DIAGNOSTIC_CODES.assistantError, {
            message: "助手工具执行失败。",
            data: { phase: "tool", tool },
          })
        }
        const retainedInput =
          tool === NETLIST_CANDIDATE_TOOL &&
          typeof part.input === "object" &&
          part.input !== null &&
          !Array.isArray(part.input)
            ? (part.input as Record<string, unknown>)
            : null
        const inputMissing = retainedInput !== null && previous?.input == null
        // A stale snapshot may only hand a retrying row back to failed when
        // the claim it observed is still the stored one: a heartbeat or a new
        // owner must win over a recovery computed from older data.
        if (previous?.status === "retrying" && status === "failed") {
          const recovered = await this.store.updateApproval(
            approvalId,
            {
              status: "failed",
              result,
              retried: false,
              retryingAt: null,
              retryingBy: null,
            },
            "retrying",
            {
              retryingBy: previous.retryingBy ?? null,
              retryingAt: previous.retryingAt ?? null,
            }
          )
          if (!recovered) continue
          if (!inputMissing && previous.toolCallId === part.toolCallId) continue
        }
        const retryFieldsClean =
          status === "retrying" ||
          ((previous?.retryingBy ?? null) === null && (previous?.retryingAt ?? null) === null)
        // A settled row that has not changed is not rewritten: every snapshot
        // walks the whole transcript.
        if (
          !inputMissing &&
          previous !== undefined &&
          previous.status === status &&
          previous.result === result &&
          previous.toolCallId === part.toolCallId &&
          retryFieldsClean
        ) {
          continue
        }
        await this.store.saveApproval({
          id: approvalId,
          conversationId,
          toolCallId: part.toolCallId,
          toolName: tool,
          inputDigest: inputDigest(part.input),
          title: WRITE_TOOL_TITLES[tool] ?? tool,
          summary: summaryForTool(tool, part.input),
          surface: this.surface,
          target: targetForTool(tool, this.surface),
          status,
          createdAt: previous?.createdAt ?? now,
          expiresAt: previous?.expiresAt ?? now + APPROVAL_TTL_MS,
          // The stored result is the tool's own outcome; an approval that was
          // only confirmed has none until the run reports back.
          result,
          input: previous?.input ?? retainedInput,
          ...(retriedSucceeded ? { retried: true } : {}),
          retryingAt: status === "retrying" ? (previous?.retryingAt ?? now) : null,
          retryingBy: status === "retrying" ? (previous?.retryingBy ?? null) : null,
          batch: await batchForTool(tool, part.input),
        })
        if (
          status === "cancelled" ||
          status === "expired" ||
          (status === "confirmed" && result !== null)
        ) {
          await this.clearReviewDraft(approvalId)
        }
      }
    }
  }

  private collectApprovals(
    conversationId: string,
    stored: Awaited<ReturnType<BrowserAssistantStore["listApprovals"]>>,
    reviewDrafts: ReadonlyMap<string, unknown> = new Map()
  ) {
    const now = Date.now()
    return stored.map((approval): AssistantApproval => {
      const liveRetrying =
        approval.status === "retrying" &&
        (this.confirming.has(approval.id) || isRecentRetryClaim(approval, now))
      const expiredInterruptedRetry =
        approval.status === "confirmed" && approval.result === null && approval.retried === true
      const expired =
        approval.expiresAt <= now &&
        (approval.status === "pending" ||
          approval.status === "failed" ||
          (approval.status === "retrying" && !liveRetrying) ||
          expiredInterruptedRetry)
      // A retry claim that never produced a result is an interruption, not a
      // confirmation. This also covers rows persisted before claims used the
      // explicit "retrying" status. A recent claim may belong to another live
      // tab, so only stale claims are handed back as retryable failures.
      const retryingRecent = !expired && approval.status === "retrying" && liveRetrying
      const interruptedRetry =
        !expired && ((approval.status === "retrying" && !retryingRecent) || expiredInterruptedRetry)
      let status: AssistantApproval["status"]
      if (expired) status = "expired"
      else if (interruptedRetry) status = "failed"
      else if (retryingRecent) status = "retrying"
      else status = approval.status
      const result: AssistantApproval["result"] = interruptedRetry
        ? { status: "error", code: "interrupted", message: RETRY_INTERRUPTED_MESSAGE }
        : status === "retrying" || approval.result === null
          ? undefined
          : approval.status === "confirmed"
            ? { status: "ok", data: approval.result }
            : {
                status: "error",
                code: (approval.status === "expired" || expired
                  ? "approval-expired"
                  : "tool-error") as AssistantErrorCode,
                message: approval.result,
              }
      return {
        id: approval.id,
        conversationId,
        turnId: null,
        tool: approval.toolName,
        title: approval.title,
        summary: approval.summary,
        target: approval.target,
        inputDigest: approval.inputDigest,
        status,
        createdAt: approval.createdAt,
        expiresAt: approval.expiresAt,
        preview: this.approvalPreviews.get(approval.id) ?? null,
        batch: approval.batch ?? null,
        reviewDraft: reviewDrafts.get(approval.id) ?? null,
        // Only a confirmed write produced anything. A cancelled or expired one
        // must not read as an ok receipt.
        ...(result === undefined ? {} : { result }),
      }
    })
  }

  async getSnapshot(conversationId: string): Promise<AssistantSnapshot> {
    const runtime = await this.ensureRuntime(conversationId)
    const running = runtime.chat.status === "streaming" || runtime.chat.status === "submitted"
    const abortedMessageIds = new Set(runtime.abortedMessageIds)
    await this.syncApprovals(conversationId, runtime.chat.messages)
    const approvals = await this.store.listApprovals(conversationId)
    const retriedToolCalls = new Map(
      approvals
        .filter(
          (approval) =>
            approval.retried === true && approval.status === "confirmed" && approval.result !== null
        )
        .map((approval) => [approval.toolCallId, approval.result ?? ""] as const)
    )
    const messages = runtime.chat.messages.map((message, index) =>
      mapMessage(message, index, running, abortedMessageIds, retriedToolCalls)
    )
    const now = Date.now()
    const reviewable = approvals.filter(
      (approval) =>
        (approval.status === "pending" ||
          approval.status === "failed" ||
          (approval.status === "retrying" &&
            (approval.expiresAt > now ||
              this.confirming.has(approval.id) ||
              isRecentRetryClaim(approval, now)))) &&
        (approval.status === "retrying" || approval.expiresAt > now)
    )
    const expiredReviewable = approvals.filter(
      (approval) =>
        (approval.status === "pending" ||
          approval.status === "failed" ||
          (approval.status === "retrying" &&
            !this.confirming.has(approval.id) &&
            !isRecentRetryClaim(approval, now)) ||
          (approval.status === "confirmed" &&
            approval.result === null &&
            approval.retried === true)) &&
        approval.expiresAt <= now
    )
    // An expired approval can never be confirmed or retried, so its draft is
    // dead weight in both IndexedDB and localStorage and must not be loaded
    // back into the card.
    await Promise.all(expiredReviewable.map(async (approval) => this.clearReviewDraft(approval.id)))
    const reviewDrafts = new Map(
      await Promise.all(
        reviewable.map(
          async (approval) => [approval.id, await this.store.getReviewDraft(approval.id)] as const
        )
      )
    )
    const usage = await this.store.getUsage()
    runtime.sequence += 1
    return {
      conversationId,
      sequence: runtime.sequence,
      status: running ? "running" : "idle",
      title: runtime.conversation.title,
      turns: mapTurns(messages, this.providerErrors.get(conversationId) ?? runtime.chat.error),
      messages,
      approvals: this.collectApprovals(conversationId, approvals, reviewDrafts),
      usage: toAssistantUsage(usage),
      updatedAt: Date.now(),
    }
  }

  async markInterruptedJobs(): Promise<number> {
    const now = Date.now()
    let count = 0
    for (const conversation of await this.store.listConversations()) {
      for (const job of await this.store.listJobs(conversation.id)) {
        if (job.status !== "running" && job.status !== "queued") continue
        if (job.tabId === this.tabId && job.pageId !== this.pageId) {
          await this.store.saveJob({
            ...job,
            status: "interrupted",
            settledAt: now,
            errorCode: "interrupted",
          })
          count += 1
        }
      }
    }
    return count
  }

  subscribeSnapshot(
    conversationId: string,
    onSnapshot: (snapshot: AssistantSnapshot) => void,
    onError: (error: unknown) => void
  ): () => void {
    let active = true
    let scheduled = false
    let dirty = false
    const emit = () => {
      if (!active || this.closed) return
      // A notify that lands while a snapshot fetch is in flight would otherwise
      // be dropped, leaving the panel on a mid-stream snapshot forever, so the
      // coalesced run repeats once for every update it swallowed.
      if (scheduled) {
        dirty = true
        return
      }
      scheduled = true
      void Promise.resolve()
        .then(() => this.getSnapshot(conversationId))
        .then((snapshot) => {
          if (active && !this.closed) onSnapshot(snapshot)
        })
        .catch((error: unknown) => {
          if (active && !this.closed) onError(error)
        })
        .finally(() => {
          scheduled = false
          if (dirty) {
            dirty = false
            emit()
          }
        })
    }
    const subscribers = this.subscribers.get(conversationId) ?? new Set<() => void>()
    subscribers.add(emit)
    this.subscribers.set(conversationId, subscribers)
    void emit()
    return () => {
      active = false
      subscribers.delete(emit)
    }
  }

  async getStatus() {
    const config = await this.store.getProviderConfig()
    return {
      configured: Boolean(config?.baseUrl && config.model && config.apiKey),
      model: config?.model ?? null,
      providerHost: providerHost(config?.baseUrl ?? null),
      capabilities: {
        provider: "openai-completions" as const,
        streaming: true,
        toolCalls: true,
        vision: true,
        webSearch: false as const,
      },
      available: true,
    }
  }

  async getConfig(): Promise<AssistantConfigView> {
    const config = await this.store.getProviderConfig()
    return {
      configured: Boolean(config?.baseUrl && config.model && config.apiKey),
      baseUrl: config?.baseUrl ?? null,
      model: config?.model ?? null,
      apiKeyConfigured: Boolean(config?.apiKey),
      providerHost: providerHost(config?.baseUrl ?? null),
      maxTurnTokens: config?.maxTurnTokens ?? null,
      source: config ? "file" : "unconfigured",
    }
  }

  async saveConfig(input: AssistantConfigInput): Promise<AssistantConfigView> {
    const existing = await this.store.getProviderConfig()
    const baseUrl = input.baseUrl.trim()
    const apiKey = input.apiKey?.trim()
    const canReuseKey = existing !== null && baseUrl === existing.baseUrl
    if (existing !== null && existing.apiKey.length > 0 && !canReuseKey && !apiKey) {
      throw new AssistantClientError(
        "invalid-request",
        "baseUrl 已更改，请重新输入 API Key 后再保存。",
        false
      )
    }
    const config: BrowserProviderConfig = {
      baseUrl,
      model: input.model.trim(),
      apiKey: apiKey || (canReuseKey ? existing.apiKey : "") || "",
      maxTurnTokens: input.maxTurnTokens ?? null,
    }
    try {
      await this.store.saveProviderConfig(config)
    } catch (error) {
      throwStorageError(error)
    }
    return await this.getConfig()
  }

  async clearConfig(): Promise<void> {
    await this.store.clearProviderConfig()
  }

  async testConfig(input?: AssistantConfigInput): Promise<AssistantConfigTestResult> {
    const existing = await this.store.getProviderConfig()
    const baseUrl = input?.baseUrl.trim() || existing?.baseUrl || ""
    const apiKey = input?.apiKey?.trim()
    const canReuseKey = existing !== null && baseUrl === existing.baseUrl
    if (existing !== null && existing.apiKey.length > 0 && !canReuseKey && !apiKey) {
      return {
        ok: false,
        code: "invalid-request",
        message: "baseUrl 已更改，请重新输入 API Key 后再测试连接。",
        hint: "重新填写 API Key，或改回已保存的 baseUrl。",
      }
    }
    const config: BrowserProviderConfig = {
      baseUrl,
      model: input?.model.trim() || existing?.model || "",
      apiKey: apiKey || (canReuseKey ? existing.apiKey : "") || "",
      maxTurnTokens: input?.maxTurnTokens ?? existing?.maxTurnTokens ?? null,
    }
    const result = await testBrowserProvider(config)
    return {
      ok: result.ok,
      code: result.code === "provider-cors" ? "provider-unreachable" : result.code,
      message: result.message,
      hint: result.hint,
    }
  }

  async listModels(input?: AssistantConfigInput): Promise<string[]> {
    const existing = await this.store.getProviderConfig()
    const baseUrl = input?.baseUrl.trim() || existing?.baseUrl || ""
    const apiKeyInput = input?.apiKey?.trim()
    const canReuseKey = existing !== null && baseUrl === existing.baseUrl
    if (existing !== null && existing.apiKey.length > 0 && !canReuseKey && !apiKeyInput) {
      throw new AssistantClientError(
        "invalid-request",
        "baseUrl 已更改，请重新输入 API Key 后再读取模型列表。",
        false
      )
    }
    const apiKey = apiKeyInput || (canReuseKey ? existing.apiKey : "") || ""
    try {
      return await listBrowserModels({ baseUrl, apiKey })
    } catch (error) {
      if (error instanceof AssistantProviderError) {
        const code =
          error.code === "provider-cors" || error.code === "provider-unreachable"
            ? "service-unavailable"
            : error.code === "model-not-found"
              ? "invalid-response"
              : error.code
        throw new AssistantClientError(code, error.message, false)
      }
      throw error
    }
  }

  async listConversations(): Promise<AssistantConversationMeta[]> {
    return (await this.store.listConversations()).map(toConversationMeta)
  }

  async createConversation(input: {
    context: AssistantConversationMeta["context"]
  }): Promise<AssistantConversationMeta> {
    const id = createId()
    let conversation: BrowserConversation
    try {
      conversation = await this.store.createConversation({ id, context: input.context })
    } catch (error) {
      throwStorageError(error)
    }
    return toConversationMeta(conversation)
  }

  async launchConversation(input: AssistantLaunchInput): Promise<AssistantLaunchResult> {
    const inFlight = this.launches.get(input.requestId)
    if (inFlight) {
      return await inFlight
    }
    const launch = this.launchConversationOnce(input).finally(() => {
      if (this.launches.get(input.requestId) === launch) {
        this.launches.delete(input.requestId)
      }
    })
    this.launches.set(input.requestId, launch)
    return await launch
  }

  private async launchConversationOnce(
    input: AssistantLaunchInput
  ): Promise<AssistantLaunchResult> {
    let conversation: BrowserConversation
    if (this.store.claimLaunchConversation) {
      try {
        const claim = await this.store.claimLaunchConversation({
          requestId: input.requestId,
          conversationId: createId(),
          context: input.context,
        })
        conversation = claim.conversation
      } catch (error) {
        throwStorageError(error)
      }
    } else {
      const mappedId = this.launchConversations.get(input.requestId)
      let mapped: BrowserConversation | null = null
      if (mappedId) {
        try {
          mapped = await this.store.getConversation(mappedId)
        } catch (error) {
          throwStorageError(error)
        }
      }
      if (mapped) {
        conversation = mapped
      } else {
        const id = createId()
        try {
          conversation = await this.store.createConversation({ id, context: input.context })
        } catch (error) {
          throwStorageError(error)
        }
        this.launchConversations.set(input.requestId, conversation.id)
      }
    }
    const submission = await this.submitMessage(
      conversation.id,
      {
        requestId: input.requestId,
        content: input.content,
        attachments: input.attachments,
      },
      { idempotent: true }
    )
    return { conversation: toConversationMeta(conversation), submission }
  }

  async deleteConversation(conversationId: string): Promise<void> {
    const approvals = await this.store.listApprovals(conversationId)
    const runtime = this.runtimes.get(conversationId)
    if (runtime) {
      const resolved = await runtime
      for (const unsubscribe of resolved.unsubscribe) unsubscribe()
      await resolved.chat.dispose()
      this.runtimes.delete(conversationId)
    }
    await this.store.deleteConversation(conversationId)
    for (const [requestId, mappedId] of this.launchConversations) {
      if (mappedId === conversationId) this.launchConversations.delete(requestId)
    }
    for (const approval of approvals) {
      this.approvalPreviews.delete(approval.id)
      await this.clearReviewDraft(approval.id)
    }
    const removedApprovalIds = new Set(approvals.map((approval) => approval.id))
    for (const [toolCallId, approvalId] of this.approvalIdByToolCallId) {
      if (removedApprovalIds.has(approvalId)) this.approvalIdByToolCallId.delete(toolCallId)
    }
  }

  async clearConversations(): Promise<{ deleted: number }> {
    for (const [conversationId] of this.runtimes) {
      const runtime = this.runtimes.get(conversationId)
      if (runtime) {
        const resolved = await runtime
        for (const unsubscribe of resolved.unsubscribe) unsubscribe()
        await resolved.chat.dispose()
      }
    }
    this.runtimes.clear()
    this.approvalPreviews.clear()
    this.approvalIdByToolCallId.clear()
    this.launchConversations.clear()
    await Promise.allSettled([...this.reviewDraftWrites.values()])
    clearAllNetlistReviewDrafts()
    return { deleted: await this.store.clearConversations() }
  }

  async submitMessage(
    conversationId: string,
    input: AssistantSubmitInput,
    options?: AssistantSubmitOptions
  ): Promise<AssistantSubmission> {
    // Claim synchronously: two clicks both read the store before either job is
    // written, and a turn already streaming here owns the conversation's job.
    if (this.submitting.has(conversationId) || this.activeJobs.has(conversationId)) {
      return {
        conversationId,
        submissionId: `browser-submission-${input.requestId}`,
        requestId: input.requestId,
      }
    }
    this.submitting.add(conversationId)
    try {
      return await this.submitClaimed(conversationId, input, options)
    } finally {
      this.submitting.delete(conversationId)
    }
  }

  /** The turn itself; `submitMessage` owns the per-conversation claim. */
  private async submitClaimed(
    conversationId: string,
    input: AssistantSubmitInput,
    options?: AssistantSubmitOptions
  ): Promise<AssistantSubmission> {
    const runtime = await this.ensureRuntime(conversationId)
    const jobs = await this.store.listJobs(conversationId)
    if (options?.idempotent) {
      const existing = jobs.find(
        (job) => job.requestId === input.requestId && !isRetryableSettledJobStatus(job.status)
      )
      if (existing) {
        return {
          conversationId,
          submissionId: `browser-submission-${input.requestId}`,
          requestId: input.requestId,
        }
      }
    }
    // A retry after a failure keeps the request id so the UI cannot double-send
    // one turn; a job that already settled must not block the new attempt.
    const inFlight = jobs.some(
      (job) =>
        job.requestId === input.requestId && (job.status === "queued" || job.status === "running")
    )
    if (inFlight) {
      return {
        conversationId,
        submissionId: `browser-submission-${input.requestId}`,
        requestId: input.requestId,
      }
    }
    const attachments = input.attachments ?? []
    // Composing throws on an oversized attachment set: that is the user's own
    // error and must not be reported as a service failure, nor leave a job row
    // claiming a turn that never started.
    const body = composeMessageText(input.content, attachments)
    let job: BrowserJob = {
      // A fresh row per attempt: the request id dedupes the turn, but reusing it
      // as the row id made a retry inherit the first attempt's settlement and
      // never settle at all.
      id: createId(),
      conversationId,
      requestId: input.requestId,
      tabId: this.tabId,
      pageId: this.pageId,
      status: "running",
      startedAt: Date.now(),
      settledAt: null,
      errorCode: null,
    }
    // A new turn starts from a clean slate: the previous provider failure
    // must not be projected onto the message that is now being generated.
    this.providerErrors.delete(conversationId)
    if (options?.idempotent && this.store.claimJob) {
      try {
        const claim = await this.store.claimJob(job)
        if (!claim.claimed) {
          return {
            conversationId,
            submissionId: `browser-submission-${input.requestId}`,
            requestId: input.requestId,
          }
        }
        job = claim.job
      } catch (error) {
        throwStorageError(error)
      }
    } else {
      try {
        await this.store.saveJob(job)
      } catch (error) {
        throwStorageError(error)
      }
    }
    runtime.job.id = job.id
    this.activeJobs.set(conversationId, job.id)
    diagnostics.info("assistant", DIAGNOSTIC_CODES.assistantTurnStarted, {
      message: "助手回合已开始。",
      data: {
        surface: this.surface,
        attachments: attachments.length,
      },
    })
    const files = attachments.flatMap((attachment) =>
      attachment.kind === "image" && attachment.dataUrl
        ? [
            {
              type: "file" as const,
              mediaType: attachment.mediaType,
              filename: attachment.name,
              url: attachment.dataUrl,
            },
          ]
        : []
    )
    try {
      await runtime.chat.sendMessage({
        text: body,
        files: files.length > 0 ? files : undefined,
      })
    } catch (error) {
      await this.store.saveJob({ ...job, status: "failed", settledAt: Date.now() })
      this.settledJobs.add(job.id)
      if (this.activeJobs.get(conversationId) === job.id) {
        this.activeJobs.delete(conversationId)
      }
      throw new AssistantClientError(
        "service-unavailable",
        error instanceof Error ? error.message : "生成失败。",
        true
      )
    }
    return {
      conversationId,
      submissionId: `browser-submission-${input.requestId}`,
      requestId: input.requestId,
    }
  }

  async stop(conversationId: string): Promise<AssistantAbortResult> {
    const runtime = await this.ensureRuntime(conversationId)
    await runtime.chat.stop()
    // The stream may have finished while the abort was in flight; unclaimed
    // jobs are settled here, already-settled ones keep their outcome.
    const settled = await this.settleJob(conversationId, runtime.job.id, "aborted", "interrupted")
    return { conversationId, aborted: settled }
  }

  async confirmApproval(
    conversationId: string,
    approvalId: string,
    decision: AssistantApprovalDecision,
    verdicts: readonly AssistantApprovalItemVerdict[] = []
  ): Promise<AssistantApproval> {
    const runtime = await this.ensureRuntime(conversationId)
    const approval = await this.store.getApproval(approvalId)
    if (!approval) {
      throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
    }
    // A card left over from another conversation must not inject a response
    // into this one, nor write its audit row here.
    if (approval.conversationId !== conversationId) {
      throw new AssistantClientError("invalid-request", "审批不属于当前会话。", false, 409)
    }
    if (approval.status !== "pending") {
      return this.collectApprovals(conversationId, [approval])[0]
    }
    // The UI shows an expired approval as expired, so the API must refuse it:
    // a write or print whose window closed must not run on a late click.
    if (approval.expiresAt <= Date.now()) {
      const expired = await this.store.updateApproval(
        approvalId,
        { status: "expired", retryingAt: null, retryingBy: null },
        "pending"
      )
      if (!expired) {
        const current = await this.store.getApproval(approvalId)
        if (!current) {
          throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
        }
        // Another page already claimed it: report that outcome instead of
        // overwriting a concurrent confirmation with "expired".
        if (current.status !== "pending") {
          return this.collectApprovals(conversationId, [current])[0]
        }
      }
      await this.clearReviewDraft(approvalId)
      this.notify(conversationId)
      throw new AssistantClientError(
        "approval-expired",
        "审批已过期，请让助手重新发起。",
        false,
        410
      )
    }
    // Claim the approval before the first await: two clicks both read "pending"
    // and would otherwise send two responses and write two audit rows.
    if (this.confirming.has(approvalId)) {
      throw new AssistantClientError("invalid-request", "该审批正在处理中。", false, 409)
    }
    this.confirming.add(approvalId)
    try {
      const approved = decision === "confirm"
      // Claim the row in the store before anything can resume it: the set above
      // only sees this page, while another page shows the same pending approval.
      const next = await this.store.updateApproval(
        approvalId,
        {
          status: approved ? "confirmed" : "cancelled",
          // The result is the tool's own output; recording the decision here made
          // a failed run read as a success receipt.
          result: null,
          retryingAt: null,
          retryingBy: null,
        },
        "pending"
      )
      if (!next) {
        const current = await this.store.getApproval(approvalId)
        if (!current) {
          throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
        }
        // Another page claimed it first: report its outcome instead of running
        // the write a second time.
        return this.collectApprovals(conversationId, [current])[0]
      }
      if (!approved) {
        await this.clearReviewDraft(approvalId)
      }
      diagnostics.info("assistant", DIAGNOSTIC_CODES.assistantApproval, {
        message: approved ? "助手审批已确认。" : "助手审批已取消。",
        data: {
          tool: approval.toolName,
          decision: approved ? "confirm" : "cancel",
          status: next.status,
          batch: approval.batch !== null,
        },
      })
      const reason =
        approved && verdicts.length > 0 ? describeVerdicts(approval.batch, verdicts) : null
      if (approved && verdicts.length > 0) {
        // The stream resumes with the original tool input, so the per-row verdicts
        // reach the tool through this registry instead of the arguments.
        setApprovalVerdicts(approval.toolCallId, verdicts)
      }
      // Resuming the tool (whether approved or denied) is a turn of its own:
      // its job row must exist before the response can restart the stream, or a
      // fast completion would settle the id the runtime still held and leave
      // this run unclaimed forever. A step can pause on several approvals and
      // the model resumes once, after the last response, so every response after
      // the first shares the row the first one opened; a row per confirmation
      // would leave all but the last one running for good.
      const resumed: BrowserJob | null = !this.activeJobs.has(conversationId)
        ? {
            id: createId(),
            conversationId,
            requestId: createId(),
            tabId: this.tabId,
            pageId: this.pageId,
            status: "running",
            startedAt: Date.now(),
            settledAt: null,
            errorCode: null,
          }
        : null
      if (resumed) {
        await this.store.saveJob(resumed)
        runtime.job.id = resumed.id
        this.activeJobs.set(conversationId, resumed.id)
      }
      try {
        await runtime.chat.addToolApprovalResponse({
          id: approvalId,
          approved,
          ...(reason === null ? {} : { reason }),
        })
      } catch (error) {
        // The response never reached the stream, so nothing ran: settle this
        // attempt's job and hand the approval back for the user to retry.
        const openJobId = this.activeJobs.get(conversationId) ?? null
        if (openJobId) {
          await this.settleJob(conversationId, openJobId, "failed", "tool-error").catch(() => {})
        }
        await this.store
          .updateApproval(
            approvalId,
            { status: "pending", result: null, retryingAt: null, retryingBy: null },
            next.status
          )
          .catch(() => undefined)
        throw new AssistantClientError(
          "service-unavailable",
          error instanceof Error ? error.message : "审批响应未送达。",
          true
        )
      }
      if (!approved) {
        // An approved run is audited when the tool reports back; recording "ok"
        // here would claim a success that had not happened yet.
        await this.store.addAudit({
          id: createId(),
          conversationId,
          toolName: approval.toolName,
          inputDigest: approval.inputDigest,
          summary: auditSummaryForTool(approval.toolName),
          status: "denied",
          surface: this.surface,
          target: approval.target,
          revision: null,
          createdAt: Date.now(),
        })
      }
      return this.collectApprovals(conversationId, [next])[0]
    } finally {
      this.confirming.delete(approvalId)
    }
  }

  /**
   * Re-run a failed netlist review with the user's retained edits.
   *
   * The original AI SDK tool part is already in `output-error`, so the SDK
   * cannot accept another approval response for it. This explicit retry runs
   * the same tool implementation once with a fresh tool-call id and a fresh
   * single-use verdict set; it never runs automatically and is guarded by the
   * same in-page claim as a normal confirmation.
   */
  async retryApproval(
    conversationId: string,
    approvalId: string,
    verdicts: readonly AssistantApprovalItemVerdict[] = []
  ): Promise<AssistantApproval> {
    let approval = await this.store.getApproval(approvalId)
    if (!approval) {
      throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
    }
    if (approval.conversationId !== conversationId) {
      throw new AssistantClientError("invalid-request", "审批不属于当前会话。", false, 409)
    }
    if (approval.status === "retrying") {
      if (this.confirming.has(approvalId) || isRecentRetryClaim(approval)) {
        throw new AssistantClientError("invalid-request", "该审批正在重试中。", false, 409)
      }
      // A claim left by a page that never settled (reload/crash) is an
      // interruption; hand it back as a retryable failure instead of stuck.
      const recovered = await this.store.updateApproval(
        approvalId,
        {
          status: "failed",
          result: RETRY_INTERRUPTED_MESSAGE,
          retried: false,
          retryingAt: null,
          retryingBy: null,
        },
        "retrying",
        {
          retryingBy: approval.retryingBy ?? null,
          retryingAt: approval.retryingAt ?? null,
        }
      )
      if (!recovered) {
        const current = await this.store.getApproval(approvalId)
        if (!current) {
          throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
        }
        if (current.status === "retrying") {
          throw new AssistantClientError("invalid-request", "该审批正在重试中。", false, 409)
        }
        approval = current
      } else {
        approval = recovered
      }
    }
    // Rows written before the explicit retrying status recorded the claim as
    // confirmed with no result; recover them as a retryable failure.
    if (approval.status === "confirmed" && approval.result === null && approval.retried === true) {
      const recovered = await this.store.updateApproval(
        approvalId,
        {
          status: "failed",
          result: RETRY_INTERRUPTED_MESSAGE,
          retried: false,
          retryingAt: null,
          retryingBy: null,
        },
        "confirmed"
      )
      if (!recovered) {
        const current = await this.store.getApproval(approvalId)
        if (!current) {
          throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
        }
        return this.collectApprovals(conversationId, [current])[0]
      }
      approval = recovered
    }
    if (approval.status !== "failed") {
      return this.collectApprovals(conversationId, [approval])[0]
    }
    if (approval.expiresAt <= Date.now()) {
      const expired = await this.store.updateApproval(
        approvalId,
        { status: "expired", retryingAt: null, retryingBy: null },
        "failed"
      )
      if (!expired) {
        const current = await this.store.getApproval(approvalId)
        if (!current) {
          throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
        }
        if (current.status !== "failed") {
          return this.collectApprovals(conversationId, [current])[0]
        }
      }
      await this.clearReviewDraft(approvalId)
      this.notify(conversationId)
      throw new AssistantClientError(
        "approval-expired",
        "审批已过期，请让助手重新发起。",
        false,
        410
      )
    }
    if (
      approval.toolName !== NETLIST_CANDIDATE_TOOL ||
      approval.batch?.kind !== "netlist-candidates" ||
      approval.input == null
    ) {
      throw new AssistantClientError(
        "invalid-request",
        "该审批不支持直接重试，请让助手重新生成候选。",
        false,
        409
      )
    }
    if (this.confirming.has(approvalId)) {
      throw new AssistantClientError("invalid-request", "该审批正在处理中。", false, 409)
    }
    this.confirming.add(approvalId)
    const retryCallId = createId()
    let stopHeartbeat: (() => void) | null = null
    try {
      const execute = this.tools[approval.toolName]?.execute as
        | ((input: unknown, options: { toolCallId: string }) => Promise<unknown>)
        | undefined
      if (!execute) {
        throw new AssistantClientError(
          "invalid-request",
          "该审批对应的工具不可用，请让助手重新生成候选。",
          false,
          409
        )
      }
      const claimed = await this.store.updateApproval(
        approvalId,
        {
          status: "retrying",
          result: null,
          retried: false,
          retryingAt: Date.now(),
          retryingBy: this.pageId,
        },
        "failed"
      )
      if (!claimed) {
        const current = await this.store.getApproval(approvalId)
        if (!current) {
          throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
        }
        return this.collectApprovals(conversationId, [current])[0]
      }
      stopHeartbeat = this.startRetryHeartbeat(approvalId)
      setApprovalVerdicts(retryCallId, verdicts)
      this.approvalIdByToolCallId.set(retryCallId, approvalId)
      let output: unknown
      try {
        output = await execute(approval.input, { toolCallId: retryCallId })
      } catch (error) {
        const message = error instanceof Error ? error.message : "重试失败。"
        // A lost claim belongs to a newer retry; leave its outcome untouched.
        await this.store.updateApproval(
          approvalId,
          {
            status: "failed",
            result: message,
            retried: false,
            retryingAt: null,
            retryingBy: null,
          },
          "retrying",
          { retryingBy: this.pageId }
        )
        await this.store.addAudit({
          id: createId(),
          conversationId,
          toolName: approval.toolName,
          inputDigest: approval.inputDigest,
          summary: auditSummaryForTool(approval.toolName),
          status: "error",
          surface: this.surface,
          target: approval.target,
          revision: null,
          createdAt: Date.now(),
        })
        this.notify(conversationId)
        throw new AssistantClientError("tool-error", message, false)
      } finally {
        this.approvalIdByToolCallId.delete(retryCallId)
      }
      try {
        const settled = await this.store.updateApproval(
          approvalId,
          {
            status: "confirmed",
            result: digest(output),
            retried: true,
            retryingAt: null,
            retryingBy: null,
          },
          "retrying",
          { retryingBy: this.pageId }
        )
        // A lost claim belongs to a newer retry; never overwrite it or clear
        // the draft that newer attempt may still need.
        if (settled) await this.clearReviewDraft(approvalId)
        await this.store.addAudit({
          id: createId(),
          conversationId,
          toolName: approval.toolName,
          inputDigest: approval.inputDigest,
          summary: auditSummaryForTool(approval.toolName),
          status: "ok",
          surface: this.surface,
          target: approval.target,
          revision: null,
          createdAt: Date.now(),
        })
      } catch (error) {
        // The tool already committed its write. Never mark the approval failed
        // here, or a later retry would execute the write a second time.
        this.notify(conversationId)
        throw error instanceof AssistantClientError
          ? error
          : new AssistantClientError(
              "storage-error",
              error instanceof Error ? error.message : "保存审批结果失败。",
              false
            )
      }
      this.notify(conversationId)
      const current = await this.store.getApproval(approvalId)
      return this.collectApprovals(conversationId, [current ?? approval])[0]
    } finally {
      stopHeartbeat?.()
      this.confirming.delete(approvalId)
    }
  }

  async saveReviewDraft(conversationId: string, approvalId: string, draft: unknown): Promise<void> {
    const previous = this.reviewDraftWrites.get(approvalId) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const approval = await this.store.getApproval(approvalId)
        if (!approval || approval.conversationId !== conversationId) return
        if (
          approval.status !== "pending" &&
          approval.status !== "failed" &&
          approval.status !== "retrying"
        ) {
          return
        }
        const liveRetrying =
          approval.status === "retrying" &&
          (this.confirming.has(approvalId) || isRecentRetryClaim(approval))
        if (approval.expiresAt <= Date.now() && !liveRetrying) return
        await this.store.saveReviewDraft(approvalId, draft)
      })
    this.reviewDraftWrites.set(approvalId, next)
    try {
      await next
    } finally {
      if (this.reviewDraftWrites.get(approvalId) === next) {
        this.reviewDraftWrites.delete(approvalId)
      }
    }
  }

  async getUsage(): Promise<AssistantUsage> {
    return toAssistantUsage(await this.store.getUsage())
  }

  async getTasks(): Promise<AssistantTaskSummary[]> {
    const conversations = await this.store.listConversations()
    const tasks: AssistantTaskSummary[] = []
    for (const conversation of conversations) {
      for (const job of await this.store.listJobs(conversation.id)) {
        tasks.push({
          conversationId: conversation.id,
          conversationTitle: conversation.title,
          turnId: job.id,
          status:
            job.status === "running"
              ? "running"
              : job.status === "queued"
                ? "queued"
                : job.status === "aborted"
                  ? "aborted"
                  : job.status === "failed" || job.status === "interrupted"
                    ? "failed"
                    : "completed",
          createdAt: job.startedAt,
          updatedAt: job.settledAt ?? job.startedAt,
          modelSteps: job.modelSteps ?? 0,
          toolCalls: job.toolCalls ?? 0,
        })
      }
    }
    return tasks.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async getAudit(): Promise<AssistantAuditEntry[]> {
    return (await this.store.listAudit()).map((entry) => ({
      id: entry.id,
      at: new Date(entry.createdAt).toISOString(),
      conversationId: entry.conversationId,
      tool: entry.toolName,
      status: (entry.status === "ok"
        ? "ok"
        : entry.status === "denied"
          ? "denied"
          : "error") as AssistantAuditStatus,
      argumentsDigest: entry.inputDigest,
      argumentsSummary: entry.summary ?? auditSummaryForTool(entry.toolName),
      revision: entry.revision ?? undefined,
    }))
  }

  close(): void {
    this.closed = true
    this.subscribers.clear()
    for (const runtime of this.runtimes.values()) {
      void runtime.then(async (resolved) => {
        for (const unsubscribe of resolved.unsubscribe) unsubscribe()
        await resolved.chat.dispose()
      })
    }
    this.runtimes.clear()
    this.approvalIdByToolCallId.clear()
    this.store.close()
  }
}
