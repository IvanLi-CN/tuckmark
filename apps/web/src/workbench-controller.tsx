import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { InventoryAdjustment, InventoryDemand, InventoryMaterial } from "@tuckmark/inventory"
import React from "react"
import { sanitizeDiagnosticText } from "../../../packages/core/src/diagnostics.js"
import { type ApiClient, createApiClient, loadSetup } from "./api-client.js"
import type { AppLaunchSplashStep } from "./app-launch-splash.js"
import {
  getBrowserDirectPathStateMessage,
  resolveEffectiveBrowserDirectPathState,
} from "./browser-direct-path.js"
import { type BrowserPrintSource, materializeBrowserArtifactData } from "./browser-print-payload.js"
import {
  type BrowserPrintError,
  type BrowserPrinterSession,
  type BrowserPrintResult,
  connectBrowserPrinter,
  getSelectedBrowserPrinter,
  isBrowserPrintSupported,
  printPreviewArtifact,
  restoreBrowserPrinter,
} from "./browser-printer.js"
import { getSharedCrossTabCoordinator } from "./cross-tab-coordinator.js"
import type { DataArchiveInspection } from "./data-directory-service.js"
import {
  attachDataDirectory,
  createManualBackup,
  exportRuntimeArchive,
  getDataDirectoryStatus,
  importRuntimeArchive,
  inspectConfiguredBackup,
  inspectImportArchiveFile,
  pickDataDirectory,
  requestConfiguredDirectoryPermission,
  restoreConfiguredBackup,
  restoreRuntimeFromConfiguredDirectoryIfNeeded,
  setDataDirectoryRuntimeMode,
  supportsDataDirectoryFeatures,
  syncConfiguredDataDirectory,
  tryBackgroundMirrorSync,
} from "./data-directory-service.js"
import type {
  DataDirectoryAttachmentInspection,
  DataDirectoryBackupEntry,
  DataDirectoryStatus,
} from "./data-directory-types.js"
import { useDemoRuntimeSnapshot } from "./demo/demo-react.js"
import { recordDemoMutation } from "./demo/demo-runtime.js"
import { buildInputFromTemplate, fallbackTemplates } from "./demo-data.js"
import { subscribeDevdDataEvents } from "./devd-data-client.js"
import {
  type CanvasDimension,
  getCanvasDotsCapabilityMessage,
  loadRecentCanvasDimensions,
  recordRecentCanvasDimension,
} from "./lib/canvas-dimensions.js"
import { canvasDotsToMillimeters, canvasMillimetersToDots } from "./lib/canvas-units.js"
import { claimDeviceProbe } from "./lib/device-probe-throttle.js"
import { loadRecentActivity, type RecentActivityState } from "./lib/recent-activity.js"
import type { DataDirectoryStage } from "./logging/helpers.js"
import { diagnostics } from "./logging/index.js"
import { DIAGNOSTIC_CODES } from "./logging/types.js"
import {
  clampModelPresetToCapability,
  defaultDocumentRenderOptions,
  normalizePrintStrengthLevel,
  pickDocumentRenderOptions,
  resolveOutputSettings,
  snapOffsetMillimeters,
} from "./output-settings.js"
import { resolveAppContext } from "./runtime.js"
import { createDefaultRuntimeAppSettings } from "./runtime-app-settings.js"
import type { RuntimeStoreAppSettings } from "./runtime-store-contract.js"
import {
  getRuntimeStoreEventTabId,
  type RuntimeStoreMutationReason,
  subscribeRuntimeStoreMutations,
} from "./runtime-store-events.js"
import type {
  AppContext,
  ArtifactData,
  ArtifactPackets,
  DocumentRenderOptions,
  PreviewResult,
  Printer,
  PrinterDeviceCalibration,
  PrinterModelPreset,
  PrintResult,
  RenderOptions,
  Template,
} from "./types.js"
import {
  archiveUserTemplate,
  listPendingRuntimeDrafts,
  loadRuntimeAppSettings,
  type PendingRuntimeDraft,
  purgeUserTemplate,
  rebindRuntimeStoreForDataDirectoryChange,
  renameUserTemplate,
  restoreUserTemplate,
  saveRuntimeAppSettings,
} from "./user-template-store.js"
import detongerWasmStatus from "./wasm/pkg/detonger_wasm_status.js"
import {
  applySyncStateToBrowser,
  deleteCanvasDraftLocally,
  recordCanvasDraftLocally,
  recordRecentPrintLocally,
  recordTemplateUsageLocally,
} from "./web-state-sync.js"
import { archivedUserTemplatesQueryOptions, userTemplatesQueryOptions } from "./workbench-query.js"

type UiPrintResult = PrintResult | BrowserPrintResult
const SYNC_PRESET_IDS = ["shipping-wide", "ops-tag", "compact-note"] as const

const DATA_DIRECTORY_TASK_STAGES: Readonly<Record<string, DataDirectoryStage>> = {
  "pick-data-directory": "attach",
  "replace-runtime-data": "replace",
  "request-data-directory-permission": "permission",
  "sync-data-directory": "sync",
  "backup-data-directory": "backup",
  "export-runtime-archive": "archive-export",
  "inspect-import-archive": "archive-import",
  "inspect-restore-backup": "restore",
}

function toDataDirectoryStage(key: string): DataDirectoryStage {
  return DATA_DIRECTORY_TASK_STAGES[key] ?? "status"
}

const DATA_DIRECTORY_DEBOUNCE_MS = 900
const STARTUP_RESTORE_SOFT_TIMEOUT_MS = 1500
const PAINT_FRAME_FALLBACK_TIMEOUT_MS = 120
type DeviceDrawerAction = "connect-browser-printer" | "probe-printer" | "refresh-setup"
type DeviceDrawerSection = "browser-direct" | "service-api"

function normalizePrintCopies(copies: number | undefined): number {
  if (copies === undefined || !Number.isInteger(copies) || copies < 1) {
    return 1
  }
  return copies
}

function repeatArtifactPackets(packets: ArtifactPackets, copies: number): ArtifactPackets {
  if (copies === 1) {
    return packets
  }
  return {
    ...packets,
    packets: Array.from({ length: copies }, () => packets.packets).flat(),
    packetCount: packets.packetCount * copies,
    totalBytes: packets.totalBytes * copies,
  }
}

type DataDirectoryDialogState =
  | {
      kind: "attach-choice"
      handle: FileSystemDirectoryHandle
      inspection: DataDirectoryAttachmentInspection
    }
  | {
      kind: "import-confirm"
      inspection: DataArchiveInspection
    }
  | {
      kind: "restore-confirm"
      entry: DataDirectoryBackupEntry
      inspection: DataArchiveInspection
    }
  | {
      kind: "drafts-required"
      drafts: PendingRuntimeDraft[]
      operation: DataReplacementOperation
    }
  | {
      kind: "force-replace"
      drafts: PendingRuntimeDraft[]
      operation: DataReplacementOperation
    }

export type DataReplacementOperation =
  | {
      kind: "attach"
      handle: FileSystemDirectoryHandle
      mode: "overwrite-current" | "import-existing"
    }
  | {
      kind: "import"
      inspection: DataArchiveInspection
    }
  | {
      kind: "restore"
      entry: DataDirectoryBackupEntry
      inspection: DataArchiveInspection
    }

export type WorkbenchDataDirectoryDialogState = DataDirectoryDialogState
export type WorkbenchDeviceDrawerFeedback = {
  section: DeviceDrawerSection
  action: DeviceDrawerAction
  tone: "info" | "error"
  title: string
  message: string
}
export type PrintCurrentPreviewOutcome = {
  ok: boolean
  simulated: boolean
  message: string
}
export type WorkbenchStoryStateOverrides = {
  dataDirectoryBusy?: string | null
  dataDirectoryDialog?: DataDirectoryDialogState | null
  dataDirectoryStatus?: DataDirectoryStatus
  deferredHydrationPending?: boolean
  deviceDrawerBusyAction?: DeviceDrawerAction | null
  deviceDrawerFeedback?: WorkbenchDeviceDrawerFeedback | null
  directorySetupNudgeOpen?: boolean
  inventoryStoryState?: {
    configured: boolean
    materials: InventoryMaterial[]
    adjustments: InventoryAdjustment[]
    demands?: InventoryDemand[]
  }
  runtimeDataReplacementActive?: boolean
  showTextBoundingBoxes?: boolean
}

type StartupStepId =
  | "runtime-shell"
  | "load-runtime-setup"
  | "load-local-state"
  | "verify-runtime-state"

type StartupSplashState = {
  detailText: string
  progressPercent: number
  statusText: string
  steps: readonly AppLaunchSplashStep[]
}

const STARTUP_STEP_ORDER = [
  "runtime-shell",
  "load-runtime-setup",
  "load-local-state",
  "verify-runtime-state",
] as const satisfies readonly StartupStepId[]

const STARTUP_STEP_LABELS: Record<StartupStepId, string> = {
  "runtime-shell": "装载应用运行时",
  "load-runtime-setup": "装载系统模板与设备配置",
  "load-local-state": "读取本地模板与打印设置",
  "verify-runtime-state": "校验离线目录与最近状态",
}

function describeStartupStatus(stepId: StartupStepId): string {
  switch (stepId) {
    case "runtime-shell":
      return "正在装载应用运行时"
    case "load-runtime-setup":
      return "正在装载系统模板与设备配置"
    case "load-local-state":
      return "正在读取本地模板与打印设置"
    default:
      return "正在校验离线目录与最近状态"
  }
}

function describeStartupDetail(stepId: StartupStepId, context: AppContext): string {
  switch (stepId) {
    case "runtime-shell":
      return "正在装载应用运行时资源。"
    case "load-runtime-setup":
      return context.surface === "server-http"
        ? "正在连接本地 API，读取系统模板、打印机与默认设备。"
        : "正在读取系统模板与当前设备配置。"
    case "load-local-state":
      return "正在读取本地模板、工作草稿与默认打印设置。"
    default:
      return context.surface === "server-http"
        ? "正在校验离线数据目录并同步最近状态。"
        : "正在校验离线数据目录与最近状态。"
  }
}

function appendCompletedStartupStep(
  steps: readonly StartupStepId[],
  stepId: StartupStepId
): StartupStepId[] {
  if (steps.includes(stepId)) {
    return [...steps]
  }
  return [...steps, stepId]
}

function buildStartupSplashState(args: {
  activeStepId: StartupStepId | null
  completedStepIds: readonly StartupStepId[]
  context: AppContext
}): StartupSplashState {
  const completedSet = new Set(args.completedStepIds)
  const progressPercent = Math.round(
    (args.completedStepIds.length / STARTUP_STEP_ORDER.length) * 100
  )
  const activeStepId =
    args.activeStepId ?? STARTUP_STEP_ORDER.find((stepId) => !completedSet.has(stepId)) ?? null

  return {
    detailText: activeStepId
      ? describeStartupDetail(activeStepId, args.context)
      : "正在进入打印工作台。",
    progressPercent,
    statusText: activeStepId ? describeStartupStatus(activeStepId) : "启动完成",
    steps: STARTUP_STEP_ORDER.map((stepId) => ({
      id: stepId,
      label: STARTUP_STEP_LABELS[stepId],
      state: completedSet.has(stepId) ? "complete" : stepId === activeStepId ? "active" : "pending",
    })),
  }
}

function createDefaultDataDirectoryStatus(): DataDirectoryStatus {
  return {
    supported: supportsDataDirectoryFeatures(),
    configured: false,
    directoryName: null,
    permissionState: supportsDataDirectoryFeatures() ? "unconfigured" : "unsupported",
    health: supportsDataDirectoryFeatures() ? "unconfigured" : "unsupported",
    manifest: null,
    lastSyncAt: null,
    lastError: null,
    backups: [],
    leaseRole: "unsupported",
    leaseExpiresAt: null,
    runtimeSummary: {
      exportedAt: new Date(0).toISOString(),
      snapshotUpdatedAt: null,
      templates: 0,
      versions: 0,
      workingCopies: 0,
      materials: 0,
      adjustments: 0,
    },
  }
}

function waitForPaintFrames(frameCount = 1): Promise<void> {
  if (
    typeof window === "undefined" ||
    typeof window.requestAnimationFrame !== "function" ||
    frameCount <= 0
  ) {
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    let settled = false
    let remaining = frameCount
    const timeoutId = window.setTimeout(() => {
      settled = true
      resolve()
    }, frameCount * PAINT_FRAME_FALLBACK_TIMEOUT_MS)
    const step = () => {
      if (settled) {
        return
      }
      remaining -= 1
      if (remaining <= 0) {
        window.clearTimeout(timeoutId)
        settled = true
        resolve()
        return
      }
      window.requestAnimationFrame(step)
    }
    window.requestAnimationFrame(step)
  })
}

function sortPrinters(printers: Printer[]): Printer[] {
  return [...printers].sort((left, right) => {
    const leftRssi = left.rssi ?? Number.NEGATIVE_INFINITY
    const rightRssi = right.rssi ?? Number.NEGATIVE_INFINITY
    return rightRssi - leftRssi || left.id.localeCompare(right.id)
  })
}

function isPrinterUnavailableError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause)
  return message.includes("Printer is no longer available")
}

function describeDeviceDrawerFailure(
  section: DeviceDrawerSection,
  action: DeviceDrawerAction,
  cause: unknown
): WorkbenchDeviceDrawerFeedback {
  const browserPrintError = cause as Partial<BrowserPrintError> | undefined
  const message = cause instanceof Error ? cause.message : String(cause)
  if (browserPrintError?.code === "cancelled") {
    return {
      section,
      action,
      tone: "info",
      title: "已取消连接",
      message: message.includes("重试") ? message : `${message} 可直接再次点击下方按钮重试。`,
    }
  }

  switch (action) {
    case "connect-browser-printer":
      return { section, action, tone: "error", title: "连接失败", message }
    case "probe-printer":
      return { section, action, tone: "error", title: "探测失败", message }
    case "refresh-setup":
      return { section, action, tone: "error", title: "刷新设备失败", message }
  }
}

function summarizeSourceTitle(source: BrowserPrintSource): string {
  switch (source.kind) {
    case "template":
      return source.templateId
    case "canvas":
      return source.canvas.name
    case "safe-text":
      return source.title
  }
}

function getPrintTargetWidth(source: BrowserPrintSource, printer: Printer | null): number {
  return printer?.capabilities.printWidthDots
    ? Math.min(printer.capabilities.printWidthDots, source.renderOptions.printWidthDots)
    : source.renderOptions.printWidthDots
}

export type WorkbenchController = ReturnType<typeof useWorkbenchController>

export function useWorkbenchController({
  client: providedClient,
  context: providedContext,
  initialRoutePath: providedInitialRoutePath,
  storyStateOverrides,
}: {
  client?: ApiClient
  context?: AppContext
  initialRoutePath?: string
  storyStateOverrides?: WorkbenchStoryStateOverrides
} = {}) {
  const demoRuntime = useDemoRuntimeSnapshot()
  const baseContext = React.useMemo(
    () =>
      providedContext ?? resolveAppContext(import.meta.env as Record<string, string | undefined>),
    [providedContext]
  )
  // The Inspector mutates demo share state after mount. Folding it into the
  // context keeps the API client, capability badges and query cache in step
  // with what the reviewer selected.
  const context = React.useMemo<AppContext>(() => {
    if (baseContext.mode !== "demo" || !demoRuntime) {
      return baseContext
    }
    return {
      ...baseContext,
      demo: {
        sceneId: demoRuntime.sceneId,
        explicitScene: demoRuntime.explicitScene,
        share: demoRuntime.share,
      },
    }
  }, [baseContext, demoRuntime])
  setDataDirectoryRuntimeMode(context.mode)
  const client = React.useMemo(
    () => providedClient ?? createApiClient(context),
    [context, providedClient]
  )
  const queryClient = useQueryClient()
  const coordinator = React.useMemo(() => getSharedCrossTabCoordinator(), [])
  const runtimeEventTabId = React.useMemo(() => getRuntimeStoreEventTabId(), [])
  const [runtimeDataGeneration, setRuntimeDataGeneration] = React.useState(
    () => coordinator.getRuntimeReplacementState().generation
  )
  const [runtimeDataReplacementActive, setRuntimeDataReplacementActive] = React.useState(
    () =>
      storyStateOverrides?.runtimeDataReplacementActive ??
      coordinator.getRuntimeReplacementState().active
  )
  const userTemplatesQuery = useQuery(userTemplatesQueryOptions(context, runtimeDataGeneration))
  const archivedUserTemplatesQuery = useQuery(
    archivedUserTemplatesQueryOptions(context, runtimeDataGeneration)
  )

  const [templates, setTemplates] = React.useState<Template[]>(fallbackTemplates)
  const [printers, setPrinters] = React.useState<Printer[]>([])
  const [printerId, setPrinterId] = React.useState("")
  const [serverPrinterSelectionMode, setServerPrinterSelectionMode] = React.useState<
    "none" | "auto" | "explicit"
  >("none")
  const [preferredPrinterName, setPreferredPrinterName] = React.useState("")
  const [showTextBoundingBoxes, setShowTextBoundingBoxes] = React.useState(
    storyStateOverrides?.showTextBoundingBoxes ?? false
  )
  const [runtimeSettings, setRuntimeSettings] = React.useState<RuntimeStoreAppSettings>(
    createDefaultRuntimeAppSettings()
  )
  const [documentRenderOptions, setDocumentRenderOptionsState] =
    React.useState<DocumentRenderOptions>(defaultDocumentRenderOptions)
  const [preview, setPreview] = React.useState<PreviewResult | null>(null)
  const [artifactData, setArtifactData] = React.useState<ArtifactData | null>(null)
  const [previewPrintSource, setPreviewPrintSource] = React.useState<BrowserPrintSource | null>(
    null
  )
  const [browserPrinter, setBrowserPrinter] = React.useState<BrowserPrinterSession | null>(
    context.mode === "demo" ? null : getSelectedBrowserPrinter()
  )
  const [printResult, setPrintResult] = React.useState<UiPrintResult | null>(null)
  const [probeResult, setProbeResult] = React.useState<{
    ok: boolean
    message: string
    stage: string
    log: string[]
  } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const lastOperationErrorRef = React.useRef<string | null>(null)
  const [recentActivity, setRecentActivity] = React.useState<RecentActivityState>(() =>
    loadRecentActivity()
  )
  const [canvasDimensions, setCanvasDimensions] = React.useState(() => loadRecentCanvasDimensions())
  const userTemplates = userTemplatesQuery.data ?? []
  const archivedUserTemplates = archivedUserTemplatesQuery.data ?? []
  const [dataDirectoryStatus, setDataDirectoryStatus] = React.useState<DataDirectoryStatus>(
    () => storyStateOverrides?.dataDirectoryStatus ?? createDefaultDataDirectoryStatus()
  )
  const [dataDirectoryBusy, setDataDirectoryBusy] = React.useState<string | null>(
    storyStateOverrides?.dataDirectoryBusy ?? null
  )
  const [deviceDrawerBusyAction, setDeviceDrawerBusyAction] =
    React.useState<DeviceDrawerAction | null>(storyStateOverrides?.deviceDrawerBusyAction ?? null)
  const [deviceDrawerFeedback, setDeviceDrawerFeedback] =
    React.useState<WorkbenchDeviceDrawerFeedback | null>(
      storyStateOverrides?.deviceDrawerFeedback ?? null
    )
  const [dataDirectoryDialog, setDataDirectoryDialog] =
    React.useState<DataDirectoryDialogState | null>(
      storyStateOverrides?.dataDirectoryDialog ?? null
    )
  const [directorySetupNudgeOpen, setDirectorySetupNudgeOpen] = React.useState(
    storyStateOverrides?.directorySetupNudgeOpen ?? false
  )
  const runtimeStartup = context.mode === "runtime"
  const [startupSyncReady, setStartupSyncReady] = React.useState(!runtimeStartup)
  const [deferredHydrationPending, setDeferredHydrationPending] = React.useState(runtimeStartup)
  const [startupActiveStepId, setStartupActiveStepId] = React.useState<StartupStepId | null>(
    runtimeStartup ? "runtime-shell" : null
  )
  const [startupCompletedStepIds, setStartupCompletedStepIds] = React.useState<StartupStepId[]>([])
  const lastLoggedDataDirectoryErrorRef = React.useRef<string | null>(null)
  const dataDirectorySyncTimerRef = React.useRef<number | null>(null)
  const startupSplash = React.useMemo(
    () =>
      buildStartupSplashState({
        activeStepId: startupActiveStepId,
        completedStepIds: startupCompletedStepIds,
        context,
      }),
    [context, startupActiveStepId, startupCompletedStepIds]
  )

  const browserPrintSupported = React.useMemo(() => isBrowserPrintSupported(), [])
  const initialRoutePath = React.useMemo(() => {
    const pathname =
      providedInitialRoutePath ?? (typeof window !== "undefined" ? window.location.pathname : "/")
    const normalized = pathname.replace(/\/+$/, "") || "/"
    if (normalized.endsWith("/templates")) {
      return "/templates"
    }
    if (normalized.endsWith("/canvas")) {
      return "/canvas"
    }
    if (normalized.endsWith("/system")) {
      return "/system"
    }
    return "/"
  }, [providedInitialRoutePath])
  const serviceApiPathState = context.capabilities.serviceApiPrintPath
  const browserDirectPathState = resolveEffectiveBrowserDirectPathState(
    context.capabilities.browserDirectPrintPath,
    context.mode,
    browserPrintSupported
  )
  const browserDirectConfigured = browserDirectPathState !== "disabled"
  const browserDirectAvailable = browserDirectPathState === "available"
  const serviceApiLive = serviceApiPathState === "available"
  const serviceApiUsable = serviceApiPathState === "available" || serviceApiPathState === "mocked"
  const hasServerPrinterFlow = context.capabilities.serviceApiPrintPath === "available"
  const browserDirectPathMessage = React.useMemo(
    () => getBrowserDirectPathStateMessage(browserDirectPathState, detongerWasmStatus.reason),
    [browserDirectPathState]
  )

  const selectedPrinter = React.useMemo(
    () => printers.find((printer) => printer.id === printerId) ?? null,
    [printerId, printers]
  )
  const resolvedOutputSettings = React.useMemo(
    () =>
      resolveOutputSettings({
        documentDefaults: documentRenderOptions,
        printerModelPresets: runtimeSettings.printerModelPresets,
        printerDeviceCalibrations: runtimeSettings.printerDeviceCalibrations,
        selectedPrinter,
        browserPrinter,
      }),
    [browserPrinter, documentRenderOptions, runtimeSettings, selectedPrinter]
  )
  const renderOptions = resolvedOutputSettings.renderOptions

  const refreshDataDirectoryStatus = React.useCallback(async () => {
    if (storyStateOverrides?.dataDirectoryStatus) {
      setDataDirectoryStatus(storyStateOverrides.dataDirectoryStatus)
      return storyStateOverrides.dataDirectoryStatus
    }
    const next = await getDataDirectoryStatus(coordinator.getState())
    setDataDirectoryStatus(next)
    // The service keeps only the latest failure string; absorb it once per
    // distinct message so /system can show why the directory stopped syncing.
    if (next.lastError && next.lastError !== lastLoggedDataDirectoryErrorRef.current) {
      lastLoggedDataDirectoryErrorRef.current = next.lastError
      diagnostics.warn("data-dir", DIAGNOSTIC_CODES.dataDirectoryError, {
        message: "数据目录状态记录了错误。",
        data: {
          stage: "status",
          result: "failed",
          errorMessage: sanitizeDiagnosticText(next.lastError),
        },
      })
    }
    return next
  }, [coordinator, storyStateOverrides?.dataDirectoryStatus])

  React.useEffect(() => {
    if (!storyStateOverrides) {
      return
    }
    if (storyStateOverrides.dataDirectoryStatus) {
      setDataDirectoryStatus(storyStateOverrides.dataDirectoryStatus)
    }
    if ("dataDirectoryBusy" in storyStateOverrides) {
      setDataDirectoryBusy(storyStateOverrides.dataDirectoryBusy ?? null)
    }
    if ("deviceDrawerBusyAction" in storyStateOverrides) {
      setDeviceDrawerBusyAction(storyStateOverrides.deviceDrawerBusyAction ?? null)
    }
    if ("deviceDrawerFeedback" in storyStateOverrides) {
      setDeviceDrawerFeedback(storyStateOverrides.deviceDrawerFeedback ?? null)
    }
    if ("dataDirectoryDialog" in storyStateOverrides) {
      setDataDirectoryDialog(storyStateOverrides.dataDirectoryDialog ?? null)
    }
    if ("directorySetupNudgeOpen" in storyStateOverrides) {
      setDirectorySetupNudgeOpen(Boolean(storyStateOverrides.directorySetupNudgeOpen))
    }
    if ("showTextBoundingBoxes" in storyStateOverrides) {
      setShowTextBoundingBoxes(Boolean(storyStateOverrides.showTextBoundingBoxes))
    }
    if ("runtimeDataReplacementActive" in storyStateOverrides) {
      setRuntimeDataReplacementActive(Boolean(storyStateOverrides.runtimeDataReplacementActive))
    }
  }, [storyStateOverrides])

  const setRenderOptions = React.useCallback(
    (next: React.SetStateAction<RenderOptions>) => {
      setDocumentRenderOptionsState((current) => {
        const resolved = typeof next === "function" ? next({ ...renderOptions, ...current }) : next
        return pickDocumentRenderOptions(resolved)
      })
    },
    [renderOptions]
  )

  const setDocumentRenderOptions = React.useCallback(
    (next: React.SetStateAction<DocumentRenderOptions>) => {
      setDocumentRenderOptionsState((current) => {
        const resolved = typeof next === "function" ? next(current) : next
        return pickDocumentRenderOptions(resolved)
      })
    },
    []
  )

  const updateDocumentRenderOptions = React.useCallback(
    (next: React.SetStateAction<DocumentRenderOptions>) => {
      setDocumentRenderOptionsState((current) => {
        const resolved = typeof next === "function" ? next(current) : next
        const normalized = pickDocumentRenderOptions(resolved)
        void saveRuntimeAppSettings({
          documentDefaults: normalized,
        }).then(setRuntimeSettings)
        return normalized
      })
    },
    []
  )

  const updateRenderOptions = React.useCallback(
    (next: React.SetStateAction<RenderOptions>) => {
      setDocumentRenderOptionsState((current) => {
        const resolved = typeof next === "function" ? next({ ...renderOptions, ...current }) : next
        const normalized = pickDocumentRenderOptions(resolved)
        void saveRuntimeAppSettings({
          documentDefaults: normalized,
        }).then(setRuntimeSettings)
        return normalized
      })
    },
    [renderOptions]
  )

  const updatePrinterDeviceCalibration = React.useCallback(
    (next: React.SetStateAction<PrinterDeviceCalibration>) => {
      const deviceKey = resolvedOutputSettings.printerIdentity.deviceKey
      if (!deviceKey) {
        return
      }
      const currentCalibration = resolvedOutputSettings.appliedDeviceCalibration
      const resolved = typeof next === "function" ? next(currentCalibration) : next
      const normalized: PrinterDeviceCalibration = {
        xOffsetMm: snapOffsetMillimeters(resolved.xOffsetMm),
        yOffsetMm: snapOffsetMillimeters(resolved.yOffsetMm),
        printStrengthLevel: normalizePrintStrengthLevel(resolved.printStrengthLevel),
      }
      void saveRuntimeAppSettings((current) => ({
        printerDeviceCalibrations: {
          ...current.printerDeviceCalibrations,
          [deviceKey]: normalized,
        },
      })).then(setRuntimeSettings)
    },
    [resolvedOutputSettings]
  )

  const savePrinterModelPreset = React.useCallback(
    async (next: PrinterModelPreset) => {
      const printerModel = resolvedOutputSettings.printerIdentity.printerModel
      const normalized = clampModelPresetToCapability(
        next,
        resolvedOutputSettings.printerIdentity.capabilityPrintWidthDots
      )
      const settings = await saveRuntimeAppSettings((current) => ({
        printerModelPresets: {
          ...current.printerModelPresets,
          [printerModel]: normalized,
        },
      }))
      setRuntimeSettings(settings)
      return settings
    },
    [resolvedOutputSettings]
  )

  const updateShowTextBoundingBoxes = React.useCallback((next: React.SetStateAction<boolean>) => {
    setShowTextBoundingBoxes((current) => {
      const resolved = typeof next === "function" ? next(current) : next
      void saveRuntimeAppSettings({
        showTextBoundingBoxes: resolved,
      })
      return resolved
    })
  }, [])

  const resolveSourceDimension = React.useCallback(
    (source: BrowserPrintSource | null): CanvasDimension | null => {
      if (!source) {
        return null
      }
      if (source.kind === "canvas") {
        return {
          width: canvasDotsToMillimeters(source.canvas.width),
          height: canvasDotsToMillimeters(source.canvas.height),
        }
      }
      if (source.kind === "template") {
        const userTemplate = userTemplates.find((item) => item.id === source.templateId)
        if (userTemplate) {
          return { width: userTemplate.width, height: userTemplate.height }
        }
        const template = templates.find((item) => item.id === source.templateId)
        return template?.width && template.height
          ? {
              width: canvasDotsToMillimeters(template.width),
              height: canvasDotsToMillimeters(template.height),
            }
          : null
      }
      return null
    },
    [templates, userTemplates]
  )

  const resolveSourceWidthDots = React.useCallback(
    (source: BrowserPrintSource | null): number | null => {
      if (!source) {
        return null
      }
      if (source.kind === "canvas") {
        return source.canvas.width
      }
      if (source.kind === "template") {
        const userTemplate = userTemplates.find((item) => item.id === source.templateId)
        if (userTemplate) {
          return canvasMillimetersToDots(userTemplate.width)
        }
        const template = templates.find((item) => item.id === source.templateId)
        return template?.width ?? null
      }
      return null
    },
    [templates, userTemplates]
  )

  const recordCanvasDimension = React.useCallback((dimension: CanvasDimension) => {
    setCanvasDimensions(recordRecentCanvasDimension(dimension))
  }, [])

  const preferredPrinterNameRef = React.useRef(preferredPrinterName)

  React.useEffect(() => {
    preferredPrinterNameRef.current = preferredPrinterName
  }, [preferredPrinterName])

  const run = React.useCallback(
    async <T,>(key: string, task: () => Promise<T>): Promise<T | undefined> => {
      setBusy(key)
      setError(null)
      lastOperationErrorRef.current = null
      try {
        return await task()
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        lastOperationErrorRef.current = message
        setError(message)
        return undefined
      } finally {
        setBusy(null)
      }
    },
    []
  )

  const syncArtifactData = React.useCallback(
    async (nextPreview: PreviewResult) => {
      const data = await client.readArtifactData(nextPreview.artifact)
      setPreview(nextPreview)
      setArtifactData(data)
      setPrintResult(null)
      setProbeResult(null)
    },
    [client]
  )

  const syncBrowserArtifact = React.useCallback(async (source: BrowserPrintSource) => {
    const materialized = await materializeBrowserArtifactData(source)
    setPreview({ artifact: materialized.artifact })
    setArtifactData(materialized.data)
    setPreviewPrintSource(source)
    setPrintResult(null)
    setProbeResult(null)
    return materialized
  }, [])

  const refreshSetup = React.useCallback(
    async (preferredName = preferredPrinterNameRef.current) => {
      const nextTemplates = await client.listTemplates()
      const setup = serviceApiUsable
        ? await loadSetup(client, [], preferredName)
        : {
            printers: [] as Printer[],
            selectedPrinter: null,
            selectedPrinterReason: "none" as const,
          }

      // Demo data mode is an explicit scenario, including the empty one, so the
      // mock result is authoritative instead of keeping the previous list.
      if (nextTemplates.length > 0 || context.mode === "demo") {
        setTemplates(nextTemplates)
      }

      const nextPrinters = sortPrinters(setup.printers)
      const nextSelectedPrinter = setup.selectedPrinter
      setPrinters(nextPrinters)
      setPrinterId(nextSelectedPrinter?.id ?? "")
      setServerPrinterSelectionMode(
        nextSelectedPrinter
          ? setup.selectedPrinterReason === "singleton"
            ? "auto"
            : "explicit"
          : "none"
      )
      if (setup.selectedPrinterReason === "singleton") {
        setPreferredPrinterName("")
      } else if (nextSelectedPrinter?.name) {
        preferredPrinterNameRef.current = nextSelectedPrinter.name
        setPreferredPrinterName(nextSelectedPrinter.name)
      } else if (nextPrinters.length === 0) {
        preferredPrinterNameRef.current = ""
        setPreferredPrinterName("")
      }
      return {
        templates: nextTemplates,
        printers: nextPrinters,
        selectedPrinter: nextSelectedPrinter,
      }
    },
    [client, context.mode, serviceApiUsable]
  )

  const refreshUserTemplates = React.useCallback(async () => {
    const queryOptions = userTemplatesQueryOptions(context, runtimeDataGeneration)
    return queryClient.fetchQuery({
      ...queryOptions,
      staleTime: 0,
    })
  }, [context, queryClient, runtimeDataGeneration])

  const refreshArchivedUserTemplates = React.useCallback(async () => {
    const queryOptions = archivedUserTemplatesQueryOptions(context, runtimeDataGeneration)
    return queryClient.fetchQuery({
      ...queryOptions,
      staleTime: 0,
    })
  }, [context, queryClient, runtimeDataGeneration])

  const archiveTemplateMutation = useMutation({
    mutationFn: archiveUserTemplate,
  })
  const renameTemplateMutation = useMutation({
    mutationFn: ({ templateId, name }: { templateId: string; name: string }) =>
      renameUserTemplate(templateId, name),
  })
  const restoreArchivedTemplateMutation = useMutation({
    mutationFn: restoreUserTemplate,
  })
  const purgeArchivedTemplateMutation = useMutation({
    mutationFn: purgeUserTemplate,
  })

  const archiveTemplate = React.useCallback(
    async (templateId: string) => {
      const archived = await archiveTemplateMutation.mutateAsync(templateId)
      await Promise.all([refreshUserTemplates(), refreshArchivedUserTemplates()])
      return archived
    },
    [archiveTemplateMutation, refreshArchivedUserTemplates, refreshUserTemplates]
  )

  const renameTemplate = React.useCallback(
    async (templateId: string, name: string) => {
      const renamed = await renameTemplateMutation.mutateAsync({ templateId, name })
      await Promise.all([refreshUserTemplates(), refreshArchivedUserTemplates()])
      return renamed
    },
    [refreshArchivedUserTemplates, refreshUserTemplates, renameTemplateMutation]
  )

  const restoreArchivedTemplate = React.useCallback(
    async (templateId: string) => {
      const restored = await restoreArchivedTemplateMutation.mutateAsync(templateId)
      await Promise.all([refreshUserTemplates(), refreshArchivedUserTemplates()])
      return restored
    },
    [refreshArchivedUserTemplates, refreshUserTemplates, restoreArchivedTemplateMutation]
  )

  const purgeArchivedTemplate = React.useCallback(
    async (templateId: string) => {
      await purgeArchivedTemplateMutation.mutateAsync(templateId)
      await Promise.all([refreshUserTemplates(), refreshArchivedUserTemplates()])
    },
    [purgeArchivedTemplateMutation, refreshArchivedUserTemplates, refreshUserTemplates]
  )

  const refreshRenderOptionsFromStore = React.useCallback(async () => {
    const settings = await loadRuntimeAppSettings()
    setRuntimeSettings(settings)
    setDocumentRenderOptionsState(settings.documentDefaults)
    if (!("showTextBoundingBoxes" in (storyStateOverrides ?? {}))) {
      setShowTextBoundingBoxes(settings.showTextBoundingBoxes)
    }
    return settings
  }, [storyStateOverrides])

  // Demo share changes are a scenario switch: refetch setup and templates so the
  // visible surface reflects the selection instead of stale state.
  const demoScenarioSignature =
    context.mode === "demo" && context.demo
      ? `${context.demo.sceneId}:${context.demo.share.persona}:${context.demo.share.network}:${context.demo.share.data}`
      : null
  const previousDemoScenarioRef = React.useRef(demoScenarioSignature)
  React.useEffect(() => {
    if (previousDemoScenarioRef.current === demoScenarioSignature) {
      return
    }
    previousDemoScenarioRef.current = demoScenarioSignature
    if (!demoScenarioSignature) {
      return
    }
    // A simulated failure is a demo outcome the reviewer must see, so it is
    // surfaced in the product error surface instead of being swallowed.
    setError(null)
    void refreshSetup().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
    void refreshUserTemplates().catch(() => undefined)
    void refreshArchivedUserTemplates().catch(() => undefined)
  }, [demoScenarioSignature, refreshArchivedUserTemplates, refreshSetup, refreshUserTemplates])

  React.useEffect(() => {
    if ("runtimeDataReplacementActive" in (storyStateOverrides ?? {})) {
      setRuntimeDataReplacementActive(Boolean(storyStateOverrides?.runtimeDataReplacementActive))
      return
    }
    return coordinator.subscribeRuntimeReplacement((state) => {
      setRuntimeDataReplacementActive(state.active)
      setRuntimeDataGeneration(state.generation)
    })
  }, [coordinator, storyStateOverrides])

  const previousRuntimeDataGenerationRef = React.useRef(runtimeDataGeneration)
  React.useEffect(() => {
    if (previousRuntimeDataGenerationRef.current === runtimeDataGeneration) {
      return
    }
    previousRuntimeDataGenerationRef.current = runtimeDataGeneration
    void (async () => {
      await rebindRuntimeStoreForDataDirectoryChange()
      await Promise.all([
        refreshUserTemplates(),
        refreshArchivedUserTemplates(),
        refreshRenderOptionsFromStore(),
        refreshDataDirectoryStatus(),
      ])
    })()
  }, [
    refreshArchivedUserTemplates,
    refreshDataDirectoryStatus,
    refreshRenderOptionsFromStore,
    refreshUserTemplates,
    runtimeDataGeneration,
  ])

  const runDataDirectoryTask = React.useCallback(
    async <T,>(key: string, task: () => Promise<T>): Promise<T | undefined> => {
      const stage = toDataDirectoryStage(key)
      setDataDirectoryBusy(key)
      setError(null)
      try {
        const result = await task()
        diagnostics.info("data-dir", DIAGNOSTIC_CODES.dataDirectoryStage, {
          message: "数据目录操作完成。",
          data: { stage, result: "ok" },
        })
        return result
      } catch (cause) {
        diagnostics.errorFrom("data-dir", DIAGNOSTIC_CODES.dataDirectoryError, cause, {
          message: "数据目录操作失败。",
          data: { stage, result: "failed" },
        })
        setError(cause instanceof Error ? cause.message : String(cause))
        await refreshDataDirectoryStatus().catch(() => undefined)
        return undefined
      } finally {
        setDataDirectoryBusy(null)
      }
    },
    [refreshDataDirectoryStatus]
  )

  const clearDeviceDrawerFeedback = React.useCallback(() => {
    setDeviceDrawerFeedback(null)
  }, [])

  const resetDeviceDrawerState = React.useCallback(() => {
    setDeviceDrawerBusyAction(null)
    setDeviceDrawerFeedback(null)
  }, [])

  const runDeviceDrawerTask = React.useCallback(
    async <T,>(
      section: DeviceDrawerSection,
      action: DeviceDrawerAction,
      task: () => Promise<T>
    ): Promise<T | undefined> => {
      setDeviceDrawerBusyAction(action)
      setDeviceDrawerFeedback(null)
      try {
        return await task()
      } catch (cause) {
        setDeviceDrawerFeedback(describeDeviceDrawerFailure(section, action, cause))
        return undefined
      } finally {
        setDeviceDrawerBusyAction(null)
      }
    },
    []
  )

  const scheduleDataDirectorySync = React.useCallback(
    (reason: RuntimeStoreMutationReason) => {
      if (dataDirectorySyncTimerRef.current !== null) {
        window.clearTimeout(dataDirectorySyncTimerRef.current)
      }
      const delay =
        reason === "autosave-saved" || reason === "working-copy-replaced"
          ? DATA_DIRECTORY_DEBOUNCE_MS
          : 0
      dataDirectorySyncTimerRef.current = window.setTimeout(() => {
        dataDirectorySyncTimerRef.current = null
        void tryBackgroundMirrorSync(coordinator).finally(() => {
          void refreshDataDirectoryStatus()
        })
      }, delay)
    },
    [coordinator, refreshDataDirectoryStatus]
  )

  const maybeOpenDirectorySetupNudge = React.useCallback(async () => {
    if (!supportsDataDirectoryFeatures()) {
      return
    }
    const [settings, status] = await Promise.all([
      loadRuntimeAppSettings(),
      refreshDataDirectoryStatus(),
    ])
    if (settings.permissionNudgeSeen || status.configured) {
      return
    }
    setDirectorySetupNudgeOpen(true)
    await saveRuntimeAppSettings({
      permissionNudgeSeen: true,
    })
  }, [refreshDataDirectoryStatus])

  React.useEffect(() => {
    coordinator.start()
    const unsubscribe = coordinator.subscribe((state) => {
      setDataDirectoryStatus((current) => ({
        ...current,
        leaseRole: state.role,
        leaseExpiresAt: state.leaseExpiresAt,
      }))
      void refreshDataDirectoryStatus()
    })
    return () => {
      unsubscribe()
      coordinator.stop()
    }
  }, [coordinator, refreshDataDirectoryStatus])

  React.useEffect(() => {
    const shouldShowStartupShell = context.mode === "runtime"
    let cancelled = false

    setStartupSyncReady(!shouldShowStartupShell)
    setDeferredHydrationPending(shouldShowStartupShell)
    setStartupCompletedStepIds([])
    setStartupActiveStepId(shouldShowStartupShell ? "runtime-shell" : null)

    void (async () => {
      try {
        const restoreTask = restoreRuntimeFromConfiguredDirectoryIfNeeded({ coordinator })
          .then(async (result) => {
            if (result === "restored" && !cancelled) {
              await Promise.allSettled([
                refreshUserTemplates(),
                refreshArchivedUserTemplates(),
                refreshRenderOptionsFromStore(),
                refreshDataDirectoryStatus(),
              ])
            }
            return result
          })
          .catch(() => "skipped" as const)
        await Promise.race([
          restoreTask,
          new Promise<"timeout">((resolve) => {
            window.setTimeout(() => resolve("timeout"), STARTUP_RESTORE_SOFT_TIMEOUT_MS)
          }),
        ])

        if (shouldShowStartupShell) {
          if (initialRoutePath === "/templates") {
            await refreshUserTemplates()
          } else if (initialRoutePath === "/system") {
            await refreshDataDirectoryStatus()
          }

          await waitForPaintFrames(2)

          if (!cancelled) {
            setStartupCompletedStepIds((current) =>
              appendCompletedStartupStep(current, "runtime-shell")
            )
            setStartupActiveStepId(null)
            setStartupSyncReady(true)
          }
        }

        const deferredTasks: Promise<unknown>[] = [
          refreshSetup(),
          refreshRenderOptionsFromStore(),
          refreshArchivedUserTemplates(),
        ]

        if (initialRoutePath !== "/templates") {
          deferredTasks.push(refreshUserTemplates())
        }
        if (initialRoutePath !== "/system") {
          deferredTasks.push(refreshDataDirectoryStatus())
        }
        await Promise.allSettled(deferredTasks)
      } catch {
        if (!cancelled) {
          setTemplates(fallbackTemplates)
          setStartupSyncReady(true)
        }
      } finally {
        if (!cancelled) {
          setStartupActiveStepId(null)
          setDeferredHydrationPending(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [
    coordinator,
    context.mode,
    refreshDataDirectoryStatus,
    refreshArchivedUserTemplates,
    refreshRenderOptionsFromStore,
    refreshSetup,
    refreshUserTemplates,
    initialRoutePath,
  ])

  React.useEffect(() => {
    const unsubscribe = subscribeRuntimeStoreMutations((event) => {
      if (event.reason === "snapshot-replaced" || event.originTabId !== runtimeEventTabId) {
        void refreshUserTemplates()
        void refreshArchivedUserTemplates()
        void refreshRenderOptionsFromStore()
      }
      if (event.reason !== "snapshot-replaced") {
        scheduleDataDirectorySync(event.reason)
      }
      void refreshDataDirectoryStatus()
    })
    return () => {
      unsubscribe()
      if (dataDirectorySyncTimerRef.current !== null) {
        window.clearTimeout(dataDirectorySyncTimerRef.current)
      }
    }
  }, [
    refreshDataDirectoryStatus,
    refreshArchivedUserTemplates,
    refreshRenderOptionsFromStore,
    refreshUserTemplates,
    runtimeEventTabId,
    scheduleDataDirectorySync,
  ])

  React.useEffect(() => {
    if (context.surface !== "server-http" || context.mode !== "runtime") {
      return
    }
    return subscribeDevdDataEvents({
      onConnectionChange: (connectionState) => {
        setDataDirectoryStatus((current) => ({ ...current, connectionState }))
      },
      onEvent: (event) => {
        if (
          event.domains.includes("templates") ||
          event.domains.includes("settings") ||
          event.domains.includes("archive")
        ) {
          void refreshUserTemplates()
          void refreshArchivedUserTemplates()
          void refreshRenderOptionsFromStore()
        }
        void refreshDataDirectoryStatus()
      },
    })
  }, [
    context.mode,
    context.surface,
    refreshArchivedUserTemplates,
    refreshDataDirectoryStatus,
    refreshRenderOptionsFromStore,
    refreshUserTemplates,
  ])

  React.useEffect(() => {
    if (context.mode === "demo" || !browserDirectAvailable || browserPrinter !== null) {
      return
    }

    let cancelled = false
    void restoreBrowserPrinter()
      .then((restoredPrinter) => {
        if (!cancelled && restoredPrinter) {
          setBrowserPrinter(restoredPrinter)
        }
      })
      .catch(() => {
        // Ignore silent restore failures.
      })

    return () => {
      cancelled = true
    }
  }, [browserDirectAvailable, browserPrinter, context.mode])

  React.useEffect(() => {
    if (!browserPrinter || serverPrinterSelectionMode !== "auto") {
      return
    }

    setPrinterId("")
    setServerPrinterSelectionMode("none")
    setPreferredPrinterName("")
  }, [browserPrinter, serverPrinterSelectionMode])

  const rememberPrinterSelection = React.useCallback(
    (nextPrinterId: string) => {
      setPrinterId(nextPrinterId)
      setServerPrinterSelectionMode(nextPrinterId ? "explicit" : "none")
      const nextPrinter = printers.find((printer) => printer.id === nextPrinterId)
      if (nextPrinter?.name) {
        preferredPrinterNameRef.current = nextPrinter.name
        setPreferredPrinterName(nextPrinter.name)
        return
      }

      if (!nextPrinterId) {
        preferredPrinterNameRef.current = ""
        setPreferredPrinterName("")
      }
    },
    [printers]
  )

  const runServerTaskWithRecovery = React.useCallback(
    async <T,>(key: string, task: (printer: Printer) => Promise<T>): Promise<T | undefined> => {
      if (!selectedPrinter) {
        setError("先选择一个 service-api 打印机。")
        return
      }

      return run(key, async () => {
        try {
          return await task(selectedPrinter)
        } catch (cause) {
          if (!selectedPrinter.name || !isPrinterUnavailableError(cause)) {
            throw cause
          }

          const setup = await refreshSetup(selectedPrinter.name)
          const reboundPrinter =
            setup.selectedPrinter ??
            setup.printers.find((printer) => printer.name === selectedPrinter.name)
          if (!reboundPrinter) {
            throw cause
          }

          return task(reboundPrinter)
        }
      })
    },
    [refreshSetup, run, selectedPrinter]
  )

  const executeServerPreview = React.useCallback(
    async (source: BrowserPrintSource): Promise<PreviewResult> => {
      switch (source.kind) {
        case "template":
          return client.previewTemplate({
            templateId: source.templateId,
            input: source.input,
            renderOptions: source.renderOptions,
          })
        case "canvas":
          return client.previewCanvas({
            canvas: source.canvas,
            renderOptions: source.renderOptions,
          })
        case "safe-text":
          return client.previewSafeText({
            text: source.text,
            title: source.title,
            renderOptions: source.renderOptions,
          })
      }
    },
    [client]
  )

  const executeServerPrint = React.useCallback(
    async (printer: Printer, source: BrowserPrintSource): Promise<PrintResult> => {
      switch (source.kind) {
        case "template":
          return client.printTemplate({
            printerId: printer.id,
            printerName: printer.name,
            templateId: source.templateId,
            input: source.input,
            renderOptions: source.renderOptions,
          })
        case "canvas":
          return client.printCanvas({
            printerId: printer.id,
            printerName: printer.name,
            canvas: source.canvas,
            renderOptions: source.renderOptions,
          })
        case "safe-text":
          return client.printSafeText({
            printerId: printer.id,
            printerName: printer.name,
            text: source.text,
            title: source.title,
            renderOptions: source.renderOptions,
          })
      }
    },
    [client]
  )

  const previewSource = React.useCallback(
    async (source: BrowserPrintSource) => {
      if (source.kind === "template") {
        const template =
          templates.find((item) => item.id === source.templateId) ??
          userTemplates.find((item) => item.id === source.templateId)
        if (template) {
          const nextState = recordTemplateUsageLocally({
            id: template.id,
            name: template.name,
            description: template.description,
          })
          setRecentActivity(applySyncStateToBrowser(nextState, [...SYNC_PRESET_IDS]))
        }
      } else if (source.kind === "canvas" && source.templateUsage) {
        const nextState = recordTemplateUsageLocally(source.templateUsage)
        setRecentActivity(applySyncStateToBrowser(nextState, [...SYNC_PRESET_IDS]))
      }

      const result = await run(
        source.kind === "canvas" ? "preview-canvas" : `preview-${source.kind}`,
        async () => {
          if (context.mode === "demo") {
            const nextPreview = await executeServerPreview(source)
            await syncArtifactData(nextPreview)
            setPreviewPrintSource(source)
            return nextPreview
          }

          if (hasServerPrinterFlow && selectedPrinter) {
            const nextPreview = await executeServerPreview(source)
            await syncArtifactData(nextPreview)
            setPreviewPrintSource(source)
            return nextPreview
          }

          if (browserDirectConfigured || context.surface === "browser-static") {
            if (browserDirectPathState !== "available") {
              throw new Error(browserDirectPathMessage)
            }
            await syncBrowserArtifact(source)
            return null
          }

          const nextPreview = await executeServerPreview(source)
          await syncArtifactData(nextPreview)
          setPreviewPrintSource(source)
          return nextPreview
        }
      )

      return result
    },
    [
      browserDirectConfigured,
      browserDirectPathMessage,
      browserDirectPathState,
      context.mode,
      context.surface,
      executeServerPreview,
      hasServerPrinterFlow,
      run,
      selectedPrinter,
      syncArtifactData,
      syncBrowserArtifact,
      templates,
      userTemplates,
    ]
  )

  const finalizePrintSuccess = React.useCallback(
    (source: BrowserPrintSource | null, printerName: string) => {
      if (!source) {
        return
      }
      const dimension = resolveSourceDimension(source)
      if (dimension) {
        recordCanvasDimension(dimension)
      }
      const nextState = recordRecentPrintLocally({
        id: `${source.kind}:${summarizeSourceTitle(source)}`,
        title: summarizeSourceTitle(source),
        kind: source.kind === "safe-text" ? "safe_text" : source.kind,
        printerName,
      })
      setRecentActivity(applySyncStateToBrowser(nextState, [...SYNC_PRESET_IDS]))
    },
    [recordCanvasDimension, resolveSourceDimension]
  )

  const recordCanvasDraft = React.useCallback(
    (
      presetId: string,
      draft: Parameters<typeof recordCanvasDraftLocally>[1],
      expectedGeneration?: number
    ) => {
      const nextState = recordCanvasDraftLocally(presetId, draft, expectedGeneration)
      setRecentActivity(applySyncStateToBrowser(nextState, [...SYNC_PRESET_IDS]))
    },
    []
  )

  const deleteCanvasDraft = React.useCallback((presetId: string, expectedGeneration?: number) => {
    const nextState = deleteCanvasDraftLocally(presetId, expectedGeneration)
    setRecentActivity(applySyncStateToBrowser(nextState, [...SYNC_PRESET_IDS]))
  }, [])

  const printCurrentPreview = React.useCallback(async (): Promise<PrintCurrentPreviewOutcome> => {
    const failure = (message?: string): PrintCurrentPreviewOutcome => ({
      ok: false,
      simulated: false,
      message: message ?? lastOperationErrorRef.current ?? "打印失败。",
    })
    if (!preview) {
      setError("先生成一个预览，再提交打印。")
      return failure("先生成一个预览，再提交打印。")
    }

    const hasTarget =
      (hasServerPrinterFlow && serviceApiUsable && printerId.length > 0) ||
      (browserDirectAvailable && browserPrinter !== null)

    if (context.mode !== "demo" && !hasTarget) {
      setError("先选择 service-api 打印机，或连接浏览器直连打印机，再提交打印。")
      return failure("先选择 service-api 打印机，或连接浏览器直连打印机，再提交打印。")
    }

    const sourceWidthDots = resolveSourceWidthDots(previewPrintSource)
    const capabilityError =
      previewPrintSource && sourceWidthDots
        ? getCanvasDotsCapabilityMessage(
            sourceWidthDots,
            getPrintTargetWidth(previewPrintSource, hasServerPrinterFlow ? selectedPrinter : null)
          )
        : null
    if (capabilityError) {
      setError(capabilityError)
      return failure(capabilityError)
    }

    if (context.mode === "demo") {
      const result = await run("demo-print-artifact", () =>
        client.printArtifact({
          printerId: selectedPrinter?.id ?? browserPrinter?.deviceId ?? "demo-printer",
          printerName: selectedPrinter?.name ?? browserPrinter?.name ?? "Demo printer",
          artifactId: preview.artifact.id,
        })
      )
      if (result) {
        setPrintResult(result)
        finalizePrintSuccess(
          previewPrintSource,
          selectedPrinter?.name ?? browserPrinter?.name ?? "Demo printer"
        )
        return {
          ok: true,
          simulated: true,
          message: "演示打印已完成（未发送到真实硬件）。",
        }
      }
      return failure()
    }

    if (hasServerPrinterFlow && selectedPrinter) {
      if (artifactData?.preview.kind === "data-url" && previewPrintSource) {
        const result = await runServerTaskWithRecovery("server-print-source", (printer) =>
          executeServerPrint(printer, previewPrintSource)
        )
        if (result?.preview) {
          try {
            await syncArtifactData(result.preview)
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error))
          }
        }
        if (result) {
          setPrintResult(result)
          finalizePrintSuccess(previewPrintSource, selectedPrinter.name ?? selectedPrinter.id)
          return { ok: true, simulated: false, message: "已发送打印任务。" }
        }
        return failure()
      }

      const result = await runServerTaskWithRecovery("server-print-artifact", (printer) =>
        client.printArtifact({
          printerId: printer.id,
          printerName: printer.name,
          artifactId: preview.artifact.id,
        })
      )
      if (result) {
        setPrintResult(result)
        finalizePrintSuccess(previewPrintSource, selectedPrinter.name ?? selectedPrinter.id)
        return { ok: true, simulated: false, message: "已发送打印任务。" }
      }
      return failure()
    }

    if (browserPrinter && previewPrintSource) {
      const result = await run("browser-print", async () => {
        const materialized = await materializeBrowserArtifactData(previewPrintSource)
        const print = await printPreviewArtifact(browserPrinter, {
          id: materialized.artifact.id,
          packets: materialized.data.packets,
        })
        return { materialized, print }
      })
      if (result) {
        setPreview({ artifact: result.materialized.artifact })
        setArtifactData(result.materialized.data)
        setPrintResult(result.print)
        finalizePrintSuccess(previewPrintSource, browserPrinter.name)
        return { ok: true, simulated: false, message: "已发送浏览器直连打印任务。" }
      }
      return failure()
    }

    if (!artifactData || !browserPrinter) {
      setError("先连接当前浏览器中的打印机。")
      return failure("先连接当前浏览器中的打印机。")
    }

    if (!artifactData.packets) {
      setError("当前预览尚未准备浏览器直连打印数据，请重新生成预览或直接从标签入口打印。")
      return failure("当前预览尚未准备浏览器直连打印数据，请重新生成预览或直接从标签入口打印。")
    }
    const packets = artifactData.packets

    const result = await run("browser-print", () =>
      printPreviewArtifact(browserPrinter, {
        id: preview.artifact.id,
        packets,
      })
    )
    if (result) {
      setPrintResult(result)
      finalizePrintSuccess(previewPrintSource, browserPrinter.name)
      return { ok: true, simulated: false, message: "已发送浏览器直连打印任务。" }
    }
    return failure()
  }, [
    artifactData,
    browserDirectAvailable,
    browserPrinter,
    client,
    context.mode,
    executeServerPrint,
    finalizePrintSuccess,
    hasServerPrinterFlow,
    preview,
    previewPrintSource,
    printerId,
    resolveSourceWidthDots,
    run,
    runServerTaskWithRecovery,
    selectedPrinter,
    serviceApiUsable,
    syncArtifactData,
  ])

  const printSourceDirect = React.useCallback(
    async (source: BrowserPrintSource, requestedCopies?: number) => {
      const copies = normalizePrintCopies(requestedCopies)
      if (source.kind === "template") {
        const template =
          templates.find((item) => item.id === source.templateId) ??
          userTemplates.find((item) => item.id === source.templateId)
        if (template) {
          const nextState = recordTemplateUsageLocally({
            id: template.id,
            name: template.name,
            description: template.description,
          })
          setRecentActivity(applySyncStateToBrowser(nextState, [...SYNC_PRESET_IDS]))
        }
      } else if (source.kind === "canvas" && source.templateUsage) {
        const nextState = recordTemplateUsageLocally(source.templateUsage)
        setRecentActivity(applySyncStateToBrowser(nextState, [...SYNC_PRESET_IDS]))
      }

      const hasTarget =
        (hasServerPrinterFlow && serviceApiUsable && printerId.length > 0) ||
        (browserDirectAvailable && browserPrinter !== null)

      if (context.mode !== "demo" && !hasTarget) {
        setError("先选择 service-api 打印机，或连接浏览器直连打印机，再提交打印。")
        return
      }

      const sourceWidthDots = resolveSourceWidthDots(source)
      const capabilityError = sourceWidthDots
        ? getCanvasDotsCapabilityMessage(
            sourceWidthDots,
            getPrintTargetWidth(source, hasServerPrinterFlow ? selectedPrinter : null)
          )
        : null
      if (capabilityError) {
        setError(capabilityError)
        return
      }

      if (context.mode === "demo") {
        const result = await run(`demo-print-${source.kind}`, async () => {
          let lastResult: PrintResult | undefined
          for (let index = 0; index < copies; index += 1) {
            lastResult = await executeServerPrint(
              {
                id: selectedPrinter?.id ?? browserPrinter?.deviceId ?? "demo-printer",
                name: selectedPrinter?.name ?? browserPrinter?.name ?? "Demo printer",
                capabilities: {
                  dpi: source.renderOptions.printerDpi,
                  printWidthDots: source.renderOptions.printWidthDots,
                  supportedPaperTypes: ["continuous", "gap"],
                },
              },
              source
            )
          }
          return lastResult
        })
        if (result?.preview) {
          await syncArtifactData(result.preview)
        }
        if (result) {
          setPreviewPrintSource(source)
          setPrintResult(result)
          finalizePrintSuccess(
            source,
            selectedPrinter?.name ?? browserPrinter?.name ?? "Demo printer"
          )
        }
        return
      }

      if (hasServerPrinterFlow && selectedPrinter) {
        let result: PrintResult | undefined
        for (let index = 0; index < copies; index += 1) {
          result = await runServerTaskWithRecovery(`server-print-${source.kind}`, (printer) =>
            executeServerPrint(printer, source)
          )
        }
        if (result?.preview) {
          await syncArtifactData(result.preview)
        }
        if (result) {
          setPreviewPrintSource(source)
          setPrintResult(result)
          finalizePrintSuccess(source, selectedPrinter.name ?? selectedPrinter.id)
        }
        return
      }

      const result = await run(`browser-print-${source.kind}`, async () => {
        const materialized = await materializeBrowserArtifactData(source)
        if (!browserPrinter) {
          throw new Error("先连接当前浏览器中的打印机。")
        }
        const print = await printPreviewArtifact(browserPrinter, {
          id: materialized.artifact.id,
          packets: repeatArtifactPackets(materialized.data.packets, copies),
        })
        return { materialized, print }
      })

      if (result) {
        setPreview({ artifact: result.materialized.artifact })
        setArtifactData(result.materialized.data)
        setPreviewPrintSource(source)
        setPrintResult(result.print)
        finalizePrintSuccess(source, browserPrinter?.name ?? "Browser printer")
      }
    },
    [
      browserDirectAvailable,
      browserPrinter,
      context.mode,
      executeServerPrint,
      finalizePrintSuccess,
      hasServerPrinterFlow,
      printerId,
      resolveSourceWidthDots,
      run,
      runServerTaskWithRecovery,
      selectedPrinter,
      serviceApiUsable,
      syncArtifactData,
      templates,
      userTemplates,
    ]
  )

  const connectPhysicalPrinter = React.useCallback(async () => {
    if (!browserDirectConfigured) {
      setDeviceDrawerFeedback({
        section: "browser-direct",
        action: "connect-browser-printer",
        tone: "error",
        title: "连接失败",
        message: "浏览器直连打印链路已被产品开关关闭。",
      })
      return
    }
    if (browserDirectPathState === "unavailable" || browserDirectPathState === "unsupported") {
      setDeviceDrawerFeedback({
        section: "browser-direct",
        action: "connect-browser-printer",
        tone: "error",
        title: "连接失败",
        message: browserDirectPathMessage,
      })
      return
    }
    if (context.mode === "demo") {
      // Browser-direct stays a formal path in demo surfaces; the session is
      // simulated in memory and never opens a real device connection.
      const simulated = { deviceId: "demo-browser-printer", name: "Demo Browser P2" }
      setBrowserPrinter(simulated)
      recordDemoMutation({ kind: "print", label: "模拟连接浏览器直连打印机" })
      setDeviceDrawerFeedback({
        section: "browser-direct",
        action: "connect-browser-printer",
        tone: "info",
        title: "已连接模拟设备",
        message: "演示设备连接已建立，后续打印只在演示运行时内模拟。",
      })
      return
    }
    if (!browserPrintSupported) {
      setDeviceDrawerFeedback({
        section: "browser-direct",
        action: "connect-browser-printer",
        tone: "error",
        title: "连接失败",
        message: "当前浏览器不支持 Web Bluetooth。",
      })
      return
    }
    const result = await runDeviceDrawerTask("browser-direct", "connect-browser-printer", () =>
      connectBrowserPrinter()
    )
    if (result) {
      setBrowserPrinter(result)
    }
  }, [
    browserDirectConfigured,
    browserDirectPathMessage,
    browserDirectPathState,
    browserPrintSupported,
    context.mode,
    runDeviceDrawerTask,
  ])

  const refreshDeviceDrawerSetup = React.useCallback(async () => {
    const result = await runDeviceDrawerTask("service-api", "refresh-setup", async () => {
      const setup = await refreshSetup()
      setProbeResult(null)
      return setup
    })
    if (result) {
      setDeviceDrawerFeedback(null)
    }
  }, [refreshSetup, runDeviceDrawerTask])

  const probeSelectedPrinter = React.useCallback(async () => {
    if (!selectedPrinter) {
      setError("先选择一个 service-api 打印机。")
      return null
    }
    const claim = claimDeviceProbe(selectedPrinter.id)
    if (!claim.allowed) {
      const message = `该打印机刚探测过，请 ${claim.waitSeconds} 秒后再试。`
      setError(message)
      return { ok: false, message, stage: "探测节流" }
    }
    const result = await run("probe-printer", () =>
      client.probePrinter({
        printerId: selectedPrinter.id,
        printerName: selectedPrinter.name,
      })
    )
    if (result) {
      setProbeResult(result)
    }
    return result ?? null
  }, [client, run, selectedPrinter])

  const probeDeviceDrawerPrinter = React.useCallback(async () => {
    if (!selectedPrinter) {
      setDeviceDrawerFeedback({
        section: "service-api",
        action: "probe-printer",
        tone: "error",
        title: "探测失败",
        message: "先选择一个 service-api 打印机。",
      })
      return
    }
    const claim = claimDeviceProbe(selectedPrinter.id)
    if (!claim.allowed) {
      setDeviceDrawerFeedback({
        section: "service-api",
        action: "probe-printer",
        tone: "error",
        title: "探测节流",
        message: `该打印机刚探测过，请 ${claim.waitSeconds} 秒后再试。`,
      })
      return
    }
    setProbeResult(null)
    const result = await runDeviceDrawerTask("service-api", "probe-printer", () =>
      client.probePrinter({
        printerId: selectedPrinter.id,
        printerName: selectedPrinter.name,
      })
    )
    if (result) {
      setProbeResult(result)
    }
  }, [client, runDeviceDrawerTask, selectedPrinter])

  const dismissDirectorySetupNudge = React.useCallback(() => {
    setDirectorySetupNudgeOpen(false)
  }, [])

  const handleImportantUserDataSaved = React.useCallback(async () => {
    await refreshDataDirectoryStatus()
    await maybeOpenDirectorySetupNudge()
  }, [maybeOpenDirectorySetupNudge, refreshDataDirectoryStatus])

  const chooseDataDirectory = React.useCallback(async () => {
    const result = await runDataDirectoryTask("pick-data-directory", async () => {
      const picked = await pickDataDirectory()
      setDataDirectoryDialog({
        kind: "attach-choice",
        handle: picked.handle,
        inspection: picked.inspection,
      })
      return picked
    })
    return result
  }, [runDataDirectoryTask])

  const cancelDataDirectoryDialog = React.useCallback(() => {
    setDataDirectoryDialog(null)
  }, [])

  const performDataReplacement = React.useCallback(
    async (operation: DataReplacementOperation, options?: { discardDrafts?: boolean }) => {
      if (operation.kind === "attach") {
        return await attachDataDirectory({
          coordinator,
          handle: operation.handle,
          mode: operation.mode,
          discardDrafts: options?.discardDrafts,
        })
      }
      if (operation.kind === "import") {
        await importRuntimeArchive({
          coordinator,
          snapshot: operation.inspection.snapshot,
          inventorySnapshot: operation.inspection.inventorySnapshot,
          discardDrafts: options?.discardDrafts,
        })
        return "replaced-runtime" as const
      }
      await restoreConfiguredBackup({
        coordinator,
        entry: operation.entry,
        snapshot: operation.inspection.snapshot,
        inventorySnapshot: operation.inspection.inventorySnapshot,
        discardDrafts: options?.discardDrafts,
      })
      return "replaced-runtime" as const
    },
    [coordinator]
  )

  const completeDataReplacement = React.useCallback(async () => {
    await refreshDataDirectoryStatus()
    setDataDirectoryDialog(null)
    setDirectorySetupNudgeOpen(false)
  }, [refreshDataDirectoryStatus])

  const executeDataReplacement = React.useCallback(
    async (operation: DataReplacementOperation, options?: { discardDrafts?: boolean }) => {
      const result = await runDataDirectoryTask(
        "replace-runtime-data",
        async () => await performDataReplacement(operation, options)
      )
      if (!result) {
        return false
      }
      await completeDataReplacement()
      return true
    },
    [completeDataReplacement, performDataReplacement, runDataDirectoryTask]
  )

  const beginDataReplacement = React.useCallback(
    async (operation: DataReplacementOperation) => {
      const outcome = await runDataDirectoryTask("replace-runtime-data", async () => {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 100)
        })
        const settledDrafts = await listPendingRuntimeDrafts()
        if (settledDrafts.length > 0) {
          return { drafts: settledDrafts }
        }
        return await coordinator.runExclusiveRuntimeReplacement(
          async () => {
            const drafts = await listPendingRuntimeDrafts()
            if (drafts.length > 0) {
              return { drafts }
            }
            await performDataReplacement(operation)
            return { drafts: [] as PendingRuntimeDraft[] }
          },
          { didReplace: (result) => result.drafts.length === 0 }
        )
      })
      if (!outcome) {
        return
      }
      if (outcome.drafts.length > 0) {
        setDataDirectoryDialog({
          kind: "drafts-required",
          drafts: outcome.drafts,
          operation,
        })
        return
      }
      await completeDataReplacement()
    },
    [completeDataReplacement, coordinator, performDataReplacement, runDataDirectoryTask]
  )

  const confirmDataDirectoryAttachment = React.useCallback(
    async (mode: "overwrite-current" | "import-existing") => {
      if (dataDirectoryDialog?.kind !== "attach-choice") {
        return
      }
      await beginDataReplacement({
        kind: "attach",
        handle: dataDirectoryDialog.handle,
        mode,
      })
    },
    [beginDataReplacement, dataDirectoryDialog]
  )

  const requestDataDirectoryPermission = React.useCallback(async () => {
    await runDataDirectoryTask("request-data-directory-permission", async () => {
      await requestConfiguredDirectoryPermission(true)
      await refreshDataDirectoryStatus()
    })
  }, [refreshDataDirectoryStatus, runDataDirectoryTask])

  const syncDataDirectoryNow = React.useCallback(async () => {
    await runDataDirectoryTask("sync-data-directory", async () => {
      await syncConfiguredDataDirectory({
        coordinator,
        requestIfNeeded: true,
      })
      await refreshDataDirectoryStatus()
    })
  }, [coordinator, refreshDataDirectoryStatus, runDataDirectoryTask])

  const createManualDataBackup = React.useCallback(async () => {
    await runDataDirectoryTask("backup-data-directory", async () => {
      await createManualBackup({
        coordinator,
      })
      await refreshDataDirectoryStatus()
    })
  }, [coordinator, refreshDataDirectoryStatus, runDataDirectoryTask])

  const exportDataArchive = React.useCallback(async () => {
    await runDataDirectoryTask("export-runtime-archive", async () => {
      await exportRuntimeArchive()
    })
  }, [runDataDirectoryTask])

  const inspectImportDataArchive = React.useCallback(
    async (file: File) => {
      await runDataDirectoryTask("inspect-import-archive", async () => {
        const inspection = await inspectImportArchiveFile(file)
        setDataDirectoryDialog({
          kind: "import-confirm",
          inspection,
        })
      })
    },
    [runDataDirectoryTask]
  )

  const confirmImportDataArchive = React.useCallback(async () => {
    if (dataDirectoryDialog?.kind !== "import-confirm") {
      return
    }
    await beginDataReplacement({
      kind: "import",
      inspection: dataDirectoryDialog.inspection,
    })
  }, [beginDataReplacement, dataDirectoryDialog])

  const inspectRestoreBackup = React.useCallback(
    async (entry: DataDirectoryBackupEntry) => {
      await runDataDirectoryTask("inspect-restore-backup", async () => {
        const inspection = await inspectConfiguredBackup(entry)
        setDataDirectoryDialog({
          kind: "restore-confirm",
          entry,
          inspection,
        })
      })
    },
    [runDataDirectoryTask]
  )

  const confirmRestoreBackup = React.useCallback(async () => {
    if (dataDirectoryDialog?.kind !== "restore-confirm") {
      return
    }
    await beginDataReplacement({
      kind: "restore",
      entry: dataDirectoryDialog.entry,
      inspection: dataDirectoryDialog.inspection,
    })
  }, [beginDataReplacement, dataDirectoryDialog])

  const openForceReplacementConfirmation = React.useCallback(() => {
    if (dataDirectoryDialog?.kind !== "drafts-required") {
      return
    }
    setDataDirectoryDialog({
      kind: "force-replace",
      drafts: dataDirectoryDialog.drafts,
      operation: dataDirectoryDialog.operation,
    })
  }, [dataDirectoryDialog])

  const retryPendingDataReplacement = React.useCallback(async () => {
    if (dataDirectoryDialog?.kind !== "drafts-required") {
      return
    }
    await beginDataReplacement(dataDirectoryDialog.operation)
  }, [beginDataReplacement, dataDirectoryDialog])

  const confirmForcedDataReplacement = React.useCallback(async () => {
    if (dataDirectoryDialog?.kind !== "force-replace") {
      return
    }
    await executeDataReplacement(dataDirectoryDialog.operation, { discardDrafts: true })
  }, [dataDirectoryDialog, executeDataReplacement])

  const takeOverDataDirectoryWrites = React.useCallback(() => {
    coordinator.requestTakeover()
    void refreshDataDirectoryStatus()
  }, [coordinator, refreshDataDirectoryStatus])

  const getLastOperationError = React.useCallback(() => lastOperationErrorRef.current, [])

  return {
    artifactData,
    browserDirectAvailable,
    browserDirectConfigured,
    browserDirectPathState,
    browserPrintSupported,
    browserPrinter,
    archivedUserTemplates,
    archiveTemplate,
    busy,
    canvasDimensions,
    client,
    deleteCanvasDraft,
    connectPhysicalPrinter,
    context,
    recordCanvasDraft,
    recordCanvasDimension,
    clearDeviceDrawerFeedback,
    dataDirectoryBusy,
    dataDirectoryDialog,
    dataDirectoryStatus,
    deviceDrawerBusyAction,
    deviceDrawerFeedback,
    chooseDataDirectory,
    confirmDataDirectoryAttachment,
    cancelDataDirectoryDialog,
    requestDataDirectoryPermission,
    syncDataDirectoryNow,
    createManualDataBackup,
    exportDataArchive,
    inspectImportDataArchive,
    confirmImportDataArchive,
    inspectRestoreBackup,
    confirmRestoreBackup,
    openForceReplacementConfirmation,
    retryPendingDataReplacement,
    confirmForcedDataReplacement,
    takeOverDataDirectoryWrites,
    directorySetupNudgeOpen,
    dismissDirectorySetupNudge,
    handleImportantUserDataSaved,
    documentRenderOptions,
    error,
    getLastOperationError,
    hasServerPrinterFlow,
    inventoryStoryState: storyStateOverrides?.inventoryStoryState ?? null,
    preview,
    previewPrintSource,
    previewSource,
    preferredPrinterName,
    printCurrentPreview,
    printers,
    printResult,
    purgeArchivedTemplate,
    printSourceDirect,
    probeResult,
    probeDeviceDrawerPrinter,
    probeSelectedPrinter,
    recentActivity,
    refreshDeviceDrawerSetup,
    refreshSetup,
    rememberPrinterSelection,
    renderOptions,
    showTextBoundingBoxes,
    refreshDataDirectoryStatus,
    refreshArchivedUserTemplates,
    runtimeDataGeneration,
    runtimeDataReplacementActive,
    resetDeviceDrawerState,
    restoreArchivedTemplate,
    selectedPrinter,
    resolvedPrinterDeviceCalibration: resolvedOutputSettings.appliedDeviceCalibration,
    resolvedPrinterIdentity: resolvedOutputSettings.printerIdentity,
    resolvedPrinterModelPreset: resolvedOutputSettings.appliedModelPreset,
    recommendedPrinterModelPreset: resolvedOutputSettings.recommendedModelPreset,
    serverPrinterSelectionMode,
    serviceApiLive,
    serviceApiPathState,
    serviceApiUsable,
    setError,
    setPreview,
    setPreviewPrintSource,
    setProbeResult,
    setDocumentRenderOptions,
    setRenderOptions,
    updateRenderOptions,
    updateShowTextBoundingBoxes,
    updateDocumentRenderOptions,
    updatePrinterDeviceCalibration,
    savePrinterModelPreset,
    setRecentActivity,
    deferredHydrationPending,
    startupSyncReady,
    startupSplash,
    templates,
    renameTemplate,
    refreshUserTemplates,
    userTemplates,
  }
}

export function createInitialTemplateRows(template: Template | undefined, count = 3) {
  if (!template) {
    return []
  }
  return Array.from({ length: count }, (_, index) => ({
    id: `${template.id}-${index + 1}`,
    values: buildInputFromTemplate(template),
  }))
}
