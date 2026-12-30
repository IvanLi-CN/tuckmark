# 网表器件识别实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: 结构化候选审核与双动作审批已实现（部分覆盖）
- Lifecycle: active
- Catalog note: 已支持文本网表（`.net`/`.enet`/`.cir`/`.sp`/`.spice`/`.xml`/`.json`/`.txt`）、CSV/TSV、XLSX/XLSM、文本层 PDF 与图片附件；实现 `tuckmark.netlist-components.v1` 候选合同、`inventory_netlist_candidates` 结构化候选工具、候选审核卡（编辑/合并/拆分/跳过/分页/部分覆盖确认）、独立“生成需求草稿”与“写入库存物料”动作、只读库存匹配与参数化歧义提示、外发提示；合并/拆分使用唯一 rowId，409 失败保留候选与编辑可重试；写入物料复用逐行保存/调整路径并报告已写入项，需求草稿始终新建且不按名称/来源覆盖既有草稿，coverage 缺填自动补齐；恶意 HTML/脚本/iframe 候选按惰性文本渲染。

## Implementation Coverage

- Requirement coverage:
  - `REQ-NETLIST-001`：部分覆盖。已接受文本网表（含 `.xml`/`.json`/`.txt`）、CSV/TSV、XLSX/XLSM、文本层 PDF 与图片；空 MIME 文本可读；旧表格/未知二进制给出可操作拒绝提示；网表文本使用 200,000 单文件/400,000 合计上限，普通文本保留 120,000 合计上限并按附件类型选择总限额，超限错误归类为 `netlist-limit` 并报告实际值与上限；`.enet` 在格式化阶段按器件/候选/字符预算提前中止；表格截断时在 `unprocessed` 列出未处理工作表与行区间；PDF 超过 40 页标记截断并列出未处理页码区间，字符上限或单页超时中止时列出当前页尾部与未处理页码，PDF 文本带 `## 第 N 页` 页码标记，附件芯片显示“部分覆盖”；多文件部分失败时已解析文件继续进入消息，失败文件与部分覆盖提示会随消息告知模型。
  - `REQ-NETLIST-002`：部分覆盖。已实现 `tuckmark.netlist-components.v1` zod schema 与 `validateNetlistCandidatePackage`，候选工具校验实例/候选数量、`coverage` 计数与 `needsAttention`；同一候选内料号、值或封装冲突会标记 `needsAttention`；缺失 `fullName` 进入审核并在应用时阻止（不再由实例值推导），数量不等于位号实例合计会报错；重复 `fullName` 在生成需求草稿与写入物料两个动作下都会被拒绝。模型输出不合法时工具拒绝，不写入业务数据。
  - `REQ-NETLIST-003`：部分覆盖。候选包含 `instances`、`components.designators`、`evidence`（来源/定位/摘录）与 `warnings`；审核卡展开 designator 级实例并允许编辑位号、partName、value、packageName、数量与查看实例证据；表格保留工作表标题，PDF 文本保留页码标记，系统提示要求 locator 保留源文件名/工作表/页码/层次路径；层次路径的结构化解析仍未完全实现。
  - `REQ-NETLIST-004`：部分覆盖。覆盖包含 `format`、`formatConfidence`、实例/候选计数、`declaredCount`、`partial`、`unprocessed`；声明数量不一致、`unprocessed` 非空或 `partial` 缺填时自动补齐并生成警告；部分结果在审核卡要求显式确认；多文件失败提示会要求模型标记部分覆盖。
  - `REQ-NETLIST-005`：部分覆盖。附件与候选输入在浏览器本地解析；提交前显示文件名、字符数/图片与目标 provider/model 的外发提示；只保留单一模型配置，当前模型直接视为支持图片输入与识图，图片作为原生 part 发送；provider 返回图片不兼容时归类为 `invalid-request` 并提示改用文本网表或其它模型；假 provider 覆盖图片发送与拒绝分类；模型步/工具调用/token/5 分钟上限归类为 `budget-exceeded`，保留已生成内容但不留下可应用候选。
  - `REQ-NETLIST-006`：部分覆盖。助手审批卡提供候选审核表：编辑 `fullName`/封装/数量/位号、入库数量、designator 级实例字段与证据、选择应用/跳过/有问题、合并到上一行、拆分、分页、部分覆盖确认；合并会合并说明/细节/证据/关注项并阻止 fullName 或封装冲突，拆分在已填入库数量时阻止；实例编辑在归一化名称一致时同步 `fullName`；表头分别标注审核行数与识别覆盖数；键盘支持 j/k 或方向键切换行、1/2/3 设置决定、Cmd/Ctrl+Enter 与 Shift+Cmd/Ctrl+Enter 提交双动作（`aria-keyshortcuts` 含 Control 与 Meta 变体）；编辑状态按 approval id 持久化到 assistant IndexedDB `reviewDrafts`，确认/取消/过期/删除会话时清理并安全校验存储的 match 形状；合并会为被合并行生成 `skip` verdict，拆分使用同一来源 `itemId` + 唯一 `rowId`，校验阻止缺名称/非法数量/重复位号/未确认部分结果。
  - `REQ-NETLIST-007`：部分覆盖。候选审核只读匹配当前 active 库存：`fullName` 精确匹配为 `existing`，大小写不同/参数化近似为 `ambiguous`，否则 `new`；展示现有库存与封装差异，不写库存、不创建需求/预留。别名配置与更完整的近似匹配规则未实现。
  - `REQ-NETLIST-008`：部分覆盖。“写入库存物料”经审批卡确认后复用既有 `saveInventoryMaterial`/`applyInventoryMaterialAdjustment` 逐行保存与调整路径，不新增直接库存 API；只有用户显式填写入库数量才记录 `in` 调整并带来源备注，并按审批 id 幂等避免重试重复入库；不自动打印。409 失败后保留候选与编辑，审批卡显示失败原因并支持显式重试；批量写入中途失败时明确报告此前已写入项，不盲目重放。
  - `REQ-NETLIST-009`：部分覆盖。模型输出经 schema 校验后进入审核；审批/审计输入摘要改为不可逆指纹，审计摘要只保留工具标题，不写入网表内容或候选名称；候选保存在助手会话/审批存储范围；恶意 HTML/脚本/iframe 渲染为惰性文本且不加载远程资源；诊断 bundle 与审计 sentinel 测试已覆盖。
  - `REQ-NETLIST-010`：部分覆盖。格式不支持、空候选、缺失字段、provider 拒绝图片、审批取消/过期等路径有可读错误；历史候选随审批记录保留。固定演示场景 `netlist-review` 已提供待确认候选审批；真实 provider 错误矩阵仍未跑。
  - `REQ-NETLIST-011`：部分覆盖。候选工具限制 2,000 实例/1,000 候选并返回 `netlist-limit` 错误；文本限额在附件读取与面板汇总阶段按类型执行（网表单文件 200,000/合计 400,000，普通文本合计 120,000）并归类为 `netlist-limit`；候选列表分页（1,000 候选仅渲染 20 行）；模型步/工具调用/token/5 分钟超限返回 `budget-exceeded`；2,000 实例 / 1,000 候选最大包校验已覆盖；PDF 单页 15 秒、整文档 45 秒超时并等待 worker 销毁缓解，但 pdf.js 仍会在返回前物化单页文本流；真实浏览器性能基准仍未覆盖。
  - `REQ-NETLIST-012`：部分覆盖。候选审核卡提供“生成需求草稿”与“写入库存物料”两个独立动作，单次审批只执行所选动作；生成草稿按精确 `fullName` 绑定 existing、其余保留 unresolved，默认 `buildQuantity=1`、`baseQuantity=候选数量`；助手 `inventory_create_demand_draft` 支持 `demandId` 更新 draft；网表审核每次审批新建需求草稿，重试时按审批 idempotencyKey 复用同一草稿，不按名称/来源覆盖既有草稿；不激活、不预留、不自动创建物料。
- Verification commands:
  - `bun run --filter @tuckmark/core typecheck && bun run --filter @tuckmark/core test -- src/netlist-candidates.test.ts` → 10 tests passed
  - `bun run --filter @tuckmark/core test` → 165 tests passed, 1 skipped
  - `bun run --filter @tuckmark/web typecheck` → passed
  - `bunx vitest run src/assistant-browser/attachments.test.ts src/assistant-browser/attachments-pdf.test.ts src/assistant-browser/netlist-approval.test.ts src/assistant-netlist-approval.test.tsx src/components/ui/combobox.test.tsx` → 84 tests passed
  - `bunx vitest run src/assistant-approval-card.test.tsx src/assistant-panel.test.tsx` → 47 tests passed
  - `bun run --filter @tuckmark/web test -- src/assistant-browser/attachments.test.ts src/assistant-browser/tools.test.ts src/assistant-browser/netlist-approval.test.ts src/assistant-approval-card.test.tsx` → 通过
  - `bun run --filter @tuckmark/web test` → 746 tests passed
  - `bun run --filter @tuckmark/web build:storybook` → 构建成功（含 Netlist candidate review 故事）
- Rollout facts:
  - 附件白名单包含 `.net`、`.enet`、`.cir`、`.sp`、`.spice`、`.xml`、`.json`、`.txt`、`.csv`、`.tsv`、`.xlsx`、`.xlsm`、`.pdf`、`.png`、`.jpg`、`.jpeg`、`.webp`、`.gif`；`.enet` 解析 EasyEDA `components[].props`，按值/封装/精度/耐压/功率/温漂/介质等参数归一化合并，名称使用斜杠分隔关键参数。
  - 新工具 `inventory_netlist_candidates` 是写工具，需审批；`client.ts` 在审批前构建 `netlist-candidates` 批次并只读匹配库存；`AssistantNetlistApproval` 渲染候选审核与双动作。
  - 系统提示引导模型优先用结构化候选工具处理网表/BOM/PDF/图片，仅简单文本清单使用 `inventory_create_demand_draft`。
  - 系统设置只保留单一模型配置；当前模型直接视为支持图片输入与识图，不再提供视觉声明开关，图片附件直接作为原生 part 发送。

## Coverage / rollout summary

- 当前最小闭环：网表/表格/PDF/图片附件 → 助手结构化候选包 → 候选审核卡编辑/合并/拆分/确认 → 独立生成需求草稿或写入库存物料。
- 不包含真实 provider 图片矩阵验证。

## Remaining Gaps

- 完整格式检测置信度仍有限。
- 层次路径的完整保留与真实 provider 图片拒绝响应分类。
- 更完整的助手审计/诊断包 sentinel 覆盖。
- 真实浏览器性能基准与大规模候选列表测量。
- PDF 单页文本流由 pdf.js 在返回前整体物化，当前以单页超时销毁 worker 与字符预算裁剪缓解，无法中断单页内部解析。

## Related Changes

- `packages/core/src/netlist-candidates.ts`、`packages/core/src/netlist-candidates.test.ts`、`packages/core/src/web.ts`
- `apps/web/src/assistant-browser/attachments.ts`、`attachments.test.ts`、`attachments-pdf.test.ts`
- `apps/web/src/assistant-browser/tools.ts`、`tools.test.ts`
- `apps/web/src/assistant-browser/netlist-approval.ts`、`netlist-approval.test.ts`
- `apps/web/src/assistant-browser/client.ts`、`client.test.ts`、`client.stream.test.ts`、`client-retry.test.ts`、`netlist-review-storage.ts`
- `apps/web/src/assistant-browser/transport.ts`
- `apps/web/src/assistant-netlist-approval.tsx`、`assistant-netlist-approval.test.tsx`、`assistant-approval-card.tsx`、`assistant-approval-card.test.tsx`
- `apps/web/src/assistant-panel.tsx`、`assistant-panel.stories.tsx`
- `apps/web/src/system-assistant-card.tsx`、`system-assistant-card.test.tsx`
- `packages/assistant/src/contracts.ts`

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../inventory-demand-reservations/SPEC.md`
