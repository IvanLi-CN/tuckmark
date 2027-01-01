import { describe, expect, it } from "vitest"

import { DemoAssistantClient } from "./assistant-client.js"
import { FixtureAssistantClient } from "./assistant-fixtures.js"

describe("demo assistant idempotent launch", () => {
  it("reuses the conversation and turn for the same request id", async () => {
    const client = new DemoAssistantClient(undefined, () => 1_000_000)
    const input = {
      requestId: "demo-launch-1",
      context: { route: "/templates", templateId: "shipping-compact", includeDraft: false },
      content: "帮我整理这个标签",
      attachments: [
        {
          id: "attachment-1",
          name: "note.md",
          mediaType: "text/markdown",
          size: 4,
          kind: "text" as const,
          text: "# 备注",
          dataUrl: null,
          truncated: false,
        },
      ],
      mode: "chat" as const,
    }
    const first = await client.launchConversation(input)
    const second = await client.launchConversation(input)
    expect(second.conversation.id).toBe(first.conversation.id)
    const conversations = await client.listConversations()
    expect(conversations.filter((entry) => entry.id === first.conversation.id)).toHaveLength(1)
    const snapshot = await client.getSnapshot(first.conversation.id)
    const userMessages = snapshot.messages.filter((message) => message.role === "user")
    expect(userMessages).toHaveLength(1)
    const text = userMessages[0]?.parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("")
    expect(text).toContain("帮我整理这个标签")
    expect(text).toContain("附件：note.md")
    expect(first.conversation.context).toEqual(input.context)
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

  it("dedupes concurrent demo launches for the same request id", async () => {
    const client = new DemoAssistantClient(undefined, () => 1_000_000)
    const input = {
      requestId: "demo-launch-concurrent",
      context: { route: "/templates", templateId: null, includeDraft: false },
      content: "并发启动",
      mode: "chat" as const,
    }

    const [first, second] = await Promise.all([
      client.launchConversation(input),
      client.launchConversation(input),
    ])

    expect(second.conversation.id).toBe(first.conversation.id)
    const conversations = await client.listConversations()
    expect(conversations.filter((entry) => entry.id === first.conversation.id)).toHaveLength(1)
    const snapshot = await client.getSnapshot(first.conversation.id)
    expect(snapshot.messages.filter((message) => message.role === "user")).toHaveLength(1)
  })

  it("dedupes concurrent fixture launches and repeated idempotent submits", async () => {
    const client = new FixtureAssistantClient()
    let submitted = 0
    const submissions: Array<{ conversationId: string; input: unknown }> = []
    client.onSubmit = (conversationId, input) => {
      submitted += 1
      submissions.push({ conversationId, input })
    }
    const input = {
      requestId: "fixture-launch-concurrent",
      context: { route: "/templates", templateId: null, includeDraft: false },
      content: "并发启动",
      mode: "chat" as const,
    }

    const [first, second] = await Promise.all([
      client.launchConversation(input),
      client.launchConversation(input),
    ])
    await client.launchConversation(input)

    expect(second.conversation.id).toBe(first.conversation.id)
    expect(client.conversations.filter((entry) => entry.id === first.conversation.id)).toHaveLength(
      1
    )
    expect(submitted).toBe(1)
    expect(submissions[0]?.conversationId).toBe(first.conversation.id)
    expect(submissions[0]?.input).toMatchObject({
      requestId: input.requestId,
      content: "并发启动",
    })
    expect(first.conversation.context).toEqual(input.context)
  })

  it("cleans fixture launch state when deleting a conversation", async () => {
    const client = new FixtureAssistantClient()
    let submitted = 0
    client.onSubmit = () => {
      submitted += 1
    }
    const input = {
      requestId: "fixture-delete-cleanup",
      context: { route: "/templates", templateId: null, includeDraft: false },
      content: "第一次",
      mode: "chat" as const,
    }
    const first = await client.launchConversation(input)
    await client.deleteConversation(first.conversation.id)
    const second = await client.launchConversation(input)
    expect(submitted).toBe(2)
    expect(client.conversations.some((entry) => entry.id === second.conversation.id)).toBe(true)
  })

  it("dedupes concurrent fixture idempotent submits across the submit gate", async () => {
    const client = new FixtureAssistantClient()
    let submitted = 0
    client.onSubmit = () => {
      submitted += 1
    }
    client.deferNextSubmit()
    const firstPromise = client.submitMessage(
      "conversation-1",
      { requestId: "fixture-idempotent", content: "并发提交" },
      { idempotent: true }
    )
    const secondPromise = client.submitMessage(
      "conversation-1",
      { requestId: "fixture-idempotent", content: "并发提交" },
      { idempotent: true }
    )
    client.releaseSubmit()
    const [first, second] = await Promise.all([firstPromise, secondPromise])
    expect(first.requestId).toBe("fixture-idempotent")
    expect(second.requestId).toBe("fixture-idempotent")
    expect(submitted).toBe(1)
  })
})
