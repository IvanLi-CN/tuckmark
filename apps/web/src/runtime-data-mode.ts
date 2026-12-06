import type { AppMode } from "./types.js"

/**
 * Single source of truth for the Web runtime mode. `demo` is installed by the
 * bootstrap gate before the app tree renders, so readers must never fall back to
 * re-parsing the URL: a scene change inside the SPA keeps its demo runtime.
 */
let runtimeDataMode: AppMode | null = null

export function setRuntimeDataMode(mode: AppMode | null): void {
  runtimeDataMode = mode
}

export function isDemoRuntimeMode(): boolean {
  return runtimeDataMode === "demo"
}

export function getRuntimeDataMode(): AppMode | null {
  return runtimeDataMode
}

/** Test seam: forget the installed mode without touching storage. */
export function resetRuntimeDataModeForTest(): void {
  runtimeDataMode = null
}
