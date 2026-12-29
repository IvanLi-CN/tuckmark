# Tuckmark 内置助手主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 主题最初以 `server-http` + `pi-durable` 的 server-only 方案落地；该方案已被 ADR 0003 取代，当前目标是 Web App 内的 browser harness。
- `browser-static` 与 `server-http` 共用 browser harness；`browser-static` 使用 BYOK 真实 AI，不再显示“需要本地服务”。
- v1 启用 `templates_save`、`inventory_save_material`、`inventory_import_materials`、`inventory_create_demand_draft`、`inventory_netlist_candidates`、`inventory_apply_adjustment` 与 `print_execute` 七类写工具；画布改写与完整草稿上下文留给 v1.1，模板元数据/归档留给 v1.2。
- 整页刷新不能恢复 provider 流；未完成 turn 标记 interrupted 并可重试，写工具不自动重放。
- 工具名曾使用 `templates.list` 这类带点号的名字；OpenAI-compatible 上游按 function name 规范拒绝为 malformed 400。现已统一改为 `templates_list` 等合法标识符。
- `demo` 原先只有一个写死的脚本场景，丰富状态只存在于 Storybook。现由 `assistant-demo-presets.ts` 单一注册表驱动运行时 `/inspector?demo=true&preset=<id>` 与 Storybook；预设固定单一状态，不再被脚本化回合推进。
- 首次落地时预设只挂在独立 `/inspector` 路由且 demo 页面无入口，`?demo=true` 仍走写死的单场景；现已把预设接入真实 Web demo 页面：header 场景选择器 + `preset` query 同步，面板首次打开按预设固定会话与标签页。
- 模板候选画布新增单边 4096、面积 16,000,000 上限，SVG 颜色只接受安全 hex/rgb()/hsl()/命名色/none 并在属性中转义，避免只读预览被恶意模板放大或注入属性。
- 批量导入与网表入库重试改为幂等：导入行按来源+物料/行+数量标记跳过已应用调整，改变来源或数量视为新的导入；网表按审批标记汇总已应用数量并只补差额。
- 审批摘要披露模板/需求更新目标；审批确认与拒绝都会跟踪 resumed job；过期与失败回滚使用 compare-and-set，避免覆盖并发确认；过期 review draft 会被清理。
- 需求草稿更新只提交显式字段（省略保留、`source: null` 清除），工具层拒绝非 draft 需求；网表 create-demand 不再按名称/来源复用既有草稿。
- provider baseUrl 变更后不再复用已保存的 API Key，保存、测试连接与读取模型列表均要求重新输入。

## Replacements / Background

- 该主题从产品 PRD 与 assistant PRD 中拆出，形成可验收的长期合同。
- 运行时与存储边界由 `docs/adr/0003-browser-assistant-harness.md` 记录；ADR 0002 已 superseded。
- 既有 `tk8wb` spec 同步“助手可产出模板候选、但仍走确定性校验/预览/审批”的边界；当前更新为 `browser-static` 也可运行助手。助手本身的会话、工具、审批与保留由本主题拥有。
- `server-http` 的 v1 server harness、`/api/assistant/*`、`ai.json` 与 JSONL 会话将被移除；旧数据不迁移，用户在新 `/system` 中重新配置 provider。
- 2026-12-05 架构转向：用户要求 Agent harness 必须在 Web App 中；Q3 选择单一 browser harness，Q4 选择包含浏览器本地库存写入与 browser-direct 打印，Q5 选择 Vercel AI SDK 而非自建 loop。
- browser harness 垂直切片已落地：IndexedDB store、AI SDK transport、BYOK provider、工具集、面板订阅与 `/system` 配置；旧 server assistant runtime 与 `/api/assistant/*` 已删除。

## Related Changes

- `e3fb9a6` docs(assistant): add PRDs, harness ADR, and sync product docs
- ADR 0003：browser harness、BYOK、IndexedDB 与 AI SDK 决策
- 当前 SPEC 创建：`docs/specs/in-product-assistant/`

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- `../../adr/0002-in-product-assistant-harness.md`
