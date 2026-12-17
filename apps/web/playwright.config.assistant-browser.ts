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
    // The suite exercises the static (pages) build, and it runs from a clean
    // checkout: build the packages and the web app before serving them.
    // One shell string: an array is not what `command` takes, and
    // `bun --cwd apps/web run build:pages` is not bun syntax either — it lists
    // the scripts and exits 0, which served a stale bundle from a previous build.
    command: [
      "bun run build:packages",
      "bun run --filter @tuckmark/web build:pages",
      `bun scripts/serve-pages-preview.ts --root apps/web/dist --base / --port ${port}`,
    ].join(" && "),
    cwd: "../..",
    url: `${baseURL}/`,
    timeout: 600_000,
    reuseExistingServer: false,
  },
})
