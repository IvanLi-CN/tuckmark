import { formatPrintPathStateLabel } from "../browser-direct-path.js"
import type { DataDirectoryStatus } from "../data-directory-types.js"
import type { AppMode, AppSurface, PrintPathState } from "../types.js"

export type PaletteStatusTone = "ok" | "warn" | "error" | "muted"

export type PaletteStatusRow = {
  readonly label: string
  readonly detail: string
  readonly tone: PaletteStatusTone
}

export type PaletteStatusSummary = {
  readonly surface: string
  readonly printPath: PaletteStatusRow
  readonly dataDirectory: PaletteStatusRow
}

export type PaletteStatusInput = {
  readonly surface: AppSurface
  readonly mode: AppMode
  readonly serviceApiPathState: PrintPathState
  readonly browserDirectPathState: PrintPathState
  readonly serviceApiUsable: boolean
  readonly hasServerPrinterFlow: boolean
  readonly browserDirectAvailable: boolean
  readonly selectedPrinterName: string | null
  readonly browserPrinterName: string | null
  readonly dataDirectoryStatus: DataDirectoryStatus
  readonly dataDirectoryError: string | null
}

function describePrintPath(input: PaletteStatusInput): PaletteStatusRow {
  if (input.mode === "demo") {
    return {
      label: "演示模拟",
      detail: input.selectedPrinterName ?? input.browserPrinterName ?? "Demo printer",
      tone: "warn",
    }
  }
  if (input.hasServerPrinterFlow && input.serviceApiUsable && input.selectedPrinterName) {
    return { label: "Service API", detail: input.selectedPrinterName, tone: "ok" }
  }
  if (input.browserDirectAvailable && input.browserPrinterName) {
    return { label: "Browser direct", detail: input.browserPrinterName, tone: "ok" }
  }
  if (input.browserDirectAvailable && !input.browserPrinterName) {
    return {
      label: "未选择设备",
      detail: "Browser direct 已启用，尚未连接打印机。",
      tone: "warn",
    }
  }
  if (input.hasServerPrinterFlow && input.serviceApiUsable && !input.selectedPrinterName) {
    return {
      label: "未选择设备",
      detail: "Service API 已启用，尚未选择打印机。",
      tone: "warn",
    }
  }
  return {
    label: "打印路径不可用",
    detail: `Service API ${formatPrintPathStateLabel(input.serviceApiPathState, "zh")} · Browser direct ${formatPrintPathStateLabel(input.browserDirectPathState, "zh")}`,
    tone: "warn",
  }
}

function describeDataDirectory(input: PaletteStatusInput): PaletteStatusRow {
  if (input.dataDirectoryError) {
    return { label: "读取失败", detail: input.dataDirectoryError, tone: "error" }
  }
  if (input.mode === "demo") {
    return { label: "演示模拟", detail: "不读取真实数据目录。", tone: "warn" }
  }
  const status = input.dataDirectoryStatus
  switch (status.health) {
    case "healthy":
      return { label: "就绪", detail: status.directoryName ?? "已连接数据目录", tone: "ok" }
    case "permission-required":
      return { label: "需要授权", detail: "打开系统页重新授权数据目录。", tone: "warn" }
    case "unconfigured":
      return { label: "未配置", detail: "使用浏览器本地存储。", tone: "muted" }
    case "error":
      return {
        label: "读取失败",
        detail: status.lastError ?? "数据目录状态不可用。",
        tone: "error",
      }
    case "unsupported":
      return { label: "不支持", detail: "当前运行面不支持数据目录。", tone: "muted" }
  }
}

export function buildPaletteStatusSummary(input: PaletteStatusInput): PaletteStatusSummary {
  return {
    surface:
      input.mode === "demo"
        ? "Demo"
        : input.surface === "server-http"
          ? "Server HTTP"
          : "Browser static",
    printPath: describePrintPath(input),
    dataDirectory: describeDataDirectory(input),
  }
}

export type PrintActionAvailability = {
  readonly visible: boolean
  readonly enabled: boolean
  readonly reason: string | null
  readonly canonicalEntry: "device-drawer" | "system-settings" | null
  readonly pathLabel: string
  readonly deviceName: string | null
}

export function resolvePrintActionAvailability(
  input: Omit<PaletteStatusInput, "dataDirectoryStatus" | "dataDirectoryError"> & {
    readonly hasPreview: boolean
  }
): PrintActionAvailability {
  if (!input.hasPreview) {
    return {
      visible: false,
      enabled: false,
      reason: null,
      canonicalEntry: null,
      pathLabel: "",
      deviceName: null,
    }
  }
  if (input.mode === "demo") {
    return {
      visible: true,
      enabled: true,
      reason: null,
      canonicalEntry: null,
      pathLabel: "演示模拟",
      deviceName: input.selectedPrinterName ?? input.browserPrinterName ?? "Demo printer",
    }
  }
  if (input.hasServerPrinterFlow && input.serviceApiUsable && input.selectedPrinterName) {
    return {
      visible: true,
      enabled: true,
      reason: null,
      canonicalEntry: null,
      pathLabel: "Service API",
      deviceName: input.selectedPrinterName,
    }
  }
  if (input.browserDirectAvailable && input.browserPrinterName) {
    return {
      visible: true,
      enabled: true,
      reason: null,
      canonicalEntry: null,
      pathLabel: "Browser direct",
      deviceName: input.browserPrinterName,
    }
  }
  if (input.browserDirectAvailable && !input.browserPrinterName) {
    return {
      visible: true,
      enabled: false,
      reason: "未连接浏览器直连打印机；请打开设备抽屉连接。",
      canonicalEntry: "device-drawer",
      pathLabel: "Browser direct",
      deviceName: null,
    }
  }
  if (input.hasServerPrinterFlow && input.serviceApiUsable && !input.selectedPrinterName) {
    return {
      visible: true,
      enabled: false,
      reason: "未选择 service-api 打印机；请打开设备抽屉选择。",
      canonicalEntry: "device-drawer",
      pathLabel: "Service API",
      deviceName: null,
    }
  }
  return {
    visible: true,
    enabled: false,
    reason: `打印路径不可用：Service API ${formatPrintPathStateLabel(input.serviceApiPathState, "zh")} · Browser direct ${formatPrintPathStateLabel(input.browserDirectPathState, "zh")}。`,
    canonicalEntry: "system-settings",
    pathLabel: "不可用",
    deviceName: null,
  }
}
