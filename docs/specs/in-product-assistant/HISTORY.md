# Tuckmark 内置助手主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 新主题，无被替代或被拆分的历史。
- `browser-static` 不运行助手；保留现有 Agent 包与 CLI 路径。
- v1 只启用 `templates.save` 作为业务写操作；画布改写、库存写入与打印留给 v1.1/v1.2。

## Replacements / Background

- 该主题从产品 PRD 与 assistant PRD 中拆出，形成可验收的长期合同。
- 运行时与存储边界由 `docs/adr/0002-in-product-assistant-harness.md` 记录。
- 既有 `tk8wb` spec 只同步“助手可产出模板候选、但仍走确定性校验/预览/审批”的边界；助手本身的会话、工具、审批与保留由本主题拥有。

## Related Changes

- `e3fb9a6` docs(assistant): add PRDs, harness ADR, and sync product docs
- 当前 SPEC 创建：`docs/specs/in-product-assistant/`

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- `../../adr/0002-in-product-assistant-harness.md`
