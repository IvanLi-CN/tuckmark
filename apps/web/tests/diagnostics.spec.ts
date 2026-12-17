import fs from "node:fs/promises"
import { expect, test } from "@playwright/test"
import { strFromU8, unzipSync } from "fflate"

test("system page exports a diagnostics bundle", async ({ page }) => {
  await page.goto("/system")
  await expect(page.getByRole("heading", { name: "诊断日志", exact: true })).toBeVisible()
  await expect(page.getByText("持久化模式")).toBeVisible()
  await expect(page.getByText("保留策略")).toBeVisible()

  const downloadPromise = page.waitForEvent("download")
  await page.getByRole("button", { name: /导出诊断包/ }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^tuckmark-diagnostics-.*\.zip$/u)
  const filePath = await download.path()
  expect(filePath).not.toBeNull()
  if (!filePath) {
    throw new Error("missing download path")
  }

  const zip = unzipSync(new Uint8Array(await fs.readFile(filePath)))
  expect(Object.keys(zip).sort()).toEqual([
    "environment.json",
    "events.jsonl",
    "manifest.json",
    "summary.md",
  ])
  const manifest = JSON.parse(strFromU8(zip["manifest.json"] ?? new Uint8Array())) as {
    schema: string
    eventCount: number
    surface: string
  }
  expect(manifest.schema).toBe("tuckmark.diagnostics-bundle.v1")
  expect(manifest.surface).toBe("browser-static")
  expect(manifest.eventCount).toBeGreaterThan(0)

  const events = strFromU8(zip["events.jsonl"] ?? new Uint8Array())
  expect(events).toContain("app.boot")
  expect(events).not.toMatch(/sk-[A-Za-z0-9_-]{4,}/u)
  const summary = strFromU8(zip["summary.md"] ?? new Uint8Array())
  expect(summary).toContain("# Tuckmark 诊断包")
  expect(summary).toContain("不会自动上传")
  expect(summary).not.toMatch(/sk-[A-Za-z0-9_-]{4,}/u)
})

test("clear diagnostics requires confirmation and keeps business data", async ({ page }) => {
  await page.goto("/system")
  await page.getByRole("button", { name: /清除诊断日志/ }).click()
  await expect(page.getByText("清除本机诊断日志")).toBeVisible()
  await expect(page.getByText(/不会删除模板、库存、草稿/)).toBeVisible()
  await page.getByRole("button", { name: "清除诊断日志", exact: true }).click()
  await expect(page.getByText("已清除本机诊断日志。")).toBeVisible()
  await expect(page.getByRole("heading", { name: "诊断日志", exact: true })).toBeVisible()
})
