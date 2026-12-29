import "fake-indexeddb/auto"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { ApiClient } from "../api-client.js"
import { diagnostics } from "../logging/index.js"
import { BrowserAssistantClient, inputDigest } from "./client.js"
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
    store.updateApproval = async (id, patch, expectedStatus) => {
      if (!raced && patch.status === "expired") {
        raced = true
        await original(id, { status: "confirmed", result: "raced" }, "failed")
      }
      return await original(id, patch, expectedStatus)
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
})
