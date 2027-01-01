import type { AssistantApprovalBatch } from "@tuckmark/assistant"

export type AssistantSurface = "browser-static" | "server-http" | "demo"

export type BrowserProviderConfig = {
  readonly baseUrl: string
  readonly model: string
  readonly apiKey: string
  readonly maxTurnTokens: number | null
}

export type BrowserProviderStatus = {
  readonly configured: boolean
  readonly baseUrl: string | null
  readonly model: string | null
  readonly apiKeyConfigured: boolean
  readonly providerHost: string | null
  readonly maxTurnTokens: number | null
  readonly source: "browser" | "unconfigured"
}

export type BrowserConversationContext = {
  readonly route: string
  readonly templateId: string | null
  readonly includeDraft: boolean
}

/** Durable mapping from one idempotent launch request to its conversation. */
export type BrowserLaunchRequest = {
  readonly requestId: string
  readonly conversationId: string
  readonly createdAt: number
}

export type BrowserConversation = {
  readonly schema: "tuckmark.assistant-conversation.v1"
  readonly id: string
  readonly title: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly context: BrowserConversationContext
}

export type BrowserJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "aborted"
  | "interrupted"

const RETRYABLE_SETTLED_JOB_STATUSES: ReadonlySet<BrowserJobStatus> = new Set([
  "failed",
  "aborted",
  "interrupted",
])

/** A settled failure may be retried with the same request id. */
export function isRetryableSettledJobStatus(status: BrowserJobStatus): boolean {
  return RETRYABLE_SETTLED_JOB_STATUSES.has(status)
}

export type BrowserJob = {
  readonly id: string
  readonly conversationId: string
  readonly requestId: string
  readonly tabId?: string
  readonly pageId?: string
  readonly status: BrowserJobStatus
  readonly startedAt: number
  readonly settledAt: number | null
  readonly errorCode: string | null
  /** Model steps this turn ran; absent on rows written before it was counted. */
  readonly modelSteps?: number
  /** Tool calls this turn dispatched. */
  readonly toolCalls?: number
}

export type BrowserApprovalStatus =
  | "pending"
  | "confirmed"
  | "cancelled"
  | "failed"
  | "expired"
  | "retrying"

/** Conditional-write guard for an in-flight retry claim. */
export type BrowserApprovalRetryGuard = {
  readonly retryingBy?: string | null
  readonly retryingAt?: number | null
}

export type BrowserApproval = {
  readonly id: string
  readonly conversationId: string
  readonly toolCallId: string
  readonly toolName: string
  readonly inputDigest: string
  readonly title: string
  readonly summary: string
  readonly surface: AssistantSurface
  readonly target: string
  readonly status: BrowserApprovalStatus
  readonly createdAt: number
  readonly expiresAt: number
  readonly result: string | null
  /** Original tool input, retained so a failed netlist review can be retried. */
  readonly input?: Record<string, unknown> | null
  /** True after an explicit manual retry succeeded despite the original tool error. */
  readonly retried?: boolean
  /** Timestamp of the in-flight retry claim, used to avoid cross-tab duplicate retries. */
  readonly retryingAt?: number | null
  /** Page that currently owns the in-flight retry claim. */
  readonly retryingBy?: string | null
  /** Rows of a multi-write; null for single-value writes. */
  readonly batch: AssistantApprovalBatch | null
}

export type BrowserUsage = {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly reasoning: number
  readonly totalTokens: number
  readonly requests: number
  readonly models: Readonly<Record<string, number>>
  readonly tools: Readonly<Record<string, number>>
}

export type BrowserAuditEntry = {
  readonly id: string
  readonly conversationId: string
  readonly toolName: string
  readonly inputDigest: string
  /** Safe metadata label; never full tool input or netlist content. */
  readonly summary?: string
  readonly status: "ok" | "error" | "denied" | "expired"
  readonly surface: AssistantSurface
  readonly target: string
  readonly revision: number | null
  readonly createdAt: number
}

export interface BrowserAssistantStore {
  getProviderConfig(): Promise<BrowserProviderConfig | null>
  saveProviderConfig(config: BrowserProviderConfig): Promise<void>
  clearProviderConfig(): Promise<void>

  listConversations(): Promise<BrowserConversation[]>
  getConversation(id: string): Promise<BrowserConversation | null>
  createConversation(input: {
    id: string
    context: BrowserConversationContext
    title?: string | null
  }): Promise<BrowserConversation>
  /**
   * Atomically resolve a launch request to one conversation, creating it only
   * when the request has no live mapping yet.
   */
  claimLaunchConversation?(input: {
    requestId: string
    conversationId: string
    context: BrowserConversationContext
    title?: string | null
  }): Promise<{ conversation: BrowserConversation; created: boolean }>
  updateConversation(
    id: string,
    patch: Partial<Pick<BrowserConversation, "title" | "updatedAt" | "context">>
  ): Promise<BrowserConversation | null>
  deleteConversation(id: string): Promise<void>
  clearConversations(): Promise<number>

  loadMessages(conversationId: string): Promise<unknown[]>
  /**
   * Messages of one conversation plus the assistant messages the user aborted.
   *
   * An interrupted turn keeps its partial text, so the marker cannot be derived
   * from the parts and is stored beside them instead.
   */
  loadMessageRecord(conversationId: string): Promise<{
    messages: unknown[]
    abortedMessageIds: string[]
  }>
  saveMessages(
    conversationId: string,
    messages: readonly unknown[],
    abortedMessageIds?: readonly string[]
  ): Promise<void>
  saveJob(job: BrowserJob): Promise<void>
  /**
   * Save a job unless a non-retryable job with the same conversation and
   * request id already exists. `failed`/`aborted`/`interrupted` rows may be
   * retried. Used by idempotent launches to claim the turn across tabs.
   */
  claimJob?(job: BrowserJob): Promise<{ job: BrowserJob; claimed: boolean }>
  getJob(id: string): Promise<BrowserJob | null>
  listJobs(conversationId: string): Promise<BrowserJob[]>

  saveApproval(approval: BrowserApproval): Promise<void>
  getApproval(id: string): Promise<BrowserApproval | null>
  listApprovals(conversationId: string): Promise<BrowserApproval[]>
  saveReviewDraft(approvalId: string, draft: unknown): Promise<void>
  getReviewDraft(approvalId: string): Promise<unknown | null>
  deleteReviewDraft(approvalId: string): Promise<void>
  clearReviewDrafts(): Promise<void>
  updateApproval(
    id: string,
    patch: Partial<
      Pick<BrowserApproval, "status" | "result" | "retried" | "retryingAt" | "retryingBy">
    >,
    /** Refuses the write unless the stored status still equals this one. */
    expectedStatus?: BrowserApproval["status"],
    /** Refuses the write unless the stored retry claim still matches. */
    guard?: BrowserApprovalRetryGuard
  ): Promise<BrowserApproval | null>

  getUsage(): Promise<BrowserUsage>
  addUsage(delta: BrowserUsage): Promise<BrowserUsage>

  listAudit(): Promise<BrowserAuditEntry[]>
  addAudit(entry: BrowserAuditEntry): Promise<void>

  prune(now: number): Promise<void>
  close(): void
}
