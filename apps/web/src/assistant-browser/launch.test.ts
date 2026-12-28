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

  it("reuses one conversation and one turn for repeated and concurrent launch requests", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-launch-test-${crypto.randomUUID()}`,
    })
    const firstClient = createClient(store)
    const secondClient = createClient(store)
    clients.push(firstClient, secondClient)

    await Promise.allSettled([
      firstClient.launchConversation(launchInput),
      secondClient.launchConversation(launchInput),
    ])

    const conversations = await store.listConversations()
    expect(conversations).toHaveLength(1)
    expect(conversations[0]?.context).toEqual({
      route: "/templates",
      templateId: "shipping-compact",
      includeDraft: false,
    })
    const jobs = await store.listJobs(conversations[0]?.id ?? "")
    expect(jobs.filter((job) => job.requestId === launchInput.requestId)).toHaveLength(1)

    await Promise.allSettled([firstClient.launchConversation(launchInput)])
    expect(await store.listConversations()).toHaveLength(1)
    expect(
      (await store.listJobs(conversations[0]?.id ?? "")).filter(
        (job) => job.requestId === launchInput.requestId
      )
    ).toHaveLength(1)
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
