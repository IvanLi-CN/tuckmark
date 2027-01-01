import { type CapabilityMode, getRuntimeAvailability } from "@tuckmark/core/capabilities"
import type { InventoryMaterial } from "@tuckmark/inventory"
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Boxes,
  CheckCircle2,
  Command,
  Database,
  LayoutTemplate,
  Paperclip,
  Printer,
  RefreshCcw,
  ScanSearch,
  Search,
  Settings,
  Sparkles,
  Stethoscope,
  Upload,
  X,
} from "lucide-react"
import React from "react"

import {
  type AttachmentIntakeFailure,
  intakeFiles,
  pastedFilesFromClipboard,
} from "./assistant-browser/attachment-intake.js"
import {
  type AssistantAttachment,
  ATTACHMENT_ACCEPT,
  ATTACHMENT_LIMITS,
  attachmentKindLabel,
  formatAttachmentSize,
} from "./assistant-browser/attachments.js"
import { routeFile, type TemplatePackageFileRoute } from "./assistant-browser/file-router.js"
import type { AssistantClient, AssistantStatus } from "./assistant-client.js"
import type { AssistantRouteContext } from "./assistant-context-chip.js"
import { requestAssistantConversationOpen, requestAssistantPanelOpen } from "./assistant-runtime.js"
import {
  PALETTE_CONTEXT_HANDOFFS,
  PALETTE_TOP_LEVEL_ACTIONS,
  type PaletteActionDefinition,
} from "./command-palette/catalog.js"
import {
  PALETTE_PAGES,
  type PaletteTemplateSearchItem,
  searchPaletteItems,
} from "./command-palette/search.js"
import {
  buildPaletteStatusSummary,
  type PaletteStatusSummary,
  type PrintActionAvailability,
  resolvePrintActionAvailability,
} from "./command-palette/status.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./components/ui/dialog.js"
import { listInventoryMaterials } from "./inventory-data-store.js"
import { createPaletteRequestId, setPaletteHandoff } from "./palette-handoff.js"
import type { WorkbenchController } from "./workbench-controller.js"
import {
  buildTemplatePreviewSvg,
  buildUserTemplatePreviewSvg,
  toDataUrl,
} from "./workbench-route-shared.js"

export type CommandPaletteProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  controller: WorkbenchController
  routeContext: AssistantRouteContext
  currentPathname: string
  client: AssistantClient | null
  onNavigate: (to: string) => void
  onOpenDeviceDrawer: () => void
  onOpenAssistant: () => void
}

type PaletteMode = "commands" | "ai"

type PaletteResult =
  | {
      readonly kind: "ai-entry"
      readonly id: "ai-entry"
      readonly group: string
      readonly title: string
      readonly description: string
    }
  | {
      readonly kind: "action"
      readonly id: string
      readonly group: string
      readonly title: string
      readonly description: string
      readonly action: PaletteActionDefinition
      readonly dynamicAi?: boolean
    }
  | {
      readonly kind: "page"
      readonly id: string
      readonly group: string
      readonly title: string
      readonly description: string
      readonly route: string
    }
  | {
      readonly kind: "template"
      readonly id: string
      readonly group: string
      readonly template: PaletteTemplateSearchItem
    }
  | {
      readonly kind: "material"
      readonly id: string
      readonly group: string
      readonly material: InventoryMaterial
    }
  | {
      readonly kind: "recent-template"
      readonly id: string
      readonly group: string
      readonly recentId: string
      readonly title: string
      readonly description: string
      readonly usedAt: string
    }

type RunFeedback = {
  readonly tone: "info" | "ok" | "error"
  readonly message: string
}

type PrintState = {
  readonly phase: "idle" | "running" | "success" | "error"
  readonly message: string
  readonly simulated: boolean
}

type ProviderState = {
  readonly loading: boolean
  readonly status: AssistantStatus | null
  readonly error: string | null
}

const SEARCHABLE_ACTIONS = PALETTE_TOP_LEVEL_ACTIONS.filter(
  (action) =>
    action.kind !== "search" && !action.id.startsWith("nav-") && action.id !== "ask-assistant"
)

const ACTION_BY_ID = new Map(PALETTE_TOP_LEVEL_ACTIONS.map((action) => [action.id, action]))

const SUGGESTED_PROMPTS = [
  "根据附件生成标签模板",
  "整理附件里的到货清单",
  "检查打印机为什么不可用",
  "查一下 0603 电阻的库存",
] as const

const MODE_LABEL: Record<PaletteMode, string> = {
  commands: "命令",
  ai: "问助手",
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatAttachmentSummary(attachments: readonly AssistantAttachment[]): string {
  if (attachments.length === 0) {
    return "未添加附件"
  }
  return attachments
    .map(
      (attachment) =>
        `${attachment.name}（${attachmentKindLabel(attachment.kind)} · ${formatAttachmentSize(attachment.size)}${attachment.truncated ? " · 已截断" : ""}）`
    )
    .join("；")
}

function focusTarget(element: HTMLElement | null): void {
  if (!element) {
    return
  }
  try {
    element.focus({ preventScroll: true })
  } catch {
    element.focus()
  }
}

function scrollTargetIntoView(element: HTMLElement | null): void {
  if (!element) {
    return
  }
  if (typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ block: "nearest" })
  }
}

function modeLabelFor(mode: CapabilityMode): string {
  switch (mode) {
    case "direct":
      return "直接执行"
    case "confirm":
      return "单步确认"
    case "assistant-approval":
      return "助手审批"
    case "handoff":
      return "交接"
    case "launch":
      return "启动助手"
    case "unsupported":
      return "不支持"
  }
}

function runtimeAvailabilityLabel(value: string): string {
  if (value === "simulated") {
    return "模拟"
  }
  if (value === "unavailable") {
    return "不可用"
  }
  return "可用"
}

function statusToneClass(tone: PaletteStatusSummary["printPath"]["tone"]): string {
  switch (tone) {
    case "ok":
      return "text-emerald-700 dark:text-emerald-400"
    case "warn":
      return "text-amber-700 dark:text-amber-400"
    case "error":
      return "text-destructive"
    default:
      return "text-muted-foreground"
  }
}

function ResultIcon({ result }: { result: PaletteResult }) {
  if (
    result.kind === "ai-entry" ||
    (result.kind === "action" && result.action.kind === "launchAI")
  ) {
    return <Sparkles className="size-4" />
  }
  if (result.kind === "page") {
    return <ArrowRight className="size-4" />
  }
  if (result.kind === "template" || result.kind === "recent-template") {
    return <LayoutTemplate className="size-4" />
  }
  if (result.kind === "material") {
    return <Boxes className="size-4" />
  }
  switch (result.action.id) {
    case "print-current":
      return <Printer className="size-4" />
    case "device-refresh":
      return <RefreshCcw className="size-4" />
    case "device-probe":
      return <ScanSearch className="size-4" />
    case "template-import":
      return <Upload className="size-4" />
    case "open-data-storage":
      return <Database className="size-4" />
    case "open-diagnostics":
      return <Stethoscope className="size-4" />
    case "open-app-settings":
      return <Settings className="size-4" />
    case "open-ai-settings":
      return <Bot className="size-4" />
    case "open-assistant":
      return <Sparkles className="size-4" />
    default:
      return <Command className="size-4" />
  }
}

export function CommandPalette({
  open,
  onOpenChange,
  controller,
  routeContext,
  currentPathname,
  client,
  onNavigate,
  onOpenDeviceDrawer,
  onOpenAssistant,
}: CommandPaletteProps) {
  const [mode, setMode] = React.useState<PaletteMode>("commands")
  const [text, setText] = React.useState("")
  const [attachments, setAttachments] = React.useState<AssistantAttachment[]>([])
  const attachmentsRef = React.useRef<readonly AssistantAttachment[]>([])
  const [attachmentFailures, setAttachmentFailures] = React.useState<AttachmentIntakeFailure[]>([])
  const [attachmentBusy, setAttachmentBusy] = React.useState(false)
  const [selectedIndex, setSelectedIndex] = React.useState(0)
  const [materials, setMaterials] = React.useState<InventoryMaterial[]>([])
  const [materialsLoading, setMaterialsLoading] = React.useState(false)
  const [materialsError, setMaterialsError] = React.useState<string | null>(null)
  const [providerState, setProviderState] = React.useState<ProviderState>({
    loading: false,
    status: null,
    error: null,
  })
  const [dataDirectoryError, setDataDirectoryError] = React.useState<string | null>(null)
  const [runFeedback, setRunFeedback] = React.useState<RunFeedback | null>(null)
  const [runBusy, setRunBusy] = React.useState<"refresh" | "probe" | null>(null)
  const [printConfirmOpen, setPrintConfirmOpen] = React.useState(false)
  const [printState, setPrintState] = React.useState<PrintState>({
    phase: "idle",
    message: "",
    simulated: false,
  })
  const [launching, setLaunching] = React.useState(false)
  const [launchError, setLaunchError] = React.useState<string | null>(null)
  const [launchRequestId, setLaunchRequestId] = React.useState<string | null>(null)
  const [templateImportError, setTemplateImportError] = React.useState<string | null>(null)
  const [templateImportBusy, setTemplateImportBusy] = React.useState(false)
  const [draggingFiles, setDraggingFiles] = React.useState(false)
  const modeRef = React.useRef<PaletteMode>(mode)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const templateImportInputRef = React.useRef<HTMLInputElement | null>(null)
  const printConfirmButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const pendingFocusRef = React.useRef<PaletteMode | null>(null)
  const previousFocusRef = React.useRef<HTMLElement | null>(null)
  const intakeQueue = React.useRef<Promise<void>>(Promise.resolve())
  const dragDepthRef = React.useRef(0)
  const openRef = React.useRef(open)
  const launchingRef = React.useRef(launching)
  const printInFlightRef = React.useRef(false)
  const pendingIntakeRef = React.useRef(0)
  const paletteSessionRef = React.useRef(0)

  attachmentsRef.current = attachments
  modeRef.current = mode
  openRef.current = open
  launchingRef.current = launching

  const refreshProviderStatus = React.useCallback(async () => {
    if (!client) {
      setProviderState({ loading: false, status: null, error: "浏览器本地助手不可用。" })
      return
    }
    setProviderState({ loading: true, status: null, error: null })
    try {
      const status = await client.getStatus()
      setProviderState({ loading: false, status, error: null })
    } catch (error) {
      setProviderState({ loading: false, status: null, error: errorMessage(error) })
    }
  }, [client])

  const refreshMaterials = React.useCallback(async () => {
    if (controller.inventoryStoryState) {
      setMaterials(controller.inventoryStoryState.materials)
      setMaterialsLoading(false)
      setMaterialsError(null)
      return
    }
    setMaterialsLoading(true)
    setMaterialsError(null)
    try {
      const next = await listInventoryMaterials("", { includeArchived: true })
      setMaterials(next)
    } catch (error) {
      setMaterialsError(errorMessage(error))
    } finally {
      setMaterialsLoading(false)
    }
  }, [controller.inventoryStoryState])

  const refreshDataDirectory = React.useCallback(async () => {
    setDataDirectoryError(null)
    try {
      await controller.refreshDataDirectoryStatus()
    } catch (error) {
      setDataDirectoryError(errorMessage(error))
    }
  }, [controller.refreshDataDirectoryStatus])

  const refreshOnOpenRef = React.useRef({
    refreshProviderStatus,
    refreshMaterials,
    refreshDataDirectory,
  })
  refreshOnOpenRef.current = {
    refreshProviderStatus,
    refreshMaterials,
    refreshDataDirectory,
  }

  React.useLayoutEffect(() => {
    if (!open) {
      return
    }
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) {
      previousFocusRef.current = active
    }
  }, [open])

  React.useEffect(() => {
    paletteSessionRef.current += 1
    if (!open) {
      dragDepthRef.current = 0
      setDraggingFiles(false)
      pendingIntakeRef.current = 0
      setAttachmentBusy(false)
      return
    }
    setSelectedIndex(0)
    setRunFeedback(null)
    setPrintConfirmOpen(false)
    setPrintState({ phase: "idle", message: "", simulated: false })
    setTemplateImportError(null)
    setTemplateImportBusy(false)
    setDraggingFiles(false)
    dragDepthRef.current = 0
    pendingFocusRef.current = modeRef.current
    const refresh = refreshOnOpenRef.current
    void refresh.refreshProviderStatus()
    void refresh.refreshMaterials()
    void refresh.refreshDataDirectory()
  }, [open])

  React.useEffect(() => {
    if (!open || printConfirmOpen) {
      return
    }
    const pending = pendingFocusRef.current
    if (pending !== mode) {
      return
    }
    pendingFocusRef.current = null
    const target = mode === "ai" ? textareaRef.current : inputRef.current
    focusTarget(target)
  }, [mode, open, printConfirmOpen])

  React.useEffect(() => {
    if (!printConfirmOpen) {
      return
    }
    window.setTimeout(() => focusTarget(printConfirmButtonRef.current), 0)
  }, [printConfirmOpen])

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
        return
      }
      if (event.key.toLowerCase() !== "k") {
        return
      }
      event.preventDefault()
      if (!open) {
        onOpenChange(true)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onOpenChange, open])

  const printAvailability: PrintActionAvailability = React.useMemo(
    () =>
      resolvePrintActionAvailability({
        surface: controller.context.surface,
        mode: controller.context.mode,
        serviceApiPathState: controller.serviceApiPathState,
        browserDirectPathState: controller.browserDirectPathState,
        serviceApiUsable: controller.serviceApiUsable,
        hasServerPrinterFlow: controller.hasServerPrinterFlow,
        browserDirectAvailable: controller.browserDirectAvailable,
        selectedPrinterName: controller.selectedPrinter?.name ?? null,
        browserPrinterName: controller.browserPrinter?.name ?? null,
        hasPreview: controller.preview !== null,
      }),
    [
      controller.browserDirectAvailable,
      controller.browserDirectPathState,
      controller.browserPrinter,
      controller.context.mode,
      controller.context.surface,
      controller.hasServerPrinterFlow,
      controller.preview,
      controller.selectedPrinter,
      controller.serviceApiPathState,
      controller.serviceApiUsable,
    ]
  )

  const statusSummary: PaletteStatusSummary = React.useMemo(
    () =>
      buildPaletteStatusSummary({
        surface: controller.context.surface,
        mode: controller.context.mode,
        serviceApiPathState: controller.serviceApiPathState,
        browserDirectPathState: controller.browserDirectPathState,
        serviceApiUsable: controller.serviceApiUsable,
        hasServerPrinterFlow: controller.hasServerPrinterFlow,
        browserDirectAvailable: controller.browserDirectAvailable,
        selectedPrinterName: controller.selectedPrinter?.name ?? null,
        browserPrinterName: controller.browserPrinter?.name ?? null,
        dataDirectoryStatus: controller.dataDirectoryStatus,
        dataDirectoryError,
      }),
    [
      controller.browserDirectAvailable,
      controller.browserDirectPathState,
      controller.browserPrinter,
      controller.context.mode,
      controller.context.surface,
      controller.dataDirectoryStatus,
      controller.hasServerPrinterFlow,
      controller.selectedPrinter,
      controller.serviceApiPathState,
      controller.serviceApiUsable,
      dataDirectoryError,
    ]
  )

  const templateItems = React.useMemo(
    () => [
      ...controller.templates.map((template) => ({
        id: template.id,
        name: template.name,
        description: template.description,
        source: "system" as const,
        width: template.width ?? null,
        height: template.height ?? null,
        fieldLabels: template.fields.map((field) => field.label),
        elementCount: null,
      })),
      ...controller.userTemplates.map((template) => ({
        id: template.id,
        name: template.name,
        description: template.description,
        source: "user-template" as const,
        width: template.width,
        height: template.height,
        fieldLabels: template.fields.map((field) => field.label),
        elementCount: template.document?.elements.length ?? null,
      })),
    ],
    [controller.templates, controller.userTemplates]
  )

  const recentTemplateItems = React.useMemo(
    () =>
      controller.recentActivity.templates
        .filter((recent) => templateItems.some((template) => template.id === recent.id))
        .map((recent) => ({
          id: recent.id,
          name: recent.name,
          description: recent.description,
          usedAt: recent.usedAt,
        })),
    [controller.recentActivity.templates, templateItems]
  )

  const materialSearchItems = React.useMemo(
    () =>
      materials.map((material) => ({
        id: material.id,
        fullName: material.fullName,
        description: material.description,
        packageName: material.packageName ?? "",
        matrixCode: material.matrixCode ?? "",
        currentQuantity: material.currentQuantity,
        archived: Boolean(material.archivedAt),
      })),
    [materials]
  )

  const results = React.useMemo<PaletteResult[]>(() => {
    if (mode === "ai") {
      return []
    }
    const trimmed = text.trim()
    if (trimmed.length === 0) {
      const emptyResults: PaletteResult[] = [
        {
          kind: "ai-entry",
          id: "ai-entry",
          group: "AI",
          title: "问助手",
          description: "进入 AI 模式，输入问题或添加附件后再发送；空查询不会创建对话。",
        },
      ]
      for (const recent of recentTemplateItems) {
        emptyResults.push({
          kind: "recent-template",
          id: `recent:${recent.id}`,
          group: "最近模板",
          recentId: recent.id,
          title: recent.name,
          description: recent.description || "最近使用过的模板。",
          usedAt: recent.usedAt,
        })
      }
      for (const id of [
        "device-refresh",
        "device-probe",
        "print-current",
        "template-import",
        "new-material",
      ]) {
        const action = ACTION_BY_ID.get(id)
        if (!action) {
          continue
        }
        if (id === "print-current" && !printAvailability.visible) {
          continue
        }
        emptyResults.push({
          kind: "action",
          id: action.id,
          group: "建议",
          title: action.title,
          description: action.description,
          action,
        })
      }
      for (const page of PALETTE_PAGES) {
        emptyResults.push({
          kind: "page",
          id: page.id,
          group: "页面",
          title: page.title,
          description: page.description,
          route: page.route,
        })
      }
      return emptyResults
    }

    const nextResults: PaletteResult[] = []
    const askAction = ACTION_BY_ID.get("ask-assistant")
    if (askAction) {
      nextResults.push({
        kind: "action",
        id: "ai-ask",
        group: "AI",
        title: `向助手提问：${trimmed}`,
        description: "直接提交给助手新对话；可在 AI 模式继续编辑与添加附件。",
        action: askAction,
        dynamicAi: true,
      })
    }
    const searched = searchPaletteItems({
      query: trimmed,
      actions: SEARCHABLE_ACTIONS,
      templates: templateItems,
      materials: materialSearchItems,
      recentTemplates: recentTemplateItems,
    })
    for (const item of searched) {
      if (item.kind === "action") {
        if (item.action.id === "print-current" && !printAvailability.visible) {
          continue
        }
        nextResults.push({
          kind: "action",
          id: item.action.id,
          group: item.action.group,
          title: item.action.title,
          description: item.action.description,
          action: item.action,
        })
      } else if (item.kind === "page") {
        nextResults.push({
          kind: "page",
          id: item.id,
          group: "页面",
          title: item.page.title,
          description: item.page.description,
          route: item.page.route,
        })
      } else if (item.kind === "template") {
        nextResults.push({
          kind: "template",
          id: item.id,
          group: "模板",
          template: item.template,
        })
      } else if (item.kind === "material") {
        const material = materials.find((entry) => entry.id === item.material.id)
        if (material) {
          nextResults.push({
            kind: "material",
            id: item.id,
            group: "物料",
            material,
          })
        }
      } else {
        nextResults.push({
          kind: "recent-template",
          id: item.id,
          group: "最近模板",
          recentId: item.recent.id,
          title: item.recent.name,
          description: item.recent.description || "最近使用过的模板。",
          usedAt: item.recent.usedAt,
        })
      }
    }
    return nextResults
  }, [
    materialSearchItems,
    materials,
    mode,
    printAvailability.visible,
    recentTemplateItems,
    templateItems,
    text,
  ])

  React.useEffect(() => {
    setSelectedIndex((current) => Math.min(current, Math.max(0, results.length - 1)))
  }, [results.length])

  const selectedResult = results[Math.min(selectedIndex, Math.max(0, results.length - 1))] ?? null
  const selectedResultId = selectedResult?.id ?? null

  React.useEffect(() => {
    if (!selectedResultId) {
      return
    }
    const target = document.getElementById(`palette-result-${selectedResultId}`)
    scrollTargetIntoView(target)
  }, [selectedResultId])

  const closeAndNavigate = React.useCallback(
    (target: string) => {
      if ((printConfirmOpen && printState.phase === "running") || printInFlightRef.current) {
        return
      }
      onOpenChange(false)
      onNavigate(target)
    },
    [onNavigate, onOpenChange, printConfirmOpen, printState.phase]
  )

  const changeText = React.useCallback((next: string) => {
    setText(next)
    setSelectedIndex(0)
    setLaunchRequestId(null)
    setLaunchError(null)
  }, [])

  const changeAttachments = React.useCallback((next: readonly AssistantAttachment[]) => {
    attachmentsRef.current = next
    setAttachments([...next])
    setLaunchRequestId(null)
    setLaunchError(null)
  }, [])

  const handoffTemplatePackage = React.useCallback(
    (route: TemplatePackageFileRoute) => {
      setPaletteHandoff({
        requestId: createPaletteRequestId(),
        capabilityId: "template.import_package",
        target: "template-import",
        payload: {
          kind: "template-package",
          fileName: route.fileName,
          templatePackage: route.templatePackage,
        },
      })
      closeAndNavigate("/templates")
    },
    [closeAndNavigate]
  )

  const importTemplatePackageFile = React.useCallback(
    (file: File) => {
      void (async () => {
        const session = paletteSessionRef.current
        setTemplateImportBusy(true)
        setTemplateImportError(null)
        try {
          const outcome = await routeFile(file)
          if (!openRef.current || session !== paletteSessionRef.current) {
            return
          }
          if (outcome.kind === "template-package") {
            handoffTemplatePackage(outcome)
            return
          }
          setTemplateImportError(
            outcome.kind === "error" ? outcome.message : "请选择有效的 JSON 模板包。"
          )
        } catch (error) {
          if (openRef.current && session === paletteSessionRef.current) {
            setTemplateImportError(`模板包校验失败：${errorMessage(error)}`)
          }
        } finally {
          if (session === paletteSessionRef.current) {
            setTemplateImportBusy(false)
          }
        }
      })()
    },
    [handoffTemplatePackage]
  )

  const addFiles = React.useCallback(
    (incoming: FileList | readonly File[]) => {
      const files = Array.from(incoming)
      if (files.length === 0 || launchingRef.current) {
        return Promise.resolve()
      }
      const session = paletteSessionRef.current
      pendingIntakeRef.current += 1
      setAttachmentBusy(true)
      const task = intakeQueue.current.then(async () => {
        try {
          const result = await intakeFiles(files, attachmentsRef.current)
          if (!openRef.current || session !== paletteSessionRef.current) {
            return
          }
          if (result.accepted.length > 0) {
            changeAttachments([...attachmentsRef.current, ...result.accepted])
          }
          const failures = [...result.failures]
          if (result.handoffs.length > 1) {
            for (const handoff of result.handoffs) {
              failures.push({
                fileName: handoff.fileName,
                message: "一次只能处理一个文件路由交接；请分批添加。",
              })
            }
          } else {
            const firstHandoff = result.handoffs[0]
            if (firstHandoff?.kind === "template-package") {
              handoffTemplatePackage(firstHandoff)
            } else if (firstHandoff) {
              closeAndNavigate(firstHandoff.target)
            }
          }
          if (failures.length > 0) {
            setAttachmentFailures(failures)
          }
        } catch (error) {
          if (openRef.current && session === paletteSessionRef.current) {
            setAttachmentFailures([{ fileName: "附件", message: errorMessage(error) }])
          }
        } finally {
          if (session === paletteSessionRef.current) {
            pendingIntakeRef.current = Math.max(0, pendingIntakeRef.current - 1)
            if (pendingIntakeRef.current === 0) {
              setAttachmentBusy(false)
            }
          }
        }
      })
      intakeQueue.current = task.catch(() => {})
      return task
    },
    [changeAttachments, closeAndNavigate, handoffTemplatePackage]
  )

  const handlePaste = React.useCallback(
    (event: React.ClipboardEvent<HTMLElement>) => {
      if (modeRef.current !== "ai") {
        return
      }
      const files = pastedFilesFromClipboard(event.clipboardData)
      if (files.length === 0) {
        return
      }
      event.preventDefault()
      void addFiles(files)
    },
    [addFiles]
  )

  const handleDragEnter = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes("Files")) {
      return
    }
    event.preventDefault()
    if (modeRef.current !== "ai") {
      return
    }
    dragDepthRef.current += 1
    setDraggingFiles(true)
  }, [])

  const handleDragOver = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes("Files")) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = modeRef.current === "ai" ? "copy" : "none"
  }, [])

  const handleDragLeave = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes("Files")) {
      return
    }
    if (modeRef.current !== "ai") {
      return
    }
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setDraggingFiles(false)
    }
  }, [])

  const handleDrop = React.useCallback(
    (event: React.DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.types.includes("Files")) {
        return
      }
      event.preventDefault()
      dragDepthRef.current = 0
      setDraggingFiles(false)
      if (modeRef.current !== "ai") {
        return
      }
      void addFiles(event.dataTransfer.files)
    },
    [addFiles]
  )

  const runDeviceRefresh = React.useCallback(async () => {
    setRunBusy("refresh")
    setRunFeedback({ tone: "info", message: "正在刷新打印机列表…" })
    try {
      const setup = await controller.refreshSetup()
      setRunFeedback({
        tone: "ok",
        message:
          controller.context.mode === "demo"
            ? `模拟刷新完成：${setup.printers.length} 台打印机（未访问真实硬件）。`
            : `已刷新：${setup.printers.length} 台打印机。`,
      })
    } catch (error) {
      setRunFeedback({ tone: "error", message: `刷新失败：${errorMessage(error)}` })
    } finally {
      setRunBusy(null)
    }
  }, [controller])

  const runDeviceProbe = React.useCallback(async () => {
    if (!controller.selectedPrinter) {
      setRunFeedback({
        tone: "error",
        message:
          controller.context.surface === "browser-static"
            ? "当前运行面没有可探测的 service-api 打印机；请打开设备抽屉查看浏览器直连设备。"
            : "先选择一个 service-api 打印机。",
      })
      return
    }
    setRunBusy("probe")
    setRunFeedback({ tone: "info", message: "正在探测当前设备…" })
    try {
      const result = await controller.probeSelectedPrinter()
      if (result?.ok) {
        setRunFeedback({
          tone: "ok",
          message:
            controller.context.mode === "demo"
              ? `模拟探测完成：${result.stage} · ${result.message}`
              : `探测完成：${result.stage} · ${result.message}`,
        })
      } else {
        setRunFeedback({
          tone: "error",
          message:
            result?.message ?? controller.getLastOperationError() ?? "探测失败，请查看设备抽屉。",
        })
      }
    } catch (error) {
      setRunFeedback({ tone: "error", message: `探测失败：${errorMessage(error)}` })
    } finally {
      setRunBusy(null)
    }
  }, [controller])

  const launchAssistant = React.useCallback(
    async (content: string, pendingAttachments: readonly AssistantAttachment[]) => {
      const trimmed = content.trim()
      if (trimmed.length === 0 && pendingAttachments.length === 0) {
        return
      }
      if (!client) {
        setLaunchError("浏览器本地助手不可用，无法启动对话。")
        return
      }
      if (providerState.loading) {
        setLaunchError("正在读取 AI 服务状态，请稍候后重试。")
        return
      }
      if (providerState.error) {
        setLaunchError(`无法读取 AI 服务状态：${providerState.error}`)
        return
      }
      if (!providerState.status?.configured) {
        setLaunchError("尚未配置 AI 服务；请先在 /system 配置 provider。")
        return
      }
      if (launching || attachmentBusy || pendingIntakeRef.current > 0) {
        return
      }
      const requestId = launchRequestId ?? createPaletteRequestId()
      setLaunchRequestId(requestId)
      setLaunching(true)
      launchingRef.current = true
      setLaunchError(null)
      try {
        const result = await client.launchConversation({
          requestId,
          context: {
            route: routeContext.route,
            templateId: routeContext.templateId,
            includeDraft: false,
          },
          content: trimmed,
          attachments: pendingAttachments,
          mode: "chat",
        })
        setText("")
        attachmentsRef.current = []
        setAttachments([])
        setAttachmentFailures([])
        setLaunchRequestId(null)
        setMode("commands")
        requestAssistantConversationOpen(result.conversation)
        requestAssistantPanelOpen()
        onOpenChange(false)
      } catch (error) {
        setLaunchError(errorMessage(error))
      } finally {
        launchingRef.current = false
        setLaunching(false)
      }
    },
    [
      attachmentBusy,
      client,
      launchRequestId,
      launching,
      onOpenChange,
      providerState.status,
      providerState.error,
      providerState.loading,
      routeContext,
    ]
  )

  const executeContextHandoff = React.useCallback(
    (action: PaletteActionDefinition, id: string, source?: "system" | "user-template") => {
      const target = (action.target ?? "")
        .replace("{id}", encodeURIComponent(id))
        .replace("{source}", source === "system" ? "preset-template" : "user-template")
      if (target.length === 0) {
        return
      }
      closeAndNavigate(target)
    },
    [closeAndNavigate]
  )

  const executeAction = React.useCallback(
    (action: PaletteActionDefinition, dynamicAi = false) => {
      if ((printConfirmOpen && printState.phase === "running") || printInFlightRef.current) {
        return
      }
      const availability = getRuntimeAvailability(action.capabilityId, controller.context.surface)
      if (availability === "unavailable") {
        setRunFeedback({ tone: "error", message: "当前运行面不支持该能力。" })
        return
      }
      switch (action.id) {
        case "print-current":
          if (!printAvailability.enabled) {
            setRunFeedback({
              tone: "error",
              message: printAvailability.reason ?? "当前无法打印。",
            })
            return
          }
          setPrintState({ phase: "idle", message: "", simulated: false })
          setPrintConfirmOpen(true)
          return
        case "template-import":
          if (templateImportBusy) {
            return
          }
          templateImportInputRef.current?.click()
          return
        case "device-refresh":
          if (runBusy !== null) {
            return
          }
          void runDeviceRefresh()
          return
        case "device-probe":
          if (runBusy !== null) {
            return
          }
          void runDeviceProbe()
          return
        case "device-drawer":
          onOpenChange(false)
          onOpenDeviceDrawer()
          return
        case "open-assistant":
          onOpenChange(false)
          onOpenAssistant()
          return
        case "ask-assistant":
          if (mode === "ai") {
            void launchAssistant(text, attachments)
            return
          }
          if (dynamicAi || text.trim().length > 0) {
            void launchAssistant(text, attachments)
            return
          }
          setMode("ai")
          pendingFocusRef.current = "ai"
          return
        default:
          if (action.kind === "navigate" || action.kind === "handoff") {
            if (action.target) {
              closeAndNavigate(action.target)
            }
            return
          }
          if (action.kind === "launchAI") {
            void launchAssistant(text, attachments)
          }
      }
    },
    [
      attachments,
      closeAndNavigate,
      controller.context.surface,
      launchAssistant,
      mode,
      onOpenChange,
      onOpenAssistant,
      onOpenDeviceDrawer,
      printAvailability.enabled,
      printAvailability.reason,
      printConfirmOpen,
      printState.phase,
      runBusy,
      runDeviceProbe,
      runDeviceRefresh,
      templateImportBusy,
      text,
    ]
  )

  const executeResult = React.useCallback(
    (result: PaletteResult) => {
      if ((printConfirmOpen && printState.phase === "running") || printInFlightRef.current) {
        return
      }
      switch (result.kind) {
        case "ai-entry":
          setMode("ai")
          pendingFocusRef.current = "ai"
          return
        case "action":
          executeAction(result.action, result.dynamicAi)
          return
        case "page":
          closeAndNavigate(result.route)
          return
        case "template":
          closeAndNavigate(`/templates?templateId=${encodeURIComponent(result.template.id)}`)
          return
        case "material":
          closeAndNavigate(`/inventory/${encodeURIComponent(result.material.id)}`)
          return
        case "recent-template":
          closeAndNavigate(`/templates?templateId=${encodeURIComponent(result.recentId)}`)
          return
      }
    },
    [closeAndNavigate, executeAction, printConfirmOpen, printState.phase]
  )

  const switchMode = React.useCallback(
    (next: PaletteMode) => {
      if ((printConfirmOpen && printState.phase === "running") || printInFlightRef.current) {
        return
      }
      if (next === mode) {
        focusTarget(next === "ai" ? textareaRef.current : inputRef.current)
        return
      }
      setMode(next)
      setSelectedIndex(0)
      pendingFocusRef.current = next
    },
    [mode, printConfirmOpen, printState.phase]
  )

  const handleCommandKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) {
        return
      }
      if ((printConfirmOpen && printState.phase === "running") || printInFlightRef.current) {
        event.preventDefault()
        return
      }
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault()
        switchMode(mode === "commands" ? "ai" : "commands")
        return
      }
      if (event.key === "ArrowDown") {
        event.preventDefault()
        setSelectedIndex((current) => (results.length === 0 ? 0 : (current + 1) % results.length))
        return
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        setSelectedIndex((current) =>
          results.length === 0 ? 0 : (current - 1 + results.length) % results.length
        )
        return
      }
      if (event.key === "Enter") {
        event.preventDefault()
        if (selectedResult) {
          executeResult(selectedResult)
        }
      }
    },
    [
      executeResult,
      mode,
      printConfirmOpen,
      printState.phase,
      results.length,
      selectedResult,
      switchMode,
    ]
  )

  const handleAiKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing) {
        return
      }
      if ((printConfirmOpen && printState.phase === "running") || printInFlightRef.current) {
        event.preventDefault()
        return
      }
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault()
        switchMode("commands")
        return
      }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        void launchAssistant(text, attachments)
      }
    },
    [attachments, launchAssistant, printConfirmOpen, printState.phase, switchMode, text]
  )

  const confirmPrint = React.useCallback(async () => {
    if (printState.phase === "running" || printInFlightRef.current) {
      return
    }
    printInFlightRef.current = true
    setPrintState({ phase: "running", message: "正在提交打印…", simulated: false })
    try {
      const outcome = await controller.printCurrentPreview()
      if (outcome.ok) {
        setPrintState({
          phase: "success",
          message: outcome.simulated
            ? outcome.message
            : `${outcome.message} 目标：${printAvailability.deviceName ?? "当前设备"}`,
          simulated: outcome.simulated,
        })
      } else {
        setPrintState({
          phase: "error",
          message: outcome.message,
          simulated: false,
        })
      }
    } catch (error) {
      setPrintState({
        phase: "error",
        message: errorMessage(error),
        simulated: false,
      })
    } finally {
      printInFlightRef.current = false
    }
  }, [controller, printAvailability.deviceName, printState.phase])

  const handleEscapeButton = React.useCallback(() => {
    if (printInFlightRef.current) {
      return
    }
    if (printConfirmOpen) {
      if (printState.phase === "running") {
        return
      }
      setPrintConfirmOpen(false)
      setPrintState({ phase: "idle", message: "", simulated: false })
      pendingFocusRef.current = mode
      return
    }
    onOpenChange(false)
  }, [mode, onOpenChange, printConfirmOpen, printState.phase])

  const handleDialogOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (
        !nextOpen &&
        ((printConfirmOpen && printState.phase === "running") || printInFlightRef.current)
      ) {
        return
      }
      onOpenChange(nextOpen)
    },
    [onOpenChange, printConfirmOpen, printState.phase]
  )

  const providerLabel = React.useMemo(() => {
    if (providerState.loading) {
      return "正在读取 provider 状态…"
    }
    if (providerState.error) {
      return `读取失败：${providerState.error}`
    }
    if (!providerState.status) {
      return "未读取"
    }
    if (controller.context.mode === "demo") {
      return providerState.status.configured
        ? "已配置 · BYOK（demo 为 Mock）"
        : "未配置 · demo 不会触网"
    }
    if (!providerState.status.configured) {
      return "未配置"
    }
    const model = providerState.status.model ?? "已配置模型"
    const host = providerState.status.providerHost ?? "已配置 provider"
    return `已配置 · ${model} · ${host}`
  }, [controller.context.mode, providerState])

  const canLaunch = Boolean(
    client &&
      providerState.status?.configured &&
      !providerState.loading &&
      !providerState.error &&
      !launching &&
      !attachmentBusy &&
      (text.trim().length > 0 || attachments.length > 0)
  )
  const printRunning = printConfirmOpen && printState.phase === "running"

  const selectedTemplate = React.useMemo(() => {
    if (!selectedResult) {
      return null
    }
    if (selectedResult.kind === "template") {
      return templateItems.find((template) => template.id === selectedResult.template.id) ?? null
    }
    if (selectedResult.kind === "recent-template") {
      return templateItems.find((template) => template.id === selectedResult.recentId) ?? null
    }
    return null
  }, [selectedResult, templateItems])

  const selectedTemplateSource =
    selectedResult?.kind === "template" ? selectedResult.template.source : selectedTemplate?.source
  const templatePreviewSvg = React.useMemo(() => {
    if (!selectedTemplate) {
      return null
    }
    if (selectedTemplate.source === "user-template") {
      const userTemplate = controller.userTemplates.find(
        (entry) => entry.id === selectedTemplate.id
      )
      return buildUserTemplatePreviewSvg(userTemplate?.document ?? null)
    }
    const systemTemplate = controller.templates.find((entry) => entry.id === selectedTemplate.id)
    return systemTemplate ? buildTemplatePreviewSvg(systemTemplate) : null
  }, [controller.templates, controller.userTemplates, selectedTemplate])

  const contextualHandoffs = React.useMemo(() => {
    if (selectedResult?.kind === "template") {
      return PALETTE_CONTEXT_HANDOFFS.filter((action) => {
        if (action.context === "template") {
          return true
        }
        return (
          action.context === "user-template" && selectedResult.template.source === "user-template"
        )
      })
    }
    if (selectedResult?.kind === "recent-template") {
      const template = templateItems.find((entry) => entry.id === selectedResult.recentId)
      return PALETTE_CONTEXT_HANDOFFS.filter((action) => {
        if (action.context === "template") {
          return true
        }
        return action.context === "user-template" && template?.source === "user-template"
      })
    }
    if (selectedResult?.kind === "material") {
      return PALETTE_CONTEXT_HANDOFFS.filter(
        (action) => action.context === "material" && action.id !== "material-edit"
      )
    }
    return []
  }, [selectedResult, templateItems])

  const contextLabel = React.useMemo(() => {
    const parts = [routeContext.route === "/" ? "工作台" : routeContext.route]
    if (routeContext.templateName) {
      parts.push(routeContext.templateName)
    } else if (routeContext.templateId) {
      parts.push(routeContext.templateId)
    }
    if (routeContext.elementCount !== null) {
      parts.push(`${routeContext.elementCount} 个元素`)
    }
    if (routeContext.inventoryScope) {
      parts.push(`库存 ${routeContext.inventoryScope}`)
    }
    return parts.join(" · ")
  }, [routeContext])

  const renderDetail = () => {
    if (!selectedResult) {
      return (
        <div className="grid gap-2 text-sm text-muted-foreground">
          <p>没有可显示的结果。</p>
        </div>
      )
    }
    if (selectedResult.kind === "ai-entry") {
      return (
        <div className="grid gap-4">
          <div className="grid gap-1">
            <strong className="text-base font-semibold">{selectedResult.title}</strong>
            <p className="text-sm leading-6 text-muted-foreground">{selectedResult.description}</p>
          </div>
          <Button type="button" onClick={() => executeResult(selectedResult)}>
            <Sparkles className="size-4" />
            <span>进入 AI 模式</span>
          </Button>
        </div>
      )
    }
    if (selectedResult.kind === "page") {
      return (
        <div className="grid gap-4">
          <div className="grid gap-1">
            <strong className="text-base font-semibold">{selectedResult.title}</strong>
            <p className="text-sm leading-6 text-muted-foreground">{selectedResult.description}</p>
            <code className="w-fit rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {selectedResult.route}
            </code>
          </div>
          <Button type="button" onClick={() => executeResult(selectedResult)}>
            <ArrowRight className="size-4" />
            <span>打开页面</span>
          </Button>
        </div>
      )
    }
    if (selectedResult.kind === "material") {
      const material = selectedResult.material
      return (
        <div className="grid gap-4">
          <div className="grid gap-1">
            <strong className="text-base font-semibold">{material.fullName}</strong>
            <p className="text-sm leading-6 text-muted-foreground">
              {material.description || "未填写描述"}
            </p>
            <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
              <Badge variant="outline">库存 {material.currentQuantity}</Badge>
              {material.packageName ? (
                <Badge variant="outline">{material.packageName}</Badge>
              ) : null}
              {material.matrixCode ? <Badge variant="outline">{material.matrixCode}</Badge> : null}
              <Badge variant="outline">{material.archivedAt ? "已归档" : "活跃"}</Badge>
            </div>
          </div>
          <Button type="button" onClick={() => executeResult(selectedResult)}>
            <Boxes className="size-4" />
            <span>打开物料详情</span>
          </Button>
          {contextualHandoffs.length > 0 ? (
            <div className="grid gap-1.5 border-t border-border/70 pt-3">
              <span className="text-xs font-medium text-muted-foreground">详情上下文 handoff</span>
              {contextualHandoffs.map((action) => (
                <Button
                  key={action.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  className="justify-start"
                  onClick={() => executeContextHandoff(action, material.id)}
                >
                  <ArrowRight className="size-3.5" />
                  <span>{action.title}</span>
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      )
    }
    if (selectedResult.kind === "template" || selectedResult.kind === "recent-template") {
      const template = selectedTemplate
      const source = selectedTemplateSource ?? "system"
      const id =
        selectedResult.kind === "template" ? selectedResult.template.id : selectedResult.recentId
      return (
        <div className="grid gap-4">
          <div className="grid gap-1">
            <strong className="text-base font-semibold">{template?.name ?? "模板"}</strong>
            <p className="text-sm leading-6 text-muted-foreground">
              {template?.description || "未填写描述"}
            </p>
            <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
              <Badge variant="outline">
                {source === "user-template" ? "用户模板" : "系统模板"}
              </Badge>
              {template?.width && template.height ? (
                <Badge variant="outline">
                  {template.width} × {template.height} mm
                </Badge>
              ) : null}
              {template?.elementCount !== null && template?.elementCount !== undefined ? (
                <Badge variant="outline">{template.elementCount} 个元素</Badge>
              ) : null}
            </div>
          </div>
          {templatePreviewSvg ? (
            <div className="flex max-h-36 items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-muted/20 p-2">
              <img
                src={toDataUrl(templatePreviewSvg)}
                alt={`${template?.name ?? "模板"}预览`}
                className="max-h-32 max-w-full object-contain"
              />
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
              当前模板没有可生成的预览。
            </div>
          )}
          {template ? (
            <div className="grid gap-1 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">字段</span>
              <span className="break-words">
                {template.fieldLabels.length > 0 ? template.fieldLabels.join("、") : "无字段"}
              </span>
            </div>
          ) : null}
          <Button
            type="button"
            onClick={() => closeAndNavigate(`/templates?templateId=${encodeURIComponent(id)}`)}
          >
            <LayoutTemplate className="size-4" />
            <span>打开模板</span>
          </Button>
          {contextualHandoffs.length > 0 ? (
            <div className="grid gap-1.5 border-t border-border/70 pt-3">
              <span className="text-xs font-medium text-muted-foreground">详情上下文 handoff</span>
              {contextualHandoffs.map((action) => (
                <Button
                  key={action.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  className="justify-start"
                  onClick={() => executeContextHandoff(action, id, source)}
                >
                  <ArrowRight className="size-3.5" />
                  <span>{action.title}</span>
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      )
    }
    const action = selectedResult.action
    const runtimeAvailability = getRuntimeAvailability(
      action.capabilityId,
      controller.context.surface
    )
    const capabilityMode = action.mode
    const isPrint = action.id === "print-current"
    const isTemplateImport = action.id === "template-import"
    const isAsk = action.id === "ask-assistant" || action.kind === "launchAI"
    const unavailable = runtimeAvailability === "unavailable"
    return (
      <div className="grid gap-4">
        <div className="grid gap-1">
          <strong className="text-base font-semibold">{selectedResult.title}</strong>
          <p className="text-sm leading-6 text-muted-foreground">{selectedResult.description}</p>
          <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
            <Badge variant="outline">{action.capabilityId}</Badge>
            <Badge variant="outline">{modeLabelFor(capabilityMode)}</Badge>
            <Badge variant="outline">
              {runtimeAvailabilityLabel(runtimeAvailability ?? "unavailable")}
            </Badge>
            {action.effect === "destructive" ? <Badge variant="outline">破坏性</Badge> : null}
          </div>
        </div>
        {isPrint ? (
          <div className="grid gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs">
            <span className="font-medium text-foreground">打印确认摘要</span>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">预览</dt>
              <dd className="break-words text-foreground">
                {controller.preview
                  ? `${controller.preview.artifact.name} · ${controller.preview.artifact.width} × ${controller.preview.artifact.height}`
                  : "无预览"}
              </dd>
              <dt className="text-muted-foreground">设备</dt>
              <dd className="break-words text-foreground">
                {printAvailability.deviceName ?? "未选择"}
              </dd>
              <dt className="text-muted-foreground">打印路径</dt>
              <dd className="break-words text-foreground">
                {printAvailability.pathLabel || "不可用"}
              </dd>
              <dt className="text-muted-foreground">目标</dt>
              <dd className="break-words text-foreground">
                {controller.context.mode === "demo"
                  ? "演示模拟（不访问真实硬件）"
                  : "当前活动打印路径"}
              </dd>
            </dl>
            {!printAvailability.enabled ? (
              <p className="text-destructive">{printAvailability.reason}</p>
            ) : null}
          </div>
        ) : null}
        {isTemplateImport ? (
          <div className="grid gap-2 text-xs text-muted-foreground">
            <p>选择 JSON 模板包后先校验，再由模板表面展示导入预览并确认保存。</p>
            {templateImportError ? (
              <p className="text-destructive" role="alert">
                {templateImportError}
              </p>
            ) : null}
          </div>
        ) : null}
        {isAsk ? (
          <div className="grid gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs">
            <span className="font-medium text-foreground">上下文快照</span>
            <p className="break-words text-muted-foreground">{contextLabel}</p>
            {providerState.loading ? (
              <p className="text-muted-foreground">正在读取 provider 状态…</p>
            ) : null}
            <p className="break-words text-muted-foreground">
              附件：<span className="text-foreground">{formatAttachmentSummary(attachments)}</span>
            </p>
            <p className="text-muted-foreground">
              发送内容：prompt、路由摘要与显式附件；不发送完整草稿、库存明细、密钥或历史会话。
            </p>
          </div>
        ) : null}
        {isAsk && launchError ? (
          <div
            className="grid gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
            role="alert"
          >
            <p>启动失败：{launchError}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-fit"
              disabled={!canLaunch}
              onClick={() => void launchAssistant(text, attachments)}
            >
              重试
            </Button>
          </div>
        ) : null}
        {unavailable ? <p className="text-sm text-destructive">当前运行面不支持该能力。</p> : null}
        {runFeedback ? (
          <p
            className={
              runFeedback.tone === "error"
                ? "text-sm text-destructive"
                : "text-sm text-muted-foreground"
            }
            role={runFeedback.tone === "error" ? "alert" : "status"}
          >
            {runFeedback.message}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={
              unavailable ||
              (isPrint && !printAvailability.enabled) ||
              (isAsk &&
                !canLaunch &&
                !(mode === "commands" && text.trim().length === 0 && !selectedResult.dynamicAi)) ||
              (isTemplateImport && templateImportBusy) ||
              ((action.id === "device-refresh" || action.id === "device-probe") && runBusy !== null)
            }
            onClick={() => executeAction(action, selectedResult.dynamicAi)}
          >
            {isPrint ? <Printer className="size-4" /> : null}
            {isTemplateImport ? <Upload className="size-4" /> : null}
            {isAsk ? <Sparkles className="size-4" /> : null}
            {action.id === "device-refresh" ? <RefreshCcw className="size-4" /> : null}
            {action.id === "device-probe" ? <ScanSearch className="size-4" /> : null}
            {!isPrint &&
            !isTemplateImport &&
            !isAsk &&
            action.id !== "device-refresh" &&
            action.id !== "device-probe" ? (
              <ArrowRight className="size-4" />
            ) : null}
            <span>
              {isPrint
                ? "打印当前预览…"
                : isTemplateImport
                  ? templateImportBusy
                    ? "校验中…"
                    : "选择 JSON 模板包"
                  : isAsk
                    ? launching
                      ? "提交中…"
                      : mode === "ai"
                        ? "发送并打开助手"
                        : selectedResult.dynamicAi
                          ? "向助手提问"
                          : "进入 AI 模式"
                    : action.id === "device-refresh"
                      ? "刷新打印机列表"
                      : action.id === "device-probe"
                        ? "探测当前设备"
                        : action.kind === "handoff"
                          ? "打开"
                          : "执行"}
            </span>
          </Button>
          {isPrint && !printAvailability.enabled ? (
            <>
              {printAvailability.canonicalEntry === "device-drawer" ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    onOpenChange(false)
                    onOpenDeviceDrawer()
                  }}
                >
                  打开设备抽屉
                </Button>
              ) : null}
              {printAvailability.canonicalEntry === "system-settings" ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => closeAndNavigate("/system?panel=settings")}
                >
                  前往 /system?panel=settings
                </Button>
              ) : null}
            </>
          ) : null}
          {isAsk && (providerState.error || providerState.status?.configured === false) ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => closeAndNavigate("/system?panel=assistant")}
            >
              前往 /system 配置
            </Button>
          ) : null}
        </div>
      </div>
    )
  }

  const renderAiDetail = () => {
    return (
      <div className="grid gap-4">
        <div className="grid gap-1">
          <strong className="text-base font-semibold">AI 发起</strong>
          <p className="text-sm leading-6 text-muted-foreground">
            命令面板只负责启动：创建新对话并提交一轮；后续流式生成、工具与审批由助手表面负责。
          </p>
        </div>
        <div className="grid gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
            <dt className="text-muted-foreground">打开位置</dt>
            <dd className="text-foreground">
              {currentPathname === "/assistant"
                ? "当前 /assistant 页面"
                : "右侧 Sheet（未打开则打开），/assistant 留在当前路由"}
            </dd>
            <dt className="text-muted-foreground">路由</dt>
            <dd className="break-all font-mono text-foreground">{routeContext.route}</dd>
            <dt className="text-muted-foreground">上下文快照</dt>
            <dd className="break-words text-foreground">{contextLabel}</dd>
            <dt className="text-muted-foreground">库存范围</dt>
            <dd className="break-words text-foreground">
              {routeContext.inventoryScope ?? "不适用"}
            </dd>
            <dt className="text-muted-foreground">Provider</dt>
            <dd className="break-words text-foreground">{providerLabel}</dd>
          </dl>
        </div>
        <div className="grid gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">本次发送了什么</span>
          <p className="break-words">
            用户消息：
            <span className="text-foreground">{text.trim() ? text.trim() : "（尚未输入）"}</span>
          </p>
          <p className="break-words">
            附件：
            <span className="text-foreground">{formatAttachmentSummary(attachments)}</span>
          </p>
          <p>
            不发送完整草稿、库存明细、订单内容、密钥与历史会话；附件只在浏览器本地解析，不会上传到
            Tuckmark 服务端。
          </p>
        </div>
        {providerState.error || providerState.status?.configured === false ? (
          <div className="grid gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
            <p>
              {providerState.error
                ? `无法读取 provider 状态：${providerState.error}`
                : "尚未配置 AI 服务；已有 prompt 与附件会保留。"}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-fit"
              onClick={() => closeAndNavigate("/system?panel=assistant")}
            >
              前往 /system 配置
            </Button>
          </div>
        ) : null}
        {launchError ? (
          <div
            className="grid gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
            role="alert"
          >
            <p>启动失败：{launchError}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-fit"
              disabled={!canLaunch}
              onClick={() => void launchAssistant(text, attachments)}
            >
              重试
            </Button>
          </div>
        ) : null}
        <Button
          type="button"
          disabled={!canLaunch}
          onClick={() => void launchAssistant(text, attachments)}
        >
          <Sparkles className="size-4" />
          <span>{launching ? "提交中…" : "发送并打开助手"}</span>
        </Button>
        <p className="text-[11px] leading-4 text-muted-foreground">
          提交时生成 requestId；重试会复用同一 conversation/turn，不会重复创建对话或消耗。
        </p>
      </div>
    )
  }

  const renderAiComposer = () => {
    return (
      <section
        aria-label="AI 附件投放区"
        className={
          draggingFiles
            ? "tm-palette-drop grid min-h-0 gap-3 rounded-xl border border-dashed border-primary/60 bg-primary/5 p-3"
            : "tm-palette-drop grid min-h-0 gap-3 rounded-xl border border-dashed border-transparent p-1"
        }
      >
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-background px-3 py-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={attachmentBusy || launching}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip className="size-3.5" />
            <span>{attachmentBusy ? "解析中…" : "添加文件"}</span>
          </Button>
          <span className="text-xs text-muted-foreground">
            拖放、粘贴或选择文件；最多 {ATTACHMENT_LIMITS.maxFiles} 个 · 每个 ≤{" "}
            {formatAttachmentSize(ATTACHMENT_LIMITS.maxFileBytes)}
          </span>
        </div>
        <p className="text-[11px] leading-4 text-muted-foreground">
          支持文本 / Markdown / JSON / 表格 / PDF / 图片（完整列表见 SPEC）· PDF 前{" "}
          {ATTACHMENT_LIMITS.maxPdfPages} 页 · 表格展开后{" "}
          {formatAttachmentSize(ATTACHMENT_LIMITS.maxSpreadsheetUncompressedBytes)} · 本地解析
        </p>
        {attachments.length > 0 ? (
          <ul className="grid gap-1.5">
            {attachments.map((attachment) => (
              <li
                key={attachment.id}
                className="flex max-w-full items-center gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5 text-xs"
              >
                <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{attachment.name}</span>
                <span className="shrink-0 text-muted-foreground">
                  {attachmentKindLabel(attachment.kind)} · {formatAttachmentSize(attachment.size)}
                  {attachment.truncated ? " · 已截断" : ""}
                </span>
                <button
                  type="button"
                  aria-label={`移除 ${attachment.name}`}
                  className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                  onClick={() =>
                    changeAttachments(attachments.filter((entry) => entry.id !== attachment.id))
                  }
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {attachmentFailures.length > 0 ? (
          <ul
            role="alert"
            aria-live="polite"
            className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            {attachmentFailures.map((failure, index) => (
              <li
                key={`${failure.fileName}-${failure.message}`}
                className="flex items-start justify-between gap-2"
              >
                <span className="min-w-0 break-words">
                  <strong className="font-medium">{failure.fileName}</strong>：{failure.message}
                </span>
                <button
                  type="button"
                  aria-label={`移除 ${failure.fileName} 的错误`}
                  className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                  onClick={() =>
                    setAttachmentFailures((current) =>
                      current.filter((_, entryIndex) => entryIndex !== index)
                    )
                  }
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="grid gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">试试这样问</span>
          <div className="flex flex-wrap gap-1.5">
            {SUGGESTED_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="rounded-full border border-border/70 bg-background px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => {
                  changeText(prompt)
                  pendingFocusRef.current = "ai"
                  focusTarget(textareaRef.current)
                }}
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>
        <p className="text-[11px] leading-4 text-muted-foreground">
          文件路由：有效 JSON 模板包交给模板表面确认导入；ZIP 数据归档交给
          /system?panel=data-storage；旧格式就地报错。
        </p>
      </section>
    )
  }

  const renderResults = () => {
    let previousGroup = ""
    return results.map((result, index) => {
      const showGroup = result.group !== previousGroup
      previousGroup = result.group
      const selected = index === selectedIndex
      const title =
        result.kind === "template"
          ? result.template.name
          : result.kind === "material"
            ? result.material.fullName
            : result.title
      const description =
        result.kind === "template"
          ? result.template.description
          : result.kind === "material"
            ? result.material.description
            : result.description
      return (
        <React.Fragment key={`${result.group}-${result.id}`}>
          {showGroup ? (
            <div className="px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {result.group}
            </div>
          ) : null}
          <button
            id={`palette-result-${result.id}`}
            type="button"
            role="option"
            aria-selected={selected}
            className={
              selected
                ? "flex w-full items-start gap-3 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-left"
                : "flex w-full items-start gap-3 rounded-xl border border-transparent px-3 py-2 text-left hover:bg-accent/60"
            }
            onMouseEnter={() => setSelectedIndex(index)}
            onClick={() => setSelectedIndex(index)}
            onDoubleClick={() => executeResult(result)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                setSelectedIndex(index)
                executeResult(result)
              }
            }}
          >
            <span className="mt-0.5 text-muted-foreground">
              <ResultIcon result={result} />
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-sm font-medium text-foreground">{title}</span>
              <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">
                {description}
              </span>
            </span>
            {selected ? <ArrowRight className="mt-1 size-3.5 shrink-0 text-primary" /> : null}
          </button>
        </React.Fragment>
      )
    })
  }

  const printConfirmView = printConfirmOpen ? (
    <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-5">
      <div className="grid gap-1">
        <strong className="text-base font-semibold">确认打印当前预览</strong>
        <p className="text-sm leading-6 text-muted-foreground">
          确认后只通过当前活动打印路径执行；不会自动打印或静默切换路径。
        </p>
      </div>
      <div className="grid gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-sm">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
          <dt className="text-muted-foreground">预览</dt>
          <dd className="break-words text-foreground">
            {controller.preview
              ? `${controller.preview.artifact.name} · ${controller.preview.artifact.width} × ${controller.preview.artifact.height}`
              : "无预览"}
          </dd>
          <dt className="text-muted-foreground">设备</dt>
          <dd className="break-words text-foreground">
            {printAvailability.deviceName ?? "未选择"}
          </dd>
          <dt className="text-muted-foreground">打印路径</dt>
          <dd className="break-words text-foreground">{printAvailability.pathLabel}</dd>
          <dt className="text-muted-foreground">目标</dt>
          <dd className="break-words text-foreground">
            {controller.context.mode === "demo"
              ? "演示模拟（不会发送到真实硬件）"
              : "当前活动打印路径"}
          </dd>
        </dl>
      </div>
      {printState.phase === "success" ? (
        <div
          className="flex items-start gap-2 rounded-lg border border-emerald-600/30 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300"
          role="status"
        >
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
          <span>
            {printState.message}
            {printState.simulated ? "（模拟）" : ""}
          </span>
        </div>
      ) : null}
      {printState.phase === "error" ? (
        <div
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <span>{printState.message}</span>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {printState.phase === "success" ? (
          <Button
            type="button"
            ref={printConfirmButtonRef}
            onClick={() => {
              setPrintConfirmOpen(false)
              onOpenChange(false)
            }}
          >
            完成
          </Button>
        ) : (
          <Button
            type="button"
            ref={printConfirmButtonRef}
            disabled={printState.phase === "running" || !printAvailability.enabled}
            onClick={() => void confirmPrint()}
          >
            <Printer className="size-4" />
            <span>
              {printState.phase === "running"
                ? "打印中…"
                : printState.phase === "error"
                  ? "重试打印"
                  : "确认打印"}
            </span>
          </Button>
        )}
        {printState.phase === "error" && printAvailability.canonicalEntry === "device-drawer" ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setPrintConfirmOpen(false)
              onOpenChange(false)
              onOpenDeviceDrawer()
            }}
          >
            打开设备抽屉
          </Button>
        ) : null}
        {printState.phase === "error" && printAvailability.canonicalEntry === "system-settings" ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setPrintConfirmOpen(false)
              closeAndNavigate("/system?panel=settings")
            }}
          >
            前往 /system?panel=settings
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={printState.phase === "running"}
          onClick={() => {
            setPrintConfirmOpen(false)
            setPrintState({ phase: "idle", message: "", simulated: false })
            pendingFocusRef.current = mode
          }}
        >
          取消
        </Button>
      </div>
    </div>
  ) : null

  const statusBar = (
    <div className="tm-palette__status flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/70 px-4 py-2 text-[11px] text-muted-foreground">
      <span>
        运行面：<strong className="font-medium text-foreground">{statusSummary.surface}</strong>
      </span>
      <span>
        打印路径：
        <strong className={statusToneClass(statusSummary.printPath.tone)}>
          {statusSummary.printPath.label}
        </strong>
        <span className="text-muted-foreground"> · {statusSummary.printPath.detail}</span>
      </span>
      <span>
        数据目录：
        <strong className={statusToneClass(statusSummary.dataDirectory.tone)}>
          {statusSummary.dataDirectory.label}
        </strong>
        <span className="text-muted-foreground"> · {statusSummary.dataDirectory.detail}</span>
      </span>
      {statusSummary.dataDirectory.tone === "error" ? (
        <button
          type="button"
          className="text-primary underline-offset-2 hover:underline"
          disabled={printRunning}
          onClick={() => closeAndNavigate("/system?panel=data-storage")}
        >
          打开系统页检查
        </button>
      ) : null}
    </div>
  )

  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-4 py-2 text-[11px] text-muted-foreground">
      <span>
        {mode === "commands"
          ? "↑↓ 选择 · Enter 执行 · Tab 切换模式 · Shift+Tab 焦点控件 · Esc 关闭"
          : "Enter 换行 · ⌘/Ctrl+Enter 发送 · Tab 返回命令 · Esc 关闭"}
      </span>
      <span>
        {materialsLoading
          ? "正在读取库存…"
          : materialsError
            ? `库存读取失败：${materialsError}`
            : materials.length > 0
              ? `可搜索 ${materials.length} 个物料`
              : "无物料数据"}
      </span>
    </div>
  )

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogContent
        className="tm-palette w-[min(880px,calc(100vw-2rem))] max-w-none gap-0 overflow-hidden rounded-[22px] border-border/80 p-0"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onInteractOutside={(event) => {
          if (printConfirmOpen && printState.phase === "running") {
            event.preventDefault()
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const target = modeRef.current === "ai" ? textareaRef.current : inputRef.current
          if (target) {
            pendingFocusRef.current = null
            focusTarget(target)
          } else {
            pendingFocusRef.current = modeRef.current
          }
        }}
        onEscapeKeyDown={(event) => {
          if (printConfirmOpen) {
            event.preventDefault()
            if (printState.phase !== "running") {
              setPrintConfirmOpen(false)
              setPrintState({ phase: "idle", message: "", simulated: false })
              pendingFocusRef.current = mode
            }
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const previous = previousFocusRef.current
          previousFocusRef.current = null
          if (previous?.isConnected) {
            focusTarget(previous)
          }
        }}
      >
        <DialogTitle className="sr-only">命令面板</DialogTitle>
        <DialogDescription className="sr-only">
          搜索页面、命令、模板与物料，执行只读或确认动作，或向助手发起新对话。
        </DialogDescription>
        <div className="tm-palette__header grid gap-0">
          <div className="flex items-center gap-3 px-4 pt-4">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              {mode === "commands" ? (
                <input
                  ref={inputRef}
                  type="text"
                  role="combobox"
                  aria-label="搜索页面、命令、模板或物料"
                  aria-expanded="true"
                  aria-controls="palette-results"
                  aria-activedescendant={
                    selectedResult ? `palette-result-${selectedResult.id}` : undefined
                  }
                  aria-autocomplete="list"
                  className="h-11 w-full bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground"
                  disabled={printRunning}
                  placeholder="搜索页面、命令、模板、物料，或输入问题…"
                  value={text}
                  onChange={(event) => changeText(event.currentTarget.value)}
                  onKeyDown={handleCommandKeyDown}
                  onPaste={handlePaste}
                />
              ) : (
                <textarea
                  ref={textareaRef}
                  aria-label="向助手提问"
                  className="min-h-16 w-full resize-none bg-transparent py-2 text-base leading-6 text-foreground outline-none placeholder:text-muted-foreground"
                  disabled={printRunning}
                  placeholder="描述标签用途、尺寸与字段，或附加文件后提问…"
                  rows={2}
                  value={text}
                  onChange={(event) => changeText(event.currentTarget.value)}
                  onKeyDown={handleAiKeyDown}
                  onPaste={handlePaste}
                />
              )}
            </div>
            <fieldset
              className="m-0 flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-muted/40 p-1"
              aria-label="面板模式"
            >
              {(["commands", "ai"] as const).map((nextMode) => (
                <button
                  key={nextMode}
                  type="button"
                  aria-pressed={mode === nextMode}
                  disabled={printRunning}
                  className={
                    mode === nextMode
                      ? "rounded-full bg-background px-3 py-1 text-xs font-medium text-foreground shadow-sm"
                      : "rounded-full px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                  }
                  onClick={() => switchMode(nextMode)}
                >
                  {MODE_LABEL[nextMode]}
                </button>
              ))}
            </fieldset>
            <button
              type="button"
              className="rounded-md border border-border/70 px-1.5 py-0.5 text-[10px] text-muted-foreground"
              disabled={printConfirmOpen && printState.phase === "running"}
              onClick={handleEscapeButton}
            >
              Esc
            </button>
          </div>
          {mode === "commands" && text.trim().length > 0 ? (
            <div className="px-4 pb-1 text-[11px] text-muted-foreground">
              搜索范围：页面、命令、模板、物料与最近模板；不搜索 artifact、打印历史或助手历史。
            </div>
          ) : null}
          {mode === "commands" && materialsError ? (
            <div className="flex items-center gap-2 px-4 pb-1 text-[11px] text-destructive">
              <AlertCircle className="size-3.5" />
              <span>库存读取失败：{materialsError}</span>
              <button
                type="button"
                className="text-primary underline-offset-2 hover:underline"
                onClick={() => void refreshMaterials()}
              >
                重试
              </button>
            </div>
          ) : null}
          {mode === "ai" && attachmentFailures.length > 0 ? null : null}
        </div>

        {printConfirmView ?? (
          <div className="tm-palette__body grid min-h-0 flex-1">
            {mode === "commands" ? (
              <>
                <div
                  id="palette-results"
                  role="listbox"
                  aria-label="命令面板结果"
                  className="tm-palette__results min-h-0 overflow-y-auto px-2 pb-3"
                >
                  {results.length === 0 ? (
                    <div className="grid gap-2 px-4 py-8 text-center text-sm text-muted-foreground">
                      <span>没有匹配结果。</span>
                      <span className="text-xs">
                        输入问题可直接向助手提问，或按 Tab 进入 AI 模式添加附件。
                      </span>
                    </div>
                  ) : (
                    renderResults()
                  )}
                </div>
                <aside
                  aria-label="选中项详情"
                  className="tm-palette__detail min-h-0 overflow-y-auto border-l border-border/70 p-4"
                >
                  {renderDetail()}
                </aside>
              </>
            ) : (
              <>
                <div className="tm-palette__results min-h-0 overflow-y-auto p-3">
                  {renderAiComposer()}
                </div>
                <aside
                  aria-label="AI 启动摘要"
                  className="tm-palette__detail min-h-0 overflow-y-auto border-l border-border/70 p-4"
                >
                  {renderAiDetail()}
                </aside>
              </>
            )}
          </div>
        )}

        {statusBar}
        {footer}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          className="hidden"
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? [])
            event.currentTarget.value = ""
            if (files.length > 0) {
              void addFiles(files)
            }
          }}
        />
        <input
          ref={templateImportInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ""
            if (file) {
              importTemplatePackageFile(file)
            }
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
