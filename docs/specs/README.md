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
| `in-product-assistant` | active | browser harness 待实现（server v1 已 superseded） | `in-product-assistant/SPEC.md` | - | 内置助手的长期契约；产品范围见 PRD；架构见 ADR 0003 |
