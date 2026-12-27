# 库存需求与预留实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: 未开始
- Lifecycle: active
- Catalog note: 需求合同已建立；当前库存只有 `currentQuantity` 与 `in`/`out`/`correction` 调整，尚无需求单、预留字段、预留感知调整或需求 UI。

## Implementation Coverage

- Requirement coverage: 全部 `REQ-DEMAND-001` 至 `REQ-DEMAND-011` 尚未实现。
- Verification commands: 尚未执行；实现落地后需覆盖 `@tuckmark/inventory` 领域不变量、Web/DEVD 双运行时存储、归档导入/导出、助手需求草稿工具、`/inventory` UI 与并发修订测试。
- Rollout facts: 无；当前不改变既有库存调整、备份或打印行为。

## Coverage / rollout summary

- 当前尚未记录额外 rollout 事实。

## Remaining Gaps

- 全部需求待实现；实现前不得在库存调整中引入无约束的预留，也不得把网表候选直接视为需求或库存。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../adr/0006-inventory-demand-reservations.md`
