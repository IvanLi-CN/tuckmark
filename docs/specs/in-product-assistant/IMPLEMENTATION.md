# Tuckmark 内置助手实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: 未开始
- Lifecycle: active
- Catalog note: 产品范围与验收基线已定义，代码尚未落地。

## Implementation Coverage

- Requirement coverage: 全部 `REQ-ASSISTANT-001`–`REQ-ASSISTANT-013` 尚未实现。计划落点：
  - `packages/assistant`: `AssistantHarness` 封装、provider 客户端、每会话存储、工具目录。
  - `packages/server`: `/api/assistant/*`、loopback/origin 守卫、上下文装配、业务工具适配器。
  - `apps/web`: 助手面板、上下文 chip、审批卡、`/system` 配置/用量/审计。
  - `docs/adr/0002-in-product-assistant-harness.md`: 运行时与存储边界。
- Verification commands: 计划使用 `bun --filter @tuckmark/assistant test`、`bun --filter @tuckmark/server test`、`bun --filter @tuckmark/web test`、`bun run typecheck`、`bun run build:host-tools` 与 `bun run check`。当前未运行，因为实现尚未开始。
- Rollout facts: v1 只在 `server-http` 发布；`browser-static` 显示不可用；`demo` 使用 Mock。

## Coverage / rollout summary

- 当前没有已落地的助手实现或 rollout。
- 已有文档：`PRD.md`、`docs/prd/in-product-assistant.md`、`docs/research/in-product-ai-capability.md`、`docs/research/in-product-ai-requirements.md`、ADR 0002。

## Remaining Gaps

- 全部 `REQ-ASSISTANT-001`–`REQ-ASSISTANT-013` 待实现。
- 待补：provider 配置与连接测试、会话/任务存储、工具适配器、审批、批量数据、诊断、用量/审计、降级、性能与体积基线。

## Related Changes

- `e3fb9a6` docs(assistant): add PRDs, harness ADR, and sync product docs
- 当前 SPEC 创建：`docs/specs/in-product-assistant/`

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../../PRD.md`
- `../../research/in-product-ai-requirements.md`
- `../../research/in-product-ai-capability.md`
