# 网表器件识别实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: 未开始
- Lifecycle: active
- Catalog note: 新需求合同；当前仓库只有通用助手附件与既有库存读写能力，尚无网表专用识别、候选合同或审核界面。

## Implementation Coverage

- Requirement coverage: 全部 `REQ-NETLIST-001` 至 `REQ-NETLIST-012` 尚未实现。
- Verification commands: 尚未执行；实现落地后应覆盖 Web 附件解析、助手结构化识别、候选审核、库存匹配、审批写入与需求草稿生成测试，以及 `browser-static`/`server-http` 两条运行时路径。
- Rollout facts: 无；当前不改变既有库存、助手或打印行为。

## Coverage / rollout summary

- 当前尚未记录额外 rollout 事实。

## Remaining Gaps

- 全部需求待实现；实现前不得把网表内容当作库存或需求数据写入。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../inventory-demand-reservations/SPEC.md`
