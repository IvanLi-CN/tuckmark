# Specs Index

本目录是 topic-level specification catalog：每个 spec 对应一个稳定主题、能力、接口或约束的长期契约。新 spec 使用 slug-only 路径；历史 ID-prefixed spec 保留为可读兼容输入。

## Legacy specs

| ID | Title | Status |
| --- | --- | --- |
| `m2ksq` | Tuckmark Bun Pages Release Contract Initialization | active |
| `in7xq` | Tuckmark Shared Inventory and Template Mainline | active |
| `np55v` | Tuckmark Dual Print Path Capability and Readiness Contract | active |
| `tk8wb` | Tuckmark Workbench and Freeform Canvas | active |
| `unfdx` | Tuckmark Agent-Assisted Inventory Intake | active |

Legacy 目录保持可读；规范化与迁移由 `$docs-migrate MODE=specs-hygiene` 负责，不在本目录手工改名。

## Canonical topics

| Topic | Lifecycle | Implementation | Spec | Successor | Notes |
| - | - | - | - | - | - |
| `web-diagnostics` | active | Phase 1/2/3 已实现（浏览器日志与导出、DEVD 服务端事件、只读 CLI 与 runbook） | `web-diagnostics/SPEC.md` | - | Web 诊断日志契约；架构见 ADR 0004；读取器与支持流程见 `docs/diagnostics.md` |
| `in-product-assistant` | active | browser harness 垂直切片（server v1 已移除） | `in-product-assistant/SPEC.md` | - | 内置助手的长期契约；产品范围见 PRD；架构见 ADR 0003 |
| `netlist-component-recognition` | active | 结构化候选审核与双动作审批已实现（部分覆盖） | `netlist-component-recognition/SPEC.md` | - | 网表/表格/PDF/图片器件识别、候选审核与只读库存匹配；需求草稿生成衔接 `inventory-demand-reservations` |
| `inventory-demand-reservations` | active | 核心闭环与活跃需求编辑已实现（部分覆盖） | `inventory-demand-reservations/SPEC.md` | - | 需求单、需求行、库存预留、可用量与预留感知调整；架构见 ADR 0006 |
| `command-palette` | active | 需求与设计文档已落盘；实现未开始 | `command-palette/SPEC.md` | - | 命令面板 v1 与统一能力注册表；三端矩阵见 `command-palette/contracts/capability-matrix.md`；架构见 ADR 0006 |
