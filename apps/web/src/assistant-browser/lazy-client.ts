import type {
  AssistantAbortResult,
  AssistantApproval,
  AssistantApprovalItemVerdict,
  AssistantAuditEntry,
  AssistantConfigTestResult,
  AssistantConfigView,
  AssistantConversationContext,
  AssistantConversationMeta,
  AssistantSnapshot,
  AssistantSubmission,
  AssistantTaskSummary,
  AssistantUsage,
} from "@tuckmark/assistant"

import type {
  AssistantApprovalDecision,
  AssistantClient,
  AssistantConfigInput,
  AssistantLaunchInput,
  AssistantLaunchResult,
  AssistantStatus,
  AssistantSubmitInput,
  AssistantSubmitOptions,
} from "../assistant-client.js"
import type { BrowserAssistantClient } from "./client.js"
import type { AssistantSurface } from "./contracts.js"
import type { AssistantToolRuntime } from "./tools.js"

export type LazyBrowserAssistantClientOptions = {
  surface: AssistantSurface
  createRuntime: () => AssistantToolRuntime
}

export class LazyBrowserAssistantClient implements AssistantClient {
  private readonly surface: AssistantSurface
  private readonly createRuntime: () => AssistantToolRuntime
  private clientPromise: Promise<BrowserAssistantClient> | null = null

  constructor(options: LazyBrowserAssistantClientOptions) {
    this.surface = options.surface
    this.createRuntime = options.createRuntime
  }

  private getClient(): Promise<BrowserAssistantClient> {
    if (this.clientPromise) return this.clientPromise
    const pending = this.openClient()
    this.clientPromise = pending
    // A blocked store or a failed chunk load must not poison the surface for
    // the life of the page: the next call retries instead of rethrowing. The
    // identity check matters because `close()` can clear the field while this
    // open is still in flight, and the newer attempt it started must survive
    // this one's failure.
    void pending.catch(() => {
      if (this.clientPromise === pending) {
        this.clientPromise = null
      }
    })
    return pending
  }

  private async openClient(): Promise<BrowserAssistantClient> {
    const { BrowserAssistantClient } = await import("./client.js")
    const client = new BrowserAssistantClient({
      surface: this.surface,
      toolRuntime: this.createRuntime(),
    })
    try {
      await client.markInterruptedJobs()
    } catch (error) {
      // The client holds a store connection; an open that fails here must not
      // leave it behind for the rest of the page's life.
      client.close()
      throw error
    }
    return client
  }

  async getStatus(): Promise<AssistantStatus> {
    return await (await this.getClient()).getStatus()
  }

  async getConfig(): Promise<AssistantConfigView> {
    return await (await this.getClient()).getConfig()
  }

  async saveConfig(input: AssistantConfigInput): Promise<AssistantConfigView> {
    return await (await this.getClient()).saveConfig(input)
  }

  async clearConfig(): Promise<void> {
    await (await this.getClient()).clearConfig()
  }

  async testConfig(input?: AssistantConfigInput): Promise<AssistantConfigTestResult> {
    return await (await this.getClient()).testConfig(input)
  }

  async listModels(input?: AssistantConfigInput): Promise<string[]> {
    return await (await this.getClient()).listModels(input)
  }

  async listConversations(): Promise<AssistantConversationMeta[]> {
    return await (await this.getClient()).listConversations()
  }

  async createConversation(input: {
    context: AssistantConversationContext
  }): Promise<AssistantConversationMeta> {
    return await (await this.getClient()).createConversation(input)
  }

  async launchConversation(input: AssistantLaunchInput): Promise<AssistantLaunchResult> {
    return await (await this.getClient()).launchConversation(input)
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await (await this.getClient()).deleteConversation(conversationId)
  }

  async clearConversations(): Promise<{ deleted: number }> {
    return await (await this.getClient()).clearConversations()
  }

  async getSnapshot(conversationId: string): Promise<AssistantSnapshot> {
    return await (await this.getClient()).getSnapshot(conversationId)
  }

  async submitMessage(
    conversationId: string,
    input: AssistantSubmitInput,
    options?: AssistantSubmitOptions
  ): Promise<AssistantSubmission> {
    return await (await this.getClient()).submitMessage(conversationId, input, options)
  }

  async stop(conversationId: string): Promise<AssistantAbortResult> {
    return await (await this.getClient()).stop(conversationId)
  }

  async confirmApproval(
    conversationId: string,
    approvalId: string,
    decision: AssistantApprovalDecision,
    verdicts: readonly AssistantApprovalItemVerdict[] = []
  ): Promise<AssistantApproval> {
    return await (await this.getClient()).confirmApproval(
      conversationId,
      approvalId,
      decision,
      verdicts
    )
  }

  async retryApproval(
    conversationId: string,
    approvalId: string,
    verdicts: readonly AssistantApprovalItemVerdict[] = []
  ): Promise<AssistantApproval> {
    const client = await this.getClient()
    if (!client.retryApproval) {
      throw new Error("当前助手不支持重试该审批。")
    }
    return await client.retryApproval(conversationId, approvalId, verdicts)
  }

  async saveReviewDraft(conversationId: string, approvalId: string, draft: unknown): Promise<void> {
    const client = await this.getClient()
    await client.saveReviewDraft?.(conversationId, approvalId, draft)
  }

  async getUsage(): Promise<AssistantUsage> {
    return await (await this.getClient()).getUsage()
  }

  async getTasks(): Promise<AssistantTaskSummary[]> {
    return await (await this.getClient()).getTasks()
  }

  async getAudit(): Promise<AssistantAuditEntry[]> {
    return await (await this.getClient()).getAudit()
  }

  subscribeSnapshot(
    conversationId: string,
    onSnapshot: (snapshot: AssistantSnapshot) => void,
    onError: (error: unknown) => void
  ): () => void {
    let unsubscribe: (() => void) | null = null
    let closed = false
    void this.getClient()
      .then((client) => {
        if (closed) return
        unsubscribe = client.subscribeSnapshot(conversationId, onSnapshot, onError)
      })
      .catch(onError)
    return () => {
      closed = true
      unsubscribe?.()
    }
  }

  close(): void {
    const pending = this.clientPromise
    this.clientPromise = null
    void pending?.then(
      (client) => client.close(),
      // The open's own caller handles its rejection; closing during teardown
      // must not add an unhandled one.
      () => {}
    )
  }
}
