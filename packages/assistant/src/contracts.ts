/**
 * Wire and projection contracts of the in-product assistant.
 *
 * This module is intentionally free of Node-only imports: the same types are
 * consumed by the local server, the web panel and tests.
 */

/** Plain JSON value used by assistant payloads and tool arguments. */
export type AssistantJson =
  | null
  | boolean
  | number
  | string
  | readonly AssistantJson[]
  | { readonly [key: string]: AssistantJson }

/** Plain JSON object used by assistant payloads and tool arguments. */
export type AssistantJsonObject = { readonly [key: string]: AssistantJson }

export type AssistantConversationId = string
export type AssistantTurnId = string
export type AssistantMessageId = string
export type AssistantApprovalId = string
export type AssistantSubmissionId = string

/**
 * Error codes of the assistant contract.
 *
 * The first ten are the locked wire set of `SPEC.md` §7. The remaining three
 * are package-local request and storage failures; the HTTP layer maps them to
 * `400`, `404` and `500` responses instead of inventing provider semantics.
 */
export const ASSISTANT_ERROR_CODES = [
  "provider-unconfigured",
  "provider-auth",
  "provider-rate-limit",
  "provider-timeout",
  "provider-invalid-response",
  "tool-error",
  "approval-expired",
  "revision-conflict",
  "budget-exceeded",
  "interrupted",
  "invalid-request",
  "conversation-not-found",
  "storage-error",
  "storage-quota",
] as const

export type AssistantErrorCode = (typeof ASSISTANT_ERROR_CODES)[number]

export type AssistantError = {
  readonly code: AssistantErrorCode
  readonly message: string
  readonly retryable: boolean
}

export type AssistantResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AssistantError }

export function isAssistantErrorCode(value: string): value is AssistantErrorCode {
  return (ASSISTANT_ERROR_CODES as readonly string[]).includes(value)
}

/** Hard per-turn limits from `REQ-ASSISTANT-003`; enforcement lives in the server budget layer. */
export const ASSISTANT_TURN_BUDGET = {
  modelSteps: 8,
  toolCalls: 12,
  wallClockMs: 300_000,
} as const

/** Provider configuration accepted by the OpenAI-compatible client. */
export type AssistantProviderConfig = {
  readonly baseUrl: string
  readonly apiKey: string
  readonly model: string
}

/** Capabilities reported by the configured OpenAI-compatible provider. */
export type AssistantCapabilityStatus = {
  readonly provider: "openai-completions"
  readonly streaming: boolean
  readonly toolCalls: boolean
  readonly vision: boolean
  readonly webSearch: false
}

/** `GET /api/assistant/status`; never contains credentials or file paths. */
export type AssistantConfigStatus = {
  readonly configured: boolean
  readonly model: string | null
  readonly providerHost: string | null
  readonly capabilities: AssistantCapabilityStatus | null
  /** `true` when the local service owns the assistant; absent on older servers. */
  readonly available?: boolean
}

export type AssistantConfigSource = "environment" | "file" | "mixed" | "unconfigured"

/** `GET /api/assistant/config`; the key itself is never returned. */
export type AssistantConfigView = {
  readonly configured: boolean
  readonly baseUrl: string | null
  readonly model: string | null
  readonly apiKeyConfigured: boolean
  readonly providerHost: string | null
  readonly maxTurnTokens: number | null
  readonly source: AssistantConfigSource
}

export type AssistantConfigTestCode =
  | "ok"
  | "provider-unconfigured"
  | "provider-auth"
  | "provider-unreachable"
  | "model-not-found"
  | "provider-rate-limit"
  | "provider-timeout"
  | "provider-invalid-response"
  | "invalid-request"

export type AssistantConfigTestResult = {
  readonly ok: boolean
  readonly code: AssistantConfigTestCode
  readonly message: string
  readonly hint: string
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

export type AssistantConversationStatus = "active" | "deleted"

export type AssistantConversationContext = {
  readonly route: string
  readonly templateId: string | null
  readonly includeDraft: boolean
}

/** App-owned conversation metadata stored beside the harness directory. */
export type AssistantConversationMeta = {
  readonly schema: "tuckmark.assistant-conversation.v1"
  readonly id: AssistantConversationId
  readonly title: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly status: AssistantConversationStatus
  readonly context: AssistantConversationContext
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export type AssistantMessageRole = "user" | "assistant" | "tool"
export type AssistantMessageStatus = "complete" | "streaming" | "failed" | "aborted"

export type AssistantTextPart = {
  readonly type: "text"
  readonly text: string
}

export type AssistantToolCallPart = {
  readonly type: "tool-call"
  readonly id: string
  readonly name: string
  readonly arguments: AssistantJsonObject
}

export type AssistantToolResultPart = {
  readonly type: "tool-result"
  readonly toolCallId: string
  readonly name: string
  readonly isError: boolean
  readonly text: string
}

/** One attachment shown in the transcript; the URL is a browser-local data URL. */
export type AssistantFilePart = {
  readonly type: "file"
  readonly mediaType: string
  readonly filename: string | null
  readonly url: string
}

export type AssistantMessagePart =
  | AssistantTextPart
  | AssistantToolCallPart
  | AssistantToolResultPart
  | AssistantFilePart

export type AssistantMessage = {
  readonly id: AssistantMessageId
  readonly role: AssistantMessageRole
  readonly status: AssistantMessageStatus
  readonly parts: readonly AssistantMessagePart[]
  readonly createdAt: number
  readonly error?: AssistantError
}

// ---------------------------------------------------------------------------
// Turns and jobs
// ---------------------------------------------------------------------------

export type AssistantTurnStatus = "queued" | "running" | "completed" | "failed" | "aborted"

/**
 * Durable work of one turn. The harness owns the underlying task state; this is
 * the projection the server shows and meters.
 */
export type AssistantJob = {
  readonly id: AssistantTurnId
  readonly status: AssistantTurnStatus
  readonly modelSteps: number
  readonly toolCalls: number
  readonly startedAt: number
  readonly settledAt: number | null
}

export type AssistantTurn = {
  readonly id: AssistantTurnId
  readonly status: AssistantTurnStatus
  readonly userMessageId: AssistantMessageId
  readonly assistantMessageIds: readonly AssistantMessageId[]
  readonly job: AssistantJob
  readonly createdAt: number
  readonly updatedAt: number
  readonly error?: AssistantError
}

// ---------------------------------------------------------------------------
// Approvals
// ---------------------------------------------------------------------------

export type AssistantApprovalStatus =
  | "pending"
  | "confirmed"
  | "failed"
  | "expired"
  | "cancelled"
  | "retrying"

export type AssistantApprovalResult =
  | { readonly status: "ok"; readonly data: AssistantJson }
  | { readonly status: "error"; readonly code: AssistantErrorCode; readonly message: string }

/** One row of a batch write the user triages before it runs. */
export type AssistantApprovalItem = {
  /** Stable within its batch; verdicts reference it. */
  readonly id: string
  /** Primary text of the row, e.g. the material name. */
  readonly label: string
  /** Secondary line, e.g. base name and package. */
  readonly detail: string | null
  /** Every non-empty field of the pending write, in display order. */
  readonly fields: Readonly<Record<string, string>>
}

export type AssistantNetlistMatchStatus = "existing" | "new" | "ambiguous"

export type AssistantNetlistMatch = {
  readonly status: AssistantNetlistMatchStatus
  readonly materialId: string | null
  readonly currentQuantity: number | null
  readonly packageName: string | null
  readonly note: string | null
}

export type AssistantNetlistCandidate = {
  readonly id: string
  readonly fullName: string
  readonly baseName: string
  readonly variantName: string
  readonly packageName: string
  readonly description: string
  readonly deviceDetails: string
  readonly quantity: number
  readonly designators: readonly string[]
  /** Designator-level instances and their evidence, when the package supplied them. */
  readonly instances?: readonly AssistantNetlistInstance[]
  readonly needsAttention: readonly string[]
  readonly evidence: readonly string[]
  readonly match: AssistantNetlistMatch
}

export type AssistantNetlistInstance = {
  readonly designator: string
  readonly partName: string
  readonly value: string
  readonly packageName: string
  readonly quantity: number
  readonly evidence: readonly string[]
}

export type AssistantNetlistInstanceEdit = {
  readonly designator?: string
  readonly partName?: string
  readonly value?: string
  readonly packageName?: string
  readonly quantity?: number
}

/** Material snapshot carried with a netlist batch so the review can match locally. */
export type AssistantNetlistMaterial = {
  readonly id: string
  readonly fullName: string
  readonly baseName?: string | null
  readonly packageName?: string | null
  readonly currentQuantity: number
  readonly archivedAt?: string | null
}

export type AssistantNetlistBatch = {
  readonly kind: "netlist-candidates"
  readonly source: string | null
  readonly name: string
  readonly buildQuantity: number
  readonly coverage: {
    readonly format: string
    readonly formatConfidence: number
    readonly instanceCount: number
    readonly componentCount: number
    readonly declaredCount: number | null
    readonly partial: boolean
    readonly unprocessed: readonly string[]
  }
  readonly warnings: readonly string[]
  readonly items: readonly AssistantNetlistCandidate[]
  /** Optional inventory snapshot captured when the batch was built. */
  readonly materials?: readonly AssistantNetlistMaterial[]
}

/** Batch payload of an approval: what the write would create, item by item. */
export type AssistantApprovalBatch =
  | {
      readonly kind: "inventory-import"
      /** Where the rows came from, e.g. the order export filename. */
      readonly source: string | null
      readonly items: readonly AssistantApprovalItem[]
    }
  | AssistantNetlistBatch

/** Per-row verdict the user sends with a batch approval. */
export type AssistantApprovalItemDecision = "add" | "skip" | "problem"

export type AssistantApprovalAction = "write-materials" | "create-demand"

export type AssistantNetlistCandidateEdit = {
  readonly fullName?: string
  readonly baseName?: string
  readonly variantName?: string
  readonly packageName?: string
  readonly description?: string
  readonly deviceDetails?: string
  readonly quantity?: number
  readonly designators?: readonly string[]
  /** Per-instance edits, including designator-level metadata. */
  readonly instances?: readonly AssistantNetlistInstanceEdit[] | null
  readonly inboundQuantity?: number | null
}

export type AssistantApprovalItemVerdict = {
  readonly itemId: string
  /**
   * Unique row inside this review. Omitted for ordinary rows, where itemId is
   * the row key; split rows keep their source itemId and carry a distinct
   * rowId so several rows may come from one candidate.
   */
  readonly rowId?: string | null
  readonly decision: AssistantApprovalItemDecision
  /** Free text the user attached to the row; null when left empty. */
  readonly reason: string | null
  /** Netlist candidate review only: which independent write action was confirmed. */
  readonly action?: AssistantApprovalAction | null
  /** Netlist candidate review only: user edits applied before validation. */
  readonly edits?: AssistantNetlistCandidateEdit | null
  /** Netlist candidate review only: explicit acknowledgement of partial coverage. */
  readonly partialConfirmed?: boolean | null
}

/** One single-use confirmation of a write tool inside a conversation. */
export type AssistantApproval = {
  readonly id: AssistantApprovalId
  readonly conversationId: AssistantConversationId
  readonly turnId: AssistantTurnId | null
  readonly tool: string
  readonly title: string
  readonly summary: string
  /** Where the write will land, e.g. 浏览器本地 or DEVD. */
  readonly target?: string
  readonly inputDigest: string
  readonly status: AssistantApprovalStatus
  readonly createdAt: number
  readonly expiresAt: number
  readonly result?: AssistantApprovalResult
  /** DEVD revision captured when the approval was created. */
  readonly expectedRevision?: number
  /** Preview artifact returned by the write tool before confirmation. */
  readonly preview?: AssistantJsonObject | null
  /** Rows the user triages one by one; null for single-value writes. */
  readonly batch?: AssistantApprovalBatch | null
  /** Retained netlist review edits, scoped to this approval. */
  readonly reviewDraft?: unknown | null
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

export type AssistantUsageBucket = {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly reasoning: number
  readonly totalTokens: number
  readonly cost: number
}

/** Aggregated spend of one conversation or of every conversation. */
export type AssistantUsage = AssistantUsageBucket & {
  /** Number of assistant responses (model steps) that produced this spend. */
  readonly requests: number
  readonly models: Readonly<Record<string, AssistantUsageBucket>>
  readonly tools: Readonly<Record<string, AssistantUsageBucket>>
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export type AssistantAuditStatus = "ok" | "error" | "approval_required" | "denied"

/** One append-only tool record; never contains keys or full message bodies. */
export type AssistantAuditEntry = {
  readonly id: string
  readonly at: string
  /** Route conversation id when the service knows it. */
  readonly conversationId?: string
  readonly tool: string
  readonly status: AssistantAuditStatus
  readonly argumentsDigest: string
  readonly argumentsSummary: string
  readonly code?: AssistantErrorCode
  readonly revision?: number
  readonly approvalId?: string
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export type AssistantToolKind = "read" | "write"
export type AssistantToolApproval = "never" | "required"
export type AssistantToolReplay = "safe" | "unsafe"

/** Model-visible and approval-visible description of one registered tool. */
export type AssistantToolDescriptor = {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly kind: AssistantToolKind
  readonly approval: AssistantToolApproval
  readonly replay: AssistantToolReplay
  readonly parameters: AssistantJsonObject
}

// ---------------------------------------------------------------------------
// Snapshot and submissions
// ---------------------------------------------------------------------------

export type AssistantConversationRunState = "idle" | "running"

/** Projection of one conversation: harness entries plus app-owned metadata. */
export type AssistantSnapshot = {
  readonly conversationId: AssistantConversationId
  readonly sequence: number
  readonly status: AssistantConversationRunState
  readonly title: string | null
  readonly turns: readonly AssistantTurn[]
  readonly messages: readonly AssistantMessage[]
  readonly approvals: readonly AssistantApproval[]
  readonly usage: AssistantUsage
  readonly updatedAt: number
}

export type AssistantSubmission = {
  readonly conversationId: AssistantConversationId
  readonly submissionId: AssistantSubmissionId
  readonly requestId: string
}

export type AssistantTurnOutcome = {
  readonly conversationId: AssistantConversationId
  readonly submissionId: AssistantSubmissionId
  readonly status: "completed" | "failed" | "aborted"
  readonly reason: string | null
  readonly error?: AssistantError
}

export type AssistantAbortResult = {
  readonly conversationId: AssistantConversationId
  readonly aborted: boolean
}

/** One turn projected across conversations for the `/system` recent-task list. */
export type AssistantTaskSummary = {
  readonly conversationId: AssistantConversationId
  readonly conversationTitle: string | null
  readonly turnId: AssistantTurnId
  readonly status: AssistantTurnStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly modelSteps: number
  readonly toolCalls: number
  readonly error?: AssistantError
}
