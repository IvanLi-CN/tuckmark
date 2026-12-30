# 网表器件识别主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 新主题，需求合同建立时尚未实现。
- 复用内置助手的 browser harness、BYOK、附件解析、会话存储与审批门禁；通过审批门禁扩展 `inventory_create_demand_draft` 与 `inventory_netlist_candidates` 两个写工具，并同步更新 `in-product-assistant` 的写工具白名单。
- 库存仍由既有 `material` 与 `inventory adjustment` 模型管理；本主题自身不引入新的需求单、库存预占或库存锁定实体，需求草稿、需求与预留模型由 `../inventory-demand-reservations/SPEC.md` 拥有，本主题仅通过既有审批门禁创建或更新 draft 需求草稿。

## Replacements / Background

- 2026-12-27 创建本主题：现有助手已支持通用文本、表格、PDF 文本层与图片附件，但没有网表专用器件识别、结构化候选合同、designator 级证据、审核编辑或库存匹配；库存 v1 只有单一 `currentQuantity` 与 `in`/`out`/`correction` 调整，不支持需求单或库存锁定。
- 本主题定义网表器件识别、只读库存匹配与经审批生成 draft 需求草稿；完整网表连接分析、需求激活/预留/库存锁定、扫描 PDF OCR 与确定性 EDA 格式解析不在范围内。

## Related Changes

- 2026-12-28 与本主题衔接的需求与预留主题建立：`../inventory-demand-reservations/SPEC.md` 定义需求单、需求行与库存预留，并新增 `REQ-NETLIST-012` 的“生成需求草稿”集成动作。

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- `../../adr/0003-browser-assistant-harness.md`
- `../../adr/0006-inventory-demand-reservations.md`
- `../in-product-assistant/SPEC.md`
- `../inventory-demand-reservations/SPEC.md`
- `../in7xq-tuckmark-shared-inventory-and-template-mainline/SPEC.md`
