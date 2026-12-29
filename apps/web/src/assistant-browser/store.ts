import type {
  BrowserApproval,
  BrowserApprovalRetryGuard,
  BrowserAssistantStore,
  BrowserAuditEntry,
  BrowserConversation,
  BrowserJob,
  BrowserLaunchRequest,
  BrowserProviderConfig,
  BrowserUsage,
} from "./contracts.js"

const DEFAULT_DATABASE_NAME = "tuckmark-assistant"
const DATABASE_VERSION = 2
const CONVERSATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const CONVERSATION_LIMIT = 200
const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const AUDIT_LIMIT = 2000

const EMPTY_USAGE: BrowserUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  totalTokens: 0,
  requests: 0,
  models: {},
  tools: {},
}

type StoreName =
  | "provider"
  | "conversations"
  | "launchRequests"
  | "messages"
  | "jobs"
  | "approvals"
  | "reviewDrafts"
  | "usage"
  | "audit"

type MessageRecord = {
  conversationId: string
  messages: unknown[]
  /** Assistant messages the user interrupted; each keeps its partial text. */
  abortedMessageIds?: string[]
}

type UsageRecord = BrowserUsage & { id: "usage" }

function request<T>(source: IDBRequest<T>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  source.onsuccess = () => resolve(source.result)
  source.onerror = () => reject(source.error ?? new Error("IndexedDB request failed."))
  return promise
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  transaction.oncomplete = () => resolve()
  transaction.onerror = () =>
    reject(transaction.error ?? new Error("IndexedDB transaction failed."))
  transaction.onabort = () =>
    reject(transaction.error ?? new Error("IndexedDB transaction aborted."))
  return promise
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function normalizeUsage(value: unknown): BrowserUsage {
  const record = asRecord(value)
  const models = asRecord(record.models)
  const tools = asRecord(record.tools)
  const number = (key: string) =>
    typeof record[key] === "number" && Number.isFinite(record[key]) ? (record[key] as number) : 0
  return {
    input: number("input"),
    output: number("output"),
    cacheRead: number("cacheRead"),
    cacheWrite: number("cacheWrite"),
    reasoning: number("reasoning"),
    totalTokens: number("totalTokens"),
    requests: number("requests"),
    models: Object.fromEntries(
      Object.entries(models).map(([key, count]) => [key, Number(count) || 0])
    ),
    tools: Object.fromEntries(
      Object.entries(tools).map(([key, count]) => [key, Number(count) || 0])
    ),
  }
}

function mergeUsage(current: BrowserUsage, delta: BrowserUsage): BrowserUsage {
  const mergeMap = (
    left: Readonly<Record<string, number>>,
    right: Readonly<Record<string, number>>
  ) => {
    const merged: Record<string, number> = { ...left }
    for (const [key, value] of Object.entries(right)) {
      merged[key] = (merged[key] ?? 0) + value
    }
    return merged
  }
  return {
    input: current.input + delta.input,
    output: current.output + delta.output,
    cacheRead: current.cacheRead + delta.cacheRead,
    cacheWrite: current.cacheWrite + delta.cacheWrite,
    reasoning: current.reasoning + delta.reasoning,
    totalTokens: current.totalTokens + delta.totalTokens,
    requests: current.requests + delta.requests,
    models: mergeMap(current.models, delta.models),
    tools: mergeMap(current.tools, delta.tools),
  }
}

export type BrowserStoreOptions = {
  databaseName?: string
  indexedDB?: IDBFactory
}

class IndexedDbAssistantStore implements BrowserAssistantStore {
  private readonly databaseName: string
  private readonly factory: IDBFactory
  private databasePromise: Promise<IDBDatabase> | null = null

  constructor(options: BrowserStoreOptions = {}) {
    this.databaseName = options.databaseName ?? DEFAULT_DATABASE_NAME
    this.factory = options.indexedDB ?? globalThis.indexedDB
    if (!this.factory) {
      throw new Error("IndexedDB is not available in this browser.")
    }
  }

  private open(): Promise<IDBDatabase> {
    if (this.databasePromise) return this.databasePromise
    const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>()
    const open = this.factory.open(this.databaseName, DATABASE_VERSION)
    open.onupgradeneeded = () => {
      const database = open.result
      if (!database.objectStoreNames.contains("provider")) {
        database.createObjectStore("provider")
      }
      if (!database.objectStoreNames.contains("conversations")) {
        const conversations = database.createObjectStore("conversations", { keyPath: "id" })
        conversations.createIndex("updatedAt", "updatedAt")
      }
      if (!database.objectStoreNames.contains("launchRequests")) {
        const launchRequests = database.createObjectStore("launchRequests", {
          keyPath: "requestId",
        })
        launchRequests.createIndex("conversationId", "conversationId")
      }
      if (!database.objectStoreNames.contains("messages")) {
        database.createObjectStore("messages", { keyPath: "conversationId" })
      }
      if (!database.objectStoreNames.contains("jobs")) {
        const jobs = database.createObjectStore("jobs", { keyPath: "id" })
        jobs.createIndex("conversationId", "conversationId")
      }
      if (!database.objectStoreNames.contains("approvals")) {
        const approvals = database.createObjectStore("approvals", { keyPath: "id" })
        approvals.createIndex("conversationId", "conversationId")
      }
      if (!database.objectStoreNames.contains("reviewDrafts")) {
        database.createObjectStore("reviewDrafts")
      }
      if (!database.objectStoreNames.contains("usage")) {
        database.createObjectStore("usage", { keyPath: "id" })
      }
      if (!database.objectStoreNames.contains("audit")) {
        const audit = database.createObjectStore("audit", { keyPath: "id" })
        audit.createIndex("createdAt", "createdAt")
      }
    }
    // A blocked upgrade or a transient open failure must not stay cached: the
    // blocking tab can close, and the next call must retry instead of reusing a
    // permanently rejected promise.
    const fail = (error: unknown) => {
      if (this.databasePromise === promise) this.databasePromise = null
      reject(error instanceof Error ? error : new Error("IndexedDB open failed."))
    }
    open.onsuccess = () => {
      const database = open.result
      // A bump of DATABASE_VERSION can only upgrade once every open connection
      // lets go; without this a background tab pins the old version and the
      // retried open below stays blocked forever.
      database.onversionchange = () => database.close()
      resolve(database)
    }
    open.onerror = () => fail(open.error)
    open.onblocked = () => fail(new Error("IndexedDB upgrade is blocked by another tab."))
    this.databasePromise = promise
    return this.databasePromise
  }

  private async store(
    name: StoreName,
    mode: IDBTransactionMode = "readonly"
  ): Promise<{ store: IDBObjectStore; transaction: IDBTransaction }> {
    const database = await this.open()
    const transaction = database.transaction(name, mode)
    return { store: transaction.objectStore(name), transaction }
  }

  async getProviderConfig(): Promise<BrowserProviderConfig | null> {
    const { store, transaction } = await this.store("provider")
    const value = await request(store.get("config"))
    await transactionDone(transaction)
    return (value as BrowserProviderConfig | undefined) ?? null
  }

  async saveProviderConfig(config: BrowserProviderConfig): Promise<void> {
    const { store, transaction } = await this.store("provider", "readwrite")
    store.put(config, "config")
    await transactionDone(transaction)
  }

  async clearProviderConfig(): Promise<void> {
    const { store, transaction } = await this.store("provider", "readwrite")
    store.delete("config")
    await transactionDone(transaction)
  }

  async listConversations(): Promise<BrowserConversation[]> {
    const { store, transaction } = await this.store("conversations")
    const values = (await request(store.getAll())) as BrowserConversation[]
    await transactionDone(transaction)
    return [...values].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  async getConversation(id: string): Promise<BrowserConversation | null> {
    const { store, transaction } = await this.store("conversations")
    const value = await request(store.get(id))
    await transactionDone(transaction)
    return (value as BrowserConversation | undefined) ?? null
  }

  async createConversation(input: {
    id: string
    context: BrowserConversation["context"]
    title?: string | null
  }): Promise<BrowserConversation> {
    const now = new Date().toISOString()
    const conversation: BrowserConversation = {
      schema: "tuckmark.assistant-conversation.v1",
      id: input.id,
      title: input.title ?? null,
      createdAt: now,
      updatedAt: now,
      context: input.context,
    }
    const { store, transaction } = await this.store("conversations", "readwrite")
    // A second conversation with the same id would take over the first one's
    // messages, jobs and approvals; refuse instead of overwriting.
    const existing = await request(store.get(input.id))
    if (existing !== undefined) {
      transaction.abort()
      throw new Error(`对话 ${input.id} 已存在。`)
    }
    store.put(conversation)
    await transactionDone(transaction)
    return conversation
  }

  async claimLaunchConversation(input: {
    requestId: string
    conversationId: string
    context: BrowserConversation["context"]
    title?: string | null
  }): Promise<{ conversation: BrowserConversation; created: boolean }> {
    const database = await this.open()
    const transaction = database.transaction(["launchRequests", "conversations"], "readwrite")
    const launchRequests = transaction.objectStore("launchRequests")
    const conversations = transaction.objectStore("conversations")
    const existing = (await request(launchRequests.get(input.requestId))) as
      | BrowserLaunchRequest
      | undefined
    if (existing) {
      const existingConversation = (await request(conversations.get(existing.conversationId))) as
        | BrowserConversation
        | undefined
      if (existingConversation) {
        await transactionDone(transaction)
        return { conversation: existingConversation, created: false }
      }
      launchRequests.delete(input.requestId)
    }
    const idConflict = await request(conversations.getKey(input.conversationId))
    if (idConflict !== undefined) {
      transaction.abort()
      throw new Error(`对话 ${input.conversationId} 已存在。`)
    }
    const now = new Date().toISOString()
    const conversation: BrowserConversation = {
      schema: "tuckmark.assistant-conversation.v1",
      id: input.conversationId,
      title: input.title ?? null,
      createdAt: now,
      updatedAt: now,
      context: input.context,
    }
    conversations.put(conversation)
    launchRequests.put({
      requestId: input.requestId,
      conversationId: conversation.id,
      createdAt: Date.now(),
    } satisfies BrowserLaunchRequest)
    await transactionDone(transaction)
    return { conversation, created: true }
  }

  async getLaunchRequest(requestId: string): Promise<BrowserLaunchRequest | null> {
    const { store, transaction } = await this.store("launchRequests")
    const value = await request(store.get(requestId))
    await transactionDone(transaction)
    return (value as BrowserLaunchRequest | undefined) ?? null
  }

  async updateConversation(
    id: string,
    patch: Partial<Pick<BrowserConversation, "title" | "updatedAt" | "context">>
  ): Promise<BrowserConversation | null> {
    const { store, transaction } = await this.store("conversations", "readwrite")
    const existing = (await request(store.get(id))) as BrowserConversation | undefined
    if (!existing) {
      await transactionDone(transaction)
      return null
    }
    const next: BrowserConversation = {
      ...existing,
      ...patch,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    }
    store.put(next)
    await transactionDone(transaction)
    return next
  }

  async deleteConversation(id: string): Promise<void> {
    const database = await this.open()
    const transaction = database.transaction(
      ["conversations", "launchRequests", "messages", "jobs", "approvals", "reviewDrafts"],
      "readwrite"
    )
    transaction.objectStore("conversations").delete(id)
    const launchKeys = (await request(
      transaction.objectStore("launchRequests").index("conversationId").getAllKeys(id)
    )) as IDBValidKey[]
    for (const key of launchKeys) transaction.objectStore("launchRequests").delete(key)
    transaction.objectStore("messages").delete(id)
    const jobKeys = (await request(
      transaction.objectStore("jobs").index("conversationId").getAllKeys(id)
    )) as IDBValidKey[]
    for (const key of jobKeys) transaction.objectStore("jobs").delete(key)
    const approvalKeys = (await request(
      transaction.objectStore("approvals").index("conversationId").getAllKeys(id)
    )) as IDBValidKey[]
    for (const key of approvalKeys) transaction.objectStore("approvals").delete(key)
    for (const key of approvalKeys) transaction.objectStore("reviewDrafts").delete(key)
    await transactionDone(transaction)
  }

  async clearConversations(): Promise<number> {
    const database = await this.open()
    // One transaction: per-conversation deletes let a conversation created in
    // another tab survive a clear that already reported success.
    const transaction = database.transaction(
      ["conversations", "launchRequests", "messages", "jobs", "approvals", "reviewDrafts"],
      "readwrite"
    )
    const conversations = transaction.objectStore("conversations")
    const ids = (await request(conversations.getAllKeys())) as IDBValidKey[]
    conversations.clear()
    transaction.objectStore("launchRequests").clear()
    transaction.objectStore("messages").clear()
    transaction.objectStore("jobs").clear()
    transaction.objectStore("approvals").clear()
    transaction.objectStore("reviewDrafts").clear()
    await transactionDone(transaction)
    return ids.length
  }

  async loadMessages(conversationId: string): Promise<unknown[]> {
    const { store, transaction } = await this.store("messages")
    const value = (await request(store.get(conversationId))) as MessageRecord | undefined
    await transactionDone(transaction)
    return value?.messages ?? []
  }

  async loadMessageRecord(conversationId: string): Promise<{
    messages: unknown[]
    abortedMessageIds: string[]
  }> {
    const { store, transaction } = await this.store("messages")
    const value = (await request(store.get(conversationId))) as MessageRecord | undefined
    await transactionDone(transaction)
    return {
      messages: value?.messages ?? [],
      abortedMessageIds: value?.abortedMessageIds ?? [],
    }
  }

  async saveMessages(
    conversationId: string,
    messages: readonly unknown[],
    abortedMessageIds: readonly string[] = []
  ): Promise<void> {
    const database = await this.open()
    const transaction = database.transaction(["messages", "conversations"], "readwrite")
    const record: MessageRecord = {
      conversationId,
      messages: [...messages],
      abortedMessageIds: [...abortedMessageIds],
    }
    const conversation = (await request(
      transaction.objectStore("conversations").get(conversationId)
    )) as BrowserConversation | undefined
    // A deleted conversation must not come back as an orphaned message row
    // that no clear or prune can reach.
    if (!conversation) {
      transaction.abort()
      throw new Error(`对话 ${conversationId} 不存在，消息未保存。`)
    }
    transaction.objectStore("messages").put(record)
    transaction.objectStore("conversations").put({
      ...conversation,
      updatedAt: new Date().toISOString(),
    })
    await transactionDone(transaction)
  }

  async saveJob(job: BrowserJob): Promise<void> {
    const database = await this.open()
    const transaction = database.transaction(["conversations", "jobs"], "readwrite")
    const conversation = await request(
      transaction.objectStore("conversations").getKey(job.conversationId)
    )
    if (conversation === undefined) {
      // A job without its conversation is out of reach for clear/prune and
      // would reappear in getTasks after the history was deleted.
      throw new Error(`作业引用了不存在的会话 ${job.conversationId}。`)
    }
    transaction.objectStore("jobs").put(job)
    await transactionDone(transaction)
  }

  async claimJob(job: BrowserJob): Promise<{ job: BrowserJob; claimed: boolean }> {
    const database = await this.open()
    const transaction = database.transaction(["conversations", "jobs"], "readwrite")
    const conversation = await request(
      transaction.objectStore("conversations").getKey(job.conversationId)
    )
    if (conversation === undefined) {
      transaction.abort()
      throw new Error(`作业引用了不存在的会话 ${job.conversationId}。`)
    }
    const jobs = transaction.objectStore("jobs")
    const existing = (await request(
      jobs.index("conversationId").getAll(job.conversationId)
    )) as BrowserJob[]
    const blockingRequest = existing.find(
      (entry) =>
        entry.requestId === job.requestId &&
        entry.status !== "failed" &&
        entry.status !== "aborted" &&
        entry.status !== "interrupted"
    )
    if (blockingRequest) {
      await transactionDone(transaction)
      return { job: blockingRequest, claimed: false }
    }
    jobs.put(job)
    await transactionDone(transaction)
    return { job, claimed: true }
  }

  async getJob(id: string): Promise<BrowserJob | null> {
    const { store, transaction } = await this.store("jobs")
    const value = await request(store.get(id))
    await transactionDone(transaction)
    return (value as BrowserJob | undefined) ?? null
  }

  async listJobs(conversationId: string): Promise<BrowserJob[]> {
    const { store, transaction } = await this.store("jobs")
    const values = (await request(
      store.index("conversationId").getAll(conversationId)
    )) as BrowserJob[]
    await transactionDone(transaction)
    return [...values].sort((left, right) => right.startedAt - left.startedAt)
  }

  async saveApproval(approval: BrowserApproval): Promise<void> {
    const database = await this.open()
    const transaction = database.transaction(["conversations", "approvals"], "readwrite")
    const conversation = await request(
      transaction.objectStore("conversations").getKey(approval.conversationId)
    )
    if (conversation === undefined) {
      throw new Error(`审批引用了不存在的会话 ${approval.conversationId}。`)
    }
    transaction.objectStore("approvals").put(approval)
    await transactionDone(transaction)
  }

  async getApproval(id: string): Promise<BrowserApproval | null> {
    const { store, transaction } = await this.store("approvals")
    const value = await request(store.get(id))
    await transactionDone(transaction)
    return (value as BrowserApproval | undefined) ?? null
  }

  async listApprovals(conversationId: string): Promise<BrowserApproval[]> {
    const { store, transaction } = await this.store("approvals")
    const values = (await request(
      store.index("conversationId").getAll(conversationId)
    )) as BrowserApproval[]
    await transactionDone(transaction)
    return [...values].sort((left, right) => left.createdAt - right.createdAt)
  }

  async updateApproval(
    id: string,
    patch: Partial<
      Pick<BrowserApproval, "status" | "result" | "retried" | "retryingAt" | "retryingBy">
    >,
    expectedStatus?: BrowserApproval["status"],
    guard?: BrowserApprovalRetryGuard
  ): Promise<BrowserApproval | null> {
    const { store, transaction } = await this.store("approvals", "readwrite")
    const existing = (await request(store.get(id))) as BrowserApproval | undefined
    // The read and the write share one transaction, so two pages cannot both
    // see "pending" and both claim the same approval.
    if (
      !existing ||
      (expectedStatus !== undefined && existing.status !== expectedStatus) ||
      (guard?.retryingBy !== undefined && (existing.retryingBy ?? null) !== guard.retryingBy) ||
      (guard?.retryingAt !== undefined && (existing.retryingAt ?? null) !== guard.retryingAt)
    ) {
      await transactionDone(transaction)
      return null
    }
    const next = { ...existing, ...patch }
    store.put(next)
    await transactionDone(transaction)
    return next
  }

  async saveReviewDraft(approvalId: string, draft: unknown): Promise<void> {
    const database = await this.open()
    const transaction = database.transaction(["approvals", "reviewDrafts"], "readwrite")
    const approval = await request(transaction.objectStore("approvals").getKey(approvalId))
    if (approval === undefined) {
      await transactionDone(transaction)
      return
    }
    transaction.objectStore("reviewDrafts").put(draft, approvalId)
    await transactionDone(transaction)
  }

  async getReviewDraft(approvalId: string): Promise<unknown | null> {
    const { store, transaction } = await this.store("reviewDrafts")
    const value = await request(store.get(approvalId))
    await transactionDone(transaction)
    return value ?? null
  }

  async deleteReviewDraft(approvalId: string): Promise<void> {
    const { store, transaction } = await this.store("reviewDrafts", "readwrite")
    store.delete(approvalId)
    await transactionDone(transaction)
  }

  async clearReviewDrafts(): Promise<void> {
    const { store, transaction } = await this.store("reviewDrafts", "readwrite")
    store.clear()
    await transactionDone(transaction)
  }

  async getUsage(): Promise<BrowserUsage> {
    const { store, transaction } = await this.store("usage")
    const value = (await request(store.get("usage"))) as UsageRecord | undefined
    await transactionDone(transaction)
    return normalizeUsage(value)
  }

  async addUsage(delta: BrowserUsage): Promise<BrowserUsage> {
    const { store, transaction } = await this.store("usage", "readwrite")
    const existing = (await request(store.get("usage"))) as UsageRecord | undefined
    const next = mergeUsage(normalizeUsage(existing), delta)
    store.put({ id: "usage", ...next } satisfies UsageRecord)
    await transactionDone(transaction)
    return next
  }

  async listAudit(): Promise<BrowserAuditEntry[]> {
    const { store, transaction } = await this.store("audit")
    const values = (await request(store.getAll())) as BrowserAuditEntry[]
    await transactionDone(transaction)
    return [...values].sort((left, right) => right.createdAt - left.createdAt)
  }

  async addAudit(entry: BrowserAuditEntry): Promise<void> {
    const database = await this.open()
    const transaction = database.transaction("audit", "readwrite")
    const store = transaction.objectStore("audit")
    store.put(entry)
    const values = (await request(store.getAll())) as BrowserAuditEntry[]
    if (values.length > AUDIT_LIMIT) {
      const oldest = values
        .sort((left, right) => left.createdAt - right.createdAt)
        .slice(0, values.length - AUDIT_LIMIT)
      for (const entry of oldest) store.delete(entry.id)
    }
    await transactionDone(transaction)
  }

  async prune(now: number): Promise<void> {
    const conversations = await this.listConversations()
    const expired = conversations.filter(
      (conversation) => now - Date.parse(conversation.updatedAt) > CONVERSATION_RETENTION_MS
    )
    const remaining = conversations.filter((conversation) => !expired.includes(conversation))
    const overLimit = remaining.slice(CONVERSATION_LIMIT)
    for (const conversation of [...expired, ...overLimit]) {
      await this.deleteConversation(conversation.id)
    }

    const database = await this.open()
    const transaction = database.transaction("audit", "readwrite")
    const audit = transaction.objectStore("audit")
    const entries = (await request(audit.getAll())) as BrowserAuditEntry[]
    for (const entry of entries) {
      if (now - entry.createdAt > AUDIT_RETENTION_MS) {
        audit.delete(entry.id)
      }
    }
    await transactionDone(transaction)
  }

  close(): void {
    if (!this.databasePromise) return
    void this.databasePromise.then((database) => database.close())
    this.databasePromise = null
  }
}

export function createBrowserAssistantStore(
  options: BrowserStoreOptions = {}
): BrowserAssistantStore {
  return new IndexedDbAssistantStore(options)
}

export { EMPTY_USAGE }
