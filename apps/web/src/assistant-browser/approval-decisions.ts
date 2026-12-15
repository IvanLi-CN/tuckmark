import type { AssistantApprovalItemVerdict } from "@tuckmark/assistant"

/**
 * Verdicts travel from the approval card to the tool that runs right after it.
 *
 * The AI SDK resumes the stream with the original tool input, so the per-row
 * decisions cannot ride inside it. They are keyed by tool call id here, set by
 * `confirmApproval` and read by the batch tool.
 *
 * The map is memory-only: a reload or a new page loses it. Losing verdicts must
 * never turn into "write every row", so reading claims the entry: it is removed
 * as it is handed out, and the batch tool cannot apply the same approval twice.
 * A failed batch is not replayed either — rows before the failure are already
 * stored, so another attempt needs a fresh approval.
 */
const pendingVerdicts = new Map<string, readonly AssistantApprovalItemVerdict[]>()

export function setApprovalVerdicts(
  toolCallId: string,
  verdicts: readonly AssistantApprovalItemVerdict[]
): void {
  pendingVerdicts.set(toolCallId, verdicts)
}

/**
 * Claim the verdicts of one tool call, or null when this page never saw them.
 *
 * The entry is deleted as it is read, so two executions of the same tool call
 * cannot both see the batch and write the same rows.
 */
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
