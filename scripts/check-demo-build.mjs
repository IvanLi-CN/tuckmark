#!/usr/bin/env node

/**
 * Verifies the `/demo/` build artifact contract that unit tests cannot see:
 * the sub-app exists under `dist/demo`, it addresses its assets through the
 * `/demo/` base, and it ships the shared 404 deep-link recovery.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const distRoot = path.join(repoRoot, "apps/web/dist")
const demoRoot = path.join(distRoot, "demo")
const failures = []

function fail(message) {
  failures.push(message)
}

function readIfExists(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8")
  } catch {
    return null
  }
}

const rootIndex = readIfExists(path.join(distRoot, "index.html"))
const demoIndex = readIfExists(path.join(demoRoot, "index.html"))
const root404 = readIfExists(path.join(distRoot, "404.html"))
const demo404 = readIfExists(path.join(demoRoot, "404.html"))

if (!rootIndex) fail("missing apps/web/dist/index.html (root app was not built)")
if (!demoIndex) fail("missing apps/web/dist/demo/index.html (demo sub-app was not built)")

if (rootIndex && !/src="\.\/assets\//u.test(rootIndex)) {
  fail("root index.html must keep relative asset URLs for the browser-static surface")
}
if (demoIndex && !/\/demo\/assets\//u.test(demoIndex)) {
  fail("demo index.html must address assets through the /demo/ base")
}
if (demoIndex && /rel="manifest"/u.test(demoIndex)) {
  fail("demo index.html must not register the PWA manifest link tag")
}
if (demoIndex && /<meta[^>]+name="tuckmark-service-worker"/u.test(demoIndex)) {
  fail("demo index.html must not inject the PWA service worker meta tag")
}
if (!root404) {
  fail("missing apps/web/dist/404.html")
} else if (!root404.includes('var DEMO_PREFIX = "/demo/"')) {
  // GitHub Pages serves only the site-root 404.html, so this is the artifact
  // that actually restores `/demo/**` deep links in production.
  fail("root 404.html must detect /demo/ deep links")
}
if (!demo404) {
  // The preview server uses the per-entry copy; Pages never serves it.
  fail("missing apps/web/dist/demo/404.html (preview-server fallback)")
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`demo build contract: ${failure}`)
  }
  process.exit(1)
}

console.log("demo build contract: ok")
