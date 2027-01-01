import { expect, type Page, test } from "@playwright/test"

const modKey = process.platform === "darwin" ? "Meta" : "Control"

const TEMPLATE_PACKAGE = {
  schema: "tuckmark.user-template-package.v1",
  id: "e2e-palette-template",
  name: "E2E 命令面板模板",
  description: "Command palette import preview fixture",
  canvas: { width: 192, height: 96 },
  fields: [{ key: "name", label: "Name", defaultValue: "Unit", multiline: false }],
  elements: [
    {
      kind: "text",
      key: "name",
      x: 10,
      y: 10,
      width: 120,
      height: 24,
      fontSize: 12,
      fontWeight: "bold",
      align: "center",
      maxLines: 1,
      rotation: 0,
    },
  ],
  sampleInput: { name: "Unit" },
  renderOptions: { paperType: "gap" },
  tags: ["e2e"],
}

async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press(`${modKey}+k`)
  await expect(page.getByRole("dialog")).toBeVisible()
  await expect(page.locator('input[role="combobox"]')).toBeFocused()
}

test("opens from the header and keyboard, preserves draft across Tab, and closes with focus return", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/templates?demo=true")
  await expect(page.getByText("模板列表")).toBeVisible()

  const trigger = page.getByRole("button", { name: "打开命令面板" })
  await trigger.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  const input = page.locator('input[role="combobox"]')
  await expect(input).toBeFocused()

  await input.fill("整理配送标签")
  await input.press("Tab")
  const textarea = page.getByLabel("向助手提问")
  await expect(textarea).toBeFocused()
  await expect(textarea).toHaveValue("整理配送标签")

  await textarea.press("Tab")
  await expect(input).toBeFocused()
  await expect(input).toHaveValue("整理配送标签")

  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  await openPalette(page)
  await page.locator('input[role="combobox"]').fill("首页")
  await expect(page.getByRole("option", { name: /^首页 · 打印工作台/ })).toBeVisible()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await page.waitForURL((url) => url.pathname === "/")
  await expect(page.getByRole("dialog")).toBeHidden()
})

test("filters searchable items, navigates to templates, and focuses the batch panel deep link", async ({
  page,
}) => {
  await page.goto("/templates?demo=true")
  await expect(page.getByText("模板列表")).toBeVisible()
  await openPalette(page)

  await page.locator('input[role="combobox"]').fill("Compact")
  await expect(page.getByRole("option", { name: /Compact Shipping Label/ })).toBeVisible()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await page.waitForURL(/\/templates\?templateId=shipping-compact/)
  await expect(page.getByRole("dialog")).toBeHidden()

  await page.goto("/templates?demo=true&templateId=shipping-compact&panel=batch")
  await expect(page.locator("#tm-template-batch")).toBeVisible()
  await expect(page.locator("#tm-template-batch")).toBeFocused()
  const cableTag = page
    .locator(".tm-template-card")
    .filter({ hasText: "Cable Tag" })
    .locator(".tm-template-card__surface")
    .first()
  await cableTag.click()
  await expect(cableTag).toBeFocused()
  await expect(page.locator("#tm-template-batch")).not.toBeFocused()
})

test("previews and confirms a JSON template package without saving on cancel", async ({ page }) => {
  await page.goto("/templates?demo=true")
  await expect(page.getByText("模板列表")).toBeVisible()
  await openPalette(page)
  await page.locator('input[role="combobox"]').fill("导入模板包")
  await expect(page.getByRole("option", { name: /^导入模板包…/ })).toBeVisible()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("button", { name: "选择 JSON 模板包" })).toBeVisible()
  await page
    .locator('.tm-palette input[type="file"][accept="application/json,.json"]')
    .setInputFiles({
      name: "e2e-palette.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(TEMPLATE_PACKAGE)),
    })
  await expect(page.getByRole("dialog", { name: "导入模板包" })).toBeVisible()
  await expect(page.getByText("E2E 命令面板模板")).toBeVisible()
  await expect(page.getByText("192 × 96 mm")).toBeVisible()
  await page.getByRole("button", { name: "取消" }).click()
  await expect(page.getByRole("dialog", { name: "导入模板包" })).toBeHidden()
  await expect(page.getByText("E2E 命令面板模板")).toHaveCount(0)

  await openPalette(page)
  await page.locator('input[role="combobox"]').fill("导入模板包")
  await page.keyboard.press("ArrowDown")
  await page
    .locator('.tm-palette input[type="file"][accept="application/json,.json"]')
    .setInputFiles({
      name: "e2e-palette.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(TEMPLATE_PACKAGE)),
    })
  await expect(page.getByRole("dialog", { name: "导入模板包" })).toBeVisible()
  await page.getByRole("button", { name: "确认导入" }).click()
  await expect(page.getByText("E2E 命令面板模板").first()).toBeVisible()
})

test("launches a demo assistant conversation with an attachment from the palette", async ({
  page,
}) => {
  await page.goto("/templates?demo=true")
  await expect(page.getByText("模板列表")).toBeVisible()
  await openPalette(page)
  const input = page.locator('input[role="combobox"]')
  await input.fill("请整理当前标签字段")
  await input.press("Tab")
  const textarea = page.getByLabel("向助手提问")
  await expect(textarea).toHaveValue("请整理当前标签字段")
  await page.locator('input[type="file"][accept*=".md"]').setInputFiles({
    name: "palette-note.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("PALETTE_ATTACHMENT"),
  })
  await expect(page.getByText("palette-note.md", { exact: true })).toBeVisible()
  await textarea.press(`${modKey}+Enter`)
  await expect(page.getByRole("dialog")).toBeHidden()
  await expect(page.locator("#assistant-panel")).toBeVisible()
  await expect(page.getByText(/请整理当前标签字段/)).toBeVisible()
  await expect(page.getByText(/附件：palette-note.md/)).toBeVisible()
})

test("keeps the palette inside a narrow viewport without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/templates?demo=true")
  await expect(page.getByText("模板列表")).toBeVisible()
  await openPalette(page)
  await page.waitForTimeout(300)
  const overflow = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]')
    const box = dialog?.getBoundingClientRect()
    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      dialogLeft: box?.left ?? -1,
      dialogRight: box?.right ?? -1,
      dialogBottom: box?.bottom ?? -1,
    }
  })
  expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth + 1)
  expect(overflow.dialogLeft).toBeGreaterThanOrEqual(0)
  expect(overflow.dialogRight).toBeLessThanOrEqual(overflow.viewportWidth + 1)
  expect(overflow.dialogBottom).toBeLessThanOrEqual(overflow.viewportHeight + 1)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toBeHidden()
})

test("keeps the palette status bar inside a desktop viewport height", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto("/templates?demo=true")
  await expect(page.getByText("模板列表")).toBeVisible()
  await openPalette(page)
  await page.waitForTimeout(200)
  const fit = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]')
    const status = document.querySelector(".tm-palette__status")
    return {
      viewportHeight: window.innerHeight,
      dialogBottom: dialog?.getBoundingClientRect().bottom ?? -1,
      statusBottom: status?.getBoundingClientRect().bottom ?? -1,
    }
  })
  expect(fit.dialogBottom).toBeLessThanOrEqual(fit.viewportHeight + 1)
  expect(fit.statusBottom).toBeLessThanOrEqual(fit.viewportHeight + 1)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toBeHidden()
})

test("hides print without a preview and confirms a simulated demo print", async ({ page }) => {
  await page.goto("/templates?demo=true")
  await expect(page.getByText("模板列表")).toBeVisible()
  await openPalette(page)
  const input = page.locator('input[role="combobox"]')
  await input.fill("当前预览")
  await expect(page.getByRole("option", { name: /^向助手提问：当前预览/ })).toBeVisible()
  await expect(page.getByRole("option", { name: /^打印当前预览…/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toBeHidden()

  await page
    .locator(".tm-template-card")
    .filter({ hasText: "Compact Shipping Label" })
    .locator(".tm-template-card__surface")
    .first()
    .click()
  await page.getByRole("button", { name: "生成预览" }).click()
  await expect(page.locator("img[alt='preview artifact']")).toBeVisible({ timeout: 15_000 })

  await openPalette(page)
  await input.fill("当前预览")
  await expect(page.getByRole("option", { name: /^打印当前预览…/ })).toBeVisible()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(page.getByText("确认打印当前预览")).toBeVisible()
  await expect(page.getByText("演示模拟（不会发送到真实硬件）")).toBeVisible()
  await page.getByRole("button", { name: "确认打印" }).click()
  await expect(page.getByText(/演示打印已完成/)).toBeVisible({ timeout: 15_000 })
})

test("supports archived inventory and system panel deep links", async ({ page }) => {
  await page.goto("/inventory?demo=true&archived=1")
  await expect(page.getByRole("button", { name: "隐藏已归档" })).toBeVisible()
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "库存", exact: true })
    .click()
  await page.waitForURL((url) => url.pathname === "/inventory" && !url.searchParams.has("archived"))
  await expect(page.getByRole("button", { name: "显示已归档" })).toBeVisible()

  await page.goto("/system?demo=true&panel=data-storage")
  await expect(page.locator("#system-panel-data-storage")).toBeVisible()
  await expect(page.locator("#system-panel-data-storage")).toBeFocused()
})

test("reapplies template selection when the same template deep link is selected again", async ({
  page,
}) => {
  await page.goto("/templates?demo=true&templateId=shipping-compact")
  await expect(page.locator(".tm-template-card--active")).toContainText("Compact Shipping Label")
  await page
    .locator(".tm-template-card")
    .filter({ hasText: "Cable Tag" })
    .locator(".tm-template-card__surface")
    .first()
    .click()
  await expect(page.locator(".tm-template-card--active")).toContainText("Cable Tag")

  await openPalette(page)
  await page.locator('input[role="combobox"]').fill("Compact")
  await expect(page.getByRole("option", { name: /Compact Shipping Label/ })).toBeVisible()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await page.waitForURL(/\/templates\?.*templateId=shipping-compact/)
  await expect(page.locator(".tm-template-card--active")).toContainText("Compact Shipping Label")
})

test("reapplies archived inventory when the same archive action is selected again", async ({
  page,
}) => {
  await page.goto("/inventory?demo=true&archived=1")
  await expect(page.getByRole("button", { name: "隐藏已归档" })).toBeVisible()
  await page.getByRole("button", { name: "隐藏已归档" }).click()
  await expect(page.getByRole("button", { name: "显示已归档" })).toBeVisible()

  await openPalette(page)
  await page.locator('input[role="combobox"]').fill("打开库存归档")
  await expect(page.getByRole("option", { name: /^打开库存归档/ })).toBeVisible()
  await page.getByRole("option", { name: /^打开库存归档/ }).click()
  await page
    .locator('[aria-label="选中项详情"]')
    .getByRole("button", { name: "打开", exact: true })
    .click()
  await expect(page.getByRole("dialog")).toBeHidden()
  await expect(page.getByRole("button", { name: "隐藏已归档" })).toBeVisible()
})

test("refocuses a system panel when the same handoff URL is selected again", async ({ page }) => {
  await page.goto("/system?demo=true&panel=data-storage")
  const target = page.locator("#system-panel-data-storage")
  await expect(target).toBeVisible()
  await expect(target).toBeFocused()
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  })

  await openPalette(page)
  await page.locator('input[role="combobox"]').fill("打开数据存储")
  await expect(page.getByRole("option", { name: /^打开数据存储/ })).toBeVisible()
  await page.getByRole("option", { name: /^打开数据存储/ }).click()
  await page
    .locator('[aria-label="选中项详情"]')
    .getByRole("button", { name: "打开", exact: true })
    .click()
  await expect(page.getByRole("dialog")).toBeHidden()
  await expect(target).toBeFocused()
})

test("focuses the template batch panel on a narrow viewport deep link", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/templates?demo=true&templateId=shipping-compact&panel=batch")
  await expect(page.locator("#tm-template-batch")).toBeVisible()
  await expect(page.locator("#tm-template-batch")).toBeFocused()
})

test("opens the floating panel when collapsing the /assistant page", async ({ page }) => {
  await page.goto("/assistant?demo=true")
  await expect(page.getByLabel("助手消息")).toBeVisible()
  await page.getByRole("button", { name: "悬浮面板" }).click()
  await page.waitForURL((url) => !url.pathname.startsWith("/assistant"))
  await expect(page.locator("#assistant-panel")).toBeVisible()
})

test("does not open the floating assistant after leaving /assistant", async ({ page }) => {
  await page.goto("/assistant?demo=true")
  await expect(page.getByLabel("助手消息")).toBeVisible()
  await openPalette(page)
  await page.locator('input[role="combobox"]').fill("打开助手")
  await expect(page.getByRole("option", { name: /^打开助手/ })).toBeVisible()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("dialog")).toBeHidden()

  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "模板", exact: true })
    .click()
  await page.waitForURL(/\/templates/)
  await expect(page.locator("#assistant-panel")).toHaveCount(0)
})
