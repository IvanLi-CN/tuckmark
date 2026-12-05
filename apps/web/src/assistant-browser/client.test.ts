import "fake-indexeddb/auto"
import { afterEach, describe, expect, it } from "vitest"

import type { ApiClient } from "../api-client.js"
import { BrowserAssistantClient } from "./client.js"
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
