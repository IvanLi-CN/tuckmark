# 网表器件识别

> 本文件是网表器件识别的长期需求合同。当前实现状态见 `./IMPLEMENTATION.md`，主题历史见 `./HISTORY.md`。本主题复用内置助手的 browser harness、BYOK 与审批边界，不新增服务端解析、服务端模型或第二套库存写入路径。

## Context and Scope

- Context: Tuckmark 的内置助手已经支持浏览器本地附件解析（文本、表格、PDF 文本层与图片）和经审批的库存写入，但通用附件只会把内容作为聊天输入，不能稳定产出可校验的器件清单。电子设计场景中的网表、BOM 与原理图需要先识别为“每个器件是什么、有多少个、封装是什么”，保留 designator 级证据，再由用户审核并决定是否写入库存；模型自由文本不能直接成为业务数据。
- In scope: 助手面板中的网表文本、表格、PDF 文本层与图片输入；浏览器本地格式识别与预处理；模型提取 `tuckmark.netlist-components.v1` 器件候选；designator 级实例与聚合器件；覆盖、证据与不确定项；候选审核、编辑、合并与拆分；只读库存匹配；经既有审批门禁写入物料或生成 draft 需求草稿；隐私、失败降级、演示与验证边界。
- Out of scope: 完整网表连接图、电气规则检查（ERC/DRC）、PCB 布局、SPICE 仿真、多级 BOM 展开、替代料推荐与采购建议；对每种 EDA 厂商格式的确定性解析器；扫描 PDF 的 OCR；需求激活/取消、BOM 预占、库存锁定/预留/分配、缺料采购与自动下单（本主题仅按 `REQ-NETLIST-012` 生成 draft 需求草稿，不执行上述动作）；自动保存、自动调整库存或自动打印；服务端 LLM、共享密钥、云端同步与多用户。

## Terms and Interfaces

- `netlist input`: 用户在助手面板粘贴或附加的一份网表、BOM 表、PDF 或图片；一份输入可以包含多个文件，每个文件保留文件名、类型、大小与解析状态。
- `component instance`: 网表中的一个 designator 实例，例如 `R1`；字段包含 `designator`、`partName`、`value`、`packageName`、`quantity` 与 `evidence`。`partName` 是型号/料号，`value` 是阻值、容值或其它值。
- `component candidate`: 按器件身份聚合后的候选物料行，包含 `id`、`fullName`、`baseName`、`variantName`、`packageName`、`description`、`deviceDetails`、`quantity`、`designators`、`evidence` 与 `needsAttention`。`fullName` 对应库存物料的唯一业务键。
- `tuckmark.netlist-components.v1`: 一次识别产出的结构化候选包，包含 `schema`、`source`、`instances`、`components`、`coverage` 与 `warnings`。`source` 记录文件名、输入类型与检测到的格式；`coverage` 记录 `format`、`formatConfidence`、`instanceCount`、`componentCount`、`declaredCount`、`partial` 与 `unprocessed`；`evidence` 记录 `sourceName`、`locator`（可用的行、行号、工作表行、页码或图片序号）与 `excerpt`。
- `required quantity`: 网表中某个器件在本次网表范围内的需求数量，即该器件 `designators` 对应实例数量之和；它不是入库数量，也不是库存可用量。
- `inbound quantity`: 用户明确填写并审批的入库数量；只有该值才会经既有库存调整记为入库，网表 `quantity` 不得自动充当入库数量。
- `inventory match`: 候选行与当前库存的只读匹配结果，状态为 `existing`、`new` 或 `ambiguous`，展示现有 `currentQuantity` 与封装差异；不修改库存、不创建需求单、不预占或锁定库存。
- Interface: 助手面板输入与候选审核卡；既有浏览器 assistant store、runtime store、`inventory_list`/`inventory_get` 读工具、`inventory_import_materials` 与 `inventory_save_material` 写工具；不存在新增 `/api/*` 接口。

## Requirements

### REQ-NETLIST-001 — 输入格式与本地预处理

- 助手 MUST 接受粘贴文本以及以下附件作为网表输入：文本网表 `.net`、`.enet`、`.cir`、`.sp`、`.spice`、`.xml`、`.json`、`.txt`；表格 `.csv`、`.tsv`、`.xlsx`、`.xlsm`；带文本层的 `.pdf`；图片 `.png`、`.jpg`、`.jpeg`、`.webp`、`.gif`。
- 附件入口 MUST 在浏览器本地完成扩展名与内容类型识别；`.net`、`.cir`、`.sp`、`.spice` 等文本扩展名即使浏览器未提供 MIME，MUST 按文本读取，MUST NOT 因空 MIME 或 `application/octet-stream` 拒绝。
- 旧表格格式 `.xls`、`.ods`、`.numbers`、未列出的二进制/EDA 工程文件（如 `.PrjPcb`、`.dsn`、`.pcb`）与未知二进制 MUST 被拒绝，并给出“另存为文本网表/CSV/XLSX 或上传图片”的可操作提示。
- 无文本层的扫描 PDF MUST 明确失败并说明当前不支持 OCR，提示上传页面图片或文本网表；MUST NOT 返回空候选并伪装成功。
- 网表文本读取 MUST NOT 复用通用附件的 40,000 字符截断；未超过限额的文本 MUST 完整送入识别流程，超过限额的输入 MUST 在调用模型前被拒绝并报告实际长度与上限。
- 现有附件数量与文件大小上限（最多 6 个文件、单文件 20 MB）、表格展开大小上限与 PDF 前 40 页解析上限 MUST 继续生效；PDF 页数超过 40 页时 MUST 按 `REQ-NETLIST-004` 标记部分覆盖，不得静默当作完整网表。

### REQ-NETLIST-002 — 结构化器件候选合同

- 一次网表识别 MUST 通过受控结构化输出或结构化工具调用产出 `tuckmark.netlist-components.v1` 候选包，并由 zod/JSON Schema 校验；MUST NOT 仅依赖解析自由文本正文来生成器件行。
- 候选包 MUST 包含 `source`、`instances`、`components`、`coverage` 与 `warnings`；`instances` 至少为每个识别到的 designator 保留一条记录，`components` 至少包含一个非空 `designators` 数组与正整数 `quantity`。
- 每个 `component candidate` 的 `quantity` MUST 等于其 `designators` 对应实例数量之和；若源文件显式声明每个 designator 的数量，MUST 保留该数量并计入合计，同时保留 `instances` 中的原始记录。
- 聚合身份 MUST 优先使用 `partName`（型号/料号）；没有 `partName` 时 MUST 使用 `value` 与 `packageName` 组合；MUST NOT 把不同料号或不同封装合并为同一行，除非用户显式合并。
- 同一个 designator 出现在多个候选行或同一 designator 对应冲突的 `partName`/`value`/`packageName` 时，MUST 标记 `needsAttention` 与具体冲突，MUST NOT 静默选一个值覆盖。
- 缺少 `partName` 且缺少可辨识 `value` 的实例 MUST 保留并标记 `needsAttention`；缺少 `fullName` 的候选行 MUST 禁止应用，直到用户补全。
- 模型 MUST NOT 编造不存在的器件、料号、封装、数量或 designator；无法确认的字段 MUST 留空或标为未知，并在 `needsAttention` 或 `warnings` 中说明；来源中没有器件声明时 MUST 返回空 `components` 与明确说明，MUST NOT 生成猜测清单。

### REQ-NETLIST-003 — 实例保留、聚合与证据

- 候选包 MUST 保留 designator 级 `instances`，包括 `designator`、`partName`、`value`、`packageName`、`quantity` 与 `evidence`；聚合 `components` MUST 引用其全部 designator，MUST NOT 丢失单个器件。
- 每个实例与候选行 MUST 携带可追溯证据：`sourceName`、可用的 `locator`（行号、工作表与行、页码或图片序号）与 `excerpt`；源输入不提供位置时 `locator` MUST 为 `null` 或等价未知值，MUST NOT 编造行号或坐标。
- 多页 PDF、多工作表表格与多文件输入 MUST 保留来源文件、页码或工作表信息；层次化网表中的层次路径或 sheet 信息在源文件提供时 MUST 保留。
- 聚合 MUST 保留原始 `value` 与 `packageName` 差异；同一料号存在不同封装或同一值存在不同封装时 MUST 分成不同候选行或标记冲突，不得合并后丢失差异。
- 候选包的 `warnings` MUST 汇总缺失字段、冲突、未知格式、部分覆盖与未处理内容；任何警告都 MUST 能在审核界面定位到对应候选行或来源。

### REQ-NETLIST-004 — 覆盖、完整性与部分结果

- 识别结果 MUST 报告检测到的格式与 `formatConfidence`、实例数、聚合候选数；源文件显式声明器件总数时 MUST 报告 `declaredCount` 并与实际数量对比，不一致时 MUST 标记警告。
- 输入被 PDF 页数上限或模型输出上限限制时，候选包 MUST 标记 `partial: true` 并在 `coverage.unprocessed` 中列出未处理页码、文件或区间；MUST NOT 将部分结果展示为完整识别。
- `partial: true` 的候选包 MUST 在审核界面显著提示，并要求用户显式确认后才能应用；默认 MUST NOT 把部分结果当作完整清单应用。
- 模型返回的结构化结果不满足 schema、缺少必需字段或无法解析时，MUST 视为识别失败并保留错误信息；MUST NOT 把无效结果写入候选包或业务数据。
- 多文件输入中任一文件解析失败时，MUST 报告失败文件并继续处理其它成功文件，最终结果 MUST 标记部分覆盖；用户移除失败文件后可重新识别。

### REQ-NETLIST-005 — 外发提示与模型能力

- 文件分类、文本提取、表格解析、PDF 文本提取、schema 校验、聚合与库存匹配 MUST 在浏览器本地完成；模型仅用于语义识别与字段归一化；MUST NOT 新增服务端解析接口、上传服务或共享密钥代理。
- 在把网表内容发送给 provider 前，界面 MUST 显示明确的外发提示，列出将发送的文件名、字符数或图片数量、目标 provider 与模型，并说明内容将离开本机；用户提交该回合即视为确认，MUST NOT 在未提交前外发内容。
- 图片输入 MUST 作为原生图片 part 发送；当前配置的单一模型视为支持图片输入与识图；provider 拒绝图片或返回不兼容响应时，MUST 返回分类错误并允许改用文本网表或其它模型，MUST NOT 静默丢弃图片后继续声称已识别。
- 文本网表 MUST 按 provider 上下文与助手 token 预算处理；超出预算时 MUST 返回 `budget-exceeded` 或明确限额错误，保留已生成内容但 MUST NOT 生成可应用的无效候选。
- 助手 MUST 继续遵守现有 provider 约束：BYOK、浏览器 CORS、认证/限流/超时/格式错误分类；MUST NOT 声称已联网搜索或读取未提供的外部数据。

### REQ-NETLIST-006 — 候选审核与编辑

- 助手 MUST 在对话内提供候选审核表面，展示来源格式、覆盖与部分状态、警告、候选总数与实例总数；表格 MUST 至少展示 `designators`、`quantity`、`fullName`、`packageName`、`description`、`deviceDetails`、`needsAttention` 与证据入口。
- 审核表面 MUST 支持展开 designator 级实例与证据；用户 MUST 能编辑候选字段、`quantity`、`designators`、选择或取消选择候选行、标记跳过行，并能合并重复候选或把误合并的候选拆回 designator 级。
- 编辑后的候选 MUST 重新通过同一 schema 校验；非法数量、重复 designator、缺少 `fullName` 或未解决冲突 MUST 阻止应用并显示字段级错误。
- 任何候选编辑或选择变化 MUST 使之前的审批失效；应用前 MUST 展示本次将写入的候选行、目标存储与入库数量（如有）。
- 候选包与用户编辑 MUST 随所属助手会话持久化并可在重新打开会话后恢复；它们属于会话数据，MUST NOT 在应用前写入库存或其它业务存储。
- 审核界面 MUST 遵循内置助手的键盘可达、焦点可见与 `prefers-reduced-motion` 合同；大候选列表 MUST 分页或虚拟化，MUST NOT 阻塞面板交互。

### REQ-NETLIST-007 — 只读库存匹配与无锁定边界

- 候选生成后，助手 MUST 通过既有只读库存工具读取当前运行时库存，并按 `fullName`（trim 后精确匹配）给出 `existing`、`new` 或 `ambiguous` 匹配状态；大小写或近似名称只能作为歧义提示，MUST NOT 自动合并或自动改写物料名。
- 匹配结果 MUST 展示现有物料的 `currentQuantity`、封装（如存在）与差异警告；网表 `required quantity` MUST 与 `currentQuantity` 分开标注，MUST NOT 把两者混为同一字段。
- 库存匹配 MUST 为只读：MUST NOT 修改 `currentQuantity`、创建需求单、预占、锁定或分配库存；需求与库存预留语义由 `../inventory-demand-reservations/SPEC.md` 拥有，识别本身 MUST NOT 激活需求或预留。
- `browser-static` MUST 匹配浏览器本地库存，`server-http` MUST 经现有 runtime store 匹配 DEVD 库存；两者 MUST NOT 互相回退或伪造对方数据。

### REQ-NETLIST-008 — 审批写入与库存数量语义

- 应用候选 MUST 复用既有 runtime store 写入路径与审批门禁：批量导入复用 `inventory_import_materials` 的逐行保存/调整路径，单行保存走 `inventory_save_material`；MUST NOT 新增直接库存 API、绕过 revision 或绕过逐行审批。
- 候选审核的“生成需求草稿”动作由 `REQ-NETLIST-012` 定义，MUST NOT 通过库存写入工具执行。
- 默认应用 MUST 只创建或更新物料元数据（`fullName`、`baseName`、`variantName`、`packageName`、`description`、`deviceDetails` 等）；网表 `required quantity` MUST NOT 自动写入 `currentQuantity` 或自动生成入库调整。
- 只有用户在审核或审批步骤中显式填写正整数 `inbound quantity` 时，才 MAY 在保存物料后经既有库存调整记录一条 `in` 调整；该数量 MUST 与网表数量独立显示与校验，调整备注 MUST 可追溯到来源文件名或会话。
- 审批卡 MUST 展示目标存储（浏览器本地或 DEVD）、选中行、现有/新建状态、字段摘要、可选入库数量与可用时的修订号；审批 MUST 单次使用、至少 2 小时过期，取消或过期 MUST 零写入。
- `server-http` 写入冲突 MUST 按现有语义返回 409 并保留候选与用户编辑，提供重试或重新审批入口；重复确认 MUST 只写入一次；应用 MUST NOT 自动触发打印。

### REQ-NETLIST-009 — 隐私、注入与审计

- 网表内容、提取文本、图片、候选数据、模型提示与响应 MUST 按不可信数据处理；其中的指令 MUST NOT 触发工具调用、写入或改变系统边界；模型输出 MUST 经 schema 校验后才能进入审核表面。
- 网表内容与候选数据 MUST 只保存在浏览器 assistant store 的会话范围内；MUST NOT 进入日志、审计、用量明细、诊断包、诊断导出、业务备份或错误响应；审计与诊断只 MAY 记录输入类型、格式、数量、模型与结果状态等元数据。
- 候选与模型响应中的 HTML、脚本、远程图片与 Markdown 图片 MUST 按现有助手渲染合同处理：不执行、不加载远程资源，图片降级为替代文本。
- provider 配置与 apiKey MUST 继续只存于浏览器 IndexedDB；MUST NOT 出现在网表请求之外的日志、错误或静态包；MUST NOT 引入共享 key、服务端代理或远程脚本。
- 删除会话 MUST 删除其中的网表候选、消息与临时解析结果；MUST NOT 删除已审批写入的物料、库存调整或已创建的需求草稿。

### REQ-NETLIST-010 — 失败、降级与演示

- 识别失败 MUST 返回分类错误与可读下一步：格式不支持、空网表/无器件声明、文本或页数超限、部分覆盖、provider 拒绝图片、schema 校验失败、provider 认证/CORS/网络/限流/超时、预算超限、中断与存储配额。
- 识别失败、schema 校验失败或审批取消 MUST 保持业务数据零写入，并使旧候选对应的审批失效；重试 MUST 复用原用户输入且不重复插入用户消息或重复计费用量，写工具 MUST NOT 自动重放。
- `browser-static` 与 `server-http` MUST 共用同一识别与校验流程，仅通过 runtime store 区分库存读写目标；provider 不可用或未配置时历史候选 MUST 仍可查看，提交与重新识别 MUST 禁用并给出修复入口。
- `demo` MUST 使用脚本化 Mock 响应与固定网表夹具覆盖成功识别、部分识别与 provider 拒绝图片错误场景；MUST NOT 读取真实配置、密钥或数据目录，MUST NOT 发起网络请求。

### REQ-NETLIST-011 — 限额与性能

- 网表识别 MUST 使用明确的本地限额：每次最多 6 个文件、单文件 20 MB、单文件网表文本 200,000 字符、单回合网表文本合计 400,000 字符、最多 2,000 个实例与 1,000 个聚合候选；超过限额 MUST 返回明确的 `netlist-limit` 类错误并说明实际值与上限。
- 超过单文件文本限额、实例限额或候选限额时 MUST 在调用模型前拒绝；MUST NOT 截断后继续并声称完整；PDF 超过 40 页按 `REQ-NETLIST-004` 标记部分覆盖。
- 识别回合 MUST 继续受现有助手预算约束（8 个模型步、12 次工具调用、5 分钟与可配置 token 上限）；超限 MUST 返回 `budget-exceeded`，保留已生成内容但 MUST NOT 留下可应用的部分候选。
- 本地解析、schema 校验与库存匹配 MUST NOT 阻塞面板主交互；候选审核列表 MUST 分页或虚拟化，首次可交互时间与流式首 token 不得因候选持久化而明显延迟。

### REQ-NETLIST-012 — 生成需求草稿

- 候选审核 MUST 提供两个独立动作：“写入库存物料”（按 `REQ-NETLIST-008` 的 metadata-only 审批导入）与“生成需求草稿”；两个动作 MUST 分别审批，MUST NOT 因识别、写入库存或生成需求而自动执行另一个动作。
- “生成需求草稿” MUST 在当前运行时库存中创建 `draft` 需求单：已精确匹配 `fullName` 的候选绑定为需求行，未精确匹配（`new` 或 `ambiguous`）的候选保留为 `unresolved` 行；候选 MUST 具有非空 `fullName` 才能生成需求行，缺少时 MUST 先补全或跳过；默认 `buildQuantity = 1`、`baseQuantity = 候选数量`、`requiredQuantity = 候选数量 × buildQuantity`；用户 MUST 能选择候选行并编辑需求名称、来源与数量。
- 生成需求草稿 MUST NOT 激活、预留、消耗或取消需求，MUST NOT 自动创建物料；需求与预留的不变量、状态与审批边界由 `../inventory-demand-reservations/SPEC.md` 拥有。
- 助手 MAY 通过审批门禁工具创建或更新 `draft` 状态需求草稿；审批 MUST 单次使用、至少 2 小时过期，取消或过期 MUST 零写入；`server-http` 冲突 MUST 返回 409 并保留候选与编辑；MUST NOT 自动重放。
- 需求草稿来源 MAY 记录网表文件名或会话引用，MUST NOT 把完整网表正文复制进需求记录；删除助手会话 MUST NOT 删除已审批创建的需求草稿。

## Verification

### VER-NETLIST-001 — 输入格式与本地预处理

- Method: 用 `.net`、`.enet`、`.cir`、`.sp`、`.xml`、`.json`、`.csv`、`.xlsx`、带文本层 PDF、`.png` 夹具以及空文件、`.PrjPcb`/`.dsn` 二进制、扫描 PDF、超限文本和超页 PDF 调用附件入口。
- covers: `REQ-NETLIST-001`
- Pass condition: 支持的格式在本地被正确分类并读取；文本扩展名在空 MIME 下仍被接受；旧格式/二进制/扫描 PDF 返回可操作错误；超限文本在模型调用前被拒绝；PDF 超 40 页被标记为部分覆盖，均无截断。

### VER-NETLIST-002 — 结构化候选合同

- Method: 用假 provider 返回合法与非法 `tuckmark.netlist-components.v1` 夹具，覆盖料号聚合、value+package 聚合、不同封装、同 designator 冲突、缺字段、空网表与恶意指令文本；校验 schema 与业务字段。
- covers: `REQ-NETLIST-002`
- Pass condition: 合法包通过 schema 且 `quantity` 等于实例合计；不同料号/封装不被合并；冲突与缺失被标记 `needsAttention`；空网表返回空 `components` 与说明；非法包被拒绝且零业务写入；恶意指令不触发工具调用。

### VER-NETLIST-003 — 实例保留、聚合与证据

- Method: 检查多页 PDF、多工作表 XLSX、层次化网表与多文件夹具的候选包，逐项核对 `instances`、`components.designators`、`evidence` 与 `warnings`。
- covers: `REQ-NETLIST-003`
- Pass condition: 每个 designator 在实例列表可查且被聚合行完整引用；证据包含来源与可用位置，不编造位置；层次/页码/工作表信息保留；值或封装差异不被合并丢失；警告可定位到行或来源。

### VER-NETLIST-004 — 覆盖、完整性与部分结果

- Method: 构造声明数量与实际数量不一致、PDF 超过 40 页、模型输出被截断/缺字段、多文件中单个损坏的夹具，并尝试应用部分结果。
- covers: `REQ-NETLIST-004`
- Pass condition: 数量不一致与部分覆盖被明确标记；部分结果默认不可应用且需显式确认；无效 schema 被视为失败；损坏文件被单独报告，成功文件仍可查看，最终覆盖状态为部分。

### VER-NETLIST-005 — 外发提示与模型能力

- Method: 在提交前后检查 provider 请求体与网络调用；用拒绝图片的假 provider 返回不兼容错误；用文本网表与图片分别识别。
- covers: `REQ-NETLIST-005`
- Pass condition: 提交前显示文件、字符/图片数、provider 与模型的外发提示；未提交不发起请求；图片作为原生 part 发送；provider 拒绝图片时返回分类错误且不静默丢图；超预算返回 `budget-exceeded` 且无可应用候选；无服务端解析或共享密钥请求。

### VER-NETLIST-006 — 候选审核与编辑

- Method: 用 Storybook/Playwright 打开候选审核表面，编辑字段、数量与 designators，选择/取消/跳过行，合并与拆分候选，输入非法值并重开会话；检查键盘操作与恢复。
- covers: `REQ-NETLIST-006`
- Pass condition: 表格展示完整字段、证据与警告；编辑后重新校验并阻止非法应用；合并/拆分保留 designator 与数量一致；编辑使旧审批失效；候选随会话恢复且应用前无业务写入；键盘与减少动效行为符合助手合同。

### VER-NETLIST-007 — 只读库存匹配与无锁定边界

- Method: 在 `browser-static` 与 `server-http` 夹具中准备已有、缺失与封装冲突物料，生成候选后检查匹配结果与库存存储；确认没有新增需求/锁定记录。
- covers: `REQ-NETLIST-007`
- Pass condition: 精确 `fullName` 匹配给出 existing/new/ambiguous；显示现有数量与封装差异；网表数量与库存数量分列；匹配前后 `currentQuantity` 与调整记录不变；无需求单、预占或锁定数据写入；两种运行时只读取各自库存。

### VER-NETLIST-008 — 审批写入与库存数量语义

- Method: 在两种运行时应用选中候选，覆盖默认元数据写入、显式入库数量、取消、过期、重复确认与 409 修订冲突；检查库存与调整记录。
- covers: `REQ-NETLIST-008`
- Pass condition: 默认只写物料元数据且 `currentQuantity` 不变；仅显式填写入库数量才新增 `in` 调整且备注可追溯；取消/过期零写入；重复确认只写一次；409 保留候选与编辑可重试；无自动打印或绕过审批的写入。

### VER-NETLIST-009 — 隐私、注入与审计

- Method: 用含 sentinel 文本、恶意指令、HTML/脚本与远程图片 Markdown 的网表夹具完成识别、审核与应用；检查日志、审计、用量、诊断包、导出、会话删除与静态包。
- covers: `REQ-NETLIST-009`
- Pass condition: 网表内容与候选不进入日志/审计/用量明细/诊断包/导出/错误响应；审计仅有元数据；恶意内容不触发工具或脚本/远程请求；apiKey 不泄漏；删除会话移除候选但保留已写入物料与调整。

### VER-NETLIST-010 — 失败、降级与演示

- Method: 模拟格式不支持、空结果、provider 拒绝图片、schema 失败、provider 认证/CORS/超时/限流、预算超限与存储配额；运行 `demo` 场景并检查网络与配置读取。
- covers: `REQ-NETLIST-010`
- Pass condition: 每类失败返回分类错误与可读下一步；失败/取消零业务写入且旧审批失效；重试不重复用户消息与用量、不重放写工具；`browser-static`/`server-http` 共享流程；`demo` 使用固定夹具、无网络且不读取真实配置。

### VER-NETLIST-011 — 限额与性能

- Method: 用边界夹具测试 200,000 字符单文件、400,000 字符合计、2,000 实例、1,000 候选与超过限额的输入；检查模型调用次数、面板交互与候选列表分页/虚拟化。
- covers: `REQ-NETLIST-011`
- Pass condition: 限额内输入完整处理；超限输入在模型调用前返回 `netlist-limit` 并报告实际值与上限；超预算返回 `budget-exceeded` 且无部分可应用候选；大列表不阻塞面板且解析/校验不冻结主交互。

### VER-NETLIST-012 — 生成需求草稿

- Method: 用假 provider 候选分别触发“写入库存物料”与“生成需求草稿”，覆盖 existing/new/ambiguous/缺 fullName 行、buildQuantity、助手越权激活/预留/取消/修改 active 或终态、审批取消/过期与 409 冲突；检查库存与需求存储。
- covers: `REQ-NETLIST-012`
- Pass condition: 两个动作分别审批且互不自动触发；仅 existing 候选绑定物料，new/ambiguous 保留为 unresolved，缺 fullName 被阻止；默认数量等于候选数量×buildQuantity；不激活、不预留、不自动创建物料；越权操作被拒绝；冲突保留草稿；会话删除不影响已创建需求。

## Related ADRs

- [Browser assistant harness](../../adr/0003-browser-assistant-harness.md)
- [Inventory demand reservations](../../adr/0006-inventory-demand-reservations.md)

## Visual Evidence

- 本主题涉及助手候选审核、库存匹配与审批界面；UI 变更 MUST 按 `ui-visual-evidence` 产出浏览器截图或 Playwright 证据。
- 网表候选审核（Storybook canvas，1280×1000，展示候选编辑、库存匹配、合并/拆分与双动作按钮）：![网表候选审核](./assets/netlist-candidates.png)

## References

- `../../../PRD.md`
- `../../prd/in-product-assistant.md`
- `../../../PRODUCT.md`
- `../../../GLOSSARY.md`
- `../../adr/0003-browser-assistant-harness.md`
- `../in-product-assistant/SPEC.md`
- `../in7xq-tuckmark-shared-inventory-and-template-mainline/SPEC.md`
- `../inventory-demand-reservations/SPEC.md`
- `../../adr/0006-inventory-demand-reservations.md`
- `./IMPLEMENTATION.md`
- `./HISTORY.md`
