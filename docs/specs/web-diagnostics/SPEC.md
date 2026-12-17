# Web 诊断日志

> 本文件是 Web App 诊断日志的长期合同。架构决策见 `../../adr/0004-web-diagnostics-logging.md`。Phase 1（浏览器日志与导出）、Phase 2（DEVD 服务端事件与数据目录持久化）与 Phase 3（只读 CLI 读取器与 support runbook）已实现；不改变现有隐私与格式合同。

## Context and Scope

- Context: Tuckmark 的 Web App 同时运行在 `browser-static` 与 `server-http`，此前没有诊断日志；页面崩溃、API 失败、打印失败、助手 provider 失败或数据目录异常只留下一次性提示，用户和 owner 都无法复盘。
- In scope: 浏览器端事件合同与稳定代码、脱敏、内存环与 IndexedDB 持久化、批量写入与保留、全局错误/路由/API/存储/打印/助手/数据目录/PWA 埋点、诊断包导出、`/system` 诊断卡与路由错误面板导出入口；DEVD 侧的同一事件合同、`/api/diagnostics`、请求 id 关联、数据目录 `logs/` JSONL、可选的数据目录持久化开关，以及 `server-events.jsonl` 合并导出；Phase 3 的只读 CLI 读取器与 support runbook。
- Out of scope: MCP 工具/Agent Skill 扩展、任何自动上传、遥测或分析。

## Terms

- `diagnostic event`: 一条只含元数据的诊断记录，字段为 `id`、`timestamp`、`level`、`scope`、`code`、`message`、`traceId`、`data`。
- `log sink`: 接收诊断事件并负责持久化的组件。Phase 1 有内存 ring sink 与 IndexedDB sink 两种实现。
- `diagnostics bundle`: 用户手动导出的 ZIP，schema 为 `tuckmark.diagnostics-bundle.v1`，包含 `manifest.json`、`environment.json`、`events.jsonl`、`summary.md`，以及在 DEVD 可达时可选包含 `server-events.jsonl`。
- `degraded persistence`: IndexedDB 配额不足、数据目录写入失败或 DEVD 拒绝批次后，日志降级为仅内存或仅浏览器、且 `/system` 明确显示降级状态与原因。
- `request id`: 一次 HTTP 请求的本地不透明关联标识，Web 通过 `x-tuckmark-request-id` 发送、DEVD 校验或生成并回显；它同时出现在 Web 与 DEVD 的 `api.request` 事件中。
- `data-directory log`: `<dataDir>/logs/` 下按 UTC 日期分文件的 JSONL，`devd-YYYYMMDD.jsonl` 为服务端事件、`web-YYYYMMDD.jsonl` 为浏览器批次；超过 5 MB 使用 `-01`、`-02` 分段，保留 7 天。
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
- Web 的 `api-client`、`devd-data-client` 与 `agent-import-client` MUST 把 trace id 作为 `x-tuckmark-request-id` 发送；DEVD MUST 校验（长度与字符集受限）或替换它、在响应中回显，并把它写入同一请求的 `api.request` 事件。

### REQ-DIAGNOSTICS-003 — 隐私与脱敏

- 诊断日志、诊断包与 `summary.md` MUST NOT 包含 apiKey、Authorization、Cookie、token、secret、prompt、模型回复、模板/库存/订单内容或绝对文件路径。
- URL 与路径字段 MUST 去掉 query、fragment 与 userinfo；长字符串 MUST 截断；凭据形态（如 `sk-…`、`Bearer …`）与绝对路径 MUST 被替换为占位符。
- 内容或凭据形态的 `data` 键 MUST 被丢弃，即使调用点传入；调用点 MUST 只传允许的元数据。
- 导出前 MUST 对已持久化事件重新执行同一脱敏规则。
- DEVD MUST 在写入 `logs/` 与接受浏览器批次时再次执行同一脱敏规则；MUST NOT 记录请求/响应正文、请求头、Cookie、Authorization、API key、provider payload、模板/库存/订单内容或绝对路径。
- `server-events.jsonl` MUST 在写入 ZIP 前重新脱敏；读取 `logs/` 时 MUST 逐行重新解析与脱敏。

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
- 数据目录日志 MUST 使用 UTC 日期文件、5 MB 分段与 7 天保留；写入 MUST 串行、失败 MUST NOT 影响请求，并 MUST 降级为内存且通过 `/api/diagnostics/status` 暴露 `degradedReason`。
- 数据目录持久化 MUST 默认关闭，由本地偏好（`localStorage["tuckmark.diagnostics.data-directory"]`）显式开启；关闭时 MUST NOT 写入 `logs/` 或向 DEVD 发送批次。
- `server-http` MUST 以 50 条或 2 秒批次向 `POST /api/diagnostics/events` 发送；`browser-static` MUST 通过已接入的数据目录句柄追加同一格式；两者失败 MUST 只发出一次 warn 并继续浏览器日志。MUST NOT 在 `server-http` 使用 File System Access。
- `demo` MUST 不使用真实数据目录或 DEVD；开关在演示模式 MUST 不可用并说明原因。
- 清除诊断 MUST 只删除诊断事件，MUST NOT 删除模板、草稿、库存、数据目录或其他业务数据。

### REQ-DIAGNOSTICS-006 — 诊断包

- 导出 MUST 生成 `tuckmark-diagnostics-bundle.v1` ZIP，包含 `manifest.json`、`environment.json`、`events.jsonl`、`summary.md`。
- 当 `server-http` 可访问 DEVD 时，导出 MUST 请求 `GET /api/diagnostics/events` 并在有事件时附带 `server-events.jsonl`；无法访问或无事件时 MUST NOT 生成该文件。Phase 1 读取器 MUST 继续接受没有该文件的诊断包。
- `manifest.json` MUST 包含 schema、生成时间、应用版本/构建、运行面/模式、路由、事件数量、level/scope 计数、时间范围、保留策略、持久化模式与各内容文件字节数；MUST 记录 `serverEvents: "included" | "unavailable" | "none"` 与 `serverEventCount`。
- `events.jsonl` MUST 每行一条已脱敏事件，按时间升序。
- `summary.md` MUST 包含环境摘要、事件统计、最近错误与隐私说明。
- 导出 MUST 只由用户显式操作触发；导出本身 MUST NOT 上传。

### REQ-DIAGNOSTICS-007 — UI

- `/system` MUST 提供诊断卡：状态、事件数量、持久化模式、保留策略、最近错误、导出与清除。
- 诊断卡 MUST 提供数据目录日志开关：默认关闭，显示当前模式（关闭 / DEVD 数据目录 / 数据目录文件 / 已降级）、日志文件目标与失败原因；未接入数据目录且无法写入时 MUST 禁用开关并说明原因。
- 清除 MUST 二次确认并说明不会删除业务数据。
- 路由错误面板 MUST 提供可选导出入口；未提供该入口时现有面板行为 MUST 保持不变。

### REQ-DIAGNOSTICS-008 — DEVD 与数据目录诊断（Phase 2，已实现）

- 事件合同、level/scope/code 常量、诊断包 schema 常量与脱敏函数 MUST 位于 `packages/core/src/diagnostics.ts`，并从 `@tuckmark/core` 与 Web 入口导出；Web 与 DEVD MUST 使用同一实现。
- DEVD MUST 在既有的 loopback + local-origin 守卫下提供 `/api/diagnostics`：
  - `GET /status` MUST 返回启用状态、日志文件名/大小、保留事件计数、最近错误与降级原因，MUST NOT 暴露绝对路径。
  - `GET /events?limit=2000&since=<iso>&source=<all|devd|web>` MUST 返回合并后的 Web 与 DEVD 事件（时间升序，最多 5000 条；默认 `source=all`，可选过滤单个来源），MUST 逐条重新脱敏并返回 `truncated`。
  - `POST /events` MUST 接受 `{ events: DiagnosticEvent[] }`，zod 校验，单批最多 200 条 / 256 KB，按事件 id 在进程内去重，重新脱敏后追加到 `web-*.jsonl`，并返回 `{ accepted }`；畸形或超限批次 MUST 返回明确的 400。
- DEVD MUST 记录 `/api/data/**` 与 `/api/agent-import/**` 的 `api.request` 元数据（方法、路径、状态码、耗时、request id；不含 query、正文或请求头），记录脱敏后的服务端错误与数据目录/备份/归档/恢复失败；MUST NOT 重复浏览器专属的 UI 操作事件。
- 数据目录日志 MUST 位于 `<dataDir>/logs/`，MUST 被 `tuckmark.runtime-export-archive.v1`、`tuckmark.data-archive.v1`、手动/保护备份、restore 与 archive replacement 排除；恢复业务数据 MUST NOT 删除或回滚日志，导出业务数据 MUST NOT 包含日志。
- 诊断包 MUST 保持 `tuckmark.diagnostics-bundle.v1`；`server-events.jsonl` 为可选成员且 MUST 只包含 DEVD 事件（导出时以 `source=devd` 读取），不得重复浏览器 `events.jsonl` 事件。

### REQ-DIAGNOSTICS-009 — Phase 3 只读 CLI 读取器与 support runbook（已实现）

- MUST 在 `packages/cli` 提供只读 `tuckmark diagnostics` 命令组：`summary --file <bundle.zip|events.jsonl> [--json]`、`query --file <bundle.zip|events.jsonl> [--level <level>] [--code <prefix>] [--since <iso>] [--trace <id>] [--limit <n>] [--json]`、`manifest --file <bundle.zip> [--json]`。
- MUST 仅读取显式 `--file` 路径；MUST NOT 推导或读取 Tuckmark 数据目录、调用 `resolveRequiredInstance` 或任何 DEVD IPC/HTTP 客户端、发起网络请求或自动上传；MUST NOT 要求 `--instance`。
- `summary` MUST 输出 manifest/environment 摘要、level/scope 计数、首末事件时间、跳过行数与分组问题：`error` 与 `warn` 分别按 `code`、`scope` 聚合（组内保留 `level` 字段），包含每组数量、首次/末次时间与 latest sanitized message；文本输出 MUST 分别展示错误与警告分组并各自限制为前 20 组、报告被省略数量；`--json` MUST 输出同构结构化数据（`errorGroups` 系列字段与 `warningGroups` 系列字段）。
- `query` MUST 支持 `--level` 精确匹配、`--code` 前缀匹配、`--since` 包含式 ISO-8601 时间、`--trace` 匹配 `traceId` 或 `data.requestId`、`--limit` 正整数（默认 200，最大 5000，取最旧匹配事件并报告截断）；默认输出 MUST 为按时间升序的紧凑单行 JSONL 事件，`--json` MUST 输出包含元数据与事件的单个 JSON 对象并在 `docs/diagnostics.md` 记录准确形状。
- `manifest` MUST 输出诊断包的完整 manifest 与 environment；对原始 JSONL MUST 以清晰错误失败（非零退出）。
- 输入 MUST 按内容/扩展名区分 ZIP 与 JSONL；ZIP MUST 校验 `manifest.json` schema 为 `tuckmark.diagnostics-bundle.v1`、`environment.json` schema 为 `tuckmark.diagnostics-environment.v1`、包含 `events.jsonl`，可选读取 `server-events.jsonl`，忽略其他成员，MUST NOT 解压到磁盘，并 MUST 限制输入大小（50 MB）、选中成员解压后大小（20 MB）与事件数（100000）以拒绝超大或 zip-bomb 输入。
- JSONL 输入 MUST 逐行解析并用共享核心 `parseDiagnosticEvent`/`sanitizeDiagnosticEvent` 重新脱敏；ZIP 与 JSONL 均 MUST 合并 `events.jsonl` 与可选 `server-events.jsonl`、按事件 id 去重、按 timestamp 再按 id 排序、输出前重新脱敏每条事件；畸形/撕裂行 MUST 跳过并计数，若某 JSONL 文件产生零条有效事件且存在畸形行 MUST 非零退出。
- 缺失/不可读文件、非法 ZIP、缺失或非法 manifest/environment、缺失 `events.jsonl`、超限输入与非法 flag 值 MUST 以非零退出码、简洁 stderr 消息且无堆栈跟踪失败。
- MUST 在 `docs/diagnostics.md` 提供 support runbook：导出路径、包内容、隐私契约、可复制 Agent 工作流与常见 code 对照表；MUST NOT 引入自动上传、聚合或远端存储；MCP 工具仍为可选后续项，不在本阶段范围。

## Verification

- `bun run --filter @tuckmark/core typecheck` / `bun run --filter @tuckmark/core test`（合同与脱敏、request id 校验、日志文件名）
- `bun run --filter @tuckmark/server typecheck` / `bun run --filter @tuckmark/server test`（JSONL 追加/分段/清理/降级、`/api/diagnostics` 校验与去重、request id 回显与关联、`logs/` 排除于备份/归档/恢复、服务端 sentinel 缺席）
- `bun run --filter @tuckmark/web typecheck`
- `bun run --filter @tuckmark/web test`（`src/logging` 单测覆盖脱敏、内存环、保留、IndexedDB 批量与降级、远程批次与降级、FSA 追加/分段/清理、summary 与诊断包内容；隐私测试以 sentinel 值断言密钥/提示词/模板文本不进入导出包）
- `bun run --filter @tuckmark/web test:e2e`（`tests/diagnostics.spec.ts` 覆盖 `/system` 诊断卡渲染与导出下载）
- `bun run format:check`
- `bun run --filter @tuckmark/web build:pages`
- `bun run --filter @tuckmark/cli typecheck` / `bun run --filter @tuckmark/cli test`（`diagnostics summary/query/manifest`、phase 1/2 ZIP 与 raw JSONL、过滤/截断/错误输入、sentinel 脱敏与显式路径边界）


## Visual Evidence

`browser-static` demo preview of `/system` after the diagnostic card was added. The card reports overall status, persistence mode, event counts, retention, the latest error, the optional data-directory toggle (off in demo, with the demo-unavailable explanation), the `logs/` file target, and the export/clear actions; the clear action opens a confirmation dialog that states business data is untouched. Phase 2 evidence was captured at a 1184x667 CSS viewport in dark color scheme at device scale 2 and trimmed to the card surface with a 24 px margin. `source_type=ui_demo`; `target_program=mock-only`; `capture_scope=browser-viewport`; `requested_viewport=1184x667`; `viewport_strategy=browser-viewport`; `margin_policy=trim_only`; `evidence_surface=page`; `sensitive_exclusion=real templates, inventory, orders, provider keys, data directories, and unrelated applications`; `submission_gate=owner-reviewed`.

PR: include
![System diagnostics card in demo mode](./assets/system-diagnostics-card.png)

PR: include
![Clear diagnostics confirmation dialog](./assets/system-diagnostics-clear-dialog.png)

## Related ADRs

- `docs/adr/0004-web-diagnostics-logging.md`
- `docs/adr/0003-browser-assistant-harness.md`
