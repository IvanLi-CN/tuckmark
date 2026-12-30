import { describe, expect, it } from "vitest"

import {
  ASSISTANT_DEMO_PRESETS,
  DEFAULT_ASSISTANT_DEMO_PRESET_ID,
  readAssistantDemoPresetParam,
  resolveAssistantDemoPreset,
} from "./assistant-demo-presets.js"

describe("assistant demo presets", () => {
  it("keeps preset ids unique and stable", () => {
    const ids = ASSISTANT_DEMO_PRESETS.map((preset) => preset.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("makes every preset self-consistent", () => {
    for (const preset of ASSISTANT_DEMO_PRESETS) {
      expect(preset.proves.length).toBeGreaterThan(0)
      expect(preset.notes.length).toBeGreaterThan(0)

      const conversationIds = preset.conversations.map((entry) => entry.id)
      // The selected conversation must exist and have a snapshot.
      expect(conversationIds).toContain(preset.activeConversationId)
      expect(preset.snapshots[preset.activeConversationId]).toBeDefined()

      for (const conversationId of conversationIds) {
        const snapshot = preset.snapshots[conversationId]
        expect(snapshot, `missing snapshot for ${conversationId}`).toBeDefined()
        expect(snapshot?.conversationId).toBe(conversationId)
      }

      // Every approval must point at a conversation in the same preset.
      for (const approval of preset.snapshots[preset.activeConversationId]?.approvals ?? []) {
        expect(conversationIds).toContain(approval.conversationId)
        expect(approval.target).toBeTruthy()
      }

      // A running preset must actually expose a running turn.
      if (preset.snapshots[preset.activeConversationId]?.status === "running") {
        expect(
          preset.snapshots[preset.activeConversationId]?.turns.some(
            (turn) => turn.status === "running"
          )
        ).toBe(true)
      }
    }
  })

  it("covers the failure, gating and inactive states the panel must render", () => {
    const byId = new Map(ASSISTANT_DEMO_PRESETS.map((preset) => [preset.id, preset]))

    // Streaming: running snapshot.
    expect(byId.get("streaming")?.snapshots["demo-streaming"]?.status).toBe("running")

    // Provider failure: a failed turn carrying an error.
    const failedTurn = byId.get("provider-error")?.snapshots["demo-provider-error"]?.turns[0]
    expect(failedTurn?.status).toBe("failed")
    expect(failedTurn?.error?.code).toBe("invalid-request")

    // Approval gating: a pending approval with a preview and one without.
    const pending = byId.get("approval")?.snapshots["demo-approval"]?.approvals[0]
    expect(pending?.status).toBe("pending")
    expect(pending?.preview).not.toBeNull()
    const noPreview =
      byId.get("approval-no-preview")?.snapshots["demo-approval-nopreview"]?.approvals[0]
    expect(noPreview?.status).toBe("pending")
    expect(noPreview?.preview).toBeNull()

    // Netlist review: a pending structured candidate batch with instances.
    const netlist = byId.get("netlist-review")?.snapshots["demo-netlist"]?.approvals[0]
    expect(netlist?.status).toBe("pending")
    expect(netlist?.batch?.kind).toBe("netlist-candidates")
    expect(netlist?.batch?.items).toHaveLength(2)
    const partial = byId.get("netlist-review")?.snapshots["demo-netlist-partial"]?.approvals[0]
    expect(partial?.batch?.kind).toBe("netlist-candidates")
    if (partial?.batch?.kind === "netlist-candidates") {
      expect(partial.batch.coverage.partial).toBe(true)
      expect(partial.batch.coverage.unprocessed).toEqual(["第 2 页"])
    }
    const imageError =
      byId.get("netlist-review")?.snapshots["demo-netlist-image-error"]?.turns[0]?.error
    expect(imageError?.code).toBe("invalid-request")
    if (netlist) expect(netlist.expiresAt - netlist.createdAt).toBeGreaterThanOrEqual(7_200_000)

    // Unconfigured: disabled composer.
    expect(byId.get("unconfigured")?.status.configured).toBe(false)

    // Provider down: status call must fail.
    expect(byId.get("provider-down")?.statusError?.retryable).toBe(true)

    // Interrupted: aborted turn, not failed.
    expect(byId.get("interrupted")?.snapshots["demo-interrupted"]?.turns[0]?.status).toBe("aborted")
  })

  it("resolves an unknown preset id to the default preset", () => {
    const fallback = resolveAssistantDemoPreset("does-not-exist")
    expect(fallback.id).toBe(DEFAULT_ASSISTANT_DEMO_PRESET_ID)
    expect(resolveAssistantDemoPreset(null).id).toBe(DEFAULT_ASSISTANT_DEMO_PRESET_ID)
    expect(resolveAssistantDemoPreset("approval").id).toBe("approval")
  })

  it("reads the preset from the query string", () => {
    expect(readAssistantDemoPresetParam("?preset=budget")).toBe("budget")
    expect(readAssistantDemoPresetParam("?demo=true&preset=interrupted")).toBe("interrupted")
    expect(readAssistantDemoPresetParam("?demo=true")).toBeNull()
  })
})
