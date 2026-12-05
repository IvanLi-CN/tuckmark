# Tuckmark 内置助手实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: **browser harness 尚未实现**。`server-http` 的 v1 垂直切片曾随 #96 合并，但已被 ADR 0003 取代；它不满足当前 SPEC 的运行面、BYOK、IndexedDB、库存写入与 browser-direct 打印要求。
- Lifecycle: active
- Catalog note: 产品范围由 `PRD.md` 与 `docs/prd/in-product-assistant.md` 维护；本文件只记录实现覆盖、验证命令与剩余差距。当前架构决策见 ADR 0003，ADR 0002 已 superseded。

## Superseded Baseline

以下实现已存在于 `main`，但不再是当前目标；保留记录用于迁移与清理：

- `packages/assistant`：`pi-durable` 封装、JSONL 会话、server harness、共享 wire 合同。
- `packages/server/src/assistant/*`：`/api/assistant/*` 路由、`ai.json`/env 配置、服务端审批、用量与审计。
- `apps/web/src/assistant-client.ts`、`assistant-panel.tsx`、`system-assistant-card.tsx`：server-http 助手 UI；`browser-static` 显示“AI 需要本地服务”。
- 相关测试、fixtures、`scripts/assistant-perf.ts`、`scripts/assistant-provider-smoke.ts` 与 `playwright.config.assistant.ts`。

这些路径将被 browser harness 替换或移除；旧 `ai.json`、JSONL 会话与审批不会自动迁移，也不会被新 harness 读取。

## Requirement Coverage

| Requirement | Status | Evidence |
| --- | --- | --- |
| `REQ-ASSISTANT-001` 运行面与降级 | pending | 需要 browser harness、`browser-static` BYOK、`server-http` 复用与 demo mock。 |
| `REQ-ASSISTANT-002` 配置与密钥 | pending | 需要 IndexedDB provider 配置、CORS 分类、key 清除与静态包检查。 |
| `REQ-ASSISTANT-003` 会话、流式与恢复 | pending | 需要 AI SDK 流、IndexedDB 持久化、panel/route 继续、reload interrupted、停止与预算。 |
| `REQ-ASSISTANT-004` 上下文与隐私 | pending | 需要上下文 chip、发送内容查看与本地批量解析。 |
| `REQ-ASSISTANT-005` 模板候选与确定性校验 | pending | 需要候选校验、预览、目标存储标注与 runtime store 保存。 |
| `REQ-ASSISTANT-006` 审批与写入边界 | pending | 需要 AI SDK `toolApproval`、四类写工具、审批持久化与打印前置。 |
| `REQ-ASSISTANT-007` 批量数据 | pending | 可复用现有 `assistant-batch.ts` 的本地解析，但需脱离 server client。 |
| `REQ-ASSISTANT-008` 诊断与引用 | pending | 需要浏览器本地/DEVD 双工具适配器与引用字段。 |
| `REQ-ASSISTANT-009` 工具、注入与浏览器安全 | pending | 需要工具白名单、无 `/api/assistant/*`、key/CORS/CSP 检查。 |
| `REQ-ASSISTANT-010` 用量、审计与保留 | pending | 需要 IndexedDB 用量/审计/保留与配额错误。 |
| `REQ-ASSISTANT-011` 渲染与可访问性 | pending | 需要 token 流、节流 `aria-live` 与现有 MarkdownContent。 |
| `REQ-ASSISTANT-012` 失败、恢复与幂等 | pending | 需要 AI SDK 错误分类、interrupted 重试与写工具不重放。 |
| `REQ-ASSISTANT-013` 性能与体积 | pending | 需要面板 lazy-load、chunk gzip 报告与 IndexedDB 读取基线。 |

## Remaining Gaps

- Browser harness 与 AI SDK 依赖尚未加入 `apps/web`。
- IndexedDB provider/config、会话、任务、审批、用量、审计尚未实现。
- 四类写工具（模板、物料、库存调整、打印）尚未接入现有 runtime store。
- `browser-static` 真实 AI 与 browser-direct 打印尚未验证。
- `server-http` 仍保留旧 `/api/assistant/*` 与 `packages/assistant`；需要移除并更新构建/测试。
- 旧 server assistant 数据不迁移；需要在 `/system` 与文档中说明。

## Verification

当前没有可宣告通过的 browser harness 验证。实现完成后必须补充：

```sh
bun --filter @tuckmark/web test
bun run typecheck:web
bun run build:web
# browser-static + server-http + demo 三条端到端路径
# 静态包 key 扫描、IndexedDB 持久化、CORS 分类、审批与打印 mock
```

旧 server harness 的验证命令与结果属于 superseded baseline，不再作为当前需求证据。

## Rollout Facts

- 当前发布面仍可能包含旧 server assistant；在新 harness 完成前不得宣称 browser-static 真实 AI 可用。
- 旧 `ai.json`、JSONL 会话、审批与审计不会被新 harness 读取；不会自动删除用户文件。
- 新 harness 的 provider 配置只存在浏览器 IndexedDB；服务端不再保存助手 key。

## Related Changes

- 当前规范：`./SPEC.md`
- 当前架构：`../../adr/0003-browser-assistant-harness.md`
- 被取代架构：`../../adr/0002-in-product-assistant-harness.md`
- 产品需求：`../../prd/in-product-assistant.md`

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../adr/0003-browser-assistant-harness.md`
