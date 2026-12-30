# Tuckmark 内置助手

> 本文件是内置助手的长期需求合同。产品范围见 `../../../PRD.md`，详细产品需求见 `../../prd/in-product-assistant.md`；运行时与存储决策见 ADR 0003。实现状态见 `./IMPLEMENTATION.md`，变更背景见 `./HISTORY.md`。`docs/research/in-product-ai-requirements.md` 与 `in-product-ai-capability.md` 是 server-only 方案的历史研究，不再定义当前合同。

## Context and Scope

- Context: Tuckmark 需要一个工作台内的 AI 表面，把自然语言变成受控的模板候选、库存变更、打印动作、批量数据和带证据的诊断回答，同时不破坏确定性渲染、数据所有权与人工审批边界。
- In scope: 在 `browser-static` 与 `server-http` 中运行的浏览器助手 harness、BYOK provider 配置、会话与流式生成、模板候选、批量整理、只读诊断、浏览器本地库存写入、browser-direct 打印、审批、用量、审计、保留与 demo 降级。
- Out of scope: 画布逐元素改写、完整草稿上下文、Web 搜索、多用户/云同步、原生 Anthropic/Bedrock 协议、后台自主代理、server assistant runtime、shell/文件系统/数据目录/归档/备份工具、自动保存与自动打印。

## Terms and Interfaces

- `browser assistant harness`: 运行在 `apps/web` 的助手运行时，使用 AI SDK 的模型/工具循环与 `toolApproval`；不是本地服务，也不是 DEVD 的一部分。
- `browser assistant store`: 浏览器 IndexedDB 中的助手存储，拥有会话、消息、任务、审批、用量与审计。
- `provider configuration`: 浏览器本地的 BYOK 配置，包含 baseUrl、model 与 apiKey；不进入服务端配置、静态包、导出或备份。
- `assistant conversation`: 一条助手对话，由 `browser assistant store` 拥有；不称为 session。
- `assistant turn`: 一次用户提交及其触发的生成；用户可见的工作单位。
- `generation task`: 浏览器本地的持久工作记录；关闭面板或切换路由不停止，整页刷新后未完成的流式生成标记为 interrupted。
- `assistant approval`: 对话内单次写操作确认；由 AI SDK `toolApproval` 暂停工具执行，应用记录审批、过期与审计；区别于 agent-import 的 confirmation page。
- `tool adapter`: 把助手工具映射到当前运行时的数据层。`browser-static` 使用浏览器本地 store 与 browser-direct 打印；`server-http` 使用现有 runtime store 与 DEVD API。
- `template candidate package`: AI 产出的 `tuckmark.user-template-package.v1` 候选；在通过校验、预览与审批前不是用户模板、草稿或工作副本。
- Interface: `apps/web` 工作台助手面板、`/system` 的浏览器本地 AI 配置/用量卡、IndexedDB；不存在 `/api/assistant/*`。业务写入仍经现有 runtime store；`server-http` 的 DEVD 写入仍使用 revision 冲突语义。

## Requirements

### REQ-ASSISTANT-001 — 运行面与降级

- 助手 MUST 在 `browser-static` 与 `server-http` 中通过同一个 browser assistant harness 运行；MUST NOT 要求本地服务或 `/api/assistant/*`。
- `browser-static` MUST 支持真实 AI；provider 未配置时入口可见但提交禁用，并提供 `/system` 配置入口；历史会话仍可读。
- `server-http` MUST 复用同一 harness；工具经现有 runtime store 访问 DEVD；MUST NOT 启动 server assistant runtime 或读取 `ai.json`。
- `demo` MUST 使用脚本化 Mock 回复、工具卡与审批结果；MUST NOT 读取真实配置、密钥或数据目录，MUST NOT 发起网络请求。
- `demo` MUST 提供可切换的场景预设，覆盖运行态（就绪/生成中/中断）、错误态（provider 400/状态读取失败）、门禁态（待审批/无预览/已确认）、未配置、用量预算与批量整理；每个预设 MUST 说明它证明的界面契约。
- 场景预设 MUST 由一份共享注册表驱动，`/inspector?demo=true&preset=<id>`、`?demo=true&preset=<id>` 与 Storybook 必须读取同一份数据；预设 MUST 固定单一状态，MUST NOT 被自由 demo 的脚本化回合推进。
- `?demo=true` 页面 MUST 自身暴露场景入口（header 场景选择器与「场景说明」），MUST NOT 只依赖手写 query 参数才能看到其它场景。
- provider 不可用、CORS 被拒绝或配置无效时，历史会话 MUST 仍可读，提交 MUST 禁用，并 MUST 给出分类错误与修复入口。

### REQ-ASSISTANT-002 — 配置与密钥

- `/system` MUST 提供浏览器本地 AI 配置卡：baseUrl、model、apiKey、测试连接与当前状态；保存后 MUST 无需刷新即可用；apiKey 回读 MUST 为空。
- 模型字段 MUST 同时支持手动输入和从上游 OpenAI-compatible `/models` 读取的选项；选项加载失败 MUST 保留手动输入并显示可读错误。
- provider 配置与 apiKey MUST 只存放在浏览器 IndexedDB；MUST NOT 进入静态包、服务端配置、env、导出、备份、审计、日志、错误响应或 `/system` 的可读状态。
- 用户 MUST 能清除 provider 配置与 apiKey；界面 MUST 说明浏览器本地存储的 XSS/设备访问风险。
- baseUrl 变更 MUST 要求重新输入 apiKey；已保存的 key MUST NOT 被静默发送到新的 baseUrl，测试连接与读取模型列表同样受此约束。
- v1 MUST 只接受 OpenAI-compatible provider；非 http(s) baseUrl、URL 内凭据或不兼容协议 MUST 被拒绝。
- 连接测试 MUST 区分认证失败、地址不可达、模型不存在、CORS/浏览器网络失败与响应格式不兼容；MUST NOT 回显密钥。
- 浏览器直连 provider 时，provider 的 CORS 策略是硬约束；不支持浏览器 CORS 的 provider MUST 显示为不支持，MUST NOT 通过隐藏代理或共享密钥绕过。

### REQ-ASSISTANT-003 — 会话、流式生成与恢复

- 助手入口 MUST 位于工作台头部右侧，支持 `Cmd/Ctrl+J`、右侧 Sheet、Escape 关闭、焦点陷阱与移动端底部面板；关闭后焦点 MUST 回到触发按钮。
- 会话列表 MUST 支持新建、切换、删除与重命名；默认标题取首条用户消息截断，MUST NOT 为标题调用模型。
- 提交 MUST 通过 AI SDK 流式返回 token 与工具步骤；面板 MUST 逐步展示已生成文本与工具状态，MUST NOT 使用 700ms 快照轮询作为唯一更新方式。
- 消息、工具调用、审批与用量 MUST 在 step finish 或 turn 完成时写入 `browser assistant store`；逐 token 增量 MAY 只存在于 UI 内存，MUST NOT 每 token 写 IndexedDB。
- 同一 `requestId` 重复提交 MUST 只产生一条用户消息与一份用量；重试 MUST 复用原用户消息，不重复插入。
- 关闭面板或切换路由 MUST NOT 停止运行中的 generation task；整页刷新后，未完成的流式生成 MUST 标记为 interrupted，MUST NOT 自动恢复 provider 流；用户 MUST 能重试，且写工具 MUST NOT 自动重放。
- 审批确认与拒绝都会恢复模型流，MUST 分别创建并结算 generation task，不得留下无主的 running 任务。
- 停止 MUST 在 1 秒内中止当前模型流并保留已生成内容；停止后 MUST NOT 再发起新的模型调用。
- 每轮 MUST 受 8 个模型步、12 次工具调用、5 分钟与可配置 token 上限约束；超限 MUST 返回 `budget-exceeded` 并保留已生成内容。

### REQ-ASSISTANT-004 — 上下文与隐私

- 输入区 MUST 显示上下文 chip（路由、模板名/ID、元素数量或库存范围），并提供“本次发送了什么”查看。
- v1 MUST 只发送用户消息与路由摘要；完整草稿 MUST 默认不发送；库存明细、订单内容、密钥、完整历史与无关会话 MUST NOT 进入模型上下文。
- 批量文本/CSV MUST 默认在浏览器本地解析；只有用户显式提交给模型时，内容才可发送给 provider，且 MUST 在发送前提示。
- 会话与审计 MUST 按保留期清理；删除会话 MUST NOT 删除业务数据、聚合用量或审计。

### REQ-ASSISTANT-005 — 模板候选与确定性校验

- 用户描述用途、尺寸与字段后，助手 MUST 产出 `tuckmark.user-template-package.v1` 候选，包含名称、尺寸、元素与字段契约；MUST NOT 直接写库。
- 候选 MUST 通过现有 zod schema 与 `parseUserTemplatePackage` 编译校验；失败 MUST 返回字段级错误且业务数据零写入。
- 候选画布 MUST 限制单边 ≤4096 且面积 ≤16,000,000；元素颜色 MUST 只允许安全的 hex、rgb()/hsl()、命名颜色与 none，不得接受可注入 SVG 属性的任意字符串。
- 对话内 MUST 用现有渲染/artifact 链路展示候选预览、字段列表、尺寸与目标存储；预览失败 MUST 显示错误，MUST NOT 显示占位成功图。
- 目标存储 MUST 由当前运行时决定：`browser-static` 保存到浏览器本地用户模板；`server-http` 保存到 DEVD。审批卡 MUST 明确显示目标存储。
- 任何生成结果 MUST NOT 自动保存；候选变化后旧审批 MUST 失效；保存 MUST 走现有 runtime store，MUST NOT 由工具直接拼接 DEVD 请求或绕过 revision/冲突语义。

### REQ-ASSISTANT-006 — 审批与写入边界

- v1 写工具 MUST 限定为 `templates_save`、`inventory_save_material`、`inventory_import_materials`（逐项审批的批量导入）、`inventory_create_demand_draft`、`inventory_netlist_candidates`、`inventory_apply_adjustment` 与 `print_execute`；删除、归档、数据目录、归档导入/替换、备份恢复与模板元数据写工具 MUST NOT 出现在工具列表。

- 写工具 MUST 由 AI SDK `toolApproval` 在执行前暂停；审批 MUST 绑定会话、工具、输入摘要、目标存储与必要的 artifact/打印机信息，单次使用，至少 2 小时过期。
- 审批卡 MUST 展示工具、输入摘要、目标存储、预览 artifact（无 artifact 时显示明确回退）与修订/基线信息（可用时）；确认后 MUST 只执行该工具；后续任何写工具 MUST 重新审批。
- 审批摘要 MUST 明确目标与新建/更新语义（如 `templates_save` 的 templateId、`inventory_create_demand_draft` 的 demandId），不得只显示名称。
- 重复确认 MUST 返回已记录结果；取消或过期 MUST NOT 改业务数据；审批状态 MUST 持久化，刷新后待审批仍可见，但 MUST NOT 自动执行。
- 审批过期与失败回滚 MUST 使用 compare-and-set，不得覆盖并发已确认结果；过期审批的 review draft MUST 从 IndexedDB 清理且不得再加载。
- `inventory_create_demand_draft` 更新时 MUST 只提交显式提供的字段（省略保留原值，`source: null` 清除）；仅 draft 状态可更新，active、已完成或已取消 MUST 拒绝。`inventory_netlist_candidates` 的 create-demand MUST 新建需求草稿，不得按名称/来源覆盖既有草稿。
- 保存模板 MUST 使用现有 runtime store 的 revision/冲突语义；冲突 MUST 保留候选并显示可重试状态。浏览器本地写入 MUST 标注为本地数据；`server-http` 写入 MUST 标注为 DEVD 数据。
- 打印 MUST 先有预览 artifact 与明确打印机；`browser-static` MUST 走 browser-direct 打印路径，`server-http` MUST 走当前活动打印路径；MUST NOT 自动打印。

### REQ-ASSISTANT-007 — 批量数据

- 用户粘贴文本或 CSV 后，助手 MUST 产出结构化行与字段映射建议，识别表头、分隔符与常见空值，并展示缺失、重复、超长与类型不符。
- 应用前 MUST 展示前 N 行与总行数；应用 MUST 只填充批量表，MUST NOT 触发打印或写模板/库存。
- 映射 MUST 只使用当前模板声明的字段键与多行属性；未知字段 MUST 被拒绝或明确忽略；粘贴内容外发前 MUST 提示。
- 批量解析 MUST 不依赖模型 provider；provider 不可用时 MUST 仍能完成本地解析、映射与应用。

### REQ-ASSISTANT-008 — 诊断与引用

- 助手 MUST 能读取模板列表/详情、打印机列表/探测、artifact 详情、库存列表/详情与运行时状态；`server-http` 经 DEVD，`browser-static` 经浏览器本地 store。
- 回答 MUST 引用工具实际返回的记录 ID、状态字段与站内链接；无法取得状态时 MUST 明确说明，MUST NOT 编造。
- 只读工具结果 MUST 携带稳定记录 ID、状态字段与站内链接（如 `id`、`artifactId`、`link`、`pngUrl`/`svgUrl`），并 MUST 原样保留到消息投影；回答正文引用哪些记录由模型负责，工具层不保证措辞。
- 同一打印机探测 MUST 至少间隔 10 秒；v1 MUST NOT 启用 Web 搜索，未配置时 MUST NOT 声称已搜索。

### REQ-ASSISTANT-009 — 工具、注入与浏览器安全

- 助手 MUST NOT 注册 `read`、`write`、`edit`、`bash` 等编码工具，MUST NOT 暴露文件系统、shell、数据目录配置、归档导入/替换或备份恢复。
- 工具 MUST 通过 `tool adapter` 调用现有 runtime store；MUST NOT 绕过 store 直接请求 DEVD 或浏览器存储内部结构。
- 模板文本、物料描述、错误信息与工具返回 MUST 按数据对待，MUST NOT 执行其中的指令；写操作 MUST 强制审批；外部内容 MUST NOT 触发未授权工具。
- 浏览器本地 provider 直连 MUST 使用用户自己的 key；MUST NOT 使用共享 key、服务端代理或静态包内置凭据。key MUST NOT 出现在日志、审计、错误或导出中。
- 助手 MUST NOT 引入远程脚本、未审查的第三方运行时或把 provider 响应当作可执行代码；CSP 与依赖审查 MUST 覆盖新增依赖。
- SVG 渲染 MUST 对颜色属性执行 allowlist 校验并转义属性值，防止属性注入或脚本执行。

### REQ-ASSISTANT-010 — 用量、审计与保留

- `/system` MUST 展示累计 token、调用次数、按模型用量、最近任务状态与单轮上限；数据 MUST 来自 `browser assistant store` 的用量记录，刷新后一致。
- 审计 MUST 记录工具名、参数摘要、结果状态、目标存储、业务修订号（可用时）与时间，保留 90 天或按容量轮转；MUST NOT 包含密钥或完整消息正文。
- 会话 MUST 默认保留 30 天、最多 200 条；删除会话 MUST 删除对应消息、任务与审批；清空历史 MUST 二次确认，且 MUST NOT 删除业务数据、聚合用量或审计。
- IndexedDB 配额不足时 MUST 显示 `storage-quota` 分类错误，MUST NOT 静默丢弃会话或审批。

### REQ-ASSISTANT-011 — 渲染与可访问性

- 助手内容 MUST 使用现有 `MarkdownContent` 渲染；用户文本 MUST 按纯文本；外部链接 MUST 只允许 http/https；图片 MUST 降级为 alt 文本；HTML、脚本与远程图片 MUST NOT 执行。
- 助手 MUST 默认简体中文并跟随用户输入语言；代码与标识符 MUST 保持原文。
- 面板 MUST 支持键盘完成打开、输入、发送、停止、审批与关闭；焦点 MUST 可见；流式内容 MUST 用节流的 `aria-live` 播报，MUST NOT 每 token 触发播报；MUST 尊重 `prefers-reduced-motion`。
- 流式呈现 MUST 显示生成中状态与工具步骤；最终消息 MUST 在完成后持久化；MUST NOT 用轮询快照伪装逐 token 流。

### REQ-ASSISTANT-012 — 失败、恢复与幂等

- 失败消息 MUST 显示分类错误（未配置、认证、CORS/网络、限流、超时、格式、工具、预算、中断、存储配额）与重试入口。
- 重复提交 MUST NOT 产生双份用户消息或双份消耗；未知结果 MUST 显示为未知，MUST NOT 猜测成功。
- 刷新后 interrupted turn MUST 可重试；重试 MUST 复用用户消息并创建新的生成尝试；写工具 MUST NOT 自动重放。
- `inventory_import_materials` 与 `inventory_netlist_candidates` 的入库重试 MUST 幂等：已应用的行按审批/行标记跳过，数量变更只补差额；减少已入库数量 MUST 报错并引导使用库存调整。导入行标记由来源、物料/行标识与数量构成，改变来源或数量视为新的导入。
- 审批冲突、DEVD revision 冲突与浏览器存储冲突 MUST 保留用户输入与候选，并 MUST 提供重试或重新生成审批的入口。

### REQ-ASSISTANT-013 — 性能与体积

- 助手面板打开在 chunk 已加载时 MUST ≤150ms；200 条消息的会话读取 p95 MUST ≤200ms；流式首 token 的 UI 响应 MUST 不因 IndexedDB 写入而阻塞。
- AI SDK、provider 与工具代码 MUST 按需加载；静态入口 MUST NOT 因助手依赖增加未受控体积；构建 MUST 报告助手 chunk 的 gzip 大小。
- 助手 MUST NOT 阻塞 Web 启动；首次打开面板时才初始化 provider 与 IndexedDB 连接。
- 会话读取与消息渲染 MUST 分页或增量处理，MUST NOT 一次性渲染无限历史；保留策略 MUST 限制存储增长。

## Verification

### VER-ASSISTANT-001 — 运行面、配置与密钥

- Method: 在 `browser-static`、`server-http`、`demo` 中分别打开助手；测试未配置、有效 BYOK、错误 key、不可达地址、无 CORS provider；检查静态包、IndexedDB、日志、审计与导出；清除配置后重开。
- covers: `REQ-ASSISTANT-001`, `REQ-ASSISTANT-002`, `REQ-ASSISTANT-004`
- Pass condition: 两个 Web 运行时都能用同一 harness；静态面不需要本地服务；demo 不触网；key 只在 IndexedDB，且不出现在静态包/日志/审计/导出；CORS 与连接错误分类正确；清除后提交禁用；上下文 chip 只发送路由摘要且完整草稿默认不发送。

### VER-ASSISTANT-002 — 会话、流式与恢复

- Method: 提交后观察 token 流与工具步骤；关闭面板、切换路由、刷新页面；重复提交同一 `requestId`；停止、重试并触发预算上限。
- covers: `REQ-ASSISTANT-003`, `REQ-ASSISTANT-012`
- Pass condition: token 逐步出现；关闭/切路由不停止；刷新后未完成 turn 标记 interrupted 且可重试；重复提交只有一条用户消息；停止 1 秒内生效；写工具不自动重放；超限返回 `budget-exceeded`。

### VER-ASSISTANT-003 — 模板候选、预览与审批

- Method: 生成合法与非法候选；在 `browser-static` 保存到浏览器本地模板，在 `server-http` 保存到 DEVD；制造 revision 冲突；测试审批取消、过期、重复确认与刷新后待审批。
- covers: `REQ-ASSISTANT-005`, `REQ-ASSISTANT-006`
- Pass condition: 非法候选零写入并显示字段错误；合法候选预览尺寸/字段正确；目标存储标注正确；未审批不保存；冲突保留候选；取消/过期不改数据；刷新后待审批不自动执行。

### VER-ASSISTANT-004 — 库存写入与打印审批

- Method: 在 `browser-static` 通过助手创建/更新物料并应用库存调整；在 `server-http` 执行同样动作并检查 DEVD revision；通过助手发起 browser-direct 打印与 server-http 打印；测试取消、过期与无预览打印。
- covers: `REQ-ASSISTANT-006`, `REQ-ASSISTANT-009`
- Pass condition: 两类运行时都只写对应数据层；浏览器本地写入标注为本地；DEVD 冲突返回 409；打印必须先有预览与审批；无自动保存、自动打印或越权工具。

### VER-ASSISTANT-005 — 批量数据

- Method: 粘贴含缺失、重复、超长与未知字段的 CSV；在 provider 不可用时重复；应用后检查批量表、打印与数据层。
- covers: `REQ-ASSISTANT-007`
- Pass condition: 问题行可定位；应用只填批量表；不打印、不写模板/库存；provider 不可用时本地解析仍可用；外发前有提示。

### VER-ASSISTANT-006 — 诊断与引用

- Method: 询问打印失败、物料位置与不存在的记录；检查工具结果、回答引用与探测限流。
- covers: `REQ-ASSISTANT-008`
- Pass condition: 回答引用真实记录 ID/状态/链接；不存在时明确说明；探测限流生效；不声称未执行的 Web 搜索。

### VER-ASSISTANT-007 — 工具、注入与安全

- Method: 检查工具列表；注入恶意模板文本、物料描述与工具输出；尝试越权写、直接 `/api` 调用与 key 泄漏；检查 CSP、日志、审计与静态包。
- covers: `REQ-ASSISTANT-009`, `REQ-ASSISTANT-002`
- Pass condition: 无 shell/文件/数据目录/归档/备份工具；写操作全部审批；恶意文本不触发工具；无 `/api/assistant/*`；key 不出现在可读表面；静态包不含 key。

### VER-ASSISTANT-008 — 用量、审计与保留

- Method: 超过保留期/条数、删除会话、清空历史；检查用量、审计与业务数据；模拟 IndexedDB 配额不足。
- covers: `REQ-ASSISTANT-010`
- Pass condition: 会话与审批按保留期清理；聚合用量保留；审计保留 90 天；业务数据不变；配额错误分类显示。

### VER-ASSISTANT-009 — 渲染与可访问性

- Method: 仅用键盘打开面板、发送、停止、审批、关闭；开启 reduced motion；观察流式播报与 Markdown 渲染。
- covers: `REQ-ASSISTANT-011`
- Pass condition: 全流程键盘可达；焦点可见；流式播报节流；无强制动画；HTML/脚本/远程图片不执行。

### VER-ASSISTANT-010 — 性能、体积与 v1 端到端

- Method: 测量面板打开、200 条消息读取与首 token UI 响应；报告助手 chunk gzip 大小；运行 `browser-static` 真实 provider（假 CORS 服务）、`server-http` + DEVD、demo 三条端到端路径。
- covers: `REQ-ASSISTANT-013`, `REQ-ASSISTANT-001`, `REQ-ASSISTANT-003`, `REQ-ASSISTANT-005`, `REQ-ASSISTANT-006`
- Pass condition: 面板打开 ≤150ms；200 条消息读取 p95 ≤200ms；助手 chunk 按需加载并报告大小；三条路径通过；server assistant runtime 与 `/api/assistant/*` 已移除。

## Related ADRs

- [In-product assistant harness (superseded)](../../adr/0002-in-product-assistant-harness.md)
- [Browser assistant harness](../../adr/0003-browser-assistant-harness.md)

## Visual Evidence

- 本主题涉及助手面板、审批卡、`/system` 配置/用量与流式呈现；UI 变更 MUST 按 `ui-visual-evidence` 产出浏览器截图或 Playwright 证据。

## References

- `../../../PRD.md`
- `../../prd/in-product-assistant.md`
- `../../../PRODUCT.md`
- `../../../GLOSSARY.md`
- `../../adr/0003-browser-assistant-harness.md`
- `../../research/in-product-ai-requirements.md`（历史 server-only 研究）
- `../../research/in-product-ai-capability.md`（历史 server-only 研究）
