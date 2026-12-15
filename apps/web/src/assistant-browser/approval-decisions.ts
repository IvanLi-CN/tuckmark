import type { AssistantApprovalItemVerdict } from "@tuckmark/assistant"

/**
 * Verdicts travel from the approval card to the tool that runs right after it.
 *
 * The AI SDK resumes the stream with the original tool input, so the per-row
 * decisions cannot ride inside it. They are keyed by tool call id here, set by
 * `confirmApproval` and consumed once by the batch tool.
 */
const pendingVerdicts = new Map<string, readonly AssistantApprovalItemVerdict[]>()

export function setApprovalVerdicts(
  toolCallId: string,
  verdicts: readonly AssistantApprovalItemVerdict[]
): void {
  pendingVerdicts.set(toolCallId, verdicts)
}

/** Read and clear the verdicts of one tool call; a second call sees none. */
export function takeApprovalVerdicts(
  toolCallId: string
): readonly AssistantApprovalItemVerdict[] | null {
  const verdicts = pendingVerdicts.get(toolCallId)
  if (verdicts === undefined) {
    return null
  }
  pendingVerdicts.delete(toolCallId)
  return verdicts
}
