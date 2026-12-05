import { defineConfig } from "@playwright/test"

const port = Number(process.env.TUCKMARK_E2E_PORT ?? "4173")
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: "./tests",
  testMatch: /assistant-browser\.spec\.ts/,
  timeout: 60_000,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    channel: process.env.TUCKMARK_E2E_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
  },
  webServer: {
    command: `bun ../../scripts/serve-pages-preview.ts --root dist --base / --port ${port}`,
    url: `${baseURL}/`,
    timeout: 30_000,
    reuseExistingServer: false,
  },
})
