import React from "react"

const intentNonces = new Map<string, number>()
let nextIntentNonce = 0
const listeners = new Set<() => void>()

function normalizePathname(pathname: string): string {
  const normalized = pathname.replace(/\/+$/u, "") || "/"
  // Detail routes consume route-level intents (for example /inventory/:id
  // and /inventory share the inventory route intent).
  if (normalized.startsWith("/inventory/")) {
    return "/inventory"
  }
  return normalized
}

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
 * Record an in-app navigation for routes whose state is derived from the URL.
 * The per-pathname nonce lets a route reapply the same URL after local state
 * diverged, without waking routes for unrelated pathnames.
 */
export function requestWorkbenchRouteIntent(target: string): void {
  let url: URL
  try {
    url = new URL(target, "https://tuckmark.local")
  } catch {
    return
  }
  nextIntentNonce += 1
  intentNonces.set(normalizePathname(url.pathname), nextIntentNonce)
  notify()
}

export function useWorkbenchRouteIntentNonce(pathname: string): number | null {
  const normalized = normalizePathname(pathname)
  return React.useSyncExternalStore(
    subscribe,
    () => intentNonces.get(normalized) ?? null,
    () => null
  )
}

export function resetWorkbenchRouteIntentsForTests(): void {
  nextIntentNonce = 0
  intentNonces.clear()
  notify()
}
