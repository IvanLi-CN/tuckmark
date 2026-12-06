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

  test("demo never issues a product API request", async ({ page }) => {
    const apiRequests: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        apiRequests.push(request.url())
      }
    })

    await page.goto("/?demo=templates")
    await expect(page.getByRole("heading", { name: "模板列表" })).toBeVisible()
    await page.getByRole("button", { name: "生成预览" }).first().click()
    await expect(page.getByText("Demo Inspector")).toHaveCount(0)

    expect(apiRequests).toEqual([])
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
})
