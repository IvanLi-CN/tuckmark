# 库存需求与预留

> 本文件是库存需求单与库存预留的长期需求合同。当前实现状态见 `./IMPLEMENTATION.md`，主题历史见 `./HISTORY.md`。本主题复用现有库存、runtime store、DEVD 数据目录与内置助手审批边界，不引入第二套库存或第二套持久化。

## Context and Scope

- Context: Tuckmark 的库存 v1 只有每个物料的单一 `currentQuantity` 与追加式 `in`/`out`/`correction` 调整，无法表达一次生产或项目的器件需求，也无法在库存被其他操作占用前保护某份需求。网表识别可以产出器件候选和需求数量，但没有需求单对象承接，也没有“在库、预留、可用、缺料”的区分。
- In scope: 第一类 `demand`（需求单）与 `demand line`（需求行）；`buildQuantity` 与需求数量推导；`unresolved` 需求行；`stock reservation`（库存预留）与 `available quantity`（可用量）；预留感知的 `in`/`out`/`correction`；激活、部分预留与缺料；`draft`/`active`/`completed`/`cancelled` 生命周期；手动创建需求；助手从网表候选生成需求草稿；`/inventory` 工作区 UI；`browser-static` 与 `server-http` 双运行时；备份、导出与归档；并发修订、隐私与审计。
- Out of scope: 仓库、库位、批次或序列号维度；需求优先级与排队；采购单、供应商与自动下单；多级 BOM 与替代料推荐；自动创建物料；预留自动过期；硬锁定/直接扣减模型；不挂需求的临时库存锁定；CLI/MCP 需求命令（后续扩展）；跨运行时同步；删除已完成或已取消需求的历史；完整网表连接分析。

## Terms and Interfaces

- `demand`: 一次生产或项目的有名需求集合；字段包含稳定 `id`、名称、可选来源（网表文件或助手会话）、正整数 `buildQuantity`（默认 1）、状态与时间戳。
- `demand line`: 需求单中的一行；包含稳定 `id`、`demandId`、可空的 `materialId`、`unresolved` 快照字段（`fullName`、`packageName`、`description`、`deviceDetails`）、每 build 基础数量 `baseQuantity`、`quantityOverridden`、正整数 `requiredQuantity`、`fulfilledQuantity`、`activeReservedQuantity`、`releasedQuantity`、最近一次预留变化的时间与操作者以及时间戳。
- `unresolved demand line`: `materialId` 为空的需求行；保留器件名称、封装与说明，不能持有库存预留，后续可绑定到已创建或已存在的物料。
- `build quantity`: 需求单覆盖的生产次数或板数；网表生成的需求行默认 `requiredQuantity = 网表候选数量 × buildQuantity`。
- `required quantity`: 需求行要求的总数量；与入库数量、当前库存和可用量分开。
- `fulfilled quantity`: 已通过关联需求行的出库调整消耗的数量；不可超过 `requiredQuantity`。
- `released quantity`: 累计已释放的预留数量；仅作历史统计，不参与 `shortage` 计算，也不受当前 `requiredQuantity` 约束。
- `stock reservation`: 需求行对可用库存的有效占用；不改变物理库存，不生成库存调整，随关联出库消耗或随释放归零。
- `available quantity`: 某物料的 `currentQuantity` 减去其全部有效预留之和。
- `shortage`: 需求行的 `max(0, requiredQuantity - fulfilledQuantity - activeReservedQuantity)`；仅用于展示与校验，不改变库存。
- 状态: `draft` 可编辑，且行上 `fulfilledQuantity`、`activeReservedQuantity`、`releasedQuantity` 均为 0；`active` 可预留与出库、按规则编辑；`completed` 与 `cancelled` 为终态且只读。
- Interface: 既有 runtime store 与 DEVD 数据目录边界扩展需求/预留集合；`/inventory` 保持物料工作区并增加 `/inventory/demands` 与 `/inventory/demands/:id`；助手通过审批门禁工具创建或更新需求草稿；库存调整增加可选需求行关联；不存在第二套库存或独立预留账本存储。

## Requirements

### REQ-DEMAND-001 — 需求单、需求行与生命周期

- 需求单 MUST 是库存运行时的第一类记录，包含稳定 `id`、非空名称、可选来源、正整数 `buildQuantity`（默认 1）、`draft`/`active`/`completed`/`cancelled` 状态与时间戳；需求单名称不要求唯一。
- 需求行 MUST 属于一个需求单并包含稳定 `id`、可空 `materialId`、`unresolved` 快照字段、正整数 `baseQuantity`、`quantityOverridden` 布尔标记、正整数 `requiredQuantity`、非负整数 `fulfilledQuantity`、`activeReservedQuantity` 与 `releasedQuantity`；所有数量均为整数。
- 需求行不变量 MUST 始终成立：`0 <= fulfilledQuantity <= requiredQuantity`、`0 <= activeReservedQuantity <= requiredQuantity - fulfilledQuantity`、`releasedQuantity >= 0`；任何写入不得产生负数量或违反这些不变量。
- `draft` 可任意增删改需求行并删除；`active` 只能取消或按 `REQ-DEMAND-002` 编辑；`completed`/`cancelled` 为终态，MUST 不可编辑、不可删除、不可隐藏，并保留为历史。
- 激活需求单前 MUST 至少有一条需求行；`unresolved` 行允许存在并可随需求单激活，但 MUST NOT 持有预留；绑定物料的行 MUST 只能绑定当前 active 物料，且同一需求单内同一 `materialId` MUST 至多绑定一条需求行。
- 预留 MUST 归属于某个需求行；MUST NOT 提供不挂需求的临时库存锁定；本主题不引入自动过期或后台释放任务。

### REQ-DEMAND-002 — build 倍数、数量推导与编辑规则

- 每个需求行 MUST 保存每 build 基础数量 `baseQuantity` 与 `quantityOverridden` 标记；未覆盖行默认 `requiredQuantity = baseQuantity × buildQuantity`（网表生成行 `baseQuantity = 网表候选数量`），手动行以用户输入的每 build 数量作为 `baseQuantity`；用户 MUST 能逐行覆盖 `requiredQuantity` 并记录 `quantityOverridden = true`，也 MUST 能清除覆盖并恢复按公式重算。
- 编辑需求单或需求行时，未提供的 `source`、`packageName`、`description`、`deviceDetails` MUST 保留既有值；显式 `null` 或空字符串 MUST 清除来源，显式空字符串 MUST 清除行元数据字段。
- 修改 `buildQuantity` MUST 只重算未被逐行覆盖的需求行；增加 `requiredQuantity` MUST NOT 自动增加预留；减少导致有效预留超过新上限时 MUST 在确认后释放超出部分；若重算结果低于 `fulfilledQuantity`，MUST 拒绝该修改并说明需先处理已消耗行。
- `draft` 可任意编辑、增删行与删除；`active` 可新增行并调整未完成行的 `requiredQuantity`；减少 `requiredQuantity` MUST NOT 低于 `fulfilledQuantity`，减少前 MUST 释放超出部分的预留并确认。
- `active` 需求行只有在 `fulfilledQuantity = 0` 时 MAY 改绑物料，且 MUST 先释放该行全部有效预留；已有消耗的行 MUST NOT 改绑物料，需要改绑时只能新增需求行或拆分行。
- 需求单全部行满足（不存在 `unresolved` 行且所有已绑定行的 `fulfilledQuantity = requiredQuantity`）时 MUST 自动进入 `completed` 并释放剩余预留；存在 `unresolved` 行时 MUST NOT 自动完成，只能由用户显式完成（确认未满足行按放弃处理）或取消。
- 完成或取消 MUST 释放剩余有效预留并将释放数量计入 `releasedQuantity`；显式完成或取消放弃的未满足数量 MUST NOT 计入 `fulfilledQuantity` 或 `releasedQuantity`；取消 MUST NOT 回滚已经发生的出库；`completed`/`cancelled` 之后不得再变更预留或消耗。
- 手动创建需求单时 MUST 允许添加已绑定物料行，也 MUST 允许添加带非空名称与正整数的 `unresolved` 文本行；`unresolved` 行预留恒为 0，不影响其它行。

### REQ-DEMAND-003 — 激活、自动预留与手动调整

- 激活 `draft` 需求单时 MUST 对每个已绑定物料行按当前 `available quantity` 自动预留，最多预留到 `requiredQuantity - fulfilledQuantity`；允许部分预留，未满足部分以 `shortage` 展示；MUST NOT 引入需求优先级或排队。
- 激活后用户 MUST 能逐行增加、减少或释放有效预留：增加 MUST 不超过 `requiredQuantity - fulfilledQuantity` 且不超过当前可用量；减少或释放 MUST 不超过当前 `activeReservedQuantity`。
- `active` 需求单中新增行、把 `unresolved` 行绑定到物料或提高 `requiredQuantity` MUST NOT 自动增加预留；这些变化后仍由用户显式增加预留。
- 预留增加、减少、释放与需求激活 MUST 为原子运行时变更；任何时刻所有需求行对同一物料的有效预留之和 MUST 不超过该物料 `currentQuantity`，`available quantity` MUST 不得为负。
- 预留变化 MUST 使用现有运行时修订语义：`server-http` 携带 `expectedRevision` 并在陈旧时返回 409；`browser-static` 通过跨标签页协调串行写入；冲突 MUST NOT 产生部分预留。

### REQ-DEMAND-004 — 可用量、缺料与预留不变量

- `currentQuantity` MUST 继续表示物理在库数量；`available quantity` MUST 按 `currentQuantity - 所有有效预留之和` 派生；`shortage` MUST 按 `max(0, requiredQuantity - fulfilledQuantity - activeReservedQuantity)` 派生；不得在物料记录另存 `reserved`/`available` 冗余字段，需求行的 `activeReservedQuantity` 是预留的唯一来源。
- 创建、增加或释放预留 MUST NOT 修改 `currentQuantity`，MUST NOT 生成库存调整；`in` 调整 MUST 增加 `currentQuantity` 与可用量，但 MUST NOT 自动补充预留或自动消除缺料。
- 物料列表与详情、需求列表与详情 MUST 显示在库、有效预留、可用量与缺料，且刷新或从归档恢复后派生值 MUST 与需求行记录一致。
- 物料归档、归档导入/替换与运行时重载 MUST 重新校验可用量与预留不变量，发现负可用量或超额预留 MUST 拒绝导入或写入并报告具体物料与需求行。

### REQ-DEMAND-005 — 预留与库存调整的交互

- 无需求行关联的 `out` 调整 MUST 只能使用 `available quantity`；当数量大于可用量时 MUST 拒绝并给出可读错误，不得消耗已被预留的库存。
- 关联需求行的 `out` 调整 MUST 只能引用 active 需求单中已绑定该物料的需求行；数量 MUST 不超过该行 `activeReservedQuantity` 且不得使 `fulfilledQuantity` 超过 `requiredQuantity`；执行时 MUST 同时扣减 `currentQuantity` 与 `activeReservedQuantity` 并增加 `fulfilledQuantity`。
- 关联出库数量需要超过当前预留时，用户 MUST 先显式增加该行预留；若需求上限不足，MUST 先调高 `requiredQuantity` 再增加预留；MUST NOT 自动从可用量补足或允许超额消耗。
- `correction` 调整的目标数量 MUST 不低于该物料全部有效预留之和；低于时 MUST 拒绝并提示先释放预留；合法 `correction` 只改变 `currentQuantity`，不得自动释放或改写预留。
- 所有现有库存调整路径（Web、助手工具、CLI 与 Agent 导入）MUST 执行同一预留不变量；MUST NOT 存在绕过需求预留检查的写入入口。

### REQ-DEMAND-006 — 预留记录与历史

- 每个需求行 MUST 保存当前有效预留、已消耗与已释放数量；每次消耗 MUST 通过关联需求行的 `out` 调整留痕，调整记录 MUST 保存可选的 `demandId` 与 `demandLineId`，二者 MUST 同时存在或同时为空；创建时必须引用同一 active 需求单的已绑定需求行且该行 `materialId` 与调整 `materialId` 一致，持久化与归档校验只要求引用存在且一致（需求单可已终态）；无关联的既有调整保持兼容。
- 非 `out` 调整 MUST NOT 携带 `demandId`/`demandLineId`，所有运行时输入边界 MUST 拒绝而不是静默忽略。
- 需求行 MUST 保存最近一次预留变化的时间与操作者；每次消耗 MUST 由关联 `out` 调整记录时间与操作者；需求行 MUST 能追溯关联出库调整及其时间；v1 MUST NOT 建立独立 reservation event 账本或第二套消耗历史。
- 已完成或已取消需求单的需求行、预留与消耗记录 MUST 保留为只读历史；归档导入/替换与备份 MUST 保留这些记录及其关联。

### REQ-DEMAND-007 — 网表候选与助手边界

- 网表候选审核 MUST 提供两个独立动作：“写入库存物料”（既有 metadata-only 审批导入）与“生成需求草稿”；两个动作 MUST 分别审批，MUST NOT 因识别、写入库存或生成需求而自动执行另一个动作。
- “生成需求草稿” MUST 把已精确匹配 `fullName` 的候选绑定为需求行，把未精确匹配（`new` 或 `ambiguous`）的候选保留为 `unresolved` 行；候选 MUST 具有非空 `fullName` 才能生成需求行，缺少时 MUST 先补全或跳过；默认 `buildQuantity = 1`、`baseQuantity = 候选数量`、`requiredQuantity = 候选数量 × buildQuantity`；用户 MUST 能选择候选行并编辑名称、来源与数量。
- 助手 MAY 通过审批门禁工具创建或更新 `draft` 状态需求单；助手 MUST NOT 修改 `active` 或终态需求，MUST NOT 激活、预留、消耗、取消或删除需求，MUST NOT 自动从需求草稿创建物料；激活、预留、出库、完成与取消 MUST 只能由用户在 `/inventory` 显式操作。
- 需求草稿来源 MAY 记录网表文件名或助手会话引用，MUST NOT 把完整网表正文复制进需求记录；会话引用仅作展示，删除助手会话 MUST NOT 删除已审批创建的需求草稿或需求单，也 MUST NOT 使需求不可读或不可操作。
- 网表识别、候选合同与识别限额由 `../netlist-component-recognition/SPEC.md` 拥有；本主题拥有需求与预留语义。

### REQ-DEMAND-008 — UI、路由与物料约束

- `/inventory` MUST 保留物料列表并新增需求标签或区块；需求列表与详情 MUST 使用 `/inventory/demands` 与 `/inventory/demands/:id`，既有物料详情 `/inventory/:id` MUST 保持可用；路由匹配 MUST 优先静态 `demands` 段。
- 需求列表与详情 MUST 展示状态、`buildQuantity`、来源、需求行、物料或 `unresolved` 状态、`requiredQuantity`、`fulfilledQuantity`、`activeReservedQuantity`、`releasedQuantity` 与 `shortage`；并按状态提供创建/编辑草稿、激活、调整/释放预留、关联出库、完成与取消操作。
- 激活预留差额、减少数量或改绑、完成与取消 MUST 展示明确确认与影响范围；`completed`/`cancelled` MUST 不显示编辑或删除操作。
- 物料列表与详情 MUST 显示在库、有效预留与可用量；出库 MUST 可从需求行发起并预填关联需求行，也可从物料调整表单选择关联需求行；表单 MUST 展示并阻止违反预留不变量的输入。
- 被任何 `draft` 或 `active` 需求行引用的物料 MUST NOT 归档或硬删除，必须先移除/改绑该行或完成/取消相关需求单；被任何需求行（含终态）引用的物料 MUST NOT 硬删除；有消耗历史的物料按现有规则只能归档不能硬删除；已归档物料 MUST NOT 绑定新需求行。
- 界面 MUST 遵循工作台既有键盘可达、焦点可见与 `prefers-reduced-motion` 合同；大列表 MUST 分页或虚拟化。

### REQ-DEMAND-009 — 运行时、持久化与备份/导出/归档

- `browser-static` 与 `server-http` MUST 支持同一需求与预留语义；`browser-static` 使用浏览器本地库存存储，`server-http` 使用 DEVD 数据目录；两者 MUST NOT 互相回退、自动迁移或同步。
- 需求单与需求行上的预留数量 MUST 属于各自运行时的 inventory 数据集；DEVD 数据目录 MUST 以 `inventory/demands/<demandId>.json` 保存需求，需求记录 schema 由 `@tuckmark/inventory` 定义并保持旧数据可读，需求行上的预留字段随需求记录保存；既有 `inventory/materials` 与 `inventory/adjustments` 保持兼容。
- 现有 `tuckmark.runtime-export-archive.v1` 导出、runtime ZIP 备份/恢复、`tuckmark.data-archive.v1` 兼容导入以及归档 merge/replace MUST 包含需求、需求行、预留字段与关联出库调整；归档校验 MUST 拒绝重复 id、无效物料或需求行引用、`draft`/`active` 行绑定已归档物料、关联出库与需求行不一致、超额预留或负可用量；merge/replace MUST 保持整批原子性。
- 缺少需求数据的旧归档 MUST 按空需求集合导入；包含需求的新归档 MUST 在导出/导入后保留需求、预留、消耗与释放记录；manifest/计数 MUST 反映需求记录数量。
- 所有需求与预留写入 MUST 按各自运行时语义原子提交；`server-http` 携带修订号并在冲突时返回 409，`browser-static` 通过跨标签页协调串行化；MUST NOT 产生部分写入。

### REQ-DEMAND-010 — 失败、并发与幂等

- 失败 MUST 使用可读分类错误：可用量不足、预留受保护、纠正低于预留、非法状态转换、未匹配行不可预留、重复物料绑定、已归档物料、修订冲突、审批过期与存储配额；失败 MUST 保持业务数据零写入。
- 并发激活、预留调整、出库与纠正 MUST 串行化并重新校验不变量；冲突 MUST 返回 409 并保留用户输入与重试入口，MUST NOT 用最后一次写入静默覆盖。
- 助手需求草稿工具的审批 MUST 单次使用、至少 2 小时过期，取消或过期 MUST 零写入；重复确认与重试 MUST NOT 重复创建需求、需求行或消耗；写操作 MUST NOT 自动重放。
- 需求单不存在自动过期、自动释放或后台定时任务；除全部满足自动完成、用户显式完成与取消外，预留 MUST NOT 因时间或无关操作改变。

### REQ-DEMAND-011 — 隐私、审计与诊断

- 需求名称、来源文件名、物料绑定、数量、预留与消耗属于业务内容；日志、诊断事件、诊断包、诊断导出与错误响应 MUST NOT 包含这些业务内容，只 MAY 记录操作类型、目标存储、修订号、计数与结果状态等元数据。
- 助手审计 MUST 记录需求草稿工具名、输入元数据摘要（仅操作类型、目标存储、修订号、需求/行计数与结果状态）、结果与时间，MUST NOT 记录需求名称、来源、物料绑定、数量值、需求行明细、网表内容或密钥。
- 删除助手会话 MUST 只移除会话与候选，不删除已审批创建的需求；删除 `draft` 需求单 MUST 移除其需求行，`completed`/`cancelled` 历史 MUST 保留；MUST NOT 引入遥测、自动上传或跨运行时同步。

## Verification

### VER-DEMAND-001 — 需求单、需求行与生命周期

- Method: 在浏览器本地与 DEVD 夹具中创建、编辑、删除 draft，激活，完成与取消；尝试重复绑定同一物料、修改/删除终态需求与删除历史；检查预留是否自动过期。
- covers: `REQ-DEMAND-001`
- Pass condition: 需求单与需求行字段、状态和不变量正确；同一需求单同一物料重复绑定被拒绝；draft 可删除、active 只能取消；completed/cancelled 只读且保留历史；无自动过期；非法状态转换被拒绝。

### VER-DEMAND-002 — build 倍数、数量推导与编辑规则

- Method: 用 buildQuantity 1 与多倍夹具、逐行覆盖、更新时省略/显式清空需求行元数据与来源、激活后改数量/改绑、已有消耗行改绑、含 unresolved 行完成与显式完成场景验证。
- covers: `REQ-DEMAND-002`
- Pass condition: 每行保存 `baseQuantity` 与 `quantityOverridden`；默认数量等于 baseQuantity×buildQuantity；覆盖行不被重算；提高数量不自动加预留；减少导致超额预留时确认后释放超出部分且不低于已消耗；改绑仅限未消耗且先释放预留；更新省略元数据保留既有值且显式空值可清除；全部满足自动完成；含 unresolved 不自动完成；显式完成/取消释放剩余预留且不回滚已消耗。

### VER-DEMAND-003 — 激活、自动预留与手动调整

- Method: 用充足、部分、零可用库存夹具激活需求，逐行增减/释放预留，测试 active 中新增行/绑定 unresolved/提高数量，并模拟并发激活与写入。
- covers: `REQ-DEMAND-003`
- Pass condition: 激活按可用量自动预留至需求上限；部分预留与缺料可见；active 中新增/绑定/提高数量不自动加预留；手动调整不超需求与可用量；无优先级队列；并发下有效预留之和不超过 currentQuantity 且 available 不为负。

### VER-DEMAND-004 — 可用量、缺料与预留不变量

- Method: 创建多需求预留后执行 in、重新加载、归档导入/替换与非法超额归档；核对 currentQuantity、预留与派生值。
- covers: `REQ-DEMAND-004`
- Pass condition: available 与 shortage 公式正确；预留不改变 currentQuantity 且不生成调整；in 增加可用量但不自动补预留；重载与归档后派生值一致；非法超额归档被拒绝并定位到物料与需求行。

### VER-DEMAND-005 — 预留与库存调整的交互

- Method: 对无关联 out、关联需求行 out、超额 out、低于预留的 correction、合法 correction、in 与非 out 关联拒绝逐一测试，并覆盖 Web/助手/CLI/Agent 导入路径。
- covers: `REQ-DEMAND-005`
- Pass condition: 无关联 out 只能用可用量；关联 out 只消耗该行预留并同步更新 currentQuantity/fulfilled；超额或超预留被拒绝；correction 低于有效预留被拒绝；in 不自动补预留；非 out 调整携带需求关联被拒绝且零写入；所有路径执行同一不变量。

### VER-DEMAND-006 — 预留记录与历史

- Method: 执行预留增减、释放、关联出库与完成/取消，检查需求行字段、最近一次预留变化的时间/操作者、关联 out 调整的时间/操作者与 demandId/demandLineId 配对；检查无独立 reservation 账本。
- covers: `REQ-DEMAND-006`
- Pass condition: 每行保留有效预留、已消耗、已释放数量；需求行保存最近预留变化的时间与操作者；关联 out 的 demandId/demandLineId 成对且引用一致并可追溯，需求单进入终态后历史关联仍有效；历史在完成/取消、备份与归档后保留；无第二套账本。

### VER-DEMAND-007 — 网表候选与助手边界

- Method: 从网表候选审核界面分别触发“写入库存物料”与“生成需求草稿”，测试 existing/new/ambiguous/缺 fullName 行、buildQuantity、助手审批工具与越权激活/预留/消耗/取消/修改 active 请求。
- covers: `REQ-DEMAND-007`
- Pass condition: 两个动作分别审批且互不自动触发；仅 existing 候选绑定物料，new/ambiguous 保留为 unresolved，缺 fullName 被阻止；需求草稿正确保留 unresolved 行；助手只能创建/更新 draft，越权操作被拒绝；不自动创建物料；会话删除不影响已创建需求。

### VER-DEMAND-008 — UI、路由与物料约束

- Method: 用 Storybook/Playwright 检查 `/inventory` 需求标签、`/inventory/demands`、`/inventory/demands/:id`、物料详情在库/预留/可用列、从需求行与调整表单出库、确认弹窗与键盘操作；测试 draft/active/终态引用下的归档/删除约束。
- covers: `REQ-DEMAND-008`
- Pass condition: 路由与列表/详情展示完整字段与操作；非法输入被阻止；被 draft/active 需求行引用的物料不能归档或硬删除；被任何需求行引用的物料不能硬删除；已归档物料不能绑定新行；键盘与减少动效符合工作台合同。

### VER-DEMAND-009 — 运行时、持久化与备份/导出/归档

- Method: 在 browser-static 与 server-http 创建需求、预留与消耗，执行 `tuckmark.runtime-export-archive.v1` 导出、runtime ZIP 备份/恢复、`tuckmark.data-archive.v1` 兼容导入、归档 merge/replace、旧归档导入、损坏引用与并发修订冲突测试。
- covers: `REQ-DEMAND-009`
- Pass condition: 两种运行时数据各自持久化且不互相回退；DEVD 写入 `inventory/demands/<id>.json`；导出/备份/归档保留需求与关联；无效引用/重复 id/超额预留/负可用量/不一致 demand 关联被拒绝；旧归档空需求导入；冲突返回 409 且无部分写入。

### VER-DEMAND-010 — 失败、并发与幂等

- Method: 模拟各类错误、并发激活/预留/出库/纠正、重复审批确认与重试、审批过期与存储配额；检查状态与错误分类。
- covers: `REQ-DEMAND-010`
- Pass condition: 每类失败返回可读分类错误且零写入；并发冲突 409 并保留输入；重复确认/重试不重复创建需求、行或消耗；写操作不自动重放；无后台自动释放。

### VER-DEMAND-011 — 隐私、审计与诊断

- Method: 用 sentinel 需求名称、来源、物料与数量完成创建、预留、出库与取消；检查日志、审计、诊断包、错误响应与会话删除。
- covers: `REQ-DEMAND-011`
- Pass condition: 日志/诊断/诊断导出/错误不含业务内容，只含允许元数据；助手审计记录工具、计数与修订信息但不含需求名称、物料、数量值、行明细或密钥；删除会话不删除已创建需求；无遥测或跨运行时同步。

## Related ADRs

- [Browser assistant harness](../../adr/0003-browser-assistant-harness.md)
- [Inventory demand reservations](../../adr/0006-inventory-demand-reservations.md)

## Visual Evidence

- 本主题涉及 `/inventory` 需求列表/详情、预留调整、关联出库与确认界面；UI 变更 MUST 按 `ui-visual-evidence` 产出浏览器截图或 Playwright 证据。
- 需求单列表（Storybook canvas，1280×900）：![需求单列表](./assets/demand-list.png)
- 需求草稿详情（Storybook canvas，1280×900）：![需求草稿详情](./assets/demand-draft-detail.png)
- 需求执行详情（Storybook canvas，1280×900，play 验证数量输入与关联出库按钮）：![需求执行详情](./assets/demand-active-detail.png)
- 活跃需求编辑（Storybook canvas，1280×1000，play 验证编辑入口、覆盖数量与保存修改）：![活跃需求编辑](./assets/demand-active-edit.png)

## References

- `../../../PRD.md`
- `../../../PRODUCT.md`
- `../../../GLOSSARY.md`
- `../../adr/0003-browser-assistant-harness.md`
- `../../adr/0006-inventory-demand-reservations.md`
- `../netlist-component-recognition/SPEC.md`
- `../in-product-assistant/SPEC.md`
- `../in7xq-tuckmark-shared-inventory-and-template-mainline/SPEC.md`
- `./IMPLEMENTATION.md`
- `./HISTORY.md`
