import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { buildReleasePlan } from "../../.github/scripts/release-plan.mjs"
import { resolveRuntimeBuildMetadata } from "./build-metadata.js"
import {
  createPwaHtmlTags,
  createPwaManifest,
  createRuntimeBuildMetadataSource,
  createServiceWorkerSource,
  hashPwaString,
  resolveApiOrigin,
  resolveAppVersion,
  resolveBuildRef,
  resolvePublicBase,
  resolveRepositoryUrl,
  resolveRightsUrl,
} from "./vite.config.js"

describe("resolveApiOrigin", () => {
  it("prefers explicit api origin", () => {
    expect(
      resolveApiOrigin({
        TUCKMARK_API_ORIGIN: "http://127.0.0.1:5171",
        TUCKMARK_SERVER_PORT: "5210",
      })
    ).toBe("http://127.0.0.1:5171")
  })

  it("falls back to the configured server port", () => {
    expect(
      resolveApiOrigin({
        TUCKMARK_SERVER_PORT: "5171",
      })
    ).toBe("http://127.0.0.1:5171")
  })

  it("uses the default server port when nothing is configured", () => {
    expect(resolveApiOrigin({})).toBe("http://127.0.0.1:5210")
  })
})

describe("resolvePublicBase", () => {
  it("keeps the dev server on an absolute root base even for browser-static surface", () => {
    expect(resolvePublicBase({ TUCKMARK_WEB_SURFACE: "browser-static" }, "serve")).toBe("/")
  })

  it("uses a relative base only for browser-static builds", () => {
    expect(resolvePublicBase({ TUCKMARK_WEB_SURFACE: "browser-static" }, "build")).toBe("./")
  })

  it("keeps server-http builds on the root base", () => {
    expect(resolvePublicBase({ TUCKMARK_WEB_SURFACE: "server-http" }, "build")).toBe("/")
  })
})

describe("PWA build assets", () => {
  it("defines relative head tags for browser-static install metadata", () => {
    expect(createPwaHtmlTags()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tag: "link",
          attrs: expect.objectContaining({ rel: "manifest", href: "./manifest.webmanifest" }),
        }),
        expect.objectContaining({
          tag: "link",
          attrs: expect.objectContaining({ rel: "icon", href: "./pwa/tuckmark-favicon.svg" }),
        }),
        expect.objectContaining({
          tag: "link",
          attrs: expect.objectContaining({
            rel: "apple-touch-icon",
            href: "./pwa/tuckmark-apple-touch-icon-120.png",
          }),
        }),
        expect.objectContaining({
          tag: "link",
          attrs: expect.objectContaining({
            rel: "apple-touch-icon",
            href: "./pwa/tuckmark-apple-touch-icon-152.png",
          }),
        }),
        expect.objectContaining({
          tag: "link",
          attrs: expect.objectContaining({
            rel: "apple-touch-icon",
            href: "./pwa/tuckmark-apple-touch-icon-167.png",
          }),
        }),
        expect.objectContaining({
          tag: "link",
          attrs: expect.objectContaining({
            rel: "apple-touch-icon",
            href: "./pwa/tuckmark-apple-touch-icon-180.png",
          }),
        }),
      ])
    )
  })

  it("defines root-relative head tags for server-http install metadata", () => {
    expect(createPwaHtmlTags("/")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tag: "link",
          attrs: expect.objectContaining({ rel: "manifest", href: "/manifest.webmanifest" }),
        }),
        expect.objectContaining({
          tag: "meta",
          attrs: expect.objectContaining({
            name: "tuckmark-service-worker",
            content: "/sw.js",
          }),
        }),
      ])
    )
  })

  it("uses relative manifest and icon URLs for browser-static Pages builds", () => {
    const manifest = createPwaManifest()

    expect(manifest).toMatchObject({
      start_url: "./",
      scope: "./",
      display: "standalone",
    })
    expect(manifest.icons).toEqual([
      {
        src: "./pwa/tuckmark-icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "./pwa/tuckmark-icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "./pwa/tuckmark-icon-maskable-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "./pwa/tuckmark-icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ])
  })

  it("uses root-relative manifest and icon URLs for server-http builds", () => {
    const manifest = createPwaManifest("/")

    expect(manifest).toMatchObject({ start_url: "/", scope: "/", display: "standalone" })
    expect(manifest.icons[0]).toMatchObject({ src: "/pwa/tuckmark-icon-192.png" })
  })

  it("generates a service worker that publishes only complete offline app versions", () => {
    const source = createServiceWorkerSource({
      version: "test-version",
      versionMetadataFile: "version.json",
      assets: [
        { url: "./index.html", revision: "index" },
        { url: "./assets/route-templates.js", revision: "route" },
        { url: "./assets/feature-fonts.css", revision: "feature" },
        { url: "./pwa/tuckmark-icon-192.png", revision: "icon" },
      ],
    })

    expect(source).toContain("tuckmark-app-")
    expect(source).toContain('"./index.html"')
    expect(source).toContain('"./assets/route-templates.js"')
    expect(source).toContain('"./assets/feature-fonts.css"')
    expect(source).toContain('"./pwa/tuckmark-icon-192.png"')
    expect(source).toContain('const CACHE_READY_MARKER = "./__tuckmark-cache-ready__"')
    expect(source).toContain("cache.addAll(PRECACHE_ASSETS.map((asset) => asset.url))")
    expect(source).toContain("await cache.put(\n    CACHE_READY_MARKER")
    expect(source).toContain("cache.match(CACHE_READY_MARKER)")
    expect(source).toContain("caches.open(APP_CACHE)")
    expect(source).not.toContain("WARM_ASSETS")
    expect(source).not.toContain("caches.match(request")
    expect(source).toContain('event.data?.type === "SKIP_WAITING"')
    expect(source).toContain('const VERSION_METADATA_URL = "./version.json"')
    expect(source).toContain(
      "const versionMetadataPath = new URL(VERSION_METADATA_URL, self.location.href).pathname"
    )
    expect(source).toContain('requestUrl.pathname.startsWith("/api/")')
    expect(source).toContain('request.headers.get("accept")?.includes("text/event-stream")')
    expect(source).toContain('request.mode === "navigate"')
  })

  it("changes service worker output when same-url bundle content changes", () => {
    const first = createServiceWorkerSource({
      version: hashPwaString("./assets/app.js:first-content"),
      versionMetadataFile: "version.json",
      assets: [{ url: "./assets/app.js", revision: hashPwaString("first-content") }],
    })
    const second = createServiceWorkerSource({
      version: hashPwaString("./assets/app.js:second-content"),
      versionMetadataFile: "version.json",
      assets: [{ url: "./assets/app.js", revision: hashPwaString("second-content") }],
    })

    expect(first).not.toBe(second)
  })

  it("serializes a standalone runtime version probe payload", () => {
    expect(
      createRuntimeBuildMetadataSource({
        appVersion: "0.2.0-preview.11",
        buildRef: "e499426",
      })
    ).toBe('{\n  "appVersion": "0.2.0-preview.11",\n  "buildRef": "e499426"\n}\n')
  })
})

describe("footer metadata", () => {
  it("uses package and repository defaults", () => {
    expect(resolveAppVersion({})).toBe("0.1.0")
    expect(resolveBuildRef({})).toBe("")
    expect(resolveRepositoryUrl({})).toBe("https://github.com/IvanLi-CN/tuckmark")
    expect(resolveRightsUrl({})).toBe("https://ivanli.cc/")
  })

  it("allows builds to override metadata", () => {
    const env = {
      TUCKMARK_APP_VERSION: "1.2.3-preview.4",
      TUCKMARK_BUILD_REF: "e4994267326eb940dca6878193b0c514e69a7f0e",
      TUCKMARK_REPOSITORY_URL: "https://example.test/repo/",
      TUCKMARK_RIGHTS_URL: "https://example.test/rights/",
    }

    expect(resolveAppVersion(env)).toBe("1.2.3-preview.4")
    expect(resolveBuildRef(env)).toBe("e499426")
    expect(resolveRepositoryUrl(env)).toBe("https://example.test/repo/")
    expect(resolveRightsUrl(env)).toBe("https://example.test/rights/")
  })

  it("preserves a full build ref for packaged host-tool metadata", () => {
    const env = {
      TUCKMARK_BUILD_REF: "e4994267326eb940dca6878193b0c514e69a7f0e",
      TUCKMARK_BUILD_REF_FULL: "e4994267326eb940dca6878193b0c514e69a7f0e",
    }

    expect(resolveBuildRef(env)).toBe(env.TUCKMARK_BUILD_REF_FULL)
    expect(resolveRuntimeBuildMetadata(env).buildRef).toBe(env.TUCKMARK_BUILD_REF_FULL)
  })

  it("uses the GitHub tag name for release-triggered Pages builds", () => {
    expect(
      resolveAppVersion({
        GITHUB_REF_TYPE: "tag",
        GITHUB_REF_NAME: "v0.2.0-preview.5",
      })
    ).toBe("0.2.0-preview.5")
  })

  it("uses build-only metadata for untagged owner-facing builds", () => {
    expect(
      resolveAppVersion({
        GITHUB_SHA: "e4994267326eb940dca6878193b0c514e69a7f0e",
      })
    ).toBe("")
    expect(
      resolveBuildRef({
        GITHUB_SHA: "e4994267326eb940dca6878193b0c514e69a7f0e",
      })
    ).toBe("e499426")
  })
})

describe("Pages workflow metadata", () => {
  const pagesWorkflow = readFileSync(
    new URL("../../.github/workflows/pages.yml", import.meta.url),
    "utf8"
  )

  it("only deploys Pages from main or an explicit main-ref dispatch", () => {
    expect(pagesWorkflow).not.toContain("release:\n    types: [published]")
    expect(pagesWorkflow).toContain("ref: refs/heads/main")
  })

  it("checks out a requested published tag within the main-ref dispatch", () => {
    expect(pagesWorkflow).toContain('git checkout --detach "refs/tags/$tag_name"')
    expect(pagesWorkflow).not.toContain("github.event.release.tag_name")
  })

  it("accepts an explicit release tag for release workflow dispatches", () => {
    expect(pagesWorkflow).toContain("release_tag:")
    expect(pagesWorkflow).toContain("Validate and check out manual release tag")
    expect(pagesWorkflow).toContain('gh release view "$tag_name" --json tagName')
    expect(pagesWorkflow).toContain("refs/tags/$tag_name:refs/tags/$tag_name")
    expect(pagesWorkflow).toContain("TUCKMARK_APP_VERSION=")
    expect(pagesWorkflow).toContain("TUCKMARK_BUILD_REF=")
    expect(pagesWorkflow).toContain("git rev-parse --short HEAD")
  })

  it("keeps manual Pages dispatches pinned to main when no release tag is provided", () => {
    expect(pagesWorkflow).toContain("ref: refs/heads/main")
    expect(pagesWorkflow).toContain("inputs.release_tag != ''")
  })

  it("deploys the same static site artifact to EdgeOne Makers", () => {
    const buildJob = pagesWorkflow.slice(
      pagesWorkflow.indexOf("  build:"),
      pagesWorkflow.indexOf("\n  deploy:")
    )
    const edgeOneUploadStep = buildJob.slice(
      buildJob.indexOf("- name: Upload EdgeOne site artifact"),
      buildJob.indexOf("- uses: actions/upload-pages-artifact@v3")
    )
    const pagesUploadStep = buildJob.slice(
      buildJob.indexOf("- uses: actions/upload-pages-artifact@v3")
    )
    const deployEdgeOneJob = pagesWorkflow.slice(pagesWorkflow.indexOf("  deploy_edgeone:"))

    expect(pagesWorkflow).toContain("cancel-in-progress: false")
    expect(buildJob).toContain("actions/upload-artifact@v4")
    expect(edgeOneUploadStep).toContain("name: pages-site")
    expect(edgeOneUploadStep).toContain("path: apps/web/dist")
    expect(edgeOneUploadStep).toContain("if-no-files-found: error")
    expect(edgeOneUploadStep).toContain("continue-on-error: true")
    expect(pagesUploadStep).toContain("continue-on-error: true")
    expect(deployEdgeOneJob).toContain("name: Pages EdgeOne Deploy")
    expect(deployEdgeOneJob).toContain("needs: build")
    expect(deployEdgeOneJob).toContain("if: github.ref == 'refs/heads/main'")
    expect(deployEdgeOneJob).toContain("permissions:\n      contents: read")
    expect(deployEdgeOneJob).not.toContain("pages: write")
    expect(deployEdgeOneJob).not.toContain("id-token: write")
    expect(deployEdgeOneJob).toContain("persist-credentials: false")
    expect(deployEdgeOneJob).toContain("actions/download-artifact@v4")
    expect(deployEdgeOneJob).toContain("name: pages-site")
    expect(deployEdgeOneJob).toContain("path: apps/web/dist")
    expect(deployEdgeOneJob).toContain('mktemp -d "$RUNNER_TEMP/edgeone-site.XXXXXX"')
    expect(deployEdgeOneJob).toContain('cp -R apps/web/dist/. "$edgeone_artifact_dir/"')
    expect(deployEdgeOneJob).toContain(".github/scripts/deploy-edgeone.sh")
    expect(deployEdgeOneJob).toContain("EDGEONE_API_TOKEN: $" + "{{ secrets.EDGEONE_API_TOKEN }}")
    expect(deployEdgeOneJob).toContain(
      "EDGEONE_PROJECT_NAME: $" + "{{ vars.EDGEONE_PROJECT_NAME }}"
    )
    expect(deployEdgeOneJob).toContain(
      'bash .github/scripts/deploy-edgeone.sh "$EDGEONE_ARTIFACT_DIR" "$EDGEONE_PROJECT_NAME" pages-production'
    )
  })
})

describe("Release workflow Pages redeploy", () => {
  const releaseWorkflow = readFileSync(
    new URL("../../.github/workflows/release.yml", import.meta.url),
    "utf8"
  )
  const notifyReleaseFailureWorkflow = readFileSync(
    new URL("../../.github/workflows/notify-release-failure.yml", import.meta.url),
    "utf8"
  )

  it("dispatches Pages after publishing a GitHub Release", () => {
    expect(releaseWorkflow).toContain("actions: write")
    expect(releaseWorkflow).toContain("pull-requests: read")
    expect(releaseWorkflow).toContain("gh workflow run pages.yml --ref main -f release_tag")
  })

  it("publishes release notes from a generated notes file instead of an inline placeholder", () => {
    expect(releaseWorkflow).toContain("Render release notes and context")
    expect(releaseWorkflow).toContain("node .github/scripts/release-notes.mjs")
    expect(releaseWorkflow).toContain("--notes-file work/release/context/release-notes.md")
    expect(releaseWorkflow).not.toContain('--notes "Tuckmark release $VERSION"')
  })

  it("renders release notes before native host-tools jobs begin", () => {
    expect(releaseWorkflow.indexOf("Render release notes and context")).toBeLessThan(
      releaseWorkflow.indexOf("build-host-tools:")
    )
  })

  it("uploads a release context artifact before publishing the release", () => {
    expect(releaseWorkflow).toContain("Upload release context artifact")
    expect(releaseWorkflow).toContain("steps.release-notes.outputs.artifact_name")
    expect(releaseWorkflow).toContain("work/release/release-context.json")
    expect(releaseWorkflow).toContain("work/release/release-notes.md")
    expect(releaseWorkflow.indexOf("Upload release context artifact")).toBeLessThan(
      releaseWorkflow.indexOf("build-host-tools:")
    )
  })

  it("builds, verifies, and publishes the four native host-tools assets", () => {
    for (const target of ["darwin-arm64", "darwin-x64", "linux-x64", "windows-x64"]) {
      expect(releaseWorkflow).toContain(`target: ${target}`)
    }
    expect(releaseWorkflow).toContain("name: host-tools-$" + "{{ matrix.target }}")
    expect(releaseWorkflow).toContain("scripts/verify-host-tools.mjs")
    expect(releaseWorkflow).toContain("Archive host tools for permission-preserving transfer")
    expect(releaseWorkflow).toContain("Rehydrate and verify transferred host tools")
    expect(releaseWorkflow).toContain(
      "work/release/transfer/tuckmark-$" + "{{ matrix.target }}.tar.gz"
    )
    expect(releaseWorkflow).toContain("for target in darwin-arm64 darwin-x64 linux-x64")
    expect(releaseWorkflow).toContain("tuckmark-host-tools-$" + "{target}.tar.gz")
    expect(releaseWorkflow).toContain("tuckmark-host-tools-windows-x64.zip")
    expect(releaseWorkflow).toContain("SHA256SUMS")
    expect(releaseWorkflow).toContain("Download and verify published release assets")
    expect(releaseWorkflow).toContain("scripts/verify-release-skills.mjs")
    expect(releaseWorkflow.indexOf("Rehydrate and verify transferred host tools")).toBeLessThan(
      releaseWorkflow.indexOf("Publish GitHub Release")
    )
  })

  it("starts the sync server through the explicit DEVD entrypoint", () => {
    const syncPlaywrightConfig = readFileSync("playwright.config.sync.ts", "utf8")

    expect(syncPlaywrightConfig).toContain("packages/server/dist/entry.js")
    expect(syncPlaywrightConfig).not.toContain("packages/server/dist/index.js")
  })

  it("lets release failure notification read release context artifacts when they exist", () => {
    expect(notifyReleaseFailureWorkflow).toContain("Download release context artifact")
    expect(notifyReleaseFailureWorkflow).toContain("pattern: release-context-*")
    expect(notifyReleaseFailureWorkflow).toContain("work/release-context/release-context.json")
    expect(notifyReleaseFailureWorkflow).toContain("Release context artifact unavailable")
  })
})

describe("release train planning", () => {
  it("continues the current higher preview train instead of falling back to a lower patch line", () => {
    const plan = buildReleasePlan(
      {
        intent_id: "pr-101-1111111111111111111111111111111111111111-patch-preview",
        pr_number: 101,
        merge_sha: "1111111111111111111111111111111111111111",
        type_label: "type:patch",
        channel_label: "channel:preview",
      },
      ["v0.1.1", "v0.1.2-preview.7", "v0.2.0-preview.10"],
      "0.1.0"
    )

    expect(plan.requested_version).toBe("v0.1.2")
    expect(plan.current_train_version).toBe("v0.2.0")
    expect(plan.stable_version).toBe("v0.2.0")
    expect(plan.release_version).toBe("v0.2.0-preview.11")
  })

  it("promotes the active preview train when a stable release is published after preview work moved ahead", () => {
    const plan = buildReleasePlan(
      {
        intent_id: "pr-102-2222222222222222222222222222222222222222-patch-stable",
        pr_number: 102,
        merge_sha: "2222222222222222222222222222222222222222",
        type_label: "type:patch",
        channel_label: "channel:stable",
      },
      ["v0.1.1", "v0.2.0-preview.10"],
      "0.1.0"
    )

    expect(plan.release_version).toBe("v0.2.0")
  })

  it("starts a new preview train when the requested bump is higher than the current one", () => {
    const plan = buildReleasePlan(
      {
        intent_id: "pr-103-3333333333333333333333333333333333333333-major-preview",
        pr_number: 103,
        merge_sha: "3333333333333333333333333333333333333333",
        type_label: "type:major",
        channel_label: "channel:preview",
      },
      ["v0.1.1", "v0.2.0-preview.10"],
      "0.1.0"
    )

    expect(plan.stable_version).toBe("v1.0.0")
    expect(plan.release_version).toBe("v1.0.0-preview.1")
  })
})
