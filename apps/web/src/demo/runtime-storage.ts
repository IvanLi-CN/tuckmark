import { isDemoRuntimeMode } from "../runtime-data-mode.js"

type StorageLike = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">

const DEMO_KEY_PREFIX = "tuckmark.demo."

/**
 * Demo and runtime share one storage mechanism but never one namespace. Demo
 * keeps the cross-tab behaviour the product relies on (draft handoff, generation
 * counters) while every demo key stays under `tuckmark.demo.`, so a demo session
 * can neither read nor overwrite real product data.
 */
export function resolveRuntimeStorage(): StorageLike | null {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return null
  }
  return window.localStorage
}

export function runtimeStorageKey(key: string): string {
  if (!isDemoRuntimeMode()) {
    return key
  }
  // `tuckmark.sync-state.v1` and `tuckmark:canvas-draft:v1:x` both move into
  // `tuckmark.demo.` / `tuckmark.demo:`; already-namespaced keys are left alone.
  if (key.startsWith("tuckmark.demo.") || key.startsWith("tuckmark.demo:")) {
    return key
  }
  if (key.startsWith("tuckmark.")) {
    return `${DEMO_KEY_PREFIX}${key.slice("tuckmark.".length)}`
  }
  if (key.startsWith("tuckmark:")) {
    return `tuckmark.demo:${key.slice("tuckmark:".length)}`
  }
  return `${DEMO_KEY_PREFIX}${key}`
}

/**
 * Demo may use IndexedDB, but only through its own demo namespaces, so a demo
 * session keeps the same cross-tab behaviour as the product while never reading
 * or writing a runtime database.
 */
export function resolveRuntimeIndexedDbName(runtimeName: string, demoName: string): string {
  return isDemoRuntimeMode() ? demoName : runtimeName
}

export function isRuntimeIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined"
}
