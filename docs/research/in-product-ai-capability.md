# Tuckmark 内置 AI 能力：技术方案与功能需求

> 历史研究：本文记录 server-only `pi-durable` 方案的技术选型。当前合同已由 `docs/adr/0003-browser-assistant-harness.md` 与 `docs/specs/in-product-assistant/SPEC.md` 取代；本文不再定义当前架构。

状态：已实现过的 server-only 方案，现由 ADR 0003 取代；保留作选型记录。

## 摘要

Tuckmark 内置 AI 的定位是“在同一个工作台里，把自然语言意图变成可校验、可预览、可撤销的模板、数据和打印操作”，不是把模型塞进渲染链路。

三条主结论：

1. AI 运行时归 DEVD（`server-http`）。密钥、工具执行、会话与任务状态都在本地服务内，`browser-static` 不直接调用模型。
2. 模型只产出候选结构化数据。模板包、库存调整、打印请求仍必须经过现有 zod schema、`parseUserTemplatePackage`、修订号校验和用户确认，确定性路径是唯一写入通道。
3. 采用 blog-26 同栈的 `@earendil-works/pi-durable` 作为 durable harness（精确锁版本），复用其会话、任务、工具循环与压缩；审批、修订号与业务写入仍由 DEVD 决定。

## 1. 参考项目 blog-26 的 AI 集成

参考项目当前位于 `main`（`89bac5bf`）。其助手是一个“应用自有存储 + 持久生成任务 + 服务端工具循环 + 客户端快照”的系统。

### 1.1 服务端结构

| 关注点 | 实现 | 证据 |
| --- | --- | --- |
| 会话/消息/任务/审批/用量归属 | 应用自有 SQLite 表，前台身份与助手存储独立边界 | `docs/adr/0038-frontend-identity-and-assistant-storage-boundary.md`；`src/lib/assistant-storage.ts` |
| 生成与界面解耦 | 应用持久 `generation_jobs` + 每轮独立 harness 执行；租约、pump、AbortController、重启恢复 | `src/server/assistant/runtime.ts`；`docs/adr/0036-assistant-generation-independent-of-ui-lifecycle.md` |
| 助手执行 | `pi-durable` harness（每轮 `:memory:`）+ `pi-ai`；应用 SQLite 持有消息与任务真相 | `src/server/assistant/pi-answer.ts:213-270` |
| 提交幂等 | `POST` 返回 `202`，`idempotency-key` 与 `clientRequestId` 去重 | `src/server/assistant/api.ts:248-290` |
| 进度传输 | 服务端提供快照 SSE（`id: eventSequence`，250ms 变化推送） | `src/server/assistant/api.ts:158-246` |
| 工具循环 | `search.query` + `web_search`，私有上下文存在时用用户原问题替换模型生成的查询词 | `src/server/assistant/pi-answer.ts` |
| 写操作审批 | 单次使用、并发 in-flight 去重、过期失效 | `src/server/assistant/approvals.ts` |
| 用量与额度 | provider 调用级记录、估算回填、滚动窗口配额 | `src/lib/ai-usage.ts`；`docs/adr/0035-personal-assistant-quota-and-sitewide-ai-metering.md` |
| 模型配置 | OpenAI-compatible `baseUrl` / `model` / `apiKey`，DB 覆盖 env，密钥加密存储 | `src/server/services/llm-settings.ts` |

### 1.2 客户端结构

- `site/lib/assistant-client.ts` 只做 fetch：列表、快照、发送、停止、审批。
- `site/components/KnowledgeAssistant.tsx` 同时支持悬浮面板与全页；没有乐观消息气泡，发送后等待快照；重试复用同一个 `requestId`。
- 实际传输是轮询：生成中 650ms，空闲 2400ms；服务端 SSE 存在但未被该客户端使用，`eventSequence` 也没有作为游标使用。
- 引用、过程步骤、审批卡片都是消息模型的一部分，不是独立的 UI 状态。

### 1.3 可复用与不适用

| 模式 | 决策 | 理由 |
| --- | --- | --- |
| 持久生成任务（harness） | 采用 `pi-durable` | 关闭面板、切换路由不丢生成；刷新与进程重启可恢复 |
| 自建工具循环 | 不采用 | harness 已提供 turn、task、工具调度、压缩与中止；自建只保留业务适配层 |
| 快照轮询 | 采用 | 本地 HTTP 成本低，实现比流式事件少一半状态 |
| 提交幂等键 | 采用 | 双击、重试、刷新重发都不会产生双份消耗 |
| 单次审批 + 过期 | 采用 | 写操作必须由人确认，且不能重复执行 |
| 用量记录 | 简化采用 | 用 `harness.usage()` 汇总会话，本地单用户不需要配额 |
| 多租户前台身份 | 不采用 | Tuckmark 是单机单用户产品 |
| 滚动配额与站点统计 | 不采用 | 没有多用户计费边界 |
| 服务端 SSE 快照 | 暂不采用 | 轮询已够用；保留 `sequence` 供后续升级 |
| 服务端 Web 搜索 | 可选 | 标签场景默认不需要联网，联网检索应显式开启 |

## 2. Tuckmark 现状与约束

- Web 是 React 19 + Vite + TanStack Router/Query，`ApiClient` 边界隔离 `server-http`、`browser-static`、`demo`（`apps/web/src/api-client.ts:84-451`，`apps/web/src/runtime.ts:72-119`）。
- DEVD 是 `server-http` 的唯一数据所有者：模板、版本、工作副本、设置、库存、备份都在数据目录；每次变更携带 `expectedRevision`，冲突返回 `409`（`packages/server/src/devd-data-service.ts:938-1067`）。
- 已有 SSE 只传业务修订号，不传业务内容（`packages/server/src/index.ts:555-580`）。
- 本地服务已有 loopback + origin 守卫，且覆盖 `/api/data` 与 `/api/agent-import`（`packages/server/src/index.ts:365-394`）。
- Agent 导入已有成熟模式：高熵 session secret、30 分钟 TTL、事件完成、确认后服务端事务写入（`packages/server/src/agent-import-service.ts:1-120`）。
- MCP 工具已存在，但发布的 stdio 入口没有注入 `McpTemplateDataService`，托管模板工具在发布二进制中不可用（`packages/mcp/src/index.ts:617-625`）。
- 既有 Spec 明确两处“不内置 LLM”的边界：模板包由 Agent 生成后确定性校验（`docs/specs/tk8wb-tuckmark-workbench-and-freeform-canvas/SPEC.md:669`），Agent 导入不由 Tuckmark 解析订单或调用模型（`docs/specs/unfdx-tuckmark-agent-assisted-inventory-intake/SPEC.md:5`）。

本方案是一次显式的产品边界扩展：新增“内置助手”能力，但不改变上述确定性契约。旧 Spec 在实现落地时需要同步修订，而不是被静默绕过。

## 3. 目标架构

```mermaid
flowchart LR
  subgraph Web["apps/web (server-http)"]
    Panel["AssistantPanel<br/>drawer + context chip"]
    Client["assistant-client<br/>poll snapshot"]
  end

  subgraph DEVD["packages/server"]
    Routes["/api/assistant/*<br/>loopback guard"]
    Adapter["AssistantHarness adapter<br/>submit / abort / snapshot"]
    Tools["Business tool adapters<br/>zod validation"]
    Ctx["Context builder<br/>route scoped"]
  end

  subgraph Pkg["packages/assistant"]
    Harness["pi-durable<br/>turns + tasks + tools"]
    Models["pi-ai<br/>openai-completions"]
    Storage["JsonlStorage<br/>one dir per conversation"]
    Projections["app projections<br/>approvals / audit / usage"]
  end

  subgraph Data["Local state"]
    Business["DEVD business data<br/>revision guarded"]
    Chat[".tuckmark/assistant<br/>excluded from archives"]
    Config["Tuckmark/ai.json<br/>0600 secrets"]
  end

  LLM["Provider endpoint"]

  Panel --> Client --> Routes
  Routes --> Adapter --> Harness
  Harness --> Models --> LLM
  Adapter --> Ctx
  Adapter --> Tools
  Harness --> Tools
  Tools --> Business
  Harness --> Storage --> Chat
  Adapter --> Projections --> Chat
  Routes --> Config
```

职责划分：

- `packages/assistant`：`AssistantHarness` 封装、模型注册、业务工具定义（TypeBox）、每会话 `JsonlStorage`、审批/审计/用量投影。不依赖 Express，只读写自己的 `.tuckmark/assistant`。
- `packages/server`：路由、loopback 守卫、上下文装配、业务工具适配器（zod 校验后调用 `ServerService`、`DevdDataService`、库存插件）、配置读写。
- `apps/web`：面板、上下文 chip、审批卡、用量视图；只消费 `/api/assistant/*`。
- `browser-static` 与 `demo`：不发起模型请求；`demo` 使用脚本化 Mock 客户端。

## 4. 技术选型

选型原则：优先复用仓库已有依赖与约定；新增依赖必须换来无法用小代码补足的能力。所有选择都服务于三个约束：本地单用户、确定性写入、可测试。

| 层 | 选型 | 拒绝的备选 | 理由 |
| --- | --- | --- | --- |
| Provider 协议 | OpenAI-compatible（由 `pi-ai` 的 `openai-completions` 实现） | Anthropic 原生、Bedrock 原生 | 一个 provider 覆盖 OpenAI、DeepSeek、Ollama、OpenRouter、LM Studio、vLLM；原生协议不在 v1 范围 |
| HTTP 与流解析 | `pi-ai` 的 provider stream | 自写 SSE 解析、厂商 SDK | 工具调用分片、usage、`finish_reason` 与错误分类由 harness 统一处理；参考项目已验证 |
| Agent 编排 | `@earendil-works/pi-durable`（精确锁版本，见 4.1） | 自建循环、LangChain、Vercel AI SDK | 需要 durable turn、工具调度、压缩、中止与恢复；自建这些隐藏成本高于接入成本 |
| 工具调用 | `pi-durable` `defineTool` + TypeBox，顺序执行 | 并行工具调用 | 写操作必须逐个审批；顺序执行让审批与审计可线性解释 |
| 存储 | `JsonlStorage`（每会话一个目录）+ 应用侧 JSON 投影 | SQLite（`bun:sqlite` 绑定 Bun，`node:sqlite` 需迁移）、单一 JSON 树 | Node 与 Bun 都能跑，无需双 SQLite 适配；删除会话即删目录，损坏隔离在单会话 |
| 服务端框架 | 现有 Express 5 `createApp` 追加路由 | Hono、Fastify | 不引入第二套中间件与错误约定 |
| 校验 | TypeBox（工具入参）+ zod v4（HTTP 与业务边界） | 单一 schema 方案 | harness 的 `defineTool` 接受 TypeBox；业务写入仍用既有 zod schema，契约测试保证两者一致 |
| Web 数据 | TanStack Query 读取快照 + React 本地状态机 | Zustand、XState | 已有 Query 缓存与失效约定；面板状态是单一 discriminated union，不需要状态库 |
| Markdown | 复用 `apps/web/src/markdown-content.tsx` | 新增渲染器 | 已具备 GFM、`skipHtml`、图片降级为 alt 文本，符合“模型输出不可信” |
| UI 原语 | 现有 Radix Sheet/Dialog + Tailwind token | 新组件库 | 设备抽屉已证明右侧 Sheet 模式可用 |
| 密钥存储 | `Tuckmark/ai.json` 0600 + env 覆盖 | 系统钥匙串、加密数据库 | v1 不引入原生依赖；0600 文件是本地单用户的现实边界，后续可加钥匙串 |
| 用量统计 | provider `usage` 优先，`字符数/4` 估算兜底 | tiktoken | 估算误差可接受；tokenizer 与模型绑定，增加体积且经常过期 |
| 取消与超时 | harness `abortSubmission` / `abortTask` + `AbortSignal` | 进程级 kill | 中止要落盘并可恢复，不能只断连接 |
| 检索 | 无向量库；工具直接查模板与库存索引 | 嵌入 + 向量数据库 | 本地数据可枚举、规模小、要求新鲜；RAG 会引入索引同步与第二套一致性 |
| 测试 | Vitest + `MemoryStorage`/`JsonlStorage` + 真实 HTTP 假 provider + Playwright | MSW、录制回放 | harness 可用内存存储做契约测试；假 provider 可脚本化工具调用、崩溃与恢复 |
| 日志 | 结构化 console + `audit.jsonl` | OpenTelemetry | 单机产品不需要分布式追踪；审计要的是可读、可清空 |

### 4.1 Harness 决策：采用 `pi-durable`

决策：v1 采用 `@earendil-works/pi-durable@1.0.2` + `@earendil-works/pi-ai@1.0.2` + `@earendil-works/chord`，与参考项目同栈；由 `packages/assistant` 的 `AssistantHarness` 包一层，业务代码不直接 import harness。此前“自建循环”的结论由本节替代。

采用理由：

1. durable before show：turn、tool call 与任务状态先提交存储再展示，进程崩溃后重开存储可继续；这正是关闭面板、刷新与重启场景需要的行为。
2. 工具循环的隐藏成本高：流式 tool call 分片、provider 差异、usage 归一化、中止与恢复、上下文压缩，自建都要补，且容易在边缘情况出错。
3. 参考项目已在生产路径验证同一套 API（`Harness.open`、`root.submit`、`defineTool`、`usage`、`abort`），接入路径可参照而非从零设计。

与参考项目的差异：参考项目用 `:memory:` harness 执行每一轮，消息与任务真相在应用 SQLite；Tuckmark 没有多租户数据库，因此直接用每会话持久 `JsonlStorage` 作为真相，应用只保留审批、审计与用量投影。这样省掉一套应用级任务表，但接受 JSONL 增长与 harness 存储格式的升级成本。

接入约束：

- 存储：`openNodeJsonlStorage`（`@earendil-works/pi-durable/storage/jsonl/node`）放在 `.tuckmark/assistant/conversations/<id>/harness/`。每会话一个存储目录，删除会话即删目录，损坏隔离在单会话；不使用 SQLite，避免 Bun/Node 双适配，也不引入 `NodeExecutionEnv` 的 shell 能力。
- 模型：`pi-ai` 的 `openai-completions` provider；`auth.resolve` 动态读取 `ai.json`/env，配置变更无需重启；`maxRetries: 0`，重试与预算由应用控制。
- 工具：只注册业务工具；绝不安装 harness 自带的 `CodingTools`（`read`/`write`/`edit`/`bash`）。`defineTool` 用 TypeBox 描述模型可见入参，业务适配器内再用 zod 校验完整请求。
- 审批：写工具在 `execute` 中返回 `approval_required` 并落审批记录，turn 正常结束；确认端点直接执行同一工具实现（参考项目做法），不自动续跑，避免二次计费与重复副作用。
- 用量：`harness.usage()` 汇总会话累计；应用侧另记每次 provider 调用的 usage 投影，供预算与 `/system` 展示。

风险与缓解：

| 风险 | 缓解 |
| --- | --- |
| Experimental API 变更 | 精确锁 `1.0.2`；只在 `AssistantHarness` 内 import；升级单独 PR + 契约测试 + spike |
| 安装与二进制体积 | 只从 `pi-ai/api/openai-completions`、`pi-ai/models` 导入；构建后测 `bun build --compile` 产物体积，超预算则回退到自写 provider 层 |
| TypeBox 与 zod 双 schema | 工具入参用 TypeBox，业务边界用 zod；契约测试对同一输入断言两边判定一致 |
| JSONL 增长与损坏 | 每会话独立目录 + 30 天/200 条上限；`JsonlCorruptionError` 只标记单会话，UI 提供“重建会话” |
| 恢复行为不可控 | 恢复不重新执行已提交的写工具；未确认写操作停在 `approval_required`；审批仍单次、过期失效 |

回退路径：`AssistantHarness` 暴露 `submit`、`abort`、`snapshot`、`usage` 四个方法；若 harness 成为阻塞，替换实现不影响路由、审批与 UI。

补充约束：

- 新包 `packages/assistant` 使用 ESM + `tsc` 构建，与 `core`/`server` 一致；不依赖 Express，不读数据目录。
- 不内置默认模型名；未配置时功能禁用。UI 只给示例占位（OpenAI、DeepSeek、Ollama 各一个），能力要求为“流式 + 工具调用”，视觉能力可选。
- 不引入 provider 特有的提示缓存或 reasoning 参数；这些属于后续能力探测，不进 v1 契约。

## 5. 关键决策

### D1 AI 只在 `server-http` 运行

`browser-static` 没有服务端密钥托管、没有持久任务、也没有可审批的写通道。浏览器直连 provider 会把密钥放进 IndexedDB，并受 CORS 与供应商策略限制，因此拒绝。

`browser-static` 的助手入口显示“需要本地服务”，并保留现有 Agent 包导入与 CLI 路径。静态 Pages 演示只展示 Mock 助手。

### D2 密钥与模型配置在数据目录之外

配置写入平台配置目录的 `Tuckmark/ai.json`（权限 `0600`），环境变量 `TUCKMARK_AI_BASE_URL` / `TUCKMARK_AI_API_KEY` / `TUCKMARK_AI_MODEL` 覆盖文件值。

理由：数据目录会进入 ZIP 导出与备份（`buildArchive` 只含 runtime 与 inventory，但配置若放进数据目录会随导出泄漏）。密钥永不出现在 `/api/assistant/status`、日志、归档、审计记录中；设置接口只接受写入，不回读明文。

### D3 v1 使用快照轮询

`POST` 提交后立即返回 submission id；客户端在会话有运行中任务时每 700ms 拉取会话快照，空闲时停止轮询。快照带单调 `sequence`，为后续 SSE 升级保留游标。

理由：本地 HTTP 轮询成本可忽略；轮询没有连接生命周期、重连与背压问题。参考项目服务端虽然实现了 SSE，客户端最终仍选择轮询。

### D4 会话与任务状态由 harness 持久化

每个会话一个 `JsonlStorage` 目录。`conversation.submit` 在返回前提交用户消息与任务状态；DEVD 重启后 `Harness.open` 恢复未完成任务。应用先用 `Storage.submissionByRequest(conversationId, requestId)` 去重，再决定是否提交；中止通过 `abortSubmission` / `abortTask` 落盘。

恢复只继续已提交的模型 turn。写工具的结果在崩溃前已作为 tool result 提交，不会因恢复而重新执行；未确认的写操作仍停在 `approval_required`，等用户确认。

### D5 工具定义在 assistant 包，业务实现与审批在 server

`packages/assistant` 用 `defineTool` 定义工具名、TypeBox 入参、读写属性与执行接口；`packages/server` 注入具体实现（`ServerService`、`DevdDataService`、库存插件），并在执行前做 zod 校验与审批判定。

不安装 harness 自带的 `CodingTools`。v1 不重构 MCP；P5 再把 MCP 模板工具切到同一业务适配层，消除“助手能改模板、发布版 MCP 不能”的能力漂移。

### D6 确定性边界不可绕过

- 模板：模型输出 `tuckmark.user-template-package.v1` 候选 JSON，服务端用现有 schema 与 `parseUserTemplatePackage` 校验，再走现有预览渲染；保存动作由用户确认，写入仍用 `expectedRevision`。
- 画布：v1 只支持“生成新草稿/整包替换”，不做逐元素 patch；整包仍走同一校验与预览。
- 库存：只通过现有 Agent 导入会话草案 + 确认页写入，不新增旁路写接口。
- 打印：必须先渲染预览 artifact，用户在审批卡确认后才调用 `print*`。

### D7 上下文按路由装配且显式可控

上下文构建器只读取当前路由需要的最小事实：当前路由、选中模板摘要、当前草稿的元素摘要、打印机与就绪状态、库存计数或指定物料。默认不发送完整工作副本；用户可用“带上当前草稿”开关显式扩大范围。

所有外部内容（模板文本、物料描述、错误信息）按数据对待，不作为指令执行；系统提示明确声明这一点。

### D8 预算是硬限制

每轮最多 8 个模型步、12 次工具调用、5 分钟墙钟时间、可配置 token 上限。模型步与工具调用由 harness hook 计数，超限抛错终止任务并返回 `budget-exceeded`；已生成内容保留。用户可随时停止。

### D9 会话是临时数据

默认保留 30 天，最多 200 条会话，可在 `/system` 一键清空。会话存放在 `.tuckmark/assistant/`，不进入数据导出、备份或归档；删除数据目录即删除会话。

### D10 Demo 模式不触网

`DemoApiClient` 增加 `assistant` 能力：固定脚本回复、固定审批卡、固定引用，用于 Storybook、Pages 演示与 Playwright；任何情况下都不读取真实密钥。

## 6. 数据模型

harness 的 JSONL 存储是消息与任务的唯一真相；应用只拥有元数据、审批、审计与用量投影。

```text
.tuckmark/assistant/
├── conversations/<id>/
│   ├── meta.json                 # 标题、创建/更新时间、状态、路由上下文
│   ├── harness/                  # JsonlStorage：main.jsonl + sidecars
│   └── approvals/<approvalId>.json
├── audit.jsonl                   # 工具审计：名称、参数摘要、结果、修订号、时间
└── usage.json                    # 本机累计 token 与调用数
```

删除会话即删除对应目录；`JsonlCorruptionError` 只标记该会话，不影响其他会话。应用不手改 `harness/` 内的文件。

应用侧类型：

```ts
type AssistantConversationMeta = {
  schema: "tuckmark.assistant-conversation.v1"
  id: string
  title: string | null
  createdAt: string
  updatedAt: string
  status: "active" | "deleted"
  context: { route: string; templateId: string | null; includeDraft: boolean }
}

type AssistantApproval = {
  schema: "tuckmark.assistant-approval.v1"
  id: string
  conversationId: string
  tool: string
  title: string
  summary: string
  preview: unknown
  inputDigest: string
  status: "pending" | "confirmed" | "failed" | "expired"
  expiresAt: string
  result?: { status: "ok"; data: unknown } | { status: "error"; code: string; message: string }
}
```

`AssistantSnapshot` 是投影：从 harness entries 读取消息与工具调用，从 task 读取运行状态，再合并 meta、approvals 与 usage。没有独立的 message/job 表。

## 7. API 契约

全部挂在 loopback + origin 守卫下，与 `/api/data` 同级。

| 方法 | 路径 | 语义 |
| --- | --- | --- |
| GET | `/api/assistant/status` | 配置状态、模型名、provider host、能力探测、运行中任务数 |
| PUT | `/api/assistant/config` | 写入 baseUrl/model/apiKey（密钥只写不读） |
| POST | `/api/assistant/config/test` | 最小连通性探测，返回分类错误 |
| GET | `/api/assistant/conversations` | 会话列表（分页） |
| POST | `/api/assistant/conversations` | 创建会话（可带路由上下文） |
| GET | `/api/assistant/conversations/:id` | 会话快照（harness 投影 + 审批 + 运行状态 + sequence） |
| DELETE | `/api/assistant/conversations/:id` | 删除会话 |
| POST | `/api/assistant/conversations/:id/messages` | 提交一轮，`idempotency-key`，映射到 `SubmissionDraft.requestId`，返回 `202 {submissionId}` |
| POST | `/api/assistant/conversations/:id/stop` | `abortSubmission` / `abortTask`，落盘后返回 |
| POST | `/api/assistant/conversations/:id/approvals/:approvalId/confirm` | `confirm` / `cancel` |
| GET | `/api/assistant/usage` | `harness.usage()` 汇总的 token 与调用数 |
| GET | `/api/assistant/audit` | 最近工具审计记录 |

错误体统一为 `{ status: "error", code, message, retryable }`，`code` 固定集合：`provider-unconfigured`、`provider-auth`、`provider-rate-limit`、`provider-timeout`、`provider-invalid-response`、`tool-error`、`approval-expired`、`revision-conflict`、`budget-exceeded`、`interrupted`。

## 8. 工具目录与审批矩阵

| 工具 | 类型 | 审批 | 底层 | 说明 |
| --- | --- | --- | --- | --- |
| `templates_list` | 读 | 否 | `ServerService.listTemplates` + DEVD 列表 | 含系统与用户模板摘要 |
| `templates_get` | 读 | 否 | DEVD `template.json` + 版本 | 返回包与字段契约 |
| `templates_preview` | 读 | 否 | `previewTemplate` / `previewCanvas` | 产出 artifact 供审批卡展示 |
| `printers_list` | 读 | 否 | `listPrinters` | 不连接设备 |
| `printers_probe` | 读 | 否 | `probePrinter` | 限流，不发送打印数据 |
| `artifacts.list` / `get` | 读 | 否 | `listArtifacts` / `getArtifact` | 只返回摘要与 PNG 路径 |
| `inventory_list` / `get` | 读 | 否 | 库存插件 + DEVD | 物料、调整、低库存 |
| `runtime_status` | 读 | 否 | `/api/data/status` | 就绪状态与计数 |
| `templates_save` | 写 | 是 | DEVD `mutateRuntime` | 先校验包、再预览、带 `expectedRevision` |
| `templates.updateMetadata` | 写 | 是 | DEVD | 名称、描述、推荐用途 |
| `templates.archive` / `delete` | 写 | 是 | DEVD | 审批卡必须显示影响范围 |
| `inventory_apply_adjustment` | 写 | 是 | Agent 导入会话确认 | 不新增旁路写接口 |
| `print.*` | 写 | 是 | `printBy*` | 必须先有预览 artifact |
| `assistant.clearHistory` | 写 | 是 | 本地存储 | 仅清会话，不碰业务数据 |

工具用 `defineTool` 注册：模型可见入参由 TypeBox 描述，业务适配器内再用 zod 校验完整请求；读工具标 `replay: "safe"`，写工具在 `execute` 内返回 `approval_required` 并落审批记录。

明确不提供：数据目录配置、归档导入/替换、备份恢复、应用设置写入、任意文件系统或 shell 访问。不安装 harness 自带的 `CodingTools`。

v1 只启用 `templates_save` 的审批路径；`templates.updateMetadata`、归档/删除、库存写入与打印随 v1.1/v1.2 启用。

## 9. 需求基线

v1 需求已拆分为独立基线：`docs/research/in-product-ai-requirements.md`。本文只保留架构与选型；需求条目、验收与优先级以基线文档为准。

| 区域 | 需求 ID | v1 |
| --- | --- | --- |
| 配置与就绪 | `CFG-01`–`CFG-05` | 是 |
| 会话与生成 | `CONV-01`–`CONV-10` | 是 |
| 模板创作 | `TPL-01`–`TPL-07` | 是 |
| 批量数据 | `BATCH-01`–`BATCH-05` | 是 |
| 诊断与只读问答 | `DIAG-01`–`DIAG-05` | 是 |
| 审批与写入 | `APPROVAL-01`–`APPROVAL-06` | 是（仅 `templates_save`） |
| 用量、审计与保留 | `USAGE-01`–`USAGE-05` | 是 |
| 降级与演示 | `DEGRADE-01`–`DEGRADE-03` | 是 |
| Harness 边界 | `HARNESS-01`–`HARNESS-05` | 是 |
| 画布改写 | `TPL` 扩展 | v1.1 |
| 库存写入、打印 | `APPROVAL` 扩展 | v1.2 |

## 10. 非目标

- 不做多用户、账号、云同步、团队共享会话。
- 不做站点级 AI 配额、计费或运营统计。
- 不让模型直接写文件、改配置、导入归档或恢复备份。
- 不在 `browser-static` 内保存或使用 provider 密钥。
- 不解析原始订单文件，不自动浏览商品页。
- 不做后台自主代理或无人值守的定时任务。
- 不向模型暴露 shell、文件系统或数据目录管理能力。

## 11. 分期

| 阶段 | 范围 | 退出条件 |
| --- | --- | --- |
| P0 | harness spike：锁 `1.0.2`、`JsonlStorage` 在 Node/Bun 双跑、`pi-ai` provider 配置、二进制体积基线、`/system` 配置卡 | 未配置/已配置/错误三类状态可验证；构建产物不超体积预算 |
| P1 | `AssistantHarness` 封装、每会话目录、快照投影、`/api/assistant/*`、抽屉面板、中止/重试 | 关闭抽屉、刷新与重启后生成可恢复；幂等重试无双份消息 |
| P2 | 只读工具、上下文构建、引用渲染 | 模板、打印机、库存、状态问答均有真实数据引用 |
| P3 | 模板候选生成、校验、预览、审批保存 | 非法候选零写入；冲突返回 409 且候选保留 |
| P4 | 批量数据、用量与审计视图、降级与可访问性收尾 | v1 需求基线全部可验证 |
| P5 | v1.1 画布整包改写；v1.2 库存草案与打印审批；MCP 工具收敛 | 后续版本按需求基线扩展，无行为漂移 |

## 12. 测试与验收

- 单元：`AssistantHarness` 适配（submit/abort/snapshot/usage）、TypeBox 与 zod 判定一致、审批单次性与并发、上下文裁剪。
- 契约：`MemoryStorage` 与 `JsonlStorage` 双跑；重开存储恢复未完成 turn；单会话损坏隔离；删除会话清理目录；用量汇总。
- 集成：本地假 provider 覆盖成功、工具调用、审批、崩溃重启、中止、超时、限流、非法 JSON。
- 构建：`bun build --compile` 产物体积预算；锁定版本与升级 diff 检查。
- Web：面板打开/关闭/快捷键、上下文 chip、审批卡、错误态、`browser-static` 与 `demo` 降级。
- 回归：现有 `bun run test:packages`、`bun run test:web`、`bun run typecheck` 保持通过。
- 安全：密钥不出现在 status、日志、归档、审计；非 loopback 与非本地 origin 请求被拒绝。

## 13. 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 模型输出不稳定 | 模板包非法或预览异常 | schema + 编译校验 + 预览门槛，非法零写入 |
| 提示注入（模板/物料文本） | 越权工具调用 | 内容按数据对待；写工具强制审批；工具白名单 |
| 密钥泄漏 | 凭据风险 | 配置目录 0600、只写接口、日志脱敏、不入归档 |
| 成本失控 | 意外账单 | 步数/工具/时间/token 四重预算 + 停止按钮 |
| 工具目录与 MCP 漂移 | 行为不一致 | P5 单点定义；v1 文档记录映射 |
| harness Experimental 升级 | API 变更导致编译或行为破坏 | 精确锁 `1.0.2`；只在 `AssistantHarness` 内 import；升级单独 PR + 契约测试 + 体积报告 |
| JSONL 增长与损坏 | 单会话不可读或磁盘膨胀 | 每会话目录、30 天/200 条上限、删除即清理、损坏只标记单会话 |
| TypeBox 与 zod 判定不一致 | 工具入参通过但业务拒绝 | 契约测试对同一输入双向断言；业务拒绝返回结构化错误 |
| 二进制体积 | 发布包变大 | 只从 `pi-ai` 子路径导入；构建体积预算与 CI 报告 |
| 会话数据被误当业务数据 | 备份/迁移困惑 | 存在 `.tuckmark/assistant`，明确排除导出并支持清空 |
| 本地服务未启动 | 功能不可用 | 状态卡与修复入口；静态面明确降级 |

## 14. 决策状态

已确认：AI 仅在 `server-http` 运行；会话 30 天 / 200 条且不进备份；新增 `packages/assistant`；v1 能力包为模板创作、批量数据、诊断与只读问答；每会话独立 JSONL 目录；仅接 `openai-completions`。

非阻塞实现选择（压缩阈值、审批过期、轮询间隔、体积预算等）见需求基线 §9。
