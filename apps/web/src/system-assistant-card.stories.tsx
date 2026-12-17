import type { Meta, StoryObj } from "@storybook/react-vite"
import { expect, screen, userEvent } from "storybook/test"

import { FixtureAssistantClient } from "./assistant-fixtures.js"
import { SystemAssistantCard } from "./system-assistant-card.js"
import type { AppContext } from "./types.js"

const serverContext: AppContext = {
  apiBasePath: "/api",
  basePath: "",
  surface: "server-http",
  mode: "runtime",
  capabilities: { browserDirectPrintPath: "available", serviceApiPrintPath: "available" },
}

const browserStaticContext: AppContext = {
  apiBasePath: "",
  basePath: "",
  surface: "browser-static",
  mode: "runtime",
  capabilities: { browserDirectPrintPath: "available", serviceApiPrintPath: "disabled" },
}

const meta: Meta<typeof SystemAssistantCard> = {
  title: "Tuckmark/System Assistant",
  component: SystemAssistantCard,
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "`/system` AI card: provider config, aggregated usage, recent task status, audit entries and the confirmed clear-history flow.",
      },
    },
  },
  args: {
    context: serverContext,
  },
}

export default meta

type Story = StoryObj<typeof SystemAssistantCard>

export const AuditAndHistory: Story = {
  name: "Audit and recent tasks",
  render: (args) => {
    const client = new FixtureAssistantClient()
    client.tasks = [
      {
        conversationId: "conversation-1",
        conversationTitle: "模板诊断",
        turnId: "turn-1",
        status: "failed",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_100_000,
        modelSteps: 2,
        toolCalls: 1,
        error: { code: "budget-exceeded", message: "本轮 token 超限。", retryable: false },
      },
      {
        conversationId: "conversation-2",
        conversationTitle: "配送标签候选",
        turnId: "turn-2",
        status: "completed",
        createdAt: 1_700_000_200_000,
        updatedAt: 1_700_000_300_000,
        modelSteps: 3,
        toolCalls: 2,
      },
    ]
    client.audit = [
      {
        id: "audit-1",
        at: new Date(1_700_000_300_000).toISOString(),
        conversationId: "conversation-2",
        tool: "templates_save",
        status: "approval_required",
        argumentsDigest: "digest",
        argumentsSummary: "配送标签 (shipping-compact)",
        revision: 3,
      },
      {
        id: "audit-2",
        at: new Date(1_700_000_100_000).toISOString(),
        conversationId: "conversation-1",
        tool: "runtime_status",
        status: "ok",
        argumentsDigest: "digest-2",
        argumentsSummary: "读取运行时状态",
      },
    ]
    return <SystemAssistantCard {...args} client={client} />
  },
  play: async () => {
    await expect(await screen.findByText("模板诊断")).toBeVisible()
    await expect(await screen.findByText("templates_save")).toBeVisible()
  },
}

export const ClearHistory: Story = {
  name: "Clear history confirmation",
  render: (args) => <SystemAssistantCard {...args} client={new FixtureAssistantClient()} />,
  play: async () => {
    await userEvent.click(await screen.findByRole("button", { name: "清空全部历史" }))
    await expect(await screen.findByText("清空全部助手历史？")).toBeVisible()
  },
}

export const BrowserStatic: Story = {
  args: {
    context: browserStaticContext,
  },
  render: (args) => <SystemAssistantCard {...args} client={new FixtureAssistantClient()} />,
  play: async () => {
    await expect(await screen.findByText("浏览器本地 AI")).toBeVisible()
    await expect(await screen.findByLabelText("baseUrl")).toBeVisible()
  },
}
