# Tuckmark 内置助手实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、验证命令与 rollout 事实。未验证的需求不会被标记为完成。

## Current Status

- Implementation: v1 垂直切片已落地：`server-http` 内的配置、会话、提交、快照、模板候选、审批保存、重开与停止链路可用；审批预览、批量录入、`/system` 最近任务/审计/清空历史已补齐；性能与编译体积基线已测量，浏览器级 E2E 已覆盖主链路。
- Lifecycle: active
- Catalog note: 产品范围与验收基线由主题产品文档维护；本文件只记录实现覆盖、验证命令与剩余差距。架构决策见 ADR 0002。

## Implemented Vertical Slice

- `packages/assistant`
  - `AssistantHarness` 封装 `@earendil-works/pi-durable`，每会话独立 JSONL 存储，支持提交、快照、恢复、停止、用量与工具目录。
  - OpenAI-compatible provider 客户端；测试用 `startFakeOpenAIServer` 提供 SSE 假 provider。
  - 共享 wire/projection 合同：会话、消息、turn、审批、用量、审计、配置与状态视图。
- `packages/server`
  - `/api/assistant/*` 路由，挂载在 loopback + origin 守卫之后。
  - 配置优先级为 env 覆盖 `ai.json`；密钥写入数据目录之外的 `0600` 文件，status/config/audit 不回显。
  - 审批存储绑定会话、工具、输入摘要与捕获的 `expectedRevision`；单次使用、10 分钟过期、重复确认返回已记录结果。
  - 业务工具只注册只读诊断工具与 `templates.save`；不存在 shell、文件系统、归档、备份或数据目录工具。
  - 会话保留 30 天/200 条；删除会话目录但保留聚合用量；审计保留 90 天并按 10 MB 轮转。
- `apps/web`
  - 工作台头部助手入口、`Cmd/Ctrl+J`、右侧 Sheet/移动端底部面板、Escape 关闭。
  - 上下文 chip、审批卡（含 PNG/SVG 预览、尺寸与无 artifact 回退）、错误分类与重试、停止、删除会话。
  - 批量模式：本地解析文本/CSV，识别分隔符与表头，给出字段映射、缺失/重复/超长/未知列问题与预览行；应用只写入模板批量表。
  - `/system`：配置、累计用量、最近任务状态、审计列表与二次确认的清空全部历史。
  - `browser-static` 显示“AI 需要本地服务”并禁用输入；`demo` 使用脚本化 Mock，不发起网络请求。
- Shared contract alignment
  - `AssistantConfigStatus`、`AssistantConfigView`、`AssistantConfigTestResult`、`AssistantAuditEntry`、审批的 `expectedRevision`/`preview` 字段统一由 `packages/assistant` 提供，server 与 web 不再各自维护副本。
  - `/system` 现在可读写服务端已支持的 `maxTurnTokens` 单轮 token 上限。
  - 创建会话不再发送服务端未接受的 `title` 字段；审批失败后会重新拉取终态，避免 409 后 UI 停留在 pending。
  - 新增 `AssistantTaskSummary` 合同；`GET /api/assistant/tasks` 与 `DELETE /api/assistant/conversations` 由 server 与 web 共用。

## Requirement Coverage

| Requirement | Status | Evidence |
| --- | --- | --- |
| `REQ-ASSISTANT-001` 运行面与降级 | 完成 | `apps/web/src/assistant-panel.test.tsx`、`system-assistant-card.test.tsx`；`browser-static` 无输入，demo 无 fetch，provider 不可用时历史可读。 |
| `REQ-ASSISTANT-002` 配置与密钥 | 完成 | `packages/server/src/assistant/assistant-routes.test.ts` 覆盖 status 脱敏、0600 文件、env 覆盖、连接测试分类；web 配置表单不回显 key。 |
| `REQ-ASSISTANT-003` 会话与持久生成 | 完成 | `packages/assistant/src/harness.test.ts` 覆盖重开、恢复、停止与 requestId 幂等；server 测试覆盖 8 步/12 次/5 分钟/token 上限。 |
| `REQ-ASSISTANT-004` 上下文与隐私 | 完成 | `AssistantContextChip` 展示发送/不发送内容；创建会话只发送 route/templateId/includeDraft，完整草稿开关固定关闭。 |
| `REQ-ASSISTANT-005` 模板候选与确定性校验 | 完成 | 候选经 `parseUserTemplatePackage` 校验后才创建审批，服务端生成预览 artifact 并存入审批；审批卡渲染 PNG/SVG、dots/mm 尺寸、字段与元素数，artifact 缺失或图片加载失败时显示可读回退。测试：`apps/web/src/assistant-panel.test.tsx`；`assistant-routes.test.ts` 覆盖 schema 与语义校验失败的候选零审批、零 DEVD 写入。 |
| `REQ-ASSISTANT-006` 审批与写入边界 | 完成 | server 测试覆盖确认、重复确认、取消、10 分钟过期、409 冲突、无自动重放与过期后重新生成审批；工具列表断言只有 `templates.save` 是写工具。 |
| `REQ-ASSISTANT-007` 批量数据 | 完成 | 批量模式在浏览器本地解析文本/CSV（逗号/制表符/分号/竖线、表头识别、常见空值），按模板字段键或字段名映射，标记缺失/重复/超长/未知列，并展示前 5 行与总行数；应用经 `assistant-batch.ts` 通道只替换模板批量表行，不打印、不写 DEVD。测试：`apps/web/src/assistant-batch.test.ts`、`assistant-panel.test.tsx`。 |
| `REQ-ASSISTANT-008` 诊断与引用 | 完成（工具层数据） | 工具目录包含模板、打印机、artifact、库存与 runtime 状态读取；打印机探测限流 10 秒；只读结果携带记录 ID、状态与站内链接，`assistant-routes.test.ts` 断言这些字段随快照投影保留。正文引用哪些记录由模型负责，工具层不保证措辞。 |
| `REQ-ASSISTANT-009` 工具与注入边界 | 完成 | 工具目录拒绝 `read`/`write`/`edit`/`bash` 等编码工具；指令把工具返回当数据；跨源与非 loopback 请求返回 403。 |
| `REQ-ASSISTANT-010` 用量、审计与保留 | 完成 | `/system` 展示累计 token、调用次数、按模型用量、单轮上限、最近任务状态与审计列表；清空全部历史需二次确认，只删会话目录（含审批），保留聚合用量、审计与业务数据。测试：`system-assistant-card.test.tsx`、`assistant-routes.test.ts`。 |
| `REQ-ASSISTANT-011` 渲染与可访问性 | 完成（快照级） | 助手文本使用 `MarkdownContent`，用户文本按纯文本；键盘、焦点、`aria-live` 与 `prefers-reduced-motion` 已处理。快照合同只投影已提交的 entry，不含逐 token 增量；面板以 700ms 轮询更新已提交内容，并通过 `role=log` + `aria-live=polite` + `aria-relevant="additions text"` 播报，运行指示保留。逐 token 流式需要新增流端点，明确不在 v1 范围；见下文“流式呈现决策”。 |
| `REQ-ASSISTANT-012` 失败、恢复与幂等 | 完成 | 错误分类、重试复用 requestId、恢复只继续已提交 turn、写操作不自动重放；审批失败后 UI 重新拉取终态。 |
| `REQ-ASSISTANT-013` 性能与体积 | 完成（本机测量） | `bun run perf:assistant`：提交确认 p95 3.99 ms、202 条消息快照 p95 1.74 ms；浏览器 E2E 面板打开最大 21.7 ms；`tuckmark-devd` 相对 HEAD 增量 1,007,232 B（0.96 MiB）。详见“性能与体积”。 |

## Verification

Commands and results from the current worktree:

```sh
bun --filter @tuckmark/assistant test
# 2 test files, 17 tests passed

bun --filter @tuckmark/server test
# 8 test files, 93 tests passed
# includes "rejects invalid candidates without creating an approval or writing DEVD"
# includes "expires a pending approval after ten minutes and allows a fresh approval"
# includes "projects read-tool citations with stable record ids and links"
# includes "lists recent task status and clears history without touching usage or audit"
# includes "runs config, candidate, approval save, reopen and stop end to end"

bun --filter @tuckmark/web test
# 48 test files, 439 tests passed

bun run typecheck
# @tuckmark/core, @tuckmark/ipc, @tuckmark/assistant, @tuckmark/server,
# @tuckmark/cli, @tuckmark/mcp, @tuckmark/inventory and @tuckmark/web passed

bun run smoke:assistant
# skipped: no assistant provider configured at .../Tuckmark/ai.json and no complete
# TUCKMARK_AI_* set; the script exits 0 without printing any secret

bun run build:packages && bun run --filter @tuckmark/web build
# both exited 0

bun run perf:assistant
# submit ack p95 3.99 ms; 202-message snapshot p95 1.74 ms

TUCKMARK_E2E_BROWSER_CHANNEL=chrome bun run test:e2e:assistant
# 1 test passed; panel open 15.3-21.7 ms
```

### 性能与体积

| 测量 | 样本 | p50 | p95 | 上限 |
| --- | --- | --- | --- | --- |
| 本地提交确认 | 20 | 3.38 ms | 3.99 ms | 300 ms |
| 202 条消息会话快照 | 40 | 1.07 ms | 1.74 ms | 200 ms |
| 面板打开（chunk 已加载） | 7 | — | 21.7 ms（最大） | 150 ms |

提交确认与快照由 `scripts/assistant-perf.ts` 在真实 Express、`AssistantService` 与本机假 SSE provider 上测量；提交样本为连续 20 次 202 确认，快照样本为会话达到 202 条消息后的连续 40 次 GET。面板打开由浏览器 E2E 在 chunk 已加载后执行 7 次“关闭后重新打开”，计时到面板 DOM 挂载。

编译体积以 HEAD `4af5235` 的 `tuckmark-devd` 为基线，两个 worktree 使用同一 Bun 1.4.5、`--target=bun-darwin-arm64` 与相同 `bun build --compile` 参数；基线 116,516,082 B，当前 117,523,314 B，增量 1,007,232 B（0.96 MiB），占 15 MiB 预算的 6.4%。完整 `bun run build:host-tools` 因当前 worktree 未初始化 detonger 子模块而未运行；助手增量全部落在 `tuckmark-devd`（server + web），因此直接编译该入口测量。

Notes:

- The web `pretest`/`pretypecheck` hook prints a detonger-wasm submodule warning in this worktree but exits `0`; typecheck and tests still pass.
- The server end-to-end test starts a real Express app, a real `AssistantService`, and a local fake OpenAI-compatible SSE provider. It covers config save, submit, snapshot, `templates.save` candidate, approval save, service reopen without replay, and stop.
- The browser E2E starts the real `server-http` app, real DEVD data service and real preview renderer with a deterministic fake OpenAI-compatible SSE provider. It covers config save and key non-echo, submit, snapshot, `templates.save` candidate with preview dimensions, approval confirm writing DEVD revision 1, reload reopen with the confirmed approval, panel-open timing, and stop without a second write.
- The browser E2E ran with the installed Chrome channel because Playwright 1.61 Chromium binaries were not present locally; `playwright.config.assistant.ts` uses the default Chromium when available.
- `AssistantService` is constructed at boot but `AssistantHarness` opens lazily on first use; `/system` and `/api/assistant/status` respond before any conversation exists, so assistant initialization does not block DEVD startup.
- The clear-history test checks that conversation directories and recent tasks are removed while aggregate usage, audit entries and DEVD revision stay unchanged.
- Batch parsing tests cover quoted CSV, delimiter/header detection, field mapping, missing/duplicate/overlong/unknown issues, the 500-row cap and the apply channel.
- Real provider smoke: `bun run smoke:assistant` runs one text-only turn through the real harness; it skipped in this environment because no `Tuckmark/ai.json` or complete `TUCKMARK_AI_*` configuration exists. A generic `OPENAI_API_KEY` is not treated as assistant configuration. The non-skip path was validated against the local fake SSE provider (`ok: 4 characters, 1 request, 14 tokens`); a real provider remains unexercised here.

### 引用合同

只读工具结果由工具层保证携带稳定记录 ID、状态字段与站内链接（`id`、`artifactId`、`link`、`pngUrl`/`svgUrl`），并原样进入 `AssistantSnapshot` 的消息投影；`assistant-routes.test.ts` 的“projects read-tool citations with stable record ids and links”断言这一点。回答正文是否引用这些字段、如何组织措辞由模型负责，测试不校验正文措辞。

### 流式呈现决策

`AssistantSnapshot` 只由已提交的 harness entry 投影而来；`pi.live` 只暴露运行状态，不暴露逐 token 文本。要让面板按 token 渲染，需要新增 SSE/流端点或扩展快照合同，超出 v1 已锁定的 wire 合同。当前实现保留 700ms 快照轮询与“生成中”指示，已提交的文本增量通过 `aria-live` 区域播报；这满足 `REQ-ASSISTANT-011` 对可访问播报的要求，但不等同于逐 token 呈现。

## Remaining Gaps

- `REQ-ASSISTANT-011`: 逐 token 流式呈现明确不在 v1 快照合同内；v1 只提供 700ms 快照轮询与 `aria-live` 播报，新增流端点需要单独设计。
- 真实 provider smoke 未在本机完成：脚本已就绪并跳过；当前环境没有助手专用凭据配置，仅有通用 `OPENAI_API_KEY`，未视为助手配置。

## Rollout Facts

- v1 只在 `server-http` 发布；`browser-static` 明确不可用；`demo` 使用 Mock。
- 密钥文件位于数据目录之外，随用户配置目录迁移；删除数据目录不会删除密钥。
- 会话目录删除不影响业务数据、聚合用量或审计。
- 清空全部历史只删除会话目录（含审批），聚合用量、审计与业务数据保留。
- 批量解析在浏览器本地完成，粘贴内容不会发送给模型 provider；应用只改模板批量表的内存行，不触发打印或 DEVD 写入。
- 未审批的写操作在重启后保持未执行；已提交的写操作不会自动重放。

## Related Changes

- 共享合同：`packages/assistant/src/contracts.ts`
- 服务端：`packages/server/src/assistant/*`
- Web：`apps/web/src/assistant-*.tsx`、`apps/web/src/assistant-batch.ts`、`apps/web/src/system-assistant-card.tsx`
- 验证：`scripts/assistant-perf.ts`、`scripts/assistant-provider-smoke.ts`、`apps/web/tests/assistant.spec.ts`、`apps/web/tests/fixtures/assistant-fake-provider.ts`、`apps/web/playwright.config.assistant.ts`
- 规范与架构：`./SPEC.md`、`./HISTORY.md`、`../../adr/0002-in-product-assistant-harness.md`

## References

- `./SPEC.md`
- `./HISTORY.md`
- `../../adr/0002-in-product-assistant-harness.md`
