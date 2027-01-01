/**
 * Pure-data capability registry for Tuckmark.
 *
 * This module must stay browser-safe: no Node, DOM, React, or environment
 * reads. CLI, the in-browser assistant, and the command palette all refer to
 * these stable IDs; the readable projection lives in
 * `docs/specs/command-palette/contracts/capability-matrix.md`.
 */

export type CapabilityEffect = "read" | "write" | "destructive" | "device"

export type CapabilitySurface = "cli" | "assistant" | "palette"

export type CapabilityMode =
  | "direct"
  | "confirm"
  | "assistant-approval"
  | "handoff"
  | "launch"
  | "unsupported"

export type RuntimeSurface = "browser-static" | "server-http" | "demo"

export type RuntimeAvailability = "available" | "unavailable" | "simulated"

export type CapabilityDefinition = {
  readonly id: string
  readonly title: string
  readonly domain: string
  readonly effect: CapabilityEffect
  readonly surfaces: Readonly<Record<CapabilitySurface, CapabilityMode>>
  readonly runtimeAvailability: Readonly<Record<RuntimeSurface, RuntimeAvailability>>
}

const AVAILABLE_EVERYWHERE = {
  "browser-static": "available",
  "server-http": "available",
  demo: "simulated",
} as const satisfies CapabilityDefinition["runtimeAvailability"]

const UNAVAILABLE_EVERYWHERE = {
  "browser-static": "unavailable",
  "server-http": "unavailable",
  demo: "unavailable",
} as const satisfies CapabilityDefinition["runtimeAvailability"]

const AGENT_IMPORT_AVAILABILITY = {
  "browser-static": "unavailable",
  "server-http": "available",
  demo: "simulated",
} as const satisfies CapabilityDefinition["runtimeAvailability"]

export const CAPABILITY_REGISTRY = [
  {
    id: "template.search",
    domain: "模板",
    title: "搜索/查看模板与字段",
    effect: "read",
    surfaces: { cli: "direct", assistant: "direct", palette: "direct" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "template.generate_candidate",
    domain: "模板",
    title: "生成模板候选",
    effect: "read",
    surfaces: { cli: "unsupported", assistant: "direct", palette: "launch" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "template.save",
    domain: "模板",
    title: "保存/更新模板",
    effect: "write",
    surfaces: { cli: "direct", assistant: "assistant-approval", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "template.import_package",
    domain: "模板",
    title: "导入模板包",
    effect: "write",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "template.export",
    domain: "模板",
    title: "导出模板包",
    effect: "read",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "unsupported" },
    runtimeAvailability: UNAVAILABLE_EVERYWHERE,
  },
  {
    id: "template.edit_canvas",
    domain: "模板",
    title: "画布编辑",
    effect: "write",
    surfaces: { cli: "unsupported", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "template.version_history",
    domain: "模板",
    title: "版本历史/恢复",
    effect: "write",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "template.lifecycle",
    domain: "模板",
    title: "元数据/归档/删除",
    effect: "destructive",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "batch.organize",
    domain: "数据与批量",
    title: "批量数据整理",
    effect: "read",
    surfaces: { cli: "direct", assistant: "direct", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "batch.preview_print",
    domain: "数据与批量",
    title: "批量预览/批量打印",
    effect: "device",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "preview.artifact",
    domain: "预览与打印",
    title: "预览/查看 artifact",
    effect: "read",
    surfaces: { cli: "direct", assistant: "direct", palette: "unsupported" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "print.single_preview",
    domain: "预览与打印",
    title: "打印单个预览",
    effect: "device",
    surfaces: { cli: "direct", assistant: "assistant-approval", palette: "confirm" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "device.list_probe",
    domain: "预览与打印",
    title: "打印机列表/探测",
    effect: "device",
    surfaces: { cli: "direct", assistant: "direct", palette: "direct" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "device.select",
    domain: "预览与打印",
    title: "选择当前设备/打开设备抽屉",
    effect: "read",
    surfaces: { cli: "unsupported", assistant: "unsupported", palette: "direct" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "inventory.search",
    domain: "库存",
    title: "搜索/查看物料",
    effect: "read",
    surfaces: { cli: "direct", assistant: "direct", palette: "direct" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "inventory.save_material",
    domain: "库存",
    title: "新建/更新物料",
    effect: "write",
    surfaces: { cli: "direct", assistant: "assistant-approval", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "inventory.adjust",
    domain: "库存",
    title: "库存调整/需求草稿",
    effect: "write",
    surfaces: { cli: "direct", assistant: "assistant-approval", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "inventory.binding_print",
    domain: "库存",
    title: "模板绑定/库存标签打印",
    effect: "write",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "inventory.archive",
    domain: "库存",
    title: "归档/恢复/删除物料",
    effect: "destructive",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "inventory.agent_import",
    domain: "库存",
    title: "Agent 导入工作流",
    effect: "write",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "unsupported" },
    runtimeAvailability: AGENT_IMPORT_AVAILABILITY,
  },
  {
    id: "system.runtime_status",
    domain: "系统与数据",
    title: "运行状态/打印路径状态",
    effect: "read",
    surfaces: { cli: "direct", assistant: "direct", palette: "direct" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "system.app_settings",
    domain: "系统与数据",
    title: "应用设置（BBOX、默认打印参数）",
    effect: "write",
    surfaces: { cli: "unsupported", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "system.data_directory",
    domain: "系统与数据",
    title: "数据目录/备份/恢复/整库 ZIP",
    effect: "destructive",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "system.diagnostics",
    domain: "系统与数据",
    title: "诊断导出/清理",
    effect: "destructive",
    surfaces: { cli: "direct", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "system.ai_settings",
    domain: "系统与数据",
    title: "AI provider/用量/审计/清空历史",
    effect: "destructive",
    surfaces: { cli: "unsupported", assistant: "unsupported", palette: "handoff" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "assistant.conversation",
    domain: "助手与文件",
    title: "发起/继续 AI 对话",
    effect: "write",
    surfaces: { cli: "unsupported", assistant: "direct", palette: "launch" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "assistant.attachment",
    domain: "助手与文件",
    title: "文件附件",
    effect: "read",
    surfaces: { cli: "unsupported", assistant: "direct", palette: "launch" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "ui.navigation",
    domain: "导航",
    title: "页面与助手入口",
    effect: "read",
    surfaces: { cli: "unsupported", assistant: "unsupported", palette: "direct" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
  {
    id: "ui.search",
    domain: "搜索",
    title: "页面/命令/模板/物料/最近模板",
    effect: "read",
    surfaces: { cli: "unsupported", assistant: "unsupported", palette: "direct" },
    runtimeAvailability: AVAILABLE_EVERYWHERE,
  },
] as const satisfies readonly CapabilityDefinition[]

export type CapabilityId = (typeof CAPABILITY_REGISTRY)[number]["id"]

const CAPABILITY_BY_ID: ReadonlyMap<string, CapabilityDefinition> = new Map(
  CAPABILITY_REGISTRY.map((capability) => [capability.id, capability])
)

export const CAPABILITY_IDS: readonly CapabilityId[] = CAPABILITY_REGISTRY.map(
  (capability) => capability.id
)

export function getCapability(id: string): CapabilityDefinition | undefined {
  return CAPABILITY_BY_ID.get(id)
}

export function isCapabilityId(id: string): id is CapabilityId {
  return CAPABILITY_BY_ID.has(id)
}

export function listCapabilities(): readonly CapabilityDefinition[] {
  return CAPABILITY_REGISTRY
}

export function getRuntimeAvailability(
  id: string,
  surface: RuntimeSurface
): RuntimeAvailability | null {
  return getCapability(id)?.runtimeAvailability[surface] ?? null
}
