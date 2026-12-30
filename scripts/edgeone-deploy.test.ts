import { spawnSync } from "node:child_process"
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

const deployScript = path.resolve(
  import.meta.dirname,
  "..",
  ".github",
  "scripts",
  "deploy-edgeone.sh"
)
const cleanup: string[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((item) => rm(item, { recursive: true, force: true })))
})

const fakeBunx = `#!/usr/bin/env bash
set -euo pipefail
: "\${EDGEONE_TEST_COUNT_FILE:?}"
: "\${EDGEONE_TEST_CLI_PATH:?}"
: "\${EDGEONE_TEST_WRAPPER_PATH:?}"
count=0
if [[ -s "\${EDGEONE_TEST_COUNT_FILE}" ]]; then
  count="$(<"\${EDGEONE_TEST_COUNT_FILE}")"
fi
count=$((count + 1))
printf '%s\\n' "\${count}" > "\${EDGEONE_TEST_COUNT_FILE}"
if [[ -n "\${EDGEONE_TEST_ARGS_FILE:-}" ]]; then
  printf '%s\\n' "$*" >> "\${EDGEONE_TEST_ARGS_FILE}"
fi
if [[ -n "\${EDGEONE_TEST_TOKEN_FILE:-}" ]]; then
  printf '%s\\n' "\${EDGEONE_PAGES_API_TOKEN:-}" > "\${EDGEONE_TEST_TOKEN_FILE}"
fi
shift
fail_until="\${EDGEONE_TEST_FAIL_UNTIL:-0}"
if (( count <= fail_until )); then
  export EDGEONE_TEST_SHOULD_FAIL=1
fi
exec node "\${EDGEONE_TEST_WRAPPER_PATH}" "$@"
`

const fakeEdgeOneWrapper = `#!/usr/bin/env node
"use strict"
const { execFileSync, spawnSync } = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")

const args = process.argv.slice(2)
let osArgv = null
try {
  osArgv = execFileSync("ps", ["-o", "args=", "-p", String(process.pid)], {
    encoding: "utf8",
  }).trim()
} catch {}
if (process.env.EDGEONE_TEST_WRAPPER_FILE) {
  fs.appendFileSync(
    process.env.EDGEONE_TEST_WRAPPER_FILE,
    JSON.stringify({ args, osArgv }) + "\\n"
  )
}
const cli = path.join(__dirname, "..", "edgeone-dist", "cli.js")
const result = spawnSync(process.execPath, [cli, ...args], {
  stdio: "inherit",
  env: process.env,
})
process.exit(result.status ?? 1)
`

const fakeEdgeOneCli = `"use strict"
const { execFileSync } = require("node:child_process")
const fs = require("node:fs")

const args = process.argv.slice(2)
const tokenFlagIndex = args.indexOf("-t")
const injectedToken = tokenFlagIndex >= 0 ? args[tokenFlagIndex + 1] || null : null
let osArgv = null
try {
  osArgv = execFileSync("ps", ["-o", "args=", "-p", String(process.pid)], {
    encoding: "utf8",
  }).trim()
} catch {}
if (process.env.EDGEONE_TEST_INVOCATION_FILE) {
  fs.appendFileSync(
    process.env.EDGEONE_TEST_INVOCATION_FILE,
    JSON.stringify({
      args,
      injectedToken,
      osArgv,
      envToken: process.env.EDGEONE_PAGES_API_TOKEN || null,
      nodeOptions: process.env.NODE_OPTIONS || null,
    }) + "\\n"
  )
}

if (process.env.EDGEONE_TEST_SHOULD_FAIL === "1") {
  const stage = process.env.EDGEONE_TEST_FAILURE_STAGE || "preflight"
  switch (stage) {
    case "preflight":
      console.log("[cli] Using provided API token for deployment...")
      console.error("[cli] check and set region failed: AxiosError: timeout of 15000ms exceeded")
      console.error("[cli] Deployment failed: Invalid EDGEONE_PAGES_API_TOKEN.")
      break
    case "preflight-reordered":
      console.error("[cli] Deployment failed: Invalid EDGEONE_PAGES_API_TOKEN.")
      console.error("[cli] check and set region failed: AxiosError: timeout of 15000ms exceeded")
      console.log("[cli] Using provided API token for deployment...")
      break
    case "post-deploy":
      console.log("[cli] Validating API endpoint...")
      console.log("[cli] Uploading folder to EdgeOne COS...")
      console.error("[cli] Deployment failed after remote acceptance.")
      break
    case "permanent":
      console.error("[cli] Deployment failed: Invalid EDGEONE_PAGES_API_TOKEN.")
      break
    case "auth-rejected":
      console.error("[cli] API request failed (401): Unauthorized")
      break
    case "project-permission":
      console.error("[cli] PROJECT_ACCESS_DENIED: project permission denied")
      break
    default:
      console.error("unsupported test failure stage: " + stage)
      process.exit(2)
  }
  process.exit(7)
}
console.log("[cli] Deploy Success")
`

const failingTee = `#!/usr/bin/env bash
set -euo pipefail
sed -n 'p' >"\${1:?tee output path is required}"
exit 1
`

interface DeployFixture {
  root: string
  site: string
  fakeBunxPath: string
  fakeWrapperPath: string
  fakeCliPath: string
  failingTeePath: string
  countFile: string
  argsFile: string
  tokenFile: string
  invocationFile: string
  wrapperFile: string
}

async function createFixture(): Promise<DeployFixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-edgeone-test-"))
  cleanup.push(root)
  const site = path.join(root, "site")
  await mkdir(site)
  const fakeBunxPath = path.join(root, "fake-edgeone-bunx")
  const fakeWrapperPath = path.join(root, "fake-edgeone", "edgeone-bin", "edgeone.js")
  const fakeCliPath = path.join(root, "fake-edgeone", "edgeone-dist", "cli.js")
  const failingTeePath = path.join(root, "failing-tee")
  await mkdir(path.dirname(fakeCliPath), { recursive: true })
  await mkdir(path.dirname(fakeWrapperPath), { recursive: true })
  await writeFile(fakeBunxPath, fakeBunx, { encoding: "utf8", mode: 0o755 })
  await writeFile(fakeWrapperPath, fakeEdgeOneWrapper, { encoding: "utf8" })
  await writeFile(fakeCliPath, fakeEdgeOneCli, { encoding: "utf8" })
  await writeFile(failingTeePath, failingTee, { encoding: "utf8", mode: 0o755 })
  return {
    root,
    site,
    fakeBunxPath,
    fakeWrapperPath,
    fakeCliPath,
    failingTeePath,
    countFile: path.join(root, "count"),
    argsFile: path.join(root, "args"),
    tokenFile: path.join(root, "token"),
    invocationFile: path.join(root, "invocations"),
    wrapperFile: path.join(root, "wrapper-invocations"),
  }
}

function runDeploy(fixture: DeployFixture, env: Record<string, string> = {}) {
  return spawnSync("bash", [deployScript, fixture.site, "tuckmark", "pages-production"], {
    encoding: "utf8",
    env: {
      ...process.env,
      EDGEONE_API_TOKEN: "test-token",
      EDGEONE_BUNX_BIN: fixture.fakeBunxPath,
      EDGEONE_TEST_COUNT_FILE: fixture.countFile,
      EDGEONE_TEST_ARGS_FILE: fixture.argsFile,
      EDGEONE_TEST_TOKEN_FILE: fixture.tokenFile,
      EDGEONE_TEST_CLI_PATH: fixture.fakeCliPath,
      EDGEONE_TEST_WRAPPER_PATH: fixture.fakeWrapperPath,
      EDGEONE_TEST_INVOCATION_FILE: fixture.invocationFile,
      EDGEONE_TEST_WRAPPER_FILE: fixture.wrapperFile,
      EDGEONE_RETRY_DELAYS_SECONDS: "0 0",
      ...env,
    },
  })
}

interface InvocationRecord {
  args: string[]
  injectedToken: string | null
  osArgv: string | null
  envToken: string | null
  nodeOptions: string | null
}

interface WrapperInvocationRecord {
  args: string[]
  osArgv: string | null
}

async function readInvocations(fixture: DeployFixture): Promise<InvocationRecord[]> {
  const raw = await readFile(fixture.invocationFile, "utf8")
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as InvocationRecord)
}

async function readWrapperInvocations(fixture: DeployFixture): Promise<WrapperInvocationRecord[]> {
  const raw = await readFile(fixture.wrapperFile, "utf8")
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as WrapperInvocationRecord)
}

describe("EdgeOne deploy helper", () => {
  it("forwards the staged artifact, project, production environment, and token to the pinned CLI", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture)

    expect(result.status).toBe(0)
    expect(result.stdout).toContain("EdgeOne deployment succeeded for pages-production.")
    expect((await readFile(fixture.countFile, "utf8")).trim()).toBe("1")
    const args = await readFile(fixture.argsFile, "utf8")
    expect(args).toContain(`edgeone@1.6.18 makers deploy ${fixture.site} -n tuckmark -e production`)
    expect(args).not.toContain("test-token")
    expect(args).not.toContain("-t test-token")
    expect((await readFile(fixture.tokenFile, "utf8")).trim()).toBe("test-token")

    const invocations = await readInvocations(fixture)
    expect(invocations).toHaveLength(1)
    const invocation = invocations[0]
    expect(invocation?.args).toContain("-t")
    expect(invocation?.injectedToken).toBe("test-token")
    expect(invocation?.envToken).toBe("test-token")
    expect(invocation?.osArgv).toContain("edgeone-dist/cli.js")
    expect(invocation?.osArgv).not.toContain("test-token")
    expect(invocation?.nodeOptions).toContain("--require")

    const wrapperInvocations = await readWrapperInvocations(fixture)
    expect(wrapperInvocations).toHaveLength(1)
    const wrapperInvocation = wrapperInvocations[0]
    expect(wrapperInvocation?.args).toEqual([
      "makers",
      "deploy",
      fixture.site,
      "-n",
      "tuckmark",
      "-e",
      "production",
    ])
    expect(wrapperInvocation?.osArgv).toContain("edgeone-bin/edgeone.js")
    expect(wrapperInvocation?.osArgv).not.toContain("test-token")

    const preloadMatch = /--require\s+"?([^"\s]*edgeone-token-preload\.cjs)"?/u.exec(
      invocation?.nodeOptions ?? ""
    )
    expect(preloadMatch).not.toBeNull()
    const preloadPath = preloadMatch?.[1] ?? ""
    await expect(access(preloadPath)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("retries bounded preflight transport failures and succeeds", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture, {
      EDGEONE_MAX_ATTEMPTS: "3",
      EDGEONE_TEST_FAIL_UNTIL: "2",
    })

    expect(result.status).toBe(0)
    expect((await readFile(fixture.countFile, "utf8")).trim()).toBe("3")
    expect(result.stderr).toContain("EdgeOne preflight attempt 1 failed")
    expect(result.stderr).toContain("EdgeOne preflight attempt 2 failed")
    const invocations = await readInvocations(fixture)
    expect(invocations).toHaveLength(3)
    for (const invocation of invocations) {
      expect(invocation.injectedToken).toBe("test-token")
      expect(invocation.osArgv).not.toContain("test-token")
    }
  })

  it("retries preflight transport failures when output lines arrive out of order", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture, {
      EDGEONE_MAX_ATTEMPTS: "2",
      EDGEONE_TEST_FAIL_UNTIL: "1",
      EDGEONE_TEST_FAILURE_STAGE: "preflight-reordered",
    })

    expect(result.status).toBe(0)
    expect((await readFile(fixture.countFile, "utf8")).trim()).toBe("2")
  })

  it("stops without retry after remote deployment side effects", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture, {
      EDGEONE_MAX_ATTEMPTS: "3",
      EDGEONE_TEST_FAIL_UNTIL: "1",
      EDGEONE_TEST_FAILURE_STAGE: "post-deploy",
    })

    expect(result.status).toBe(7)
    expect((await readFile(fixture.countFile, "utf8")).trim()).toBe("1")
    expect(result.stderr).toContain("EDGEONE_FAILURE_CLASS=deployment_ambiguous")
    expect(result.stderr).toContain("automatic retry is disabled")
  })

  it("classifies explicit credential and project failures separately", async () => {
    const credentialFixture = await createFixture()
    const credentialResult = runDeploy(credentialFixture, {
      EDGEONE_MAX_ATTEMPTS: "3",
      EDGEONE_TEST_FAIL_UNTIL: "1",
      EDGEONE_TEST_FAILURE_STAGE: "auth-rejected",
    })
    expect(credentialResult.status).toBe(7)
    expect((await readFile(credentialFixture.countFile, "utf8")).trim()).toBe("1")
    expect(credentialResult.stderr).toContain("EDGEONE_FAILURE_CLASS=credential_rejected")

    const projectFixture = await createFixture()
    const projectResult = runDeploy(projectFixture, {
      EDGEONE_MAX_ATTEMPTS: "3",
      EDGEONE_TEST_FAIL_UNTIL: "1",
      EDGEONE_TEST_FAILURE_STAGE: "project-permission",
    })
    expect(projectResult.status).toBe(7)
    expect((await readFile(projectFixture.countFile, "utf8")).trim()).toBe("1")
    expect(projectResult.stderr).toContain("EDGEONE_FAILURE_CLASS=project_or_permission")
  })

  it("does not claim token invalidity when CLI evidence is ambiguous", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture, {
      EDGEONE_MAX_ATTEMPTS: "3",
      EDGEONE_TEST_FAIL_UNTIL: "1",
      EDGEONE_TEST_FAILURE_STAGE: "permanent",
    })

    expect(result.status).toBe(7)
    expect((await readFile(fixture.countFile, "utf8")).trim()).toBe("1")
    expect(result.stderr).toContain("EDGEONE_FAILURE_CLASS=auth_or_endpoint_ambiguous")
    expect(result.stderr).toContain("token invalidity is unproven")
    expect(result.stderr).not.toMatch(/token (is )?invalid([.!\s]|$)/i)
  })

  it("reports endpoint_unavailable after the bounded preflight budget is exhausted", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture, {
      EDGEONE_MAX_ATTEMPTS: "2",
      EDGEONE_RETRY_DELAYS_SECONDS: "0",
      EDGEONE_TEST_FAIL_UNTIL: "2",
    })

    expect(result.status).toBe(7)
    expect((await readFile(fixture.countFile, "utf8")).trim()).toBe("2")
    expect(result.stderr).toContain("EDGEONE_FAILURE_CLASS=endpoint_unavailable")
  })

  it("rejects an out-of-range attempt budget before invoking the CLI", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture, {
      EDGEONE_MAX_ATTEMPTS: "4",
      EDGEONE_RETRY_DELAYS_SECONDS: "0 0 0",
    })

    expect(result.status).toBe(2)
    expect(result.stderr).toContain("integer from 1 to 3")
    await expect(readFile(fixture.countFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("treats CLI success as authoritative when output capture fails", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture, {
      EDGEONE_TEE_BIN: fixture.failingTeePath,
    })

    expect(result.status).toBe(0)
    expect((await readFile(fixture.countFile, "utf8")).trim()).toBe("1")
    expect(result.stderr).toContain("treating CLI success as authoritative")
  })

  it("does not retry when output capture fails and the CLI also fails", async () => {
    const fixture = await createFixture()
    const result = runDeploy(fixture, {
      EDGEONE_TEE_BIN: fixture.failingTeePath,
      EDGEONE_TEST_FAIL_UNTIL: "1",
      EDGEONE_TEST_FAILURE_STAGE: "post-deploy",
    })

    expect(result.status).toBe(7)
    expect((await readFile(fixture.countFile, "utf8")).trim()).toBe("1")
    expect(result.stderr).toContain("EDGEONE_FAILURE_CLASS=deployment_ambiguous")
    expect(result.stderr).toContain("output capture failed")
  })
})
