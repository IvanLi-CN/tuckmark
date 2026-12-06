import "fake-indexeddb/auto"
import { describe, expect, it } from "vitest"

import { DemoAssistantClient } from "./assistant-client.js"
import { resolveAssistantDemoPreset } from "./assistant-demo-presets.js"

describe("DemoAssistantClient with a preset", () => {
  it("keeps the streaming preset pinned instead of scripted-completing it", async () => {
    const preset = resolveAssistantDemoPreset("streaming")
    let now = 1_000_000
    const client = new DemoAssistantClient(undefined, () => now, preset)

    const first = await client.getSnapshot(preset.activeConversationId)
    expect(first.status).toBe("running")
    expect(first.turns[0]?.status).toBe("running")

    // Simulate a long poll window; the free-form demo would auto-complete here.
    now += 60_000
    const second = await client.getSnapshot(preset.activeConversationId)
    expect(second.status).toBe("running")
    expect(second.turns[0]?.status).toBe("running")
    expect(second.approvals).toHaveLength(0)
  })

  it("exposes the approval preset with a pending approval and preview", async () => {
    const preset = resolveAssistantDemoPreset("approval")
    const client = new DemoAssistantClient(undefined, Date.now, preset)
    const snapshot = await client.getSnapshot(preset.activeConversationId)
    const approval = snapshot.approvals[0]
    expect(approval?.status).toBe("pending")
    expect(approval?.tool).toBe("templates_save")
    expect(approval?.preview).not.toBeNull()
  })

  it("fails the status call for the provider-down preset", async () => {
    const preset = resolveAssistantDemoPreset("provider-down")
    const client = new DemoAssistantClient(undefined, Date.now, preset)
    await expect(client.getStatus()).rejects.toMatchObject({ retryable: true })
  })

  it("reports the unconfigured preset as not configured", async () => {
    const preset = resolveAssistantDemoPreset("unconfigured")
    const client = new DemoAssistantClient(undefined, Date.now, preset)
    await expect(client.getStatus()).resolves.toMatchObject({ configured: false })
  })

  it("surfaces the preset usage and tasks", async () => {
    const preset = resolveAssistantDemoPreset("budget")
    const client = new DemoAssistantClient(undefined, Date.now, preset)
    expect((await client.getUsage()).requests).toBe(preset.usage.requests)
    expect(await client.getTasks()).toHaveLength(preset.tasks.length)
  })
})
