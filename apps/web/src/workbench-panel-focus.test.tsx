// @vitest-environment jsdom

import type React from "react"
import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"

import {
  requestWorkbenchPanelFocus,
  resetWorkbenchPanelFocusForTests,
  resolveWorkbenchPanelFocusId,
  useWorkbenchPanelFocusNonce,
} from "./workbench-panel-focus.js"
import {
  requestWorkbenchRouteIntent,
  resetWorkbenchRouteIntentsForTests,
  useWorkbenchRouteIntentNonce,
} from "./workbench-route-intent.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null

async function renderNode(node: React.ReactNode): Promise<HTMLDivElement> {
  document.body.innerHTML = '<div id="root"></div>'
  const rootElement = document.getElementById("root")
  if (!rootElement) throw new Error("Missing root element")
  const container = document.createElement("div")
  rootElement.append(container)
  await act(async () => {
    mountedRoot = ReactDOM.createRoot(container)
    mountedRoot.render(node)
  })
  return container
}

afterEach(async () => {
  if (mountedRoot) {
    await act(async () => {
      mountedRoot?.unmount()
    })
    mountedRoot = null
  }
  document.body.innerHTML = ""
  resetWorkbenchPanelFocusForTests()
  resetWorkbenchRouteIntentsForTests()
})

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

  it("keeps focus nonces isolated per target", async () => {
    function Probe({ target }: { target: string }) {
      const nonce = useWorkbenchPanelFocusNonce(target)
      return <span data-testid={target} data-nonce={nonce} />
    }
    const container = await renderNode(
      <>
        <Probe target="a" />
        <Probe target="b" />
      </>
    )
    await act(async () => {
      requestWorkbenchPanelFocus("a")
    })
    expect(container.querySelector('[data-testid="a"]')?.getAttribute("data-nonce")).not.toBe("0")
    expect(container.querySelector('[data-testid="b"]')?.getAttribute("data-nonce")).toBe("0")
    const aNonce = container.querySelector('[data-testid="a"]')?.getAttribute("data-nonce")
    await act(async () => {
      requestWorkbenchPanelFocus("b")
    })
    expect(container.querySelector('[data-testid="a"]')?.getAttribute("data-nonce")).toBe(aNonce)
    expect(container.querySelector('[data-testid="b"]')?.getAttribute("data-nonce")).not.toBe("0")
  })

  it("maps inventory detail route intents to the inventory route key", async () => {
    function Probe() {
      const nonce = useWorkbenchRouteIntentNonce("/inventory")
      return <span data-testid="inventory-intent" data-nonce={nonce} />
    }
    const container = await renderNode(<Probe />)
    await act(async () => {
      requestWorkbenchRouteIntent("/inventory/mat-1?panel=adjustment")
    })
    expect(
      container.querySelector('[data-testid="inventory-intent"]')?.getAttribute("data-nonce")
    ).not.toBeNull()
  })
})
