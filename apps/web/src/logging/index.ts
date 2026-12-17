import {
  sanitizeDiagnosticText,
  sanitizeDiagnosticUrl,
} from "../../../../packages/core/src/diagnostics.js"
import type { AppMode, AppSurface } from "../types.js"
import { installGlobalDiagnosticCapture } from "./capture.js"
import { DiagnosticsDataDirectoryPersistence } from "./data-directory.js"
import { readDiagnosticBuildMetadata } from "./environment.js"
import { DiagnosticLogger } from "./logger.js"
import { DIAGNOSTIC_CODES } from "./types.js"

export const diagnostics = new DiagnosticLogger()

/**
 * Opt-in persistence into the DEVD data directory. Off by default; the `/system`
 * card flips it, and a failed sink degrades to browser-only with one warn.
 */
export const diagnosticsDataDirectory = new DiagnosticsDataDirectoryPersistence({
  onChange: () => diagnostics.notifyStatusChanged(),
  onDegraded: (reason) => {
    diagnostics.warn("app", DIAGNOSTIC_CODES.diagnosticsPersistDegraded, {
      message: "数据目录诊断日志不可用，已回退为仅浏览器日志。",
      data: { reason, mode: "browser-only" },
    })
  },
})

diagnostics.setSecondarySink(diagnosticsDataDirectory)
diagnostics.setServerEventsSource(() => diagnosticsDataDirectory.readServerEvents())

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
  diagnosticsDataDirectory.configure({ surface: input.surface, mode: input.mode })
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

export * from "../../../../packages/core/src/diagnostics.js"
export * from "./bundle.js"
export * from "./capture.js"
export * from "./data-directory.js"
export * from "./environment.js"
export * from "./helpers.js"
export * from "./idb-sink.js"
export * from "./logger.js"
export * from "./ring-buffer.js"
export * from "./types.js"
