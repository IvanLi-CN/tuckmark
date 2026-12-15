import {
  type DetongerWasmStatus,
  resolveConfiguredBrowserDirectPathState,
} from "./browser-direct-path.js"
import type { DemoShareState } from "./demo/demo-types.js"
import { parseDemoRequest } from "./demo/demo-url-state.js"
import type { AppContext, AppMode, AppSurface, PrintPathState } from "./types.js"
import detongerWasmStatus from "./wasm/pkg/detonger_wasm_status.js"

declare const __TUCKMARK_WEB_SURFACE__: AppSurface

function resolveInjectedSurfaceFallback(): AppSurface {
  return typeof __TUCKMARK_WEB_SURFACE__ !== "undefined" ? __TUCKMARK_WEB_SURFACE__ : "server-http"
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") && value !== "/" ? value.slice(0, -1) : value
}

function normalizeBasePath(value: string): string {
  if (value === "./" || value === ".") {
    return ""
  }
  return trimTrailingSlash(value)
}

function envFlagEnabled(
  env: Record<string, string | undefined>,
  name: string,
  defaultValue: boolean
): boolean {
  const raw = env[name]?.trim()
  if (!raw) {
    return defaultValue
  }
  return raw !== "0" && raw.toLowerCase() !== "false"
}

export function resolveBasePath(env: Record<string, string | undefined>): string {
  const explicit = env.TUCKMARK_WEB_BASE_PATH?.trim()
  if (explicit) {
    return normalizeBasePath(explicit)
  }

  const base = env.BASE_URL?.trim()
  return base ? normalizeBasePath(base) : ""
}

/** Strips an entry base so route tables always see app-relative paths. */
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

export function resolveSurface(
  env: Record<string, string | undefined>,
  fallback: AppSurface = resolveInjectedSurfaceFallback()
): AppSurface {
  const explicit = env.TUCKMARK_WEB_SURFACE?.trim()
  if (explicit === "browser-static" || explicit === "server-http") {
    return explicit
  }
  return fallback
}

export type ResolveAppContextOverrides = {
  detongerWasmStatus?: DetongerWasmStatus
  demoShare?: DemoShareState
}

export function resolveAppContext(
  env: Record<string, string | undefined>,
  locationLike:
    | {
        search: string
        pathname?: string
      }
    | undefined = typeof window !== "undefined" ? window.location : undefined,
  overrides?: ResolveAppContextOverrides
): AppContext {
  const surface = resolveSurface(env)
  const search = locationLike?.search ?? ""
  const parsed = parseDemoRequest(search)
  const basePath = resolveBasePath(env)
  // Demo is only ever entered through an explicit URL request. Every formal
  // route also maps to a scene id, so deriving a scene from the route would
  // silently flip the runtime surface into demo.
  const resolved = parsed
  // A demo request never degrades into runtime: an unknown scene stays a demo
  // request and is rejected by the bootstrap gate instead of leaking live data.
  const mode: AppMode = resolved.kind === "runtime" ? "runtime" : "demo"
  const browserDirectEnabled = envFlagEnabled(env, "TUCKMARK_ENABLE_BROWSER_DIRECT_PRINT", true)
  const serviceApiEnabled = envFlagEnabled(env, "TUCKMARK_ENABLE_SERVER_SIDE_PRINT", false)
  const resolvedDetongerWasmStatus = overrides?.detongerWasmStatus ?? detongerWasmStatus
  const serviceApiPrintPath: PrintPathState =
    mode === "demo"
      ? "mocked"
      : surface === "server-http"
        ? serviceApiEnabled
          ? "available"
          : "disabled"
        : "disabled"

  return {
    // Demo surfaces never address a real API origin, whatever the build surface.
    apiBasePath: surface === "server-http" && mode === "runtime" ? "/api" : "",
    basePath,
    mode,
    surface,
    // `?demo=<scene-id>` names the scene; `demo=true` leaves it to the route.
    demo:
      resolved.kind === "demo"
        ? {
            sceneId: resolved.sceneId,
            explicitScene: resolved.sceneSource === "param",
            share: overrides?.demoShare ?? resolved.share,
          }
        : null,
    capabilities: {
      browserDirectPrintPath: resolveConfiguredBrowserDirectPathState(
        mode,
        browserDirectEnabled,
        resolvedDetongerWasmStatus
      ),
      serviceApiPrintPath,
    },
  }
}
