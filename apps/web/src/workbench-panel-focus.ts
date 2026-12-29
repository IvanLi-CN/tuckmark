import React from "react"

type PanelFocusRequest = {
  readonly targetId: string
  readonly nonce: number
}

let pendingFocus: PanelFocusRequest | null = null
let focusNonce = 0
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Request focus for a canonical workbench panel after navigation. A nonce makes
 * repeated handoffs to the same URL observable to the mounted route.
 */
export function requestWorkbenchPanelFocus(targetId: string): void {
  focusNonce += 1
  pendingFocus = { targetId, nonce: focusNonce }
  notify()
}

export function useWorkbenchPanelFocusNonce(targetId: string | null): number {
  return React.useSyncExternalStore(
    subscribe,
    () => (targetId && pendingFocus?.targetId === targetId ? pendingFocus.nonce : 0),
    () => 0
  )
}

export function resolveWorkbenchPanelFocusId(target: string): string | null {
  let url: URL
  try {
    url = new URL(target, "https://tuckmark.local")
  } catch {
    return null
  }
  const pathname = url.pathname.replace(/\/+$/u, "") || "/"
  const panel = url.searchParams.get("panel")
  if (pathname === "/system") {
    switch (panel) {
      case "settings":
        return "system-panel-settings"
      case "data-storage":
        return "system-panel-data-storage"
      case "diagnostics":
        return "system-panel-diagnostics"
      case "assistant":
        return "system-panel-assistant"
      case "archived-templates":
        return "system-panel-archived-templates"
      default:
        return null
    }
  }
  if (pathname === "/templates" && panel === "batch") {
    return "tm-template-batch"
  }
  if (pathname.startsWith("/inventory/")) {
    switch (panel) {
      case "adjustment":
        return "inventory-detail-adjustment"
      case "bindings":
        return "inventory-detail-bindings"
      case "print":
        return "inventory-detail-print"
      default:
        return null
    }
  }
  return null
}

export function resetWorkbenchPanelFocusForTests(): void {
  pendingFocus = null
  focusNonce = 0
  notify()
}
