import type {
  AssistantApproval,
  AssistantAuditEntry,
  AssistantConfigStatus,
  AssistantConfigView,
  AssistantConversationMeta,
  AssistantError,
  AssistantMessage,
  AssistantSnapshot,
  AssistantTaskSummary,
  AssistantTurn,
  AssistantUsage,
} from "@tuckmark/assistant"

/**
 * Scenario presets for the assistant demo surface.
 *
 * Each preset is a complete, self-consistent assistant state: status, config,
 * conversations, snapshots, approvals, usage, audit and tasks. The same data
 * drives `?demo=true&preset=<id>` and the Storybook stories, so the states the
 * product actually renders are reachable in a browser without a provider.
 *
 * Every preset exists to prove one interface contract. `proves` names it in
 * user terms; `notes` lists the concrete UI affordances a reviewer should see.
 */
export type AssistantDemoPreset = {
  readonly id: string
  readonly title: string
  /** One sentence: which product behaviour this preset demonstrates. */
  readonly proves: string
  /** Concrete elements a reviewer can check on screen. */
  readonly notes: readonly string[]
  readonly status: AssistantConfigStatus
  readonly config: AssistantConfigView
  readonly conversations: readonly AssistantConversationMeta[]
  readonly snapshots: Readonly<Record<string, AssistantSnapshot>>
  readonly usage: AssistantUsage
  readonly audit: readonly AssistantAuditEntry[]
  readonly tasks: readonly AssistantTaskSummary[]
  /** Conversation selected on load. */
  readonly activeConversationId: string
  /** Route the inspector navigates to so context matches the scenario. */
  readonly route: string
  /** Seeded composer text, when the scenario is about composing. */
  readonly composer?: string
  /** Panel tab to open first, when the scenario is not about chatting. */
  readonly initialMode?: "chat" | "batch"
  /** Pending or scripted approval to focus, when the scenario has one. */
  readonly focusApprovalId?: string
  /** Error surfaced by the status call, for provider-down scenarios. */
  readonly statusError?: AssistantError
}

const CAPABILITIES = {
  provider: "openai-completions",
  streaming: true,
  toolCalls: true,
  vision: true,
  webSearch: false,
} as const

const EMPTY_BUCKET = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  totalTokens: 0,
  cost: 0,
} as const

function bucket(input: number, output: number) {
  return { ...EMPTY_BUCKET, input, output, totalTokens: input + output }
}

function usage(input: number, output: number, requests: number, tools: string[] = []) {
  return {
    ...bucket(input, output),
    requests,
    models: { "demo-model": bucket(input, output) },
    tools: Object.fromEntries(tools.map((tool) => [tool, bucket(120, 60)])),
  } satisfies AssistantUsage
}

function conversation(
  id: string,
  title: string,
  route: string,
  ageMs: number,
  templateId: string | null = null
): AssistantConversationMeta {
  const at = new Date(Date.now() - ageMs).toISOString()
  return {
    schema: "tuckmark.assistant-conversation.v1",
    id,
    title,
    createdAt: at,
    updatedAt: at,
    status: "active",
    context: { route, templateId, includeDraft: false },
  }
}

function snapshot(input: {
  conversation: AssistantConversationMeta
  status: AssistantSnapshot["status"]
  messages: AssistantMessage[]
  turns: AssistantTurn[]
  approvals?: AssistantApproval[]
  usage: AssistantUsage
}): AssistantSnapshot {
  return {
    conversationId: input.conversation.id,
    sequence: 1,
    status: input.status,
    title: input.conversation.title,
    messages: input.messages,
    turns: input.turns,
    approvals: input.approvals ?? [],
    usage: input.usage,
    updatedAt: Date.now(),
  }
}

const PREVIEW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 300" role="img" aria-label="演示标签预览">
  <rect width="500" height="300" fill="#ffffff"/>
  <rect x="12" y="12" width="476" height="276" fill="none" stroke="#111111" stroke-width="4"/>
  <text x="32" y="68" font-family="sans-serif" font-size="34" font-weight="700" fill="#111111">演示标签</text>
  <text x="32" y="118" font-family="sans-serif" font-size="20" fill="#333333">物料名称</text>
  <text x="32" y="154" font-family="sans-serif" font-size="20" fill="#333333">库存数量</text>
  <text x="150" y="118" font-family="sans-serif" font-size="20" fill="#111111">STM32F103</text>
  <text x="150" y="154" font-family="sans-serif" font-size="20" fill="#111111">128</text>
  <rect x="340" y="72" width="120" height="120" fill="#111111"/>
  <rect x="352" y="84" width="96" height="96" fill="#ffffff"/>
  <rect x="364" y="96" width="28" height="28" fill="#111111"/>
  <rect x="408" y="96" width="28" height="28" fill="#111111"/>
  <rect x="364" y="140" width="28" height="28" fill="#111111"/>
  <rect x="408" y="140" width="16" height="16" fill="#111111"/>
  <text x="32" y="260" font-family="sans-serif" font-size="18" fill="#555555">50 × 30 mm</text>
</svg>`

export const DEMO_PREVIEW_DATA_URL = `data:image/svg+xml,${encodeURIComponent(PREVIEW_SVG)}`

function message(
  id: string,
  role: AssistantMessage["role"],
  parts: AssistantMessage["parts"],
  ageMs: number,
  status: AssistantMessage["status"] = "complete",
  error?: AssistantError
): AssistantMessage {
  return {
    id,
    role,
    status,
    parts,
    createdAt: Date.now() - ageMs,
    ...(error === undefined ? {} : { error }),
  }
}

function text(value: string) {
  return { type: "text" as const, text: value }
}

function turn(input: {
  id: string
  status: AssistantTurn["status"]
  userMessageId: string
  assistantMessageIds: string[]
  ageMs: number
  toolCalls?: number
  error?: AssistantError
}): AssistantTurn {
  const at = Date.now() - input.ageMs
  return {
    id: input.id,
    status: input.status,
    userMessageId: input.userMessageId,
    assistantMessageIds: input.assistantMessageIds,
    job: {
      id: input.id,
      status: input.status,
      modelSteps: 1,
      toolCalls: input.toolCalls ?? 0,
      startedAt: at,
      settledAt: input.status === "running" ? null : at + 900,
    },
    createdAt: at,
    updatedAt: at + 900,
    ...(input.error === undefined ? {} : { error: input.error }),
  }
}

const READY_CONVERSATION = conversation("demo-ready", "配送标签字段说明", "/templates", 180_000)
const READY_USAGE = usage(4_820, 1_260, 3, ["templates_list"])

function approval(
  input: Omit<AssistantApproval, "conversationId" | "createdAt" | "expiresAt"> & {
    conversationId: string
    ageMs: number
  }
): AssistantApproval {
  const createdAt = Date.now() - input.ageMs
  return {
    id: input.id,
    conversationId: input.conversationId,
    turnId: input.turnId,
    tool: input.tool,
    title: input.title,
    summary: input.summary,
    target: input.target ?? "浏览器本地",
    inputDigest: input.inputDigest,
    status: input.status,
    createdAt,
    expiresAt: createdAt + 2 * 60 * 60_000,
    preview: input.preview,
    ...(input.batch === undefined ? {} : { batch: input.batch }),
    ...(input.result === undefined ? {} : { result: input.result }),
    ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
  }
}

function preset(input: AssistantDemoPreset): AssistantDemoPreset {
  return input
}

export const ASSISTANT_DEMO_PRESETS: readonly AssistantDemoPreset[] = [
  preset({
    id: "ready",
    title: "就绪 · 只读问答",
    proves: "已配置 provider 时，助手能读模板并给出可核对的字段清单。",
    notes: [
      "顶部徽章「已就绪」，显示模型与 provider 主机",
      "助手回复使用 Markdown 渲染，含只读工具调用卡（templates_list 完成）",
      "底部输入框可用，发送按钮可点",
    ],
    route: "/templates",
    activeConversationId: READY_CONVERSATION.id,
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [READY_CONVERSATION],
    snapshots: {
      [READY_CONVERSATION.id]: snapshot({
        conversation: READY_CONVERSATION,
        status: "idle",
        usage: READY_USAGE,
        messages: [
          message("ready-user-1", "user", [text("帮我看看当前模板有哪些字段。")], 95_000),
          message(
            "ready-assistant-1",
            "assistant",
            [
              text(
                "当前模板 `shipping-compact` 有 4 个字段：\n\n- `recipient`：收件人（必填）\n- `address`：地址（必填，多行）\n- `orderId`：订单号（必填）\n- `note`：备注（可选，多行）\n\n需要我按这些字段生成一批标签吗？"
              ),
              {
                type: "tool-result",
                toolCallId: "ready-tool-1",
                name: "templates_list",
                isError: false,
                text: '{"count":2}',
              },
            ],
            94_000
          ),
        ],
        turns: [
          turn({
            id: "ready-turn-1",
            status: "completed",
            userMessageId: "ready-user-1",
            assistantMessageIds: ["ready-assistant-1"],
            ageMs: 95_000,
            toolCalls: 1,
          }),
        ],
      }),
    },
    usage: READY_USAGE,
    audit: [
      {
        id: "ready-audit-1",
        at: new Date(Date.now() - 94_000).toISOString(),
        conversationId: READY_CONVERSATION.id,
        tool: "templates_list",
        status: "ok",
        argumentsDigest: "demo-read",
        argumentsSummary: "读取模板列表",
      },
    ],
    tasks: [
      {
        conversationId: READY_CONVERSATION.id,
        conversationTitle: READY_CONVERSATION.title,
        turnId: "ready-turn-1",
        status: "completed",
        createdAt: Date.now() - 95_000,
        updatedAt: Date.now() - 94_000,
        modelSteps: 1,
        toolCalls: 1,
      },
    ],
  }),

  preset({
    id: "streaming",
    title: "生成中 · 流式与停止",
    proves: "已提交但未出结果时，面板给出「发送中/生成中/思考中」与「停止」的完整反馈。",
    notes: [
      "顶部徽章「生成中」",
      "助手气泡内显示三点跳动与「思考中…」",
      "输入框右下角按钮变为「停止」",
      "输入框仍可编辑，但不会重复提交",
    ],
    route: "/templates",
    activeConversationId: "demo-streaming",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [conversation("demo-streaming", "生成中的对话", "/templates", 4_000)],
    snapshots: {
      "demo-streaming": snapshot({
        conversation: conversation("demo-streaming", "生成中的对话", "/templates", 4_000),
        status: "running",
        usage: usage(980, 0, 1),
        messages: [
          message(
            "streaming-user-1",
            "user",
            [text("给我做一个 50×30mm 的物料标签，含名称、库存数量和二维码。")],
            3_500
          ),
          message("streaming-assistant-1", "assistant", [], 3_400, "streaming"),
        ],
        turns: [
          turn({
            id: "streaming-turn-1",
            status: "running",
            userMessageId: "streaming-user-1",
            assistantMessageIds: ["streaming-assistant-1"],
            ageMs: 3_500,
          }),
        ],
      }),
    },
    usage: usage(980, 0, 1),
    audit: [],
    tasks: [
      {
        conversationId: "demo-streaming",
        conversationTitle: "生成中的对话",
        turnId: "streaming-turn-1",
        status: "running",
        createdAt: Date.now() - 3_500,
        updatedAt: Date.now() - 3_400,
        modelSteps: 1,
        toolCalls: 0,
      },
    ],
  }),

  preset({
    id: "approval",
    title: "审批 · 写操作门禁",
    proves: "写工具在落库前暂停，卡片显示工具名、摘要与有效期，必须显式批准。",
    notes: [
      "审批卡「保存模板候选」带「等待确认」徽章",
      "显示工具 `templates_save`、输入摘要、有效期",
      "提供「批准并保存」与「取消」两个动作",
    ],
    route: "/templates",
    activeConversationId: "demo-approval",
    focusApprovalId: "approval-pending",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [conversation("demo-approval", "保存模板候选", "/templates", 20_000)],
    snapshots: {
      "demo-approval": snapshot({
        conversation: conversation("demo-approval", "保存模板候选", "/templates", 20_000),
        status: "idle",
        usage: usage(1_760, 520, 2, ["templates_preview"]),
        messages: [
          message("approval-user-1", "user", [text("把这个标签保存成我的模板。")], 15_000),
          message(
            "approval-assistant-1",
            "assistant",
            [
              text("候选已生成，保存前需要你确认。"),
              {
                type: "tool-call",
                id: "approval-tool-call",
                name: "templates_save",
                arguments: { name: "演示标签", widthMm: 50, heightMm: 30 },
              },
            ],
            14_000
          ),
        ],
        turns: [
          turn({
            id: "approval-turn-1",
            status: "completed",
            userMessageId: "approval-user-1",
            assistantMessageIds: ["approval-assistant-1"],
            ageMs: 15_000,
            toolCalls: 1,
          }),
        ],
        approvals: [
          approval({
            id: "approval-pending",
            conversationId: "demo-approval",
            turnId: "approval-turn-1",
            tool: "templates_save",
            title: "保存模板候选",
            summary: "演示标签 · 50 × 30 mm · 3 个字段",
            inputDigest: "demo-digest-7f2a",
            status: "pending",
            ageMs: 14_000,
            preview: {
              pngUrl: DEMO_PREVIEW_DATA_URL,
              svgUrl: DEMO_PREVIEW_DATA_URL,
              canvasWidth: 50,
              canvasHeight: 30,
              fieldCount: 3,
              elementCount: 6,
            },
          }),
        ],
      }),
    },
    usage: usage(1_760, 520, 2, ["templates_preview"]),
    audit: [
      {
        id: "approval-audit-1",
        at: new Date(Date.now() - 14_000).toISOString(),
        conversationId: "demo-approval",
        tool: "templates_save",
        status: "approval_required",
        argumentsDigest: "demo-digest-7f2a",
        argumentsSummary: "保存模板候选",
        approvalId: "approval-pending",
      },
    ],
    tasks: [
      {
        conversationId: "demo-approval",
        conversationTitle: "保存模板候选",
        turnId: "approval-turn-1",
        status: "completed",
        createdAt: Date.now() - 15_000,
        updatedAt: Date.now() - 14_000,
        modelSteps: 1,
        toolCalls: 1,
      },
    ],
  }),

  preset({
    id: "approval-batch",
    title: "批量审批 · 逐项标记",
    proves: "一条导入审批逐行标记添加、跳过或有问题，行数多时换成表格，仍是同一份审批。",
    notes: [
      "6 行待确认，表格布局；少于此数时是堆叠卡片",
      "每行三态标记，跳过与有问题可填理由",
      "快捷键 ↑/↓ 换行、1/2/3 标记、r 填理由、⌘/Ctrl+Enter 提交",
    ],
    route: "/inventory",
    activeConversationId: "demo-batch",
    focusApprovalId: "batch-pending",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [conversation("demo-batch", "导入订单物料", "/inventory", 30_000)],
    snapshots: {
      "demo-batch": snapshot({
        conversation: conversation("demo-batch", "导入订单物料", "/inventory", 30_000),
        status: "idle",
        usage: usage(2_140, 660, 3, ["inventory_import"]),
        messages: [
          message("batch-user-1", "user", [text("照这份订单表把物料导入库存。")], 26_000),
          message(
            "batch-assistant-1",
            "assistant",
            [
              text("我整理出 6 条候选物料，逐行确认后再写入。"),
              {
                type: "tool-call",
                id: "batch-tool-call",
                name: "inventory_import",
                arguments: { source: "订单数据 (3).xlsx", rows: 6 },
              },
            ],
            25_000
          ),
        ],
        turns: [
          turn({
            id: "batch-turn-1",
            status: "completed",
            userMessageId: "batch-user-1",
            assistantMessageIds: ["batch-assistant-1"],
            ageMs: 26_000,
            toolCalls: 1,
          }),
        ],
        approvals: [
          approval({
            id: "batch-pending",
            conversationId: "demo-batch",
            turnId: "batch-turn-1",
            tool: "inventory_import",
            title: "导入订单物料",
            summary: "订单数据 (3).xlsx · 6 行待确认",
            inputDigest: "demo-digest-8c41",
            status: "pending",
            ageMs: 25_000,
            preview: null,
            batch: {
              kind: "inventory-import",
              source: "订单数据 (3).xlsx",
              items: [
                {
                  id: "batch-row-1",
                  label: "TPS62933DRLR",
                  detail: "SOT-583 · 1 件",
                  fields: { 型号: "TPS62933DRLR", 封装: "SOT-583", 数量: "1" },
                },
                {
                  id: "batch-row-2",
                  label: "TPD4E05U06DQAR",
                  detail: "USON-10 · 1 件",
                  fields: { 型号: "TPD4E05U06DQAR", 封装: "USON-10", 数量: "1" },
                },
                {
                  id: "batch-row-3",
                  label: "M24C64-FMC6TG",
                  detail: "DFN-8 · 1 件",
                  fields: { 型号: "M24C64-FMC6TG", 封装: "DFN-8", 数量: "1" },
                },
                {
                  id: "batch-row-4",
                  label: "TPS25200DRVR",
                  detail: "WSON-6 · 1 件",
                  fields: { 型号: "TPS25200DRVR", 封装: "WSON-6", 数量: "1" },
                },
                {
                  id: "batch-row-5",
                  label: "CH412K",
                  detail: "SOT-363 · 1 件",
                  fields: { 型号: "CH412K", 封装: "SOT-363", 数量: "1" },
                },
                {
                  id: "batch-row-6",
                  label: "TPS7A2033PDBVR",
                  detail: "SOT23-5 · 1 件",
                  fields: { 型号: "TPS7A2033PDBVR", 封装: "SOT23-5", 数量: "1" },
                },
              ],
            },
          }),
        ],
      }),
    },
    usage: usage(2_140, 660, 3, ["inventory_import"]),
    audit: [
      {
        id: "batch-audit-1",
        at: new Date(Date.now() - 25_000).toISOString(),
        conversationId: "demo-batch",
        tool: "inventory_import",
        status: "approval_required",
        argumentsDigest: "demo-digest-8c41",
        argumentsSummary: "导入 6 行物料",
        approvalId: "batch-pending",
      },
    ],
    tasks: [
      {
        conversationId: "demo-batch",
        conversationTitle: "导入订单物料",
        turnId: "batch-turn-1",
        status: "completed",
        createdAt: Date.now() - 26_000,
        updatedAt: Date.now() - 25_000,
        modelSteps: 1,
        toolCalls: 1,
      },
    ],
  }),

  preset({
    id: "approval-no-preview",
    title: "审批 · 缺少预览",
    proves: "审批没有 artifact 时明确降级，而不是给出空白或假预览。",
    notes: [
      "审批卡显示虚线框「此审批没有预览 artifact」",
      "仍保留工具、摘要、有效期与批准/取消动作",
    ],
    route: "/inventory",
    activeConversationId: "demo-approval-nopreview",
    focusApprovalId: "approval-no-preview",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [conversation("demo-approval-nopreview", "库存调整", "/inventory", 20_000)],
    snapshots: {
      "demo-approval-nopreview": snapshot({
        conversation: conversation("demo-approval-nopreview", "库存调整", "/inventory", 20_000),
        status: "idle",
        usage: usage(2_100, 680, 2, ["inventory_list"]),
        messages: [
          message("nopreview-user-1", "user", [text("把 STM32F103 的库存加 20。")], 15_000),
          message(
            "nopreview-assistant-1",
            "assistant",
            [
              text("调整需要审批，摘要如下。"),
              {
                type: "tool-call",
                id: "nopreview-tool-call",
                name: "inventory_apply_adjustment",
                arguments: { materialId: "STM32F103", kind: "inbound", quantity: 20 },
              },
            ],
            14_000
          ),
        ],
        turns: [
          turn({
            id: "nopreview-turn-1",
            status: "completed",
            userMessageId: "nopreview-user-1",
            assistantMessageIds: ["nopreview-assistant-1"],
            ageMs: 15_000,
            toolCalls: 1,
          }),
        ],
        approvals: [
          approval({
            id: "approval-no-preview",
            conversationId: "demo-approval-nopreview",
            turnId: "nopreview-turn-1",
            tool: "inventory_apply_adjustment",
            title: "库存调整",
            summary: "入库 · STM32F103 · 20",
            inputDigest: "demo-digest-3c91",
            status: "pending",
            ageMs: 14_000,
            preview: null,
          }),
        ],
      }),
    },
    usage: usage(2_100, 680, 2, ["inventory_list"]),
    audit: [],
    tasks: [],
  }),

  preset({
    id: "provider-error",
    title: "失败 · Provider 400",
    proves: "provider 拒绝请求时，回合失败并显示可读原因，而不是静默卡住。",
    notes: [
      "用户气泡保留已发送文本",
      "失败横幅显示错误码「请求无效」与 provider 返回体",
      "输入框仍可继续输入，不进入假死",
    ],
    route: "/templates",
    activeConversationId: "demo-provider-error",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [conversation("demo-provider-error", "请求失败", "/templates", 30_000)],
    snapshots: {
      "demo-provider-error": snapshot({
        conversation: conversation("demo-provider-error", "请求失败", "/templates", 30_000),
        status: "idle",
        usage: usage(640, 0, 1),
        messages: [message("provider-error-user-1", "user", [text("你可以做什么？")], 25_000)],
        turns: [
          turn({
            id: "provider-error-turn-1",
            status: "failed",
            userMessageId: "provider-error-user-1",
            assistantMessageIds: [],
            ageMs: 25_000,
            error: {
              code: "invalid-request",
              message: "Provider 返回 400：The model server refused the request as malformed.",
              retryable: false,
            },
          }),
        ],
      }),
    },
    usage: usage(640, 0, 1),
    audit: [],
    tasks: [],
  }),

  preset({
    id: "unconfigured",
    title: "未配置 · 禁用提交",
    proves: "未配置 provider 时明确引导到 /system，而不是让提交静默失败。",
    notes: [
      "顶部徽章「未配置」",
      "输入框禁用，占位提示配置后可输入",
      "出现「尚未配置 AI 服务」提示与「前往 /system 配置」按钮",
    ],
    route: "/system",
    activeConversationId: "demo-unconfigured",
    status: {
      configured: false,
      model: null,
      providerHost: null,
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: false,
      baseUrl: null,
      model: null,
      apiKeyConfigured: false,
      providerHost: null,
      maxTurnTokens: null,
      source: "unconfigured",
    },
    conversations: [conversation("demo-unconfigured", "未配置的会话", "/system", 60_000)],
    snapshots: {
      "demo-unconfigured": snapshot({
        conversation: conversation("demo-unconfigured", "未配置的会话", "/system", 60_000),
        status: "idle",
        usage: { ...EMPTY_BUCKET, requests: 0, models: {}, tools: {} },
        messages: [],
        turns: [],
      }),
    },
    usage: { ...EMPTY_BUCKET, requests: 0, models: {}, tools: {} },
    audit: [],
    tasks: [],
  }),

  preset({
    id: "provider-down",
    title: "不可用 · 状态读取失败",
    proves: "状态接口本身失败时，面板显示服务不可用并保留重试入口。",
    notes: ["顶部徽章「服务不可用」", "横幅显示失败原因并提供重试", "输入框禁用"],
    route: "/templates",
    activeConversationId: "demo-provider-down",
    statusError: {
      code: "provider-invalid-response",
      message: "无法连接本地助手服务。",
      retryable: true,
    },
    status: {
      configured: false,
      model: null,
      providerHost: null,
      capabilities: CAPABILITIES,
      available: false,
    },
    config: {
      configured: false,
      baseUrl: null,
      model: null,
      apiKeyConfigured: false,
      providerHost: null,
      maxTurnTokens: null,
      source: "unconfigured",
    },
    conversations: [conversation("demo-provider-down", "服务异常", "/templates", 60_000)],
    snapshots: {
      "demo-provider-down": snapshot({
        conversation: conversation("demo-provider-down", "服务异常", "/templates", 60_000),
        status: "idle",
        usage: { ...EMPTY_BUCKET, requests: 0, models: {}, tools: {} },
        messages: [],
        turns: [],
      }),
    },
    usage: { ...EMPTY_BUCKET, requests: 0, models: {}, tools: {} },
    audit: [],
    tasks: [],
  }),

  preset({
    id: "budget",
    title: "用量 · 单轮上限",
    proves: "单轮 token 上限与累计用量可被核对，超限前有明确提示。",
    notes: [
      "用量区显示输入/输出与按模型分桶",
      "显示单轮 token 上限说明与保留已生成内容",
      "任务/审计表列出模型步数与工具调用",
    ],
    route: "/system",
    activeConversationId: "demo-budget",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: 3_000,
      source: "file",
    },
    conversations: [conversation("demo-budget", "接近上限的对话", "/system", 120_000)],
    snapshots: {
      "demo-budget": snapshot({
        conversation: conversation("demo-budget", "接近上限的对话", "/system", 120_000),
        status: "idle",
        usage: usage(2_640, 340, 1, ["inventory_list"]),
        messages: [
          message("budget-user-1", "user", [text("把整张库存表按低库存排序。")], 90_000),
          message(
            "budget-assistant-1",
            "assistant",
            [text("按低库存排序后共 6 条；本轮已接近单轮上限，后续请求会保留已生成内容。")],
            89_000
          ),
        ],
        turns: [
          turn({
            id: "budget-turn-1",
            status: "completed",
            userMessageId: "budget-user-1",
            assistantMessageIds: ["budget-assistant-1"],
            ageMs: 90_000,
            toolCalls: 1,
          }),
        ],
      }),
    },
    usage: usage(2_640, 340, 1, ["inventory_list"]),
    audit: [
      {
        id: "budget-audit-1",
        at: new Date(Date.now() - 89_000).toISOString(),
        conversationId: "demo-budget",
        tool: "inventory_list",
        status: "ok",
        argumentsDigest: "demo-inv",
        argumentsSummary: "读取库存列表",
        revision: 7,
      },
    ],
    tasks: [
      {
        conversationId: "demo-budget",
        conversationTitle: "接近上限的对话",
        turnId: "budget-turn-1",
        status: "completed",
        createdAt: Date.now() - 90_000,
        updatedAt: Date.now() - 89_000,
        modelSteps: 1,
        toolCalls: 1,
      },
    ],
  }),

  preset({
    id: "interrupted",
    title: "中断 · 已停止",
    proves: "用户停止或标签页失联后，回合标记为中断且不伪装成成功。",
    notes: ["助手消息状态为「已中断」", "回合徽章为中断态，输入框恢复可用"],
    route: "/canvas",
    activeConversationId: "demo-interrupted",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [conversation("demo-interrupted", "被中断的对话", "/canvas", 45_000)],
    snapshots: {
      "demo-interrupted": snapshot({
        conversation: conversation("demo-interrupted", "被中断的对话", "/canvas", 45_000),
        status: "idle",
        usage: usage(1_120, 180, 1),
        messages: [
          message("interrupted-user-1", "user", [text("把画布上的标题改成两层。")], 40_000),
          message(
            "interrupted-assistant-1",
            "assistant",
            [text("我正在调整标题图层…")],
            39_500,
            "aborted"
          ),
        ],
        turns: [
          turn({
            id: "interrupted-turn-1",
            status: "aborted",
            userMessageId: "interrupted-user-1",
            assistantMessageIds: ["interrupted-assistant-1"],
            ageMs: 40_000,
          }),
        ],
      }),
    },
    usage: usage(1_120, 180, 1),
    audit: [],
    tasks: [
      {
        conversationId: "demo-interrupted",
        conversationTitle: "被中断的对话",
        turnId: "interrupted-turn-1",
        status: "aborted",
        createdAt: Date.now() - 40_000,
        updatedAt: Date.now() - 39_000,
        modelSteps: 1,
        toolCalls: 0,
      },
    ],
  }),

  preset({
    id: "approval-confirmed",
    title: "审批 · 已确认结果",
    proves: "确认后审批卡转为已确认并显示结果摘要，过程可追溯。",
    notes: ["审批卡「已确认」并展示结果 JSON 摘要", "工具与输入摘要保留，可用于事后核对"],
    route: "/templates",
    activeConversationId: "demo-approval-done",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [conversation("demo-approval-done", "已保存模板", "/templates", 90_000)],
    snapshots: {
      "demo-approval-done": snapshot({
        conversation: conversation("demo-approval-done", "已保存模板", "/templates", 90_000),
        status: "idle",
        usage: usage(3_240, 880, 2, ["templates_save"]),
        messages: [
          message("done-user-1", "user", [text("保存这个标签。")], 85_000),
          message(
            "done-assistant-1",
            "assistant",
            [
              text("已保存为用户模板 `demo-label`。"),
              {
                type: "tool-result",
                toolCallId: "done-tool-call",
                name: "templates_save",
                isError: false,
                text: '{"templateId":"demo-label","revision":1}',
              },
            ],
            84_000
          ),
        ],
        turns: [
          turn({
            id: "done-turn-1",
            status: "completed",
            userMessageId: "done-user-1",
            assistantMessageIds: ["done-assistant-1"],
            ageMs: 85_000,
            toolCalls: 1,
          }),
        ],
        approvals: [
          approval({
            id: "approval-confirmed",
            conversationId: "demo-approval-done",
            turnId: "done-turn-1",
            tool: "templates_save",
            title: "保存模板候选",
            summary: "演示标签 · 50 × 30 mm · 3 个字段",
            inputDigest: "demo-digest-7f2a",
            status: "confirmed",
            ageMs: 84_500,
            preview: {
              pngUrl: DEMO_PREVIEW_DATA_URL,
              svgUrl: DEMO_PREVIEW_DATA_URL,
              canvasWidth: 50,
              canvasHeight: 30,
              fieldCount: 3,
              elementCount: 6,
            },
            result: { status: "ok", data: { templateId: "demo-label", revision: 1 } },
          }),
        ],
      }),
    },
    usage: usage(3_240, 880, 2, ["templates_save"]),
    audit: [
      {
        id: "done-audit-1",
        at: new Date(Date.now() - 84_000).toISOString(),
        conversationId: "demo-approval-done",
        tool: "templates_save",
        status: "ok",
        argumentsDigest: "demo-digest-7f2a",
        argumentsSummary: "保存模板候选",
        revision: 1,
        approvalId: "approval-confirmed",
      },
    ],
    tasks: [
      {
        conversationId: "demo-approval-done",
        conversationTitle: "已保存模板",
        turnId: "done-turn-1",
        status: "completed",
        createdAt: Date.now() - 85_000,
        updatedAt: Date.now() - 84_000,
        modelSteps: 1,
        toolCalls: 1,
      },
    ],
  }),

  preset({
    id: "netlist-review",
    title: "网表候选 · 结构化审核",
    proves:
      "网表识别结果先进入结构化候选审核，用户可编辑实例、拆分/合并并选择生成需求草稿或写入库存物料。",
    notes: [
      "待确认审批卡显示 2 个候选 / 3 个实例",
      "展开「说明与证据」可查看并编辑 designator 级实例",
      "提供「生成需求草稿」与「写入库存物料」两个独立动作",
    ],
    route: "/inventory",
    activeConversationId: "demo-netlist",
    focusApprovalId: "netlist-pending",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [
      conversation("demo-netlist", "控制板网表识别", "/inventory", 25_000),
      conversation("demo-netlist-partial", "控制板网表识别（部分）", "/inventory", 25_000),
      conversation("demo-netlist-image-error", "图片网表识别失败", "/inventory", 25_000),
    ],
    snapshots: {
      "demo-netlist": snapshot({
        conversation: conversation("demo-netlist", "控制板网表识别", "/inventory", 25_000),
        status: "idle",
        usage: usage(2_400, 760, 2, ["inventory_netlist_candidates"]),
        messages: [
          message("netlist-user-1", "user", [text("识别这份网表并整理成候选。")], 20_000),
          message(
            "netlist-assistant-1",
            "assistant",
            [
              text("已识别 2 个候选、3 个实例，请核对后选择写入方式。"),
              {
                type: "tool-call",
                id: "netlist-tool-call",
                name: "inventory_netlist_candidates",
                arguments: { name: "控制板", source: "board.enet", buildQuantity: 1 },
              },
            ],
            19_000
          ),
        ],
        turns: [
          turn({
            id: "netlist-turn-1",
            status: "completed",
            userMessageId: "netlist-user-1",
            assistantMessageIds: ["netlist-assistant-1"],
            ageMs: 20_000,
            toolCalls: 1,
          }),
        ],
        approvals: [
          approval({
            id: "netlist-pending",
            conversationId: "demo-netlist",
            turnId: "netlist-turn-1",
            tool: "inventory_netlist_candidates",
            title: "网表候选审核",
            summary: "控制板 · 2 个候选 / 3 个实例 · board.enet",
            inputDigest: "demo-digest-netlist",
            status: "pending",
            ageMs: 19_000,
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
              warnings: [],
              items: [
                {
                  id: "c1",
                  fullName: "100nF/0402/±10%/50V/X7R",
                  baseName: "100nF",
                  variantName: "0402/±10%/50V/X7R",
                  packageName: "0402",
                  description: "陶瓷电容",
                  deviceDetails: "",
                  quantity: 2,
                  designators: ["C1", "C2"],
                  instances: [
                    {
                      designator: "C1",
                      partName: "",
                      value: "100nF",
                      packageName: "0402",
                      quantity: 1,
                      evidence: ["board.enet · line 1 · C1 100nF"],
                    },
                    {
                      designator: "C2",
                      partName: "",
                      value: "100nF",
                      packageName: "0402",
                      quantity: 1,
                      evidence: ["board.enet · line 2 · C2 100nF"],
                    },
                  ],
                  needsAttention: [],
                  evidence: ["board.enet · line 1-2"],
                  match: {
                    status: "existing",
                    materialId: "material-demo-100nf",
                    currentQuantity: 8,
                    packageName: "0402",
                    note: null,
                  },
                },
                {
                  id: "c2",
                  fullName: "10kΩ/0402/±1%",
                  baseName: "10kΩ",
                  variantName: "0402/±1%",
                  packageName: "0402",
                  description: "厚膜电阻",
                  deviceDetails: "",
                  quantity: 1,
                  designators: ["R1"],
                  instances: [
                    {
                      designator: "R1",
                      partName: "",
                      value: "10kΩ",
                      packageName: "0402",
                      quantity: 1,
                      evidence: ["board.enet · line 3 · R1 10kΩ"],
                    },
                  ],
                  needsAttention: [],
                  evidence: ["board.enet · line 3"],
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
      }),
      "demo-netlist-partial": snapshot({
        conversation: conversation(
          "demo-netlist-partial",
          "控制板网表识别（部分）",
          "/inventory",
          25_000
        ),
        status: "idle",
        usage: usage(1_200, 400, 1, ["inventory_netlist_candidates"]),
        messages: [
          message(
            "netlist-partial-user",
            "user",
            [text("识别这份 PDF 网表，只有前 1 页可读。")],
            20_000
          ),
          message(
            "netlist-partial-assistant",
            "assistant",
            [text("已识别 1 个候选，第 2 页未处理，请确认部分覆盖。")],
            19_000
          ),
        ],
        turns: [
          turn({
            id: "netlist-partial-turn",
            status: "completed",
            userMessageId: "netlist-partial-user",
            assistantMessageIds: ["netlist-partial-assistant"],
            ageMs: 20_000,
            toolCalls: 1,
          }),
        ],
        approvals: [
          approval({
            id: "netlist-partial-pending",
            conversationId: "demo-netlist-partial",
            turnId: "netlist-partial-turn",
            tool: "inventory_netlist_candidates",
            title: "网表候选审核（部分）",
            summary: "控制板 · 1 个候选 / 1 个实例 · 第 2 页未处理",
            inputDigest: "demo-digest-netlist-partial",
            status: "pending",
            ageMs: 19_000,
            batch: {
              kind: "netlist-candidates",
              source: "board.pdf",
              name: "控制板",
              buildQuantity: 1,
              coverage: {
                format: "pdf",
                formatConfidence: 0.88,
                instanceCount: 1,
                componentCount: 1,
                declaredCount: 2,
                partial: true,
                unprocessed: ["第 2 页"],
              },
              warnings: ["coverage.unprocessed 非空，已自动标记为部分覆盖。"],
              items: [
                {
                  id: "p1",
                  fullName: "100nF/0402",
                  baseName: "100nF",
                  variantName: "0402",
                  packageName: "0402",
                  description: "陶瓷电容",
                  deviceDetails: "",
                  quantity: 1,
                  designators: ["C1"],
                  instances: [
                    {
                      designator: "C1",
                      partName: "",
                      value: "100nF",
                      packageName: "0402",
                      quantity: 1,
                      evidence: ["board.pdf · 第 1 页 · C1 100nF"],
                    },
                  ],
                  needsAttention: [],
                  evidence: ["board.pdf · 第 1 页"],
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
      }),
      "demo-netlist-image-error": snapshot({
        conversation: conversation(
          "demo-netlist-image-error",
          "图片网表识别失败",
          "/inventory",
          25_000
        ),
        status: "idle",
        usage: usage(600, 0, 1),
        messages: [message("netlist-image-user", "user", [text("识别这张网表图片。")], 20_000)],
        turns: [
          turn({
            id: "netlist-image-turn",
            status: "failed",
            userMessageId: "netlist-image-user",
            assistantMessageIds: [],
            ageMs: 20_000,
            error: {
              code: "invalid-request",
              message: "Provider 拒绝图片输入：当前模型不支持图片，请改用文本网表或其它模型。",
              retryable: false,
            },
          }),
        ],
      }),
    },
    usage: usage(2_400, 760, 2, ["inventory_netlist_candidates"]),
    audit: [
      {
        id: "netlist-audit-1",
        at: new Date(Date.now() - 19_000).toISOString(),
        conversationId: "demo-netlist",
        tool: "inventory_netlist_candidates",
        status: "approval_required",
        argumentsDigest: "demo-digest-netlist",
        argumentsSummary: "网表候选审核",
        approvalId: "netlist-pending",
      },
    ],
    tasks: [
      {
        conversationId: "demo-netlist",
        conversationTitle: "控制板网表识别",
        turnId: "netlist-turn-1",
        status: "completed",
        createdAt: Date.now() - 20_000,
        updatedAt: Date.now() - 19_000,
        modelSteps: 1,
        toolCalls: 1,
      },
    ],
  }),

  preset({
    id: "batch",
    title: "批量 · 数据整理",
    proves: "批量入口把自由文本整理成可校验的表格行，再交回模板工作区。",
    initialMode: "batch",
    notes: [
      "面板打开即是「批量」标签",
      "选择模板、粘贴文本、查看问题统计与预览表",
      "可「应用到模板表格」",
    ],
    route: "/templates",
    activeConversationId: "demo-batch",
    status: {
      configured: true,
      model: "demo-model",
      providerHost: "demo.local",
      capabilities: CAPABILITIES,
      available: true,
    },
    config: {
      configured: true,
      baseUrl: "https://demo.local/v1",
      model: "demo-model",
      apiKeyConfigured: true,
      providerHost: "demo.local",
      maxTurnTokens: null,
      source: "file",
    },
    conversations: [
      conversation("demo-batch", "批量整理", "/templates", 30_000, "shipping-compact"),
    ],
    snapshots: {
      "demo-batch": snapshot({
        conversation: conversation(
          "demo-batch",
          "批量整理",
          "/templates",
          30_000,
          "shipping-compact"
        ),
        status: "idle",
        usage: usage(760, 240, 1),
        messages: [],
        turns: [],
      }),
    },
    usage: usage(760, 240, 1),
    audit: [],
    tasks: [],
  }),
]

export const DEFAULT_ASSISTANT_DEMO_PRESET_ID = "ready"

export function resolveAssistantDemoPreset(
  presetId: string | null | undefined
): AssistantDemoPreset {
  if (!presetId) {
    return (
      ASSISTANT_DEMO_PRESETS.find((entry) => entry.id === DEFAULT_ASSISTANT_DEMO_PRESET_ID) ??
      ASSISTANT_DEMO_PRESETS[0]
    )
  }
  return ASSISTANT_DEMO_PRESETS.find((entry) => entry.id === presetId) ?? ASSISTANT_DEMO_PRESETS[0]
}

export function readAssistantDemoPresetParam(search: string): string | null {
  const params = new URLSearchParams(search)
  return params.get("preset")
}
