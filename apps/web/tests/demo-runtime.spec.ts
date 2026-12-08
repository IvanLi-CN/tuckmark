import { expect, test } from "@playwright/test"

declare global {
  interface Window {
    __demoNavigationMarker?: string
  }
}

/**
 * Demo runtime contract: the demo surface is a controlled subset of the formal
 * product, driven by URL state, isolated from the real backend, and reviewable
 * through a structured Inspector.
 */
test.describe("demo runtime contract", () => {
  test("demo root defaults to the workbench scene and keeps the Inspector visible", async ({
    page,
  }) => {
    await page.goto("/?demo=true")
    await expect(page.getByRole("heading", { name: "打印工作台" })).toBeVisible()
    await expect(page.getByText("Demo mode", { exact: false }).first()).toBeVisible()
    await expect(page.getByRole("complementary", { name: "Demo Inspector" })).toBeVisible()

    await page.getByRole("button", { name: "展开 Demo Inspector" }).click()
    await expect(page.getByRole("group", { name: "Scene" })).toBeVisible()
    await expect(page.getByText("Persona / 权限")).toBeVisible()
    await expect(page.getByText("Share")).toBeVisible()
  })

  test("scene changes stay demo-scoped and never reload the document", async ({ page }) => {
    await page.goto("/?demo=templates")
    await expect(page.getByRole("heading", { name: "模板列表" })).toBeVisible()

    // A document reload would drop this marker.
    await page.evaluate(() => {
      window.__demoNavigationMarker = "alive"
    })

    await page.getByRole("button", { name: "展开 Demo Inspector" }).click()
    await page.getByRole("group", { name: "Scene" }).getByRole("button", { name: "画布" }).click()

    await expect(page).toHaveURL(/\/canvas\?demo=canvas/u)
    await expect(page.evaluate(() => window.__demoNavigationMarker)).resolves.toBe("alive")
  })

  test("share state round-trips through the URL", async ({ page }) => {
    await page.goto("/?demo=canvas&d_persona=reviewer&d_network=offline&d_data=empty")
    await expect(page.getByText("Demo mode", { exact: false }).first()).toBeVisible()

    await page.getByRole("button", { name: "展开 Demo Inspector" }).click()
    const persona = page.getByRole("group", { name: "Persona" })
    await expect(persona.getByRole("button", { name: "Reviewer" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )

    await page.getByRole("group", { name: "Network" }).getByRole("button", { name: "正常" }).click()
    await expect(page).not.toHaveURL(/d_network=offline/u)
    await expect(page).toHaveURL(/d_persona=reviewer/u)

    await page.reload()
    await expect(page.getByText("Demo mode", { exact: false }).first()).toBeVisible()
    await page.getByRole("button", { name: "展开 Demo Inspector" }).click()
    await expect(
      page.getByRole("group", { name: "Persona" }).getByRole("button", { name: "Reviewer" })
    ).toHaveAttribute("aria-pressed", "true")
  })

  test("the demo transport guard blocks product API calls", async ({ page }) => {
    await page.goto("/?demo=templates")
    await expect(page.getByRole("heading", { name: "模板列表" })).toBeVisible()

    const outcome = await page.evaluate(async () => {
      try {
        await fetch("/api/data", { method: "POST" })
        return "allowed"
      } catch (error) {
        return (error as Error).name
      }
    })

    expect(outcome).toBe("DemoTransportBlockedError")
  })

  test("unknown scenes are rejected instead of falling back to runtime", async ({ page }) => {
    await page.goto("/?demo=does-not-exist")
    await expect(page.getByRole("heading", { name: "未知的演示场景" })).toBeVisible()
    await expect(page.getByText("Demo mode", { exact: false })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "进入正式运行时" })).toBeVisible()
  })

  test("data mode changes what the app shows", async ({ page }) => {
    await page.goto("/demo/?demo=templates")
    await expect(page.getByRole("heading", { name: "模板列表" })).toBeVisible()
    await expect(page.getByText("Compact Shipping Label")).toBeVisible()

    await page.getByRole("button", { name: "展开 Demo Inspector" }).click()
    await page.getByRole("group", { name: "Data" }).getByRole("button", { name: "空数据" }).click()

    await expect(page).toHaveURL(/d_data=empty/u)
    await expect(page.getByText("Compact Shipping Label")).toHaveCount(0)
  })

  test("network mode changes what the app shows", async ({ page }) => {
    await page.goto("/demo/?demo=templates")
    await expect(page.getByText("Compact Shipping Label")).toBeVisible()

    await page.getByRole("button", { name: "展开 Demo Inspector" }).click()
    await page.getByRole("group", { name: "Network" }).getByRole("button", { name: "断网" }).click()

    await expect(page).toHaveURL(/d_network=offline/u)
    await expect(page.getByText(/演示断网/u).first()).toBeVisible()
  })

  test("persona is reflected in the shell and blocks writes", async ({ page }) => {
    await page.goto("/demo/?demo=templates")
    await expect(page.getByText("Demo mode · owner", { exact: false }).first()).toBeVisible()

    await page.getByRole("button", { name: "展开 Demo Inspector" }).click()
    await page
      .getByRole("group", { name: "Persona" })
      .getByRole("button", { name: "Reviewer" })
      .click()

    await expect(page.getByText("Demo mode · reviewer", { exact: false }).first()).toBeVisible()
    await expect(page).toHaveURL(/d_persona=reviewer/u)
    await expect(page.getByText("演示角色 Reviewer")).toBeVisible()
  })

  test("every active condition is reported at once", async ({ page }) => {
    await page.goto("/demo/?demo=templates&d_persona=reviewer&d_data=empty")
    await expect(page.getByText("演示角色 Reviewer")).toBeVisible()
    await expect(page.getByText("演示空数据")).toBeVisible()
  })

  test("the Inspector share link stays inside the mounted entry", async ({ page }) => {
    await page.goto("/demo/?demo=workbench")
    await page.getByRole("button", { name: "展开 Demo Inspector" }).click()
    await expect(page.getByLabel("演示分享链接")).toHaveValue(/\/demo\/\?demo=workbench$/u)
  })

  test("the /demo/ sub-app serves its own deep links", async ({ page }) => {
    await page.goto("/demo/canvas")
    await expect(page).toHaveURL(/\/demo\/canvas/u)
    await expect(page.getByText("Demo mode", { exact: false }).first()).toBeVisible()

    await page.reload()
    await expect(page).toHaveURL(/\/demo\/canvas/u)
    await expect(page.getByText("Demo mode", { exact: false }).first()).toBeVisible()
  })

  test("the compact drawer scrolls and drives the scene", async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 })
    await page.goto("/demo/?demo=templates")
    await page.getByRole("button", { name: "打开 Demo Inspector" }).click()

    const dialog = page.getByRole("dialog", { name: "Demo Inspector" })
    await expect(dialog).toBeVisible()

    // A body without a bounded height cannot scroll, so the last control would
    // be unreachable on a compact viewport.
    await expect(dialog.locator(".tm-demo-inspector__sheet-body")).toHaveCSS("overflow-y", "auto")
    const shareLink = dialog.getByLabel("演示分享链接")
    await shareLink.scrollIntoViewIfNeeded()

    await dialog.getByRole("group", { name: "Scene" }).getByRole("button", { name: "画布" }).click()

    await expect(page).toHaveURL(/\/canvas\?demo=canvas/u)
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole("button", { name: "打开 Demo Inspector" })).toBeVisible()
  })

  test("reviewer persona blocks an explicit template save with feedback", async ({ page }) => {
    await page.goto(
      "/demo/?demo=canvas&source=preset-template&templateId=cable-tag&d_persona=reviewer"
    )
    await expect(page.getByText("系统模板：Cable Tag")).toBeVisible()
    await page.getByRole("button", { name: "保存", exact: true }).click()

    const dialog = page.getByRole("dialog", { name: "保存为用户模板" })
    await expect(dialog).toBeVisible()
    await page.getByLabel("模板名称").fill("Reviewer Blocked")
    await dialog.getByRole("button", { name: "保存", exact: true }).click()

    await expect(page.getByText("演示角色 Reviewer 为只读")).toBeVisible()
  })
})
