# 网表器件识别实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: 部分实现（网表文本附件 + 助手审批式需求草稿）
- Lifecycle: active
- Catalog note: 已支持 `.net`/`.enet`/`.cir`/`.sp`/`.spice` 网表附件读取（`.enet` 会提取无源器件关键参数并按值/封装/精度/耐压/功率等合并）与 `inventory_create_demand_draft` 审批工具；尚未实现 `tuckmark.netlist-components.v1` 结构化候选、候选审核界面、designator 级编辑、合并/拆分与完整限额错误合同。

## Implementation Coverage

- Requirement coverage:
  - `REQ-NETLIST-001` 至 `REQ-NETLIST-011`：尚未完整实现。当前只具备网表附件接收（空 MIME 也可，`.enet` 支持 EasyEDA JSON 压缩及无源器件关键参数提取）与单文件 200,000 字符、合计 400,000 字符上限；未实现结构化候选合同、模型抽取契约、候选审核/编辑、实例与候选上限、分页/虚拟化及 `netlist-limit`/`budget-exceeded` 错误码。
  - `REQ-NETLIST-012`：部分覆盖。助手可通过 `inventory_create_demand_draft` 在用户审批后生成需求草稿；按 active 物料 `fullName` 精确匹配，未匹配保留为 unresolved；默认 `buildQuantity = 1`、`baseQuantity = 提取数量`；不激活、不预留、不自动创建物料。尚未实现结构化候选的双动作独立审批、助手更新 draft 与越权请求测试。
- Verification commands:
  - `bun run --filter @tuckmark/web typecheck` → passed
  - `bun run --filter @tuckmark/web test -- src/assistant-browser/attachments.test.ts src/assistant-browser/tools.test.ts` → 27 tests passed
  - `bun run --filter @tuckmark/inventory test` → 9 tests passed
  - `bun run --filter @tuckmark/web build:storybook` → build completed successfully
- Rollout facts:
  - 附件白名单新增 `.net`、`.enet`、`.cir`、`.sp`、`.spice`；`.enet` 解析 EasyEDA `components[].props`，对电阻/电容/电感按值、封装、精度、耐压/功率、温漂/介质等关键参数归一化合并，名称使用斜杠分隔的关键参数（如 `100nF/0402/±10%/50V/X7R`），缺失参数显式标记为“参数未提供”；非无源器件按型号/封装/描述合并；网表附件使用独立字符上限，避免被通用 40k 文本上限提前截断。
  - 助手系统提示引导模型把网表/BOM/器件清单转换为 `inventory_create_demand_draft` 入参；审批卡标题为“生成需求草稿”，仅保存草稿。
  - 需求草稿持久化与预留语义复用 `inventory-demand-reservations` 最小闭环实现。

## Coverage / rollout summary

- 当前最小闭环：网表文本附件 → 助手审批生成需求草稿 → 用户在 `/inventory/demands` 激活/预留/出库。
- 不包含候选审核 UI 与完整网表解析预算合同。

## Remaining Gaps

- `tuckmark.netlist-components.v1` 结构化候选合同、证据/部分覆盖与候选审核界面。
- designator 级实例编辑、合并/拆分、候选分页/虚拟化与 2,000 实例/1,000 候选上限。
- “写入库存物料”与“生成需求草稿”两个独立审批动作及助手更新 draft 边界。
- 完整模型调用次数、预算超限、超限错误分类与隐私/审计测试。

## Related Changes

- `apps/web/src/assistant-browser/attachments.ts`、`apps/web/src/assistant-browser/attachments.test.ts`
- `apps/web/src/assistant-browser/tools.ts`、`apps/web/src/assistant-browser/tools.test.ts`、`apps/web/src/assistant-browser/client.ts`、`apps/web/src/assistant-browser/transport.ts`
- `docs/specs/inventory-demand-reservations/IMPLEMENTATION.md`

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../inventory-demand-reservations/SPEC.md`
