# 命令面板与统一能力注册表 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: 未开始；需求与设计文档已落盘
- Lifecycle: active
- Catalog note: 命令面板 v1 与三端能力注册表；架构见 ADR 0006

## Implementation Coverage

- Requirement coverage: 尚未实现。计划覆盖 `REQ-PALETTE-001`–`REQ-PALETTE-011`；实现后在此映射到具体模块、命令与测试文件。
- Planned surfaces: `apps/web`（命令面板、AI 交接、`PaletteHandoffState`、共享附件粘贴入口、内联打印确认、共享探测节流、模板表面导入确认预览，以及 `/templates`、`/inventory`、`/system` 的 query/panel 定位支持）、`packages/core`（纯数据 capability manifest、浏览器安全子路径导出与合同测试）、`packages/cli`（仅能力 id 映射与回归验证，不改变既有命令契约）；MCP 与 HTTP agent 表面不在本主题范围，仅保留既有回归验证。
- Verification commands: 待实现后补充定向命令；至少覆盖 `bun run --filter @tuckmark/core test`、`bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/web typecheck`、`bun run --filter @tuckmark/web test:e2e`、`bun run --filter @tuckmark/cli test`，以及 topic-spec 的 `spec_contract_check` 对 `docs/specs/command-palette/SPEC.md` 的检查。
- Rollout facts: 设计提案已通过 owner 评审；尚未开始实现，不改变现有产品行为。

## Coverage / rollout summary

- 当前尚未记录额外 rollout 事实。

## Remaining Gaps

- 待实现：命令面板组件与工作台 header 入口；AI 启动交接协议与 `contextSummary` 映射；`PaletteHandoffState` 内存交接通道；共享附件粘贴入口；内联打印确认及无设备/路径不可用时的禁用原因状态；模板表面导入确认预览（模板表面导入入口从直接保存改为预览后确认）；`/templates?template=&panel=batch`、`/inventory?archived=1`、`/inventory/:id?panel=adjustment|bindings|print`、`/system?panel=settings|data-storage|diagnostics|assistant|archived-templates` 的 query/panel 定位与焦点支持；提取助手工具与命令面板共享的 10 秒探测节流；能力注册表 manifest 与三端适配器覆盖测试。
- 既有缺口（非本主题引入）：助手会话重命名尚未接入 UI/client；能力矩阵已按现状标注，不在本主题补齐。
- 待同步：实现落地后更新 `SPEC.md` 的 Visual Evidence 与本节覆盖映射。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
- `./contracts/capability-matrix.md`
