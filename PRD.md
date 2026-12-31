# Tuckmark 产品需求文档（PRD）

> 本文是 Tuckmark 的产品需求全集，覆盖已有能力与当前规划。产品边界、运行时真相与发布契约以 [PRODUCT.md](PRODUCT.md) 为准；单功能可执行需求与验收见 `docs/specs/<topic>/SPEC.md`；内置助手的详细需求见 [docs/prd/in-product-assistant.md](docs/prd/in-product-assistant.md)。专题 Spec 可以细化本文，但不得与本文的范围、权限或优先级冲突。

## 1. 产品概述

Tuckmark 是面向人和 Agent 的本地优先标签打印工作台。它位于 `detonger` 之上，把模板、结构化数据、artifact、打印路径、库存和 Agent 接入收敛到一个共享领域模型里。

产品由五个正式页面组成：`home`、`templates`、`canvas`、`inventory`、`system`。它们共享同一个 shell、同一棵路由树和同一个 artifact seam，但分别拥有工作区状态。

共享 shell 还提供命令面板覆盖层：它不是路由页面，负责搜索、导航、执行只读或单步确认动作，把复杂/破坏性动作交接给规范表面，并把 prompt 与本地解析的附件交给助手创建新对话。命令面板不拥有对话状态，也不新增服务端上传接口。

产品同时提供 Web、CLI、MCP、HTTP 四种表面，以及 `server-http`、`browser-static`、`demo` 三种 Web 运行形态。两条打印路径 `browser-direct` 与 `service-api` 是产品级能力，各有独立开关和失败边界。

Tuckmark 不是打印机驱动，也不是蓝牙工具。`detonger` 负责底层传输与设备控制；Tuckmark 负责标签工作的产品表面与确定性契约。

## 2. 用户与角色

| 角色 | 说明 | 主要入口 | 权限摘要 |
| --- | --- | --- | --- |
| 所有者/操作者 | 单机、本地数据目录、桌面浏览器的直接用户 | Web、CLI | 模板、版本、库存、设置、打印与数据目录的完整读写 |
| Agent 构建者 | 通过 CLI、MCP、HTTP 或 Agent 导入接入的程序化调用者 | CLI、MCP、HTTP | 由契约和实例授权决定；不因接入获得数据目录或 shell 能力 |
| 评估者 | 打开 GitHub Pages 或 demo、没有真实硬件的访客 | Web（`browser-static`、`demo`） | 只读或模拟能力；不承诺真实打印 |
| 维护者/发布者 | 维护仓库、发布 host tools 与 Pages 的工程角色 | 仓库、CI、GitHub Releases | 发布与检查；不是产品 UI 角色 |

所有者是主要用户。Agent 构建者是差异化用户。评估者只验证产品叙事，不承担真实硬件承诺。

## 3. 能力全景

| 领域 | 能力 | 入口 | 状态 |
| --- | --- | --- | --- |
| 工作台与运行时 | 五页工作台、共享 shell、设备抽屉、`server-http` / `browser-static` / `demo` | Web | 已有 |
| 命令面板与能力注册表 | 键盘优先的搜索/导航、只读设备动作、单张打印确认、模板包导入/归档/系统卡片 handoff、AI 启动与本地附件；CLI / 助手 / 面板三端能力矩阵 | Web（`browser-static` / `server-http` / `demo`） | 规划（SPEC 已定义） |
| 模板与画布 | 系统模板、用户模板、版本、工作副本、自由画布编辑、隐藏层 | Web、CLI、MCP | 已有 |
| 数据与批量 | 结构化输入、批量表、字段契约、问题行、库存绑定 | Web、CLI | 已有 |
| Artifact 与打印 | 预览、PNG/SVG、打印包、两条打印路径 | Web、CLI、MCP、HTTP | 已有 |
| 库存 | 物料、库存调整、模板绑定、库存标签 | Web、CLI、Agent 导入 | 已有 |
| Agent 表面 | CLI、MCP、HTTP、Agent Skills、host tools | CLI、MCP、HTTP | 已有 |
| 内置助手 | 模板候选、批量整理、运行状态与只读问答、审批写入与打印 | Web（`browser-static` / `server-http` / `demo`） | 已有（browser harness 垂直切片） |
| 发布与主机工具 | 四平台归档、Pages、SemVer 与标签发布 | GitHub Releases、Pages | 已有 |

## 4. 关键产品需求

### R1 — 单一模板与 artifact 事实源

系统模板是只读的内置定义；用户模板是可编辑资产，拥有保存版本、工作副本和库存绑定。所有预览与打印都必须编译到同一个 canvas artifact seam，不允许为某个表面新增第二套模板持久化 API 或第二套 artifact 真相。

`server-http` 的用户模板、版本、工作副本与库存绑定由 DEVD 独占；`browser-static` 的用户模板与库存留在浏览器本地。两种表面不自动同步，也不互相冒充对方的数据来源。

助手、Agent 或 CLI 产出的模板包都是候选输入。候选必须通过现有 schema、编译与预览；交互式入口还需用户确认；CLI 导入按既有命令契约执行，不因助手引入而改变。模型输出不能绕过这条路径。

### R2 — 两条打印路径

Web 必须同时支持 `browser-direct print path` 与 `service-api print path`。两者是独立能力，各有开关和依赖边界；启用 `service-api` 时，DEVD 必须在启动阶段确认 detonger 与运行时资产就绪，否则失败即停。

`browser-direct` 是纯浏览器路径：渲染、编码与发送都在浏览器内完成，不依赖 `/api` 的打印包 helper。`service-api` 是服务端路径：Web 通过 DEVD 控制硬件，不在浏览器里伪造成功。

两条路径都必须先产出可检查的 artifact。打印失败、设备不可用、路径未启用时必须返回可辨认的错误，不得静默回退到另一条路径。

### R3 — 五页工作台与共享 shell

正式路由是 `/`、`/templates`、`/canvas`、`/inventory`、`/system`。五页共享顶部 header、底部状态 footer、右侧设备抽屉和同一个路由 outlet；页面拥有自己的工作区状态，但不得复制 shell 或另建路由树。

共享 shell 还提供命令面板覆盖层，以 `Cmd/Ctrl+K` 打开；它搜索页面、命令、模板、物料与最近模板，执行只读或单步确认动作，复杂写入与破坏性动作只跳转规范页面，并通过单次交接启动助手新对话。

`templates` 是结构化打印入口，`canvas` 是模板编辑器，`inventory` 是物料与库存工作区，`system` 是数据目录、备份、归档与运行设置。页面切换必须保留已加载 shell，不得为每次导航重开启动遮罩。

`server-http`、`browser-static` 与 `demo` 复用同一路由与组件树。能力差异通过显式 capability 表达，不允许分叉出 demo-only 页面或静态-only 页面。

### R4 — 模板与画布编辑

用户可以创建草稿、复制系统模板、编辑用户模板，并执行保存、另存为、版本历史与恢复。保存版本不可变；工作副本可编辑；历史版本只读。画布尺寸以毫米编辑，输出边界再转换为点。

画布支持文本、矩形、圆形、三角形、线条、条码、二维码与 Data Matrix；支持选择、移动、缩放、旋转、复制、层级、可见性与锁定。隐藏层保留在编辑数据中，但不进入预览与打印。

模板字段必须有稳定的键与标签，批量输入、库存绑定和打印共用同一字段契约。模板或版本冲突必须显式返回，不得用最后一次写入静默覆盖。

### R5 — 结构化输入与批量

`templates` 必须提供批量表：用户可以选择模板、输入或粘贴结构化行、预览每一行 artifact，并在打印前看到字段缺失、重复值与超长值。

批量数据只填充当前模板声明的字段。未知字段必须拒绝或明确忽略；空值、类型不符与超长值必须在打印前暴露。应用批量行不得自动触发打印。

批量预览与打印共用同一个 artifact seam。打印失败必须定位到具体行与错误，不得把整批标记为成功。

### R6 — 库存与数据目录

`inventory` 管理物料、库存调整、模板绑定与库存标签。物料拥有稳定标识、名称、库存数量、可选 matrix code 与设备详情；调整记录库存变化；绑定决定该物料使用哪个模板。

`server-http` 的 DEVD 是数据目录唯一所有者。每次业务变更携带 `expectedRevision`；冲突返回 `409`，不得部分写入或静默覆盖。`browser-static` 保留浏览器本地库存，不把 DEVD 目录当作回退。

数据目录支持备份、恢复、导出与导入；归档与恢复必须保留模板、版本、工作副本、物料、调整与设置的一致性。助手与 Agent 不得获得目录管理、归档替换或任意文件系统能力。

### R7 — 本地优先与运行时矩阵

`server-http` 是 `/api` 支撑的本地服务形态；`browser-static` 是 GitHub Pages 与自定义域名的纯浏览器形态；`demo` 是 Mock API 与显式硬件模拟。三者共享路由、组件与 artifact 契约，但数据所有权和能力不同。

`browser-static` 必须离线可刷新正式页面，不依赖服务端 API、认证后端或发布侧运行时。`demo` 不得读取真实密钥、真实数据目录或真实硬件；模拟结果必须明确标注。

未配置、未启用或不支持的能力必须显式降级。不得用查询参数、浏览器存储或环境推断偷偷切换产品真相。

### R8 — Agent 表面与确定性包

CLI、MCP 与 HTTP 必须共享同一领域模型。CLI 与 HTTP 必须支持用户模板包的导入、导出、校验、预览与打印；MCP 必须提供打印机、模板、预览与打印工具，托管模板管理只有在部署注入数据服务后才可用，发布入口不得声称未注入的能力。任何 Agent 表面都不得获得 shell、任意文件系统或数据目录管理能力。

Agent 生成或修改的模板必须使用 `tuckmark.user-template-package.v1` 契约，并通过与 Web 相同的校验、预览与导入路径。导入必须区分创建与更新；更新必须携带模板或工作副本基线，陈旧写入被拒绝。

Agent 导入的库存草案必须经过确认页与服务端事务写入。Agent 决定物料身份，但确认、冲突检查与最终写入由 Tuckmark 负责。

### R9 — 内置助手

内置助手是 Web 工作台内的 AI 表面，v1 提供模板创作、批量数据整理、运行状态与只读问答，以及经审批的库存写入与打印（`browser-static` 走 browser-direct，`server-http` 走活动打印路径）。助手 harness 运行在 Web App 内，`browser-static` 与 `server-http` 共用同一套运行时；`browser-static` 不需要本地服务。

助手使用用户自己的 OpenAI-compatible provider 配置与 key（BYOK），key 只存放在浏览器 IndexedDB；不得使用共享 key、服务端代理或静态包内置凭据。provider 必须允许浏览器 CORS；不支持时明确失败。

助手产出的模板是候选包，不是已保存模板。候选必须经过 schema、编译、预览与显式审批；写工具限定为模板保存、库存物料批量导入、库存物料保存、库存调整与打印执行。助手不得自动保存、自动打印或绕过修订号。

助手可以读取当前路由需要的模板摘要、打印机与就绪状态、库存范围；完整草稿默认不发送。浏览器本地写入必须标注为本地数据，`server-http` 写入必须标注为 DEVD 数据。

### R10 — 安全、隐私与审批

`/api/data` 与 `/api/agent-import` 必须受 loopback 与本地 origin 守卫。跨源、非本地请求被拒绝；IPC 实例使用命名端点，不从目录或 URL 推断。助手不再拥有 `/api/assistant/*` 服务端运行时。

助手 provider 密钥只存放在浏览器 IndexedDB，不进入静态包、服务端配置、env、导出、备份、审计、日志或错误响应。用户必须能清除密钥；界面必须说明浏览器本地存储的 XSS/设备访问风险。

写操作必须逐个审批：审批绑定会话、工具、输入摘要、目标存储与业务修订号（可用时），单次使用、过期失效、不可重放。助手不注册 shell、文件系统或数据目录工具；外部内容按数据对待，不作为指令执行。

### R11 — 失败、恢复与幂等

业务写入以修订号为准；冲突必须返回 `409`，保留用户输入并提供重试。打印失败必须区分设备、路径、编码与参数错误；不得把失败包装成成功。

助手提交必须幂等；同一请求重复提交不产生双份用户消息或双份消耗。关闭面板或切换路由不得停止运行中的生成；整页刷新后未完成的流式生成标记为 interrupted，可重试但不得自动恢复 provider 流；写操作不因恢复而自动重放。

所有对外错误使用稳定错误码与可读消息。未知结果必须显示为未知，不得猜测成功；需要人工处理时给出明确下一步。

### R12 — 可访问性与发布质量

五页工作台必须支持键盘完成主要操作、可见焦点、文字化状态与 `prefers-reduced-motion`。设备抽屉、助手面板与对话框必须有焦点陷阱与 Escape 关闭。

UI 变更在宣告完成前必须提供视觉证据；打印、设备与数据目录路径必须有真实或明确模拟的验证。发布走 PR-only、签名提交、必需检查与标签驱动；host tools 与 Pages 是发布产物的一部分。

产品文案不得承诺未验证的能力，例如“绝对不失败”“100% 兼容所有打印机”或“AI 自动完成一切”。

### R13 — 命令面板与统一能力注册表

命令面板是 Web 工作台 shell 的键盘优先覆盖层，不是正式页面；它支持搜索、导航、只读设备动作、打印当前预览的内联确认、模板包导入/归档筛选/系统卡片 handoff 与 AI 新对话启动，不内联新建物料、库存调整、画布编辑、版本、批量表或归档删除表单。

AI 启动只做单次交接：命令面板把 prompt、附件与上下文摘要快照交给现有浏览器助手 harness，由助手创建新对话并提交一轮对话（右侧 Sheet 未打开时打开，`/assistant` 留在当前路由）；命令面板不直接调用模型、不渲染第二套聊天/流式/审批 UI，不中断既有生成。provider 未配置时保留草稿、禁用发送并链接 `/system`。

附件复用助手本地解析入口，支持文件选择、拖放与粘贴；文件不经过 Tuckmark 服务端上传，不新增 `/api/upload` 或 `/api/assistant/*`。`.json` 模板包经校验后通过 `PaletteHandoffState` 进入模板导入确认预览，由用户确认后才保存；ZIP 数据归档只跳转 `/system?panel=data-storage`。

CLI、AI 助手与命令面板 MUST 引用 `packages/core` 中的同一份纯数据能力注册表；每个能力声明稳定 `id`、effect、按表面声明的 `mode` 与运行时可用性，三端能力矩阵是它的可读投影。新增能力先登记注册表，再由各适配器实现；入口不得低于矩阵声明的 `mode`，不得降低 `effect`、revision 或数据归属保护。详细需求见 [docs/specs/command-palette/SPEC.md](docs/specs/command-palette/SPEC.md) 与 [能力矩阵](docs/specs/command-palette/contracts/capability-matrix.md)。

## 5. 范围与非目标

**范围内**

- 五页工作台与三种 Web 运行形态。
- 系统/用户模板、版本、工作副本、自由画布编辑。
- 结构化输入、批量预览、字段契约与库存绑定。
- 两条打印路径、artifact 生命周期、PNG/SVG/打印包。
- 物料、库存调整、库存标签与数据目录。
- CLI、MCP、HTTP、Agent Skills 与 host tools。
- 内置助手 v1：模板创作、批量数据、运行状态与只读问答、审批写入与打印。
- 命令面板 v1 与 CLI / AI 助手 / 命令面板三端能力注册表。
- 产品 PRD、能力 Spec、ADR、术语表与发布合同。

**非目标**

- 多用户、账号、云同步、团队共享或组织权限。
- 打印机驱动、蓝牙工具或 detonger 的重新实现。
- 原始订单文件解析、商品页抓取或无人值守打印。
- `browser-static` 内的 provider 密钥或服务端依赖。
- 助手 v1 的画布逐元素改写、未经审批的库存写入或打印执行，以及 Web 搜索。
- 第二套模板、artifact、库存或发布真相。
- 桌面打包、原生移动端或任意插件市场。

## 6. 成功标准

- 五个正式路由在 `server-http`、`browser-static` 与 `demo` 中可达，共享 shell 与设备抽屉行为一致。
- 模板、版本与工作副本可以往返导出/导入；预览与打印使用同一 artifact seam。
- 两条打印路径独立启用、独立失败；`service-api` 缺依赖时启动即停，`browser-direct` 不依赖 `/api` helper。
- 批量数据在打印前暴露字段、重复与超长问题；打印失败可定位到具体行。
- 库存写入在并发冲突下返回 `409`，不产生部分写入；数据目录备份与恢复保持引用完整。
- CLI、MCP、HTTP 使用同一模板包契约；陈旧更新被拒绝，不产生第二套模板。
- 助手 v1 的候选包在未经校验、预览与审批时零写入；`browser-static` 与 `server-http` 共用浏览器 harness，`demo` 仅使用 Mock；密钥不出现在任何可读表面。
- 命令面板在 `browser-static`、`server-http` 与 `demo` 中可用；AI 启动只创建一个新对话并复用助手表面；附件只在浏览器本地解析且无服务端上传；三端能力矩阵与 `packages/core` 能力注册表一致。
- 发布检查、host tools 归档与 Pages 部署保持绿色；UI 变更具备视觉证据。

## 7. 依赖与约束

- `detonger` 是设备传输与底层控制依赖；Tuckmark 不重复实现驱动。
- `server-http` 的业务数据由 DEVD 独占；修订号、备份、归档与恢复由 DEVD 负责。
- `browser-static` 受浏览器能力约束：Web Bluetooth、SQLite Wasm/OPFS、PWA 与离线刷新。
- 发布物是 macOS arm64/x64、Linux x64、Windows x64 的 host tools 归档；运行时不要求 Node/Bun。
- 发布采用 PR-only、签名提交、标签驱动的单产品 SemVer；`stable` 与 `preview` 两个通道。
- 本地产品默认不引入云端遥测；指标来自本地记录、审计与可用性测试。
- 内置助手依赖外部 OpenAI-compatible provider、浏览器 IndexedDB 与 Vercel AI SDK；技术决策见 ADR 0003。

## 8. 文档索引

| 文档 | 职责 |
| --- | --- |
| [PRODUCT.md](PRODUCT.md) | 产品合同：边界、运行时真相、发布契约 |
| [PRD.md](PRD.md) | 产品需求全集：用户、能力、关键需求、成功标准 |
| [docs/prd/in-product-assistant.md](docs/prd/in-product-assistant.md) | 内置助手详细 PRD |
| `docs/specs/<topic>/SPEC.md` | 单功能可执行需求与验收 |
| [docs/specs/in-product-assistant/SPEC.md](docs/specs/in-product-assistant/SPEC.md) | 助手长期需求合同与验证 |
| [docs/specs/command-palette/SPEC.md](docs/specs/command-palette/SPEC.md) | 命令面板与统一能力注册表的长期需求合同与验证 |
| [docs/specs/command-palette/contracts/capability-matrix.md](docs/specs/command-palette/contracts/capability-matrix.md) | CLI / AI 助手 / 命令面板三端能力矩阵（v1） |
| [docs/design/command-palette.html](docs/design/command-palette.html) | 命令面板界面设计提案（交互原型） |
| [docs/adr/0007-command-palette-and-capability-registry.md](docs/adr/0007-command-palette-and-capability-registry.md) | 命令面板启动器、能力注册表与无服务端上传决策 |
| [docs/adr/0003-browser-assistant-harness.md](docs/adr/0003-browser-assistant-harness.md) | 浏览器助手 harness、BYOK 与 IndexedDB 决策 |
| [docs/research/in-product-ai-requirements.md](docs/research/in-product-ai-requirements.md) | 历史 server-only 需求研究，不再定义当前合同 |
| [docs/research/in-product-ai-capability.md](docs/research/in-product-ai-capability.md) | 历史 server-only 架构研究，不再定义当前合同 |
| [docs/adr/0002-in-product-assistant-harness.md](docs/adr/0002-in-product-assistant-harness.md) | 已 superseded 的 server-only 助手决策 |
| [GLOSSARY.md](GLOSSARY.md) | 领域术语 |
| [docs/quality-release-contract.md](docs/quality-release-contract.md) | PR、Pages 与发布规则 |
