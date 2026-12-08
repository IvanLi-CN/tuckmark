import { assertCanvasDraftGeneration } from "./canvas-draft-generation.js"
import { resolveRuntimeStorage, runtimeStorageKey } from "./demo/runtime-storage.js"
import type { CanvasDraftDocument, CanvasDraftSource } from "./types.js"

const STORAGE_KEY = "tuckmark.canvas-ephemeral-drafts.v1"

export type EphemeralCanvasDraft = {
  source: CanvasDraftSource
  document: CanvasDraftDocument
  updatedAt: string
}

let fallbackDrafts = new Map<string, EphemeralCanvasDraft>()

function sourceKey(source: CanvasDraftSource): string {
  return source.kind === "user-template"
    ? `user:${source.templateId}`
    : `${source.kind}:${source.presetId}`
}

function readStoredDrafts(): Map<string, EphemeralCanvasDraft> {
  const storage = resolveRuntimeStorage()
  const raw = storage?.getItem(runtimeStorageKey(STORAGE_KEY))
  if (!raw) {
    return new Map(fallbackDrafts)
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EphemeralCanvasDraft>
    return new Map(
      Object.entries(parsed).filter(([, entry]) => Boolean(entry?.source && entry.document))
    )
  } catch {
    return new Map(fallbackDrafts)
  }
}

function writeStoredDrafts(drafts: Map<string, EphemeralCanvasDraft>): void {
  fallbackDrafts = new Map(drafts)
  try {
    resolveRuntimeStorage()?.setItem(
      runtimeStorageKey(STORAGE_KEY),
      JSON.stringify(Object.fromEntries(drafts))
    )
  } catch {
    // Storage quota or a denied origin must not break canvas autosave; the
    // in-memory fallback still serves the current session.
  }
}

export function recordEphemeralCanvasDraft(
  draft: EphemeralCanvasDraft,
  options?: { expectedGeneration?: number }
): void {
  assertCanvasDraftGeneration(draft.source, options?.expectedGeneration)
  const drafts = readStoredDrafts()
  drafts.set(sourceKey(draft.source), draft)
  writeStoredDrafts(drafts)
}

export function listEphemeralCanvasDrafts(): EphemeralCanvasDraft[] {
  return Array.from(readStoredDrafts().values())
}

export function clearEphemeralCanvasDraft(source: CanvasDraftSource): void {
  const drafts = readStoredDrafts()
  drafts.delete(sourceKey(source))
  writeStoredDrafts(drafts)
}

export function clearEphemeralCanvasDrafts(): void {
  fallbackDrafts = new Map()
  resolveRuntimeStorage()?.removeItem(runtimeStorageKey(STORAGE_KEY))
}
