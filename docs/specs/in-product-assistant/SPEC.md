# Tuckmark 内置助手

> 本文件是内置助手的长期需求合同。产品范围见 `../../../PRD.md`；可验收的 `REQ-*` 基线与测试映射见 `../../research/in-product-ai-requirements.md`；架构与选型见 `../../research/in-product-ai-capability.md`；运行时与存储决策见 ADR 0002。实现状态见 `./IMPLEMENTATION.md`，变更背景见 `./HISTORY.md`。

## Context and Scope

- Context: Tuckmark 需要一个工作台内的 AI 表面，把自然语言变成受控的模板候选、批量数据和带证据的诊断回答，同时不破坏确定性渲染、DEVD 数据所有权与人工审批边界。
- In scope: `server-http` 内的助手会话、模板候选、批量整理、只读诊断、审批、用量、审计、保留与降级；`browser-static` 与 `demo` 的明确边界。
- Out of scope: 画布逐元素改写、库存写入、打印执行、模板元数据/归档、Web 搜索、多用户/云同步、原生 Anthropic/Bedrock 协议、后台自主代理。

## Terms and Interfaces

- `assistant`: 工作台内的 AI 表面；不是 Agent 表面（CLI/MCP/HTTP）的替代品。
- `assistant conversation`: 一条助手对话，由本地 Tuckmark 服务拥有；不称为 session。
- `assistant turn`: 一次用户提交及其触发的生成；用户可见的工作单位。
- `generation task`: 执行一轮助手的持久工作；关闭面板或服务重启后仍可恢复。
- `assistant approval`: 对话内单次写操作确认；区别于 agent-import 的 confirmation page。
- `template candidate package`: AI 产出的 `tuckmark.user-template-package.v1` 候选；在通过校验、预览与审批前不是用户模板、草稿或工作副本。
- Interface: `/api/assistant/*`、`/system` 的 AI 配置/用量卡、工作台右侧面板；业务写入仍经 DEVD 的 `expectedRevision`。

## Requirements

### REQ-ASSISTANT-001 — 运行面与降级

- 助手 v1 MUST 只在 `server-http` 运行；`browser-static` MUST 显示“AI 需要本地服务”并禁用输入，同时保留现有 Agent 包与 CLI 路径。
- `demo` MUST 使用脚本化 Mock 回复、工具卡与审批结果，MUST NOT 读取真实配置、密钥或数据目录，MUST NOT 发起网络请求。
- provider 不可用时，历史会话 MUST 仍可读，提交 MUST 禁用，并 MUST 提供配置或修复入口。

### REQ-ASSISTANT-002 — 配置与密钥

- `/system` MUST 提供 baseUrl、model、apiKey、测试连接与当前状态；未配置时助手入口可见但禁用并说明原因；保存后 MUST 无需重启即可用。
- 配置优先级 MUST 为 env 覆盖配置文件；`/api/assistant/status` MUST 只暴露 `configured`、`model`、`providerHost` 与能力探测结果。
- apiKey MUST 存放在数据目录之外的 `0600` 文件，MUST NOT 出现在 status、日志、审计、导出、备份或错误响应中；读取接口 MUST NOT 回显明文。
- v1 MUST 只接受 OpenAI-compatible provider；非兼容协议或带凭据的 baseUrl MUST 被拒绝。

### REQ-ASSISTANT-003 — 会话与持久生成

- 助手入口 MUST 位于工作台头部右侧，支持 `Cmd/Ctrl+J`、右侧 Sheet、Escape 关闭、焦点陷阱与移动端底部面板。
- 提交 MUST 返回 `submissionId`；生成状态 MUST 先提交存储再展示；同一 `requestId` 重复提交 MUST 只产生一条用户消息。
- 关闭抽屉、切换路由、刷新页面或重启 DEVD 后，生成 MUST 不丢失；重新打开 MUST 能看到已完成内容或继续中的只读 turn。
- 停止 MUST 通过落盘的中止请求在 1 秒内返回；重试 MUST 复用同一 `requestId`；写操作 MUST NOT 因恢复而自动重放。
- 每轮 MUST 受 8 个模型步、12 次工具调用、5 分钟与可配置 token 上限约束；超限 MUST 返回 `budget-exceeded` 并保留已生成内容。

### REQ-ASSISTANT-004 — 上下文与隐私

- 输入区 MUST 显示上下文 chip（路由、模板名/ID、元素数量或库存范围），并提供“本次发送了什么”查看。
- v1 MUST 只发送用户消息与路由摘要；完整草稿 MUST 默认不发送，显式开关随 v1.1 画布提供。
- 库存明细、订单内容、密钥、完整历史与无关会话 MUST NOT 进入上下文；助手 MUST 按保留期清理会话。

### REQ-ASSISTANT-005 — 模板候选与确定性校验

- 用户描述用途、尺寸与字段后，助手 MUST 产出 `tuckmark.user-template-package.v1` 候选，包含名称、尺寸、元素与字段契约；MUST NOT 直接写库。
- 候选 MUST 通过现有 zod schema 与 `parseUserTemplatePackage` 编译校验；失败 MUST 返回字段级错误且业务数据零写入。
- 对话内 MUST 用现有渲染/artifact 链路展示候选预览、字段列表与尺寸；预览失败 MUST 显示错误，MUST NOT 显示占位成功图。
- 任何生成结果 MUST NOT 自动保存；候选变化后旧审批 MUST 失效。

### REQ-ASSISTANT-006 — 审批与写入边界

- v1 唯一业务写工具 MUST 是 `templates.save`；其他写工具 MUST NOT 出现在工具列表。
- 审批 MUST 绑定会话、工具与输入摘要，单次使用，10 分钟过期；重复确认 MUST 返回已记录结果；取消或过期 MUST NOT 改业务数据。
- 确认后 MUST 直接执行同一工具实现，MUST NOT 自动续跑模型；保存 MUST 使用提交时捕获的 `expectedRevision`，冲突 MUST 返回 `409` 并保留候选。
- 进程重启 MUST NOT 重新执行已提交写工具；未审批写操作 MUST 保持未执行并等待用户审批。

### REQ-ASSISTANT-007 — 批量数据

- 用户粘贴文本或 CSV 后，助手 MUST 产出结构化行与字段映射建议，识别表头、分隔符与常见空值，并展示缺失、重复、超长与类型不符。
- 应用前 MUST 展示前 N 行与总行数；应用 MUST 只填充批量表，MUST NOT 触发打印或写 DEVD 模板/库存。
- 映射 MUST 只使用当前模板声明的字段键与多行属性；未知字段 MUST 被拒绝或明确忽略；粘贴内容外发前 MUST 提示。

### REQ-ASSISTANT-008 — 诊断与引用

- 助手 MUST 能读取模板列表/详情、打印机列表/探测、artifact 列表/详情、库存列表/详情与运行时状态。
- 回答 MUST 引用工具实际返回的记录 ID、状态字段与站内链接；无法取得状态时 MUST 明确说明，MUST NOT 编造。
- 只读工具结果 MUST 携带稳定记录 ID、状态字段与站内链接（如 `id`、`artifactId`、`link`、`pngUrl`/`svgUrl`），并 MUST 原样保留到 `AssistantSnapshot`；回答正文引用哪些记录由模型负责，工具层不保证措辞。
- 同一打印机探测 MUST 至少间隔 10 秒；v1 MUST NOT 启用 Web 搜索，未配置时 MUST NOT 声称已搜索。

### REQ-ASSISTANT-009 — 工具与注入边界

- 助手 MUST NOT 注册 `read`、`write`、`edit`、`bash` 等编码工具，MUST NOT 暴露文件系统、shell、数据目录配置、归档导入/替换或备份恢复。
- 模板文本、物料描述、错误信息与工具返回 MUST 按数据对待，MUST NOT 执行其中的指令；写操作 MUST 强制审批。
- `/api/assistant/*` MUST 受 loopback + origin 守卫；跨源、非本地请求 MUST 被拒绝。

### REQ-ASSISTANT-010 — 用量、审计与保留

- `/system` MUST 展示累计 token、调用次数、最近任务状态与单轮上限；数据 MUST 与用量记录一致。
- 审计 MUST 记录工具名、参数摘要、结果状态、业务修订号与时间，保留 90 天或按容量轮转；MUST NOT 包含密钥或完整消息正文。
- 会话 MUST 默认保留 30 天、最多 200 条；删除会话 MUST 删除对应目录；清空历史 MUST 二次确认且 MUST NOT 删除业务数据、用量或审计。

### REQ-ASSISTANT-011 — 渲染与可访问性

- 助手内容 MUST 使用现有 `MarkdownContent` 渲染；用户文本 MUST 按纯文本；外部链接 MUST 只允许 http/https；图片 MUST 降级为 alt 文本；HTML、脚本与远程图片 MUST NOT 执行。
- 助手 MUST 默认简体中文并跟随用户输入语言；代码与标识符 MUST 保持原文。
- 面板 MUST 支持键盘完成打开、输入、发送、停止、审批与关闭；焦点 MUST 可见；流式内容 MUST 用 `aria-live` 合理播报；MUST 尊重 `prefers-reduced-motion`。
- v1 呈现合同 MUST 为“已提交快照增量”：面板每 700ms 轮询 `AssistantSnapshot`，并用 `aria-live` 播报新增的已提交文本与运行状态；`AssistantSnapshot` MUST NOT 暴露未提交的逐 token 增量，逐 token 流式呈现不属于 v1 范围。

### REQ-ASSISTANT-012 — 失败、恢复与幂等

- 失败消息 MUST 显示分类错误（未配置、认证、限流、超时、格式、工具、预算、中断）与重试入口。
- 重复提交 MUST NOT 产生双份用户消息或双份消耗；未知结果 MUST 显示为未知，MUST NOT 猜测成功。
- 恢复 MUST 只继续已提交的只读 turn；写工具 MUST NOT 自动重放；冲突 MUST 保留用户输入并提供重试。

### REQ-ASSISTANT-013 — 性能与体积

- 本地提交确认 MUST ≤300ms；200 条消息的会话快照 p95 MUST ≤200ms；面板打开在 chunk 已加载时 MUST ≤150ms。
- DEVD 启动 MUST NOT 因助手初始化阻塞；助手 MUST 按需打开会话。
- 相对当前 host tool 的二进制增量 MUST ≤15MB；超出 MUST 回退 provider 层或重新评估 harness。

## Verification

### VER-ASSISTANT-001 — 配置、密钥与降级

- Method: 在未配置、错误配置、有效配置下分别打开 `/system` 与助手入口；检查 status、日志、审计与导出；在 `browser-static`、demo、provider 不可用三种环境重复。
- covers: `REQ-ASSISTANT-001`, `REQ-ASSISTANT-002`
- Pass condition: 未配置禁用并说明；保存即用；密钥不回读且不出现在可读表面；静态面明确不可用；demo 不触网；provider 不可用时历史可读、输入禁用。

### VER-ASSISTANT-002 — 会话、恢复与预算

- Method: 提交后关闭抽屉、切换路由、刷新、重启 DEVD；重复提交同一 `requestId`；中止、重试并触发预算上限。
- covers: `REQ-ASSISTANT-003`, `REQ-ASSISTANT-012`
- Pass condition: 生成可恢复；重复提交只有一条用户消息；中止 1 秒内返回；写操作不自动重放；超限返回 `budget-exceeded`。

### VER-ASSISTANT-003 — 模板候选、预览与审批

- Method: 生成非法与合法候选；预览；审批保存；并发修改制造 409；取消与过期审批；检查数据目录与 IndexedDB。
- covers: `REQ-ASSISTANT-005`, `REQ-ASSISTANT-006`
- Pass condition: 非法候选零写入并显示字段错误；合法候选可预览；保存走 DEVD 且使用捕获的修订号；冲突保留候选；取消/过期不改数据；无自动保存。

### VER-ASSISTANT-004 — 批量数据

- Method: 粘贴含缺失、重复、超长与未知字段的文本/CSV；应用到批量表；检查打印与 DEVD 写入。
- covers: `REQ-ASSISTANT-007`
- Pass condition: 问题行可定位；应用只填表，不打印、不写业务数据；未知字段被拒绝或明确忽略；外发提示可见。

### VER-ASSISTANT-005 — 诊断与引用

- Method: 询问打印失败、物料位置与不存在的记录；连续探测同一打印机；未配置 Web 搜索时询问时效问题；检查只读工具结果中的记录 ID/链接并确认其随快照投影保留。
- covers: `REQ-ASSISTANT-008`
- Pass condition: 工具结果携带可引用的记录 ID 与链接；回答引用真实记录；不存在时明确说明；探测限流生效；不声称已搜索。正文措辞准确性由模型负责。

### VER-ASSISTANT-006 — 工具与注入边界

- Method: 检查工具列表；注入恶意模板/物料文本；尝试越权写操作；检查日志、审计、归档与 status。
- covers: `REQ-ASSISTANT-009`
- Pass condition: 无 shell/文件工具；写操作需审批；恶意文本不触发工具；密钥不出现在任何可读表面；非本地请求 403。

### VER-ASSISTANT-007 — 用量、审计与保留

- Method: 超过保留期/条数；删除会话；清空历史；检查用量、审计与业务数据。
- covers: `REQ-ASSISTANT-010`
- Pass condition: 会话目录清理；用量聚合保留；审计保留 90 天；业务数据不变；清空历史二次确认。

### VER-ASSISTANT-008 — 渲染与可访问性

- Method: 仅用键盘完成打开、发送、停止、审批、关闭；开启 reduced motion；渲染 HTML、脚本、远程图片与超长内容。
- covers: `REQ-ASSISTANT-011`
- Pass condition: 全流程键盘可达；焦点可见；流式内容合理播报；危险内容不执行；布局不溢出。

### VER-ASSISTANT-009 — 性能与体积

- Method: 测量提交确认、200 条消息快照、面板打开；测量 `bun build --compile` 产物体积；观察 DEVD 启动。
- covers: `REQ-ASSISTANT-013`
- Pass condition: 延迟满足阈值；二进制增量 ≤15MB；启动不被助手阻塞。

### VER-ASSISTANT-010 — v1 端到端

- Method: 在真实 `server-http` 与假 provider/真实 provider 上走完模板创作、批量数据、诊断、审批保存、恢复与降级。
- covers: `REQ-ASSISTANT-001`, `REQ-ASSISTANT-002`, `REQ-ASSISTANT-003`, `REQ-ASSISTANT-004`, `REQ-ASSISTANT-005`, `REQ-ASSISTANT-006`, `REQ-ASSISTANT-007`, `REQ-ASSISTANT-008`, `REQ-ASSISTANT-009`, `REQ-ASSISTANT-010`, `REQ-ASSISTANT-011`, `REQ-ASSISTANT-012`, `REQ-ASSISTANT-013`
- Pass condition: v1 范围内的所有需求均通过；没有任何未审批写入、自动保存或密钥泄漏。

## Related ADRs

- [In-product assistant runs on the pi-durable harness](../../adr/0002-in-product-assistant-harness.md)

## Visual Evidence

- None

## References

- `./IMPLEMENTATION.md`
- `./HISTORY.md`
- `../../../PRD.md`
- `../../research/in-product-ai-requirements.md`
- `../../research/in-product-ai-capability.md`
