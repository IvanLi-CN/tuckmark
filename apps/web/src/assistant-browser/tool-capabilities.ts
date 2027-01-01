import type { CapabilityId } from "@tuckmark/core/capabilities"

/**
 * Adapter map from assistant tool names to registered capability ids.
 *
 * `templates_preview` serves both candidate generation and artifact preview;
 * `inventory_import_materials` saves materials and records inbound stock
 * adjustments; `inventory_create_demand_draft` writes demand drafts under the
 * inventory adjustment capability. A tool may cover more than one capability.
 */
export const ASSISTANT_TOOL_CAPABILITIES = {
  templates_list: ["template.search"],
  templates_get: ["template.search"],
  templates_preview: ["template.generate_candidate", "preview.artifact"],
  templates_save: ["template.save"],
  inventory_list: ["inventory.search"],
  inventory_get: ["inventory.search"],
  inventory_save_material: ["inventory.save_material"],
  inventory_import_materials: ["inventory.save_material", "inventory.adjust"],
  inventory_create_demand_draft: ["inventory.adjust"],
  inventory_netlist_candidates: ["inventory.save_material", "inventory.adjust"],
  inventory_apply_adjustment: ["inventory.adjust"],
  printers_list: ["device.list_probe"],
  printers_probe: ["device.list_probe"],
  runtime_status: ["system.runtime_status"],
  print_execute: ["print.single_preview"],
  artifacts_get: ["preview.artifact"],
} as const satisfies Record<string, readonly CapabilityId[]>

export type AssistantToolName = keyof typeof ASSISTANT_TOOL_CAPABILITIES
