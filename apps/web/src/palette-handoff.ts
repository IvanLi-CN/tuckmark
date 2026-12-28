import type { UserTemplatePackage } from "../../../packages/core/src/web.js"

export type PaletteHandoffTarget = "template-import" | "system-data-storage"

export type PaletteTemplatePackagePayload = {
  readonly kind: "template-package"
  readonly fileName: string
  readonly templatePackage: UserTemplatePackage
}

export type PaletteSystemDataStoragePayload = {
  readonly kind: "system-data-storage"
  readonly fileName: string
}

export type PaletteHandoffPayload = PaletteTemplatePackagePayload | PaletteSystemDataStoragePayload

export type PaletteHandoffState = {
  readonly requestId: string
  readonly capabilityId: string
  readonly target: PaletteHandoffTarget
  readonly payload: PaletteHandoffPayload
  readonly createdAt: number
}

let currentHandoff: PaletteHandoffState | null = null
const listeners = new Set<() => void>()

function notifyHandoffListeners(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function subscribePaletteHandoff(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function createPaletteRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `palette-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export function setPaletteHandoff(
  input: Omit<PaletteHandoffState, "createdAt">
): PaletteHandoffState {
  currentHandoff = { ...input, createdAt: Date.now() }
  notifyHandoffListeners()
  return currentHandoff
}

export function peekPaletteHandoff(target?: PaletteHandoffTarget): PaletteHandoffState | null {
  if (!currentHandoff) {
    return null
  }
  return target && currentHandoff.target !== target ? null : currentHandoff
}

/** Consume the pending handoff exactly once for its target surface. */
export function takePaletteHandoff(target: PaletteHandoffTarget): PaletteHandoffState | null {
  if (!currentHandoff || currentHandoff.target !== target) {
    return null
  }
  const consumed = currentHandoff
  currentHandoff = null
  notifyHandoffListeners()
  return consumed
}

export function clearPaletteHandoff(): void {
  if (!currentHandoff) {
    return
  }
  currentHandoff = null
  notifyHandoffListeners()
}

export function resetPaletteHandoffForTests(): void {
  currentHandoff = null
  notifyHandoffListeners()
}
