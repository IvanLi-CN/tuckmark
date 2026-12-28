import { CAPABILITY_REGISTRY, getCapability } from "@tuckmark/core/capabilities"
import { describe, expect, it } from "vitest"

import {
  PALETTE_ALL_ACTIONS,
  PALETTE_CONTEXT_HANDOFFS,
  PALETTE_FILE_HANDOFFS,
  PALETTE_FORBIDDEN_INLINE_CAPABILITIES,
  PALETTE_HANDOFF_CAPABILITY_IDS,
  PALETTE_TOP_LEVEL_ACTIONS,
  type PaletteActionDefinition,
} from "./catalog.js"

const VALID_KINDS: Record<string, true> = {
  navigate: true,
  search: true,
  run: true,
  handoff: true,
  launchAI: true,
}

function expectRegisteredAction(action: PaletteActionDefinition): void {
  const capability = getCapability(action.capabilityId)
  expect(capability, `missing capability for ${action.id}`).toBeDefined()
  expect(capability?.effect).toBe(action.effect)
  expect(capability?.surfaces.palette).toBe(action.mode)
  expect(VALID_KINDS[action.kind]).toBe(true)
}

describe("command palette catalog", () => {
  it("maps every action to a registered capability with matching effect and palette mode", () => {
    expect(PALETTE_TOP_LEVEL_ACTIONS.length).toBeGreaterThan(0)
    for (const action of PALETTE_ALL_ACTIONS) {
      expectRegisteredAction(action)
    }
    expect(new Set(PALETTE_ALL_ACTIONS.map((action) => action.id)).size).toBe(
      PALETTE_ALL_ACTIONS.length
    )
  })

  it("keeps the top-level v1 action catalog complete and launch-limited", () => {
    const ids = new Set(PALETTE_TOP_LEVEL_ACTIONS.map((action) => action.id))
    for (const id of [
      "nav-home",
      "nav-templates",
      "nav-canvas",
      "nav-inventory",
      "nav-system",
      "open-assistant",
      "device-refresh",
      "device-probe",
      "device-drawer",
      "print-current",
      "template-import",
      "new-material",
      "open-template-archive",
      "open-inventory-archive",
      "open-app-settings",
      "open-data-storage",
      "open-diagnostics",
      "open-ai-settings",
      "ask-assistant",
    ]) {
      expect(ids.has(id), `missing top-level action ${id}`).toBe(true)
    }
    const confirmActions = PALETTE_TOP_LEVEL_ACTIONS.filter((action) => action.mode === "confirm")
    expect(confirmActions.map((action) => action.capabilityId)).toEqual(["print.single_preview"])
    const launchActions = PALETTE_TOP_LEVEL_ACTIONS.filter((action) => action.kind === "launchAI")
    expect(launchActions.map((action) => action.capabilityId)).toEqual(["assistant.conversation"])
    expect(
      PALETTE_TOP_LEVEL_ACTIONS.filter((action) => action.id === "ask-assistant")
    ).toHaveLength(1)
  })

  it("covers every palette handoff capability with a catalog entry or the documented reuse", () => {
    const handoffCapabilities = CAPABILITY_REGISTRY.filter(
      (capability) => capability.surfaces.palette === "handoff"
    ).map((capability) => capability.id)
    const catalogIds = new Set([
      ...PALETTE_HANDOFF_CAPABILITY_IDS,
      ...PALETTE_CONTEXT_HANDOFFS.map((action) => action.capabilityId),
      ...PALETTE_FILE_HANDOFFS.map((action) => action.capabilityId),
    ])
    for (const id of handoffCapabilities) {
      if (id === "template.save") {
        // Reuses the canvas-edit and template-import targets; no extra row.
        continue
      }
      expect(catalogIds.has(id), `missing handoff catalog entry for ${id}`).toBe(true)
    }
    for (const action of [...PALETTE_CONTEXT_HANDOFFS, ...PALETTE_FILE_HANDOFFS]) {
      expect(action.kind).toBe("handoff")
      expect(action.mode).toBe("handoff")
      expect(action.context).toBeDefined()
    }
  })

  it("never mirrors forbidden inline capabilities or complex writes", () => {
    const forbidden = new Set<string>(PALETTE_FORBIDDEN_INLINE_CAPABILITIES)
    for (const action of PALETTE_ALL_ACTIONS) {
      expect(forbidden.has(action.capabilityId)).toBe(false)
      if (action.kind === "handoff") {
        continue
      }
      if (action.effect === "write" || action.effect === "destructive") {
        expect(["launchAI", "run", "navigate", "search"]).toContain(action.kind)
        if (action.kind === "launchAI") {
          expect(action.capabilityId).toBe("assistant.conversation")
        } else {
          expect(action.mode).toBe("direct")
        }
      }
    }
  })
})
