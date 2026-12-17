import type { AppMode, AppSurface } from "../types.js"

/**
 * The Web surface re-exports the shared diagnostics contract owned by
 * `@tuckmark/core` so browser, DEVD and readers agree on one event format.
 */
export * from "../../../../packages/core/src/diagnostics.js"

export type DiagnosticRuntimeDescriptor = {
  readonly appVersion: string
  readonly buildRef: string
  readonly surface: AppSurface | "unknown"
  readonly mode: AppMode | "unknown"
  readonly route: string
}
