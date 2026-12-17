import React from "react"
import { diagnostics } from "./logging/index.js"
import { DIAGNOSTIC_CODES } from "./logging/types.js"
import type { AppContext } from "./types.js"

export type PwaOfflineReadinessStatus = "unsupported" | "idle" | "pending" | "complete" | "error"

async function waitForCompleteOfflineVersion(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    throw new Error("service worker unsupported")
  }

  const registration = await navigator.serviceWorker.ready
  if (!registration.active) {
    throw new Error("no active service worker available for offline readiness")
  }
}

export function usePwaOfflineReadiness(
  context: AppContext,
  enabled: boolean
): PwaOfflineReadinessStatus {
  const [status, setStatus] = React.useState<PwaOfflineReadinessStatus>(() =>
    import.meta.env.PROD &&
    (context.surface === "browser-static" || context.surface === "server-http") &&
    context.mode === "runtime"
      ? "idle"
      : "unsupported"
  )

  React.useEffect(() => {
    if (
      !enabled ||
      !import.meta.env.PROD ||
      (context.surface !== "browser-static" && context.surface !== "server-http") ||
      context.mode !== "runtime"
    ) {
      setStatus(
        import.meta.env.PROD &&
          (context.surface === "browser-static" || context.surface === "server-http") &&
          context.mode === "runtime"
          ? "idle"
          : "unsupported"
      )
      return
    }

    let cancelled = false
    setStatus("pending")
    void waitForCompleteOfflineVersion()
      .then(() => {
        if (!cancelled) {
          setStatus("complete")
          diagnostics.info("pwa", DIAGNOSTIC_CODES.pwaOffline, {
            message: "PWA 离线缓存已就绪。",
            data: { status: "complete" },
          })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus("error")
          diagnostics.warn("pwa", DIAGNOSTIC_CODES.pwaOffline, {
            message: "PWA 离线缓存尚未就绪。",
            data: { status: "error" },
          })
        }
      })

    return () => {
      cancelled = true
    }
  }, [context.mode, context.surface, enabled])

  return status
}
