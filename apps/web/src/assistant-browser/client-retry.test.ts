import "fake-indexeddb/auto"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { ApiClient } from "../api-client.js"
import { diagnostics } from "../logging/index.js"
import { BrowserAssistantClient, inputDigest } from "./client.js"
import type { BrowserApproval } from "./contracts.js"
import { createBrowserAssistantStore } from "./store.js"

const inventoryMocks = vi.hoisted(() => ({
  listInventoryMaterials: vi.fn(),
  listInventoryDemands: vi.fn(),
  listInventoryAdjustments: vi.fn(),
  saveInventoryDemandDraft: vi.fn(),
  saveInventoryMaterial: vi.fn(),
  applyInventoryMaterialAdjustment: vi.fn(),
  readInventoryDemand: vi.fn(),
  readInventoryMaterial: vi.fn(),
}))

vi.mock("../inventory-data-store.js", () => ({
  listInventoryMaterials: inventoryMocks.listInventoryMaterials,
  listInventoryDemands: inventoryMocks.listInventoryDemands,
  listInventoryAdjustments: inventoryMocks.listInventoryAdjustments,
  saveInventoryDemandDraft: inventoryMocks.saveInventoryDemandDraft,
  saveInventoryMaterial: inventoryMocks.saveInventoryMaterial,
  applyInventoryMaterialAdjustment: inventoryMocks.applyInventoryMaterialAdjustment,
  readInventoryDemand: inventoryMocks.readInventoryDemand,
  readInventoryMaterial: inventoryMocks.readInventoryMaterial,
}))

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

function packageValue() {
  return {
    schema: "tuckmark.netlist-components.v1",
    source: { name: "board.enet", inputType: "text", format: "enet" },
    instances: [
      {
        designator: "R1",
        partName: "",
        value: "10k",
        packageName: "0402",
        quantity: 1,
        evidence: { sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" },
      },
    ],
    components: [
      {
        id: "c1",
        fullName: "10kΩ/0402",
        packageName: "0402",
        quantity: 1,
        designators: ["R1"],
        evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
        needsAttention: [],
      },
    ],
    coverage: {
      format: "enet",
      formatConfidence: 1,
      instanceCount: 1,
      componentCount: 1,
      declaredCount: 1,
      partial: false,
      unprocessed: [],
    },
    warnings: [],
  }
}

function failedNetlistApproval(id: string, conversationId: string): BrowserApproval {
  return {
    id,
    conversationId,
    toolCallId: `call-${id}`,
    toolName: "inventory_netlist_candidates",
    inputDigest: `sha256:${id}`,
    title: "网表候选审核",
    summary: "控制板 · 1 个候选",
    surface: "browser-static",
    target: "浏览器本地",
    status: "failed",
    createdAt: 1,
    expiresAt: Date.now() + 7_200_000,
    result: "Data revision changed",
    input: { name: "控制板", package: packageValue() },
    batch: {
      kind: "netlist-candidates",
      source: "board.enet",
      name: "控制板",
      buildQuantity: 1,
      coverage: {
        format: "enet",
        formatConfidence: 1,
        instanceCount: 1,
        componentCount: 1,
        declaredCount: 1,
        partial: false,
        unprocessed: [],
      },
      warnings: [],
      items: [],
    },
  }
}

const RETRY_VERDICTS = [
  {
    itemId: "c1",
    rowId: "c1",
    decision: "add" as const,
    reason: null,
    action: "create-demand" as const,
  },
]

describe("browser assistant netlist retry", () => {
  let client: BrowserAssistantClient | null = null

  afterEach(() => {
    client?.close()
    client = null
    inventoryMocks.listInventoryMaterials.mockReset()
    inventoryMocks.listInventoryDemands.mockReset()
    inventoryMocks.listInventoryAdjustments.mockReset()
    inventoryMocks.saveInventoryDemandDraft.mockReset()
    inventoryMocks.saveInventoryMaterial.mockReset()
    inventoryMocks.applyInventoryMaterialAdjustment.mockReset()
    inventoryMocks.readInventoryMaterial.mockReset()
  })

  it("retries a failed netlist approval once with retained edits and records success", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-test-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    const input = {
      name: "控制板",
      source: "board.enet",
      buildQuantity: 1,
      package: packageValue(),
    }
    await store.saveApproval({
      id: "approval-retry",
      conversationId,
      toolCallId: "call-retry",
      toolName: "inventory_netlist_candidates",
      inputDigest: "sha256:retry",
      title: "网表候选审核",
      summary: "SENTINEL-SUMMARY · 1 个候选",
      surface: "browser-static",
      target: "浏览器本地",
      status: "failed",
      createdAt: 1,
      expiresAt: Date.now() + 7_200_000,
      result: "Data revision changed from 1 to 2.",
      input,
      batch: {
        kind: "netlist-candidates",
        source: "board.enet",
        name: "控制板",
        buildQuantity: 1,
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 1,
          componentCount: 1,
          declaredCount: 1,
          partial: false,
          unprocessed: [],
        },
        warnings: [],
        items: [],
      },
    })
    inventoryMocks.listInventoryMaterials.mockResolvedValue([])
    inventoryMocks.listInventoryDemands.mockResolvedValue([])
    inventoryMocks.saveInventoryDemandDraft.mockResolvedValue({
      id: "demand-retry",
      name: "控制板",
      status: "draft",
      buildQuantity: 1,
      lines: [],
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

    const approval = await client.retryApproval(conversationId, "approval-retry", [
      {
        itemId: "c1",
        rowId: "c1~edited",
        decision: "add",
        reason: null,
        action: "create-demand",
        edits: { fullName: "10kΩ/0402", quantity: 2, designators: ["R1"] },
      },
    ])
    expect(inventoryMocks.saveInventoryDemandDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "控制板",
        lines: [expect.objectContaining({ fullName: "10kΩ/0402", baseQuantity: 2 })],
      })
    )
    expect(approval.status).toBe("confirmed")
    expect(approval.result).toMatchObject({ status: "ok" })
    expect((await store.getApproval("approval-retry"))?.retried).toBe(true)
    expect((await store.listAudit()).some((entry) => entry.status === "ok")).toBe(true)
    expect(JSON.stringify(await client.getAudit())).not.toContain("SENTINEL-SUMMARY")
    const bundle = await diagnostics.createBundle()
    expect(JSON.stringify(bundle.events)).not.toContain("SENTINEL-SUMMARY")
  })

  it("projects a retried failed tool part as a successful result in the transcript", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-projection-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-projection"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-projection",
      conversationId,
      toolCallId: "call-projection",
      toolName: "inventory_netlist_candidates",
      inputDigest: "sha256:projection",
      title: "网表候选审核",
      summary: "控制板 · 1 个候选",
      surface: "browser-static",
      target: "浏览器本地",
      status: "confirmed",
      createdAt: 1,
      expiresAt: Date.now() + 7_200_000,
      result: '{"action":"create-demand"}',
      retried: true,
      batch: null,
    })
    await store.saveMessages(conversationId, [
      { id: "user-projection", role: "user", parts: [{ type: "text", text: "生成需求" }] },
      {
        id: "assistant-projection",
        role: "assistant",
        parts: [
          {
            type: "tool-inventory_netlist_candidates",
            toolCallId: "call-projection",
            state: "output-error",
            errorText: "Data revision changed",
            input: { name: "控制板" },
            approval: { id: "approval-projection", approved: true },
          },
        ],
      },
    ])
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
    const snapshot = await client.getSnapshot(conversationId)
    expect(snapshot.messages[1]?.status).toBe("complete")
    expect(snapshot.turns[0]?.status).toBe("completed")
    const resultPart = snapshot.messages[1]?.parts.find((part) => part.type === "tool-result")
    expect(resultPart).toMatchObject({ isError: false })
  })

  it("keeps a failed approval retryable after another conflict", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-conflict-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-conflict"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-conflict",
      conversationId,
      toolCallId: "call-conflict",
      toolName: "inventory_netlist_candidates",
      inputDigest: "sha256:conflict",
      title: "网表候选审核",
      summary: "控制板 · 1 个候选",
      surface: "browser-static",
      target: "浏览器本地",
      status: "failed",
      createdAt: 1,
      expiresAt: Date.now() + 7_200_000,
      result: "Data revision changed from 1 to 2.",
      input: { name: "控制板", package: packageValue() },
      batch: {
        kind: "netlist-candidates",
        source: "board.enet",
        name: "控制板",
        buildQuantity: 1,
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 1,
          componentCount: 1,
          declaredCount: 1,
          partial: false,
          unprocessed: [],
        },
        warnings: [],
        items: [],
      },
    })
    inventoryMocks.listInventoryMaterials.mockResolvedValue([])
    inventoryMocks.listInventoryDemands.mockResolvedValue([])
    inventoryMocks.saveInventoryDemandDraft.mockRejectedValueOnce(
      new Error("Data revision changed from 2 to 3.")
    )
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
    const verdicts = [
      {
        itemId: "c1",
        rowId: "c1",
        decision: "add" as const,
        reason: null,
        action: "create-demand" as const,
      },
    ]
    await expect(
      client.retryApproval(conversationId, "approval-conflict", verdicts)
    ).rejects.toThrow(/revision changed/)
    const failed = await store.getApproval("approval-conflict")
    expect(failed?.status).toBe("failed")
    expect(failed?.result).toContain("Data revision changed from 2 to 3")
    expect(failed?.retried).toBe(false)

    inventoryMocks.saveInventoryDemandDraft.mockResolvedValueOnce({
      id: "demand-retry-2",
      name: "控制板",
      status: "draft",
      buildQuantity: 1,
      lines: [],
    })
    const approval = await client.retryApproval(conversationId, "approval-conflict", verdicts)
    expect(approval.status).toBe("confirmed")
  })

  it("hashes netlist audit inputs without retaining their content", () => {
    const sentinel = "SENTINEL-NETLIST-CONTENT"
    const input = {
      name: sentinel,
      package: {
        instances: [{ designator: "R1", value: sentinel }],
        components: [{ fullName: sentinel }],
      },
    }
    const digest = inputDigest(input)
    expect(digest).toMatch(/^fnv1a:[0-9a-f]{8}$/u)
    expect(digest).not.toContain(sentinel)
    expect(inputDigest(input)).toBe(digest)
    expect(inputDigest({ ...input, name: "other" })).not.toBe(digest)
  })

  it("does not overwrite a concurrently confirmed approval when retry expiry fires", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-expiry-race-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-expiry"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-retry-expired",
      conversationId,
      toolCallId: "call-retry-expired",
      toolName: "inventory_netlist_candidates",
      inputDigest: "sha256:expired",
      title: "网表候选审核",
      summary: "控制板",
      surface: "browser-static",
      target: "浏览器本地",
      status: "failed",
      createdAt: 1,
      expiresAt: Date.now() - 1,
      result: "failed earlier",
      batch: null,
    })
    const original = store.updateApproval.bind(store)
    let raced = false
    store.updateApproval = async (id, patch, expectedStatus, guard) => {
      if (!raced && patch.status === "expired") {
        raced = true
        await original(id, { status: "confirmed", result: "raced" }, "failed")
      }
      return await original(id, patch, expectedStatus, guard)
    }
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

    const approval = await client.retryApproval(conversationId, "approval-retry-expired", [])
    expect(approval.status).toBe("confirmed")
    expect(await store.getApproval("approval-retry-expired")).toMatchObject({
      status: "confirmed",
      result: "raced",
    })
  })

  it("marks an expired retrying approval as expired and clears its review draft", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-expired-claim-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-expired-claim"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-expired-retrying",
      conversationId,
      toolCallId: "call-expired-retrying",
      toolName: "inventory_netlist_candidates",
      inputDigest: "sha256:expired-retrying",
      title: "网表候选审核",
      summary: "控制板",
      surface: "browser-static",
      target: "浏览器本地",
      status: "retrying",
      createdAt: 1,
      expiresAt: Date.now() - 1,
      result: null,
      retryingBy: "page-other",
      retryingAt: Date.now() - 6 * 60 * 1000,
      batch: null,
    })
    await store.saveReviewDraft("approval-expired-retrying", { rows: [] })
    const expiredClient = new BrowserAssistantClient({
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
      const snapshot = await expiredClient.getSnapshot(conversationId)
      expect(
        snapshot.approvals.find((approval) => approval.id === "approval-expired-retrying")?.status
      ).toBe("expired")
      expect(await store.getReviewDraft("approval-expired-retrying")).toBeNull()
      await expect(
        expiredClient.retryApproval(conversationId, "approval-expired-retrying", [])
      ).rejects.toMatchObject({ code: "approval-expired" })
    } finally {
      expiredClient.close()
    }
  })

  it("keeps a live retrying approval active across expiry and preserves its draft", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-live-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-live"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval({
      id: "approval-live-retrying",
      conversationId,
      toolCallId: "call-live-retrying",
      toolName: "inventory_netlist_candidates",
      inputDigest: "sha256:live-retrying",
      title: "网表候选审核",
      summary: "控制板",
      surface: "browser-static",
      target: "浏览器本地",
      status: "retrying",
      createdAt: 1,
      expiresAt: Date.now() - 1,
      result: null,
      retryingBy: "page-other",
      retryingAt: Date.now(),
      batch: null,
    })
    await store.saveReviewDraft("approval-live-retrying", { rows: [] })
    const liveClient = new BrowserAssistantClient({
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
      const snapshot = await liveClient.getSnapshot(conversationId)
      expect(
        snapshot.approvals.find((approval) => approval.id === "approval-live-retrying")?.status
      ).toBe("retrying")
      expect(await store.getReviewDraft("approval-live-retrying")).toEqual({ rows: [] })
      await liveClient.saveReviewDraft(conversationId, "approval-live-retrying", {
        rows: [{ id: "edited" }],
      })
      expect(await store.getReviewDraft("approval-live-retrying")).toEqual({
        rows: [{ id: "edited" }],
      })
      await expect(
        liveClient.retryApproval(conversationId, "approval-live-retrying", [])
      ).rejects.toMatchObject({ code: "invalid-request" })
    } finally {
      liveClient.close()
    }
  })

  it("projects an interrupted retry as failed instead of confirmed ok", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-interrupted-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-interrupted"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    const input = { name: "控制板", package: packageValue() }
    await store.saveApproval({
      id: "approval-interrupted",
      conversationId,
      toolCallId: "call-interrupted",
      toolName: "inventory_netlist_candidates",
      inputDigest: "sha256:interrupted",
      title: "网表候选审核",
      summary: "控制板 · 1 个候选",
      surface: "browser-static",
      target: "浏览器本地",
      status: "confirmed",
      createdAt: 1,
      expiresAt: Date.now() + 7_200_000,
      result: null,
      retried: true,
      input,
      batch: null,
    })
    await store.saveMessages(conversationId, [
      { id: "user-interrupted", role: "user", parts: [{ type: "text", text: "生成需求" }] },
      {
        id: "assistant-interrupted",
        role: "assistant",
        parts: [
          {
            type: "tool-inventory_netlist_candidates",
            toolCallId: "call-interrupted",
            state: "output-error",
            errorText: "Data revision changed",
            input,
            approval: { id: "approval-interrupted", approved: true },
          },
        ],
      },
    ])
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

    const snapshot = await client.getSnapshot(conversationId)
    const approval = snapshot.approvals.find((entry) => entry.id === "approval-interrupted")
    expect(approval?.status).toBe("failed")
    expect(approval?.result).toMatchObject({ status: "error" })
    expect(approval?.result?.status).not.toBe("ok")
    expect(await store.getApproval("approval-interrupted")).toMatchObject({
      status: "failed",
      result: "Data revision changed",
    })
    const resultPart = snapshot.messages[1]?.parts.find((part) => part.type === "tool-result")
    expect(resultPart).toMatchObject({ isError: true, toolCallId: "call-interrupted" })
  })

  it("leaves a retrying claim failed after a reload instead of confirmed ok", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-claim-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-claim"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    const input = { name: "控制板", package: packageValue() }
    await store.saveApproval({
      id: "approval-claim",
      conversationId,
      toolCallId: "call-claim",
      toolName: "inventory_netlist_candidates",
      inputDigest: "sha256:claim",
      title: "网表候选审核",
      summary: "控制板 · 1 个候选",
      surface: "browser-static",
      target: "浏览器本地",
      status: "failed",
      createdAt: 1,
      expiresAt: Date.now() + 7_200_000,
      result: "Data revision changed",
      input,
      batch: {
        kind: "netlist-candidates",
        source: "board.enet",
        name: "控制板",
        buildQuantity: 1,
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 1,
          componentCount: 1,
          declaredCount: 1,
          partial: false,
          unprocessed: [],
        },
        warnings: [],
        items: [],
      },
    })
    await store.saveMessages(conversationId, [
      { id: "user-claim", role: "user", parts: [{ type: "text", text: "生成需求" }] },
      {
        id: "assistant-claim",
        role: "assistant",
        parts: [
          {
            type: "tool-inventory_netlist_candidates",
            toolCallId: "call-claim",
            state: "output-error",
            errorText: "Data revision changed",
            input,
            approval: { id: "approval-claim", approved: true },
          },
        ],
      },
    ])
    const gate = Promise.withResolvers<never>()
    inventoryMocks.listInventoryMaterials.mockReturnValueOnce(gate.promise).mockResolvedValue([])
    const claimed = Promise.withResolvers<void>()
    const originalUpdate = store.updateApproval.bind(store)
    store.updateApproval = async (id, patch, expectedStatus, guard) => {
      const next = await originalUpdate(id, patch, expectedStatus, guard)
      if (patch.status === "retrying") claimed.resolve()
      return next
    }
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
    const retry = client
      .retryApproval(conversationId, "approval-claim", [
        {
          itemId: "c1",
          rowId: "c1",
          decision: "add",
          reason: null,
          action: "create-demand",
        },
      ])
      .catch((error: unknown) => error)
    await claimed.promise
    expect((await store.getApproval("approval-claim"))?.status).toBe("retrying")

    // Another live tab must not steal a recent claim.
    const otherTab = new BrowserAssistantClient({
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
      otherTab.retryApproval(conversationId, "approval-claim", [])
    ).rejects.toMatchObject({ code: "invalid-request" })
    otherTab.close()

    // A fresh client represents the reloaded page; a stale claim is recovered.
    const reloaded = new BrowserAssistantClient({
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
      const claimedRow = await store.getApproval("approval-claim")
      const recentSnapshot = await reloaded.getSnapshot(conversationId)
      const recent = recentSnapshot.approvals.find((entry) => entry.id === "approval-claim")
      expect(recent?.status).toBe("retrying")
      expect(recent?.result).toBeUndefined()
      expect(await store.getApproval("approval-claim")).toMatchObject({
        status: "retrying",
        retryingBy: claimedRow?.retryingBy,
        retryingAt: claimedRow?.retryingAt,
      })
      expect(claimedRow?.retryingBy).toEqual(expect.any(String))
      // Two minutes is still inside the five-minute lease: a long retry is live.
      const withinLease = await store.updateApproval(
        "approval-claim",
        { retryingAt: Date.now() - 120_000 },
        "retrying"
      )
      expect(withinLease?.status).toBe("retrying")
      const liveSnapshot = await reloaded.getSnapshot(conversationId)
      const live = liveSnapshot.approvals.find((entry) => entry.id === "approval-claim")
      expect(live?.status).toBe("retrying")
      expect(live?.result).toBeUndefined()
      expect(await store.getApproval("approval-claim")).toMatchObject({ status: "retrying" })

      const stale = await store.updateApproval(
        "approval-claim",
        { retryingAt: Date.now() - 6 * 60_000 },
        "retrying"
      )
      expect(stale?.status).toBe("retrying")
      const snapshot = await reloaded.getSnapshot(conversationId)
      const approval = snapshot.approvals.find((entry) => entry.id === "approval-claim")
      expect(approval?.status).toBe("failed")
      expect(approval?.result).toMatchObject({ status: "error" })
      expect(approval?.result?.status).not.toBe("ok")
      expect(await store.getApproval("approval-claim")).toMatchObject({
        status: "failed",
        retryingBy: null,
        retryingAt: null,
      })
    } finally {
      reloaded.close()
      gate.reject(new Error("interrupted"))
      await retry
    }
  })

  it("heartbeats a retry lease while a long retry runs", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] })
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-heartbeat-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-heartbeat"
    const gate = Promise.withResolvers<never>()
    let retry: Promise<unknown> | null = null
    try {
      await store.createConversation({
        id: conversationId,
        context: { route: "/inventory", templateId: null, includeDraft: false },
      })
      await store.saveApproval(failedNetlistApproval("approval-heartbeat", conversationId))
      inventoryMocks.listInventoryMaterials.mockReturnValueOnce(gate.promise).mockResolvedValue([])
      inventoryMocks.listInventoryDemands.mockResolvedValue([])
      const claimed = Promise.withResolvers<void>()
      const originalUpdate = store.updateApproval.bind(store)
      store.updateApproval = async (id, patch, expectedStatus, guard) => {
        const next = await originalUpdate(id, patch, expectedStatus, guard)
        if (patch.status === "retrying" && patch.retryingBy === "page-heartbeat") {
          claimed.resolve()
        }
        return next
      }
      client = new BrowserAssistantClient({
        store,
        surface: "browser-static",
        pageId: "page-heartbeat",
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
      retry = client
        .retryApproval(conversationId, "approval-heartbeat", RETRY_VERDICTS)
        .catch((error: unknown) => error)
      await claimed.promise
      const first = await store.getApproval("approval-heartbeat")
      expect(first).toMatchObject({ status: "retrying", retryingBy: "page-heartbeat" })
      const firstAt = first?.retryingAt ?? 0
      expect(firstAt).toBeGreaterThan(0)

      await vi.advanceTimersByTimeAsync(30_000)
      const second = await store.getApproval("approval-heartbeat")
      expect(second?.retryingAt ?? 0).toBeGreaterThan(firstAt)
      await vi.advanceTimersByTimeAsync(30_000)
      const third = await store.getApproval("approval-heartbeat")
      expect(third?.retryingAt ?? 0).toBeGreaterThan(second?.retryingAt ?? 0)
      expect(third?.retryingBy).toBe("page-heartbeat")

      gate.reject(new Error("interrupted"))
      expect(await retry).toMatchObject({ code: "tool-error" })
      expect(await store.getApproval("approval-heartbeat")).toMatchObject({
        status: "failed",
        retryingBy: null,
        retryingAt: null,
      })
      // The interval must stop once the retry settles.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await store.getApproval("approval-heartbeat")).toMatchObject({
        status: "failed",
        retryingAt: null,
      })
    } finally {
      gate.reject(new Error("interrupted"))
      await Promise.allSettled([retry])
      vi.useRealTimers()
    }
  })

  it("keeps review drafts while retrying and restores them after stale recovery", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-draft-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-draft"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval(failedNetlistApproval("approval-draft-retry", conversationId))
    const draft = {
      rows: [{ id: "c1", fullName: "EDITED/0402", quantity: "2" }],
      partialConfirmed: true,
    }
    const gate = Promise.withResolvers<never>()
    inventoryMocks.listInventoryMaterials.mockReturnValueOnce(gate.promise).mockResolvedValue([])
    const claimed = Promise.withResolvers<void>()
    const originalUpdate = store.updateApproval.bind(store)
    store.updateApproval = async (id, patch, expectedStatus, guard) => {
      const next = await originalUpdate(id, patch, expectedStatus, guard)
      if (patch.status === "retrying" && patch.retryingBy === "page-draft") claimed.resolve()
      return next
    }
    client = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      pageId: "page-draft",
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
    const retry = client
      .retryApproval(conversationId, "approval-draft-retry", RETRY_VERDICTS)
      .catch((error: unknown) => error)
    await claimed.promise
    // Edits typed while the retry is in flight must not be dropped.
    await client.saveReviewDraft(conversationId, "approval-draft-retry", draft)
    expect(await store.getReviewDraft("approval-draft-retry")).toEqual(draft)
    const liveSnapshot = await client.getSnapshot(conversationId)
    const live = liveSnapshot.approvals.find((entry) => entry.id === "approval-draft-retry")
    expect(live?.status).toBe("retrying")
    expect(live?.reviewDraft).toEqual(draft)

    // Once the lease goes stale the card mounts as failed with the draft intact.
    await store.updateApproval(
      "approval-draft-retry",
      { retryingAt: Date.now() - 6 * 60_000 },
      "retrying",
      { retryingBy: "page-draft" }
    )
    const reloaded = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      pageId: "page-reloaded",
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
      const snapshot = await reloaded.getSnapshot(conversationId)
      const recovered = snapshot.approvals.find((entry) => entry.id === "approval-draft-retry")
      expect(recovered?.status).toBe("failed")
      expect(recovered?.reviewDraft).toEqual(draft)
    } finally {
      reloaded.close()
      gate.reject(new Error("interrupted"))
      await retry
    }
  })

  it("does not let a stale retry overwrite a newer tab's claim", async () => {
    const store = createBrowserAssistantStore({
      databaseName: `tuckmark-assistant-retry-tabs-${crypto.randomUUID()}`,
    })
    const conversationId = "conversation-retry-tabs"
    await store.createConversation({
      id: conversationId,
      context: { route: "/inventory", templateId: null, includeDraft: false },
    })
    await store.saveApproval(failedNetlistApproval("approval-tabs", conversationId))
    const gateA = Promise.withResolvers<unknown[]>()
    const gateB = Promise.withResolvers<unknown[]>()
    inventoryMocks.listInventoryMaterials
      .mockReturnValueOnce(gateA.promise)
      .mockReturnValueOnce(gateB.promise)
      .mockResolvedValue([])
    inventoryMocks.listInventoryDemands.mockResolvedValue([])
    inventoryMocks.saveInventoryDemandDraft.mockResolvedValue({
      id: "demand-tab",
      name: "控制板",
      status: "draft",
      buildQuantity: 1,
      lines: [],
    })
    const claimA = Promise.withResolvers<void>()
    const claimB = Promise.withResolvers<void>()
    const originalUpdate = store.updateApproval.bind(store)
    store.updateApproval = async (id, patch, expectedStatus, guard) => {
      const next = await originalUpdate(id, patch, expectedStatus, guard)
      if (patch.status === "retrying" && patch.retryingBy === "page-a") claimA.resolve()
      if (patch.status === "retrying" && patch.retryingBy === "page-b") claimB.resolve()
      return next
    }
    const toolRuntime = {
      surface: "browser-static" as const,
      apiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => {
        throw new Error("not used")
      },
      getRuntimeStatus: async () => ({}),
    }
    const tabA = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      pageId: "page-a",
      toolRuntime,
    })
    const tabB = new BrowserAssistantClient({
      store,
      surface: "browser-static",
      pageId: "page-b",
      toolRuntime,
    })
    let retryA: Promise<unknown> | null = null
    let retryB: Promise<unknown> | null = null
    try {
      retryA = tabA
        .retryApproval(conversationId, "approval-tabs", RETRY_VERDICTS)
        .catch((error: unknown) => error)
      await claimA.promise
      // The first tab stops heartbeating; the second tab may recover the lease.
      await store.updateApproval(
        "approval-tabs",
        { retryingAt: Date.now() - 6 * 60_000 },
        "retrying",
        { retryingBy: "page-a" }
      )
      retryB = tabB
        .retryApproval(conversationId, "approval-tabs", RETRY_VERDICTS)
        .catch((error: unknown) => error)
      await claimB.promise
      expect(await store.getApproval("approval-tabs")).toMatchObject({
        status: "retrying",
        retryingBy: "page-b",
      })

      // The old tab's write finishes after the newer claim exists: its success
      // must not overwrite the new owner's row.
      gateA.resolve([])
      expect(await retryA).toMatchObject({ status: "retrying" })
      expect(await store.getApproval("approval-tabs")).toMatchObject({
        status: "retrying",
        retryingBy: "page-b",
      })

      gateB.resolve([])
      expect(await retryB).toMatchObject({ status: "confirmed" })
      expect(await store.getApproval("approval-tabs")).toMatchObject({
        status: "confirmed",
        retryingBy: null,
        retryingAt: null,
      })
    } finally {
      gateA.resolve([])
      gateB.resolve([])
      await Promise.allSettled([retryA, retryB])
      tabA.close()
      tabB.close()
    }
  })
})
