# 命令面板与统一能力注册表 主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。单次任务流水账不放这里，规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 2026-12-27：新增 `command-palette` 主题，状态 `active`；尚无实现，未改变既有 CLI、MCP、HTTP、助手与 Web 路由契约。
- 2026-12-31：v1 实现落地（命令面板、统一能力注册表、共享附件与文件路由、幂等 AI 启动、深链定位）；模板导入改为确认预览后保存，新增模板/库存/系统 query 定位参数与共享探测节流。
- 兼容性：`Cmd/Ctrl+J` 助手面板开关保持不变；既有 `/assistant` 全页路由与右侧助手 Sheet 均作为 AI 交接目标；不新增服务端 API。

## Replacements / Background

- 设计提案（`docs/design/command-palette.html`）经 owner 评审通过后整理为 `SPEC.md` 与 `contracts/capability-matrix.md`。
- 关键边界由 ADR 0007 记录：命令面板是启动器而非第二套聊天表面；附件在浏览器本地解析、不做服务端上传；CLI / AI 助手 / 命令面板共用 `packages/core` 的纯数据能力注册表；复杂与破坏性动作只做 handoff。
- 术语已同步至 `GLOSSARY.md`：`command palette`、`palette action`、`capability registry`、`assistant launch handoff`、`assistant attachment`、`palette handoff state`。
- 产品入口与能力全景已同步至 `PRODUCT.md`、`PRD.md` 与 `DESIGN.md`；详细需求留在本主题 `SPEC.md`，不复制到 PRD。

## Related Changes

- None

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- `../../adr/0007-command-palette-and-capability-registry.md`
- `../../design/command-palette.html`
