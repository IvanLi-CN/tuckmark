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
  await page.getByLabel("模型").fill(model)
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
      expect(provider.requests.some((entry) => entry.origin === "http://127.0.0.1:4173")).toBe(true)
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
      await expect(page.getByText("浏览器无法直连 provider。")).toBeVisible({ timeout: 10_000 })
      await expect(page.getByText(/CORS/u).first()).toBeVisible()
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
    const provider = await startToolProvider("templates.save")
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-template-secret")
      await sendToAssistant(page, "创建一个 E2E 标签")
      await expect(page.locator('[data-assistant-approval-preview="ready"]')).toBeVisible({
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

  test("approves inventory.saveMaterial and writes the browser-local inventory", async ({
    page,
  }) => {
    const provider = await startToolProvider("inventory.saveMaterial")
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
})

test.describe("browser assistant print approval", () => {
  test("pauses print.execute until approval and reports the missing printer", async ({ page }) => {
    const provider = await startToolProvider("print.execute")
    try {
      await page.goto("/system")
      await saveProvider(page, provider.baseUrl, "e2e-print-secret")
      await sendToAssistant(page, "打印 E2E artifact")
      await page.getByRole("button", { name: "批准并保存" }).click()
      await expect(page.getByText("print.execute 失败")).toBeVisible({ timeout: 15_000 })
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
    await page.goto("/system")
    await saveProvider(page, baseUrl!, apiKey!, model!)
    await sendToAssistant(page, "Reply with exactly: pong")
    await expect(page.locator("[data-assistant-role='assistant']").last()).toContainText(/\S/u, {
      timeout: 30_000,
    })
  })
})
