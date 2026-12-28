# 库存需求与预留实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: 最小可验证闭环已实现（部分覆盖）
- Lifecycle: active
- Catalog note: 已实现需求单/需求行领域模型、激活自动预留、可用量与缺料、预留感知出库/纠正、关联需求行出库与自动完成、`/inventory/demands` 列表/草稿/执行 UI、`browser-static` 与 `server-http` DEVD 持久化、数据目录 manifest 计数、DEVD 归档/备份/导入需求集合，以及助手审批式需求草稿工具；完整 SPEC 的活跃需求编辑、确认流、结构化候选审核、CLI/MCP 需求命令等仍未实现。

## Implementation Coverage

- Requirement coverage:
  - `REQ-DEMAND-001`：部分覆盖。已实现需求单/需求行 schema、`draft`/`active`/`completed`/`cancelled` 生命周期、draft 编辑/删除、active 激活、终态只读；未实现 active 编辑规则与完整确认流。
  - `REQ-DEMAND-002`：部分覆盖。已实现 `baseQuantity × buildQuantity` 默认推导、草稿行编辑、未匹配行、自动完成；未实现逐行 `requiredQuantity` 覆盖/清除、active 增改行、改绑与 `buildQuantity` 差额确认。
  - `REQ-DEMAND-003`：部分覆盖。激活时按可用量自动部分预留，支持逐行增加/释放预留与原子持久化；未实现跨标签页完整并发冲突测试。
  - `REQ-DEMAND-004`：部分覆盖。`currentQuantity` 保持物理库存，可用量按有效预留派生，缺料按需求行派生，物料列表/详情与需求列表/详情展示在库/预留/可用/缺料；未实现全部归档负可用量错误详情测试。
  - `REQ-DEMAND-005`：部分覆盖。无关联 `out` 受可用量限制，关联需求行 `out` 消耗预留并增加已消耗，`correction` 不得低于有效预留；Web、DEVD、CLI 数据目录与助手路径共享领域校验；物料调整表单尚未提供关联需求行选择。
  - `REQ-DEMAND-006`：部分覆盖。关联出库记录可选 `demandId`/`demandLineId`，需求行保存有效预留、已消耗、已释放数量并保留终态历史；未记录最近预留变更时间/操作者，未实现完整追溯展示。
  - `REQ-DEMAND-007`：部分覆盖。助手仅经审批创建 draft，精确匹配 active 物料 `fullName`，未匹配保留 unresolved，不激活/不预留/不创建物料；未实现结构化网表候选审核与助手更新 draft。
  - `REQ-DEMAND-008`：部分覆盖。已实现 `/inventory/demands`、`/inventory/demands/:id` 路由与列表/草稿/执行界面，物料列表/详情显示预留与可用量，物料归档/删除检查需求引用；未实现完整确认弹窗、键盘/减少动效验收、大列表分页/虚拟化及调整表单关联需求行。
  - `REQ-DEMAND-009`：部分覆盖。`browser-static` 本地快照、浏览器数据目录、DEVD `inventory/demands/<id>.json`、manifest 计数、DEVD 归档/备份/导入与 CLI 数据目录事务均包含需求；未完成 `tuckmark.runtime-export-archive.v1`、runtime ZIP、`tuckmark.data-archive.v1` 全链路验证。
  - `REQ-DEMAND-010`：部分覆盖。领域错误与 DEVD 409 修订冲突路径存在，审批工具走既有单次审批门禁；未实现完整并发/幂等/审批过期/配额测试。
  - `REQ-DEMAND-011`：部分覆盖。需求写入复用现有存储边界，助手工具经审批执行；未完成日志/诊断/审计隐私 sentinel 测试。
- Verification commands:
  - `bun run --filter @tuckmark/inventory typecheck && bun run --filter @tuckmark/inventory test` → 9 tests passed
  - `bun run --filter @tuckmark/web typecheck` → passed
  - `bun run --filter @tuckmark/server typecheck` → passed
  - `bun run --filter @tuckmark/cli typecheck` → passed
  - `bun run --filter @tuckmark/web test -- src/inventory-data-store.test.ts src/data-directory-service.test.ts src/workbench-inventory-route.test.tsx src/assistant-browser/tools.test.ts src/assistant-browser/attachments.test.ts` → 58 tests passed
  - `cd packages/server && bun x vitest run src/devd-data-service.test.ts src/devd-data-routes.test.ts` → 31 tests passed
  - `cd packages/cli && bun x vitest run src/cli.test.ts` → 18 tests passed
  - `bun run --filter @tuckmark/web build:storybook` → build completed successfully
  - Storybook Playwright capture: `DemandList`、`DemandDraftDetail`、`DemandActiveDetail` 渲染成功；`DemandActiveDetail` 的 `play` 将数量输入改为 `2` 并验证“关联出库”按钮可见。
- Rollout facts:
  - 新增领域模型与纯函数位于 `plugins/inventory/src/inventory.ts`；预留不写入库存调整，物理库存仍由 `currentQuantity` 表示。
  - `browser-static` 使用浏览器本地库存快照；`server-http` 通过 DEVD 写入 `inventory/demands/<demandId>.json`。
  - DEVD 归档、备份、替换与数据目录 manifest 已包含需求集合；CLI 数据目录出库/纠正与物料归档/删除已读取需求并执行同一预留约束。
  - 视觉证据已落盘到 `docs/specs/inventory-demand-reservations/assets/`。

## Coverage / rollout summary

- 当前实现覆盖“网表/器件清单 → 需求草稿 → 激活自动预留 → 关联出库 → 查看在库/预留/可用/缺料 → 取消/完成释放预留”的最小闭环。
- 视觉证据：`assets/demand-list.png`、`assets/demand-draft-detail.png`、`assets/demand-active-detail.png`（Storybook canvas，1280×900；无历史基线，需人工确认视觉效果）。

## Remaining Gaps

- 完整 SPEC 的活跃需求编辑：`buildQuantity` 差额确认、逐行 `requiredQuantity` 覆盖/清除、active 增改行与改绑。
- 结构化网表候选审核 `tuckmark.netlist-components.v1`、designator 级实例编辑、合并/拆分、部分覆盖与“写入库存物料/生成需求草稿”双动作独立审批。
- 助手更新 draft、完整助手审计元数据与隐私/诊断测试。
- CLI/MCP 需求 CRUD 命令；物料调整表单选择关联需求行；完整确认弹窗、键盘与减少动效验收。
- 需求行最近预留变化时间/操作者记录；大列表分页/虚拟化；完整并发、幂等、审批过期与配额测试；`tuckmark.runtime-export-archive.v1`、runtime ZIP 与旧归档兼容全链路测试。

## Related Changes

- `plugins/inventory/src/inventory.ts`、`plugins/inventory/tests/inventory.test.ts`
- `apps/web/src/inventory-data-store.ts`、`apps/web/src/inventory-browser-storage.ts`、`apps/web/src/data-directory-service.ts`、`apps/web/src/workbench-inventory-demands.tsx`、`apps/web/src/workbench-inventory-route.tsx`、`apps/web/src/workbench-app.tsx`
- `packages/server/src/devd-data-service.ts`、`packages/server/src/index.ts`、`packages/cli/src/shared-data-directory.ts`
- `apps/web/src/assistant-browser/tools.ts`、`apps/web/src/assistant-browser/attachments.ts`、`apps/web/src/assistant-browser/transport.ts`

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../adr/0006-inventory-demand-reservations.md`
