import { describe, expect, it } from "vitest"

import { DemoAssistantClient } from "./assistant-client.js"

describe("demo assistant idempotent launch", () => {
  it("reuses the conversation and turn for the same request id", async () => {
    const client = new DemoAssistantClient(undefined, () => 1_000_000)
    const input = {
      requestId: "demo-launch-1",
      context: { route: "/templates", templateId: "shipping-compact", includeDraft: false },
      content: "帮我整理这个标签",
      mode: "chat" as const,
    }
    const first = await client.launchConversation(input)
    const second = await client.launchConversation(input)
    expect(second.conversation.id).toBe(first.conversation.id)
    const conversations = await client.listConversations()
    expect(conversations.filter((entry) => entry.id === first.conversation.id)).toHaveLength(1)
    const snapshot = await client.getSnapshot(first.conversation.id)
    expect(snapshot.messages.filter((message) => message.role === "user")).toHaveLength(1)
  })

  it("creates a new conversation for a different request id", async () => {
    const client = new DemoAssistantClient(undefined, () => 1_000_000)
    const first = await client.launchConversation({
      requestId: "demo-launch-a",
      context: { route: "/templates", templateId: null, includeDraft: false },
      content: "第一个问题",
      mode: "chat",
    })
    const second = await client.launchConversation({
      requestId: "demo-launch-b",
      context: { route: "/templates", templateId: null, includeDraft: false },
      content: "第二个问题",
      mode: "chat",
    })
    expect(second.conversation.id).not.toBe(first.conversation.id)
  })
})
