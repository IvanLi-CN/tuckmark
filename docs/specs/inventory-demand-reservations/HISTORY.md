# 库存需求与预留主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 新主题，需求合同建立时尚未实现。
- 复用现有库存模型、runtime store、DEVD 数据目录与内置助手审批门禁；不改变 `currentQuantity` 的物理在库语义。
- 既有 `inventory adjustments` 保持兼容；新增需求关联字段为可选字段，旧调整无需迁移。
- 旧 runtime/数据归档缺少需求集合时按空集合导入；新归档保留需求、预留与关联出库记录。

## Replacements / Background

- 2026-12-28 通过设计质询收敛并创建本主题：选择独立需求单与需求行，选择“预留”而非硬锁定/直接扣减或仅提示，保留 `currentQuantity` 为物理库存并用 `available = currentQuantity - 有效预留` 派生可用量。
- 选择单物料总量维度，不引入库位、批次或序列号；选择 `browser-static` 与 `server-http` 双运行时及 `/inventory` 工作区，助手只能经审批创建需求草稿，激活/预留/消耗/取消由用户在 `/inventory` 显式操作。
- 选择不自动过期、不自动补预留、不自动创建物料；需求行仅未消耗时允许改绑物料；历史需求不可删除；需求与预留随现有导出、备份与归档流转。
- 需求与硬锁定/直接扣减模型的取舍见 `../../adr/0006-inventory-demand-reservations.md`。

## Related Changes

- 本主题与 `../netlist-component-recognition/SPEC.md` 衔接：网表候选审核提供独立的“写入库存物料”与“生成需求草稿”动作。

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- `../../adr/0006-inventory-demand-reservations.md`
- `../netlist-component-recognition/SPEC.md`
- `../in-product-assistant/SPEC.md`
- `../in7xq-tuckmark-shared-inventory-and-template-mainline/SPEC.md`
