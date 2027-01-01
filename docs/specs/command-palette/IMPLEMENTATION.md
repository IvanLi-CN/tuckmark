# 命令面板与统一能力注册表 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: v1 已实现；覆盖命令面板、统一能力注册表、共享附件与文件路由、幂等 AI 启动、模板包导入确认预览与深链定位。
- Lifecycle: active
- Catalog note: 命令面板 v1 与三端能力注册表；架构见 ADR 0007。

## Implementation Coverage

- Requirement coverage: 已按 `REQ-PALETTE-001`–`REQ-PALETTE-011` 落地实现与测试；`VER-PALETTE-001`–`VER-PALETTE-008` 由 `apps/web` 单测、组件测试、Playwright 定向场景、`packages/core` 合同测试与 `packages/cli` 适配器测试覆盖；`server-http` 运行面的命令面板路径尚未单独做浏览器 E2E，见 Remaining Gaps。
- Implemented surfaces:
  - `packages/core`: `src/capabilities.ts` 提供 29 个纯数据 capability（含 `effect`、三表面 `mode`、三运行面 `runtimeAvailability`），通过 `./capabilities` 浏览器安全子路径导出；`tests/capabilities.test.ts` 校验 manifest 与 `contracts/capability-matrix.md` 同步。
  - `packages/cli`: `src/capability-map.ts` 将既有 CLI 命令映射到能力 id，`src/index.ts` 启动时校验已登记；未改变既有 CLI 命令契约。
  - `apps/web` 命令面板: `src/command-palette.tsx`、`src/command-palette/{catalog,search,status}.ts` 实现覆盖层、header 触发入口、`Cmd/Ctrl+K`、焦点陷阱与焦点返回、命令/AI 模式、空查询/普通文本/无结果、只读状态摘要、打印确认与禁用原因、模板包 handoff、设备只读动作与共享探测节流；`src/palette-handoff.ts` 提供仅内存的消费一次交接状态。
  - `apps/web` 助手与附件: `src/assistant-browser/{attachments,file-router,attachment-intake,contracts,store,client,tool-capabilities}.ts`、`src/assistant-client.ts`、`src/assistant-runtime.tsx`、`src/assistant-panel.tsx`、`src/assistant-context-chip.tsx` 实现统一附件入口/限制/文件级错误、有效 JSON 模板包与 ZIP/旧格式路由、`requestId` 幂等启动 seam、新对话打开与上下文/附件摘要；助手工具描述不再声称 `runtime_status` 包含 provider 状态。
  - `apps/web` 表面定位: 模板路由消费 `templateId` 与 `panel=batch`，导入入口改为 `TemplateImportPreview` 确认预览后保存；库存路由支持 `archived=1` 与 `panel=adjustment|bindings|print` 聚焦；系统路由支持 `panel=settings|data-storage|diagnostics|assistant|archived-templates` 聚焦。
  - `apps/web` 验证: 新增 `command-palette.test.tsx`、`command-palette/*.test.ts`、`assistant-browser/{file-router,launch}.test.ts`、`assistant-launch.test.ts`、`template-import-preview.tsx`、`tests/command-palette.spec.ts` 及助手面板粘贴/文件失败/启动选择测试。
- Verification commands:
  - `cd apps/web && bunx vitest run`：83 个测试文件、820 个测试通过。
  - `bunx tsc --noEmit -p apps/web/tsconfig.json`：通过。
  - `bun run --filter @tuckmark/web build:pages`：通过（`detonger-wasm` 子模块缺失产生既有构建警告，不影响构建成功）。
  - `cd apps/web && TUCKMARK_E2E_BROWSER_CHANNEL=chrome bunx playwright test tests/command-palette.spec.ts`：14 个场景通过（键盘/焦点/草稿、模板搜索与 batch 深链、模板包取消/确认、AI 启动与附件、390 窄屏、打印确认、库存/系统深链、同 URL 重新聚焦、同 URL 模板选择与归档筛选、窄屏 batch 聚焦、离开 `/assistant` 不残留浮动助手）。
  - `cd apps/web && TUCKMARK_E2E_BROWSER_CHANNEL=chrome bunx playwright test -c playwright.config.assistant-browser.ts -g "stores the key|approves templates.save"`：2 个既有助手浏览器场景通过。
  - `bun run --filter @tuckmark/core test`：18 个测试文件、170 个测试通过（1 skipped）；`bun run --filter @tuckmark/cli test`：4 个测试文件、41 个测试通过。
  - `spec_contract_check --path docs/specs/command-palette/SPEC.md`：通过。
  - 变更文件 Biome check：通过（无 error）。
- Rollout facts: 实现已提交并推送至 PR #110（分支 `th/command-palette`）；PR 正文已通过 `ui-visual-evidence` 图片门禁写入 `## Visual Evidence`。

## Coverage Map

| Requirement | Implemented modules / matrix rows | Verification | Command |
| --- | --- | --- | --- |
| `REQ-PALETTE-001`, `REQ-PALETTE-003`, `REQ-PALETTE-011` | `apps/web/src/command-palette.tsx`、`command-palette/status.ts`、`workbench-app.tsx`、`styles.css`；矩阵 `ui.navigation`、`ui.search` | `VER-PALETTE-001`, `VER-PALETTE-008`（`browser-static`/`demo` 已覆盖；`server-http` 见 Remaining Gaps） | `bun run --filter @tuckmark/web test`、`tests/command-palette.spec.ts` |
| `REQ-PALETTE-002` | `apps/web/src/command-palette.tsx`、`command-palette/search.ts`、`command-palette/catalog.ts`；矩阵 `ui.search`、`template.search`、`inventory.search` | `VER-PALETTE-002` | `bun run --filter @tuckmark/web test`、`tests/command-palette.spec.ts` |
| `REQ-PALETTE-004` | `apps/web/src/command-palette/catalog.ts`、`command-palette.tsx`、`lib/device-probe-throttle.ts`；矩阵顶级动作目录与 handoff 目录 | `VER-PALETTE-003` | `bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/core test` |
| `REQ-PALETTE-005` | `apps/web/src/assistant-browser/{contracts,store,client}.ts`、`assistant-client.ts`、`assistant-runtime.tsx`、`assistant-panel.tsx`、`command-palette.tsx`；矩阵 `assistant.conversation`、`assistant.attachment` | `VER-PALETTE-004`（`server-http` 见 Remaining Gaps） | `bun run --filter @tuckmark/web test`、`tests/command-palette.spec.ts`、助手浏览器定向 E2E |
| `REQ-PALETTE-006`, `REQ-PALETTE-007` | `apps/web/src/assistant-browser/{attachments,file-router,attachment-intake}.ts`、`palette-handoff.ts`、`template-import-preview.tsx`、`assistant-context-chip.tsx`；矩阵 `assistant.attachment`、`template.import_package`、`system.data_directory` | `VER-PALETTE-005` | `bun run --filter @tuckmark/web test`、`tests/command-palette.spec.ts` |
| `REQ-PALETTE-008`, `REQ-PALETTE-009` | `packages/core/src/capabilities.ts`、`packages/cli/src/capability-map.ts`、`apps/web/src/assistant-browser/tool-capabilities.ts`、`command-palette/catalog.ts`；矩阵全部 capability id 与运行时可用性表 | `VER-PALETTE-006` | `bun run --filter @tuckmark/core test`、`bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/cli test` |
| `REQ-PALETTE-010` | `apps/web/src/command-palette.tsx`、`command-palette/status.ts`、`workbench-controller.tsx`、`workbench-{templates,inventory,system}-route.tsx`；矩阵 `print.single_preview` 与 handoff 目录 | `VER-PALETTE-007` | `bun run --filter @tuckmark/web test`、`tests/command-palette.spec.ts` |
| `REQ-PALETTE-011` | `apps/web/src/command-palette.tsx`、`palette-handoff.ts`、`assistant-runtime.tsx`、`assistant-panel.tsx`；矩阵 `ui.navigation`、handoff 目录 | `VER-PALETTE-008` | `tests/command-palette.spec.ts`、`bun run --filter @tuckmark/web test` |

## Coverage / rollout summary

- 本地验证已覆盖：核心能力 manifest 与矩阵同步、CLI 能力映射、Web 单测/组件测试、类型检查、静态构建、命令面板 14 个 Playwright 场景、既有助手浏览器 2 个场景、变更文件 Biome 检查与 1440/390 视口视觉检查。
- 本地预览使用 `demo` 运行面与 `browser-static` 构建产物；未连接真实硬件、真实数据目录或真实 provider 密钥。

## Remaining Gaps

- 未运行完整的 `bun run --filter @tuckmark/web test:e2e` 与完整的 `bun run --filter @tuckmark/web test:e2e:assistant-browser` 套件；仅运行了 `tests/command-palette.spec.ts` 与助手浏览器两个定向场景。
- `server-http` 运行面的命令面板端到端路径尚未单独做浏览器 E2E；当前由共享组件、能力注册表与 `browser-static`/`demo` 测试覆盖，运行时差异通过显式能力可用性表达。
- 实现截图已写入 `docs/specs/command-palette/assets/` 并在 `SPEC.md` Visual Evidence 中登记（1440×900 命令模式、390×844 AI 模式），按 `ui-visual-evidence` 的 PR 图片门禁进入 PR 正文。
- 既有缺口（非本主题引入）：助手会话重命名尚未接入 UI/client；不在本主题范围内补齐。
- 实现提交：`c43ad6f303` 与后续 review 修复提交；分支 `th/command-palette`；PR 与 CI 结果以 GitHub 为准。

## Related Changes

- 实现改动覆盖 `packages/core`、`packages/cli`、`apps/web`、`bun.lock` 与 `docs/specs/command-palette/`。

## References

- `./SPEC.md`
- `./HISTORY.md`
- `./contracts/capability-matrix.md`
