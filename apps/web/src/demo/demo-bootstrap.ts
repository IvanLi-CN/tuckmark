import { setRuntimeDataMode } from "../runtime-data-mode.js"
import type { AppContext } from "../types.js"
import {
  clearDemoRuntime,
  getDemoRuntime,
  installDemoRuntime,
  isDemoRuntimeInstalled,
  routeToDemoScene,
  setDemoScene,
} from "./demo-runtime.js"
import { installDemoTransportGuard } from "./demo-transport-guard.js"
import {
  DEFAULT_DEMO_SHARE_STATE,
  type DemoNetworkMode,
  type DemoSceneId,
  type DemoShareState,
} from "./demo-types.js"
import {
  DEMO_PARAM,
  DEMO_SCENE_FALLBACK,
  joinDemoPath,
  parseDemoRequest,
  writeDemoSearchParams,
} from "./demo-url-state.js"

export type DemoBootstrapResult =
  | { kind: "runtime" }
  | { kind: "demo" }
  | { kind: "scene-not-found"; requested: string }
  | { kind: "failed"; reason: string }

/**
 * Only the demo-only `/demo/` build target may derive a scene from the route:
 * it serves `/demo/canvas` without `?demo=`. The runtime build must never take
 * this path, because every formal route also maps to a scene id and would
 * silently flip runtime into demo.
 */
export function readEntryDemoRequest(
  search: string,
  pathname: string,
  options?: { demoOnlyBuild?: boolean }
): {
  search: string
  sceneId: DemoSceneId
} | null {
  const parsed = parseDemoRequest(search)
  if (parsed.kind === "demo") {
    return { search, sceneId: parsed.sceneId }
  }
  if (parsed.kind !== "runtime" || !options?.demoOnlyBuild) {
    return null
  }
  // The demo-only entry is demo everywhere: a path that has no scene mapping
  // yet must still boot the demo runtime instead of silently falling back to
  // the real one, which would drop the transport guard.
  const scene = routeToDemoScene(pathname) ?? DEMO_SCENE_FALLBACK
  const params = new URLSearchParams(search)
  params.set(DEMO_PARAM, scene)
  return { search: `?${params.toString()}`, sceneId: scene }
}

let bootstrapResult: DemoBootstrapResult | null = null
let uninstallTransportGuard: (() => void) | null = null

/**
 * Demo bootstrap is a hard precondition: the runtime state and transport guard
 * are installed before React renders, before the API client is created, and
 * before any live data stream subscribes. When installation fails the App must
 * show the safe error surface instead of falling back to the real backend.
 */
export function ensureDemoBootstrap(
  search: string,
  pathname: string,
  options?: { demoOnlyBuild?: boolean }
): DemoBootstrapResult {
  if (bootstrapResult) {
    return bootstrapResult
  }

  const entry = readEntryDemoRequest(search, pathname, options)
  const parsed = entry ? parseDemoRequest(entry.search) : parseDemoRequest(search)
  if (parsed.kind === "runtime") {
    clearDemoRuntime()
    setRuntimeDataMode(null)
    bootstrapResult = { kind: "runtime" }
    return bootstrapResult
  }
  if (parsed.kind === "scene-not-found") {
    bootstrapResult = { kind: "scene-not-found", requested: parsed.requested }
    return bootstrapResult
  }

  try {
    uninstallTransportGuard = installDemoTransportGuard()
    installDemoRuntime({
      // Only `demo=<scene-id>` selects a scene at entry. `?demo=true` keeps the
      // current formal route, so `/canvas?demo=true` stays on the canvas.
      sceneId:
        parsed.sceneSource === "param"
          ? parsed.sceneId
          : (routeToDemoScene(pathname) ?? parsed.sceneId),
      explicitScene: parsed.sceneSource === "param",
      share: parsed.share,
    })
    setRuntimeDataMode("demo")
    bootstrapResult = { kind: "demo" }
  } catch (error) {
    uninstallTransportGuard?.()
    uninstallTransportGuard = null
    clearDemoRuntime()
    setRuntimeDataMode(null)
    bootstrapResult = {
      kind: "failed",
      reason: error instanceof Error ? error.message : String(error),
    }
  }
  return bootstrapResult
}

export function getDemoBootstrapResult(): DemoBootstrapResult | null {
  return bootstrapResult
}

/** Keeps the URL canonical (`demo=<scene-id>`) and mirrors the active scene. */
export function syncDemoSceneToPath(pathname: string, basePath = ""): void {
  const scene = routeToDemoScene(pathname)
  if (!scene) {
    return
  }
  setDemoScene(scene)
  if (typeof window === "undefined") {
    return
  }
  const params = new URLSearchParams(window.location.search)
  if (params.get("demo") !== scene) {
    const next = writeDemoSearchParams(params, { sceneId: scene, share: currentShare() })
    const query = next.toString()
    window.history.replaceState(
      window.history.state,
      "",
      `${joinDemoPath(basePath, pathname)}${query ? `?${query}` : ""}${window.location.hash}`
    )
  }
}

function currentShare(): DemoShareState {
  const runtime = getDemoRuntime()
  if (runtime) {
    return runtime.share
  }
  const parsed = parseDemoRequest(typeof window === "undefined" ? "" : window.location.search)
  return parsed.kind === "demo" ? parsed.share : DEFAULT_DEMO_SHARE_STATE
}

/**
 * Story and test seams pass an explicit demo context without a URL. Install the
 * same runtime state so the Inspector and mock transports behave identically.
 */
export function ensureDemoRuntimeForContext(context: Pick<AppContext, "mode" | "demo">): void {
  if (context.mode !== "demo" || isDemoRuntimeInstalled()) {
    return
  }
  installDemoRuntime({
    sceneId: context.demo?.sceneId ?? "workbench",
    explicitScene: context.demo?.explicitScene ?? false,
    share: context.demo?.share ?? {
      persona: "owner",
      network: "healthy",
      data: "seeded",
    },
  })
}

export function resetDemoBootstrapForTest(): void {
  uninstallTransportGuard?.()
  uninstallTransportGuard = null
  clearDemoRuntime()
  setRuntimeDataMode(null)
  bootstrapResult = null
}

/** Mock fault behaviour derived from share state; never touches the network. */
export function readDemoNetworkMode(): DemoNetworkMode {
  return currentShare().network
}
