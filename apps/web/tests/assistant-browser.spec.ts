import { expect, test } from "@playwright/test"

import { startProvider } from "./fixtures/browser-assistant-provider.js"
import { startToolProvider } from "./fixtures/browser-assistant-tool-provider.js"

async function saveProvider(
  page: import("@playwright/test").Page,
  baseUrl: string,
  apiKey: string,
  model = "demo"
): Promise<void> {
  await page.getByLabel("baseUrl").fill(baseUrl)
  await page.getByLabel("模型", { exact: true }).fill(model)
  await page.getByLabel("API Key").fill(apiKey)
  await page.getByRole("button", { name: "保存配置" }).click()
  await expect(page.getByText("已配置").first()).toBeVisible()
}

test.describe("browser assistant BYOK and CORS", () => {
  test("stores the key in IndexedDB and streams from a CORS provider", async ({ page }) => {
    const provider = await startProvider({ cors: true })
    try {
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-secret")
      // The key is stored, not echoed: React writes the field's value as a DOM
      // property, so reading the page source would not prove this.
      await expect(page.getByLabel("API Key")).toHaveValue("")
      await page.getByRole("button", { name: "刷新模型" }).click()
      await expect(page.getByText("已加载 2 个上游模型")).toBeVisible()
      await page.getByLabel("展开模型选项").click()
      await expect(page.getByRole("option", { name: "demo-mini" })).toBeVisible()
      const stored = await page.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("tuckmark-assistant")
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        const transaction = database.transaction("provider", "readonly")
        const request = transaction.objectStore("provider").get("config")
        return await new Promise<{ apiKey?: string } | null>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result ?? null)
          request.onerror = () => reject(request.error)
        })
      })
      expect(stored?.apiKey).toBe("e2e-secret")
      expect(await page.content()).not.toContain("e2e-secret")
      const bundleText = await page.evaluate(async () => {
        const sources = Array.from(document.querySelectorAll("script[src]")).map(
          (element) => (element as HTMLScriptElement).src
        )
        const texts = await Promise.all(
          sources.map(async (source) => await (await fetch(source)).text())
        )
        return texts.join("")
      })
      expect(bundleText).not.toContain("e2e-secret")
      await page.getByRole("button", { name: "打开助手" }).click()
      await page.getByLabel("助手消息").fill("ping")
      await page.getByRole("button", { name: "发送", exact: true }).click()
      await expect(page.getByText("pong")).toBeVisible({ timeout: 15_000 })
      expect(provider.requests.some((entry) => entry.authorization === "Bearer e2e-secret")).toBe(
        true
      )
      // The server port is configurable, so the expected origin comes from the
      // page under test instead of a hard-coded one.
      const pageOrigin = new URL(page.url()).origin
      expect(provider.requests.some((entry) => entry.origin === pageOrigin)).toBe(true)
    } finally {
      await provider.close()
    }
  })

  test("reports a provider that rejects browser CORS", async ({ page }) => {
    const provider = await startProvider({ cors: false })
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-cors-secret")
      await page.getByRole("button", { name: "测试连接" }).click()
      await expect(page.getByText("浏览器无法连接 provider。")).toBeVisible({ timeout: 10_000 })
      // The card always renders its own "provider 必须允许浏览器 CORS" alert, so
      // only the diagnosis hint proves the failure was classified as CORS.
      await expect(page.getByText(/网络不可达/u).first()).toBeVisible()
    } finally {
      await provider.close()
    }
  })
})

async function sendToAssistant(page: import("@playwright/test").Page, text: string): Promise<void> {
  await page.getByRole("button", { name: "打开助手" }).click()
  await page.getByLabel("助手消息").fill(text)
  await page.getByRole("button", { name: "发送", exact: true }).click()
}

test.describe("browser assistant approvals", () => {
  test("approves templates.save and writes the browser-local template", async ({ page }) => {
    const provider = await startToolProvider("templates_save")
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-template-secret")
      await sendToAssistant(page, "创建一个 E2E 标签")
      await expect(page.locator('[data-assistant-approval-preview="ready"]')).toBeVisible({
        timeout: 15_000,
      })
      await expect(page.locator('[data-assistant-approval-preview="ready"] img')).toBeVisible({
        timeout: 15_000,
      })
      await page.getByRole("button", { name: "批准并保存" }).click()
      await expect(page.getByText("saved")).toBeVisible({ timeout: 15_000 })
      await page.goto("/templates")
      await expect(page.getByText("E2E Label").first()).toBeVisible({ timeout: 15_000 })
    } finally {
      await provider.close()
    }
  })

  test("keeps a confirmed approval after a reload", async ({ page }) => {
    const provider = await startToolProvider("templates_save")
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-approval-reload-secret")
      await sendToAssistant(page, "创建一个 E2E 标签")
      await page.getByRole("button", { name: "批准并保存" }).click()
      await expect(page.getByText("saved")).toBeVisible({ timeout: 15_000 })
      await page.reload()
      await page.getByRole("button", { name: "打开助手" }).click()
      await expect(page.getByText("已确认").first()).toBeVisible({ timeout: 15_000 })
      await expect(page.getByRole("button", { name: "批准并保存" })).toHaveCount(0)
    } finally {
      await provider.close()
    }
  })

  test("approves inventory.saveMaterial and writes the browser-local inventory", async ({
    page,
  }) => {
    const provider = await startToolProvider("inventory_save_material")
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-inventory-secret")
      await sendToAssistant(page, "创建 E2E 物料")
      await page.getByRole("button", { name: "批准并保存" }).click()
      await expect(page.getByText("saved")).toBeVisible({ timeout: 15_000 })
      await page.goto("/inventory")
      await expect(page.getByText("E2E Material").first()).toBeVisible({ timeout: 15_000 })
    } finally {
      await provider.close()
    }
  })

  test("approves inventory_import_materials and records the row quantity", async ({ page }) => {
    const provider = await startToolProvider("inventory_import_materials")
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-import-secret")
      await sendToAssistant(page, "导入 E2E 订单里的物料和数量")
      await expect(page.getByText("1 项待确认")).toBeVisible({ timeout: 15_000 })
      await expect(page.getByText("1 个物料 · e2e-orders.xlsx")).toBeVisible()
      await expect(page.getByText(/数量 39/u)).toBeVisible()
      await page.getByRole("button", { name: "确认导入 1 项" }).click()
      await expect(page.getByText("saved", { exact: true })).toBeVisible({ timeout: 15_000 })
      await page.goto("/inventory")
      const row = page.locator(".tm-inventory__row").filter({ hasText: "E2E Imported Material" })
      await expect(row).toContainText("39", { timeout: 15_000 })
    } finally {
      await provider.close()
    }
  })
})

test.describe("browser assistant turn control", () => {
  test("stops a running turn without sending a second request", async ({ page }) => {
    const provider = await startProvider({ cors: true, slow: true })
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-stop-secret")
      await sendToAssistant(page, "ping")
      await expect(page.getByRole("button", { name: "停止" })).toBeVisible({ timeout: 15_000 })
      const sentBeforeStop = provider.requests.length
      await page.getByRole("button", { name: "停止" }).click()
      await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible({
        timeout: 15_000,
      })
      // A stop is not a retry: the provider saw exactly the turn that ran.
      expect(provider.requests).toHaveLength(sentBeforeStop)
      // The stop must reach the provider, not only the UI.
      await expect.poll(() => provider.aborted, { timeout: 15_000 }).toBe(1)
    } finally {
      await provider.close()
    }
  })

  test("accepts a picked document and sends it with the turn", async ({ page }) => {
    const provider = await startProvider({ cors: true })
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-attachment-secret")
      await page.getByRole("button", { name: "打开助手" }).click()
      await page.locator('#assistant-panel input[type="file"]').setInputFiles({
        name: "notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("# 备注"),
      })
      await expect(page.getByText("notes.md").first()).toBeVisible({ timeout: 15_000 })
      await page.getByLabel("助手消息").fill("读一下附件")
      await page.getByRole("button", { name: "发送", exact: true }).click()
      await expect(page.getByText("pong")).toBeVisible({ timeout: 15_000 })
      // The document must reach the provider, not only the transcript.
      await expect
        .poll(() =>
          provider.requests.some(
            (entry) => entry.body.includes("notes.md") && entry.body.includes("# 备注")
          )
        )
        .toBe(true)
    } finally {
      await provider.close()
    }
  })
})

test.describe("browser assistant print approval", () => {
  test("pauses print.execute until approval and refuses an artifact it cannot resolve", async ({
    page,
  }) => {
    const provider = await startToolProvider("print_execute")
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-print-secret")
      await sendToAssistant(page, "打印 E2E artifact")
      await page.getByRole("button", { name: "批准并保存" }).click()
      await expect(page.getByText("print_execute 失败")).toBeVisible({ timeout: 15_000 })
      // The write gate ran the tool with valid arguments: the failure is the
      // artifact lookup, not a rejected argument list.
      await page.getByText("print_execute 失败").first().click()
      // The tools own the wording: a miss is reported as a missing artifact,
      // not as the store's raw `Unknown artifact` throw.
      await expect(page.getByText(/找不到可打印的 artifact e2e-artifact/u).first()).toBeVisible()
    } finally {
      await provider.close()
    }
  })
})

test.describe("browser assistant real provider", () => {
  test("streams from a real BYOK provider when configured", async ({ page }) => {
    const baseUrl = process.env.TUCKMARK_E2E_ASSISTANT_BASE_URL
    const model = process.env.TUCKMARK_E2E_ASSISTANT_MODEL
    const apiKey = process.env.TUCKMARK_E2E_ASSISTANT_API_KEY
    test.skip(
      !baseUrl || !model || !apiKey,
      "Set TUCKMARK_E2E_ASSISTANT_BASE_URL/MODEL/API_KEY to run the real provider check."
    )
    if (!baseUrl || !model || !apiKey) return
    await page.goto("/system")
    await saveProvider(page, baseUrl, apiKey, model)
    await sendToAssistant(page, "Reply with exactly: pong")
    // Any non-empty bubble would also match an error notice, so the answer
    // itself is asserted.
    await expect(page.locator("[data-assistant-role='assistant']").last()).toContainText(/pong/iu, {
      timeout: 30_000,
    })
  })
})

test.describe("browser assistant reload recovery", () => {
  test("marks an in-flight turn interrupted after reload", async ({ page }) => {
    const provider = await startProvider({ cors: true, slow: true })
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-reload-secret")
      await sendToAssistant(page, "ping")
      await expect(page.getByText("生成中…")).toBeVisible({ timeout: 15_000 })
      await page.reload()
      await page.getByRole("button", { name: "打开助手" }).click()
      // Opening the assistant is what reports the dead turn, and the panel
      // covers the card: close it before driving the task list.
      await page.getByRole("button", { name: "关闭助手" }).last().click()
      // Opening the assistant is what marks the dead turn; the task list was
      // fetched before that, so it must be refreshed to show the new state.
      const tasks = page.locator("[data-assistant-tasks]")
      await tasks.getByRole("button", { name: "刷新", exact: true }).click()
      // Scoped to the task list: the audit list and other badges also render
      // "失败", so a page-wide match proved nothing about this turn.
      await expect(tasks.getByText("失败").first()).toBeVisible({
        timeout: 15_000,
      })
    } finally {
      await provider.close()
    }
  })
})

test.describe("browser assistant multi-tab recovery", () => {
  test("does not interrupt another tab's running turn", async ({ page, context }) => {
    const provider = await startProvider({ cors: true, slow: true })
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-multi-tab-secret")
      await sendToAssistant(page, "ping")
      await expect(page.getByText("生成中…")).toBeVisible({ timeout: 15_000 })
      const second = await context.newPage()
      try {
        await second.goto("/system")
        await expect(second.getByText("生成中").first()).toBeVisible({ timeout: 15_000 })
      } finally {
        await second.close()
      }
      // Closing the other tab must leave this tab's turn alone: the turn is
      // still running on the provider, and stopping is still offered.
      await expect(page.getByRole("button", { name: "停止" })).toBeVisible()
      expect(provider.requests.length).toBeGreaterThan(0)
    } finally {
      await page.close()
      await provider.close()
    }
  })
})

test.describe("browser assistant read tools", () => {
  test("runs templates.list without approval and renders the citation", async ({ page }) => {
    const provider = await startToolProvider("templates_list")
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-read-secret")
      await sendToAssistant(page, "列出模板")
      await expect(
        page.getByText("引用：/canvas?source=preset-template&templateId=shipping-compact")
      ).toBeVisible({
        timeout: 15_000,
      })
      // The follow-up request must carry the tool result the model cited.
      await expect
        .poll(() => provider.requests.some((entry) => entry.body.includes("shipping-compact")))
        .toBe(true)
    } finally {
      await provider.close()
    }
  })
})

test.describe("browser assistant accessibility", () => {
  test("opens with the keyboard and closes with Escape under reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/system")
    await expect(page.getByRole("button", { name: "打开助手" })).toBeVisible()
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }))
    })
    const panel = page.locator("#assistant-panel")
    await expect(panel).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
  })
})
