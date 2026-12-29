import {
  sanitizeDiagnosticText,
  sanitizeDiagnosticUrl,
} from "../../../../packages/core/src/diagnostics.js"
import type { AppMode, AppSurface } from "../types.js"
import type { DiagnosticRuntimeDescriptor } from "./types.js"
import { DIAGNOSTICS_ENVIRONMENT_SCHEMA } from "./types.js"

export type DiagnosticsEnvironment = {
  readonly schema: typeof DIAGNOSTICS_ENVIRONMENT_SCHEMA
  readonly capturedAt: string
  readonly appVersion: string
  readonly buildRef: string
  readonly surface: AppSurface | "unknown"
  readonly mode: AppMode | "unknown"
  readonly route: string
  readonly language: string | null
  readonly languages: readonly string[]
  readonly userAgent: string | null
  readonly platform: string | null
  readonly timezone: string | null
  readonly online: boolean | null
  readonly displayMode: "browser" | "standalone" | "unknown"
  readonly viewport: { readonly width: number; readonly height: number } | null
  readonly devicePixelRatio: number | null
}

export type DiagnosticBuildMetadata = {
  readonly appVersion: string
  readonly buildRef: string
}

/**
 * Read the Vite-injected build identity. The `typeof` guard keeps unit tests,
 * Storybook and any non-Vite entry from throwing on missing globals.
 */
export function readDiagnosticBuildMetadata(): DiagnosticBuildMetadata {
  const runtimeGlobals = globalThis as typeof globalThis & {
    __TUCKMARK_APP_VERSION__?: string
    __TUCKMARK_BUILD_REF__?: string
  }
  let appVersion = ""
  let buildRef = ""
  try {
    appVersion =
      typeof __TUCKMARK_APP_VERSION__ === "string"
        ? __TUCKMARK_APP_VERSION__
        : (runtimeGlobals.__TUCKMARK_APP_VERSION__ ?? "")
    buildRef =
      typeof __TUCKMARK_BUILD_REF__ === "string"
        ? __TUCKMARK_BUILD_REF__
        : (runtimeGlobals.__TUCKMARK_BUILD_REF__ ?? "")
  } catch {
    appVersion = runtimeGlobals.__TUCKMARK_APP_VERSION__ ?? ""
    buildRef = runtimeGlobals.__TUCKMARK_BUILD_REF__ ?? ""
  }
  return { appVersion: appVersion.trim(), buildRef: buildRef.trim() }
}

function readDisplayMode(): DiagnosticsEnvironment["displayMode"] {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "unknown"
  }
  try {
    return window.matchMedia("(display-mode: standalone)").matches ? "standalone" : "browser"
  } catch {
    return "unknown"
  }
}

export function captureDiagnosticEnvironment(input: {
  descriptor: DiagnosticRuntimeDescriptor
  now?: () => number
}): DiagnosticsEnvironment {
  const now = input.now ?? (() => Date.now())
  const navigatorLike = typeof navigator === "undefined" ? null : navigator
  const build = readDiagnosticBuildMetadata()
  let timezone: string | null = null
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    timezone = null
  }
  const viewport =
    typeof window === "undefined" ? null : { width: window.innerWidth, height: window.innerHeight }
  return {
    schema: DIAGNOSTICS_ENVIRONMENT_SCHEMA,
    capturedAt: new Date(now()).toISOString(),
    appVersion: input.descriptor.appVersion || build.appVersion,
    buildRef: input.descriptor.buildRef || build.buildRef,
    surface: input.descriptor.surface,
    mode: input.descriptor.mode,
    route: sanitizeDiagnosticText(sanitizeDiagnosticUrl(input.descriptor.route)),
    language: navigatorLike?.language ?? null,
    languages: navigatorLike?.languages ? [...navigatorLike.languages] : [],
    userAgent: navigatorLike?.userAgent ?? null,
    platform: navigatorLike?.platform ?? null,
    timezone,
    online: typeof navigatorLike?.onLine === "boolean" ? navigatorLike.onLine : null,
    displayMode: readDisplayMode(),
    viewport,
    devicePixelRatio: typeof window === "undefined" ? null : window.devicePixelRatio,
  }
}
