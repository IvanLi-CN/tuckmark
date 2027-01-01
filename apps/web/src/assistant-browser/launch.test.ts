import "fake-indexeddb/auto"
import { afterEach, describe, expect, it } from "vitest"

import type { ApiClient } from "../api-client.js"
import { BrowserAssistantClient } from "./client.js"
import type { BrowserAssistantStore } from "./contracts.js"
import { createBrowserAssistantStore } from "./store.js"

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

function createClient(store: BrowserAssistantStore): BrowserAssistantClient {
  return new BrowserAssistantClient({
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
}

const launchInput = {
  requestId: "launch-request-1",
  context: { route: "/templates", templateId: "shipping-compact", includeDraft: false as const },
  content: "帮我整理这个标签",
  mode: "chat" as const,
}

describe("browser assistant idempotent launch", () => {
  const clients: BrowserAssistantClient[] = []

  afterEach(() => {
    for (const client of clients.splice(0)) {
      client.close()
    }
  })

  it("reuses one conversation for concurrent launch requests and retries a settled failure", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-launch-test-${crypto.randomUUID()}`,
    })
    const firstClient = createClient(store)
    const secondClient = createClient(store)
    clients.push(firstClient, secondClient)

    const [first, second] = await Promise.all([
      firstClient.launchConversation(launchInput),
      secondClient.launchConversation(launchInput),
    ])
    expect(second.conversation.id).toBe(first.conversation.id)

    const conversations = await store.listConversations()
    expect(conversations).toHaveLength(1)
    expect(conversations[0]?.context).toEqual({
      route: "/templates",
      templateId: "shipping-compact",
      includeDraft: false,
    })
    const jobs = await store.listJobs(conversations[0]?.id ?? "")
    expect(jobs.filter((job) => job.requestId === launchInput.requestId)).toHaveLength(1)

    await firstClient.launchConversation(launchInput)
    expect(await store.listConversations()).toHaveLength(1)
    expect(
      (await store.listJobs(conversations[0]?.id ?? "")).filter(
        (job) => job.requestId === launchInput.requestId
      )
    ).toHaveLength(2)
  })

  it("reuses a completed turn without creating another job", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-launch-completed-test-${crypto.randomUUID()}`,
    })
    const client = createClient(store)
    clients.push(client)
    const claim = await store.claimLaunchConversation?.({
      requestId: launchInput.requestId,
      conversationId: "conversation-completed",
      context: launchInput.context,
    })
    if (!claim) {
      throw new Error("Expected durable launch claims in the browser store")
    }
    await store.saveJob({
      id: "job-completed",
      conversationId: claim.conversation.id,
      requestId: launchInput.requestId,
      status: "completed",
      startedAt: 1,
      settledAt: 2,
      errorCode: null,
    })

    const result = await client.launchConversation(launchInput)

    expect(result.conversation.id).toBe(claim.conversation.id)
    expect(await store.listConversations()).toHaveLength(1)
    expect(
      (await store.listJobs(claim.conversation.id)).filter(
        (job) => job.requestId === launchInput.requestId
      )
    ).toHaveLength(1)
  })

  it("creates a fresh job when retrying a failed launch request", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-launch-failed-test-${crypto.randomUUID()}`,
    })
    const client = createClient(store)
    clients.push(client)
    const claim = await store.claimLaunchConversation?.({
      requestId: launchInput.requestId,
      conversationId: "conversation-failed",
      context: launchInput.context,
    })
    if (!claim) {
      throw new Error("Expected durable launch claims in the browser store")
    }
    await store.saveJob({
      id: "job-failed",
      conversationId: claim.conversation.id,
      requestId: launchInput.requestId,
      status: "failed",
      startedAt: 1,
      settledAt: 2,
      errorCode: "provider-timeout",
    })

    await client.launchConversation(launchInput).catch(() => undefined)

    const jobs = (await store.listJobs(claim.conversation.id)).filter(
      (job) => job.requestId === launchInput.requestId
    )
    expect(jobs).toHaveLength(2)
    expect(await store.listConversations()).toHaveLength(1)
  })

  it.each([
    "aborted",
    "interrupted",
  ] as const)("creates a fresh job when retrying a %s launch request", async (status) => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-launch-${status}-test-${crypto.randomUUID()}`,
    })
    const client = createClient(store)
    clients.push(client)
    const claim = await store.claimLaunchConversation?.({
      requestId: launchInput.requestId,
      conversationId: `conversation-${status}`,
      context: launchInput.context,
    })
    if (!claim) {
      throw new Error("Expected durable launch claims in the browser store")
    }
    await store.saveJob({
      id: `job-${status}`,
      conversationId: claim.conversation.id,
      requestId: launchInput.requestId,
      status,
      startedAt: 1,
      settledAt: 2,
      errorCode: status === "aborted" ? "interrupted" : "provider-timeout",
    })

    await client.launchConversation(launchInput).catch(() => undefined)

    const jobs = (await store.listJobs(claim.conversation.id)).filter(
      (job) => job.requestId === launchInput.requestId
    )
    expect(jobs).toHaveLength(2)
    expect(await store.listConversations()).toHaveLength(1)
  })

  it("refuses to overwrite an existing conversation when claiming a launch request", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-launch-conflict-test-${crypto.randomUUID()}`,
    })
    const existing = await store.createConversation({
      id: "conversation-existing",
      context: launchInput.context,
    })

    await expect(
      store.claimLaunchConversation?.({
        requestId: launchInput.requestId,
        conversationId: existing.id,
        context: launchInput.context,
      })
    ).rejects.toThrow(/已存在/)
    expect((await store.getConversation(existing.id))?.id).toBe(existing.id)
  })

  it("falls back to in-memory launch mapping for stores without launch claims", async () => {
    const durable = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-launch-fallback-test-${crypto.randomUUID()}`,
    })
    const store = new Proxy(durable, {
      get(target, property) {
        if (property === "claimLaunchConversation") {
          return undefined
        }
        const value = Reflect.get(target, property, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    }) as BrowserAssistantStore
    const client = createClient(store)
    clients.push(client)
    const first = await client.launchConversation(launchInput)
    const second = await client.launchConversation(launchInput)
    expect(second.conversation.id).toBe(first.conversation.id)
    expect(await durable.listConversations()).toHaveLength(1)
    await client.deleteConversation(first.conversation.id)
    const third = await client.launchConversation(launchInput)
    expect(third.conversation.id).not.toBe(first.conversation.id)
  })

  it("creates a new conversation for a new request id", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-launch-new-test-${crypto.randomUUID()}`,
    })
    const client = createClient(store)
    clients.push(client)

    await Promise.allSettled([client.launchConversation(launchInput)])
    await Promise.allSettled([
      client.launchConversation({ ...launchInput, requestId: "launch-request-2" }),
    ])

    expect(await store.listConversations()).toHaveLength(2)
  })
})
