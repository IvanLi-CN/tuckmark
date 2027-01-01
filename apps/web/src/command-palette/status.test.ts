import { describe, expect, it } from "vitest"

import type { DataDirectoryStatus } from "../data-directory-types.js"
import {
  buildPaletteStatusSummary,
  type PaletteStatusInput,
  resolvePrintActionAvailability,
} from "./status.js"

const dataDirectoryStatus: DataDirectoryStatus = {
  supported: true,
  configured: true,
  directoryName: "TuckmarkData",
  permissionState: "granted",
  health: "healthy",
  manifest: null,
  lastSyncAt: null,
  lastError: null,
  backups: [],
  leaseRole: "writer",
  leaseExpiresAt: null,
  runtimeSummary: {
    exportedAt: "2026-12-28T00:00:00.000Z",
    snapshotUpdatedAt: null,
    templates: 1,
    versions: 1,
    workingCopies: 0,
    materials: 1,
    adjustments: 0,
  },
}

const base: PaletteStatusInput = {
  surface: "browser-static",
  mode: "runtime",
  serviceApiPathState: "disabled",
  browserDirectPathState: "available",
  serviceApiUsable: false,
  hasServerPrinterFlow: false,
  browserDirectAvailable: true,
  selectedPrinterName: null,
  browserPrinterName: "Studio P2",
  dataDirectoryStatus,
  dataDirectoryError: null,
}

describe("palette status summary", () => {
  it("reports the active surface, print path and data directory readiness", () => {
    const summary = buildPaletteStatusSummary(base)
    expect(summary.surface).toBe("Browser static")
    expect(summary.printPath).toMatchObject({ label: "Browser direct", tone: "ok" })
    expect(summary.dataDirectory).toMatchObject({ label: "就绪", tone: "ok" })
  })

  it("marks demo values as simulated and surfaces data-directory read failures", () => {
    const demo = buildPaletteStatusSummary({
      ...base,
      surface: "server-http",
      mode: "demo",
      dataDirectoryError: "IndexedDB unavailable",
    })
    expect(demo.surface).toBe("Demo")
    expect(demo.printPath.label).toBe("演示模拟")
    expect(demo.dataDirectory).toMatchObject({
      label: "读取失败",
      tone: "error",
    })
  })

  it("reports server-http Service API print availability", () => {
    const serverBase = {
      ...base,
      surface: "server-http" as const,
      serviceApiPathState: "available" as const,
      serviceApiUsable: true,
      hasServerPrinterFlow: true,
      browserDirectAvailable: false,
      browserPrinterName: null,
    }
    expect(
      buildPaletteStatusSummary({ ...serverBase, selectedPrinterName: "TM-P2" }).printPath
    ).toMatchObject({
      label: "Service API",
      tone: "ok",
    })
    expect(
      resolvePrintActionAvailability({
        ...serverBase,
        selectedPrinterName: "TM-P2",
        hasPreview: true,
      })
    ).toMatchObject({
      visible: true,
      enabled: true,
      pathLabel: "Service API",
      deviceName: "TM-P2",
    })
    const noPrinter = resolvePrintActionAvailability({
      ...serverBase,
      selectedPrinterName: null,
      hasPreview: true,
    })
    expect(noPrinter).toMatchObject({
      visible: true,
      enabled: false,
      canonicalEntry: "device-drawer",
      pathLabel: "Service API",
    })
    expect(noPrinter.reason).toContain("service-api")
  })

  it("shows disabled print reasons with canonical recovery entries", () => {
    const noPrinter = resolvePrintActionAvailability({
      ...base,
      browserPrinterName: null,
      hasPreview: true,
    })
    expect(noPrinter).toMatchObject({
      visible: true,
      enabled: false,
      canonicalEntry: "device-drawer",
    })
    expect(noPrinter.reason).toContain("未连接")

    const unavailable = resolvePrintActionAvailability({
      ...base,
      browserDirectAvailable: false,
      browserDirectPathState: "disabled",
      browserPrinterName: null,
      hasPreview: true,
    })
    expect(unavailable).toMatchObject({
      visible: true,
      enabled: false,
      canonicalEntry: "system-settings",
    })
  })

  it("hides the print action without a preview", () => {
    expect(
      resolvePrintActionAvailability({
        ...base,
        hasPreview: false,
      })
    ).toMatchObject({ visible: false, enabled: false })
  })
})
