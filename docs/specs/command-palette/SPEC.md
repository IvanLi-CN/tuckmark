# Tuckmark 命令面板与统一能力注册表

> 本文件是命令面板与跨表面能力统一模型的长期需求合同。架构取舍见 `../../adr/0007-command-palette-and-capability-registry.md`；三端能力明细见 `./contracts/capability-matrix.md`；界面提案见 `../../design/command-palette.html`。

## Context and Scope

- Context: Tuckmark 的 Web 工作台由五个正式页面、右侧助手表面与 `/assistant` 全页路由组成，CLI 与 AI 助手各自维护能力清单；缺少一个键盘优先的统一入口，也没有一份可校验的声明来保证 CLI、AI 助手和 Web 快捷入口对同一能力的支持范围、审批级别与运行时可用性一致。
- In scope: Web 工作台命令面板的界面、键盘交互、动作模型与 v1 动作目录；命令面板到现有助手表面的 AI 启动交接；命令面板与助手共用的本地附件入口与文件路由；`packages/core` 中的纯数据能力注册表及 CLI / 助手 / 命令面板适配器的覆盖约束；`contracts/capability-matrix.md` 中的 v1 三端能力矩阵。
- Out of scope: 新增 `/api/upload`、`/api/assistant/*` 或任何服务端上传/代理；在命令面板内实现物料、库存调整、画布、版本历史、批量表或归档删除表单；画布逐元素编辑；批量打印；artifact、打印历史与助手历史对话搜索；扩展 AI 助手的工具白名单；MCP 工具面变更；CLI 与 MCP 的既有命令契约重写。

## Terms and Interfaces

- `command palette`: Web 工作台 shell 内的键盘优先覆盖层，用于搜索、导航、执行只读或单步确认动作、把复杂/破坏性动作交接给规范表面，以及启动助手对话；它不是路由页面，不拥有对话状态。
- `palette action`: 命令面板中的一个可选条目；按 `kind` 分为 `navigate`、`search`、`run`、`handoff`、`launchAI`。
- `assistant launch handoff`: 命令面板把 prompt、附件与上下文摘要一次性交给 `browser assistant harness`，由助手创建新对话并提交一轮 `assistant turn`；命令面板不调用模型 provider。
- `assistant attachment`: 用户提供给助手的文件，在浏览器本地解析并随消息提交；不是上传到 Tuckmark 服务端的资源。
- `capability registry`: `packages/core` 中的纯数据能力目录，为每个能力声明稳定 `id`、`title`、`domain`、`effect`、按表面 `mode` 的 `surfaces` 与 `runtimeAvailability`。
- `CapabilityDefinition`: 能力注册表条目；`effect` 取值 `read | write | destructive | device`，`surfaces` 按 `cli | assistant | palette` 声明各自的 `mode`（`direct | confirm | assistant-approval | handoff | launch | unsupported`），`runtimeAvailability` 按 `browser-static | server-http | demo` 声明 `available | unavailable | simulated`。同一能力在不同表面可有不同 `mode`（例如打印在 CLI 为 `direct`、助手为 `assistant-approval`、命令面板为 `confirm`），但 `id`、`effect` 与数据归属一致。
- `AssistantLaunchRequest`: 命令面板交给助手运行时的启动载荷，包含 `prompt`、`attachments`、`contextSummary`（`route`、`templateId`、`templateName`、`elementCount`、`inventoryScope`，后四项可为空）、`mode`（v1 为 `chat`）与 `requestId`；`contextSummary` 是提交时的启动快照，`route`/`templateId` 映射到现有 `BrowserConversationContext` 且 `includeDraft` 恒为 `false`，`templateName`/`elementCount`/`inventoryScope` 用于发送前摘要与“本次发送了什么”；当前会话上下文只持久化 `route`/`templateId`/`includeDraft`，上下文 chip 渲染当前路由摘要并在路由变化时提示，若需跨路由保留启动快照 MUST 扩展现有契约而不是新增第二套上下文；附件沿用现有消息序列化。
- `PaletteHandoffState`: 工作台 shell 在内存中持有的非可序列化 handoff 载荷，包含 `requestId`、`capabilityId`、`target`、`payload` 与创建时间；目标表面消费一次后清除，整页刷新、取消或失败后丢弃，不进入 URL、IndexedDB、日志或审计。
- Interface: 能力注册表从 `@tuckmark/core` 的浏览器安全子路径导出（例如 `@tuckmark/core/capabilities`），不通过包含 Node 依赖的根入口被 Web 导入；CLI 命令、助手工具与命令面板动作通过稳定能力 `id` 引用它；v1 三端能力明细是 `./contracts/capability-matrix.md`。

## Requirements

### REQ-PALETTE-001 — 工作台覆盖层与运行面

- 命令面板 MUST 是 Web 工作台 shell 的覆盖层，MUST NOT 新增路由页面或第二棵路由树；关闭后 MUST 保留原路由、滚动位置与工作区状态。
- 工作台 shell 中的命令面板 MUST 在 `browser-static`、`server-http` 与 `demo` 中可用，并复用同一组件树与能力注册表；运行时差异 MUST 通过显式能力可用性表达，MUST NOT 分叉 demo-only 或 static-only 面板。
- 工作台 header MUST 提供命令面板触发入口，并支持 `Cmd/Ctrl+K` 打开；`Cmd/Ctrl+J` 的助手面板开关 MUST 保持不变。
- 命令面板 MUST 使用模态对话框语义：焦点陷阱、`Escape` 关闭、关闭后焦点回到触发点；桌面支持 `1024–1920w × 720–1280h`，窄屏 MUST 以全宽/底部面板呈现并将详情折叠到列表下方。
- 运行时不可用、未启用或无权限的能力 MUST 显示原因与规范入口，MUST NOT 静默隐藏为成功或回退到其他数据来源；上下文动作明确不适用时（例如无预览时的打印）按 `REQ-PALETTE-010` 不出现。
- 命令面板 MUST 以只读状态摘要展示当前运行面、打印路径与数据目录就绪状态，作为动作可用性依据；摘要读取失败或状态不可用时 MUST 显示原因与规范入口，MUST NOT 猜测成功。

### REQ-PALETTE-002 — 布局、搜索范围与结果

- 命令面板 MUST 以单一输入框为焦点，提供命令模式与 AI 模式切换；结果区 MUST 包含左侧分组列表与右侧选中项详情，详情 MUST 显示模板预览、字段、物料摘要、命令说明或确认摘要中与选中项相关的内容。
- 空查询 MUST 显示问助手入口、最近模板与建议动作以及页面导航；选中空查询的问助手入口并按 `Enter` MUST 进入 AI 模式且不创建空对话；输入普通文本时 MUST 在结果顶部提供“向助手提问”入口，选中后按 `REQ-PALETTE-005` 触发 `launchAI`；无结果 MUST 显示明确空态并保留该 AI 入口。
- v1 搜索范围 MUST 限定为页面、命令、模板、物料与最近模板；MUST NOT 搜索 artifact、打印历史或助手历史对话，助手对话的切换留在助手表面。
- 搜索结果 MUST 来自当前运行时的权威数据与现有站内链接，MUST 区分加载中、无结果与读取失败；MUST NOT 编造不存在的模板、物料、设备或 artifact。
- 选中项详情 MUST 随键盘选择更新，并 MUST 保持结果列表可滚动且不因详情内容溢出遮挡输入框或 footer。

### REQ-PALETTE-003 — 键盘与可访问性

- `Cmd/Ctrl+K` MUST 打开命令面板；`ArrowUp` / `ArrowDown` MUST 移动选择；`Enter` MUST 执行当前选中的 `navigate`、`search`、`run` 或 `handoff` 动作，或触发选中的 `launchAI` 动作。
- `Tab` MUST 仅在主输入框聚焦时切换命令模式与 AI 模式并保留已输入文本；`Shift+Tab` MUST 将焦点从主输入框移出并进入对话框控件；其他控件上的 `Tab`/`Shift+Tab` MUST 按标准焦点顺序在焦点陷阱内移动。AI 模式下 `Enter` MUST 插入换行，`Cmd/Ctrl+Enter` MUST 触发 `launchAI`；`Escape` MUST 关闭面板且不提交。
- 全部 v1 流程 MUST 可仅用键盘完成，包括搜索、导航、设备只读动作、打印确认、附件添加/移除与 AI 启动；焦点 MUST 可见，模态 MUST 使用可读的对话框/列表/选项语义，所有可操作控件 MUST 可聚焦并具有可读标签。
- 流式内容与结果更新 MUST 遵守 `prefers-reduced-motion`；面板打开、关闭与模式切换 MUST NOT 依赖强制动画。

### REQ-PALETTE-004 — 动作模型与 v1 动作目录

- 每个命令面板动作 MUST 对应能力注册表中的稳定能力 `id`，并 MUST 使用五类 `kind` 之一：`navigate` 打开规范路由；`search` 检索并打开权威记录；`run` 执行只读或单步可确认动作；`handoff` 打开规范页面或对话框；`launchAI` 发起助手交接。
- v1 命令面板 MUST 提供矩阵列出的顶级动作：五页导航与打开助手；页面、命令、模板、物料与最近模板搜索；只读设备动作（刷新打印机列表、探测当前设备、打开设备抽屉）；打印当前预览的内联确认；导入模板包 handoff；新建物料、模板归档、库存归档与 `/system` 各卡片的 handoff；AI 新对话启动。顶级动作目录只列独立命令；`launch` 能力由 AI 模式/`assistant.conversation` 承载，不重复列为独立命令。
- v1 handoff 目录 MUST 与 `contracts/capability-matrix.md` 的 v1 handoff 表一致：导入模板确认（顶级命令与文件路由）、模板批量表（含批量预览/打印）、画布编辑、版本历史、新建/编辑物料、库存调整/绑定/打印卡、模板归档管理、库存归档筛选、ZIP 数据归档，以及 `/system` 的应用设置、数据存储、诊断与 AI 配置卡；`入口分类=顶级命令` 的 handoff MUST 出现在搜索/命令列表，`入口分类=详情上下文` 的 handoff MUST 只在选中对应模板或物料时出现在详情区，`入口分类=文件路由` 的 handoff 由共享文件路由器触发；handoff MUST 只打开并聚焦规范表面，MUST NOT 在面板内执行写入。
- v1 命令面板 MUST NOT 内联提供新建/编辑物料、库存调整、画布编辑、版本历史、批量表、归档、删除、数据目录、备份恢复、整库 ZIP 导入导出、诊断清理、助手历史清空或 provider 配置/密钥表单；这些动作 MUST 以 `handoff` 打开规范页面或不在 v1 中出现。
- `run` MUST 仅用于只读动作或单步可确认动作；复杂写入、破坏性动作与需要专用表单的动作 MUST 为 `handoff`，且 MUST 由规范页面负责确认、修订号与错误恢复。
- 设备探测 `run` MUST 与助手工具共享同一 10 秒节流与错误分类；MUST NOT 在面板维护第二套节流状态。
- `run` 与 `handoff` MUST 复用现有 runtime store、artifact seam、打印路径与校验；MUST NOT 新增第二条业务写入路径或绕过 `expectedRevision`。

### REQ-PALETTE-005 — AI 模式与启动交接

- AI 模式 MUST 提供 prompt 输入、附件入口、上下文摘要、provider 状态与发送入口；provider 状态 MUST 来自现有浏览器助手 client 的只读配置/可用性状态（不得读取 apiKey），`demo` 显示脚本化 Mock；命令模式下输入普通文本时 MUST 出现“向助手提问”结果，选中后 `Enter` 或 `Cmd/Ctrl+Enter`  MUST 触发同一个 `launchAI` 交接。
- `launchAI` MUST 只提交 `AssistantLaunchRequest` 给现有 `browser assistant harness`，由助手创建新 `assistant conversation` 并提交一轮 `assistant turn`；命令面板 MUST NOT 直接调用模型 provider、创建第二套消息存储或渲染第二套流式/审批 UI。
- `launchAI` MUST 始终创建新对话；右侧助手未打开时 MUST 打开右侧 Sheet 并选中新对话，右侧助手已打开时 MUST 切换到该新对话；当前位于 `/assistant` 全页路由时 MUST 留在该路由并新建对话；既有对话中正在运行的 `generation task` MUST NOT 被中断。
- 交接 MUST 在提交时生成唯一 `requestId` 并在提交期间禁用重复提交；同一 `requestId` 重试 MUST 覆盖“创建 conversation + 提交 turn”全链路，不得创建重复对话、重复用户消息或重复用量；提交失败或结果未知后重试 MUST 复用同一 conversation/turn，或通过按 `requestId` 查询的幂等 seam 返回既有结果。
- `launchAI` MUST 将 `contextSummary.route`/`templateId` 映射到现有 `BrowserConversationContext`（`includeDraft` 恒为 `false`），并按现有 `composeMessageText` 规则把 prompt 与附件提交给 `submitMessage`；`contextSummary` 的启动快照用于发送前摘要与“本次发送了什么”，上下文 chip 渲染当前路由摘要并在路由变化时提示（可空字段按实际值展示）；MUST NOT 新增第二套上下文或消息格式。
- 交接成功后命令面板 MUST 关闭，助手表面 MUST 打开新对话并显示已提交的 prompt、附件与上下文；后续流式生成、工具步骤、审批、停止、重试、历史与刷新恢复 MUST 完全由助手契约负责。
- provider 未配置或不可用时，AI 模式 MUST 保留已有 prompt/附件、禁用发送、显示原因与 `/system` 配置入口；历史会话仍可读（通过打开现有助手表面查看，不在命令面板内列出或搜索历史对话）；`demo` MUST 使用脚本化 Mock 且不发起网络请求；`browser-static` 与 `server-http` MUST 使用同一浏览器助手 harness 与 BYOK 配置。

### REQ-PALETTE-006 — 附件入口、限制与文件路由

- 命令面板 AI 模式与助手面板 MUST 共用同一套附件入口语义，支持文件选择、拖放与粘贴图片/文件；解析、类型分类、上限与错误文案 MUST 复用 `assistant-browser/attachments`，MUST NOT 维护第二套解析器。
- 附件 MUST 接受与现有助手一致的文本/Markdown（`.md` / `.markdown` / `.mdx` / `.txt`）、CSV/TSV、JSON/JSONL、YAML、XML、日志、`.xlsx` / `.xlsm`、PDF 与 PNG/JPEG/WebP/GIF 图片（以 `ATTACHMENT_ACCEPT` 为准，picker/拖放/分类器 MUST 使用同一允许列表）；上限 MUST 为最多 6 个已就绪文件、每个 20 MB、PDF 前 40 页、表格展开后 8 MB、单文件 40,000 字符、单条消息合计 120,000 字符；解析失败或被拒绝的文件不计入 6 个已就绪附件上限。
- 附件 MUST 在浏览器本地解析；MUST NOT 上传到 Tuckmark 服务端，MUST NOT 新增 `/api/upload` 或 `/api/assistant/*`；只有用户在 AI 模式显式提交时，prompt 与附件内容才发送给用户配置的 provider。
- 解析失败或超限 MUST 以文件级错误就地显示并给出可读修复建议，MUST NOT 移除已就绪附件或已输入 prompt；任一附件仍在解析时 MUST 阻止发送，解析完成后恢复。
- 文件路由 MUST 区分：符合 `tuckmark.user-template-package.v1` 的 `.json` 模板包 MUST 提供“作为模板包导入”，先通过现有 `parseUserTemplatePackage` 校验，再通过 `PaletteHandoffState` 交给模板表面展示导入预览（名称、尺寸、字段与目标存储）并经用户确认后才保存；命令面板与助手面板 MUST 复用同一文件路由器，命令面板 MUST NOT 直接保存模板。ZIP 数据归档 MUST 只提供前往 `/system?panel=data-storage` 导入数据的 `handoff`，不解析、不导入；PDF、表格、文本与图片默认进入助手附件；`.xls` / `.ods` / `.numbers` 等旧格式 MUST 就地提示另存为 `.xlsx` 或 `.csv`。

### REQ-PALETTE-007 — 上下文、隐私与密钥

- 命令面板 MUST 使用与助手面板一致的 `AssistantRouteContext` / `assistant context summary`（路由、模板 id/名称、元素数量、库存范围，字段可为空），并在发送前展示将携带的上下文与“本次发送了什么”（含附件摘要）；发送前摘要 MUST 使用提交时的 `contextSummary` 快照，上下文 chip 使用当前路由摘要并在路由变化时提示。
- 默认发送内容 MUST 只包含用户 prompt、路由摘要与显式提交的附件；MUST NOT 发送完整画布草稿、库存明细、订单内容、provider 密钥、历史会话或无关对话。
- 命令面板 MUST NOT 读取、存储、展示或记录 provider apiKey；MUST NOT 将 prompt、附件内容或密钥写入诊断日志、错误响应或审计正文；provider 配置与密钥管理 MUST 保持在 `/system` 与浏览器 IndexedDB。
- `demo` MUST 不读取真实 provider 配置、密钥、数据目录或硬件；所有模拟能力 MUST 明确标注为模拟。

### REQ-PALETTE-008 — 能力注册表与适配器覆盖

- `packages/core` MUST 提供纯数据的 `capability registry` manifest，并通过浏览器安全子路径导出（例如 `@tuckmark/core/capabilities`）；manifest MUST NOT 依赖 React、DOM、Node 运行时或读取环境变量/密钥，Web 构建 MUST NOT 因导入 manifest 引入 Node 模块。
- 每个 `CapabilityDefinition` MUST 声明稳定 `id`、`title`、`domain`、`effect`、按表面声明各自 `mode` 的 `surfaces` 与按运行面声明的 `runtimeAvailability`；同一能力在三端的 `id` 与 `effect` MUST 一致，`mode` MUST 按表面声明并符合能力矩阵。
- CLI 命令、助手工具与命令面板动作 MUST 引用注册表中的能力 `id`；任一表面 MUST NOT 暴露未在 manifest 登记的能力，任一 manifest 声明的非 `unsupported` 表面绑定 MUST 有对应适配器与测试覆盖。
- 新增能力 MUST 先登记 manifest，再分别实现适配器；MUST NOT 因入口不同降低 `effect`、表面 `mode` 或修订号保护；校验、执行器、错误码与数据归属 MUST 复用同一实现。
- manifest MUST NOT 成为第二套业务实现；它只描述能力元数据，实际执行 MUST 调用既有 CLI/runtime store/助手适配器。

### REQ-PALETTE-009 — 三端能力矩阵与运行时边界

- `./contracts/capability-matrix.md` MUST 是 manifest 在 v1 的可读投影，并 MUST 与 manifest、CLI 命令、助手工具与命令面板动作保持一致；任一变化 MUST 在同一变更中同步 manifest、矩阵、SPEC 与测试。
- CLI MUST 继续作为完整确定性表面，覆盖模板/版本/元数据/导入导出、批量、打印、库存、设备、诊断读取、数据目录配置与 Agent 导入；命令面板 MUST NOT 以镜像 CLI 为理由内联复杂表单或破坏性命令。
- AI 助手 MUST 继续限定为只读工具加现有 7 个审批写入工具（`templates_save`、`inventory_save_material`、`inventory_import_materials`、`inventory_create_demand_draft`、`inventory_netlist_candidates`、`inventory_apply_adjustment`、`print_execute`）；MUST NOT 注册 shell、文件系统、数据目录、归档、备份、删除或清空历史工具。
- 命令面板 MUST 遵守矩阵中的 v1 子集与 `handoff` 规则；`browser-static`、`server-http`、`demo` 的可用性差异 MUST 与矩阵和运行时能力标志一致。
- MCP 与 HTTP agent 表面不在本主题的能力矩阵内；本主题 MUST NOT 改变其既有工具与命令契约。

### REQ-PALETTE-010 — 写入确认、冲突与失败恢复

- 打印当前预览的 `run` 动作 MUST 仅在存在可打印预览 artifact 时出现；无预览时 MUST NOT 出现。有预览但未选择打印机、打印路径不可用或无权限时 MUST 显示为禁用并说明原因，提供打开设备抽屉或 `/system?panel=settings` 的规范入口；确认前 MUST 在面板内显示预览、设备、打印路径与目标摘要；确认后 MUST 通过当前活动打印路径执行，MUST NOT 自动打印或静默切换打印路径。
- 只读 `run` 动作 MUST 显示执行中与结果/错误；MUST NOT 将失败、超时或未知结果呈现为成功；失败时 MUST 保留面板与可重试入口。
- `handoff` 动作 MUST 只负责打开规范页面/对话框并传递必要上下文；写入确认、`expectedRevision`、保护快照、二次确认与冲突处理 MUST 由目标表面负责。handoff MUST 按 `contracts/capability-matrix.md` 的目标定位契约使用可重复定位的 query、锚点或显式焦点状态；文件等非可序列化上下文 MUST 通过 `PaletteHandoffState` 传递，MUST NOT 放入 URL、IndexedDB、日志或依赖未命名的全局变量。
- 写入冲突 `409`、设备/路径错误、附件错误或助手提交失败 MUST 保留 prompt、选择与附件，并提供重试或打开详情入口；写操作 MUST NOT 自动重试或自动重放。
- `demo` 中模拟的设备、打印、保存与导入 MUST 明确标注为模拟结果；MUST NOT 声称真实硬件或真实数据写入成功。

### REQ-PALETTE-011 — 草稿、关闭与页面生命周期

- 未提交的 AI 草稿（prompt、已就绪附件与当前模式）MUST 在当前页面会话内于关闭/重新打开命令面板之间保留；整页刷新 MUST 清空该临时草稿；交接成功后 MUST 清空。
- 关闭命令面板 MUST NOT 提交 AI 请求、修改业务数据或中断助手正在运行的 `generation task`；重新打开 MUST 恢复焦点与草稿状态。
- 通过命令面板完成导航或 handoff 后 MUST 关闭面板并保持目标路由/对话框的焦点与可访问性；命令面板打开 MUST NOT 写入浏览器历史记录。
- 附件解析中关闭面板 MUST NOT 创建 `assistant turn` 或写入助手会话；重新打开时 MUST 显示一致的解析结果或可重试错误。

## Verification

### VER-PALETTE-001 — 覆盖层、运行面与键盘

- Method: 在 `browser-static`、`server-http`、`demo` 运行 Web 单测与 Playwright 场景，使用键盘打开/关闭、切换模式、选择结果与触发 handoff；在 `1024×720`、`1440×900`、`1920×1280` 与窄屏视口检查布局与焦点。
- covers: `REQ-PALETTE-001`, `REQ-PALETTE-003`
- Pass condition: 命令面板不是路由、关闭后原状态保留、`Cmd/Ctrl+K` 与 `Cmd/Ctrl+J` 互不冲突、焦点陷阱与返回生效、输入框 `Tab` 切换模式且 `Shift+Tab` 可进入附件/按钮控件、窄屏无横向溢出、运行时不可用/无权限动作与状态摘要读取失败显示原因与规范入口、reduced-motion 下无强制动画、全部 v1 键盘流程可完成。

### VER-PALETTE-002 — 搜索、结果与空态

- Method: 组件测试与 E2E 使用固定模板/物料/最近记录 fixture，覆盖空查询、普通文本、模板/物料匹配、无结果、加载失败与运行时不可用。
- covers: `REQ-PALETTE-002`
- Pass condition: 空查询显示问助手、最近与导航；空查询问助手入口按 Enter 进入 AI 模式且不创建空对话；普通文本顶部显示 AI 入口；结果只来自页面/命令/模板/物料/最近模板；加载中、无结果与错误可读；不出现 artifact、打印历史或助手对话搜索；选中项详情同步且不遮挡输入框/footer。

### VER-PALETTE-003 — 动作模型与 v1 边界

- Method: 对命令面板顶级动作目录与 handoff 目录做契约测试，断言每个动作引用已登记 capability id、`kind` 与 `effect`/表面 `mode` 匹配，顶级命令、详情上下文与文件路由分类正确，并枚举 v1 禁止内联的动作。
- covers: `REQ-PALETTE-004`
- Pass condition: v1 只包含顶级动作目录、详情上下文 handoff、文件路由 handoff 与 AI 启动；顶级命令、详情上下文与文件路由分类正确；复杂写入/破坏性动作均为 handoff 或不存在；`run` 不绕过 runtime store/revision/打印 seam；探测与助手共享 10 秒节流。

### VER-PALETTE-004 — AI 启动交接与助手表面

- Method: 在 `browser-static`、`server-http` 与 `demo` 中从命令面板发起新对话，覆盖助手已关闭/已打开、`/assistant` 全页、旧对话运行中、重复提交、创建/提交失败、结果未知后重试、provider 未配置与附件提交；断言 `requestId`、`contextSummary` 字段、`includeDraft=false` 与助手 store/用量记录。
- covers: `REQ-PALETTE-005`
- Pass condition: 仅创建一个新 `assistant conversation` 与一个 `assistant turn`；右侧 Sheet 未打开时自动打开，`/assistant` 留在当前路由；旧生成不中断；面板关闭后助手显示 prompt/附件；重复提交及创建/提交失败或未知结果后的同 `requestId` 重试不产生双份对话/消息/用量；`contextSummary` 启动快照用于发送前摘要与“本次发送了什么”，`route`/`templateId` 持久化且 `includeDraft=false`，可空字段按实际值展示，上下文 chip 显示当前路由并提示路由变化；provider 状态只读来自现有助手 client 且不读取 apiKey；未配置时保留草稿、禁用发送并链接 `/system`；demo 不触网；命令面板不直接调用模型。

### VER-PALETTE-005 — 附件、文件路由与隐私

- Method: 用固定 fixture 覆盖文件选择、拖放、粘贴、6 个/20 MB/40 页/8 MB/40,000/120,000 字符边界、旧格式错误、有效/无效 JSON 模板包、ZIP 归档、解析中发送与混合成功/失败；检查网络与日志输出。
- covers: `REQ-PALETTE-006`, `REQ-PALETTE-007`
- Pass condition: 附件与助手共用解析器、允许列表与限制；失败文件不影响已就绪文件与 prompt，且不计入 6 个已就绪附件上限；顶级命令与文件路由两条入口的有效 JSON 模板包都经校验进入导入预览，预览展示名称、尺寸、字段与目标存储且无保存副作用；无效 JSON 就地报错；ZIP 只跳 `/system?panel=data-storage`；无 `/api/upload` 或 `/api/assistant/*` 请求；prompt/附件/密钥不出现在日志或诊断；上下文摘要与“本次发送了什么”（含附件摘要）一致且默认只发送允许内容；`PaletteHandoffState` 不进入 URL、IndexedDB、日志或审计。

### VER-PALETTE-006 — 能力注册表、适配器覆盖与矩阵

- Method: 运行 `packages/core` 合同测试与 CLI/助手/命令面板适配器覆盖测试，读取 manifest 并断言与 `contracts/capability-matrix.md` 的 v1 映射一致；检查纯数据 manifest 无运行时依赖，且 Web 构建不因 manifest 引入 Node 模块。
- covers: `REQ-PALETTE-008`, `REQ-PALETTE-009`
- Pass condition: manifest 可独立导入；每个表面动作/命令/工具均映射到已登记 id 与对应表面 `mode`；每个能力 id 的 `runtimeAvailability` 与矩阵逐项一致；无未登记能力、无缺失适配器；助手写工具仍为 7 个白名单；CLI/MCP/HTTP 既有契约未被本主题改动；矩阵、SPEC、manifest 同步。

### VER-PALETTE-007 — 写入确认、冲突与降级

- Method: 覆盖打印当前预览（有/无预览、有/无设备、确认/取消、路径失败）、只读探测、运行状态摘要读取失败、handoff 到 `/system`/物料/画布/批量表、409 冲突与 demo 模拟；检查调用与 UI 状态。
- covers: `REQ-PALETTE-010`
- Pass condition: 无预览时不出现打印命令；有预览但无设备/路径不可用时禁用并说明原因、提供设备抽屉或 `/system?panel=settings` 入口；运行状态摘要读取失败显示原因与规范入口；确认后走活动打印路径；取消/失败不改数据；handoff 不在面板内写库；409 保留输入并可重试；失败不显示成功；demo 明确标注模拟。

### VER-PALETTE-008 — 草稿与页面生命周期

- Method: 覆盖关闭/重开、模式切换、路由 handoff、模板包 `PaletteHandoffState` 消费一次与刷新丢弃、整页刷新、解析中关闭与交接成功后清空；断言无自动提交、无历史记录写入与助手运行不受影响。
- covers: `REQ-PALETTE-011`
- Pass condition: 当前页面会话内草稿恢复、刷新后清空、交接后清空；`PaletteHandoffState` 被目标消费一次并清除、刷新/取消/失败或未知结果后丢弃，且不进入 URL、IndexedDB、日志或审计；关闭/导航不提交也不中断助手；命令面板打开不增加历史记录；解析中关闭不产生 turn。

## Related ADRs

- [Command palette launches the single assistant surface through a capability registry](../../adr/0007-command-palette-and-capability-registry.md)

## Visual Evidence

- 界面设计提案（非实现截图）：[command-palette.html](../../design/command-palette.html)
- `browser-static` demo 命令模式（1440×900），展示命令面板覆盖层、搜索/建议/页面分组与运行状态摘要。`source_type=ui_demo`; `capture_scope=browser-viewport`; `requested_viewport=1440x900`; `margin_policy=trim_only`; `evidence_surface=page`; `sensitive_exclusion=real templates, data directories, session keys, and unrelated applications`。

  PR: include
  ![Command palette command mode at 1440x900](./assets/command-palette-1440-commands.png)

- `browser-static` demo AI 模式（390×844），展示附件入口、上下文快照与启动说明在窄屏下无横向溢出。`source_type=ui_demo`; `capture_scope=browser-viewport`; `requested_viewport=390x844`; `margin_policy=trim_only`; `evidence_surface=page`; `sensitive_exclusion=real templates, data directories, session keys, and unrelated applications`。

  PR: include
  ![Command palette AI mode at 390x844](./assets/command-palette-390-ai.png)

## References

- `./IMPLEMENTATION.md`
- `./HISTORY.md`
- `./contracts/capability-matrix.md`
- `../../design/command-palette.html`
- `../../adr/0007-command-palette-and-capability-registry.md`
