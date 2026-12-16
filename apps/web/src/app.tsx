import React from "react"

import {
  createAgentImportDemoClient,
  createAgentImportDemoSession,
} from "./agent-import-demo-data.js"
import { AgentImportPage } from "./agent-import-page.js"
import type { ApiClient } from "./api-client.js"
import { AppLaunchSplash } from "./app-launch-splash.js"
import { AssistantDemoInspector } from "./assistant-demo-inspector.js"
import {
  type DemoBootstrapResult,
  ensureDemoBootstrap,
  ensureDemoRuntimeForContext,
} from "./demo/demo-bootstrap.js"
import { DemoFailureSurface } from "./demo/demo-failure-surface.js"
import { DEMO_SCENE_ROUTES, routeToDemoScene } from "./demo/demo-runtime.js"
import { joinDemoPath } from "./demo/demo-url-state.js"
import { resolveAppContext, resolveAppRoutePathname, resolveBasePath } from "./runtime.js"
import type { AppContext } from "./types.js"

export { resolveAppRoutePathname } from "./runtime.js"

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
 * one document and preserves the entry base path, so a scene link never
 * escapes the deployed entry.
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
  const nextPath = joinDemoPath(basePath, route)
  if (typeof window !== "undefined") {
    window.history.replaceState(
      window.history.state,
      "",
      `${nextPath}${window.location.search}${window.location.hash}`
    )
  }
  // Callers test app-relative paths, so the rewrite result must not carry the
  // entry base; the history entry above already keeps it.
  return route
}

export function App(props: AppProps = {}) {
  const basePath =
    props.context?.basePath ??
    resolveBasePath(import.meta.env as Record<string, string | undefined>)
  const requestedPathname =
    typeof window === "undefined" ? "" : resolveAppRoutePathname(window.location.pathname, basePath)
  const context =
    props.context ?? resolveAppContext(import.meta.env as Record<string, string | undefined>)
  const bootstrap = resolveBootstrap(props, requestedPathname)

  if (bootstrap.kind === "scene-not-found" || bootstrap.kind === "failed") {
    return <DemoFailureSurface result={bootstrap} basePath={basePath} />
  }

  const pathname = props.context
    ? requestedPathname
    : resolveCanonicalDemoPath(requestedPathname, basePath, context)

  // Depth-one route: the static build uses a relative asset base, so a nested
  // path such as `/demo/assistant` would resolve `./assets` under `/demo/`.
  // Owner-only inspector for the scripted scenes: a real deployment must not
  // serve fake provider status and scripted conversations at this path.
  if (context.mode === "demo" && (pathname === "/inspector" || pathname === "/inspector/")) {
    return <AssistantDemoInspector />
  }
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
