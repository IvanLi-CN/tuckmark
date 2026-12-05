import type {
  AssistantAbortResult,
  AssistantApproval,
  AssistantAuditEntry,
  AssistantAuditStatus,
  AssistantCapabilityStatus,
  AssistantConfigSource,
  AssistantConfigStatus,
  AssistantConfigTestCode,
  AssistantConfigTestResult,
  AssistantConfigView,
  AssistantConversationContext,
  AssistantConversationMeta,
  AssistantErrorCode,
  AssistantMessage,
  AssistantSnapshot,
  AssistantSubmission,
  AssistantTaskSummary,
  AssistantTurn,
  AssistantTurnStatus,
  AssistantUsage,
  AssistantUsageBucket,
} from "@tuckmark/assistant"

import type { AppContext } from "./types.js"

export type {
  AssistantAuditEntry,
  AssistantConfigSource,
  AssistantConfigView,
} from "@tuckmark/assistant"

export type AssistantProviderCapabilities = AssistantCapabilityStatus
export type AssistantStatus = AssistantConfigStatus
export type AssistantConnectionTestCode = AssistantConfigTestCode
export type AssistantConnectionTest = AssistantConfigTestResult

export type AssistantConfigInput = {
  baseUrl: string
  model: string
  /** Omit or leave empty to keep the stored key. */
  apiKey?: string
  /** `null` clears the configured per-turn token cap. */
  maxTurnTokens?: number | null
}

export type AssistantSubmitInput = {
  requestId: string
  content: string
}

export type AssistantApprovalDecision = "confirm" | "cancel"

/**
 * Everything the panel and the `/system` card need from the local service.
 * Keeping it an interface lets demo, stories and tests swap the transport.
 */
export interface AssistantClient {
  getStatus(): Promise<AssistantStatus>
  getConfig(): Promise<AssistantConfigView>
  saveConfig(input: AssistantConfigInput): Promise<AssistantConfigView>
  testConfig(input?: AssistantConfigInput): Promise<AssistantConnectionTest>
  listConversations(): Promise<AssistantConversationMeta[]>
  createConversation(input: {
    context: AssistantConversationContext
  }): Promise<AssistantConversationMeta>
  deleteConversation(conversationId: string): Promise<void>
  /** Delete every conversation directory; usage and audit are retained. */
  clearConversations(): Promise<{ deleted: number }>
  getSnapshot(conversationId: string): Promise<AssistantSnapshot>
  submitMessage(conversationId: string, input: AssistantSubmitInput): Promise<AssistantSubmission>
  stop(conversationId: string): Promise<AssistantAbortResult>
  confirmApproval(
    conversationId: string,
    approvalId: string,
    decision: AssistantApprovalDecision
  ): Promise<AssistantApproval>
  getUsage(): Promise<AssistantUsage>
  getTasks(): Promise<AssistantTaskSummary[]>
  getAudit(): Promise<AssistantAuditEntry[]>
  /** Optional push-based snapshot update; falls back to polling when absent. */
  subscribeSnapshot?(
    conversationId: string,
    onSnapshot: (snapshot: AssistantSnapshot) => void,
    onError: (error: unknown) => void
  ): () => void
}

export type AssistantClientErrorCode =
  | AssistantErrorCode
  | "service-unavailable"
  | "invalid-response"
  | "assistant-unavailable"

export class AssistantClientError extends Error {
  readonly code: AssistantClientErrorCode
  readonly retryable: boolean
  readonly httpStatus: number | undefined

  constructor(
    code: AssistantClientErrorCode,
    message: string,
    retryable: boolean,
    httpStatus?: number
  ) {
    super(message)
    this.name = "AssistantClientError"
    this.code = code
    this.retryable = retryable
    this.httpStatus = httpStatus
  }
}

export function isAssistantClientError(error: unknown): error is AssistantClientError {
  return error instanceof AssistantClientError
}

type JsonObject = Record<string, unknown>

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function normalizeCapabilities(value: unknown): AssistantProviderCapabilities | null {
  if (!isJsonObject(value)) {
    return null
  }
  return {
    provider: "openai-completions",
    streaming: value.streaming === true,
    toolCalls: value.toolCalls === true,
    vision: value.vision === true,
    webSearch: false,
  }
}

export function normalizeAssistantStatus(value: unknown): AssistantStatus {
  const payload = isJsonObject(value) ? value : {}
  return {
    configured: payload.configured === true,
    model: asString(payload.model),
    providerHost: asString(payload.providerHost),
    capabilities: normalizeCapabilities(payload.capabilities),
    ...(payload.available === true ? { available: true } : {}),
  }
}

export function normalizeAssistantConfigView(value: unknown): AssistantConfigView {
  const payload = isJsonObject(value) ? value : {}
  const source = asString(payload.source)
  const allowedSources: readonly AssistantConfigSource[] = [
    "environment",
    "file",
    "mixed",
    "unconfigured",
  ]
  return {
    configured: payload.configured === true,
    baseUrl: asString(payload.baseUrl),
    model: asString(payload.model),
    apiKeyConfigured: payload.apiKeyConfigured === true,
    providerHost: asString(payload.providerHost),
    maxTurnTokens:
      typeof payload.maxTurnTokens === "number" && Number.isInteger(payload.maxTurnTokens)
        ? payload.maxTurnTokens
        : null,
    source: allowedSources.includes(source as AssistantConfigSource)
      ? (source as AssistantConfigSource)
      : "unconfigured",
  }
}

export function normalizeAssistantConnectionTest(value: unknown): AssistantConnectionTest {
  const payload = isJsonObject(value) ? value : {}
  const rawCode = asString(payload.code)
  const allowedCodes: readonly AssistantConnectionTestCode[] = [
    "ok",
    "provider-unconfigured",
    "provider-auth",
    "provider-unreachable",
    "model-not-found",
    "provider-rate-limit",
    "provider-timeout",
    "provider-invalid-response",
    "invalid-request",
  ]
  const code = allowedCodes.includes(rawCode as AssistantConnectionTestCode)
    ? (rawCode as AssistantConnectionTestCode)
    : "provider-invalid-response"
  return {
    ok: payload.ok === true,
    code,
    message: asString(payload.message) ?? "连接测试未返回说明。",
    hint: asString(payload.hint) ?? "",
  }
}

const EMPTY_USAGE: AssistantUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  totalTokens: 0,
  cost: 0,
  requests: 0,
  models: {},
  tools: {},
}

function normalizeUsageBucket(value: unknown) {
  const payload = isJsonObject(value) ? value : {}
  return {
    input: asNumber(payload.input),
    output: asNumber(payload.output),
    cacheRead: asNumber(payload.cacheRead),
    cacheWrite: asNumber(payload.cacheWrite),
    reasoning: asNumber(payload.reasoning),
    totalTokens: asNumber(payload.totalTokens),
    cost: asNumber(payload.cost),
  }
}

function normalizeUsageMap(value: unknown): AssistantUsage["models"] {
  if (!isJsonObject(value)) {
    return {}
  }
  const entries: Record<string, AssistantUsageBucket> = {}
  for (const [key, bucket] of Object.entries(value)) {
    entries[key] = normalizeUsageBucket(bucket)
  }
  return entries
}

export function normalizeAssistantUsage(value: unknown): AssistantUsage {
  const payload = isJsonObject(value) ? value : {}
  return {
    ...EMPTY_USAGE,
    ...normalizeUsageBucket(payload),
    requests: asNumber(payload.requests),
    models: normalizeUsageMap(payload.models),
    tools: normalizeUsageMap(payload.tools),
  }
}

function normalizeAuditEntry(value: unknown): AssistantAuditEntry | null {
  if (
    !isJsonObject(value) ||
    typeof value.id !== "string" ||
    typeof value.tool !== "string" ||
    typeof value.at !== "string"
  ) {
    return null
  }
  const status: AssistantAuditStatus =
    value.status === "error"
      ? "error"
      : value.status === "approval_required"
        ? "approval_required"
        : "ok"
  const code = asString(value.code)
  const conversationId = asString(value.conversationId)
  return {
    id: value.id,
    at: value.at,
    ...(conversationId === null ? {} : { conversationId }),
    tool: value.tool,
    status,
    argumentsDigest: asString(value.argumentsDigest) ?? "",
    argumentsSummary: asString(value.argumentsSummary) ?? "",
    ...(code ? { code: code as AssistantErrorCode } : {}),
    ...(typeof value.revision === "number" ? { revision: value.revision } : {}),
    ...(typeof value.approvalId === "string" ? { approvalId: value.approvalId } : {}),
  }
}

function normalizeConversation(value: unknown): AssistantConversationMeta | null {
  if (!isJsonObject(value) || typeof value.id !== "string") {
    return null
  }
  const context = isJsonObject(value.context) ? value.context : {}
  const status = value.status === "deleted" ? "deleted" : "active"
  return {
    schema: "tuckmark.assistant-conversation.v1",
    id: value.id,
    title: asString(value.title),
    createdAt: asString(value.createdAt) ?? "",
    updatedAt: asString(value.updatedAt) ?? "",
    status,
    context: {
      route: asString(context.route) ?? "/",
      templateId: asString(context.templateId),
      includeDraft: context.includeDraft === true,
    },
  }
}

const TURN_STATUSES: readonly AssistantTurnStatus[] = [
  "queued",
  "running",
  "completed",
  "failed",
  "aborted",
]

function normalizeTask(value: unknown): AssistantTaskSummary | null {
  if (
    !isJsonObject(value) ||
    typeof value.conversationId !== "string" ||
    typeof value.turnId !== "string"
  ) {
    return null
  }
  const rawStatus = asString(value.status)
  const status = TURN_STATUSES.includes(rawStatus as AssistantTurnStatus)
    ? (rawStatus as AssistantTurnStatus)
    : "completed"
  const rawError = isJsonObject(value.error) ? value.error : null
  const errorCode = rawError === null ? null : asString(rawError.code)
  return {
    conversationId: value.conversationId,
    conversationTitle: asString(value.conversationTitle),
    turnId: value.turnId,
    status,
    createdAt: asNumber(value.createdAt),
    updatedAt: asNumber(value.updatedAt),
    modelSteps: asNumber(value.modelSteps),
    toolCalls: asNumber(value.toolCalls),
    ...(rawError !== null && errorCode !== null
      ? {
          error: {
            code: errorCode as AssistantErrorCode,
            message: asString(rawError.message) ?? "",
            retryable: rawError.retryable === true,
          },
        }
      : {}),
  }
}

type RequestOptions = {
  method?: string
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
}

function readErrorPayload(payload: unknown): {
  code: AssistantClientErrorCode
  message: string
  retryable: boolean
} {
  const body = isJsonObject(payload) ? payload : {}
  const rawCode = asString(body.code)
  return {
    code: rawCode ? (rawCode as AssistantErrorCode) : "invalid-response",
    message: asString(body.message) ?? "本地助手服务返回了无法识别的错误。",
    retryable: body.retryable === true,
  }
}

export class HttpAssistantClient implements AssistantClient {
  readonly #basePath: string

  constructor(context: Pick<AppContext, "apiBasePath">) {
    const apiBasePath = context.apiBasePath.replace(/\/+$/u, "")
    this.#basePath = `${apiBasePath}/assistant`
  }

  async #request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { ...options.headers }
    let body: string | undefined
    if (options.body !== undefined) {
      headers["content-type"] = "application/json"
      body = JSON.stringify(options.body)
    }

    let response: Response
    try {
      response = await fetch(`${this.#basePath}${path}`, {
        method: options.method ?? "GET",
        headers,
        body,
        signal: options.signal,
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw error
      }
      throw new AssistantClientError(
        "service-unavailable",
        "无法连接本地助手服务。请确认 Tuckmark 本地服务正在运行。",
        true
      )
    }

    const text = await response.text()
    let payload: unknown
    if (text) {
      try {
        payload = JSON.parse(text)
      } catch {
        throw new AssistantClientError(
          "invalid-response",
          "本地助手服务返回了非 JSON 响应。",
          false,
          response.status
        )
      }
    }

    if (!response.ok) {
      const error = readErrorPayload(payload)
      throw new AssistantClientError(error.code, error.message, error.retryable, response.status)
    }

    return payload as T
  }

  async getStatus(): Promise<AssistantStatus> {
    return normalizeAssistantStatus(await this.#request<unknown>("/status"))
  }

  async getConfig(): Promise<AssistantConfigView> {
    return normalizeAssistantConfigView(await this.#request<unknown>("/config"))
  }

  async saveConfig(input: AssistantConfigInput): Promise<AssistantConfigView> {
    return normalizeAssistantConfigView(
      await this.#request<unknown>("/config", { method: "PUT", body: input })
    )
  }

  async testConfig(input?: AssistantConfigInput): Promise<AssistantConnectionTest> {
    return normalizeAssistantConnectionTest(
      await this.#request<unknown>("/config/test", {
        method: "POST",
        body: input ?? {},
      })
    )
  }

  async listConversations(): Promise<AssistantConversationMeta[]> {
    const payload = await this.#request<unknown>("/conversations")
    const raw = Array.isArray(payload)
      ? payload
      : isJsonObject(payload) && Array.isArray(payload.conversations)
        ? payload.conversations
        : []
    return raw
      .map((entry) => normalizeConversation(entry))
      .filter((entry): entry is AssistantConversationMeta => entry !== null)
  }

  async createConversation(input: {
    context: AssistantConversationContext
  }): Promise<AssistantConversationMeta> {
    const payload = await this.#request<unknown>("/conversations", {
      method: "POST",
      body: {
        route: input.context.route,
        templateId: input.context.templateId,
        includeDraft: input.context.includeDraft,
      },
    })
    const conversation = normalizeConversation(
      isJsonObject(payload) && isJsonObject(payload.conversation) ? payload.conversation : payload
    )
    if (!conversation) {
      throw new AssistantClientError(
        "invalid-response",
        "创建会话时本地助手服务返回了无效数据。",
        true
      )
    }
    return conversation
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await this.#request<unknown>(`/conversations/${encodeURIComponent(conversationId)}`, {
      method: "DELETE",
    })
  }

  async clearConversations(): Promise<{ deleted: number }> {
    const payload = await this.#request<unknown>("/conversations", { method: "DELETE" })
    return { deleted: isJsonObject(payload) ? asNumber(payload.deleted) : 0 }
  }

  async getSnapshot(conversationId: string): Promise<AssistantSnapshot> {
    const payload = await this.#request<unknown>(
      `/conversations/${encodeURIComponent(conversationId)}`
    )
    if (isJsonObject(payload) && isJsonObject(payload.conversation)) {
      return payload.conversation as unknown as AssistantSnapshot
    }
    return payload as AssistantSnapshot
  }

  submitMessage(conversationId: string, input: AssistantSubmitInput): Promise<AssistantSubmission> {
    return this.#request<AssistantSubmission>(
      `/conversations/${encodeURIComponent(conversationId)}/messages`,
      {
        method: "POST",
        headers: { "idempotency-key": input.requestId },
        body: { requestId: input.requestId, content: input.content },
      }
    )
  }

  stop(conversationId: string): Promise<AssistantAbortResult> {
    return this.#request<AssistantAbortResult>(
      `/conversations/${encodeURIComponent(conversationId)}/stop`,
      { method: "POST", body: {} }
    )
  }

  async confirmApproval(
    conversationId: string,
    approvalId: string,
    decision: AssistantApprovalDecision
  ): Promise<AssistantApproval> {
    const payload = await this.#request<unknown>(
      `/conversations/${encodeURIComponent(conversationId)}/approvals/${encodeURIComponent(approvalId)}/confirm`,
      { method: "POST", body: { action: decision } }
    )
    if (isJsonObject(payload) && isJsonObject(payload.approval)) {
      return payload.approval as unknown as AssistantApproval
    }
    return payload as AssistantApproval
  }

  async getUsage(): Promise<AssistantUsage> {
    const payload = await this.#request<unknown>("/usage")
    return normalizeAssistantUsage(isJsonObject(payload) ? (payload.usage ?? payload) : payload)
  }

  async getTasks(): Promise<AssistantTaskSummary[]> {
    const payload = await this.#request<unknown>("/tasks")
    const raw = Array.isArray(payload)
      ? payload
      : isJsonObject(payload) && Array.isArray(payload.tasks)
        ? payload.tasks
        : []
    return raw.map((entry) => normalizeTask(entry)).filter((entry) => entry !== null)
  }

  async getAudit(): Promise<AssistantAuditEntry[]> {
    const payload = await this.#request<unknown>("/audit")
    const raw = Array.isArray(payload)
      ? payload
      : isJsonObject(payload) && Array.isArray(payload.entries)
        ? payload.entries
        : []
    return raw
      .map((entry) => normalizeAuditEntry(entry))
      .filter((entry): entry is AssistantAuditEntry => entry !== null)
  }
}

function createDemoId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

const DEMO_USAGE: AssistantUsage = {
  input: 12_480,
  output: 3_260,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  totalTokens: 15_740,
  cost: 0,
  requests: 6,
  models: {
    "demo-model": {
      input: 12_480,
      output: 3_260,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      totalTokens: 15_740,
      cost: 0,
    },
  },
  tools: {},
}

const DEMO_AUDIT: AssistantAuditEntry[] = [
  {
    id: "demo-audit-1",
    at: new Date(Date.now() - 60_000).toISOString(),
    conversationId: "demo-conversation",
    tool: "templates.list",
    status: "ok",
    argumentsDigest: "demo-read",
    argumentsSummary: "读取模板列表",
  },
  {
    id: "demo-audit-2",
    at: new Date(Date.now() - 30_000).toISOString(),
    conversationId: "demo-conversation",
    tool: "runtime.status",
    status: "ok",
    argumentsDigest: "demo-runtime",
    argumentsSummary: "读取运行时状态",
    revision: 4,
  },
]

const DEMO_CONFIG_VIEW: AssistantConfigView = {
  configured: true,
  baseUrl: "https://demo.local/v1",
  model: "demo-model",
  apiKeyConfigured: true,
  providerHost: "demo.local",
  maxTurnTokens: null,
  source: "file",
}

const DEMO_PREVIEW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 300" role="img" aria-label="演示标签预览">
  <rect width="500" height="300" fill="#ffffff"/>
  <rect x="12" y="12" width="476" height="276" fill="none" stroke="#111111" stroke-width="4"/>
  <text x="32" y="68" font-family="sans-serif" font-size="34" font-weight="700" fill="#111111">演示标签</text>
  <text x="32" y="118" font-family="sans-serif" font-size="20" fill="#333333">物料名称</text>
  <text x="32" y="154" font-family="sans-serif" font-size="20" fill="#333333">库存数量</text>
  <text x="150" y="118" font-family="sans-serif" font-size="20" fill="#111111">STM32F103</text>
  <text x="150" y="154" font-family="sans-serif" font-size="20" fill="#111111">128</text>
  <rect x="340" y="72" width="120" height="120" fill="#111111"/>
  <rect x="352" y="84" width="96" height="96" fill="#ffffff"/>
  <rect x="364" y="96" width="28" height="28" fill="#111111"/>
  <rect x="408" y="96" width="28" height="28" fill="#111111"/>
  <rect x="364" y="140" width="28" height="28" fill="#111111"/>
  <rect x="408" y="140" width="16" height="16" fill="#111111"/>
  <text x="32" y="260" font-family="sans-serif" font-size="18" fill="#555555">50 × 30 mm</text>
</svg>`

const DEMO_PREVIEW_URL = `data:image/svg+xml,${encodeURIComponent(DEMO_PREVIEW_SVG)}`

type DemoConversation = {
  meta: AssistantConversationMeta
  messages: AssistantMessage[]
  turns: AssistantTurn[]
  approvals: AssistantApproval[]
  sequence: number
  updatedAt: number
  runningSince: number | null
  requestIds: Set<string>
}

/**
 * Scripted local mock used by `?demo=true`, Storybook and tests.
 * It never reads configuration, credentials or data, and never calls fetch.
 */
export class DemoAssistantClient implements AssistantClient {
  readonly #now: () => number
  readonly #conversations = new Map<string, DemoConversation>()
  #seeded = false

  constructor(_context?: Pick<AppContext, "apiBasePath" | "mode" | "surface">, now = Date.now) {
    this.#now = now
  }

  #seed(): void {
    if (this.#seeded) {
      return
    }
    this.#seeded = true
    const now = this.#now()
    const conversation: DemoConversation = {
      meta: {
        schema: "tuckmark.assistant-conversation.v1",
        id: "demo-conversation",
        title: "演示对话",
        createdAt: new Date(now - 120_000).toISOString(),
        updatedAt: new Date(now - 60_000).toISOString(),
        status: "active",
        context: { route: "/templates", templateId: "shipping-compact", includeDraft: false },
      },
      messages: [
        {
          id: "demo-message-user",
          role: "user",
          status: "complete",
          parts: [{ type: "text", text: "帮我看看当前模板有哪些字段。" }],
          createdAt: now - 90_000,
        },
        {
          id: "demo-message-assistant",
          role: "assistant",
          status: "complete",
          parts: [
            {
              type: "text",
              text: "当前模板包含收件人、地址与追踪号字段。这是演示回复，不会读取真实数据。",
            },
          ],
          createdAt: now - 89_000,
        },
      ],
      turns: [
        {
          id: "demo-turn-1",
          status: "completed",
          userMessageId: "demo-message-user",
          assistantMessageIds: ["demo-message-assistant"],
          job: {
            id: "demo-turn-1",
            status: "completed",
            modelSteps: 1,
            toolCalls: 0,
            startedAt: now - 90_000,
            settledAt: now - 89_000,
          },
          createdAt: now - 90_000,
          updatedAt: now - 89_000,
        },
      ],
      approvals: [],
      sequence: 1,
      updatedAt: now - 89_000,
      runningSince: null,
      requestIds: new Set(),
    }
    this.#conversations.set(conversation.meta.id, conversation)
  }

  #snapshot(conversation: DemoConversation): AssistantSnapshot {
    return {
      conversationId: conversation.meta.id,
      sequence: conversation.sequence,
      status: conversation.runningSince === null ? "idle" : "running",
      title: conversation.meta.title,
      turns: conversation.turns,
      messages: conversation.messages,
      approvals: conversation.approvals,
      usage: DEMO_USAGE,
      updatedAt: conversation.updatedAt,
    }
  }

  async getStatus(): Promise<AssistantStatus> {
    return {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: {
        provider: "openai-completions",
        streaming: true,
        toolCalls: true,
        vision: false,
        webSearch: false,
      },
      available: true,
    }
  }

  async getConfig(): Promise<AssistantConfigView> {
    return DEMO_CONFIG_VIEW
  }

  async saveConfig(input: AssistantConfigInput): Promise<AssistantConfigView> {
    return {
      ...DEMO_CONFIG_VIEW,
      baseUrl: input.baseUrl,
      model: input.model,
      maxTurnTokens: input.maxTurnTokens ?? null,
    }
  }

  async testConfig(): Promise<AssistantConnectionTest> {
    return {
      ok: true,
      code: "ok",
      message: "Demo 连接测试成功，不会发起网络请求。",
      hint: "",
    }
  }

  async listConversations(): Promise<AssistantConversationMeta[]> {
    this.#seed()
    return Array.from(this.#conversations.values())
      .map((conversation) => conversation.meta)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  async createConversation(input: {
    context: AssistantConversationContext
  }): Promise<AssistantConversationMeta> {
    this.#seed()
    const now = this.#now()
    const meta: AssistantConversationMeta = {
      schema: "tuckmark.assistant-conversation.v1",
      id: createDemoId("demo-conversation"),
      title: null,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      status: "active",
      context: input.context,
    }
    this.#conversations.set(meta.id, {
      meta,
      messages: [],
      turns: [],
      approvals: [],
      sequence: 0,
      updatedAt: now,
      runningSince: null,
      requestIds: new Set(),
    })
    return meta
  }

  async deleteConversation(conversationId: string): Promise<void> {
    this.#conversations.delete(conversationId)
  }

  async clearConversations(): Promise<{ deleted: number }> {
    this.#seed()
    const deleted = this.#conversations.size
    this.#conversations.clear()
    return { deleted }
  }

  async getSnapshot(conversationId: string): Promise<AssistantSnapshot> {
    this.#seed()
    const conversation = this.#conversations.get(conversationId)
    if (!conversation) {
      throw new AssistantClientError("conversation-not-found", "会话不存在。", false, 404)
    }

    if (conversation.runningSince !== null) {
      const elapsed = this.#now() - conversation.runningSince
      if (elapsed >= 1_200) {
        this.#completeTurn(conversation)
      }
    }
    return this.#snapshot(conversation)
  }

  #completeTurn(conversation: DemoConversation): void {
    const runningTurn = [...conversation.turns].reverse().find((turn) => turn.status === "running")
    if (!runningTurn) {
      conversation.runningSince = null
      return
    }
    const now = this.#now()
    const assistantMessageId = createDemoId("demo-message")
    const approvalId = createDemoId("demo-approval")
    const message: AssistantMessage = {
      id: assistantMessageId,
      role: "assistant",
      status: "complete",
      parts: [
        {
          type: "text",
          text: "演示模式已生成候选。下面这张卡展示审批流程；确认后只会更新演示状态，不会写入任何业务数据。",
        },
        {
          type: "tool-call",
          id: createDemoId("demo-tool-call"),
          name: "templates.save",
          arguments: { name: "演示标签", widthMm: 50, heightMm: 30 },
        },
      ],
      createdAt: now,
    }
    const approval: AssistantApproval = {
      id: approvalId,
      conversationId: conversation.meta.id,
      turnId: runningTurn.id,
      tool: "templates.save",
      title: "保存模板候选",
      summary: "演示标签 · 50 × 30 mm · 3 个字段",
      inputDigest: "demo-digest-7f2a",
      preview: {
        pngUrl: DEMO_PREVIEW_URL,
        svgUrl: DEMO_PREVIEW_URL,
        canvasWidth: 50,
        canvasHeight: 30,
        fieldCount: 3,
        elementCount: 6,
      },
      status: "pending",
      createdAt: now,
      expiresAt: now + 10 * 60_000,
    }
    conversation.messages = [...conversation.messages, message]
    conversation.approvals = [...conversation.approvals, approval]
    conversation.turns = conversation.turns.map((turn) =>
      turn.id === runningTurn.id
        ? {
            ...turn,
            status: "completed",
            assistantMessageIds: [...turn.assistantMessageIds, assistantMessageId],
            updatedAt: now,
            job: { ...turn.job, status: "completed", settledAt: now },
          }
        : turn
    )
    conversation.sequence += 1
    conversation.updatedAt = now
    conversation.runningSince = null
  }

  async submitMessage(
    conversationId: string,
    input: AssistantSubmitInput
  ): Promise<AssistantSubmission> {
    this.#seed()
    const conversation = this.#conversations.get(conversationId)
    if (!conversation) {
      throw new AssistantClientError("conversation-not-found", "会话不存在。", false, 404)
    }
    if (conversation.requestIds.has(input.requestId)) {
      return {
        conversationId,
        submissionId: `demo-submission-${input.requestId}`,
        requestId: input.requestId,
      }
    }

    const now = this.#now()
    const userMessageId = createDemoId("demo-message")
    const turnId = createDemoId("demo-turn")
    const assistantMessageId = createDemoId("demo-message")
    conversation.requestIds.add(input.requestId)
    conversation.messages = [
      ...conversation.messages,
      {
        id: userMessageId,
        role: "user",
        status: "complete",
        parts: [{ type: "text", text: input.content }],
        createdAt: now,
      },
      {
        id: assistantMessageId,
        role: "assistant",
        status: "streaming",
        parts: [{ type: "text", text: "正在整理模板候选…" }],
        createdAt: now,
      },
    ]
    conversation.turns = [
      ...conversation.turns,
      {
        id: turnId,
        status: "running",
        userMessageId,
        assistantMessageIds: [assistantMessageId],
        job: {
          id: turnId,
          status: "running",
          modelSteps: 1,
          toolCalls: 0,
          startedAt: now,
          settledAt: null,
        },
        createdAt: now,
        updatedAt: now,
      },
    ]
    conversation.sequence += 1
    conversation.updatedAt = now
    conversation.runningSince = now
    return {
      conversationId,
      submissionId: `demo-submission-${input.requestId}`,
      requestId: input.requestId,
    }
  }

  async stop(conversationId: string): Promise<AssistantAbortResult> {
    const conversation = this.#conversations.get(conversationId)
    if (!conversation) {
      throw new AssistantClientError("conversation-not-found", "会话不存在。", false, 404)
    }
    const now = this.#now()
    conversation.turns = conversation.turns.map((turn) =>
      turn.status === "running" || turn.status === "queued"
        ? {
            ...turn,
            status: "aborted",
            updatedAt: now,
            job: { ...turn.job, status: "aborted", settledAt: now },
          }
        : turn
    )
    conversation.messages = conversation.messages.map((message) =>
      message.status === "streaming" ? { ...message, status: "aborted" } : message
    )
    conversation.runningSince = null
    conversation.sequence += 1
    conversation.updatedAt = now
    return { conversationId, aborted: true }
  }

  async confirmApproval(
    conversationId: string,
    approvalId: string,
    decision: AssistantApprovalDecision
  ): Promise<AssistantApproval> {
    const conversation = this.#conversations.get(conversationId)
    if (!conversation) {
      throw new AssistantClientError("conversation-not-found", "会话不存在。", false, 404)
    }
    const approval = conversation.approvals.find((entry) => entry.id === approvalId)
    if (!approval) {
      throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
    }
    const now = this.#now()
    const next: AssistantApproval =
      decision === "confirm"
        ? {
            ...approval,
            status: "confirmed",
            result: { status: "ok", data: { demo: true, saved: true } },
          }
        : {
            ...approval,
            status: "cancelled",
          }
    conversation.approvals = conversation.approvals.map((entry) =>
      entry.id === approvalId ? next : entry
    )
    conversation.sequence += 1
    conversation.updatedAt = now
    return next
  }

  async getUsage(): Promise<AssistantUsage> {
    return DEMO_USAGE
  }

  async getTasks(): Promise<AssistantTaskSummary[]> {
    this.#seed()
    const tasks: AssistantTaskSummary[] = []
    for (const conversation of this.#conversations.values()) {
      const turn = conversation.turns[conversation.turns.length - 1]
      if (turn === undefined) {
        continue
      }
      tasks.push({
        conversationId: conversation.meta.id,
        conversationTitle: conversation.meta.title,
        turnId: turn.id,
        status: turn.status,
        createdAt: turn.createdAt,
        updatedAt: turn.updatedAt,
        modelSteps: turn.job.modelSteps,
        toolCalls: turn.job.toolCalls,
        ...(turn.error === undefined ? {} : { error: turn.error }),
      })
    }
    return tasks.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async getAudit(): Promise<AssistantAuditEntry[]> {
    return DEMO_AUDIT
  }
}

/** `null` means the current surface has no assistant transport at all. */
export function createAssistantClient(context: AppContext): AssistantClient | null {
  if (context.mode === "demo") {
    return new DemoAssistantClient(context)
  }
  if (context.surface === "browser-static") {
    return null
  }
  return new HttpAssistantClient(context)
}

export const ASSISTANT_SNAPSHOT_POLL_MS = 700

export type AssistantSnapshotPollOptions = {
  client: AssistantClient
  conversationId: string
  intervalMs?: number
  onSnapshot: (snapshot: AssistantSnapshot) => void
  onError: (error: unknown) => void
}

/**
 * Poll one conversation until it is idle, then stop.
 *
 * The returned function cancels the pending timer and ignores in-flight
 * results, so closing the Sheet never writes state into an unmounted panel.
 */
export function pollAssistantSnapshot(options: AssistantSnapshotPollOptions): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const intervalMs = options.intervalMs ?? ASSISTANT_SNAPSHOT_POLL_MS

  const tick = async (): Promise<void> => {
    if (stopped) {
      return
    }
    try {
      const snapshot = await options.client.getSnapshot(options.conversationId)
      if (stopped) {
        return
      }
      options.onSnapshot(snapshot)
      if (snapshot.status === "running") {
        timer = setTimeout(() => void tick(), intervalMs)
      }
    } catch (error) {
      if (!stopped) {
        options.onError(error)
      }
    }
  }

  void tick()
  return () => {
    stopped = true
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}
