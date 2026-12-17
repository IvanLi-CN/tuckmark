import type { AppMode, AppSurface } from "../types.js"
import { installGlobalDiagnosticCapture } from "./capture.js"
import { readDiagnosticBuildMetadata } from "./environment.js"
import { DiagnosticLogger } from "./logger.js"
import { sanitizeDiagnosticText, sanitizeDiagnosticUrl } from "./sanitize.js"
import { DIAGNOSTIC_CODES } from "./types.js"

export const diagnostics = new DiagnosticLogger()

let bootstrapped = false

/**
 * Boot the browser diagnostic logger: environment descriptor, global error and
 * rejection capture, one `app.boot` event and persistence start.
 *
 * Safe to call from StrictMode effects; only the first call emits the boot
 * event, later calls refresh the descriptor.
 */
export function initializeDiagnostics(input: {
  surface: AppSurface
  mode: AppMode
  route: string
}): void {
  const build = readDiagnosticBuildMetadata()
  const route = sanitizeDiagnosticUrl(input.route)
  diagnostics.setDescriptor({
    appVersion: build.appVersion,
    buildRef: build.buildRef,
    surface: input.surface,
    mode: input.mode,
    route,
  })
  if (bootstrapped) {
    return
  }
  bootstrapped = true
  installGlobalDiagnosticCapture(diagnostics)
  diagnostics.info("app", DIAGNOSTIC_CODES.appBoot, {
    message: "应用已启动。",
    data: {
      surface: input.surface,
      mode: input.mode,
      appVersion: build.appVersion || null,
      buildRef: build.buildRef || null,
      route,
      language: typeof navigator === "undefined" ? null : navigator.language,
      userAgent:
        typeof navigator === "undefined" ? null : sanitizeDiagnosticText(navigator.userAgent),
    },
  })
  void diagnostics.start()
}

export * from "./bundle.js"
export * from "./capture.js"
export * from "./environment.js"
export * from "./helpers.js"
export * from "./idb-sink.js"
export * from "./logger.js"
export * from "./ring-buffer.js"
export * from "./sanitize.js"
export * from "./types.js"
