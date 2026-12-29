# 库存需求与预留实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: 核心闭环与活跃需求编辑已实现（部分覆盖）
- Lifecycle: active
- Catalog note: 已实现需求单/需求行领域模型、草稿与活跃需求编辑（数量覆盖/清除、build 差额确认、改绑未消耗行）、激活自动预留、可用量与缺料、预留感知出库/纠正、关联需求行出库与自动完成、确认弹窗、物料调整表单关联需求行、需求行最近预留变化元数据、列表/需求行分页、`/inventory/demands` 列表/草稿/执行 UI、`browser-static` 与 `server-http` DEVD 持久化、数据目录 manifest 计数、`tuckmark.runtime-export-archive.v1`/`tuckmark.data-archive.v1`/旧归档兼容、DEVD 归档/备份/导入需求集合、并发写入串行化；需求更新保留未提供元数据并支持显式空值清除，DEVD 输入边界拒绝非出库需求关联。CLI/MCP 需求命令按 SPEC 明确保持 out of scope。

## Implementation Coverage

- Requirement coverage:
  - `REQ-DEMAND-001`：部分覆盖。已实现需求单/需求行 schema、`draft`/`active`/`completed`/`cancelled` 生命周期、draft 编辑/删除、active 激活与编辑、终态只读；活跃需求不能移除已有行。
  - `REQ-DEMAND-002`：部分覆盖。已实现 `baseQuantity × buildQuantity` 默认推导、逐行 `requiredQuantity` 覆盖/清除、草稿与活跃需求增改行、未消耗行改绑、`buildQuantity`/数量减少时确认释放超出预留、已消耗行禁止改绑、更新需求行保留未提供的 `packageName`/`description`/`deviceDetails` 并允许显式空字符串清除、来源未提供保留且显式 `null` 清除、全部满足自动完成、显式完成/取消释放预留；浏览器端完整键盘/减少动效验收仍未覆盖。
  - `REQ-DEMAND-003`：部分覆盖。激活时按可用量自动部分预留，支持逐行增加/释放预留与原子持久化；活跃需求新增/改绑/提高数量不自动补预留；并发激活与关联出库串行化测试已覆盖，跨标签页人工冲突验收仍有限。
  - `REQ-DEMAND-004`：部分覆盖。`currentQuantity` 保持物理库存，可用量按有效预留派生，缺料按需求行派生，物料列表/详情与需求列表/详情展示在库/预留/可用/缺料；归档负可用量错误详情测试仍不完整。
  - `REQ-DEMAND-005`：部分覆盖。无关联 `out` 受可用量限制，关联需求行 `out` 消耗预留并增加已消耗，`correction` 不得低于有效预留；非出库调整携带需求关联在领域与 DEVD 输入边界被拒绝且零写入；Web、DEVD、CLI 数据目录与助手路径共享领域校验；物料调整表单已可选择关联需求行。
  - `REQ-DEMAND-006`：部分覆盖。关联出库记录可选 `demandId`/`demandLineId`，需求行保存有效预留、已消耗、已释放数量、最近预留变化时间与操作者并保留终态历史；完整追溯展示仍有限。
  - `REQ-DEMAND-007`：部分覆盖。助手经审批创建或更新 draft，精确匹配 active 物料 `fullName`，未匹配保留 unresolved，不激活/不预留/不创建物料；结构化网表候选审核由 netlist 主题实现并共用需求草稿语义。
  - `REQ-DEMAND-008`：部分覆盖。已实现 `/inventory/demands`、`/inventory/demands/:id` 路由与列表/草稿/执行界面、确认弹窗、物料列表/详情预留与可用量、物料调整表单关联需求行、物料归档/删除需求引用检查、列表与需求行分页；完整键盘与减少动效验收仍未覆盖。
  - `REQ-DEMAND-009`：部分覆盖。`browser-static` 本地快照、浏览器数据目录、DEVD `inventory/demands/<id>.json`、manifest 计数、DEVD 归档/备份/导入与 CLI 数据目录事务均包含需求；已覆盖 `tuckmark.runtime-export-archive.v1` ZIP 导出/导入、`tuckmark.data-archive.v1` 兼容、旧归档空需求、DEVD replace/legacy 与演示数据目录手动备份恢复需求往返；非 demo 数据目录手动备份恢复仍有限。
  - `REQ-DEMAND-010`：部分覆盖。领域错误、确认释放流程、DEVD 409 修订冲突、并发激活与关联出库串行化测试已覆盖；审批过期/配额/重复确认测试仍有限。
  - `REQ-DEMAND-011`：部分覆盖。需求写入复用现有存储边界，助手工具经审批执行，审计仅记录摘要；日志/诊断事件/诊断文件/错误响应 sentinel 测试已覆盖，助手审计与诊断导出完整 sentinel 仍有限。
- Verification commands:
  - `bun run --filter @tuckmark/inventory typecheck && bun run --filter @tuckmark/inventory test` → 15 tests passed
  - `bun run --filter @tuckmark/web typecheck` → passed
  - `bun run --filter @tuckmark/server typecheck` → passed
  - `bun run --filter @tuckmark/cli typecheck` → passed
  - `bun run --filter @tuckmark/mcp typecheck` → passed
  - `bun run --filter @tuckmark/web test -- src/inventory-data-store.test.ts src/workbench-inventory-demands.test.tsx` → 19 tests passed
  - `bun run --filter @tuckmark/web test -- src/workbench-inventory-route.test.tsx` → 8 tests passed
  - `cd packages/server && bun x vitest run src/devd-data-service.test.ts` → 36 tests passed
  - `cd packages/server && bun x vitest run src/devd-data-routes.test.ts` → 2 tests passed
  - `cd packages/cli && bun x vitest run src/cli.test.ts src/shared-data-directory.test.ts` → 21 tests passed
  - `cd packages/mcp && bun x vitest run src/mcp.test.ts` → 2 tests passed
  - `bun run --filter @tuckmark/web build:storybook` → 构建成功（故事覆盖 DemandList、DemandDraftDetail、DemandActiveDetail、DemandActiveEdit）
- Rollout facts:
  - 领域模型与纯函数位于 `plugins/inventory/src/inventory.ts`；预留不写入库存调整，物理库存仍由 `currentQuantity` 表示。
  - `browser-static` 使用浏览器本地库存快照；`server-http` 通过 DEVD 写入 `inventory/demands/<demandId>.json`。
  - DEVD 归档、备份、替换与数据目录 manifest 已包含需求集合；CLI 数据目录出库/纠正与物料归档/删除已读取需求并执行同一预留约束。
  - CLI 仅保留既有 `inventory adjust` 的 `--demand` / `--demand-line` 关联参数；需求 CRUD 命令与 MCP 需求工具未实现（SPEC out of scope）。
  - 视觉证据已落盘到 `docs/specs/inventory-demand-reservations/assets/`。

## Coverage / rollout summary

- 当前实现覆盖“网表/器件清单 → 需求草稿 → 激活自动预留 → 活跃需求编辑/确认释放 → 关联出库 → 查看在库/预留/可用/缺料 → 取消/完成释放预留”的闭环。
- 视觉证据：`assets/demand-list.png`、`assets/demand-draft-detail.png`、`assets/demand-active-detail.png`（Storybook canvas，1280×900；无历史基线，需人工确认视觉效果）。

## Remaining Gaps

- 非 demo 数据目录手动备份/恢复与 runtime ZIP 备份恢复的完整需求全链路验证。
- 幂等、审批过期与存储配额测试；跨标签页需求并发冲突的浏览器端到端验收。
- 诊断导出与助手审计的完整隐私 sentinel 测试。
- 需求行完整追溯展示与更完整的需求列表筛选/排序。
- 键盘操作与 `prefers-reduced-motion` 的完整 UI 验收。

## Related Changes

- `plugins/inventory/src/inventory.ts`、`plugins/inventory/tests/inventory.test.ts`
- `apps/web/src/inventory-data-store.ts`、`apps/web/src/inventory-browser-storage.ts`、`apps/web/src/data-directory-service.ts`、`apps/web/src/workbench-inventory-demands.tsx`、`apps/web/src/workbench-inventory-route.tsx`、`apps/web/src/workbench-app.tsx`、`apps/web/src/confirm-dialog.tsx`
- `packages/server/src/devd-data-service.ts`、`packages/server/src/index.ts`、`packages/cli/src/shared-data-directory.ts`、`packages/cli/src/index.ts`
- `apps/web/src/assistant-browser/tools.ts`、`apps/web/src/assistant-browser/attachments.ts`、`apps/web/src/assistant-browser/transport.ts`、`apps/web/src/assistant-browser/netlist-approval.ts`、`apps/web/src/assistant-netlist-approval.tsx`

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../adr/0006-inventory-demand-reservations.md`
