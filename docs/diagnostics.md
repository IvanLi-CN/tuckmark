# 诊断日志读取与支持流程

本文档面向宿主 AI Agent 与支持人员，说明如何从 Tuckmark Web 导出诊断包、如何用只读 CLI 读取诊断包或原始 JSONL 日志，以及如何按事件代码定位问题。诊断日志只包含元数据，不会自动上传；分享给他人前请先审阅内容。

## 导出诊断包

- `/system`：打开 Web 的「系统」页，在「诊断日志」卡片中点击「导出诊断包」。浏览器会下载 `tuckmark-diagnostics-<timestamp>.zip`。当前为 `server-http`、DEVD 可达且存在服务端事件时，包内还会附带 `server-events.jsonl`。
- 路由错误面板：页面路由加载失败时，错误面板提供「导出诊断包」入口，用于在出错页面直接保存现场。
- 手动导出是唯一触发方式；导出过程不上传任何内容。
- 数据目录日志：在 `/system` 打开「数据目录诊断日志」后，DEVD 事件写入 `<dataDir>/logs/devd-YYYYMMDD*.jsonl`，浏览器批次写入 `web-YYYYMMDD*.jsonl`。这些原始 JSONL 文件也可以直接作为 `--file` 输入。
- DEVD 诊断接口与其余 `/api` 路由一样只接受 loopback + 本地同源请求；不可信跨源请求返回 403。每个响应都会回显 `x-tuckmark-request-id`，畸形或超限的 JSON 请求体也会返回该请求 id 并记录脱敏后的失败元数据。

## 诊断包与 JSONL 输入

`tuckmark.diagnostics-bundle.v1` ZIP 包含以下成员：

| 成员 | 说明 |
| --- | --- |
| `manifest.json` | schema 固定为 `tuckmark.diagnostics-bundle.v1`；包含生成时间、应用版本/构建、运行面/模式、路由、事件数量、level/scope 计数、时间范围、保留策略、持久化模式、各文件字节数，以及 `serverEvents` 与 `serverEventCount`。 |
| `environment.json` | schema 固定为 `tuckmark.diagnostics-environment.v1`；浏览器环境快照（运行面、模式、路由、语言、时区、平台、UA、视口等）。 |
| `events.jsonl` | 每行一条已脱敏的浏览器诊断事件，按时间升序。 |
| `server-events.jsonl` | 可选成员。仅在 `server-http` 可访问 DEVD 且存在服务端事件时生成；每行一条 DEVD 侧诊断事件。 |
| `summary.md` | 面向人的摘要，包含环境、统计、最近错误与隐私说明。 |

CLI 也支持原始 JSONL 文件，例如单独导出的 `events.jsonl` 或数据目录 `logs/` 下的 `devd-*.jsonl`、`web-*.jsonl`。原始 JSONL 没有 manifest 与 environment，因此 `diagnostics manifest` 会以清晰错误失败，而 `summary` 与 `query` 正常工作。读取 ZIP 与 JSONL 时都会逐条调用共享核心的 `parseDiagnosticEvent` / `sanitizeDiagnosticEvent` 重新脱敏。

## 隐私契约

诊断日志、诊断包与 CLI 输出只包含元数据：时间、level/scope/code，以及调用点显式允许的原始类型字段（方法、路径、状态码、耗时、结果、错误分类等）。

- 不包含 API key、Authorization、Cookie、token、secret 等凭据。
- 不包含 prompt、模型回复、模板/库存/订单内容、请求/响应正文或请求头。
- 不包含绝对文件路径（包括 `/Users`、`/home`、`/srv`、`/data`、`/workspace` 等常见根路径）或 `file://` 本地文件 URL；URL 与路径中的 query、fragment、userinfo 会被去除，长字符串会被截断。
- 内容或凭据形态的 `data` 键会被丢弃，即使调用点传入。
- 服务端 `server.error` / `data-dir.error` 只持久化错误类名、机器可读 code 与固定的通用分类消息，不持久化原始 `error.message`，避免物料名称、矩阵码或归档冲突等业务内容进入日志。

诊断包是本地诊断数据：Web 与 CLI 都不会上传、聚合或写入远端存储。分享给他人前请先审阅内容；`tuckmark diagnostics` 只读取显式 `--file` 路径，不读取数据目录，不联系 DEVD 或任何网络服务。

## CLI 命令

```sh
tuckmark diagnostics summary --file <bundle.zip|events.jsonl> [--json]
tuckmark diagnostics query --file <bundle.zip|events.jsonl> [--level <level>] [--code <prefix>] [--since <iso>] [--trace <id>] [--limit <n>] [--json]
tuckmark diagnostics manifest --file <bundle.zip> [--json]
```

在源码 checkout 中可用 `bun tsx --tsconfig packages/cli/tsconfig.typecheck.json packages/cli/src/index.ts diagnostics <subcommand> ...` 运行同一命令组。

### 共同约束

- 只接受显式 `--file <path>`；不接受数据目录推导，不需要 `--instance`，不调用 `resolveRequiredInstance`、DEVD IPC 或 HTTP，也不发起网络请求。
- 仅读取 `--file` 指向的单个文件；`TUCKMARK_DATA_DIR`、`TUCKMARK_DEVD_INSTANCE`、`TUCKMARK_DEVD_URL` 等环境变量不会影响读取范围。
- 不写文件、不解压到磁盘、不上传、不聚合；无 MCP 工具或 Agent Skill 依赖。

### 输入识别与限制

- 内容以 `PK` ZIP 魔数开头时按 ZIP 处理；`.zip` 扩展名但缺少 ZIP 头会报错；`.jsonl`/`.ndjson` 或首字符为 `{` 的内容按 JSONL 处理；其他文件类型明确拒绝。
- ZIP 必须包含合法 JSON 对象形式的 `manifest.json`（`schema === "tuckmark.diagnostics-bundle.v1"`）、`environment.json`（`schema === "tuckmark.diagnostics-environment.v1"`）与 `events.jsonl`；`server-events.jsonl` 可选；其他成员忽略且不解压到磁盘。
- 大小上限：输入文件最大 50 MB；ZIP 选中成员解压后总大小最大 20 MB；事件数最大 100000。超限或 zip-bomb 形态会被拒绝。ZIP 解析同时校验 central directory 与流式解压的实际字节数：伪造 `originalSize`、声明大小与实际解压大小不一致或实际输出超限都会以非法/过大 ZIP 拒绝。
- JSONL 空行忽略；畸形、撕裂或不符合事件合同的整行跳过并计入 `skippedLines`。若某个 JSONL 文件产生零条有效事件且存在畸形行，命令以非零退出码失败。
- ZIP 与 JSONL 均合并 `events.jsonl` 与可选 `server-events.jsonl`，按事件 id 去重（保留首次出现，浏览器事件先于服务端事件），再按 `timestamp` 升序、同时间按 `id` 升序排序。

### `summary`

打印 manifest/environment 摘要、level/scope 计数、首末事件时间、跳过行数与分组问题。`error` 与 `warn` 分组分别按 `code`、`scope` 聚合（组内保留 `level` 字段），包含每组数量、首次/末次时间与最新脱敏消息；两类分组各自仅显示前 20 组（按数量降序、最近时间降序）并分别报告被省略的组数。`--json` 输出与文本同源的结构化数据；`manifest` 与 `environment` 在 JSON 输出前会递归脱敏（凭据、URL query/fragment/userinfo、绝对路径、`file://` 本地文件 URL，以及被拒绝的内容/凭据键会被丢弃）。

文本输出示例：

```text
Source: bundle zip
Manifest: schema=tuckmark.diagnostics-bundle.v1 createdAt=2026-12-17T00:10:00.000Z appVersion=0.1.0 buildRef=abc1234 surface=browser-static mode=runtime route=/system eventCount=4 serverEvents=none serverEventCount=0 persistence=indexeddb
Environment: schema=tuckmark.diagnostics-environment.v1 capturedAt=2026-12-17T00:00:00.000Z appVersion=0.1.0 buildRef=abc1234 surface=browser-static mode=runtime route=/system language=zh-CN timezone=Asia/Shanghai platform=MacIntel online=true displayMode=browser
Events: 4 total (primary=4, server=0, duplicates=0, skippedLines=0)
Levels: debug=0 info=1 warn=1 error=2
Scopes: app=1 route=2 api=1 store=0 print=0 assistant=0 data-dir=0 pwa=0
Range: 2026-12-17T00:00:00.000Z .. 2026-12-17T00:00:03.000Z
Errors: 1 group(s) total, showing 1 (limit 20)
  2x error route/route.error first=2026-12-17T00:00:02.000Z last=2026-12-17T00:00:03.000Z latest="页面路由再次加载失败。"
Warnings: 1 group(s) total, showing 1 (limit 20)
  1x warn api/api.request first=2026-12-17T00:00:01.000Z last=2026-12-17T00:00:01.000Z latest="API 请求失败。"
```

`--json` 输出形状（`tuckmark.diagnostics-summary.v1`）：

```json
{
  "schema": "tuckmark.diagnostics-summary.v1",
  "source": { "kind": "zip" },
  "manifest": {
    "schema": "tuckmark.diagnostics-bundle.v1",
    "createdAt": "2026-12-17T00:10:00.000Z",
    "appVersion": "0.1.0",
    "buildRef": "abc1234",
    "surface": "browser-static",
    "mode": "runtime",
    "route": "/system",
    "eventCount": 4,
    "serverEvents": "none",
    "serverEventCount": 0,
    "oldestEventAt": "2026-12-17T00:00:00.000Z",
    "newestEventAt": "2026-12-17T00:00:03.000Z",
    "persistence": { "mode": "indexeddb", "reason": null },
    "retention": { "maxEvents": 5000, "maxAgeMs": 604800000, "maxBytes": 2097152 }
  },
  "environment": {
    "schema": "tuckmark.diagnostics-environment.v1",
    "capturedAt": "2026-12-17T00:00:00.000Z",
    "appVersion": "0.1.0",
    "buildRef": "abc1234",
    "surface": "browser-static",
    "mode": "runtime",
    "route": "/system",
    "language": "zh-CN",
    "timezone": "Asia/Shanghai",
    "platform": "MacIntel",
    "online": true,
    "displayMode": "browser"
  },
  "eventCount": 4,
  "primaryEventCount": 4,
  "serverEventCount": 0,
  "duplicateEventCount": 0,
  "skippedLines": 0,
  "levelCounts": { "debug": 0, "info": 1, "warn": 1, "error": 2 },
  "scopeCounts": {
    "app": 1,
    "route": 2,
    "api": 1,
    "store": 0,
    "print": 0,
    "assistant": 0,
    "data-dir": 0,
    "pwa": 0
  },
  "firstTimestamp": "2026-12-17T00:00:00.000Z",
  "lastTimestamp": "2026-12-17T00:00:03.000Z",
  "errorGroupCount": 1,
  "errorGroupsLimit": 20,
  "errorGroups": [
    {
      "code": "route.error",
      "scope": "route",
      "level": "error",
      "count": 2,
      "firstTimestamp": "2026-12-17T00:00:02.000Z",
      "lastTimestamp": "2026-12-17T00:00:03.000Z",
      "latestMessage": "页面路由再次加载失败。"
    }
  ],
  "omittedErrorGroups": 0,
  "warningGroupCount": 1,
  "warningGroupsLimit": 20,
  "warningGroups": [
    {
      "code": "api.request",
      "scope": "api",
      "level": "warn",
      "count": 1,
      "firstTimestamp": "2026-12-17T00:00:01.000Z",
      "lastTimestamp": "2026-12-17T00:00:01.000Z",
      "latestMessage": "API 请求失败。"
    }
  ],
  "omittedWarningGroups": 0
}
```

原始 JSONL 输入的 `source.kind` 为 `"jsonl"`，`manifest` 与 `environment` 为 `null`。`errorGroups` 与 `warningGroups` 各自最多返回前 20 组；`errorGroupCount`/`warningGroupCount` 是对应分组总数，`omittedErrorGroups`/`omittedWarningGroups` 是对应被省略的数量。

### `query`

按过滤条件筛选事件，默认输出最旧优先的紧凑 JSONL：每行一个完整事件对象（`id`、`timestamp`、`level`、`scope`、`code`、`message`、`traceId`、`data`），不包含外层元数据；stdout 始终是合法 JSONL。发生截断时，截断提示写入 stderr：`Truncated: showing <returned> of <total> matching events (limit <limit>; max 5000).`

过滤语义：

- `--level <level>`：精确匹配 `debug | info | warn | error`。
- `--code <prefix>`：前缀匹配事件 `code`，例如 `--code api.`。
- `--since <iso>`：包含式 ISO-8601 时间，按时间点比较；JSON 输出中的 `filters.since` 归一化为 UTC ISO。
- `--trace <id>`：精确匹配 `traceId` 或 `data.requestId`。
- `--limit <n>`：正整数，默认 200，最大 5000；返回匹配结果中最旧的 `n` 条。

默认 JSONL 输出示例：

```json
{"id":"evt-3","timestamp":"2026-12-17T00:00:02.000Z","level":"error","scope":"route","code":"route.error","message":"页面路由加载失败。","traceId":null,"data":{"kind":"chunk"}}
{"id":"evt-4","timestamp":"2026-12-17T00:00:03.000Z","level":"error","scope":"route","code":"route.error","message":"页面路由再次加载失败。","traceId":null,"data":{"kind":"chunk"}}
```

`--json` 输出形状（`tuckmark.diagnostics-query.v1`）：

```json
{
  "schema": "tuckmark.diagnostics-query.v1",
  "source": { "kind": "zip" },
  "filters": {
    "level": "error",
    "code": null,
    "since": "2026-12-17T00:00:00.000Z",
    "trace": null
  },
  "limit": 200,
  "total": 2,
  "returned": 2,
  "truncated": false,
  "skippedLines": 0,
  "events": [
    {
      "id": "evt-3",
      "timestamp": "2026-12-17T00:00:02.000Z",
      "level": "error",
      "scope": "route",
      "code": "route.error",
      "message": "页面路由加载失败。",
      "traceId": null,
      "data": { "kind": "chunk" }
    }
  ]
}
```

其中 `total` 是匹配事件总数，`returned` 是 `events.length`，`truncated` 表示 `total > returned`；`filters` 中未使用的过滤项为 `null`。

### `manifest`

打印诊断包的完整 manifest 与 environment。`--json` 输出形状（`tuckmark.diagnostics-manifest.v1`）：

```json
{
  "schema": "tuckmark.diagnostics-manifest.v1",
  "source": { "kind": "zip" },
  "manifest": { "schema": "tuckmark.diagnostics-bundle.v1" },
  "environment": { "schema": "tuckmark.diagnostics-environment.v1" }
}
```

`manifest` 与 `environment` 是对应成员经递归脱敏后的 JSON 对象。对原始 JSONL 调用 `manifest` 会失败：原始日志没有 manifest/environment，应改用 `summary` 或 `query`。

### 退出码与 `--json`

- `0`：成功，包括 `query` 匹配零条事件。
- `1`：任何错误——非法 flag 值、缺失或不可读文件、不支持的输入类型、非法 ZIP、缺失或 schema 错误的 manifest/environment、缺失 `events.jsonl`、超出大小/事件数限制、原始 JSONL 上请求 `manifest`，以及畸形行存在但零条有效事件。

失败时 stdout 为空，stderr 只有一行简洁错误消息，不输出堆栈跟踪。`--json` 只改变成功时的 stdout 形状（单个 JSON 对象）；失败时仍是 stderr 文本错误。使用 `--json` 时请检查退出码并解析 stdout；查询是否被截断看 `truncated`，默认 JSONL 模式看 stderr 的截断提示。

## Agent 工作流

下面流程适合宿主 AI Agent 复制执行。把 `<bundle.zip>` 替换为实际导出路径；原始 JSONL 用法相同。

1. 先看整体摘要与错误/警告分组，避免整包逐行读取：

```sh
tuckmark diagnostics summary --file <bundle.zip>
tuckmark diagnostics summary --file <bundle.zip> --json
```

2. 按时间与级别查看最近的错误与失败请求。`--level` 为精确匹配：成功请求记为 `debug`，失败请求（包括浏览器与 DEVD 的 `api.request`、打印失败与数据目录告警）记为 `warn`；`summary` 的 `errorGroups` 与 `warningGroups` 已分别给出前 20 个分组：

```sh
tuckmark diagnostics query --file <bundle.zip> --level error --since 2026-12-17T00:00:00.000Z --limit 50 --json
tuckmark diagnostics query --file <bundle.zip> --level warn --code api. --since 2026-12-17T00:00:00.000Z --limit 50 --json
```

3. 选一个 `traceId` 或 `data.requestId`，沿链路查看浏览器与服务端事件：

```sh
tuckmark diagnostics query --file <bundle.zip> --trace req-7f3a9c21
tuckmark diagnostics query --file <bundle.zip> --trace req-7f3a9c21 --json
```

4. 需要确认具体事件字段或包来源时，再查看单类事件或 manifest：

```sh
tuckmark diagnostics query --file <bundle.zip> --code route. --since 2026-12-17T00:00:00.000Z --json
tuckmark diagnostics manifest --file <bundle.zip> --json
```

### 关联浏览器事件与 DEVD 服务端事件

浏览器 `events.jsonl` 与 DEVD `server-events.jsonl` 通过 `requestId`/`traceId` 关联。浏览器 fetch 客户端把 trace id 作为请求标识发送，DEVD 回显并写入同一请求的 `api.request` 事件。示例浏览器事件：

```json
{"id":"browser-1","timestamp":"2026-12-17T00:10:01.000Z","level":"warn","scope":"api","code":"api.request","message":"API 请求失败。","traceId":"req-7f3a9c21","data":{"client":"service-api","method":"GET","path":"/api/data/runtime/snapshot","status":503,"ok":false,"durationMs":24,"requestId":"req-7f3a9c21"}}
```

同一请求的 DEVD `server-events.jsonl` 事件：

```json
{"id":"devd-1","timestamp":"2026-12-17T00:10:01.002Z","level":"warn","scope":"api","code":"api.request","message":"API 请求失败。","traceId":"req-7f3a9c21","data":{"client":"devd","method":"GET","path":"/api/data/runtime/snapshot","status":503,"ok":false,"durationMs":3,"requestId":"req-7f3a9c21"}}
```

执行：

```sh
tuckmark diagnostics query --file <bundle.zip> --trace req-7f3a9c21 --json
```

返回的 `events` 按时间升序包含浏览器与 DEVD 两条 `api.request`：两者 `requestId` 与 `traceId` 均为 `req-7f3a9c21`，`path` 与 `status` 一致；浏览器侧 `durationMs` 为 24，DEVD 侧为 3，可据此判断失败发生在 DEVD 处理路径并定位到具体接口与状态码，而无需请求/响应正文。若 DEVD 侧同时记录了 `server.error`，它通常带相同 `traceId`/`requestId`，继续用 `--trace` 可一并看到。诊断包由不同来源合并时按事件 id 去重，再按时间与 id 排序。

## 常见 code 对照

| Code | 含义 | 下一步 |
| --- | --- | --- |
| `api.request` | Web 或 DEVD 的 API 请求元数据（方法、路径、状态码、耗时、requestId）；成功为 debug，失败为 warn。 | 查看 `data.client`、`method`、`path`、`status`、`durationMs`；用 `--trace <requestId>` 关联浏览器与 DEVD 事件，区分 4xx/5xx、超时或网络问题。 |
| `server.error` | DEVD 服务端请求或数据目录/备份/归档/恢复失败，带脱敏后的错误分类。 | 查看错误名称/分类与 `traceId`；用 `--trace` 找到同一请求的 `api.request`；检查 DEVD 运行状态、数据目录权限与相关维护操作。 |
| `route.error` | 路由错误边界捕获的页面加载或渲染失败，`data.kind` 区分 chunk 加载、中断或未知失败。 | 若为 chunk 加载失败，提示刷新页面并检查静态资源/网络缓存；结合 `buildRef` 与 `route.changed` 定位路由和发布版本。 |
| `app.unhandled-error` | 未捕获的浏览器异常或 Promise rejection 的元数据。 | 查看脱敏后的 message 与错误分类；按时间与路由重现操作，结合浏览器控制台与最近发布变更排查调用链。 |
| `store.revision-conflict` | 浏览器本地存储与 DEVD 数据 revision 冲突，通常由并发修改或过期 revision 触发。 | 刷新获取最新 revision 后重试；确认没有多个标签页或客户端同时写同一数据目录；不要手动删除业务数据。 |
| `assistant.error` | 助手回合或 provider 调用失败（已分类），不包含提示词与模型回复。 | 查看错误分类、状态码与同 trace 的 `/models` 或 provider `api.request`；检查 provider 配置与网络；不要在日志中寻找提示词。 |
| `assistant.turn-settled` | 助手回合结束的元数据（info），用于时间线定位。 | 结合同 trace 的 `assistant.turn-started` 与 `assistant.error` 判断耗时与失败点；事件本身通常无需处理。 |
| `print.stage` | 打印流程阶段与结果，覆盖 browser-direct 与 service-api 两条路径。 | 查看 `stage`、`result`、`printerId`/`printerName`、`artifactId`、`durationMs`；失败时检查打印机连接、驱动与对应 `api.request`；日志不含标签内容。 |
| `data-dir.error` | 数据目录接入、权限、同步、备份、导出/导入或恢复失败。 | 查看 `stage`、错误分类与 `/system` 数据目录状态；检查目录权限、磁盘空间与 DEVD 可写性；日志不包含绝对路径。 |
| `diagnostics.persist-degraded` | 诊断持久化降级：IndexedDB 配额/失败、数据目录写入失败或 DEVD 拒绝批次。 | 查看 `/system` 诊断卡显示的降级原因、浏览器存储配额或隐私模式、数据目录权限与 DEVD 可用性；修复前日志可能仅存于内存或当前浏览器。 |
