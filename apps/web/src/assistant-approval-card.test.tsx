// @vitest-environment jsdom

import type { AssistantApproval, AssistantApprovalItemVerdict } from "@tuckmark/assistant"
import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

import { AssistantApprovalCard } from "./assistant-approval-card.js"

// React only batches act() updates when this flag is set on the global object.
const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

async function render(node: React.ReactNode): Promise<void> {
  document.body.innerHTML = '<div id="root"></div>'
  const host = document.getElementById("root")
  if (!host) {
    throw new Error("Missing root element")
  }
  await act(async () => {
    mountedRoot = ReactDOM.createRoot(host)
    mountedRoot.render(node)
    await flush()
  })
}

/** Re-render the same tree, so component state and refs survive the update. */
async function rerender(node: React.ReactNode): Promise<void> {
  await act(async () => {
    mountedRoot?.render(node)
    await flush()
  })
}

async function press(element: Element, init: KeyboardEventInit): Promise<void> {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
    )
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
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  if (!setter) {
    throw new Error("Missing input value setter")
  }
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    await flush()
  })
}

function rowButton(index: number): HTMLButtonElement {
  const node = document.querySelector('[data-row-index="' + index + '"] button')
  if (!(node instanceof HTMLButtonElement)) {
    throw new Error("Missing row " + index)
  }
  return node
}

function reasonInput(index: number): HTMLInputElement {
  const node = document.querySelector('input[aria-label="第 ' + (index + 1) + ' 项理由"]')
  if (!(node instanceof HTMLInputElement)) {
    throw new Error("Missing reason input " + index)
  }
  return node
}

function tallyText(): string {
  const node = document.querySelector("[data-assistant-batch-tally]")
  return (node?.textContent ?? "").replace(/\s+/gu, " ").trim()
}

const ITEM_NAMES = [
  ["TPS62933DRLR", "SOT-583"],
  ["TPD4E05U06DQAR", "USON-10"],
  ["CH412K", "SOT-363"],
  ["TPS7A2033PDBVR", "SOT23-5"],
  ["M24C64-FMC6TG", "DFN-8"],
  ["TPS25200DRVR", "WSON-6"],
  ["TPS62933DRLR", "SOT-583"],
] as const

function batchApproval(count = 3): AssistantApproval {
  return {
    id: "approval-1",
    conversationId: "conversation-1",
    turnId: "turn-1",
    tool: "inventory_import_materials",
    title: "批量保存物料",
    summary: `订单数据 (3).xlsx · ${count} 项`,
    inputDigest: "sha256:abc",
    status: "pending",
    createdAt: 1,
    expiresAt: Date.now() + 7_200_000,
    preview: null,
    batch: {
      kind: "inventory-import",
      source: "订单数据 (3).xlsx",
      items: Array.from({ length: count }, (_, index) => {
        const [label, detail] = ITEM_NAMES[index % ITEM_NAMES.length] ?? ["物料", "SOT-23"]
        return {
          id: `item-${index}`,
          label,
          detail,
          fields: { fullName: label, packageName: detail },
        }
      }),
    },
  }
}

function netlistApproval(partial = false): AssistantApproval {
  return {
    id: "approval-netlist",
    conversationId: "conversation-1",
    turnId: "turn-1",
    tool: "inventory_netlist_candidates",
    title: "网表候选审核",
    summary: "控制板 · 1 个候选 / 2 个实例",
    inputDigest: "sha256:netlist",
    status: "pending",
    createdAt: 1,
    expiresAt: Date.now() + 7_200_000,
    preview: null,
    batch: {
      kind: "netlist-candidates",
      source: "board.enet",
      name: "控制板",
      buildQuantity: 1,
      coverage: {
        format: "enet",
        formatConfidence: 1,
        instanceCount: 2,
        componentCount: 1,
        declaredCount: 2,
        partial,
        unprocessed: partial ? ["line 3"] : [],
      },
      warnings: [],
      items: [
        {
          id: "c1",
          fullName: "10kΩ/0402",
          baseName: "",
          variantName: "",
          packageName: "0402",
          description: "",
          deviceDetails: "",
          quantity: 2,
          designators: ["R1", "R2"],
          needsAttention: [],
          evidence: ["board.enet · line 1-2"],
          match: {
            status: "existing",
            materialId: "material-1",
            currentQuantity: 10,
            packageName: "0402",
            note: null,
          },
        },
      ],
    },
  }
}

afterEach(() => {
  mountedRoot?.unmount()
  mountedRoot = null
  document.body.innerHTML = ""
  localStorage.clear()
})

describe("assistant approval card batch triage", () => {
  it("lists every row instead of the empty artifact preview", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval()} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    expect(document.querySelectorAll("[data-row-index]")).toHaveLength(3)
    expect(document.body.textContent).not.toContain("此审批没有预览 artifact")
    expect(tallyText()).toBe("添加 3 · 跳过 0 · 有问题 0")
    expect(
      document.querySelector('[data-assistant-approval-batch="inventory-import"]')
    ).not.toBeNull()
  })

  it("shows the approval execution target", async () => {
    const approval = { ...batchApproval(), target: "DEVD" }
    await render(
      <AssistantApprovalCard approval={approval} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    expect(document.body.textContent).toContain("DEVD")
    await rerender(
      <AssistantApprovalCard
        approval={{ ...approval, target: "浏览器本地" }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    )
    expect(document.body.textContent).toContain("浏览器本地")
  })

  it("triages rows by keyboard and submits the verdicts", async () => {
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard approval={batchApproval()} onConfirm={onConfirm} onCancel={vi.fn()} />
    )
    await press(rowButton(0), { key: "2" })
    expect(tallyText()).toBe("添加 2 · 跳过 1 · 有问题 0")
    await typeInto(reasonInput(0), "重复型号")
    await press(reasonInput(0), { key: "Escape" })
    await press(rowButton(0), { key: "j" })
    expect(
      document
        .querySelector('[data-assistant-approval-batch="inventory-import"]')
        ?.getAttribute("data-assistant-batch-cursor")
    ).toBe("1")
    await press(rowButton(1), { key: "3" })
    expect(tallyText()).toBe("添加 1 · 跳过 1 · 有问题 1")
    await typeInto(reasonInput(1), "封装不符")
    await press(reasonInput(1), { key: "Enter", metaKey: true })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0]?.[1]).toEqual([
      { itemId: "item-0", decision: "skip", reason: "重复型号" },
      { itemId: "item-1", decision: "problem", reason: "封装不符" },
      { itemId: "item-2", decision: "add", reason: null },
    ])
  })

  it("expands a row to every field that will be written", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval()} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    await click(rowButton(0))
    const text = document.body.textContent ?? ""
    expect(text).toContain("fullName")
    expect(text).toContain("TPS62933DRLR")
    expect(text).toContain("SOT-583")
  })

  it("cancels a batch without submitting verdicts", async () => {
    const onCancel = vi.fn()
    await render(
      <AssistantApprovalCard approval={batchApproval()} onConfirm={vi.fn()} onCancel={onCancel} />
    )
    const cancel = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "取消"
    )
    if (!cancel) {
      throw new Error("Missing cancel button")
    }
    await click(cancel)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it("switches to a table once the batch passes five rows", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval(6)} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    expect(document.querySelector("table")).not.toBeNull()
    expect(document.querySelector('[data-assistant-batch-layout="table"]')).not.toBeNull()
    expect(document.querySelectorAll("li[data-row-index]")).toHaveLength(0)
    expect(document.querySelectorAll("tr[data-row-index]")).toHaveLength(6)
    expect(tallyText()).toBe("添加 6 · 跳过 0 · 有问题 0")
  })

  it("keeps the card layout at five rows", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval(5)} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    expect(document.querySelector("table")).toBeNull()
    expect(document.querySelectorAll("li[data-row-index]")).toHaveLength(5)
  })

  it("triages table rows by keyboard and submits their verdicts", async () => {
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard approval={batchApproval(6)} onConfirm={onConfirm} onCancel={vi.fn()} />
    )
    await press(rowButton(0), { key: "3" })
    await typeInto(reasonInput(0), "封装与型号不符")
    await press(reasonInput(0), { key: "Escape" })
    await press(rowButton(0), { key: "j" })
    expect(
      document
        .querySelector('[data-assistant-approval-batch="inventory-import"]')
        ?.getAttribute("data-assistant-batch-cursor")
    ).toBe("1")
    await press(rowButton(1), { key: "2" })
    expect(tallyText()).toBe("添加 4 · 跳过 1 · 有问题 1")
    await press(rowButton(1), { key: "Enter", metaKey: true })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    const verdicts = onConfirm.mock.calls[0]?.[1] ?? []
    expect(verdicts).toHaveLength(6)
    expect(verdicts[0]).toEqual({
      itemId: "item-0",
      decision: "problem",
      reason: "封装与型号不符",
    })
    expect(verdicts[1]).toEqual({ itemId: "item-1", decision: "skip", reason: null })
    expect(verdicts[5]).toEqual({ itemId: "item-5", decision: "add", reason: null })
  })

  it("leaves an IME composition key to the input", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval(6)} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    await press(rowButton(0), { key: "3" })
    // A Chinese IME commits a candidate with Enter while isComposing is set;
    // treating that as navigation would swallow the commit and jump rows.
    await press(reasonInput(0), { key: "Enter", isComposing: true })
    expect(
      document
        .querySelector('[data-assistant-approval-batch="inventory-import"]')
        ?.getAttribute("data-assistant-batch-cursor")
    ).toBe("0")
  })

  it("closes the full view on Escape", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval(6)} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    const entry = document.querySelector("[data-assistant-batch-open-full]")
    if (!(entry instanceof HTMLElement)) {
      throw new Error("Missing full view entry")
    }
    await click(entry)
    const full = document.querySelector('[data-assistant-batch-surface="full"]')
    if (!(full instanceof HTMLElement)) {
      throw new Error("Missing full surface")
    }
    await press(full, { key: "Escape" })
    expect(document.querySelector('[data-assistant-batch-surface="full"]')).toBeNull()
  })

  it("triages rows from the full view", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval(6)} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    const entry = document.querySelector("[data-assistant-batch-open-full]")
    if (!(entry instanceof HTMLElement)) {
      throw new Error("Missing full view entry")
    }
    await click(entry)
    const full = document.querySelector('[data-assistant-batch-surface="full"]')
    if (!(full instanceof HTMLElement)) {
      throw new Error("Missing full surface")
    }
    // The full view is the same draft, so its own shortcuts must still triage.
    await press(full, { key: "3" })
    expect(tallyText()).toBe("添加 5 · 跳过 0 · 有问题 1")
  })

  it("accepts another confirm after a failed attempt hands the card back", async () => {
    const onConfirm = vi.fn()
    const card = (busy: boolean) => (
      <AssistantApprovalCard
        approval={batchApproval(6)}
        busy={busy}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    )
    await render(card(false))
    await press(rowButton(1), { key: "Enter", metaKey: true })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    // The parent starts the write, it fails, and the approval stays pending.
    await rerender(card(true))
    await rerender(card(false))
    await press(rowButton(1), { key: "Enter", metaKey: true })
    expect(onConfirm).toHaveBeenCalledTimes(2)
  })

  it("expands a table row to every field that will be written", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval(6)} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    await click(rowButton(0))
    const text = document.body.textContent ?? ""
    expect(text).toContain("fullName")
    expect(text).toContain("packageName")
    expect(text).toContain("SOT-583")
  })

  it("opens a full view that lists every field of every row", async () => {
    await render(
      <AssistantApprovalCard approval={batchApproval(6)} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    const entry = document.querySelector("[data-assistant-batch-open-full]")
    if (!(entry instanceof HTMLElement)) {
      throw new Error("Missing full view entry")
    }
    await click(entry)
    const full = document.querySelector('[data-assistant-batch-layout="full"]')
    expect(full).not.toBeNull()
    expect(full?.querySelectorAll("tr[data-row-index]")).toHaveLength(6)
    const text = (full?.textContent ?? "").replace(/\s+/gu, " ")
    expect(text).toContain("写入字段")
    expect(text).toContain("fullName")
    for (const [label, detail] of ITEM_NAMES.slice(0, 6)) {
      expect(text).toContain(label)
      expect(text).toContain(detail)
    }
  })

  it("shares triage state between the card and the full view", async () => {
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard approval={batchApproval(6)} onConfirm={onConfirm} onCancel={vi.fn()} />
    )
    await press(rowButton(0), { key: "3" })
    await typeInto(reasonInput(0), "封装与型号不符")
    const entry = document.querySelector("[data-assistant-batch-open-full]")
    if (!(entry instanceof HTMLElement)) {
      throw new Error("Missing full view entry")
    }
    await click(entry)
    const fullSurface = document.querySelector('[data-assistant-batch-surface="full"]')
    const fullReason = fullSurface?.querySelector('input[aria-label="第 1 项理由"]')
    expect(fullReason instanceof HTMLInputElement ? fullReason.value : null).toBe("封装与型号不符")
    const skip = fullSurface?.querySelector('button[aria-label="第 1 项标记为跳过"]')
    if (!(skip instanceof HTMLElement)) {
      throw new Error("Missing full view decision button")
    }
    await click(skip)
    const submit = Array.from(fullSurface?.querySelectorAll("button") ?? []).find((button) =>
      button.textContent?.startsWith("确认导入")
    )
    if (!submit) {
      throw new Error("Missing full view submit")
    }
    await click(submit)
    expect(onConfirm.mock.calls[0]?.[1]?.[0]).toEqual({
      itemId: "item-0",
      decision: "skip",
      reason: "封装与型号不符",
    })
  })

  it("renders netlist candidates and submits an independent action", async () => {
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard
        approval={netlistApproval()}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    )
    const fullNameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    expect(fullNameInput instanceof HTMLInputElement ? fullNameInput.value : null).toBe("10kΩ/0402")
    expect(document.body.textContent).toContain("库存已有")
    const demandButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("生成需求草稿")
    )
    if (!demandButton) throw new Error("Missing netlist action")
    await click(demandButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0]?.[1]?.[0]).toMatchObject({
      itemId: "c1",
      decision: "add",
      action: "create-demand",
      edits: {
        fullName: "10kΩ/0402",
        quantity: 2,
        designators: ["R1", "R2"],
      },
    })
  })

  it("requires explicit acknowledgement for partial netlist results", async () => {
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard
        approval={netlistApproval(true)}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    )
    const demandButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("生成需求草稿")
    )
    if (!demandButton) throw new Error("Missing netlist action")
    await click(demandButton)
    expect(onConfirm).not.toHaveBeenCalled()
    const checkbox = document.querySelector('input[type="checkbox"]')
    if (!(checkbox instanceof HTMLInputElement)) throw new Error("Missing partial checkbox")
    await click(checkbox)
    await click(demandButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it("splits one candidate into distinct rows and submits both", async () => {
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard
        approval={netlistApproval()}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    )
    const splitButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("拆分")
    )
    if (!splitButton) throw new Error("Missing split button")
    await click(splitButton)
    const nameInputs = Array.from(document.querySelectorAll('input[aria-label$="fullName"]'))
    expect(nameInputs).toHaveLength(2)
    const secondName = nameInputs[1]
    if (!(secondName instanceof HTMLInputElement)) throw new Error("Missing split name input")
    await typeInto(secondName, "10kΩ/0402-2")
    const demandButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("生成需求草稿")
    )
    if (!demandButton) throw new Error("Missing netlist action")
    await click(demandButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    const verdicts = (onConfirm.mock.calls[0]?.[1] ?? []) as readonly AssistantApprovalItemVerdict[]
    expect(verdicts).toHaveLength(2)
    expect(verdicts[0]).toMatchObject({ itemId: "c1", decision: "add", action: "create-demand" })
    expect(verdicts[0]?.rowId).not.toBe(verdicts[1]?.rowId)
    expect(verdicts.map((verdict) => verdict.edits?.designators)).toEqual([["R1"], ["R2"]])
    expect(verdicts.map((verdict) => verdict.edits?.quantity)).toEqual([1, 1])
  })

  it("marks a merged-away candidate as skipped so it is not written twice", async () => {
    const base = netlistApproval()
    if (!base.batch || base.batch.kind !== "netlist-candidates") {
      throw new Error("missing netlist batch")
    }
    const first = base.batch.items[0]
    if (!first) throw new Error("missing netlist candidate")
    const approval: AssistantApproval = {
      ...base,
      batch: {
        ...base.batch,
        items: [
          first,
          {
            ...first,
            id: "c2",
            designators: ["R3"],
            quantity: 1,
          },
        ],
      },
    }
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard approval={approval} onConfirm={onConfirm} onCancel={vi.fn()} />
    )
    const mergeButton = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("合并到上一行") && !button.disabled
    )
    if (!mergeButton) throw new Error("Missing merge button")
    await click(mergeButton)
    const demandButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("生成需求草稿")
    )
    if (!demandButton) throw new Error("Missing netlist action")
    await click(demandButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    const verdicts = onConfirm.mock.calls[0]?.[1] ?? []
    expect(verdicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemId: "c1",
          decision: "add",
          edits: expect.objectContaining({ designators: ["R1", "R2", "R3"], quantity: 3 }),
        }),
        expect.objectContaining({ itemId: "c2", decision: "skip", reason: "已合并到上一行" }),
      ])
    )
  })

  it("paginates a thousand candidates without rendering every row", async () => {
    const base = netlistApproval()
    if (base.batch?.kind !== "netlist-candidates") {
      throw new Error("missing netlist batch")
    }
    const template = base.batch.items[0]
    if (!template) throw new Error("missing netlist candidate")
    const items = Array.from({ length: 1_000 }, (_, index) => ({
      ...template,
      id: `c${index + 1}`,
      designators: [`R${index + 1}`],
      quantity: 1,
      instances: [
        {
          designator: `R${index + 1}`,
          partName: "",
          value: "10k",
          packageName: "0402",
          quantity: 1,
          evidence: [],
        },
      ],
    }))
    const approval: AssistantApproval = {
      ...base,
      batch: {
        ...base.batch,
        coverage: {
          ...base.batch.coverage,
          instanceCount: 1_000,
          componentCount: 1_000,
          declaredCount: 1_000,
        },
        items,
      },
    }
    await render(
      <AssistantApprovalCard approval={approval} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    expect(document.querySelectorAll("[data-netlist-row]")).toHaveLength(20)
    expect(document.body.textContent).toContain("共 1000 条")
    const next = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("下一页")
    )
    if (!next) throw new Error("Missing next page button")
    await click(next)
    expect(document.body.textContent).toContain("第 2 / 50 页")
  })

  it("expands designator-level instances and submits instance edits", async () => {
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard
        approval={netlistApproval()}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    )
    const details = Array.from(document.querySelectorAll("summary")).find((entry) =>
      entry.textContent?.includes("说明与证据")
    )
    if (!details) throw new Error("Missing instance details")
    await click(details)
    const valueInput = document.querySelector('input[aria-label="候选 c1 实例 1 值"]')
    const quantityInput = document.querySelector('input[aria-label="候选 c1 实例 1 数量"]')
    if (!(valueInput instanceof HTMLInputElement) || !(quantityInput instanceof HTMLInputElement)) {
      throw new Error("Missing instance inputs")
    }
    await typeInto(valueInput, "100k")
    await typeInto(quantityInput, "2")
    const demandButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("生成需求草稿")
    )
    if (!demandButton) throw new Error("Missing netlist action")
    await click(demandButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    const verdicts = onConfirm.mock.calls[0]?.[1] ?? []
    expect(verdicts[0]).toMatchObject({
      itemId: "c1",
      edits: {
        quantity: 3,
        designators: ["R1", "R2"],
        instances: [
          expect.objectContaining({ designator: "R1", value: "100k", quantity: 2 }),
          expect.objectContaining({ designator: "R2", quantity: 1 }),
        ],
      },
    })
  })

  it("triages and submits netlist candidates from the keyboard", async () => {
    const base = netlistApproval()
    if (!base.batch || base.batch.kind !== "netlist-candidates") {
      throw new Error("missing netlist batch")
    }
    const first = base.batch.items[0]
    if (!first) throw new Error("missing netlist candidate")
    const approval: AssistantApproval = {
      ...base,
      batch: {
        ...base.batch,
        items: [first, { ...first, id: "c2", designators: ["R3"], quantity: 1 }],
      },
    }
    const onConfirm = vi.fn()
    await render(
      <AssistantApprovalCard approval={approval} onConfirm={onConfirm} onCancel={vi.fn()} />
    )
    const firstRow = document.querySelector('[data-netlist-row="c1"]')
    const decision = firstRow?.querySelector("button")
    if (!(decision instanceof HTMLButtonElement)) throw new Error("Missing first row button")
    decision.focus()
    await press(decision, { key: "2" })
    await press(decision, { key: "j" })
    expect(
      document.activeElement?.closest("[data-netlist-row]")?.getAttribute("data-netlist-row")
    ).toBe("c2")
    await press(decision, { key: "Enter", metaKey: true })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0]?.[1]?.[0]).toMatchObject({
      itemId: "c1",
      decision: "skip",
      action: "create-demand",
    })
  })

  it("retains netlist edits after failure and retries with them", async () => {
    const base = netlistApproval()
    const key = `tuckmark.assistant.netlist-review.${base.id}`
    localStorage.setItem(
      key,
      JSON.stringify({
        rows: [
          {
            id: "c1",
            originId: "c1",
            baseName: "",
            variantName: "",
            match: {
              status: "existing",
              materialId: "material-1",
              currentQuantity: 10,
              packageName: "0402",
              note: null,
            },
            needsAttention: [],
            evidence: ["board.enet · line 1-2"],
            fullName: "EDITED/0402",
            packageName: "0402",
            description: "",
            deviceDetails: "",
            quantity: "2",
            designators: "R1, R2",
            inboundQuantity: "",
            decision: "add",
            reason: "",
          },
        ],
        partialConfirmed: true,
      })
    )
    const failed: AssistantApproval = {
      ...base,
      status: "failed",
      result: { status: "error", code: "tool-error", message: "Data revision changed" },
    }
    const onRetry = vi.fn()
    await render(
      <AssistantApprovalCard
        approval={failed}
        onConfirm={vi.fn()}
        onRetry={onRetry}
        onCancel={vi.fn()}
      />
    )
    const nameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    expect(nameInput instanceof HTMLInputElement ? nameInput.value : null).toBe("EDITED/0402")
    expect(document.body.textContent).toContain("候选与编辑已保留")
    expect(
      Array.from(document.querySelectorAll("button")).some((button) =>
        button.textContent?.includes("取消")
      )
    ).toBe(false)
    const retryButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("重新提交生成需求草稿")
    )
    if (!retryButton) throw new Error("Missing retry action")
    await click(retryButton)
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onRetry.mock.calls[0]?.[1]?.[0]).toMatchObject({
      itemId: "c1",
      rowId: "c1",
      decision: "add",
      action: "create-demand",
      edits: { fullName: "EDITED/0402" },
    })
    expect(localStorage.getItem(key)).not.toBeNull()

    await rerender(
      <AssistantApprovalCard
        approval={{ ...base, status: "confirmed", result: { status: "ok", data: "{}" } }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    )
    expect(localStorage.getItem(key)).toBeNull()
  })

  it("loads and reports netlist drafts through the assistant store callback", async () => {
    const base = netlistApproval()
    const reviewDraft = {
      rows: [
        {
          id: "c1",
          originId: "c1",
          baseName: "",
          variantName: "",
          match: {
            status: "existing",
            materialId: "material-1",
            currentQuantity: 10,
            packageName: "0402",
            note: null,
          },
          needsAttention: [],
          evidence: [],
          fullName: "STORE-DRAFT/0402",
          packageName: "0402",
          description: "",
          deviceDetails: "",
          quantity: "2",
          designators: "R1, R2",
          inboundQuantity: "",
          decision: "add",
          reason: "",
        },
      ],
      partialConfirmed: true,
    }
    const onReviewDraftChange = vi.fn()
    await render(
      <AssistantApprovalCard
        approval={{ ...base, reviewDraft }}
        onConfirm={vi.fn()}
        onReviewDraftChange={onReviewDraftChange}
        onCancel={vi.fn()}
      />
    )
    const input = document.querySelector('input[aria-label="候选 c1 fullName"]')
    if (!(input instanceof HTMLInputElement)) throw new Error("Missing name input")
    expect(input.value).toBe("STORE-DRAFT/0402")
    await typeInto(input, "STORE-EDITED/0402")
    expect(onReviewDraftChange).toHaveBeenCalled()
    const lastCall = onReviewDraftChange.mock.calls[onReviewDraftChange.mock.calls.length - 1]
    expect(lastCall?.[1]).toMatchObject({
      partialConfirmed: true,
      rows: [expect.objectContaining({ fullName: "STORE-EDITED/0402" })],
    })
    expect(localStorage.getItem(`tuckmark.assistant.netlist-review.${base.id}`)).toBeNull()
  })

  it("shows a retrying approval as in progress without retry or confirm actions", async () => {
    const approval: AssistantApproval = { ...netlistApproval(), status: "retrying" }
    const onRetry = vi.fn()
    await render(
      <AssistantApprovalCard
        approval={approval}
        onConfirm={vi.fn()}
        onRetry={onRetry}
        onCancel={vi.fn()}
      />
    )
    expect(document.body.textContent).toContain("重试中")
    const buttonLabels = Array.from(document.querySelectorAll("button")).map(
      (button) => button.textContent ?? ""
    )
    expect(buttonLabels.some((label) => label.includes("重新提交"))).toBe(false)
    expect(buttonLabels.some((label) => label.includes("批准并保存"))).toBe(false)
    expect(buttonLabels.some((label) => label.includes("取消"))).toBe(false)
    expect(document.body.textContent).not.toContain("操作失败")
  })

  it("renders malicious netlist candidate content as inert text", async () => {
    const base = netlistApproval()
    if (!base.batch || base.batch.kind !== "netlist-candidates") {
      throw new Error("missing netlist batch")
    }
    const candidate = base.batch.items[0]
    if (!candidate) throw new Error("missing netlist candidate")
    const approval: AssistantApproval = {
      ...base,
      batch: {
        ...base.batch,
        items: [
          {
            ...candidate,
            fullName: '<img src="https://evil.test/pixel.png" onerror="alert(1)">',
            description: '<script>alert("SENTINEL-SCRIPT")</script>',
            evidence: ['<iframe src="https://evil.test/frame"></iframe>'],
          },
        ],
      },
    }

    await render(
      <AssistantApprovalCard approval={approval} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )
    const fullNameInput = document.querySelector('input[aria-label="候选 c1 fullName"]')
    expect(fullNameInput instanceof HTMLInputElement ? fullNameInput.value : null).toContain("<img")
    const details = Array.from(document.querySelectorAll("summary")).find((entry) =>
      entry.textContent?.includes("说明与证据")
    )
    if (!details) throw new Error("missing evidence details")
    await click(details)
    expect(document.body.textContent).toContain('<script>alert("SENTINEL-SCRIPT")</script>')
    expect(document.querySelector("img")).toBeNull()
    expect(document.querySelector("script")).toBeNull()
    expect(document.querySelector("iframe")).toBeNull()
  })
})
