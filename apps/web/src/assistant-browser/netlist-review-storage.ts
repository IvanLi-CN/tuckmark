const NETLIST_REVIEW_STORAGE_PREFIX = "tuckmark.assistant.netlist-review."

export function netlistReviewStorageKey(approvalId: string): string {
  return `${NETLIST_REVIEW_STORAGE_PREFIX}${approvalId}`
}

export function clearNetlistReviewDraft(approvalId: string | undefined): void {
  if (!approvalId) return
  try {
    if (typeof localStorage === "undefined") return
    localStorage.removeItem(netlistReviewStorageKey(approvalId))
  } catch {
    // Storage cleanup must never block the approval flow.
  }
}

export function clearAllNetlistReviewDrafts(): void {
  try {
    if (typeof localStorage === "undefined") return
    const keys: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key?.startsWith(NETLIST_REVIEW_STORAGE_PREFIX)) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
  } catch {
    // Ignore storage cleanup failures; the drafts are non-critical UI state.
  }
}
