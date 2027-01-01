/**
 * Shared per-printer probe throttle.
 *
 * The assistant tool and the workbench UI both probe through the same runtime
 * seam. Keeping one 10-second gate here prevents the palette, the device
 * drawer, and the model from hammering a printer independently.
 */

export const DEVICE_PROBE_INTERVAL_MS = 10_000

const lastProbeAt = new Map<string, number>()

export type DeviceProbeClaim =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly waitSeconds: number }

export function claimDeviceProbe(printerId: string, now = Date.now()): DeviceProbeClaim {
  const previous = lastProbeAt.get(printerId)
  if (previous !== undefined && now - previous < DEVICE_PROBE_INTERVAL_MS) {
    return {
      allowed: false,
      waitSeconds: Math.ceil((DEVICE_PROBE_INTERVAL_MS - (now - previous)) / 1000),
    }
  }
  lastProbeAt.set(printerId, now)
  return { allowed: true }
}

export function resetDeviceProbeThrottle(): void {
  lastProbeAt.clear()
}
