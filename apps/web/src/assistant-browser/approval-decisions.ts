import type { AssistantApprovalItemVerdict } from "@tuckmark/assistant"

/**
 * Verdicts travel from the approval card to the tool that runs right after it.
 *
 * The AI SDK resumes the stream with the original tool input, so the per-row
 * decisions cannot ride inside it. They are keyed by tool call id here, set by
 * `confirmApproval` and read by the batch tool.
 *
 * The map is memory-only: a reload or a new page loses it. Losing verdicts must
 * never turn into "write every row", so the reader stays a plain read and the
 * batch tool drops the entry only after the write completed.
 */
const pendingVerdicts = new Map<string, readonly AssistantApprovalItemVerdict[]>()

export function setApprovalVerdicts(
  toolCallId: string,
  verdicts: readonly AssistantApprovalItemVerdict[]
): void {
  pendingVerdicts.set(toolCallId, verdicts)
}

/** The verdicts of one tool call, or null when this page never saw them. */
export function peekApprovalVerdicts(
  toolCallId: string
): readonly AssistantApprovalItemVerdict[] | null {
  return pendingVerdicts.get(toolCallId) ?? null
}

/** Drop the verdicts of a tool call once its write has been applied. */
export function clearApprovalVerdicts(toolCallId: string): void {
  pendingVerdicts.delete(toolCallId)
}
