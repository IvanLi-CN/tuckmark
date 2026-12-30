import "fake-indexeddb/auto"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { ApiClient } from "../api-client.js"
import { BrowserAssistantClient } from "./client.js"
import type { BrowserAssistantStore } from "./contracts.js"
import { createBrowserAssistantStore } from "./store.js"

/** Waits until every job of the conversation holds a terminal status. */
async function settledJobs(
  store: BrowserAssistantStore,
  conversationId: string
): Promise<Awaited<ReturnType<BrowserAssistantStore["listJobs"]>>> {
  const deadline = Date.now() + 2000
  for (;;) {
    const jobs = await store.listJobs(conversationId)
    if (jobs.every((job) => job.status !== "running" && job.status !== "queued")) return jobs
    if (Date.now() > deadline) return jobs
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const apiClient = {
  listTemplates: async () => [],
  listPrinters: async () => [],
  probePrinter: async () => {
    throw new Error("not used")
  },
  getSyncState: async () => {
    throw new Error("not used")
  },
  mergeSyncState: async () => {
    throw new Error("not used")
  },
  previewTemplate: async () => {
    throw new Error("not used")
  },
  previewCanvas: async () => {
    throw new Error("not used")
  },
  previewSafeText: async () => {
    throw new Error("not used")
  },
  printArtifact: async () => {
    throw new Error("not used")
  },
  printTemplate: async () => {
    throw new Error("not used")
  },
  printCanvas: async () => {
    throw new Error("not used")
  },
  printSafeText: async () => {
    throw new Error("not used")
  },
  readArtifactData: async () => {
    throw new Error("not used")
  },
} satisfies ApiClient

function stubLocalStorage(): Map<string, string> {
  const data = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    get length() {
      return data.size
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, String(value))
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
    clear: () => {
      data.clear()
    },
  })
  return data
}

describe("browser assistant client", () => {
  let client: BrowserAssistantClient | null = null

  afterEach(() => {
    client?.close()
    client = null
    vi.unstubAllGlobals()
  })

  it("persists provider config and maps it to browser status", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-client-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })

    expect((await client.getStatus()).configured).toBe(false)
    const saved = await client.saveConfig({
      baseUrl: "https://example.test/v1",
      model: "demo-model",
      apiKey: "secret",
      maxTurnTokens: 400,
    })
    expect(saved.configured).toBe(true)
    expect(saved.apiKeyConfigured).toBe(true)
    expect(saved.source).toBe("file")
    const status = await client.getStatus()
    expect(status.providerHost).toBe("example.test")
    expect(status.model).toBe("demo-model")
  })

  it("requires a fresh API key when baseUrl changes", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-client-key-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: "https://example.test/v1",
      model: "demo-model",
      apiKey: "secret",
      maxTurnTokens: null,
    })

    await expect(
      client.saveConfig({
        baseUrl: "https://other.test/v1",
        model: "demo-model",
        maxTurnTokens: null,
      })
    ).rejects.toMatchObject({ code: "invalid-request" })
    expect(await store.getProviderConfig()).toMatchObject({
      baseUrl: "https://example.test/v1",
      apiKey: "secret",
    })

    const testResult = await client.testConfig({
      baseUrl: "https://other.test/v1",
      model: "demo-model",
    })
    expect(testResult).toMatchObject({ ok: false, code: "invalid-request" })
    expect(testResult.message).toContain("API Key")

    await expect(
      client.listModels({ baseUrl: "https://other.test/v1", model: "demo-model" })
    ).rejects.toMatchObject({ code: "invalid-request" })

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "model-a" }] }),
    }))
    vi.stubGlobal("fetch", fetchMock)
    expect(
      await client.listModels({ baseUrl: "https://example.test/v1", model: "demo-model" })
    ).toEqual(["model-a"])
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/v1/models",
      expect.objectContaining({ headers: { Authorization: "Bearer secret" } })
    )

    await client.saveConfig({
      baseUrl: "https://other.test/v1",
      model: "demo-model",
      apiKey: "new-secret",
      maxTurnTokens: null,
    })
    expect(await store.getProviderConfig()).toMatchObject({
      baseUrl: "https://other.test/v1",
      apiKey: "new-secret",
    })
  })

  it("discloses update targets in approval summaries", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-client-summary-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    const pkg = {
      schema: "tuckmark.user-template-package.v1",
      id: "unit-label",
      name: "标签",
      canvas: { width: 100, height: 50 },
      fields: [],
      elements: [],
    }
    await store.saveMessages(conversation.id, [
      {
        id: "assistant-summary",
        role: "assistant",
        parts: [
          {
            type: "tool-templates_save",
            toolCallId: "call-template-update",
            state: "approval-requested",
            input: { templateId: "tpl-1", package: pkg },
            approval: { id: "approval-template-update" },
          },
          {
            type: "tool-templates_save",
            toolCallId: "call-template-new",
            state: "approval-requested",
            input: { package: { ...pkg, name: "新标签" } },
            approval: { id: "approval-template-new" },
          },
          {
            type: "tool-inventory_create_demand_draft",
            toolCallId: "call-demand-update",
            state: "approval-requested",
            input: {
              demandId: "demand-1",
              name: "控制板",
              lines: [{ fullName: "A", quantity: 1 }],
            },
            approval: { id: "approval-demand-update" },
          },
          {
            type: "tool-inventory_create_demand_draft",
            toolCallId: "call-demand-new",
            state: "approval-requested",
            input: { name: "新需求", lines: [{ fullName: "A", quantity: 1 }] },
            approval: { id: "approval-demand-new" },
          },
        ],
      },
    ])
    const snapshot = await client.getSnapshot(conversation.id)
    const summary = (id: string) =>
      snapshot.approvals.find((approval) => approval.id === id)?.summary ?? ""
    expect(summary("approval-template-update")).toContain("更新模板 tpl-1")
    expect(summary("approval-template-new")).toContain("新建模板")
    expect(summary("approval-demand-update")).toContain("更新需求草稿 demand-1")
    expect(summary("approval-demand-new")).toContain("新建需求草稿")
  })

  it("drops expired review drafts from snapshots and IndexedDB", async () => {
    const storage = stubLocalStorage()
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-client-draft-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    const conversation = await client.createConversation({
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    const now = Date.now()
    const approval = (id: string, status: "pending" | "failed", expiresAt: number) => ({
      id,
      conversationId: conversation.id,
      toolCallId: `call-${id}`,
      toolName: "inventory_netlist_candidates",
      inputDigest: "digest",
      title: "网表候选审核",
      summary: "控制板",
      surface: "browser-static" as const,
      target: "浏览器本地",
      status,
      createdAt: now - 60_000,
      expiresAt,
      result: null,
      batch: null,
    })
    await store.saveApproval(approval("expired-pending", "pending", now - 1))
    await store.saveApproval(approval("expired-failed", "failed", now - 1))
    await store.saveApproval(approval("active-pending", "pending", now + 60_000))
    await store.saveReviewDraft("expired-pending", { rows: ["old"] })
    await store.saveReviewDraft("expired-failed", { rows: ["old-failed"] })
    await store.saveReviewDraft("active-pending", { rows: ["keep"] })
    storage.set("tuckmark.assistant.netlist-review.expired-pending", "{}")
    storage.set("tuckmark.assistant.netlist-review.expired-failed", "{}")
    storage.set("tuckmark.assistant.netlist-review.active-pending", "{}")

    const snapshot = await client.getSnapshot(conversation.id)
    expect(snapshot.approvals.find((entry) => entry.id === "expired-pending")?.status).toBe(
      "expired"
    )
    expect(
      snapshot.approvals.find((entry) => entry.id === "expired-pending")?.reviewDraft
    ).toBeNull()
    expect(
      snapshot.approvals.find((entry) => entry.id === "expired-failed")?.reviewDraft
    ).toBeNull()
    expect(snapshot.approvals.find((entry) => entry.id === "active-pending")?.reviewDraft).toEqual({
      rows: ["keep"],
    })
    expect(await store.getReviewDraft("expired-pending")).toBeNull()
    expect(await store.getReviewDraft("expired-failed")).toBeNull()
    expect(await store.getReviewDraft("active-pending")).toEqual({ rows: ["keep"] })
    expect(storage.has("tuckmark.assistant.netlist-review.expired-pending")).toBe(false)
    expect(storage.has("tuckmark.assistant.netlist-review.expired-failed")).toBe(false)
    expect(storage.has("tuckmark.assistant.netlist-review.active-pending")).toBe(true)
  })

  it("maps the approval target into snapshots", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-target-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "server-http",
      toolRuntime: {
        surface: "server-http",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    const conversation = await client.createConversation({
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-target",
      conversationId: conversation.id,
      toolCallId: "call-target",
      toolName: "inventory_import_materials",
      inputDigest: "digest",
      title: "批量导入物料",
      summary: "2 行",
      surface: "server-http",
      target: "DEVD",
      status: "pending",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      result: null,
      batch: null,
    })
    const snapshot = await client.getSnapshot(conversation.id)
    expect(snapshot.approvals[0]?.target).toBe("DEVD")
  })

  it("clears the local review draft when an approval is cancelled", async () => {
    const storage = stubLocalStorage()
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-cancel-draft-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    const conversation = await client.createConversation({
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-cancel-draft",
      conversationId: conversation.id,
      toolCallId: "call-cancel-draft",
      toolName: "inventory_netlist_candidates",
      inputDigest: "digest",
      title: "网表候选审核",
      summary: "控制板",
      surface: "browser-static",
      target: "浏览器本地",
      status: "pending",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      result: null,
      batch: null,
    })
    await store.saveReviewDraft("approval-cancel-draft", { rows: [] })
    const key = "tuckmark.assistant.netlist-review.approval-cancel-draft"
    storage.set(key, "{}")
    await client.getSnapshot(conversation.id)
    const internals = client as unknown as {
      runtimes: Map<
        string,
        Promise<{ chat: { addToolApprovalResponse: (input: unknown) => Promise<void> } }>
      >
    }
    const runtime = await internals.runtimes.get(conversation.id)
    if (!runtime) throw new Error("missing runtime")
    runtime.chat.addToolApprovalResponse = async () => undefined

    const result = await client.confirmApproval(conversation.id, "approval-cancel-draft", "cancel")
    expect(result.status).toBe("cancelled")
    expect(storage.has(key)).toBe(false)
    expect(await store.getReviewDraft("approval-cancel-draft")).toBeNull()
  })

  it("maps denied audits and output-denied tool parts instead of dropping them", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-denied-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await store.saveMessages(conversation.id, [
      { id: "user-denied", role: "user", parts: [{ type: "text", text: "保存" }] },
      {
        id: "assistant-denied",
        role: "assistant",
        parts: [
          {
            type: "tool-templates_save",
            toolCallId: "call-denied",
            state: "output-denied",
            input: { package: { name: "标签" } },
            approval: { id: "approval-denied", approved: false, reason: "不要写入" },
          },
        ],
      },
    ])
    await store.addAudit({
      id: "audit-denied",
      conversationId: conversation.id,
      toolName: "templates_save",
      inputDigest: "digest",
      status: "denied",
      surface: "browser-static",
      target: "浏览器本地",
      revision: null,
      createdAt: Date.now(),
    })

    const snapshot = await client.getSnapshot(conversation.id)
    expect(snapshot.approvals[0]?.status).toBe("cancelled")
    const resultPart = snapshot.messages[1]?.parts.find((part) => part.type === "tool-result")
    expect(resultPart).toMatchObject({
      toolCallId: "call-denied",
      name: "templates_save",
      isError: true,
    })
    expect(resultPart?.text).toContain("不要写入")
    const audit = await client.getAudit()
    expect(audit[0]?.status).toBe("denied")
  })

  it("does not overwrite a concurrently confirmed approval when expiring it", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-client-expiry-race-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-expired-race",
      conversationId: conversation.id,
      toolCallId: "call-expired-race",
      toolName: "templates_save",
      inputDigest: "digest",
      title: "保存模板候选",
      summary: "候选",
      surface: "browser-static",
      target: "浏览器本地",
      status: "pending",
      createdAt: Date.now() - 60_000,
      expiresAt: Date.now() - 1,
      result: null,
      batch: null,
    })
    const original = store.updateApproval.bind(store)
    let raced = false
    store.updateApproval = async (id, patch, expectedStatus, guard) => {
      if (!raced && patch.status === "expired") {
        raced = true
        await original(id, { status: "confirmed", result: "raced" }, "pending")
      }
      return await original(id, patch, expectedStatus, guard)
    }

    const approval = await client.confirmApproval(
      conversation.id,
      "approval-expired-race",
      "confirm"
    )
    expect(approval.status).toBe("confirmed")
    expect(await store.getApproval("approval-expired-race")).toMatchObject({
      status: "confirmed",
      result: "raced",
    })
  })

  it("does not roll a concurrent confirmation back to pending when the approval response fails", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-client-rollback-race-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-rollback",
      conversationId: conversation.id,
      toolCallId: "call-rollback",
      toolName: "templates_save",
      inputDigest: "digest",
      title: "保存模板候选",
      summary: "候选",
      surface: "browser-static",
      target: "浏览器本地",
      status: "pending",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      result: null,
      batch: null,
    })
    await client.getSnapshot(conversation.id)
    const internals = client as unknown as {
      runtimes: Map<
        string,
        Promise<{ chat: { addToolApprovalResponse: (input: unknown) => Promise<void> } }>
      >
    }
    const runtime = await internals.runtimes.get(conversation.id)
    if (!runtime) throw new Error("missing runtime")
    runtime.chat.addToolApprovalResponse = async () => {
      throw new Error("stream unavailable")
    }
    const original = store.updateApproval.bind(store)
    let raced = false
    store.updateApproval = async (id, patch, expectedStatus, guard) => {
      if (!raced && patch.status === "pending") {
        raced = true
        await original(id, { status: "confirmed", result: "raced" }, "cancelled")
      }
      return await original(id, patch, expectedStatus, guard)
    }

    await expect(
      client.confirmApproval(conversation.id, "approval-rollback", "cancel")
    ).rejects.toMatchObject({ code: "service-unavailable" })
    expect(await store.getApproval("approval-rollback")).toMatchObject({
      status: "confirmed",
      result: "raced",
    })
  })

  it("assumes the configured model supports vision without a separate flag", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-vision-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await client.saveConfig({
      baseUrl: "https://example.test/v1",
      model: "vision-model",
      apiKey: "secret",
      maxTurnTokens: null,
    })
    expect((await client.getStatus()).capabilities?.vision).toBe(true)
    expect(await client.getConfig()).not.toHaveProperty("supportsVision")
  })

  it("creates a conversation and returns an empty snapshot before generation", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-client-test-${crypto.randomUUID()}`,
    })
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })

    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    expect(await client.listConversations()).toHaveLength(1)
    const snapshot = await client.getSnapshot(conversation.id)
    expect(snapshot.status).toBe("idle")
    expect(snapshot.messages).toEqual([])
    expect(snapshot.approvals).toEqual([])
    await client.deleteConversation(conversation.id)
    expect(await client.listConversations()).toEqual([])
  })
})

describe("browser assistant job interruption scope", () => {
  it("interrupts only stale jobs from the same tab", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-scope-test-${crypto.randomUUID()}`,
    })
    const client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      tabId: "tab-a",
      pageId: "new-page",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    try {
      await store.createConversation({
        id: "conversation",
        context: { route: "/templates", templateId: null, includeDraft: false },
      })
      const job = (id: string, tabId: string, pageId: string) => ({
        id,
        conversationId: "conversation",
        requestId: id,
        tabId,
        pageId,
        status: "running" as const,
        startedAt: 1,
        settledAt: null,
        errorCode: null,
      })
      await store.saveJob(job("same-old", "tab-a", "old-page"))
      await store.saveJob(job("other-tab", "tab-b", "old-page"))
      await store.saveJob(job("same-current", "tab-a", "new-page"))
      expect(await client.markInterruptedJobs()).toBe(1)
      expect((await store.getJob("same-old"))?.status).toBe("interrupted")
      expect((await store.getJob("other-tab"))?.status).toBe("running")
      expect((await store.getJob("same-current"))?.status).toBe("running")
    } finally {
      client.close()
    }
  })
})

describe("browser assistant storage errors", () => {
  it("retries a settled request id as its own job", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-test-${crypto.randomUUID()}`,
    })
    const client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    try {
      const conversation = await client.createConversation({
        context: { route: "/templates", templateId: null, includeDraft: false },
      })
      await store.saveJob({
        id: "retry-1",
        conversationId: conversation.id,
        requestId: "retry-1",
        tabId: "tab",
        pageId: "page",
        status: "failed",
        startedAt: 1,
        settledAt: 2,
        errorCode: "provider-timeout",
      })
      // The provider is unconfigured here, so the turn fails again; what matters
      // is that the retry reached the store instead of returning early and owns
      // a fresh row, so the outcome it settles is its own.
      await client
        .submitMessage(conversation.id, { requestId: "retry-1", content: "ping" })
        .catch(() => undefined)
      const attempts = async () =>
        (await store.listJobs(conversation.id)).filter((job) => job.id !== "retry-1")
      // The failure arrives through the runtime callback, not the submit call.
      await settledJobs(store, conversation.id)
      const [attempt] = await attempts()
      expect(attempt?.requestId).toBe("retry-1")
      // The retried attempt owns its outcome instead of staying open forever.
      expect(attempt?.status).toBe("failed")
      // The row the user retried keeps the outcome it reached.
      expect((await store.getJob("retry-1"))?.status).toBe("failed")
      expect(await store.getJob("retry-1")).toMatchObject({ startedAt: 1, settledAt: 2 })
    } finally {
      client.close()
    }
  })

  it("settles a retry after this page settled the first attempt", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-settle-test-${crypto.randomUUID()}`,
    })
    const client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    try {
      const conversation = await client.createConversation({
        context: { route: "/templates", templateId: null, includeDraft: false },
      })
      const submit = () =>
        client
          .submitMessage(conversation.id, { requestId: "same-request", content: "ping" })
          .catch(() => undefined)
      await submit()
      await settledJobs(store, conversation.id)
      // The second attempt reuses the request id on purpose: that is what the
      // retry button does, and the first attempt is already settled by this page.
      await submit()
      const jobs = await settledJobs(store, conversation.id)
      expect(jobs).toHaveLength(2)
      expect(jobs.every((job) => job.status === "failed")).toBe(true)
    } finally {
      client.close()
    }
  })

  it("projects an aborted message as an aborted turn", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-abort-test-${crypto.randomUUID()}`,
    })
    const client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    try {
      const conversation = await client.createConversation({
        context: { route: "/templates", templateId: null, includeDraft: false },
      })
      await store.saveMessages(
        conversation.id,
        [
          { id: "user-1", role: "user", parts: [{ type: "text", text: "ping", state: "done" }] },
          {
            id: "assistant-1",
            role: "assistant",
            parts: [{ type: "text", text: "说到一半", state: "done" }],
          },
        ],
        ["assistant-1"]
      )
      // A stopped turn keeps its partial text, so only the stored flag can say
      // it was interrupted instead of finished.
      const snapshot = await client.getSnapshot(conversation.id)
      expect(snapshot.messages[1]?.status).toBe("aborted")
      expect(snapshot.turns[0]?.status).toBe("aborted")
    } finally {
      client.close()
    }
  })

  it("maps IndexedDB quota failures to storage-quota", async () => {
    const store = {
      getProviderConfig: async () => null,
      saveProviderConfig: async () => {
        throw new DOMException("quota", "QuotaExceededError")
      },
      prune: async () => undefined,
    } as unknown as BrowserAssistantStore
    const client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      toolRuntime: {
        surface: "browser-static",
        apiClient,
        previewCandidate: async () => {
          throw new Error("not used")
        },
        printArtifact: async () => {
          throw new Error("not used")
        },
        getRuntimeStatus: async () => ({}),
      },
    })
    await expect(
      client.saveConfig({ baseUrl: "https://example.test/v1", model: "demo", apiKey: "key" })
    ).rejects.toMatchObject({ code: "storage-quota" })
  })
})
