import type {
  AssistantAbortResult,
  AssistantApproval,
  AssistantApprovalItemVerdict,
  AssistantAuditEntry,
  AssistantCapabilityStatus,
  AssistantConfigSource,
  AssistantConfigStatus,
  AssistantConfigTestCode,
  AssistantConfigTestResult,
  AssistantConfigView,
  AssistantConversationContext,
  AssistantConversationMeta,
  AssistantError,
  AssistantErrorCode,
  AssistantMessage,
  AssistantSnapshot,
  AssistantSubmission,
  AssistantTaskSummary,
  AssistantTurn,
  AssistantUsage,
  AssistantUsageBucket,
} from "@tuckmark/assistant"
import type { AssistantAttachment } from "./assistant-browser/attachments.js"
import type { AssistantDemoPreset } from "./assistant-demo-presets.js"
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
  /** Files parsed in the composer; omitted for plain text turns. */
  attachments?: readonly AssistantAttachment[]
}

export type AssistantSubmitOptions = {
  /** Deduplicate across both conversation creation and turn submission. */
  idempotent?: boolean
}

export type AssistantLaunchInput = {
  requestId: string
  context: AssistantConversationContext
  content: string
  attachments?: readonly AssistantAttachment[]
  mode: "chat"
}

export type AssistantLaunchResult = {
  conversation: AssistantConversationMeta
  submission: AssistantSubmission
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
  /**
   * Create a new conversation and submit one turn under one idempotency key.
   * A retry with the same request id resolves the same conversation and turn.
   */
  launchConversation(input: AssistantLaunchInput): Promise<AssistantLaunchResult>
  deleteConversation(conversationId: string): Promise<void>
  /** Delete every conversation directory; usage and audit are retained. */
  clearConversations(): Promise<{ deleted: number }>
  getSnapshot(conversationId: string): Promise<AssistantSnapshot>
  submitMessage(
    conversationId: string,
    input: AssistantSubmitInput,
    options?: AssistantSubmitOptions
  ): Promise<AssistantSubmission>
  stop(conversationId: string): Promise<AssistantAbortResult>
  confirmApproval(
    conversationId: string,
    approvalId: string,
    decision: AssistantApprovalDecision,
    /** Per-row verdicts of a batch approval; empty for single-value writes. */
    verdicts?: readonly AssistantApprovalItemVerdict[]
  ): Promise<AssistantApproval>
  /** Retry a failed batch review without re-running the model. */
  retryApproval?(
    conversationId: string,
    approvalId: string,
    verdicts?: readonly AssistantApprovalItemVerdict[]
  ): Promise<AssistantApproval>
  /** Persist netlist review edits scoped to one approval. */
  saveReviewDraft?(conversationId: string, approvalId: string, draft: unknown): Promise<void>
  getUsage(): Promise<AssistantUsage>
  getTasks(): Promise<AssistantTaskSummary[]>
  getAudit(): Promise<AssistantAuditEntry[]>
  clearConfig?(): Promise<void>
  listModels?(input?: AssistantConfigInput): Promise<string[]>
  /**
   * Conversation to open first. Demo scenes pin one exact state, so the stored
   * conversation id from localStorage must not override the scene.
   */
  getPreferredConversationId?(): string | null
  /** Text seeded into the composer when a scene is about composing. */
  getInitialComposer?(): string | null
  /** Panel tab a scene opens on. */
  getInitialMode?(): "chat" | "batch" | null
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
    vision: true,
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

/** Demo user text: the typed message plus the attachments it carried. */
function demoUserText(input: AssistantSubmitInput): string {
  const names = input.attachments?.map((attachment) => attachment.name) ?? []
  return names.length === 0 ? input.content : `${input.content}\n\n附件：${names.join("、")}`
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
    tool: "templates_list",
    status: "ok",
    argumentsDigest: "demo-read",
    argumentsSummary: "读取模板列表",
  },
  {
    id: "demo-audit-2",
    at: new Date(Date.now() - 30_000).toISOString(),
    conversationId: "demo-conversation",
    tool: "runtime_status",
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
  /** Preset-seeded state: the scripted turn must not advance it. */
  pinned: boolean
  requestIds: Set<string>
}

/**
 * Scripted local mock used by `?demo=true`, Storybook and tests.
 * It never reads configuration, credentials or data, and never calls fetch.
 */
export class DemoAssistantClient implements AssistantClient {
  readonly #now: () => number
  readonly #conversations = new Map<string, DemoConversation>()
  readonly #launches = new Map<string, string>()
  readonly #launchPromises = new Map<string, Promise<AssistantLaunchResult>>()
  readonly #preset: AssistantDemoPreset | null
  #seeded = false

  constructor(
    _context?: Pick<AppContext, "apiBasePath" | "mode" | "surface">,
    now = Date.now,
    preset: AssistantDemoPreset | null = null
  ) {
    this.#now = now
    this.#preset = preset
  }

  #seed(): void {
    if (this.#seeded) {
      return
    }
    this.#seeded = true
    if (this.#preset) {
      this.#seedFromPreset(this.#preset)
      return
    }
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
      pinned: false,
      requestIds: new Set(),
    }
    this.#conversations.set(conversation.meta.id, conversation)
  }

  #seedFromPreset(preset: AssistantDemoPreset): void {
    for (const meta of preset.conversations) {
      const snap = preset.snapshots[meta.id]
      if (!snap) {
        continue
      }
      this.#conversations.set(meta.id, {
        meta,
        messages: [...snap.messages],
        turns: [...snap.turns],
        approvals: [...snap.approvals],
        sequence: snap.sequence,
        updatedAt: snap.updatedAt,
        runningSince: snap.status === "running" ? this.#now() : null,
        pinned: true,
        requestIds: new Set(),
      })
    }
  }

  /** Preset metadata the inspector renders alongside the panel. */
  getPresetMeta(): {
    id: string
    title: string
    proves: string
    notes: readonly string[]
    route: string
    composer?: string
    focusApprovalId?: string
  } | null {
    if (!this.#preset) {
      return null
    }
    return {
      id: this.#preset.id,
      title: this.#preset.title,
      proves: this.#preset.proves,
      notes: this.#preset.notes,
      route: this.#preset.route,
      composer: this.#preset.composer,
      focusApprovalId: this.#preset.focusApprovalId,
    }
  }

  #presetStatusError(): AssistantError | null {
    return this.#preset?.statusError ?? null
  }

  getPreferredConversationId(): string | null {
    return this.#preset?.activeConversationId ?? null
  }

  getInitialComposer(): string | null {
    return this.#preset?.composer ?? null
  }

  getInitialMode(): "chat" | "batch" | null {
    return this.#preset?.initialMode ?? null
  }

  #presetAgnostic<T>(fallback: T, pick: (preset: AssistantDemoPreset) => T): T {
    return this.#preset ? pick(this.#preset) : fallback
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
      usage: this.#presetAgnostic(DEMO_USAGE, (preset) => preset.usage),
      updatedAt: conversation.updatedAt,
    }
  }

  async getStatus(): Promise<AssistantStatus> {
    const statusError = this.#presetStatusError()
    if (statusError) {
      throw new AssistantClientError(statusError.code, statusError.message, statusError.retryable)
    }
    return this.#presetAgnostic(
      {
        configured: true,
        model: "demo-model",
        providerHost: "demo.local",
        capabilities: {
          provider: "openai-completions" as const,
          streaming: true,
          toolCalls: true,
          vision: true,
          webSearch: false as const,
        },
        available: true,
      },
      (preset) => preset.status
    )
  }

  async getConfig(): Promise<AssistantConfigView> {
    return this.#presetAgnostic(DEMO_CONFIG_VIEW, (preset) => preset.config)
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
      pinned: false,
      requestIds: new Set(),
    })
    return meta
  }

  async deleteConversation(conversationId: string): Promise<void> {
    this.#conversations.delete(conversationId)
    for (const [requestId, mappedId] of this.#launches) {
      if (mappedId === conversationId) {
        this.#launches.delete(requestId)
      }
    }
  }

  async launchConversation(input: AssistantLaunchInput): Promise<AssistantLaunchResult> {
    const inFlight = this.#launchPromises.get(input.requestId)
    if (inFlight) {
      return await inFlight
    }
    const launch = this.#launchConversationOnce(input).finally(() => {
      if (this.#launchPromises.get(input.requestId) === launch) {
        this.#launchPromises.delete(input.requestId)
      }
    })
    this.#launchPromises.set(input.requestId, launch)
    return await launch
  }

  async #launchConversationOnce(input: AssistantLaunchInput): Promise<AssistantLaunchResult> {
    this.#seed()
    const existingId = this.#launches.get(input.requestId)
    let meta = existingId ? this.#conversations.get(existingId)?.meta : undefined
    if (!meta) {
      meta = await this.createConversation({ context: input.context })
      this.#launches.set(input.requestId, meta.id)
    }
    const submission = await this.submitMessage(meta.id, {
      requestId: input.requestId,
      content: input.content,
      attachments: input.attachments,
    })
    return { conversation: meta, submission }
  }

  async clearConversations(): Promise<{ deleted: number }> {
    this.#seed()
    const deleted = this.#conversations.size
    this.#conversations.clear()
    this.#launches.clear()
    this.#launchPromises.clear()
    return { deleted }
  }

  async getSnapshot(conversationId: string): Promise<AssistantSnapshot> {
    this.#seed()
    const conversation = this.#conversations.get(conversationId)
    if (!conversation) {
      throw new AssistantClientError("conversation-not-found", "会话不存在。", false, 404)
    }

    // A preset pins one exact state, so the scripted turn must not advance it.
    // The pin belongs to the seeded conversation, not to the client: a turn the
    // user sends in a preset scene has to finish like any other.
    if (!conversation.pinned && conversation.runningSince !== null) {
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
          name: "templates_save",
          arguments: { name: "演示标签", widthMm: 50, heightMm: 30 },
        },
      ],
      createdAt: now,
    }
    const approval: AssistantApproval = {
      id: approvalId,
      conversationId: conversation.meta.id,
      turnId: runningTurn.id,
      tool: "templates_save",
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
      expiresAt: now + 2 * 60 * 60_000,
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
    input: AssistantSubmitInput,
    _options?: AssistantSubmitOptions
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
        parts: [{ type: "text", text: demoUserText(input) }],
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
    // Sending is the user taking over: this conversation is no longer a pinned
    // preset state, so its turn completes on the next snapshot.
    conversation.pinned = false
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
    decision: AssistantApprovalDecision,
    verdicts: readonly AssistantApprovalItemVerdict[] = []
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
            // The demo shows the same receipt as the real client: the per-row
            // triage is part of it, not a UI-only detail.
            result: {
              status: "ok",
              data: {
                demo: true,
                saved: true,
                verdicts: verdicts.map((verdict) => ({
                  itemId: verdict.itemId,
                  decision: verdict.decision,
                  reason: verdict.reason,
                })),
              },
            },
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
    return this.#presetAgnostic(DEMO_USAGE, (preset) => preset.usage)
  }

  async getTasks(): Promise<AssistantTaskSummary[]> {
    this.#seed()
    if (this.#preset) {
      return [...this.#preset.tasks]
    }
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
    return this.#presetAgnostic(DEMO_AUDIT, (preset) => [...preset.audit])
  }
}

/** `null` means the current surface has no assistant transport at all. */
export function createAssistantClient(
  context: AppContext,
  demoPreset: AssistantDemoPreset | null = null
): AssistantClient | null {
  if (context.mode === "demo") {
    return new DemoAssistantClient(context, Date.now, demoPreset)
  }
  return null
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
