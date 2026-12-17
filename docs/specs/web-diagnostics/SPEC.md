# Web 诊断日志

> 本文件是 Web App 诊断日志的长期合同。架构决策见 `../../adr/0004-web-diagnostics-logging.md`。Phase 1（浏览器日志与导出）已实现；Phase 2/3 为计划中的后续阶段，不改变 Phase 1 的隐私与格式合同。

## Context and Scope

- Context: Tuckmark 的 Web App 同时运行在 `browser-static` 与 `server-http`，此前没有诊断日志；页面崩溃、API 失败、打印失败、助手 provider 失败或数据目录异常只留下一次性提示，用户和 owner 都无法复盘。
- In scope: 浏览器端事件合同与稳定代码、脱敏、内存环与 IndexedDB 持久化、批量写入与保留、全局错误/路由/API/存储/打印/助手/数据目录/PWA 埋点、诊断包导出、`/system` 诊断卡与路由错误面板导出入口。
- Out of scope（Phase 2/3）: DEVD 服务端诊断、`/api/diagnostics`、数据目录日志文件、CLI/MCP 读取器、任何自动上传、遥测或分析。

## Terms

- `diagnostic event`: 一条只含元数据的诊断记录，字段为 `id`、`timestamp`、`level`、`scope`、`code`、`message`、`traceId`、`data`。
- `log sink`: 接收诊断事件并负责持久化的组件。Phase 1 有内存 ring sink 与 IndexedDB sink 两种实现。
- `diagnostics bundle`: 用户手动导出的 ZIP，schema 为 `tuckmark.diagnostics-bundle.v1`，包含 `manifest.json`、`environment.json`、`events.jsonl`、`summary.md`。
- `degraded persistence`: IndexedDB 配额不足或写入失败后，日志只保留在内存、且 `/system` 明确显示降级状态。
- 允许的 `scope`: `app | route | api | store | print | assistant | data-dir | pwa`；允许的 `level`: `debug | info | warn | error`。

## Requirements

### REQ-DIAGNOSTICS-001 — 运行面与安全失败

- 诊断日志 MUST 在 `browser-static` 与 `server-http` 使用同一实现；MUST NOT 依赖 DEVD 或任何本地服务才能工作。
- 日志调用 MUST NOT 抛出、MUST NOT 阻塞渲染或助手流式生成、MUST NOT 发起网络请求。
- `demo` MUST 使用同一日志实现，但 MUST NOT 读取真实 provider 配置、密钥或数据目录；演示事件同样不得包含业务内容。

### REQ-DIAGNOSTICS-002 — 事件合同与稳定代码

- 每条事件 MUST 带 level、scope、稳定 `code`、ISO 时间戳和唯一 id；`code` 的拼写是支持侧合同，重命名 MUST 与文档同步。
- 事件 `data` MUST 只包含调用点显式允许的原始类型字段（string / number / boolean / null）。
- `debug` MUST 默认不记录，最小级别为 `info`；只有显式开启 verbose（`?diagnostics=verbose` 或 `localStorage["tuckmark.diagnostics.level"] = "debug"`）时才记录 `debug`，避免成功的请求事件占满保留窗口并挤掉错误。
- MUST NOT 记录逐次渲染、逐 token 或高频轮询事件；同类事件按阶段或结果收敛为单条记录。
- 路由、API、打印、助手与数据目录事件 MAY 携带 trace id 以串联一次操作；trace id MUST 为本地生成的不透明标识。

### REQ-DIAGNOSTICS-003 — 隐私与脱敏

- 诊断日志、诊断包与 `summary.md` MUST NOT 包含 apiKey、Authorization、Cookie、token、secret、prompt、模型回复、模板/库存/订单内容或绝对文件路径。
- URL 与路径字段 MUST 去掉 query、fragment 与 userinfo；长字符串 MUST 截断；凭据形态（如 `sk-…`、`Bearer …`）与绝对路径 MUST 被替换为占位符。
- 内容或凭据形态的 `data` 键 MUST 被丢弃，即使调用点传入；调用点 MUST 只传允许的元数据。
- 导出前 MUST 对已持久化事件重新执行同一脱敏规则。

### REQ-DIAGNOSTICS-004 — 捕获范围（Phase 1）

- `app` MUST 记录启动事件：运行面、模式、应用版本/构建、路由、语言与 user agent；MUST 安装 `error` 与 `unhandledrejection` 捕获。
- `route` MUST 记录路由切换与路由错误边界；错误事件 MUST 区分 chunk 加载、中断与未知失败。
- `api` MUST 记录 `/api`、`/api/data`、`/api/agent-import` 与助手 provider `/models` 的方法、路径、状态码、耗时与 trace id；MUST NOT 记录请求/响应正文或鉴权头。
- `store` MUST 记录运行时存储选择结果与 DEVD revision 冲突；MUST NOT 记录业务数据内容。
- `print` MUST 在 browser-direct 与 service-api 两条路径记录阶段、打印机 id/name、artifact id 与结果；MUST NOT 记录标签内容。
- `assistant` MUST 记录回合开始/结束、工具失败与审批决定，并记录分类后的错误；MUST NOT 记录提示词、消息正文或 provider payload。
- `data-dir` MUST 记录接入、权限、同步、备份、导出/导入、恢复与状态错误；MUST 吸收现有 `lastError` 状态且不记录目录名或文件路径。
- `pwa` MUST 记录更新状态变化与离线缓存就绪结果。

### REQ-DIAGNOSTICS-005 — 持久化、保留与降级

- 内存环 MUST 保留最近 500 条事件。
- IndexedDB MUST 使用数据库 `tuckmark-diagnostics`、版本 1、store `events`；写入 MUST 以 50 条或 500 ms 批量、在空闲时间执行。
- 保留 MUST 为最多 5000 条、7 天与约 2 MB，按时间保留最新事件。
- 配额不足或 IndexedDB 失败 MUST 降级为仅内存，MUST 只发出一次 warn，且 `/system` MUST 显示降级状态与原因。
- 清除诊断 MUST 只删除诊断事件，MUST NOT 删除模板、草稿、库存、数据目录或其他业务数据。

### REQ-DIAGNOSTICS-006 — 诊断包

- 导出 MUST 生成 `tuckmark-diagnostics-bundle.v1` ZIP，包含 `manifest.json`、`environment.json`、`events.jsonl`、`summary.md`。
- `manifest.json` MUST 包含 schema、生成时间、应用版本/构建、运行面/模式、路由、事件数量、level/scope 计数、时间范围、保留策略、持久化模式与各内容文件字节数。
- `events.jsonl` MUST 每行一条已脱敏事件，按时间升序。
- `summary.md` MUST 包含环境摘要、事件统计、最近错误与隐私说明。
- 导出 MUST 只由用户显式操作触发；导出本身 MUST NOT 上传。

### REQ-DIAGNOSTICS-007 — UI

- `/system` MUST 提供诊断卡：状态、事件数量、持久化模式、保留策略、最近错误、导出与清除。
- 清除 MUST 二次确认并说明不会删除业务数据。
- 路由错误面板 MUST 提供可选导出入口；未提供该入口时现有面板行为 MUST 保持不变。

### REQ-DIAGNOSTICS-008 — Phase 2（计划）

- DEVD MUST 提供 `/api/diagnostics` 接收浏览器批次与其自身事件，并复用同一事件合同、脱敏与保留语义。
- 数据目录 MAY 持久化有界诊断日志；该阶段 MUST NOT 改变 Phase 1 诊断包格式。

### REQ-DIAGNOSTICS-009 — Phase 3（计划）

- MUST 提供 CLI/MCP 读取器读取导出的诊断包与（Phase 2）服务端诊断。
- MUST 提供 code 到原因与下一步的 support runbook；MUST NOT 引入自动上传。

## Verification

- `bun run --filter @tuckmark/web typecheck`
- `bun run --filter @tuckmark/web test`（`src/logging` 单测覆盖脱敏、内存环、保留、IndexedDB 批量与降级、summary 与诊断包内容；隐私测试以 sentinel 值断言密钥/提示词/模板文本不进入导出包）
- `bun run --filter @tuckmark/web test:e2e`（`tests/diagnostics.spec.ts` 覆盖 `/system` 诊断卡渲染与导出下载）
- `bun run format:check`
- `bun run --filter @tuckmark/web build:pages`


## Visual Evidence

`browser-static` demo preview of `/system` after the diagnostic card was added. The card reports overall status, persistence mode, event counts, retention, the latest error, and the export/clear actions; the clear action opens a confirmation dialog that states business data is untouched. `source_type=ui_demo`; `target_program=mock-only`; `capture_scope=browser-viewport`; `requested_viewport=1184x667`; `viewport_strategy=browser-viewport`; `margin_policy=trim_only`; `evidence_surface=page`; `sensitive_exclusion=real templates, inventory, orders, provider keys, data directories, and unrelated applications`; `submission_gate=owner-reviewed`.

PR: include
![System diagnostics card in demo mode](./assets/system-diagnostics-card.png)

PR: include
![Clear diagnostics confirmation dialog](./assets/system-diagnostics-clear-dialog.png)

## Related ADRs

- `docs/adr/0004-web-diagnostics-logging.md`
- `docs/adr/0003-browser-assistant-harness.md`
