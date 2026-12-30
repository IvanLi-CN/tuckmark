// @vitest-environment jsdom

import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"

import { Combobox } from "./combobox.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const OPTIONS = [
  { label: "deepseek/deepseek-v4.1-flash-1017", value: "a" },
  { label: "deepseek/deepseek-v4.1-flash-1017-free", value: "b" },
  { label: "gpt-4.1-mini", value: "c" },
]

let root: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

async function render(value: string): Promise<HTMLInputElement> {
  document.body.innerHTML = '<div id="root"></div>'
  const container = document.getElementById("root")
  if (!container) throw new Error("missing root")
  const onChange = () => undefined
  await act(async () => {
    root = ReactDOM.createRoot(container)
    root.render(<Combobox value={value} options={OPTIONS} onValueChange={onChange} />)
    await flush()
  })
  const input = document.querySelector("input[role='combobox']")
  if (!(input instanceof HTMLInputElement)) throw new Error("missing combobox input")
  return input
}

function optionLabels(): string[] {
  return [...document.querySelectorAll("[role='option']")].map(
    (element) => element.textContent?.trim() ?? ""
  )
}

async function press(input: HTMLInputElement, key: string): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
    await flush()
  })
}

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("Combobox", () => {
  it("lists every option when opened with a selected value", async () => {
    const input = await render("deepseek/deepseek-v4.1-flash-1017")
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
      await flush()
    })
    await act(async () => {
      await flush()
    })
    expect(optionLabels()).toEqual(OPTIONS.map((option) => option.label))
  })

  it("filters only after the input changes", async () => {
    const input = await render("deepseek/deepseek-v4.1-flash-1017")
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
      await flush()
    })
    expect(optionLabels()).toHaveLength(3)

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    await act(async () => {
      setter?.call(input, "gpt")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await flush()
    })
    expect(optionLabels()).toEqual(["gpt-4.1-mini"])
  })

  it("points aria-activedescendant at the active option", async () => {
    const input = await render("")
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
      await flush()
    })
    const options = [...document.querySelectorAll("[role='option']")]
    expect(options).toHaveLength(3)
    for (const option of options) {
      expect(option.id).toBeTruthy()
    }
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id)

    await press(input, "ArrowDown")
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]?.id)
    expect(document.getElementById(options[1]?.id ?? "")?.textContent?.trim()).toBe(
      OPTIONS[1]?.label
    )

    await press(input, "ArrowDown")
    expect(input.getAttribute("aria-activedescendant")).toBe(options[2]?.id)

    await press(input, "Escape")
    expect(input.hasAttribute("aria-activedescendant")).toBe(false)
  })
})
