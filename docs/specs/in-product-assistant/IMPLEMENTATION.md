# Tuckmark 内置助手实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: **browser harness 垂直切片已落地**：`apps/web` 内的 AI SDK transport、IndexedDB store、provider 配置、模板/库存/打印工具、流式会话与审批映射已接入工作台和 `/system`。`server-http` 的旧 server assistant runtime 已移除。
- Lifecycle: active
- Catalog note: 产品范围由 `PRD.md` 与 `docs/prd/in-product-assistant.md` 维护；本文件只记录实现覆盖、验证命令与剩余差距。当前架构决策见 ADR 0003，ADR 0002 已 superseded。

## Implemented Vertical Slice

- `apps/web/src/assistant-browser/`
  - `contracts.ts`：浏览器助手 store 与运行面类型。
  - `store.ts`：原生 IndexedDB；provider 配置、会话、消息、任务、审批、用量、审计；30 天/200 会话与 90 天审计保留；`clearConversations` 保留用量/审计。
  - `provider.ts`：OpenAI-compatible BYOK provider、连接测试与认证/CORS/超时/模型错误分类。
  - `transport.ts`：AI SDK `streamText` + `stepCountIs`/工具调用/墙钟/token 预算 + `toolApproval`；`toUIMessageStream()` 输出。
  - `tools.ts`：模板列表/详情/预览/保存、库存列表/详情/保存/批量导入/调整、需求草稿、网表候选审核、打印机列表/探测、运行时状态、artifact 详情与打印执行；批量导入与网表写入的每行可带入库数量，保存物料后按该数量写入入库调整，未带数量的行只写物料元数据；入库重试按审批/行标记跳过已应用行，网表数量变更只补差额，导入行标记随来源/物料/数量变化；需求草稿更新只提交显式字段且只允许 draft，网表 create-demand 始终新建草稿；写工具只通过现有 runtime store，不注册 shell/文件/归档工具。
  - `client.ts`：`Chat` + 浏览器 transport + IndexedDB 持久化；`sendAutomaticallyWhen` 让审批响应自动回到模型并执行工具；模板审批在确认前生成 preview artifact；会话、流式快照、审批、停止、用量、任务与审计。
  - `lazy-client.ts`：首次打开助手时才动态 import AI SDK/client，初始 bundle 不包含助手 runtime。
  - `template-draft.ts`：把候选包转换为 runtime store 接受的 canvas draft。
- `apps/web/src/assistant-panel.tsx`
  - 面板改为消费可订阅的 `AssistantSnapshot`；有 `subscribeSnapshot` 时不再依赖 700ms 轮询。
  - 旧的“AI 需要本地服务”不可用文案改为 IndexedDB/配置修复提示。
- `apps/web/src/workbench-app.tsx`
  - 创建 lazy browser assistant client，提供真实 provider、runtime preview、browser-direct/server print 与 artifact 查询回调；面板关闭/切路由时 client 仍存活。
- `apps/web/src/workbench-system-route.tsx` / `system-assistant-card.tsx`
  - `/system` 使用浏览器本地配置、用量、任务与审计；`browser-static` 不再显示不可用，form 可编辑。
- `packages/assistant`
  - 只保留共享 contracts；`pi-durable`/`pi-ai` harness、provider、storage 与工具实现已删除。
- `packages/server`
  - `/api/assistant/*`、`AssistantService`、assistant 目录与 `ai.json` 读取已删除；loopback/origin 守卫不再挂载 assistant 路由。

## Requirement Coverage

| Requirement | Status | Evidence |
| --- | --- | --- |
| `REQ-ASSISTANT-001` 运行面与降级 | 部分 | `browser-static`、`server-http` 均通过显式 browser client 进入面板；server runtime 已删除；本地 CORS 浏览器 E2E 已过；真实用户 provider 未跑。`/inspector?demo=true&preset=<id>` 与 `?demo=true&preset=<id>`（header 场景选择器）提供 13 个可切换场景，覆盖就绪/生成中/中断/provider 400/状态失败/待审批/无预览/已确认/未配置/用量/网表审核/批量，与 Storybook 共用 `assistant-demo-presets.ts` 注册表。 |
| `REQ-ASSISTANT-002` 配置与密钥 | 部分 | IndexedDB provider store、错误分类、`/system` 表单与浏览器 E2E 已过；模型字段支持上游 `/models` 选项和手动输入；E2E 断言 key 只在 IndexedDB、请求带 Bearer、页面/已加载 bundle 不含 key；有清除配置按钮与单测；baseUrl 变更时保存/测试/读取模型要求重新输入 API Key（`client.test.ts`）。 |
| `REQ-ASSISTANT-003` 会话、流式与恢复 | 部分 | `Chat` + AI SDK 流式、IndexedDB 消息、停止、预算；刷新与多标签 E2E 已过，job 按 tab/page 作用域标记 interrupted。 |
| `REQ-ASSISTANT-004` 上下文与隐私 | 部分 | 沿用现有 context chip 与本地批量解析；浏览器 client 未新增完整草稿外发。 |
| `REQ-ASSISTANT-005` 模板候选与确定性校验 | 部分 | `templates_preview`/`templates_save` 走 parse + preview + runtime store；浏览器 E2E 已确认审批卡在确认前显示 preview、保存后出现在 `/templates`；候选画布单边 ≤4096 且面积 ≤16,000,000，颜色 allowlist 与 SVG 属性转义有单测；未跑真实模型生成候选。 |
| `REQ-ASSISTANT-006` 审批与写入边界 | 部分 | AI SDK `toolApproval` + `sendAutomaticallyWhen`；审批绑定会话、工具、输入摘要、目标存储与预览 artifact（无预览时显式回退），摘要披露模板/需求更新目标；`APPROVAL_TTL_MS` 为 2 小时且过期请求被拒（`client.stream.test.ts` 的“refuses an approval whose window closed”）；store 的 compare-and-set 让重复确认只生效一次，过期与失败回滚不覆盖并发确认，过期 review draft 会被清理（`client.test.ts`/`client-retry.test.ts`）；手动重试带 owner + 30 秒心跳租约（5 分钟陈旧阈值），进行中显示“重试中”且不可重复认领；确认与拒绝都会创建并结算 resumed job；审批持久化在 IndexedDB，刷新后仍可见但只有显式确认才会发送响应，不自动执行。浏览器 E2E 已覆盖模板保存、库存保存与打印审批门禁；`inventory_import_materials` 的逐项裁决、未标行按 add 写入、拒绝外来裁决集合与失败重试幂等有单测；需求草稿更新保留省略字段并拒绝 active/terminal；`inventory_netlist_candidates` 入库重试按差额补齐；`print_execute` 成功委派有单测；真实… |
| `REQ-ASSISTANT-007` 批量数据 | 通过（沿用） | 现有 `assistant-batch.test.ts` 与面板测试通过；解析仍在浏览器本地。 |
| `REQ-ASSISTANT-008` 诊断与引用 | 部分 | 只读工具结果携带 `id`/`artifactId`/`link` 等字段并由消息投影原样保留；`templates_list` 读工具 E2E 已过并渲染引用文本；`printers_probe` 的 10 秒最小间隔已实现（`PROBE_INTERVAL_MS`，超频返回可读错误），但该限频没有单测；真实模型引用措辞未跑。 |
| `REQ-ASSISTANT-009` 工具、注入与浏览器安全 | 部分 | 无 shell/文件/归档工具；key 只在 IndexedDB；未做 CSP/静态包扫描与恶意工具输出 E2E。 |
| `REQ-ASSISTANT-010` 用量、审计与保留 | 部分 | store 测试覆盖用量合并、审计清理与 prune；审批/审计输入摘要改为不可逆 `fnv1a` 指纹，审计摘要只保留工具标题，netlist sentinel 测试确认审计与诊断 bundle 不包含输入内容；`storage-quota` 映射有单测；未跑真实配额耗尽的 UI E2E。 |
| `REQ-ASSISTANT-011` 渲染与可访问性 | 部分 | 面板 Markdown/aria-live；键盘打开/Escape 与 reduced-motion E2E 已过；未做屏幕阅读器人工验证。 |
| `REQ-ASSISTANT-012` 失败、恢复与幂等 | 部分 | 重复 requestId、停止、interrupted job、审批取消与拒绝后的 job 结算；批量导入与网表入库重试幂等（`tools.test.ts`）；未跑刷新后重试 E2E。 |
| `REQ-ASSISTANT-013` 性能与体积 | 部分 | 助手已 lazy-load：`client-*.js` 439.55 kB / gzip 115.72 kB，初始 `workbench-app` 333.21 kB / gzip 102.05 kB；本机面板打开 p50 18.3ms / p95 27.4ms（chunk 已加载）。200 条消息会话的读取 p95 与分页/增量渲染尚未测量与实现，列为缺口。 |

## Verification

Commands run in this worktree:

```sh
cd apps/web && bunx vitest run
# 74 files, 748 tests passed

cd apps/web && bunx vitest run src/assistant-browser/store.test.ts
# 6 tests passed

cd apps/web && bunx vitest run src/assistant-browser/client.test.ts
# 通过；tab-scoped interruption、审批竞态、baseUrl key 复用保护与过期草稿清理

cd apps/web && bunx vitest run src/assistant-browser/client.stream.test.ts
# 通过；SSE text stream + templates_save tool call paused at approval

cd apps/web && bunx vitest run src/assistant-browser/tools.test.ts
# 通过；打印委派、批量导入/网表入库幂等、需求草稿更新与目标披露

cd apps/web && TUCKMARK_E2E_BROWSER_CHANNEL=chrome bunx playwright test -c playwright.config.assistant-browser.ts
# 9 passed, 1 skipped; BYOK/CORS/model options, preview, writes, recovery, read tool, a11y

cd apps/web && bunx tsc --noEmit -p tsconfig.json
# passed (with generated detonger-wasm status stub in this worktree)

bun run --filter @tuckmark/server test
# 9 files, 98 tests passed

bun run --filter @tuckmark/server typecheck
# passed

bun run --filter @tuckmark/assistant typecheck
# passed

cd apps/web && bunx vite build
# passed; client-*.js lazy chunk 439.55 kB / gzip 115.72 kB

cd apps/web && bun run build:storybook
# passed; assistant panel/system stories updated

# panel open (chunk loaded), 7 samples
# p50 18.3ms, p95 27.4ms, max 27.4ms
```

## Remaining Gaps

- 本地 CORS fake provider 的浏览器 E2E 已过；真实用户 BYOK provider 的 opt-in 测试默认跳过，尚未实际运行。
- E2E 需要先构建 `browser-static` dist（`TUCKMARK_WEB_SURFACE=browser-static`），当前 worktree 还需 detonger 子模块或临时 wasm status stub。
- 真实硬件 browser-direct 打印成功路径未跑；`print_execute` 成功委派有单测，浏览器 E2E 只验证审批门禁与无打印机失败。
- Storybook 没有自动 test-runner；build 通过，`ApprovalWithPreview` 的 play 已在 iframe 中手动执行并通过。
- 旧 server assistant 的 `ai.json`、JSONL 会话、审批与审计不迁移；新 harness 不读取它们，用户需重新配置 provider。
- CSP/静态包安全扫描与恶意工具输出 E2E 未做；屏幕阅读器人工验证未做。
- `REQ-ASSISTANT-004`/`007` 要求的“批量文本/CSV 外发前提示”尚无实现：附件解析在本地完成后随消息一起外发，没有独立的发送前确认步骤。
- `REQ-ASSISTANT-013` 的 200 条消息读取 p95 与分页/增量渲染未测量、未实现。
- 刷新恢复只到任务层：`markInterruptedJobs` 会把上一个页面遗留的 running job 标成 interrupted（`/system` 最近任务显示「失败」），但流式过程中不落盘 assistant 消息，所以重开对话只剩用户那条消息，没有「已中断」的转录标记；要补需在流式中持久化草稿消息，或在面板上加基于 job 状态的中断提示。

## Visual Evidence

- Storybook coverage: `assistant-panel.stories.tsx`（BrowserStatic/Unavailable/ApprovalWithPreview）与 `system-assistant-card.stories.tsx`（BrowserStatic）已更新；`bun run build:storybook` 通过。
- 视觉证据目标源：`ui_demo` + `storybook_canvas`
- 本轮截图（`/system` 浏览器本地 AI 配置、Storybook `ApprovalWithPreview` 审批卡）随 PR 讨论提供，不提交本机绝对路径：仓库文档不记录个人路径，也让他人可访问。
- 空白裁剪：无需裁剪；视觉比较：不适用（新增表面，无基线）。

## Rollout Facts

- `browser-static` 现在有真实 AI 代码路径（BYOK）；`server-http` 复用同一 browser harness；`demo` 仍使用脚本化 Mock。
- provider 配置与密钥只在浏览器 IndexedDB；服务端不再保存助手 key。
- 旧 server assistant 数据不会被自动删除或迁移。
- 浏览器整页刷新不能恢复 provider 流；未完成 turn 标记 interrupted，可重试；写工具不自动重放。

## Related Changes

- 当前规范：`./SPEC.md`
- 当前架构：`../../adr/0003-browser-assistant-harness.md`
- 被取代架构：`../../adr/0002-in-product-assistant-harness.md`
- 产品需求：`../../prd/in-product-assistant.md`
- 实现：`apps/web/src/assistant-browser/`、`apps/web/src/assistant-panel.tsx`、`apps/web/src/workbench-app.tsx`、`apps/web/src/workbench-system-route.tsx`

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../adr/0003-browser-assistant-harness.md`
