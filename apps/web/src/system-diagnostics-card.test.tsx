// @vitest-environment jsdom

import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"

import { SystemDiagnosticsCard } from "./system-diagnostics-card.js"

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

afterEach(async () => {
  await act(async () => {
    mountedRoot?.unmount()
  })
  mountedRoot = null
  document.body.innerHTML = ""
})

describe("system diagnostics card", () => {
  it("renders status, retention and both actions", async () => {
    document.body.innerHTML = '<div id="root"></div>'
    const host = document.getElementById("root")
    if (!host) {
      throw new Error("missing root")
    }
    await act(async () => {
      mountedRoot = ReactDOM.createRoot(host)
      mountedRoot.render(<SystemDiagnosticsCard />)
      await flush()
    })

    expect(document.body.textContent).toContain("诊断日志")
    expect(document.body.textContent).toContain("持久化模式")
    expect(document.body.textContent).toContain("保留策略")
    expect(document.body.textContent).toContain("最近错误")
    expect(document.body.textContent).toContain("导出诊断包")
    expect(document.body.textContent).toContain("清除诊断日志")
    await act(async () => {
      await flush(16)
    })

    expect(document.body.textContent).toContain("不会自动上传")
    expect(document.body.textContent).toContain("数据目录日志")
    expect(document.body.textContent).toContain("数据目录模式")

    const toggle = document.querySelector('[role="switch"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute("aria-checked")).toBe("false")
    expect(document.body.textContent).toContain("日志文件")
    expect(document.body.textContent).toContain("尚未写入")
  })

  it("asks for confirmation before clearing diagnostics", async () => {
    document.body.innerHTML = '<div id="root"></div>'
    const host = document.getElementById("root")
    if (!host) {
      throw new Error("missing root")
    }
    await act(async () => {
      mountedRoot = ReactDOM.createRoot(host)
      mountedRoot.render(<SystemDiagnosticsCard />)
      await flush()
    })

    const clearButton = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("清除诊断日志")
    )
    if (!clearButton) {
      throw new Error("missing clear button")
    }
    await act(async () => {
      clearButton.click()
      await flush()
    })
    expect(document.body.textContent).toContain("清除本机诊断日志")
    expect(document.body.textContent).toContain("不会删除模板、库存、草稿")
  })
})
