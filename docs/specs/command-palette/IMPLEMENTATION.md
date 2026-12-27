# 命令面板与统一能力注册表 实现状态

> 当前有效规范仍以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 相关事实，避免这些细节散落到 PR / Git 历史里。

## Current Status

- Implementation: 未开始；需求与设计文档已落盘
- Lifecycle: active
- Catalog note: 命令面板 v1 与三端能力注册表；架构见 ADR 0006

## Implementation Coverage

- Requirement coverage: 尚未实现。计划覆盖 `REQ-PALETTE-001`–`REQ-PALETTE-011` 与 `VER-PALETTE-001`–`VER-PALETTE-008`；实现后按下方覆盖表映射到具体模块、命令与测试文件。
- Planned surfaces: `apps/web`（命令面板、只读状态摘要、AI 交接与 `PaletteHandoffState`、共享附件粘贴与文件路由、文件级错误展示、内联打印确认与禁用原因、共享探测节流、模板表面导入确认预览、`AssistantContextChip` 上下文/附件摘要、幂等启动 seam，以及 `/templates?templateId=&panel=batch`、`/inventory?archived=1`、`/inventory/:id?panel=adjustment|bindings|print`、`/system?panel=settings|data-storage|diagnostics|assistant|archived-templates` 的 query/panel 定位支持）、`packages/core`（纯数据 capability manifest、浏览器安全子路径导出与合同测试）、`packages/cli`（仅能力 id 映射与回归验证，不改变既有命令契约）；MCP 与 HTTP agent 表面不在本主题范围，仅保留既有回归验证。
- Verification commands: 实现落地后运行以下定向命令；当前文档阶段已运行 `spec_contract_check`、相对链接检查与设计稿 1440/390 视口检查。定向命令至少覆盖 `bun run --filter @tuckmark/core test`、`bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/web typecheck`、`bun run --filter @tuckmark/web test:e2e`、`bun run --filter @tuckmark/web test:e2e:assistant-browser`、`bun run --filter @tuckmark/cli test`，以及 `spec_contract_check` 对 `docs/specs/command-palette/SPEC.md` 的检查。
- Rollout facts: 设计提案已通过 owner 评审；尚未开始实现，不改变现有产品行为。

## Planned Coverage Map

| Requirement | Planned modules / matrix rows | Verification | Command |
| --- | --- | --- | --- |
| `REQ-PALETTE-001`, `REQ-PALETTE-003`, `REQ-PALETTE-011` | `apps/web` 命令面板 shell 覆盖层、header 入口、焦点/键盘/草稿、只读状态摘要；矩阵 `ui.navigation`、`ui.search` | `VER-PALETTE-001`, `VER-PALETTE-008` | `bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/web test:e2e` |
| `REQ-PALETTE-002` | `apps/web` 搜索数据源、空态/加载/错误、结果详情；矩阵 `ui.search`、`template.search`、`inventory.search` | `VER-PALETTE-002` | `bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/web test:e2e` |
| `REQ-PALETTE-004` | `apps/web` 动作目录/handoff adapter；矩阵顶级动作目录与 handoff 目录 | `VER-PALETTE-003` | `bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/core test` |
| `REQ-PALETTE-005` | `apps/web` AI 启动交接、幂等 seam、provider 只读状态；矩阵 `assistant.conversation`、`assistant.attachment` | `VER-PALETTE-004` | `bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/web test:e2e:assistant-browser` |
| `REQ-PALETTE-006`, `REQ-PALETTE-007` | `apps/web` 共享附件/文件路由/隐私、`AssistantContextChip`；矩阵 `assistant.attachment`、`template.import_package`、`system.data_directory` | `VER-PALETTE-005` | `bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/web test:e2e` |
| `REQ-PALETTE-008`, `REQ-PALETTE-009` | `packages/core` manifest 与浏览器安全子路径、CLI/助手/面板适配器映射；矩阵全部 capability id 与运行时可用性表 | `VER-PALETTE-006` | `bun run --filter @tuckmark/core test`、`bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/cli test` |
| `REQ-PALETTE-010` | `apps/web` 打印确认/禁用原因、handoff 目标定位、冲突恢复；矩阵 `print.single_preview` 与 handoff 目录 | `VER-PALETTE-007` | `bun run --filter @tuckmark/web test`、`bun run --filter @tuckmark/web test:e2e` |
| `REQ-PALETTE-011` | `apps/web` 页面会话草稿、关闭/刷新/交接生命周期；矩阵 `ui.navigation`、handoff 目录 | `VER-PALETTE-008` | `bun run --filter @tuckmark/web test:e2e` |

## Coverage / rollout summary

- 当前尚未记录额外 rollout 事实。

## Remaining Gaps

- 待实现：命令面板组件与工作台 header 入口；页面会话草稿与焦点恢复；搜索数据源（页面、命令、模板、物料、最近模板）；只读状态摘要（运行面、打印路径、数据目录就绪）与失败原因；运行时能力门控与规范入口。
- 待实现：AI 启动交接协议（右侧 Sheet 未打开时打开、`/assistant` 留在当前路由、`contextSummary` 快照映射与 `includeDraft=false`、provider 状态只读来自现有 assistant client 且不读取 apiKey）及跨“创建 conversation + 提交 turn”的 `requestId` 幂等 seam；当前 `createConversation` 无 `requestId`，`submitMessage` 只覆盖 in-flight turn。
- 待实现：`PaletteHandoffState` 内存交接通道（消费一次，刷新/取消/失败/未知结果丢弃）；共享附件粘贴入口、共享文件路由器（JSON 模板包识别/校验/`PaletteHandoffState` 路由、ZIP `/system?panel=data-storage` handoff、旧格式错误）；模板包导入的顶级命令与文件路由共用同一校验/预览；文件级错误行与允许列表统一（当前助手面板使用聚合错误字符串，分类器额外接受 `.html`/`.htm` 与任意 `text/*`，错误文案含“上传”措辞）。
- 待实现：`AssistantContextChip` 与“本次发送了什么”展示启动快照与附件摘要；当前 `BrowserConversationContext` 只持久化 `route`/`templateId`/`includeDraft`，`AssistantRouteContext.elementCount` 在 `workbench-app` 恒为 `null`，需补映射/填充或明确可空展示；上下文 chip 路由变化提示。
- 待实现：模板表面导入确认预览（模板表面导入入口从直接保存改为预览后确认）；内联打印确认及有预览但无设备/路径不可用时的禁用原因与规范入口。
- 待实现：`/templates?templateId=<id>&panel=batch`（复用现有 `templateId` 参数；当前模板路由尚未消费选择参数，需补选择与 `panel=batch` 支持）、`/inventory?archived=1`、`/inventory/:id?panel=adjustment|bindings|print`、`/system?panel=settings|data-storage|diagnostics|assistant|archived-templates` 的 query/panel 定位与焦点支持。
- 待实现：提取助手工具与命令面板共享的 10 秒探测节流；能力注册表 manifest（含 `template.export`、`template.version_history`、`inventory.agent_import` 等 CLI 能力）与三端适配器覆盖测试。
- 既有缺口（非本主题引入）：助手会话重命名尚未接入 UI/client；`runtime_status` 工具描述声称 provider state，但实际载荷未包含 provider 状态（仅运行面、browser-direct、数据目录就绪）；`AssistantContextChip` 当前不展示附件摘要；能力矩阵已按现状标注，这些既有缺口不在本主题补齐，但实现时需避免继续扩大声明。
- 待同步：实现落地后更新 `SPEC.md` 的 Visual Evidence 与本节覆盖映射。

## Related Changes

- None

## References

- `./SPEC.md`
- `./HISTORY.md`
- `./contracts/capability-matrix.md`
