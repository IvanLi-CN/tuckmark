import { expect, test } from "@playwright/test"

const providerUrl = process.env.TUCKMARK_ASSISTANT_PROVIDER_URL ?? "http://127.0.0.1:4212"

test("configures a provider, submits, approves, reopens and stops", async ({ page, request }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 1000 })

  // Config: the form writes ai.json under the isolated HOME and never echoes the key.
  await page.goto("/system")
  await page.getByLabel("baseUrl").fill(providerUrl)
  await page.getByLabel("模型").fill("fake-model")
  await page.getByLabel("API Key").fill("sk-browser-e2e")
  await page.getByRole("button", { name: "保存配置" }).click()
  await expect(page.getByText("已保存，无需重启即可使用。")).toBeVisible()
  await expect(page.getByText("已配置", { exact: true })).toBeVisible()
  await expect(page.getByLabel("API Key")).toHaveValue("")
  expect(await page.content()).not.toContain("sk-browser-e2e")

  // Submit and snapshot: the panel polls committed entries.
  await page.getByRole("button", { name: "打开助手" }).click()
  const panel = page.locator("#assistant-panel")
  await expect(panel).toBeVisible()
  const composer = page.getByLabel("助手消息")
  await expect(composer).toBeEnabled({ timeout: 20_000 })
  await composer.fill("生成一个标签模板")
  await panel.getByRole("button", { name: "发送", exact: true }).click()

  await expect(panel.getByText("生成一个标签模板")).toBeVisible()
  await expect(panel.getByText("候选已生成，等待确认。")).toBeVisible({ timeout: 30_000 })

  // Template candidate: the write tool only creates a single-use approval.
  await expect(panel.getByRole("button", { name: "批准并保存" })).toBeVisible()
  await expect(panel.getByText("等待确认", { exact: true })).toBeVisible()
  await expect(panel.getByText("384 × 224 dots")).toBeVisible()

  // Approval: confirm writes the template through DEVD.
  await panel.getByRole("button", { name: "批准并保存" }).click()
  await expect(panel.getByText("已确认", { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText("操作已完成")).toBeVisible()

  const runtimeResponse = await request.get("/api/data/runtime/snapshot")
  expect(runtimeResponse.ok()).toBe(true)
  // The DEVD snapshot is a server-owned wire shape; the assertions below are the
  // contract check for this test.
  const runtime = (await runtimeResponse.json()) as {
    revision: number
    data: { templates: Array<{ id: string }> }
  }
  expect(runtime.revision).toBe(1)
  expect(runtime.data.templates.map((template) => template.id)).toContain("assistant-label")

  // Reopen: a reload restores the conversation and the confirmed approval.
  await page.reload()
  await page.getByRole("button", { name: "打开助手" }).click()
  await expect(page.locator("#assistant-panel")).toBeVisible()
  await expect(panel.getByText("候选已生成，等待确认。")).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText("已确认", { exact: true })).toBeVisible()
  await expect(panel.getByRole("button", { name: "批准并保存" })).toHaveCount(0)

  // Panel open latency with the chunk already loaded.
  const openSamples: number[] = []
  for (let index = 0; index < 7; index += 1) {
    await page.keyboard.press("Escape")
    await expect(page.locator("#assistant-panel")).toHaveCount(0)
    const elapsed = await page.evaluate(() => {
      const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="打开助手"]')
      if (!trigger) throw new Error("assistant trigger not found")
      const { promise, resolve } = Promise.withResolvers<number>()
      const started = performance.now()
      trigger.click()
      const check = () => {
        if (document.querySelector("#assistant-panel")) {
          resolve(performance.now() - started)
          return
        }
        requestAnimationFrame(check)
      }
      check()
      return promise
    })
    openSamples.push(elapsed)
  }
  console.log(
    `[assistant-e2e] panel open ms: ${openSamples.map((value) => value.toFixed(1)).join(", ")}`
  )

  // Stop: the fake provider keeps the stream open until the user stops the turn.
  await expect(composer).toBeEnabled({ timeout: 20_000 })
  await composer.fill("再生成一次")
  await panel.getByRole("button", { name: "发送", exact: true }).click()
  await expect(panel.getByRole("button", { name: "停止" })).toBeVisible({ timeout: 20_000 })
  await panel.getByRole("button", { name: "停止" }).click()
  await expect(panel.getByRole("button", { name: "发送", exact: true })).toBeVisible({
    timeout: 20_000,
  })
  await expect(panel.getByText("生成已中断")).toBeVisible({ timeout: 20_000 })

  // Stopping never writes: the approved revision stays the only one.
  const afterStop = await request.get("/api/data/runtime/snapshot")
  expect(afterStop.ok()).toBe(true)
  const afterStopSnapshot = (await afterStop.json()) as { revision: number }
  expect(afterStopSnapshot.revision).toBe(1)
})
