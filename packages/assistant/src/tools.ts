/**
 * Tool catalog of the in-product assistant.
 *
 * Only business tools are registered. The harness `CodingTools` (`read`,
 * `write`, `edit`, `bash`) are never imported and can never be installed: the
 * catalog rejects their names before a registry is built.
 *
 * Business implementations are injected by the server; this module owns the
 * catalog contract, the read-only test tool, and the name guard.
 */
import type { TSchema } from "@earendil-works/pi-ai"
import { Type } from "@earendil-works/pi-ai"
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable"
import { defineExtension, defineTool } from "@earendil-works/pi-durable"

import type {
  AssistantJsonObject,
  AssistantToolApproval,
  AssistantToolDescriptor,
  AssistantToolKind,
} from "./contracts.js"

/** The coding tools that must never be offered to the assistant model. */
export const CODING_TOOL_NAMES = ["read", "write", "edit", "bash"] as const

/**
 * Names rejected in addition to `CODING_TOOL_NAMES`: shell and file-system
 * aliases that would grant the same capability under another label.
 */
const FORBIDDEN_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...CODING_TOOL_NAMES,
  "shell",
  "exec",
  "glob",
  "grep",
  "ls",
  "apply_patch",
  "multiedit",
])

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/

export type AssistantToolMetadata = {
  /** Short human-facing name shown on approval cards. */
  readonly title: string
  readonly kind: AssistantToolKind
  /** Default: `required` for writes, `never` for reads. */
  readonly approval?: AssistantToolApproval
}

export type AssistantTool = ToolRegistration & {
  readonly title: string
  readonly kind: AssistantToolKind
  readonly approval: AssistantToolApproval
}

export type AssistantToolCatalog = {
  readonly tools: readonly AssistantTool[]
  readonly descriptors: readonly AssistantToolDescriptor[]
  /** `undefined` when the catalog is empty, so an empty extension is never installed. */
  readonly extension: Extension<ToolRegistration> | undefined
}

/** Reject a tool name that is malformed, duplicated, or a coding tool. */
export function assertAssistantToolName(name: string): void {
  if (FORBIDDEN_TOOL_NAMES.has(name.toLowerCase())) {
    throw new TypeError(
      `Assistant tools must not be named "${name}": coding tools are never registered`
    )
  }
  if (!TOOL_NAME_PATTERN.test(name)) {
    throw new TypeError(
      `Assistant tool names use a dotted lowercase namespace (for example "templates.save"), received "${name}"`
    )
  }
}

/** Define one business tool with its catalog metadata. */
export function defineAssistantTool<TParameters extends TSchema>(
  tool: ToolRegistration<TParameters> & AssistantToolMetadata
): AssistantTool {
  assertAssistantToolName(tool.name)
  const registration = defineTool(tool)
  return {
    ...registration,
    title: tool.title,
    kind: tool.kind,
    approval: tool.approval ?? (tool.kind === "write" ? "required" : "never"),
  }
}

/** Describe one tool for the model-facing and approval-facing catalog. */
export function toAssistantToolDescriptor(tool: AssistantTool): AssistantToolDescriptor {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    kind: tool.kind,
    approval: tool.approval,
    replay: tool.replay ?? "unsafe",
    parameters: tool.parameters as unknown as AssistantJsonObject,
  }
}

/**
 * Build the registry extension and descriptors of one assistant instance.
 *
 * Duplicate names are rejected here rather than silently letting the last
 * definition win inside the harness registry.
 */
export function createAssistantToolCatalog(
  tools: readonly AssistantTool[] = []
): AssistantToolCatalog {
  const seen = new Set<string>()
  for (const tool of tools) {
    assertAssistantToolName(tool.name)
    if (seen.has(tool.name)) {
      throw new TypeError(`Duplicate assistant tool name "${tool.name}"`)
    }
    seen.add(tool.name)
  }
  return {
    tools: [...tools],
    descriptors: tools.map(toAssistantToolDescriptor),
    extension:
      tools.length === 0
        ? undefined
        : defineExtension({ name: "tuckmark-assistant-tools", tools: [...tools] }),
  }
}

/**
 * Read-only tool used by the harness contract tests.
 *
 * It echoes its input and declares `replay: "safe"`, so it is the smallest
 * honest proof that tool calling works without any business side effect.
 */
export function createReadOnlyTestTool(): AssistantTool {
  return defineAssistantTool({
    name: "assistant.echo",
    title: "Echo",
    description: "Return the given text unchanged. Read-only tool used by assistant tests.",
    kind: "read",
    replay: "safe",
    parameters: Type.Object({ text: Type.String() }),
    execute: async (args) => ({
      content: [{ type: "text", text: args.text }],
    }),
  })
}
