import { afterEach, describe, expect, it } from "vitest"

import {
  claimDeviceProbe,
  DEVICE_PROBE_INTERVAL_MS,
  resetDeviceProbeThrottle,
} from "./device-probe-throttle.js"

afterEach(() => {
  resetDeviceProbeThrottle()
})

describe("device probe throttle", () => {
  it("allows one probe per printer per interval", () => {
    expect(claimDeviceProbe("printer-a", 1_000)).toEqual({ allowed: true })
    expect(claimDeviceProbe("printer-a", 1_000 + DEVICE_PROBE_INTERVAL_MS - 1)).toEqual({
      allowed: false,
      waitSeconds: 1,
    })
    expect(claimDeviceProbe("printer-b", 1_000 + DEVICE_PROBE_INTERVAL_MS - 1)).toEqual({
      allowed: true,
    })
    expect(claimDeviceProbe("printer-a", 1_000 + DEVICE_PROBE_INTERVAL_MS)).toEqual({
      allowed: true,
    })
  })

  it("reports rounded wait seconds and resets cleanly", () => {
    expect(claimDeviceProbe("printer-a", 0)).toEqual({ allowed: true })
    expect(claimDeviceProbe("printer-a", 2_100)).toEqual({ allowed: false, waitSeconds: 8 })
    resetDeviceProbeThrottle()
    expect(claimDeviceProbe("printer-a", 2_100)).toEqual({ allowed: true })
  })
})
