/**
 * `AssistantHarness` — the only module that imports pi-durable.
 *
 * One conversation owns one JSONL storage directory, so one harness session
 * exists per conversation. The harness owns turns, tasks, messages, tool calls
 * and usage; this adapter owns opening, submitting, aborting, projecting a
 * snapshot and aggregating usage.
 *
 * Nothing here installs harness `CodingTools`: the registry holds only the
 * injected business catalog.
 */
import type { Context } from "@earendil-works/chord"
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import type { AssistantMessage as PiAssistantMessage } from "@earendil-works/pi-ai"
import { createModels, type MutableModels } from "@earendil-works/pi-ai/models"
import { contentText } from "@earendil-works/pi-ai/utils/text"
import {
  type AgentChange,
  AssistantEntry,
  type Conversation,
  ConversationBusy,
  createRegistry,
  type EntryRecord,
  Harness,
  type Harness as HarnessInstance,
  type HarnessSettings,
  type LiveState,
  type ModelRef,
  type Registry,
  type SubmissionId,
  ToolResultEntry,
  type UsageState,
  UserEntry,
} from "@earendil-works/pi-durable"

import type {
  AssistantAbortResult,
  AssistantConversationId,
  AssistantConversationMeta,
  AssistantError,
  AssistantErrorCode,
  AssistantJsonObject,
  AssistantMessage,
  AssistantMessagePart,
  AssistantProviderConfig,
  AssistantResult,
  AssistantSnapshot,
  AssistantSubmission,
  AssistantToolDescriptor,
  AssistantTurn,
  AssistantTurnOutcome,
  AssistantTurnStatus,
  AssistantUsage,
  AssistantUsageBucket,
} from "./contracts.js"
import {
  ASSISTANT_PROVIDER_ID,
  classifyProviderErrorMessage,
  createOpenAICompletionsProvider,
} from "./provider.js"
import {
  type AssistantLayout,
  assertConversationId,
  conversationExists,
  listConversationIds,
  openConversationStorage,
  readConversationMeta,
  resolveAssistantLayout,
  writeConversationMeta,
} from "./storage.js"
import { type AssistantTool, createAssistantToolCatalog } from "./tools.js"

export type AssistantProviderSource =
  | AssistantProviderConfig
  | (() => AssistantProviderConfig | undefined | Promise<AssistantProviderConfig | undefined>)

export type AssistantHarnessOptions = {
  /** Assistant root (for example `.tuckmark`) or a pre-resolved layout. */
  readonly layout: AssistantLayout | string
  /** Provider configuration, or a resolver read on every request. */
  readonly provider: AssistantProviderSource
  readonly providerId?: string
  /** Business tools; empty by default. Coding tools are rejected by the catalog. */
  readonly tools?: readonly AssistantTool[]
  /** System instructions of every conversation. */
  readonly instructions?: string
  /** Per-request provider timeout; defaults to two minutes. */
  readonly streamTimeoutMs?: number
  readonly now?: () => number
}

export type AssistantSubmitInput = {
  readonly conversationId: AssistantConversationId
  readonly requestId: string
  readonly content: string
  readonly whenBusy?: "steer" | "followUp" | "reject"
}

type ConversationRuntime = {
  readonly id: string
  readonly harness: HarnessInstance
  readonly conversation: Conversation
}

type TurnDraft = {
  id: string
  status: AssistantTurnStatus
  userMessageId: string
  assistantMessageIds: string[]
  createdAt: number
  updatedAt: number
  modelSteps: number
  toolCalls: number
  settledAt: number | null
  error: AssistantError | undefined
}

const DEFAULT_STREAM_TIMEOUT_MS = 120_000
const TITLE_LENGTH = 24

export class AssistantHarness {
  readonly #layout: AssistantLayout
  readonly #resolveProvider: () => Promise<AssistantProviderConfig | undefined>
  readonly #models: MutableModels
  readonly #registry: Registry
  readonly #settings: HarnessSettings
  readonly #providerId: string
  readonly #descriptors: readonly AssistantToolDescriptor[]
  readonly #instructions: string | undefined
  readonly #now: () => number
  readonly #runtimes = new Map<string, ConversationRuntime>()
  readonly #opening = new Map<string, Promise<ConversationRuntime>>()
  #modelRef: ModelRef | undefined
  #closed = false

  private constructor(options: AssistantHarnessOptions) {
    this.#layout =
      typeof options.layout === "string" ? resolveAssistantLayout(options.layout) : options.layout
    const source = options.provider
    this.#resolveProvider = async () => (typeof source === "function" ? await source() : source)
    this.#providerId = options.providerId ?? ASSISTANT_PROVIDER_ID
    this.#instructions = options.instructions
    this.#now = options.now ?? Date.now
    this.#models = createModels()
    this.#registry = createRegistry()
    const catalog = createAssistantToolCatalog(options.tools ?? [])
    this.#descriptors = catalog.descriptors
    if (catalog.extension !== undefined) {
      this.#registry.install(catalog.extension)
    }
    this.#settings = {
      retry: { enabled: false },
      stream: {
        maxRetries: 0,
        timeoutMs: options.streamTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS,
      },
      toolExecution: "sequential",
      compaction: { enabled: false },
    }
  }

  /** Open the assistant over `options.layout`, installing the provider when configured. */
  static async open(options: AssistantHarnessOptions): Promise<AssistantHarness> {
    const harness = new AssistantHarness(options)
    await harness.reconfigure()
    return harness
  }

  /** Registered tool descriptors, in registration order. */
  get toolDescriptors(): readonly AssistantToolDescriptor[] {
    return this.#descriptors
  }

  /** Conversations currently open in this process. */
  get openConversationIds(): readonly string[] {
    return [...this.#runtimes.keys()]
  }

  /**
   * Re-read the provider configuration and apply it to open conversations.
   *
   * Called after `/system` saves new settings so the change applies without a
   * restart. A missing configuration leaves the harness open but unusable for
   * new submissions; history stays readable.
   */
  async reconfigure(context: Context = BACKGROUND_CONTEXT): Promise<void> {
    const config = await this.#resolveProvider()
    if (config === undefined) {
      this.#models.clearProviders()
      this.#modelRef = undefined
      return
    }
    const modelRef: ModelRef = { provider: this.#providerId, modelId: config.model }
    this.#models.setProvider(
      createOpenAICompletionsProvider({
        providerId: this.#providerId,
        model: config.model,
        resolve: this.#resolveProvider,
      })
    )
    this.#modelRef = modelRef
    for (const runtime of this.#runtimes.values()) {
      await runtime.conversation.configure({ model: modelRef }, context)
    }
  }

  /**
   * Durably admit one user message and start its run.
   *
   * The same `requestId` submitted twice returns the existing submission and
   * writes one user message, because idempotency lives in the harness.
   */
  async submit(
    input: AssistantSubmitInput,
    context: Context = BACKGROUND_CONTEXT
  ): Promise<AssistantResult<AssistantSubmission>> {
    if (input.content.trim().length === 0) {
      return failure("invalid-request", "The message is empty")
    }
    if (this.#modelRef === undefined) {
      return failure(
        "provider-unconfigured",
        "Configure an OpenAI-compatible provider before sending a message"
      )
    }
    let runtime: ConversationRuntime
    try {
      runtime = await this.#openRuntime(input.conversationId, context)
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
    try {
      const submission = await runtime.conversation.submit(
        {
          type: "input",
          content: input.content,
          requestId: input.requestId,
          ...(input.whenBusy === undefined ? {} : { whenBusy: input.whenBusy }),
        },
        context
      )
      await this.#touchConversationMeta(input.conversationId, input.content)
      return {
        ok: true,
        value: {
          conversationId: input.conversationId,
          submissionId: String(submission.id),
          requestId: input.requestId,
        },
      }
    } catch (error) {
      if (error instanceof ConversationBusy) {
        return failure("invalid-request", "The conversation is busy")
      }
      return failure("storage-error", messageOf(error))
    }
  }

  /** Wait for one admitted submission to settle, including after a reopen. */
  async waitForTurn(
    conversationId: AssistantConversationId,
    submissionId: string,
    context: Context = BACKGROUND_CONTEXT
  ): Promise<AssistantResult<AssistantTurnOutcome>> {
    let runtime: ConversationRuntime
    try {
      runtime = await this.#openRuntime(conversationId, context)
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
    const parsedSubmissionId = parseSubmissionId(submissionId)
    if (parsedSubmissionId === undefined) {
      return failure("invalid-request", `Invalid submission id "${submissionId}"`)
    }
    const submission = await runtime.harness.submission(parsedSubmissionId, context)
    if (submission === undefined) {
      return failure("invalid-request", `Unknown submission "${submissionId}"`)
    }
    const settled = await submission.wait(context)
    if (settled.status === "done") {
      return {
        ok: true,
        value: { conversationId, submissionId, status: "completed", reason: null },
      }
    }
    if (settled.reason === "aborted") {
      return {
        ok: true,
        value: { conversationId, submissionId, status: "aborted", reason: settled.reason },
      }
    }
    const snapshot = await this.snapshot(conversationId, context)
    const lastTurn = snapshot.ok ? snapshot.value.turns.at(-1) : undefined
    return {
      ok: true,
      value: {
        conversationId,
        submissionId,
        status: "failed",
        reason: settled.reason,
        error: lastTurn?.error ?? {
          code: "provider-invalid-response",
          message: settled.reason,
          retryable: true,
        },
      },
    }
  }

  /**
   * Resume unfinished work of one conversation after a process restart.
   *
   * Reopening storage alone never starts the scheduler; the server calls this
   * when a conversation becomes visible so an interrupted read-only turn
   * continues. Write tools are not replayed by the harness.
   */
  async resume(
    conversationId: AssistantConversationId,
    context: Context = BACKGROUND_CONTEXT
  ): Promise<AssistantResult<{ readonly conversationId: AssistantConversationId }>> {
    let runtime: ConversationRuntime
    try {
      runtime = await this.#openRuntime(conversationId, context)
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
    try {
      runtime.harness.resume()
      return { ok: true, value: { conversationId } }
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
  }

  /** Abort the conversation's running work and withdraw its queued inputs. */
  async abort(
    conversationId: AssistantConversationId,
    context: Context = BACKGROUND_CONTEXT
  ): Promise<AssistantResult<AssistantAbortResult>> {
    if (!(await conversationExists(this.#layout, conversationId))) {
      return failure("conversation-not-found", `Conversation "${conversationId}" does not exist`)
    }
    let runtime: ConversationRuntime
    try {
      runtime = await this.#openRuntime(conversationId, context)
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
    try {
      await runtime.conversation.abort(context)
      return { ok: true, value: { conversationId, aborted: true } }
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
  }

  /**
   * Project one conversation from its harness entries.
   *
   * The read is side-effect free: it never starts the scheduler, so opening a
   * conversation cannot resume or replay work.
   */
  async snapshot(
    conversationId: AssistantConversationId,
    context: Context = BACKGROUND_CONTEXT
  ): Promise<AssistantResult<AssistantSnapshot>> {
    if (!(await conversationExists(this.#layout, conversationId))) {
      return failure("conversation-not-found", `Conversation "${conversationId}" does not exist`)
    }
    let runtime: ConversationRuntime
    try {
      runtime = await this.#openRuntime(conversationId, context)
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
    try {
      const view = await runtime.conversation.viewState(context)
      try {
        const entries = view.value.entries
        const live = view.value.docs["pi.live"] as LiveState | undefined
        const running = live?.run !== undefined
        const messages = entries.flatMap(toAssistantMessage)
        const turns = buildTurns(entries, running)
        const usage = toAssistantUsage(
          await runtime.harness.usage(context),
          countModelSteps(entries)
        )
        const meta = await readConversationMeta(this.#layout, conversationId)
        return {
          ok: true,
          value: {
            conversationId,
            sequence: entries.length,
            status: running ? "running" : "idle",
            title: meta?.title ?? null,
            turns,
            messages,
            approvals: [],
            usage,
            updatedAt: this.#now(),
          },
        }
      } finally {
        view.dispose()
      }
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
  }

  /**
   * Usage of one conversation, or of every conversation on disk.
   *
   * The aggregate opens every conversation directory sequentially and closes
   * it again; conversations already open in this process reuse their session.
   */
  async usage(
    conversationId?: AssistantConversationId,
    context: Context = BACKGROUND_CONTEXT
  ): Promise<AssistantResult<AssistantUsage>> {
    try {
      if (conversationId !== undefined) {
        const runtime = await this.#openRuntime(conversationId, context)
        return {
          ok: true,
          value: await this.#usageOf(runtime, context),
        }
      }
      let total = emptyUsage()
      for (const id of await listConversationIds(this.#layout)) {
        const runtime = this.#runtimes.get(id)
        if (runtime !== undefined) {
          total = addUsage(total, await this.#usageOf(runtime, context))
          continue
        }
        total = addUsage(total, await this.#usageFromDisk(id, context))
      }
      return { ok: true, value: total }
    } catch (error) {
      return failure("storage-error", messageOf(error))
    }
  }

  /** Close every open conversation session. */
  async close(context: Context = BACKGROUND_CONTEXT): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    const runtimes = [...this.#runtimes.values()]
    this.#runtimes.clear()
    await Promise.allSettled(runtimes.map((runtime) => runtime.harness.close(context)))
  }

  async #openRuntime(conversationId: string, context: Context): Promise<ConversationRuntime> {
    if (this.#closed) throw new Error("AssistantHarness is closed")
    assertConversationId(conversationId)
    const existing = this.#runtimes.get(conversationId)
    if (existing !== undefined) return existing
    const pending = this.#opening.get(conversationId)
    if (pending !== undefined) return pending
    const opening = this.#createRuntime(conversationId, context)
    this.#opening.set(conversationId, opening)
    try {
      const runtime = await opening
      this.#runtimes.set(conversationId, runtime)
      return runtime
    } finally {
      this.#opening.delete(conversationId)
    }
  }

  async #createRuntime(conversationId: string, context: Context): Promise<ConversationRuntime> {
    const storage = await openConversationStorage(this.#layout, conversationId, context)
    const harness = await Harness.open(
      storage,
      { models: this.#models, registry: this.#registry, settings: this.#settings },
      context
    )
    const modelRef = this.#modelRef
    const agent: AgentChange = {
      ...(modelRef === undefined ? {} : { model: modelRef }),
      ...(this.#instructions === undefined ? {} : { instructions: this.#instructions }),
    }
    const hasAgent = modelRef !== undefined || this.#instructions !== undefined
    const conversation = await harness.root(context, hasAgent ? { agent } : undefined)
    const resolved = await conversation.agent(context)
    if (this.#instructions !== undefined && resolved.instructions !== this.#instructions) {
      await conversation.configure({ instructions: this.#instructions }, context)
    }
    const resolvedModel = resolved.model
    if (
      modelRef !== undefined &&
      (resolvedModel === undefined ||
        resolvedModel.provider !== modelRef.provider ||
        resolvedModel.modelId !== modelRef.modelId)
    ) {
      await conversation.configure({ model: modelRef }, context)
    }
    return { id: conversationId, harness, conversation }
  }

  async #usageOf(runtime: ConversationRuntime, context: Context): Promise<AssistantUsage> {
    const view = await runtime.conversation.context(context)
    return toAssistantUsage(await runtime.harness.usage(context), countModelSteps(view.entries))
  }

  async #usageFromDisk(conversationId: string, context: Context): Promise<AssistantUsage> {
    const storage = await openConversationStorage(this.#layout, conversationId, context)
    const harness = await Harness.open(
      storage,
      { models: this.#models, registry: this.#registry, settings: this.#settings },
      context
    )
    try {
      const conversation = await harness.root(context)
      const view = await conversation.context(context)
      return toAssistantUsage(await harness.usage(context), countModelSteps(view.entries))
    } finally {
      await harness.close(context).catch(() => undefined)
    }
  }

  async #touchConversationMeta(conversationId: string, content: string): Promise<void> {
    const nowIso = new Date(this.#now()).toISOString()
    const existing = await readConversationMeta(this.#layout, conversationId)
    const meta: AssistantConversationMeta =
      existing === undefined
        ? {
            schema: "tuckmark.assistant-conversation.v1",
            id: conversationId,
            title: titleFrom(content),
            createdAt: nowIso,
            updatedAt: nowIso,
            status: "active",
            context: { route: "", templateId: null, includeDraft: false },
          }
        : {
            ...existing,
            title: existing.title ?? titleFrom(content),
            updatedAt: nowIso,
          }
    await writeConversationMeta(this.#layout, conversationId, meta)
  }
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

function toAssistantMessage(entry: EntryRecord): AssistantMessage[] {
  const message = entry.model?.[0]
  if (message === undefined) return []
  if (UserEntry.is(entry) && message.role === "user") {
    return [
      {
        id: String(entry.id),
        role: "user",
        status: "complete",
        parts: [{ type: "text", text: contentText(message.content) }],
        createdAt: message.timestamp,
      },
    ]
  }
  if (AssistantEntry.is(entry) && message.role === "assistant") {
    const parts = message.content.flatMap(toAssistantPart)
    const error = errorFromAssistantMessage(message)
    return [
      {
        id: String(entry.id),
        role: "assistant",
        status:
          message.stopReason === "error"
            ? "failed"
            : message.stopReason === "aborted"
              ? "aborted"
              : "complete",
        parts,
        createdAt: message.timestamp,
        ...(error === undefined ? {} : { error }),
      },
    ]
  }
  if (ToolResultEntry.is(entry) && message.role === "toolResult") {
    return [
      {
        id: String(entry.id),
        role: "tool",
        status: "complete",
        parts: [
          {
            type: "tool-result",
            toolCallId: message.toolCallId,
            name: message.toolName,
            isError: message.isError,
            text: contentText(message.content),
          },
        ],
        createdAt: message.timestamp,
      },
    ]
  }
  return []
}

function toAssistantPart(block: PiAssistantMessage["content"][number]): AssistantMessagePart[] {
  if (block.type === "text") {
    return [{ type: "text", text: block.text }]
  }
  if (block.type === "toolCall") {
    return [
      {
        type: "tool-call",
        id: block.id,
        name: block.name,
        arguments: block.arguments as unknown as AssistantJsonObject,
      },
    ]
  }
  return []
}

function errorFromAssistantMessage(message: PiAssistantMessage): AssistantError | undefined {
  if (message.stopReason === "aborted") {
    return {
      code: "interrupted",
      message: "The turn was aborted",
      retryable: true,
    }
  }
  if (message.errorMessage === undefined) return undefined
  const classified = classifyProviderErrorMessage(message.errorMessage)
  return {
    code: classified.code,
    message: classified.detail,
    retryable: classified.code !== "provider-auth" && classified.code !== "provider-unconfigured",
  }
}

function buildTurns(entries: readonly EntryRecord[], running: boolean): AssistantTurn[] {
  const drafts: TurnDraft[] = []
  let current: TurnDraft | undefined
  for (const entry of entries) {
    if (UserEntry.is(entry)) {
      const message = entry.model?.[0]
      const timestamp = message?.role === "user" ? message.timestamp : 0
      current = {
        id: String(entry.id),
        status: "queued",
        userMessageId: String(entry.id),
        assistantMessageIds: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        modelSteps: 0,
        toolCalls: 0,
        settledAt: null,
        error: undefined,
      }
      drafts.push(current)
      continue
    }
    if (current === undefined) continue
    const message = entry.model?.[0]
    if (AssistantEntry.is(entry) && message?.role === "assistant") {
      current.assistantMessageIds.push(String(entry.id))
      current.modelSteps += 1
      current.toolCalls += message.content.filter((block) => block.type === "toolCall").length
      current.updatedAt = message.timestamp
      if (message.stopReason === "error") {
        current.status = "failed"
        current.error = errorFromAssistantMessage(message) ?? {
          code: "provider-invalid-response",
          message: message.errorMessage ?? "The model request failed",
          retryable: true,
        }
        current.settledAt = message.timestamp
      } else if (message.stopReason === "aborted") {
        current.status = "aborted"
        current.error = errorFromAssistantMessage(message)
        current.settledAt = message.timestamp
      } else if (message.stopReason === "toolUse" || message.stopReason === "pending") {
        current.status = "running"
      } else {
        current.status = "completed"
        current.settledAt = message.timestamp
      }
      continue
    }
    if (ToolResultEntry.is(entry) && message?.role === "toolResult") {
      current.updatedAt = message.timestamp
    }
  }

  const last = drafts.at(-1)
  for (const draft of drafts) {
    const isLast = draft === last
    if (running && isLast) {
      draft.status = "running"
      draft.settledAt = null
      draft.error = undefined
      continue
    }
    if (draft.status === "queued") {
      draft.status = "aborted"
      draft.settledAt = draft.updatedAt
      draft.error = {
        code: "interrupted",
        message: "The turn was withdrawn before it produced an answer",
        retryable: true,
      }
      continue
    }
    if (draft.status === "running") {
      draft.status = "failed"
      draft.settledAt = draft.updatedAt
      draft.error = {
        code: "interrupted",
        message: "The run ended before the turn completed",
        retryable: true,
      }
    }
  }

  return drafts.map((draft) => ({
    id: draft.id,
    status: draft.status,
    userMessageId: draft.userMessageId,
    assistantMessageIds: draft.assistantMessageIds,
    job: {
      id: draft.id,
      status: draft.status,
      modelSteps: draft.modelSteps,
      toolCalls: draft.toolCalls,
      startedAt: draft.createdAt,
      settledAt: draft.settledAt,
    },
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    ...(draft.error === undefined ? {} : { error: draft.error }),
  }))
}

function countModelSteps(entries: readonly EntryRecord[]): number {
  return entries.filter((entry) => AssistantEntry.is(entry)).length
}

// ---------------------------------------------------------------------------
// Usage aggregation
// ---------------------------------------------------------------------------

type UsageLike = {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly reasoning?: number
  readonly totalTokens: number
  readonly cost: { readonly total: number }
}

function toAssistantUsage(state: UsageState, requests: number): AssistantUsage {
  const models: Record<string, AssistantUsageBucket> = {}
  const tools: Record<string, AssistantUsageBucket> = {}
  let total = emptyBucket()
  for (const [key, usage] of Object.entries(state.models)) {
    const bucket = bucketFromUsage(usage as UsageLike)
    models[key] = bucket
    total = addBucket(total, bucket)
  }
  for (const [key, usage] of Object.entries(state.tools)) {
    const bucket = bucketFromUsage(usage as UsageLike)
    tools[key] = bucket
    total = addBucket(total, bucket)
  }
  return { ...total, requests, models, tools }
}

function bucketFromUsage(usage: UsageLike): AssistantUsageBucket {
  return {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    reasoning: usage.reasoning ?? 0,
    totalTokens: usage.totalTokens,
    cost: usage.cost.total,
  }
}

function emptyUsage(): AssistantUsage {
  return {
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
}

function addUsage(total: AssistantUsage, next: AssistantUsage): AssistantUsage {
  const models: Record<string, AssistantUsageBucket> = { ...total.models }
  for (const [key, bucket] of Object.entries(next.models)) {
    models[key] = addBucket(models[key] ?? emptyBucket(), bucket)
  }
  const tools: Record<string, AssistantUsageBucket> = { ...total.tools }
  for (const [key, bucket] of Object.entries(next.tools)) {
    tools[key] = addBucket(tools[key] ?? emptyBucket(), bucket)
  }
  return {
    input: total.input + next.input,
    output: total.output + next.output,
    cacheRead: total.cacheRead + next.cacheRead,
    cacheWrite: total.cacheWrite + next.cacheWrite,
    reasoning: total.reasoning + next.reasoning,
    totalTokens: total.totalTokens + next.totalTokens,
    cost: total.cost + next.cost,
    requests: total.requests + next.requests,
    models,
    tools,
  }
}

function addBucket(total: AssistantUsageBucket, next: AssistantUsageBucket): AssistantUsageBucket {
  return {
    input: total.input + next.input,
    output: total.output + next.output,
    cacheRead: total.cacheRead + next.cacheRead,
    cacheWrite: total.cacheWrite + next.cacheWrite,
    reasoning: total.reasoning + next.reasoning,
    totalTokens: total.totalTokens + next.totalTokens,
    cost: total.cost + next.cost,
  }
}

function emptyBucket(): AssistantUsageBucket {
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseSubmissionId(value: string): SubmissionId | undefined {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? (parsed as SubmissionId) : undefined
}

function failure<T>(
  code: AssistantErrorCode,
  message: string,
  retryable = false
): AssistantResult<T> {
  return { ok: false, error: { code, message, retryable } }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function titleFrom(content: string): string {
  const normalized = content.trim().replace(/\s+/g, " ")
  return normalized.length <= TITLE_LENGTH ? normalized : `${normalized.slice(0, TITLE_LENGTH)}…`
}
