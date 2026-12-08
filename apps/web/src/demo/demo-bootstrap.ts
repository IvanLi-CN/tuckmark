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
  type DemoShareState,
} from "./demo-types.js"
import { joinDemoPath, parseDemoRequest, writeDemoSearchParams } from "./demo-url-state.js"

export type DemoBootstrapResult =
  | { kind: "runtime" }
  | { kind: "demo" }
  | { kind: "scene-not-found"; requested: string }
  | { kind: "failed"; reason: string }

let bootstrapResult: DemoBootstrapResult | null = null
let uninstallTransportGuard: (() => void) | null = null

/**
 * Demo bootstrap is a hard precondition: the runtime state and transport guard
 * are installed before React renders, before the API client is created, and
 * before any live data stream subscribes. When installation fails the App must
 * show the safe error surface instead of falling back to the real backend.
 */
export function ensureDemoBootstrap(search: string, pathname: string): DemoBootstrapResult {
  if (bootstrapResult) {
    return bootstrapResult
  }

  const parsed = parseDemoRequest(search)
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
