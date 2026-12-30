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

async function rerender(node: React.ReactNode): Promise<void> {
  if (!root) throw new Error("missing root")
  await act(async () => {
    root?.render(node)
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
  readonly id: string
  readonly originId: string
  readonly baseName: string
  readonly variantName: string
  readonly fullName: string
  readonly packageName: string
  readonly description: string
  readonly deviceDetails: string
  readonly evidence: readonly string[]
  readonly needsAttention: readonly string[]
  readonly instances: readonly {
    readonly designator: string
    readonly packageName: string
    readonly quantity: string
  }[]
  readonly match: AssistantNetlistCandidate["match"]
  readonly decision: string
  readonly reason: string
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

  it("merges normalized-equivalent names with a consistent match and keeps focus", async () => {
    const left = candidate({
      id: "c1",
      fullName: "10k/0402",
      match: {
        status: "new",
        materialId: null,
        currentQuantity: null,
        packageName: null,
        note: null,
      },
    })
    const right = candidate({
      id: "c2",
      fullName: "10kΩ/0402",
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
      match: {
        status: "existing",
        materialId: "material-1",
        currentQuantity: 5,
        packageName: "0402",
        note: null,
      },
    })
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch({
          items: [left, right],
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
    const merged = drafts[drafts.length - 1]?.rows[0]
    if (!merged) throw new Error("missing merged row")
    expect(merged.fullName).toBe("10kΩ/0402")
    expect(merged.match).toMatchObject({
      status: "existing",
      materialId: "material-1",
      currentQuantity: 5,
    })
    expect(document.activeElement?.getAttribute("data-netlist-row")).toBe("c1")
  })

  it("recomputes match and currentQuantity after fullName edits", async () => {
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch()}
        onConfirm={vi.fn()}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    expect(document.body.textContent).toContain("库存已有")
    expect(document.body.textContent).toContain("在库 5")
    const nameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (!(nameInput instanceof HTMLInputElement)) throw new Error("missing name input")
    await typeInto(nameInput, "20kΩ/0402")
    expect(document.body.textContent).toContain("库存没有")
    expect(document.body.textContent).not.toContain("在库 5")
    expect(drafts[drafts.length - 1]?.rows[0]?.match).toMatchObject({
      status: "new",
      materialId: null,
      currentQuantity: null,
    })
    await typeInto(nameInput, "10kΩ/0402")
    expect(document.body.textContent).toContain("库存已有")
    expect(document.body.textContent).toContain("在库 5")
    expect(drafts[drafts.length - 1]?.rows[0]?.match).toMatchObject({
      status: "existing",
      materialId: "material-1",
      currentQuantity: 5,
    })
  })

  it("blocks unresolved conflicts for both actions and allows skipping the row", async () => {
    const conflicting = candidate({
      id: "c1",
      quantity: 2,
      designators: ["R1", "R2"],
      needsAttention: ["实例值冲突：10k、20k"],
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
          value: "20k",
          packageName: "0402",
          quantity: 1,
          evidence: [],
        },
      ],
    })
    const healthy = candidate({
      id: "c2",
      fullName: "100nF/0402",
      designators: ["R3"],
      instances: [
        {
          designator: "R3",
          partName: "",
          value: "100nF",
          packageName: "0402",
          quantity: 1,
          evidence: [],
        },
      ],
      needsAttention: [],
    })
    const onConfirm = vi.fn()
    await render(
      <AssistantNetlistApproval
        batch={batch({
          items: [conflicting, healthy],
          coverage: {
            format: "enet",
            formatConfidence: 1,
            instanceCount: 3,
            componentCount: 2,
            declaredCount: 3,
            partial: false,
            unprocessed: [],
          },
        })}
        onConfirm={onConfirm}
      />
    )
    await click(buttonWithText("生成需求草稿"))
    expect(document.body.textContent).toContain("存在未解决冲突")
    await click(buttonWithText("写入库存物料"))
    expect(onConfirm).not.toHaveBeenCalled()
    const skip = document.querySelector('button[aria-label="候选 c1 跳过"]')
    if (!(skip instanceof HTMLButtonElement)) throw new Error("missing skip button")
    await click(skip)
    await click(buttonWithText("生成需求草稿"))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    const verdicts = onConfirm.mock.calls[0]?.[0] as
      | readonly { itemId: string; decision: string }[]
      | undefined
    expect(verdicts?.find((verdict) => verdict.itemId === "c1")?.decision).toBe("skip")
    expect(verdicts?.find((verdict) => verdict.itemId === "c2")?.decision).toBe("add")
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
    expect(document.body.textContent).toContain("库存没有")
  })

  it("derives fullName only from value or partName and clears it when fields are cleared", async () => {
    await render(<AssistantNetlistApproval batch={batch()} onConfirm={vi.fn()} />)
    const summary = Array.from(document.querySelectorAll("summary")).find((entry) =>
      entry.textContent?.includes("说明与证据")
    )
    if (!summary) throw new Error("missing details summary")
    await click(summary)
    const valueInput = document.querySelector('input[aria-label="候选 c1 实例 1 值"]')
    const partInput = document.querySelector('input[aria-label="候选 c1 实例 1 型号"]')
    const nameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (
      !(valueInput instanceof HTMLInputElement) ||
      !(partInput instanceof HTMLInputElement) ||
      !(nameInput instanceof HTMLInputElement)
    ) {
      throw new Error("missing inputs")
    }
    await typeInto(valueInput, "20k")
    expect(nameInput.value).toBe("20k/0402")
    await typeInto(valueInput, "")
    expect(nameInput.value).toBe("")
    await typeInto(partInput, "RC0402")
    expect(nameInput.value).toBe("RC0402")
  })

  it("focuses the first split row and clears stale conflict attention", async () => {
    const row = candidate({
      quantity: 2,
      designators: ["R1", "R2"],
      needsAttention: ["实例值冲突：10k、20k"],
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
          value: "20k",
          packageName: "0402",
          quantity: 1,
          evidence: [],
        },
      ],
    })
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch({
          items: [row],
          coverage: {
            format: "enet",
            formatConfidence: 1,
            instanceCount: 2,
            componentCount: 1,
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
    await click(buttonWithText("拆分"))
    expect(document.activeElement?.getAttribute("data-netlist-row")).toBe("c1~1")
    const latest = drafts[drafts.length - 1]
    expect(latest?.rows).toHaveLength(2)
    expect(latest?.rows[0]?.needsAttention ?? []).not.toContain("实例值冲突：10k、20k")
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

  it("recomputes a malformed stored match against current inventory", async () => {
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
    expect(document.body.textContent).toContain("库存没有")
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

  it("matches edited names against the full batch material snapshot", async () => {
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch({
          materials: [
            {
              id: "material-1",
              fullName: "10kΩ/0402",
              baseName: null,
              packageName: "0402",
              currentQuantity: 5,
              archivedAt: null,
            },
            {
              id: "material-2",
              fullName: "20kΩ/0402",
              baseName: null,
              packageName: "0402",
              currentQuantity: 12,
              archivedAt: null,
            },
          ],
        })}
        onConfirm={vi.fn()}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    expect(document.body.textContent).toContain("在库 5")
    const nameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (!(nameInput instanceof HTMLInputElement)) throw new Error("missing name input")
    await typeInto(nameInput, "20kΩ/0402")
    expect(document.body.textContent).toContain("库存已有")
    expect(document.body.textContent).toContain("在库 12")
    expect(document.body.textContent).not.toContain("在库 5")
    expect(drafts[drafts.length - 1]?.rows[0]?.match).toMatchObject({
      status: "existing",
      materialId: "material-2",
      currentQuantity: 12,
    })
  })

  it("blocks write-materials for ambiguous rows but allows create-demand", async () => {
    const onConfirm = vi.fn()
    await render(
      <AssistantNetlistApproval
        batch={batch({
          items: [
            candidate({
              match: {
                status: "ambiguous",
                materialId: null,
                currentQuantity: null,
                packageName: null,
                note: "库存中存在已归档同名物料：10kΩ/0402。请先恢复该物料，或改用其他名称。",
              },
            }),
          ],
          materials: [
            {
              id: "material-archived",
              fullName: "10kΩ/0402",
              baseName: null,
              packageName: "0402",
              currentQuantity: 5,
              archivedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        })}
        onConfirm={onConfirm}
      />
    )
    await click(buttonWithText("写入库存物料"))
    expect(document.body.textContent).toContain("库存匹配存在歧义")
    expect(onConfirm).not.toHaveBeenCalled()
    await click(buttonWithText("生成需求草稿"))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    const verdicts = onConfirm.mock.calls[0]?.[0] as readonly { action?: string }[] | undefined
    expect(verdicts?.[0]?.action).toBe("create-demand")
  })

  it("adopts a restored initial draft without clobbering active typing", async () => {
    const restoredDraft = {
      rows: [
        {
          id: "c1",
          originId: "c1",
          baseName: "",
          variantName: "",
          match: {
            status: "existing",
            materialId: "material-1",
            currentQuantity: 5,
            packageName: "0402",
            note: null,
          },
          needsAttention: [],
          evidence: [],
          fullName: "RESTORED/0402",
          packageName: "0402",
          description: "描述A",
          deviceDetails: "细节A",
          quantity: "1",
          designators: "R1",
          instances: [
            {
              id: "instance-1",
              designator: "R1",
              partName: "",
              value: "10k",
              packageName: "0402",
              quantity: "1",
              evidence: [],
            },
          ],
          inboundQuantity: "",
          decision: "add",
          reason: "",
        },
      ],
      partialConfirmed: true,
    }
    await render(
      <AssistantNetlistApproval batch={batch()} initialDraft={null} onConfirm={vi.fn()} />
    )
    let nameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (!(nameInput instanceof HTMLInputElement)) throw new Error("missing name input")
    expect(nameInput.value).toBe("10kΩ/0402")
    await rerender(
      <AssistantNetlistApproval batch={batch()} initialDraft={restoredDraft} onConfirm={vi.fn()} />
    )
    nameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (!(nameInput instanceof HTMLInputElement)) throw new Error("missing name input")
    expect(nameInput.value).toBe("RESTORED/0402")

    await render(
      <AssistantNetlistApproval batch={batch()} initialDraft={null} onConfirm={vi.fn()} />
    )
    const typedInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (!(typedInput instanceof HTMLInputElement)) throw new Error("missing name input")
    await typeInto(typedInput, "TYPED/0402")
    await rerender(
      <AssistantNetlistApproval batch={batch()} initialDraft={restoredDraft} onConfirm={vi.fn()} />
    )
    expect(typedInput.value).toBe("TYPED/0402")
  })

  it("reconstructs instances from designators when a stored draft has none", async () => {
    const row = candidate({ quantity: 2, designators: ["R1", "R2"] })
    await render(
      <AssistantNetlistApproval
        batch={batch({ items: [row] })}
        initialDraft={{
          rows: [
            {
              id: "c1",
              originId: "c1",
              baseName: "",
              variantName: "",
              match: {
                status: "existing",
                materialId: "material-1",
                currentQuantity: 5,
                packageName: "0402",
                note: null,
              },
              needsAttention: [],
              evidence: [],
              fullName: "10kΩ/0402",
              packageName: "0402",
              description: "描述A",
              deviceDetails: "细节A",
              quantity: "2",
              designators: "R1, R2",
              instances: [],
              inboundQuantity: "",
              decision: "add",
              reason: "",
            },
          ],
          partialConfirmed: true,
        }}
        onConfirm={vi.fn()}
      />
    )
    const summary = Array.from(document.querySelectorAll("summary")).find((entry) =>
      entry.textContent?.includes("说明与证据")
    )
    if (!summary) throw new Error("missing details summary")
    await click(summary)
    const designators = Array.from(
      document.querySelectorAll('input[aria-label*="实例"][aria-label$="位号"]')
    ) as HTMLInputElement[]
    expect(designators.map((input) => input.value)).toEqual(["R1", "R2"])
    const quantities = Array.from(
      document.querySelectorAll('input[aria-label*="实例"][aria-label$="数量"]')
    ) as HTMLInputElement[]
    expect(quantities.map((input) => input.value)).toEqual(["1", "1"])
  })

  it("clears the row package when all instance packages are cleared", async () => {
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch()}
        onConfirm={vi.fn()}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    const summary = Array.from(document.querySelectorAll("summary")).find((entry) =>
      entry.textContent?.includes("说明与证据")
    )
    if (!summary) throw new Error("missing details summary")
    await click(summary)
    const instancePackage = document.querySelector('input[aria-label="候选 c1 实例 1 封装"]')
    if (!(instancePackage instanceof HTMLInputElement)) throw new Error("missing package input")
    await typeInto(instancePackage, "")
    const rowPackage = document.querySelector('input[aria-label="候选 c1 封装"]')
    if (!(rowPackage instanceof HTMLInputElement)) throw new Error("missing row package input")
    expect(rowPackage.value).toBe("")
    expect(drafts[drafts.length - 1]?.rows[0]?.packageName).toBe("")
  })

  it("clears instance packages when the top-level package is cleared", async () => {
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch()}
        onConfirm={vi.fn()}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    const summary = Array.from(document.querySelectorAll("summary")).find((entry) =>
      entry.textContent?.includes("说明与证据")
    )
    if (!summary) throw new Error("missing details summary")
    await click(summary)
    const rowPackage = document.querySelector('input[aria-label="候选 c1 封装"]')
    if (!(rowPackage instanceof HTMLInputElement)) throw new Error("missing row package input")
    await typeInto(rowPackage, "")
    const instancePackage = document.querySelector('input[aria-label="候选 c1 实例 1 封装"]')
    if (!(instancePackage instanceof HTMLInputElement)) throw new Error("missing package input")
    expect(instancePackage.value).toBe("")
    expect(drafts[drafts.length - 1]?.rows[0]?.instances[0]?.packageName).toBe("")
  })

  it("restores instance packages when the row package is retyped after clearing", async () => {
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch()}
        onConfirm={vi.fn()}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    const summary = Array.from(document.querySelectorAll("summary")).find((entry) =>
      entry.textContent?.includes("说明与证据")
    )
    if (!summary) throw new Error("missing details summary")
    await click(summary)
    const rowPackage = document.querySelector('input[aria-label="候选 c1 封装"]')
    const instancePackage = document.querySelector('input[aria-label="候选 c1 实例 1 封装"]')
    if (
      !(rowPackage instanceof HTMLInputElement) ||
      !(instancePackage instanceof HTMLInputElement)
    ) {
      throw new Error("missing package inputs")
    }
    await typeInto(rowPackage, "")
    await typeInto(rowPackage, "0")
    await typeInto(rowPackage, "06")
    await typeInto(rowPackage, "0603")
    expect(instancePackage.value).toBe("0603")
    expect(drafts[drafts.length - 1]?.rows[0]?.instances[0]?.packageName).toBe("0603")
  })

  it("recomputes a restored draft match against the current material snapshot", async () => {
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch({
          materials: [
            {
              id: "material-archived",
              fullName: "10kΩ/0402",
              baseName: null,
              packageName: "0402",
              currentQuantity: 5,
              archivedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        })}
        initialDraft={{
          rows: [
            {
              id: "c1",
              originId: "c1",
              baseName: "",
              variantName: "",
              match: {
                status: "existing",
                materialId: "material-1",
                currentQuantity: 5,
                packageName: "0402",
                note: null,
              },
              needsAttention: [],
              evidence: [],
              fullName: "10kΩ/0402",
              packageName: "0402",
              description: "描述A",
              deviceDetails: "细节A",
              quantity: "1",
              designators: "R1",
              instances: [
                {
                  id: "instance-1",
                  designator: "R1",
                  partName: "",
                  value: "10k",
                  packageName: "0402",
                  quantity: "1",
                  evidence: [],
                },
              ],
              inboundQuantity: "",
              decision: "add",
              reason: "",
            },
          ],
          partialConfirmed: true,
        }}
        onConfirm={vi.fn()}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    expect(drafts[drafts.length - 1]?.rows[0]?.match.status).toBe("ambiguous")
  })

  it("restores a skipped row with no instances instead of discarding the draft", async () => {
    const drafts: { rows: readonly DraftRow[] }[] = []
    await render(
      <AssistantNetlistApproval
        batch={batch()}
        initialDraft={{
          rows: [
            {
              id: "c1",
              originId: "c1",
              baseName: "",
              variantName: "",
              match: {
                status: "existing",
                materialId: "material-1",
                currentQuantity: 5,
                packageName: "0402",
                note: null,
              },
              needsAttention: [],
              evidence: [],
              fullName: "10kΩ/0402",
              packageName: "",
              description: "描述A",
              deviceDetails: "细节A",
              quantity: "0",
              designators: "",
              instances: [],
              inboundQuantity: "",
              decision: "skip",
              reason: "不需要",
            },
          ],
          partialConfirmed: true,
        }}
        onConfirm={vi.fn()}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    expect(drafts[drafts.length - 1]?.rows[0]?.decision).toBe("skip")
    expect(drafts[drafts.length - 1]?.rows[0]?.reason).toBe("不需要")
  })

  it("carries the merged row origin and base/variant metadata when identity switches", async () => {
    const left = candidate({
      id: "c1",
      fullName: "10k/0402",
      baseName: "OLD-BASE",
      variantName: "OLD-VAR",
      match: {
        status: "new",
        materialId: null,
        currentQuantity: null,
        packageName: null,
        note: null,
      },
    })
    const right = candidate({
      id: "c2",
      fullName: "10kΩ/0402",
      baseName: "ROW-BASE",
      variantName: "ROW-VAR",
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
      match: {
        status: "existing",
        materialId: "material-2",
        currentQuantity: 12,
        packageName: "0402",
        note: null,
      },
    })
    const drafts: { rows: readonly DraftRow[] }[] = []
    const onConfirm = vi.fn()
    await render(
      <AssistantNetlistApproval
        batch={batch({
          items: [left, right],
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
        onConfirm={onConfirm}
        onDraftChange={(draft) => {
          drafts.push(draft)
        }}
      />
    )
    await click(buttonWithText("合并到上一行", true))
    const merged = drafts[drafts.length - 1]?.rows[0]
    expect(merged).toMatchObject({
      fullName: "10kΩ/0402",
      originId: "c2",
      baseName: "ROW-BASE",
      variantName: "ROW-VAR",
    })
    await click(buttonWithText("生成需求草稿"))
    const verdicts = onConfirm.mock.calls[0]?.[0] as
      | readonly { itemId: string; rowId?: string; edits?: { fullName?: string } }[]
      | undefined
    expect(verdicts?.find((verdict) => verdict.itemId === "c2")).toMatchObject({
      rowId: "c1",
      edits: { fullName: "10kΩ/0402" },
    })
  })
})
