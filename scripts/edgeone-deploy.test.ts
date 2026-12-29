import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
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
fail_until="\${EDGEONE_TEST_FAIL_UNTIL:-0}"
if (( count <= fail_until )); then
  case "\${EDGEONE_TEST_FAILURE_STAGE:-preflight}" in
    preflight)
      echo "[cli] Using provided API token for deployment..."
      echo "[cli] check and set region failed: AxiosError: timeout of 15000ms exceeded" >&2
      echo "[cli] Deployment failed: Invalid EDGEONE_PAGES_API_TOKEN." >&2
      ;;
    preflight-reordered)
      echo "[cli] Deployment failed: Invalid EDGEONE_PAGES_API_TOKEN." >&2
      echo "[cli] check and set region failed: AxiosError: timeout of 15000ms exceeded" >&2
      echo "[cli] Using provided API token for deployment..."
      ;;
    post-deploy)
      echo "[cli] Validating API endpoint..."
      echo "[cli] Uploading folder to EdgeOne COS..."
      echo "[cli] Deployment failed after remote acceptance." >&2
      ;;
    permanent)
      echo "[cli] Deployment failed: Invalid EDGEONE_PAGES_API_TOKEN." >&2
      ;;
    auth-rejected)
      echo "[cli] API request failed (401): Unauthorized" >&2
      ;;
    project-permission)
      echo "[cli] PROJECT_ACCESS_DENIED: project permission denied" >&2
      ;;
    *)
      echo "unsupported test failure stage: \${EDGEONE_TEST_FAILURE_STAGE:-}" >&2
      exit 2
      ;;
  esac
  exit 7
fi
echo "[cli] Deploy Success"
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
  failingTeePath: string
  countFile: string
  argsFile: string
  tokenFile: string
}

async function createFixture(): Promise<DeployFixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-edgeone-test-"))
  cleanup.push(root)
  const site = path.join(root, "site")
  await mkdir(site)
  const fakeBunxPath = path.join(root, "fake-edgeone-bunx")
  const failingTeePath = path.join(root, "failing-tee")
  await writeFile(fakeBunxPath, fakeBunx, { encoding: "utf8", mode: 0o755 })
  await writeFile(failingTeePath, failingTee, { encoding: "utf8", mode: 0o755 })
  return {
    root,
    site,
    fakeBunxPath,
    failingTeePath,
    countFile: path.join(root, "count"),
    argsFile: path.join(root, "args"),
    tokenFile: path.join(root, "token"),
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
      EDGEONE_RETRY_DELAYS_SECONDS: "0 0",
      ...env,
    },
  })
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
