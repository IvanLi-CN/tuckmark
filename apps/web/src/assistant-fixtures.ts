import type {
  AssistantApproval,
  AssistantApprovalItemVerdict,
  AssistantConversationContext,
  AssistantConversationMeta,
  AssistantMessage,
  AssistantSnapshot,
  AssistantSubmission,
  AssistantTaskSummary,
  AssistantTurn,
  AssistantUsage,
} from "@tuckmark/assistant"

import {
  type AssistantAuditEntry,
  type AssistantClient,
  AssistantClientError,
  type AssistantConfigInput,
  type AssistantConfigView,
  type AssistantConnectionTest,
  type AssistantLaunchInput,
  type AssistantLaunchResult,
  type AssistantStatus,
  type AssistantSubmitInput,
  type AssistantSubmitOptions,
} from "./assistant-client.js"

export const fixtureContext: AssistantConversationContext = {
  route: "/templates",
  templateId: "shipping-compact",
  includeDraft: false,
}

export function createConversationMeta(
  overrides: Partial<AssistantConversationMeta> = {}
): AssistantConversationMeta {
  return {
    schema: "tuckmark.assistant-conversation.v1",
    id: "conversation-1",
    title: "演示对话",
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:05:00.000Z",
    status: "active",
    context: fixtureContext,
    ...overrides,
  }
}

export function createUserMessage(
  text: string,
  overrides: Partial<AssistantMessage> = {}
): AssistantMessage {
  return {
    id: "message-user",
    role: "user",
    status: "complete",
    parts: [{ type: "text", text }],
    createdAt: 1_000,
    ...overrides,
  }
}

export function createAssistantMessage(
  text: string,
  overrides: Partial<AssistantMessage> = {}
): AssistantMessage {
  return {
    id: "message-assistant",
    role: "assistant",
    status: "complete",
    parts: [{ type: "text", text }],
    createdAt: 2_000,
    ...overrides,
  }
}

export function createTurn(overrides: Partial<AssistantTurn> = {}): AssistantTurn {
  return {
    id: "turn-1",
    status: "completed",
    userMessageId: "message-user",
    assistantMessageIds: ["message-assistant"],
    job: {
      id: "turn-1",
      status: "completed",
      modelSteps: 1,
      toolCalls: 0,
      startedAt: 1_000,
      settledAt: 2_000,
    },
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  }
}

export function createPendingApproval(
  overrides: Partial<AssistantApproval> = {}
): AssistantApproval {
  return {
    id: "approval-1",
    conversationId: "conversation-1",
    turnId: "turn-1",
    tool: "templates_save",
    title: "保存模板候选",
    summary: "配送标签 · 100 × 50 mm · 3 个字段",
    inputDigest: "sha256:7f2a9c1d",
    status: "pending",
    createdAt: 2_000,
    expiresAt: Date.now() + 2 * 60 * 60_000,
    expectedRevision: 0,
    preview: null,
    ...overrides,
  }
}

export function createUsage(overrides: Partial<AssistantUsage> = {}): AssistantUsage {
  return {
    input: 1_200,
    output: 340,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 1_540,
    cost: 0,
    requests: 2,
    models: {
      "fixture-model": {
        input: 1_200,
        output: 340,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        totalTokens: 1_540,
        cost: 0,
      },
    },
    tools: {},
    ...overrides,
  }
}

export function createSnapshot(overrides: Partial<AssistantSnapshot> = {}): AssistantSnapshot {
  return {
    conversationId: "conversation-1",
    sequence: 3,
    status: "idle",
    title: "演示对话",
    turns: [createTurn()],
    messages: [
      createUserMessage("帮我生成一个配送标签。"),
      createAssistantMessage("可以。请告诉我尺寸和字段。"),
    ],
    approvals: [],
    usage: createUsage(),
    updatedAt: 2_000,
    ...overrides,
  }
}

export function createAssistantStatus(overrides: Partial<AssistantStatus> = {}): AssistantStatus {
  return {
    configured: true,
    model: "fixture-model",
    providerHost: "provider.example",
    capabilities: {
      provider: "openai-completions",
      streaming: true,
      toolCalls: true,
      vision: true,
      webSearch: false,
    },
    available: true,
    ...overrides,
  }
}

export function createConfigView(
  overrides: Partial<AssistantConfigView> = {}
): AssistantConfigView {
  return {
    configured: true,
    baseUrl: "https://provider.example/v1",
    model: "fixture-model",
    apiKeyConfigured: true,
    providerHost: "provider.example",
    maxTurnTokens: null,
    source: "file",
    ...overrides,
  }
}

type FixtureCall = {
  method: keyof AssistantClient
  args: unknown[]
}

/**
 * Transport double for panel/system tests and Storybook. Every method is
 * recorded, and tests can replace a single response or defer a submit.
 */
export class FixtureAssistantClient implements AssistantClient {
  status: AssistantStatus | Error = createAssistantStatus()
  config: AssistantConfigView | Error = createConfigView()
  conversations: AssistantConversationMeta[] = [createConversationMeta()]
  snapshots = new Map<string, AssistantSnapshot>([["conversation-1", createSnapshot()]])
  usage: AssistantUsage | Error = createUsage()
  tasks: AssistantTaskSummary[] = []
  audit: AssistantAuditEntry[] = []
  configSaves: AssistantConfigInput[] = []
  connectionTests: AssistantConfigInput[] = []
  readonly calls: FixtureCall[] = []
  onSubmit: ((conversationId: string, input: AssistantSubmitInput) => void) | null = null
  submitError: Error | null = null
  readonly #launches = new Map<string, string>()
  readonly #launchPromises = new Map<string, Promise<AssistantLaunchResult>>()
  readonly #submittedRequests = new Map<string, Set<string>>()
  #submitGate: Promise<void> | null = null
  #releaseSubmit: (() => void) | null = null

  deferNextSubmit(): void {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#submitGate = promise
    this.#releaseSubmit = resolve
  }

  releaseSubmit(): void {
    this.#releaseSubmit?.()
    this.#releaseSubmit = null
    this.#submitGate = null
  }

  #record(method: keyof AssistantClient, ...args: unknown[]): void {
    this.calls.push({ method, args })
  }

  async getStatus(): Promise<AssistantStatus> {
    this.#record("getStatus")
    if (this.status instanceof Error) {
      throw this.status
    }
    return this.status
  }

  async getConfig(): Promise<AssistantConfigView> {
    this.#record("getConfig")
    if (this.config instanceof Error) {
      throw this.config
    }
    return this.config
  }

  async saveConfig(input: AssistantConfigInput): Promise<AssistantConfigView> {
    this.#record("saveConfig", input)
    this.configSaves.push(input)
    if (this.status instanceof Error) {
      throw this.status
    }
    const next: AssistantConfigView = {
      configured: true,
      baseUrl: input.baseUrl,
      model: input.model,
      apiKeyConfigured:
        input.apiKey !== undefined ||
        (!(this.config instanceof Error) && this.config.apiKeyConfigured),
      providerHost: this.status.providerHost,
      maxTurnTokens: input.maxTurnTokens ?? null,
      source: "file",
    }
    this.config = next
    return next
  }

  async testConfig(input?: AssistantConfigInput): Promise<AssistantConnectionTest> {
    this.#record("testConfig", input)
    if (input) {
      this.connectionTests.push(input)
    }
    return { ok: true, code: "ok", message: "连接成功。", hint: "" }
  }

  async listModels(input?: AssistantConfigInput): Promise<string[]> {
    this.#record("listModels", input)
    return ["fixture-model", "gpt-4.1-mini"]
  }

  async clearConfig(): Promise<void> {
    this.#record("clearConfig")
    this.config = createConfigView({
      configured: false,
      baseUrl: null,
      model: null,
      apiKeyConfigured: false,
      providerHost: null,
      source: "unconfigured",
    })
    this.status = createAssistantStatus({ configured: false, model: null, providerHost: null })
  }

  async listConversations(): Promise<AssistantConversationMeta[]> {
    this.#record("listConversations")
    return this.conversations
  }

  async createConversation(input: {
    context: AssistantConversationContext
  }): Promise<AssistantConversationMeta> {
    this.#record("createConversation", input)
    let nextId = `conversation-${this.conversations.length + 1}`
    let suffix = this.conversations.length + 1
    while (this.conversations.some((conversation) => conversation.id === nextId)) {
      suffix += 1
      nextId = `conversation-${suffix}`
    }
    const meta = createConversationMeta({
      id: nextId,
      title: null,
      context: input.context,
    })
    this.conversations = [meta, ...this.conversations]
    this.snapshots.set(
      meta.id,
      createSnapshot({ conversationId: meta.id, messages: [], turns: [] })
    )
    return meta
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
    this.#record("launchConversation", input)
    const existingId = this.#launches.get(input.requestId)
    const existing = existingId
      ? this.conversations.find((conversation) => conversation.id === existingId)
      : undefined
    const conversation = existing ?? (await this.createConversation({ context: input.context }))
    this.#launches.set(input.requestId, conversation.id)
    const submission = await this.submitMessage(
      conversation.id,
      {
        requestId: input.requestId,
        content: input.content,
        attachments: input.attachments,
      },
      { idempotent: true }
    )
    return { conversation, submission }
  }

  async deleteConversation(conversationId: string): Promise<void> {
    this.#record("deleteConversation", conversationId)
    this.conversations = this.conversations.filter((entry) => entry.id !== conversationId)
    this.snapshots.delete(conversationId)
    this.#submittedRequests.delete(conversationId)
    for (const [requestId, mappedId] of this.#launches) {
      if (mappedId === conversationId) {
        this.#launches.delete(requestId)
        this.#launchPromises.delete(requestId)
      }
    }
  }

  async clearConversations(): Promise<{ deleted: number }> {
    this.#record("clearConversations")
    const deleted = this.conversations.length
    this.conversations = []
    this.snapshots.clear()
    this.#launches.clear()
    this.#launchPromises.clear()
    this.#submittedRequests.clear()
    return { deleted }
  }

  async getSnapshot(conversationId: string): Promise<AssistantSnapshot> {
    this.#record("getSnapshot", conversationId)
    const snapshot = this.snapshots.get(conversationId)
    if (!snapshot) {
      throw new AssistantClientError("conversation-not-found", "会话不存在。", false, 404)
    }
    return snapshot
  }

  async submitMessage(
    conversationId: string,
    input: AssistantSubmitInput,
    options?: AssistantSubmitOptions
  ): Promise<AssistantSubmission> {
    this.#record("submitMessage", conversationId, input)
    if (options?.idempotent && this.#submittedRequests.get(conversationId)?.has(input.requestId)) {
      return {
        conversationId,
        submissionId: `submission-${input.requestId}`,
        requestId: input.requestId,
      }
    }
    if (this.#submitGate) {
      await this.#submitGate
    }
    if (!this.conversations.some((entry) => entry.id === conversationId)) {
      throw new AssistantClientError("conversation-not-found", "会话不存在。", false, 404)
    }
    if (options?.idempotent && this.#submittedRequests.get(conversationId)?.has(input.requestId)) {
      return {
        conversationId,
        submissionId: `submission-${input.requestId}`,
        requestId: input.requestId,
      }
    }
    if (this.submitError) {
      throw this.submitError
    }
    this.onSubmit?.(conversationId, input)
    const submitted = this.#submittedRequests.get(conversationId) ?? new Set<string>()
    submitted.add(input.requestId)
    this.#submittedRequests.set(conversationId, submitted)
    return {
      conversationId,
      submissionId: `submission-${input.requestId}`,
      requestId: input.requestId,
    }
  }

  async stop(conversationId: string): Promise<{ conversationId: string; aborted: boolean }> {
    this.#record("stop", conversationId)
    const snapshot = this.snapshots.get(conversationId)
    if (snapshot) {
      this.snapshots.set(conversationId, { ...snapshot, status: "idle" })
    }
    return { conversationId, aborted: true }
  }

  async confirmApproval(
    conversationId: string,
    approvalId: string,
    decision: "confirm" | "cancel",
    verdicts: readonly AssistantApprovalItemVerdict[] = []
  ): Promise<AssistantApproval> {
    // Verdicts are recorded, not folded into the receipt: the browser client sends
    // them with the approval response and later shows the resumed tool's own
    // result, so `{ saved: true }` stands in for that result in this double.
    this.#record("confirmApproval", conversationId, approvalId, decision, verdicts)
    const snapshot = this.snapshots.get(conversationId)
    const approval = snapshot?.approvals.find((entry) => entry.id === approvalId)
    if (!approval) {
      throw new AssistantClientError("approval-expired", "审批不存在或已过期。", false, 404)
    }
    const next: AssistantApproval =
      decision === "confirm"
        ? {
            ...approval,
            status: "confirmed",
            result: { status: "ok", data: { saved: true } },
          }
        : { ...approval, status: "cancelled" }
    if (snapshot) {
      this.snapshots.set(conversationId, {
        ...snapshot,
        approvals: snapshot.approvals.map((entry) => (entry.id === approvalId ? next : entry)),
      })
    }
    return next
  }

  async getUsage(): Promise<AssistantUsage> {
    this.#record("getUsage")
    if (this.usage instanceof Error) {
      throw this.usage
    }
    return this.usage
  }

  async getTasks(): Promise<AssistantTaskSummary[]> {
    this.#record("getTasks")
    return this.tasks
  }

  async getAudit(): Promise<AssistantAuditEntry[]> {
    this.#record("getAudit")
    return this.audit
  }
}
