import { describe, expect, it } from "vitest"

import { resolveWorkbenchPanelFocusId } from "./workbench-panel-focus.js"

describe("workbench panel focus targets", () => {
  it("maps system, template batch, and inventory detail panel URLs", () => {
    expect(resolveWorkbenchPanelFocusId("/system?panel=settings")).toBe("system-panel-settings")
    expect(resolveWorkbenchPanelFocusId("/system?panel=data-storage")).toBe(
      "system-panel-data-storage"
    )
    expect(resolveWorkbenchPanelFocusId("/system?panel=diagnostics")).toBe(
      "system-panel-diagnostics"
    )
    expect(resolveWorkbenchPanelFocusId("/system?panel=assistant")).toBe("system-panel-assistant")
    expect(resolveWorkbenchPanelFocusId("/system?panel=archived-templates")).toBe(
      "system-panel-archived-templates"
    )
    expect(resolveWorkbenchPanelFocusId("/templates?templateId=a&panel=batch")).toBe(
      "tm-template-batch"
    )
    expect(resolveWorkbenchPanelFocusId("/inventory/mat-1?panel=adjustment")).toBe(
      "inventory-detail-adjustment"
    )
    expect(resolveWorkbenchPanelFocusId("/inventory/mat-1?panel=bindings")).toBe(
      "inventory-detail-bindings"
    )
    expect(resolveWorkbenchPanelFocusId("/inventory/mat-1?panel=print")).toBe(
      "inventory-detail-print"
    )
  })

  it("ignores URLs without a focusable panel target", () => {
    expect(resolveWorkbenchPanelFocusId("/templates?templateId=a")).toBeNull()
    expect(resolveWorkbenchPanelFocusId("/inventory/mat-1")).toBeNull()
    expect(resolveWorkbenchPanelFocusId("/system")).toBeNull()
    expect(resolveWorkbenchPanelFocusId("/system?panel=unknown")).toBeNull()
    expect(resolveWorkbenchPanelFocusId("/")).toBeNull()
  })
})
