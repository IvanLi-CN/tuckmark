// @vitest-environment jsdom

import type { AssistantNetlistBatch, AssistantNetlistCandidate } from "@tuckmark/assistant"
import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

import { AssistantNetlistApproval } from "./assistant-netlist-approval.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

async function render(node: React.ReactNode): Promise<void> {
  document.body.innerHTML = '<div id="root"></div>'
  const container = document.getElementById("root")
  if (!container) throw new Error("missing root")
  await act(async () => {
    root = ReactDOM.createRoot(container)
    root.render(node)
    await flush()
  })
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    ;(element as HTMLElement).click()
    await flush()
  })
}

async function typeInto(element: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  if (!setter) throw new Error("missing input setter")
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    await flush()
  })
}

function buttonWithText(text: string, enabledOnly = false): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll("button")).find(
    (entry) => entry.textContent?.includes(text) && (!enabledOnly || !entry.disabled)
  )
  if (!(button instanceof HTMLButtonElement)) throw new Error(`missing button ${text}`)
  return button
}

function candidate(overrides: Partial<AssistantNetlistCandidate> = {}): AssistantNetlistCandidate {
  return {
    id: "c1",
    fullName: "10kΩ/0402",
    baseName: "",
    variantName: "",
    packageName: "0402",
    description: "描述A",
    deviceDetails: "细节A",
    quantity: 1,
    designators: ["R1"],
    instances: [
      {
        designator: "R1",
        partName: "",
        value: "10k",
        packageName: "0402",
        quantity: 1,
        evidence: ["board.enet · line 1"],
      },
    ],
    needsAttention: ["需确认A"],
    evidence: ["board.enet · line 1"],
    match: {
      status: "existing",
      materialId: "material-1",
      currentQuantity: 5,
      packageName: "0402",
      note: "备注A",
    },
    ...overrides,
  }
}

function batch(overrides: Partial<AssistantNetlistBatch> = {}): AssistantNetlistBatch {
  return {
    kind: "netlist-candidates",
    source: "board.enet",
    name: "控制板",
    buildQuantity: 1,
    coverage: {
      format: "enet",
      formatConfidence: 1,
      instanceCount: 1,
      componentCount: 1,
      declaredCount: 1,
      partial: false,
      unprocessed: [],
    },
    warnings: [],
    items: [candidate()],
    ...overrides,
  }
}

type DraftRow = {
  readonly fullName: string
  readonly packageName: string
  readonly description: string
  readonly deviceDetails: string
  readonly evidence: readonly string[]
  readonly needsAttention: readonly string[]
  readonly match: AssistantNetlistCandidate["match"]
}

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("AssistantNetlistApproval", () => {
  it("blocks split when an inbound quantity is set", async () => {
    const row = candidate({
      quantity: 2,
      designators: ["R1", "R2"],
      instances: [
        {
          designator: "R1",
          partName: "",
          value: "10k",
          packageName: "0402",
          quantity: 1,
          evidence: [],
        },
        {
          designator: "R2",
          partName: "",
          value: "10k",
          packageName: "0402",
          quantity: 1,
          evidence: [],
        },
      ],
    })
    await render(<AssistantNetlistApproval batch={batch({ items: [row] })} onConfirm={vi.fn()} />)
    const inbound = document.querySelector('input[aria-label="候选 c1 入库数量"]')
    if (!(inbound instanceof HTMLInputElement)) throw new Error("missing inbound input")
    await typeInto(inbound, "5")
    await click(buttonWithText("拆分"))
    expect(document.body.textContent).toContain("拆分失败")
    expect(document.querySelectorAll('input[aria-label$="fullName"]')).toHaveLength(1)
  })

  it("unions metadata when merging rows and blocks conflicting names", async () => {
    const second = candidate({
      id: "c2",
      designators: ["R2"],
      instances: [
        {
          designator: "R2",
          partName: "",
          value: "10k",
          packageName: "0402",
          quantity: 1,
          evidence: ["board.enet · line 2"],
        },
      ],
      description: "描述B",
      deviceDetails: "细节B",
      evidence: ["board.enet · line 2"],
      needsAttention: ["需确认B"],
      match: {
        status: "existing",
        materialId: "material-1",
        currentQuantity: 5,
        packageName: "0402",
        note: "备注B",
      },
    })
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch({
          items: [candidate(), second],
          coverage: {
            format: "enet",
            formatConfidence: 1,
            instanceCount: 2,
            componentCount: 2,
            declaredCount: 2,
            partial: false,
            unprocessed: [],
          },
        })}
        onConfirm={vi.fn()}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    await click(buttonWithText("合并到上一行", true))
    const latest = drafts[drafts.length - 1]
    const merged = latest?.rows[0]
    if (!merged) throw new Error("missing merged row")
    expect(latest?.rows).toHaveLength(1)
    expect(merged.fullName).toBe("10kΩ/0402")
    expect(merged.packageName).toBe("0402")
    expect(merged.description).toContain("描述A")
    expect(merged.description).toContain("描述B")
    expect(merged.deviceDetails).toContain("细节A")
    expect(merged.deviceDetails).toContain("细节B")
    expect(merged.evidence).toEqual(
      expect.arrayContaining(["board.enet · line 1", "board.enet · line 2"])
    )
    expect(merged.needsAttention).toEqual(expect.arrayContaining(["需确认A", "需确认B"]))
    expect(merged.match.note).toBe("备注A；备注B")

    const conflicting = candidate({ id: "c2", fullName: "100nF/0402", designators: ["R2"] })
    await render(
      <AssistantNetlistApproval
        batch={batch({
          items: [candidate(), conflicting],
          coverage: {
            format: "enet",
            formatConfidence: 1,
            instanceCount: 2,
            componentCount: 2,
            declaredCount: 2,
            partial: false,
            unprocessed: [],
          },
        })}
        onConfirm={vi.fn()}
      />
    )
    await click(buttonWithText("合并到上一行", true))
    expect(document.body.textContent).toContain("合并失败")
    expect(document.querySelectorAll('input[aria-label$="fullName"]')).toHaveLength(2)
  })

  it("syncs fullName when an instance edit matches the normalized name", async () => {
    await render(<AssistantNetlistApproval batch={batch()} onConfirm={vi.fn()} />)
    const summary = Array.from(document.querySelectorAll("summary")).find((entry) =>
      entry.textContent?.includes("说明与证据")
    )
    if (!summary) throw new Error("missing details summary")
    await click(summary)
    const valueInput = document.querySelector('input[aria-label="候选 c1 实例 1 值"]')
    if (!(valueInput instanceof HTMLInputElement)) throw new Error("missing value input")
    await typeInto(valueInput, "20k")
    const nameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (!(nameInput instanceof HTMLInputElement)) throw new Error("missing name input")
    expect(nameInput.value).toBe("20k/0402")
  })

  it("labels reviewed and coverage counts separately in the header", async () => {
    await render(
      <AssistantNetlistApproval
        batch={batch({
          items: [
            candidate(),
            candidate({
              id: "c2",
              designators: ["R2"],
              instances: [
                {
                  designator: "R2",
                  partName: "",
                  value: "10k",
                  packageName: "0402",
                  quantity: 1,
                  evidence: [],
                },
              ],
            }),
          ],
          coverage: {
            format: "enet",
            formatConfidence: 1,
            instanceCount: 5,
            componentCount: 3,
            declaredCount: 5,
            partial: false,
            unprocessed: [],
          },
        })}
        onConfirm={vi.fn()}
      />
    )
    const text = (document.body.textContent ?? "").replace(/\s+/gu, " ")
    expect(text).toContain("审核 2 个候选 / 2 个实例")
    expect(text).toContain("覆盖 3 个候选 / 5 个实例")
  })

  it("falls back safely when a stored match is malformed", async () => {
    await render(
      <AssistantNetlistApproval
        batch={batch()}
        onConfirm={vi.fn()}
        initialDraft={{
          rows: [
            {
              id: "c1",
              originId: "c1",
              baseName: "",
              variantName: "",
              match: { status: "bogus", materialId: 42, currentQuantity: "many" },
              needsAttention: [],
              evidence: [],
              fullName: "EDITED/0402",
              packageName: "0402",
              description: "",
              deviceDetails: "",
              quantity: "1",
              designators: "R1",
              inboundQuantity: "",
              decision: "add",
              reason: "",
            },
          ],
          partialConfirmed: true,
        }}
      />
    )
    const nameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (!(nameInput instanceof HTMLInputElement)) throw new Error("missing name input")
    expect(nameInput.value).toBe("EDITED/0402")
    expect(document.body.textContent).toContain("库存已有")
  })

  it("advertises both Control and Meta keyboard shortcuts", async () => {
    await render(<AssistantNetlistApproval batch={batch()} onConfirm={vi.fn()} />)
    const shortcuts = document
      .querySelector(".tm-netlist-review")
      ?.getAttribute("aria-keyshortcuts")
    expect(shortcuts).toContain("Control+Enter")
    expect(shortcuts).toContain("Meta+Enter")
    expect(shortcuts).toContain("Shift+Control+Enter")
    expect(shortcuts).toContain("Shift+Meta+Enter")
  })
})
