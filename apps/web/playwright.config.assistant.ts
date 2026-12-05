import path from "node:path"
import { fileURLToPath } from "node:url"

import { defineConfig } from "@playwright/test"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "../..")
const providerPort = Number(process.env.TUCKMARK_FAKE_PROVIDER_PORT ?? "4212")
const port = Number(process.env.TUCKMARK_ASSISTANT_E2E_PORT ?? "4211")
const baseURL = `http://127.0.0.1:${port}`
const browserChannel = process.env.TUCKMARK_E2E_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined
const dataRoot = path.join(repoRoot, "work", "playwright-assistant")

export default defineConfig({
  testDir: "./tests",
  testMatch: /assistant\.spec\.ts/,
  timeout: 120_000,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    channel: browserChannel,
  },
  webServer: [
    {
      command: "bun tests/fixtures/assistant-fake-provider.ts",
      url: `http://127.0.0.1:${providerPort}/health`,
      timeout: 30_000,
      reuseExistingServer: false,
      cwd: __dirname,
      env: {
        TUCKMARK_FAKE_PROVIDER_PORT: String(providerPort),
      },
    },
    {
      command: [
        "rm -rf work/playwright-assistant",
        "mkdir -p work/playwright-assistant/home",
        "bun run build:packages",
        "bun run --filter @tuckmark/web build",
        "cd work/playwright-assistant",
        `PORT=${port} TUCKMARK_WEB_DIST=../../apps/web/dist TUCKMARK_DATA_DIR=${dataRoot}/data HOME=${dataRoot}/home node ../../packages/server/dist/entry.js`,
      ].join(" && "),
      url: `${baseURL}/health`,
      timeout: 240_000,
      reuseExistingServer: false,
      cwd: repoRoot,
      env: {
        TUCKMARK_ENABLE_SERVER_SIDE_PRINT: "0",
        TUCKMARK_DEVD_INSTANCE: `assistant-e2e-${process.pid}`,
        NODE_ENV: "test",
      },
    },
  ],
})
