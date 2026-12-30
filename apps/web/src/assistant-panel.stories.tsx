import type { Meta, StoryObj } from "@storybook/react-vite"
import { expect, fn, screen, userEvent } from "storybook/test"
import { AssistantClientError, createAssistantClient } from "./assistant-client.js"
import type { AssistantRouteContext } from "./assistant-context-chip.js"
import { ASSISTANT_DEMO_PRESETS } from "./assistant-demo-presets.js"
import {
  createAssistantMessage,
  createAssistantStatus,
  createPendingApproval,
  createSnapshot,
  createTurn,
  createUserMessage,
  FixtureAssistantClient,
} from "./assistant-fixtures.js"
import { AssistantPanel } from "./assistant-panel.js"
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

const demoContext: AppContext = {
  apiBasePath: "",
  basePath: "",
  surface: "browser-static",
  mode: "demo",
  capabilities: { browserDirectPrintPath: "mocked", serviceApiPrintPath: "mocked" },
}

const routeContext: AssistantRouteContext = {
  route: "/templates",
  templateId: "shipping-compact",
  templateName: "配送标签",
  elementCount: null,
  inventoryScope: null,
}

const meta: Meta<typeof AssistantPanel> = {
  title: "Tuckmark/Assistant Panel",
  component: AssistantPanel,
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Right-side assistant Sheet for the browser harness: conversation list, streamed snapshots, context disclosure, approvals, stop/retry, browser-static and demo states.",
      },
    },
  },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-background">
        <Story />
      </div>
    ),
  ],
  args: {
    open: true,
    onOpenChange: fn(),
    context: serverContext,
    routeContext,
  },
}

export default meta

type Story = StoryObj<typeof AssistantPanel>

export const Ready: Story = {
  render: (args) => <AssistantPanel {...args} client={new FixtureAssistantClient()} />,
}

export const Unconfigured: Story = {
  render: (args) => {
    const client = new FixtureAssistantClient()
    client.status = createAssistantStatus({ configured: false, model: null, providerHost: null })
    return <AssistantPanel {...args} client={client} />
  },
}

export const Generating: Story = {
  render: (args) => {
    const client = new FixtureAssistantClient()
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        status: "running",
        messages: [
          createUserMessage("生成一个 50 × 30 mm 的配送标签。"),
          createAssistantMessage("正在整理模板候选…", { status: "streaming" }),
        ],
        turns: [
          createTurn({
            id: "turn-running",
            status: "running",
            job: {
              id: "turn-running",
              status: "running",
              modelSteps: 1,
              toolCalls: 0,
              startedAt: 1_000,
              settledAt: null,
            },
          }),
        ],
      })
    )
    return <AssistantPanel {...args} client={client} />
  },
}

export const Approval: Story = {
  render: (args) => {
    const client = new FixtureAssistantClient()
    client.snapshots.set("conversation-1", createSnapshot({ approvals: [createPendingApproval()] }))
    return <AssistantPanel {...args} client={client} />
  },
  play: async () => {
    await userEvent.click(await screen.findByRole("button", { name: "批准并保存" }))
    await expect(await screen.findByText("已确认")).toBeVisible()
  },
}

const PREVIEW_PNG = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="384" height="224"><rect width="384" height="224" fill="white"/><text x="24" y="128" font-size="48" fill="black">E2E Label</text></svg>'
)}`

export const ApprovalWithPreview: Story = {
  name: "Approval with preview",
  render: (args) => {
    const client = new FixtureAssistantClient()
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        approvals: [
          createPendingApproval({
            preview: {
              pngUrl: PREVIEW_PNG,
              width: 384,
              height: 224,
              canvas: { width: 100, height: 58 },
              fields: [{ key: "recipient" }, { key: "address" }],
              elementCount: 3,
            },
          }),
        ],
      })
    )
    return <AssistantPanel {...args} client={client} />
  },
  play: async () => {
    await expect(await screen.findByText("384 × 224 dots")).toBeVisible()
  },
}

function createNetlistApprovalClient(): FixtureAssistantClient {
  const client = new FixtureAssistantClient()
  client.snapshots.set(
    "conversation-1",
    createSnapshot({
      approvals: [
        createPendingApproval({
          tool: "inventory_netlist_candidates",
          title: "网表候选审核",
          summary: "控制板 · 2 个候选 / 3 个实例 · board.enet",
          batch: {
            kind: "netlist-candidates",
            source: "board.enet",
            name: "控制板",
            buildQuantity: 1,
            coverage: {
              format: "enet",
              formatConfidence: 0.96,
              instanceCount: 3,
              componentCount: 2,
              declaredCount: 3,
              partial: false,
              unprocessed: [],
            },
            warnings: ["候选 c2 需要确认封装。"],
            items: [
              {
                id: "c1",
                fullName: "100nF/0402/±10%/50V/X7R",
                baseName: "",
                variantName: "",
                packageName: "0402",
                description: "",
                deviceDetails: "",
                quantity: 2,
                designators: ["C1", "C2"],
                needsAttention: [],
                evidence: ["board.enet · line 4-5"],
                match: {
                  status: "existing",
                  materialId: "material-1",
                  currentQuantity: 8,
                  packageName: "0402",
                  note: null,
                },
              },
              {
                id: "c2",
                fullName: "10kΩ/0402",
                baseName: "",
                variantName: "",
                packageName: "0402",
                description: "",
                deviceDetails: "",
                quantity: 1,
                designators: ["R1"],
                needsAttention: ["封装待确认"],
                evidence: ["board.enet · line 8"],
                match: {
                  status: "new",
                  materialId: null,
                  currentQuantity: null,
                  packageName: null,
                  note: null,
                },
              },
            ],
          },
        }),
      ],
    })
  )
  return client
}

export const NetlistCandidatesReview: Story = {
  name: "Netlist candidate review",
  render: (args) => <AssistantPanel {...args} client={createNetlistApprovalClient()} />,
}

export const NetlistCandidates: Story = {
  name: "Netlist candidate confirm",
  render: (args) => <AssistantPanel {...args} client={createNetlistApprovalClient()} />,
  play: async () => {
    await expect(await screen.findByText("库存已有")).toBeVisible()
    await userEvent.click(await screen.findByRole("button", { name: "生成需求草稿" }))
    await expect(await screen.findByText("已确认")).toBeVisible()
  },
}

export const BatchIntake: Story = {
  name: "Batch intake",
  args: {
    batchTemplates: [
      {
        id: "shipping-compact",
        name: "配送标签",
        fields: [
          { key: "recipient", label: "收件人", required: true },
          { key: "address", label: "地址", required: true },
          { key: "tracking", label: "追踪号", required: false },
        ],
      },
    ],
    onApplyBatchRows: fn(),
  },
  play: async () => {
    await userEvent.click(await screen.findByRole("tab", { name: "批量" }))
    await userEvent.type(
      await screen.findByLabelText("粘贴文本或 CSV"),
      "收件人,地址,追踪号\nKoha,Tokyo,TRK-001\n,Osaka,TRK-002"
    )
    await userEvent.click(await screen.findByRole("button", { name: "解析预览" }))
    await expect(await screen.findByText("字段映射")).toBeVisible()
    await expect(await screen.findByText("缺失 1")).toBeVisible()
  },
}

export const StreamingSnapshot: Story = {
  name: "Streaming (snapshot polling)",
  render: (args) => {
    const client = new FixtureAssistantClient()
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        status: "running",
        messages: [
          createUserMessage("生成一个 50 × 30 mm 的配送标签。"),
          createAssistantMessage("正在整理模板候选：已确定尺寸与字段…", { status: "streaming" }),
        ],
        turns: [
          createTurn({
            id: "turn-streaming",
            status: "running",
            job: {
              id: "turn-streaming",
              status: "running",
              modelSteps: 1,
              toolCalls: 0,
              startedAt: 1_000,
              settledAt: null,
            },
          }),
        ],
      })
    )
    return <AssistantPanel {...args} client={client} />
  },
  play: async () => {
    await expect(await screen.findByText("生成中…")).toBeVisible()
  },
}

export const DemoProviderError: Story = {
  name: "Demo · Provider 失败",
  render: () => {
    const client = createAssistantClient(
      demoContext,
      ASSISTANT_DEMO_PRESETS.find((preset) => preset.id === "provider-error") ?? null
    )
    return (
      <AssistantPanel
        open
        onOpenChange={() => undefined}
        context={demoContext}
        routeContext={routeContext}
        client={client}
      />
    )
  },
}

export const ErrorState: Story = {
  name: "Error",
  render: (args) => {
    const client = new FixtureAssistantClient()
    client.status = new AssistantClientError(
      "service-unavailable",
      "本地助手服务未启动，请确认 Tuckmark 正在运行。",
      true
    )
    client.snapshots.set(
      "conversation-1",
      createSnapshot({
        messages: [
          createUserMessage("为什么打印机没有就绪？"),
          createAssistantMessage("上一轮请求超时。", {
            status: "failed",
            error: { code: "provider-timeout", message: "请求超时。", retryable: true },
          }),
        ],
      })
    )
    return <AssistantPanel {...args} client={client} />
  },
}

export const BrowserStatic: Story = {
  render: (args) => <AssistantPanel {...args} client={new FixtureAssistantClient()} />,
  args: {
    context: browserStaticContext,
  },
}

export const Unavailable: Story = {
  args: {
    context: browserStaticContext,
    client: null,
  },
}

export const Demo: Story = {
  args: {
    context: demoContext,
  },
}

/**
 * Every runtime demo preset, rendered through the real panel.
 *
 * These stories and `/demo/assistant?preset=<id>` read the same registry, so a
 * state that looks right here is the state a reviewer reaches in the browser.
 */
export const DemoScenarios: Story = {
  name: "Demo · 全部场景",
  render: () => (
    <div className="grid gap-4 p-4">
      {ASSISTANT_DEMO_PRESETS.map((preset) => {
        const client = createAssistantClient(demoContext, preset)
        const routeContextForPreset: AssistantRouteContext = {
          route: preset.route,
          templateId: preset.route === "/templates" ? "shipping-compact" : null,
          templateName: preset.route === "/templates" ? "配送标签" : null,
          elementCount: preset.route === "/templates" ? 6 : null,
          inventoryScope: preset.route === "/inventory" ? "全部物料" : null,
        }
        return (
          <section key={preset.id} className="grid gap-2" data-demo-preset={preset.id}>
            <header className="grid gap-1">
              <h2 className="text-sm font-semibold">
                {preset.title}
                <code className="ml-2 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                  {preset.id}
                </code>
              </h2>
              <p className="text-xs leading-5 text-muted-foreground">{preset.proves}</p>
            </header>
            {/* The panel is `position: fixed`; a transform makes this box its
                containing block so each scenario stays in its own frame. */}
            <div className="h-[640px] overflow-hidden rounded-xl border border-border/70 [transform:translateZ(0)]">
              <AssistantPanel
                open
                onOpenChange={() => undefined}
                context={demoContext}
                routeContext={routeContextForPreset}
                client={client}
              />
            </div>
          </section>
        )
      })}
    </div>
  ),
}
