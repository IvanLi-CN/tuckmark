import React from "react"

import {
  createAgentImportDemoClient,
  createAgentImportDemoSession,
} from "./agent-import-demo-data.js"
import { AgentImportPage } from "./agent-import-page.js"
import type { ApiClient } from "./api-client.js"
import { AppLaunchSplash } from "./app-launch-splash.js"
import {
  type DemoBootstrapResult,
  ensureDemoBootstrap,
  ensureDemoRuntimeForContext,
} from "./demo/demo-bootstrap.js"
import { DemoFailureSurface } from "./demo/demo-failure-surface.js"
import { DEMO_SCENE_ROUTES, routeToDemoScene } from "./demo/demo-runtime.js"
import { withDemoSearch } from "./demo/demo-url-state.js"
import { resolveAppContext, resolveBasePath } from "./runtime.js"
import type { AppContext } from "./types.js"

const LazyWorkbenchApp = React.lazy(async () => {
  const module = await import("./workbench-app.js")
  return { default: module.WorkbenchApp }
})

export type AppBootstrapState = {
  currentRouteChunkReady?: boolean
}

export type AppProps = {
  client?: ApiClient
  context?: AppContext
  bootstrapState?: AppBootstrapState
}

export function resolveAppRoutePathname(pathname: string, basePath = ""): string {
  const normalizedBasePath = basePath.replace(/\/+$/u, "")
  if (
    normalizedBasePath &&
    (pathname === normalizedBasePath || pathname.startsWith(`${normalizedBasePath}/`))
  ) {
    return pathname.slice(normalizedBasePath.length) || "/"
  }
  return pathname
}

function resolveBootstrap(props: AppProps, pathname: string): DemoBootstrapResult {
  if (props.context) {
    ensureDemoRuntimeForContext(props.context)
    return { kind: props.context.mode === "demo" ? "demo" : "runtime" }
  }
  const search = typeof window === "undefined" ? "" : window.location.search
  return ensureDemoBootstrap(search, pathname)
}

/**
 * `demo=<scene-id>` selects the scene, and the formal route is the canonical
 * address for it. Rewriting history before the router mounts keeps the SPA in
 * one document and preserves the build base path, so `/demo/templates` stays
 * inside the sub-app instead of escaping to the root entry.
 */
function resolveCanonicalDemoPath(pathname: string, basePath: string, context: AppContext): string {
  const scene = context.demo?.sceneId
  if (!scene || !context.demo?.explicitScene) {
    return pathname
  }
  const route = DEMO_SCENE_ROUTES[scene]
  if (routeToDemoScene(pathname) === scene) {
    return pathname
  }
  const nextPath = `${basePath}${route}`
  if (typeof window !== "undefined") {
    window.history.replaceState(
      window.history.state,
      "",
      `${nextPath}${window.location.search}${window.location.hash}`
    )
  }
  return nextPath
}

export function App(props: AppProps = {}) {
  const basePath =
    props.context?.basePath ??
    resolveBasePath(import.meta.env as Record<string, string | undefined>)
  const requestedPathname =
    typeof window === "undefined" ? "" : resolveAppRoutePathname(window.location.pathname, basePath)
  // The pathname is already base-path-free here, so it is the reliable scene
  // source for a bare `/demo/canvas` deep link.
  const demoRouteScene = routeToDemoScene(requestedPathname)
  const context =
    props.context ??
    resolveAppContext(
      import.meta.env as Record<string, string | undefined>,
      undefined,
      demoRouteScene ? { demoScene: demoRouteScene } : undefined
    )
  const bootstrap = resolveBootstrap(props, requestedPathname)

  if (bootstrap.kind === "scene-not-found" || bootstrap.kind === "failed") {
    return <DemoFailureSurface result={bootstrap} basePath={basePath} />
  }

  const pathname = props.context
    ? requestedPathname
    : resolveCanonicalDemoPath(requestedPathname, basePath, context)

  if (/^\/agent-import\/[^/]+/u.test(pathname)) {
    if (pathname === "/agent-import/demo" && context.mode === "demo") {
      return (
        <AgentImportPage
          sessionId="demo-agent-import-session"
          initialSession={createAgentImportDemoSession()}
          client={createAgentImportDemoClient()}
          basePath={basePath}
        />
      )
    }
    if (pathname.startsWith("/agent-import/demo")) {
      return (
        <DemoFailureSurface
          result={{ kind: "failed", reason: "demo-only route" }}
          basePath={basePath}
        />
      )
    }
    return <AgentImportPage basePath={basePath} />
  }
  return (
    <React.Suspense fallback={<AppLaunchSplash />}>
      <LazyWorkbenchApp {...props} startupShell="auto" />
    </React.Suspense>
  )
}
