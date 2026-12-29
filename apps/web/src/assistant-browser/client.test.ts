import "fake-indexeddb/auto"
import { afterEach, describe, expect, it } from "vitest"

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

describe("browser assistant client", () => {
  let client: BrowserAssistantClient | null = null

  afterEach(() => {
    client?.close()
    client = null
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

  it("rejects image attachments until the model declares vision support", async () => {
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
      model: "text-only-model",
      apiKey: "secret",
      maxTurnTokens: null,
      supportsVision: false,
    })
    const conversation = await client.createConversation({
      context: { route: "/templates", templateId: null, includeDraft: false },
    })
    await expect(
      client.submitMessage(conversation.id, {
        requestId: "image-rejected",
        content: "识别图片",
        attachments: [
          {
            id: "image-1",
            name: "board.png",
            mediaType: "image/png",
            size: 68,
            kind: "image",
            text: null,
            dataUrl: "data:image/png;base64,AAAA",
            truncated: false,
          },
        ],
      })
    ).rejects.toThrow(/未声明支持图片输入/)
    expect(await store.listJobs(conversation.id)).toEqual([])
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
