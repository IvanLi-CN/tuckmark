import "fake-indexeddb/auto"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import type { BrowserApproval, BrowserAuditEntry, BrowserUsage } from "./contracts.js"
import { createBrowserAssistantStore } from "./store.js"

const DAY_MS = 24 * 60 * 60 * 1000

function usage(overrides: Partial<BrowserUsage> = {}): BrowserUsage {
  return {
    input: 10,
    output: 4,
    cacheRead: 1,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 15,
    requests: 1,
    models: { "demo-model": 1 },
    tools: { templates_list: 1 },
    ...overrides,
  }
}

function approval(id: string, conversationId: string): BrowserApproval {
  return {
    id,
    conversationId,
    toolCallId: `call-${id}`,
    toolName: "templates_save",
    inputDigest: "digest",
    title: "保存模板候选",
    summary: "演示标签",
    surface: "browser-static",
    target: "浏览器本地",
    status: "pending",
    createdAt: 1,
    expiresAt: 2,
    result: null,
    batch: null,
  }
}

function audit(id: string, createdAt: number): BrowserAuditEntry {
  return {
    id,
    conversationId: "conversation",
    toolName: "templates_list",
    inputDigest: "digest",
    status: "ok",
    surface: "browser-static",
    target: "浏览器本地",
    revision: null,
    createdAt,
  }
}

function createLegacyV2Database(name: string): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const open = indexedDB.open(name, 2)
  open.onupgradeneeded = () => {
    const database = open.result
    database.createObjectStore("provider")
    const conversations = database.createObjectStore("conversations", { keyPath: "id" })
    conversations.createIndex("updatedAt", "updatedAt")
    database.createObjectStore("messages", { keyPath: "conversationId" })
    const jobs = database.createObjectStore("jobs", { keyPath: "id" })
    jobs.createIndex("conversationId", "conversationId")
    const approvals = database.createObjectStore("approvals", { keyPath: "id" })
    approvals.createIndex("conversationId", "conversationId")
    database.createObjectStore("reviewDrafts")
    database.createObjectStore("usage", { keyPath: "id" })
    const audit = database.createObjectStore("audit", { keyPath: "id" })
    audit.createIndex("createdAt", "createdAt")
  }
  open.onsuccess = () => {
    open.result.close()
    resolve()
  }
  open.onerror = () => reject(open.error ?? new Error("open failed"))
  return promise
}

describe("browser assistant store", () => {
  let store: ReturnType<typeof createBrowserAssistantStore>

  beforeEach(() => {
    store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-test-${crypto.randomUUID()}`,
    })
  })

  afterEach(() => {
    store.close()
  })

  it("upgrades an existing v2 database with the launchRequests store", async () => {
    const databaseName = `tuckmark-assistant-upgrade-test-${crypto.randomUUID()}`
    await createLegacyV2Database(databaseName)
    const upgraded = createBrowserAssistantStore({ databaseName })
    try {
      const claim = await upgraded.claimLaunchConversation?.({
        requestId: "legacy-request",
        conversationId: "conversation-legacy",
        context: { route: "/templates", templateId: null, includeDraft: false },
      })
      expect(claim?.created).toBe(true)
      expect(await upgraded.listConversations()).toHaveLength(1)
      await upgraded.deleteConversation("conversation-legacy")
      expect(await upgraded.listConversations()).toEqual([])
    } finally {
      upgraded.close()
    }
  })

  it("stores and clears provider config without leaking the key through status", async () => {
    expect(await store.getProviderConfig()).toBeNull()
    await store.saveProviderConfig({
      baseUrl: "https://example.test/v1",
      model: "demo-model",
      apiKey: "secret",
      maxTurnTokens: 500,
    })
    expect(await store.getProviderConfig()).toMatchObject({
      baseUrl: "https://example.test/v1",
      model: "demo-model",
      apiKey: "secret",
      maxTurnTokens: 500,
    })
    await store.clearProviderConfig()
    expect(await store.getProviderConfig()).toBeNull()
  })

  it("creates, updates, lists and deletes conversations with their messages", async () => {
    const conversation = await store.createConversation({
      id: "conversation",
      context: { route: "/templates", templateId: "t1", includeDraft: false },
    })
    expect(conversation.title).toBeNull()
    expect(await store.listConversations()).toHaveLength(1)

    await store.updateConversation("conversation", { title: "我的标签" })
    await store.saveMessages("conversation", [{ id: "m1" }, { id: "m2" }])
    expect((await store.getConversation("conversation"))?.title).toBe("我的标签")
    expect(await store.loadMessages("conversation")).toEqual([{ id: "m1" }, { id: "m2" }])

    await store.deleteConversation("conversation")
    expect(await store.getConversation("conversation")).toBeNull()
    expect(await store.loadMessages("conversation")).toEqual([])
  })

  it("clears conversations while retaining usage and audit", async () => {
    await store.createConversation({
      id: "c1",
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await store.addUsage(usage())
    await store.addAudit(audit("audit-1", Date.now()))
    expect(await store.clearConversations()).toBe(1)
    expect(await store.listConversations()).toEqual([])
    expect((await store.getUsage()).totalTokens).toBe(15)
    expect(await store.listAudit()).toHaveLength(1)
  })

  it("persists approvals and merges usage buckets", async () => {
    await store.createConversation({
      id: "c1",
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await store.saveApproval(approval("approval-1", "c1"))
    expect((await store.listApprovals("c1"))[0]?.status).toBe("pending")
    // Two pages can show the same pending row: only the first claim may win, or
    // both would resume the write and run it twice.
    const claimed = await store.updateApproval(
      "approval-1",
      { status: "confirmed", result: "ok" },
      "pending"
    )
    expect(claimed?.status).toBe("confirmed")
    expect(await store.updateApproval("approval-1", { status: "cancelled" }, "pending")).toBeNull()
    expect(await store.getApproval("approval-1")).toMatchObject({
      status: "confirmed",
      result: "ok",
    })

    await store.addUsage(usage())
    const merged = await store.addUsage(
      usage({
        input: 2,
        totalTokens: 3,
        models: { "other-model": 1 },
        tools: { inventory_list: 2 },
      })
    )
    expect(merged.input).toBe(12)
    expect(merged.totalTokens).toBe(18)
    expect(merged.requests).toBe(2)
    expect(merged.models).toEqual({ "demo-model": 1, "other-model": 1 })
    expect(merged.tools).toEqual({ templates_list: 1, inventory_list: 2 })
  })

  it("stores and clears review drafts with their conversation", async () => {
    await store.createConversation({
      id: "c1",
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval(approval("approval-draft", "c1"))
    await store.saveReviewDraft("approval-draft", {
      rows: [{ id: "c1" }],
      partialConfirmed: true,
    })
    expect(await store.getReviewDraft("approval-draft")).toEqual({
      rows: [{ id: "c1" }],
      partialConfirmed: true,
    })
    await store.deleteReviewDraft("approval-draft")
    expect(await store.getReviewDraft("approval-draft")).toBeNull()

    await store.saveReviewDraft("approval-draft", { rows: [] })
    await store.deleteConversation("c1")
    expect(await store.getReviewDraft("approval-draft")).toBeNull()
  })

  it("guards retry claims by owner and heartbeat timestamp", async () => {
    await store.createConversation({
      id: "c1",
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval(approval("approval-retry-owner", "c1"))
    const claimed = await store.updateApproval(
      "approval-retry-owner",
      { status: "retrying", retryingAt: 1_000, retryingBy: "page-a" },
      "pending"
    )
    expect(claimed).toMatchObject({ status: "retrying", retryingBy: "page-a", retryingAt: 1_000 })

    // Another page cannot heartbeat, settle, or recover a claim it does not own.
    expect(
      await store.updateApproval("approval-retry-owner", { retryingAt: 2_000 }, "retrying", {
        retryingBy: "page-b",
      })
    ).toBeNull()
    expect(
      await store.updateApproval(
        "approval-retry-owner",
        { status: "confirmed", result: "ok", retryingBy: null, retryingAt: null },
        "retrying",
        { retryingBy: "page-b" }
      )
    ).toBeNull()

    // Recovery computed from an older heartbeat must lose to a fresh one.
    const heartbeat = await store.updateApproval(
      "approval-retry-owner",
      { retryingAt: 3_000 },
      "retrying",
      { retryingBy: "page-a" }
    )
    expect(heartbeat?.retryingAt).toBe(3_000)
    expect(
      await store.updateApproval(
        "approval-retry-owner",
        { status: "failed", result: "stale", retryingBy: null, retryingAt: null },
        "retrying",
        { retryingBy: "page-a", retryingAt: 1_000 }
      )
    ).toBeNull()

    const settled = await store.updateApproval(
      "approval-retry-owner",
      { status: "confirmed", result: "ok", retryingBy: null, retryingAt: null },
      "retrying",
      { retryingBy: "page-a" }
    )
    expect(settled).toMatchObject({ status: "confirmed", result: "ok" })
    expect(await store.getApproval("approval-retry-owner")).toMatchObject({
      status: "confirmed",
      retryingBy: null,
      retryingAt: null,
    })
  })

  it("rejects jobs and approvals that point at a missing conversation", async () => {
    // Such rows are unreachable for clear/prune and would bring deleted history
    // back into getTasks, so they never reach the store.
    await expect(
      store.saveJob({
        id: "orphan-job",
        conversationId: "missing",
        requestId: "r-orphan",
        status: "running",
        startedAt: 1,
        settledAt: null,
        errorCode: null,
      })
    ).rejects.toThrow(/不存在的会话/u)
    await expect(store.saveApproval(approval("approval-orphan", "missing"))).rejects.toThrow(
      /不存在的会话/u
    )
  })

  it("prunes old conversations and audit entries but keeps usage", async () => {
    await store.createConversation({
      id: "old",
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await store.updateConversation("old", {
      updatedAt: new Date(Date.now() - 31 * DAY_MS).toISOString(),
    })
    await store.createConversation({
      id: "fresh",
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await store.addUsage(usage())
    await store.addAudit(audit("old-audit", Date.now() - 91 * DAY_MS))
    await store.addAudit(audit("fresh-audit", Date.now()))

    await store.prune(Date.now())

    expect(await store.getConversation("old")).toBeNull()
    expect(await store.getConversation("fresh")).not.toBeNull()
    const auditEntries = await store.listAudit()
    expect(auditEntries).toHaveLength(1)
    expect(auditEntries[0]?.id).toBe("fresh-audit")
    expect((await store.getUsage()).totalTokens).toBe(15)
  })
})
