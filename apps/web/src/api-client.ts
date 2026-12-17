import type {
  DirectCanvasDefinition,
  PrinterProbeResult,
  SyncState,
} from "../../../packages/core/src/web.js"
import { emptySyncState } from "../../../packages/core/src/web.js"
import {
  listBrowserRuntimeTemplates,
  previewCanvasInBrowser,
  previewSafeTextInBrowser,
  previewTemplateInBrowser,
  readBrowserArtifact,
} from "./browser-runtime.js"
import { assertDemoWriteAllowed, getDemoRuntime, recordDemoMutation } from "./demo/demo-runtime.js"
import type { DemoDataMode, DemoNetworkMode } from "./demo/demo-types.js"
import { fallbackTemplates, seededPrinters } from "./demo-data.js"
import {
  logApiRequest,
  logPrintStage,
  readEchoedDiagnosticRequestId,
  withDiagnosticRequestId,
} from "./logging/helpers.js"
import { diagnostics } from "./logging/index.js"
import type {
  AppContext,
  ArtifactData,
  PreviewArtifact,
  PreviewResult,
  Printer,
  PrintResult,
  RenderOptions,
  SetupRefreshResult,
  Template,
} from "./types.js"

type JsonResponse = { error?: string }

type PreviewTemplateInput = {
  templateId: string
  input: Record<string, string>
  renderOptions: RenderOptions
}

type PreviewSafeTextInput = {
  text: string
  title: string
  renderOptions: RenderOptions
}

type PrintArtifactInput = {
  printerId: string
  printerName?: string
  artifactId: string
}

type PrintTemplateInput = {
  printerId: string
  printerName?: string
  templateId: string
  input: Record<string, string>
  renderOptions: RenderOptions
}

type PrintSafeTextInput = {
  printerId: string
  printerName?: string
  text: string
  title: string
  renderOptions: RenderOptions
}

type PreviewCanvasInput = {
  canvas: DirectCanvasDefinition
  renderOptions: RenderOptions
}

type PrintCanvasInput = {
  printerId: string
  printerName?: string
  canvas: DirectCanvasDefinition
  renderOptions: RenderOptions
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const traceId = diagnostics.createTraceId("api")
  const startedAt = Date.now()
  let status: number | null = null
  let ok = false
  let requestId: string | null = null
  try {
    const response = await fetch(input, withDiagnosticRequestId(init, traceId))
    requestId = readEchoedDiagnosticRequestId(response)
    status = response.status
    ok = response.ok
    const json = (await response.json()) as T & JsonResponse
    if (!response.ok) {
      throw new Error(json.error ?? `Request failed: ${response.status}`)
    }
    return json
  } finally {
    logApiRequest(diagnostics, {
      client: "service-api",
      method: init?.method ?? "GET",
      path: input,
      status,
      ok,
      durationMs: Date.now() - startedAt,
      traceId,
      requestId,
    })
  }
}

function readPrintErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code
    return typeof code === "string" ? code : null
  }
  return null
}

/**
 * Record both ends of a service-api print: which printer and artifact were
 * submitted, and whether the service accepted it. Label content stays out.
 */
async function runServicePrintStage<T>(
  printer: { id: string; name?: string },
  artifactId: string | null,
  task: () => Promise<T>
): Promise<T> {
  const printerName = printer.name ?? null
  logPrintStage(diagnostics, {
    path: "service-api",
    stage: "submit",
    result: "ok",
    printerId: printer.id,
    printerName,
    artifactId,
  })
  try {
    const result = await task()
    logPrintStage(diagnostics, {
      path: "service-api",
      stage: "result",
      result: "ok",
      printerId: printer.id,
      printerName,
      artifactId,
    })
    return result
  } catch (error) {
    logPrintStage(diagnostics, {
      path: "service-api",
      stage: "result",
      result: "failed",
      printerId: printer.id,
      printerName,
      artifactId,
      errorCode: readPrintErrorCode(error),
    })
    throw error
  }
}

export interface ApiClient {
  listTemplates(): Promise<Template[]>
  listPrinters(): Promise<Printer[]>
  probePrinter(input: { printerId: string; printerName?: string }): Promise<PrinterProbeResult>
  getSyncState(): Promise<SyncState>
  mergeSyncState(state: SyncState): Promise<SyncState>
  previewTemplate(input: PreviewTemplateInput): Promise<PreviewResult>
  previewCanvas(input: PreviewCanvasInput): Promise<PreviewResult>
  previewSafeText(input: PreviewSafeTextInput): Promise<PreviewResult>
  printArtifact(input: PrintArtifactInput): Promise<PrintResult>
  printTemplate(input: PrintTemplateInput): Promise<PrintResult>
  printCanvas(input: PrintCanvasInput): Promise<PrintResult>
  printSafeText(input: PrintSafeTextInput): Promise<PrintResult>
  readArtifactData(artifact: PreviewArtifact): Promise<ArtifactData>
}

export class HttpApiClient implements ApiClient {
  constructor(private readonly context: AppContext) {}

  async listTemplates(): Promise<Template[]> {
    const response = await requestJson<{ templates: Template[] }>(
      `${this.context.apiBasePath}/templates`
    )
    return response.templates
  }

  async listPrinters(): Promise<Printer[]> {
    const response = await requestJson<{ printers: Printer[] }>(
      `${this.context.apiBasePath}/printers`
    )
    return response.printers
  }

  probePrinter(input: { printerId: string; printerName?: string }): Promise<PrinterProbeResult> {
    return requestJson(`${this.context.apiBasePath}/printers/probe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  }

  async getSyncState(): Promise<SyncState> {
    const response = await requestJson<{ state: SyncState }>(
      `${this.context.apiBasePath}/sync/state`
    )
    return response.state
  }

  async mergeSyncState(state: SyncState): Promise<SyncState> {
    const response = await requestJson<{ state: SyncState }>(
      `${this.context.apiBasePath}/sync/state`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(state),
      }
    )
    return response.state
  }

  previewTemplate(input: PreviewTemplateInput): Promise<PreviewResult> {
    return requestJson(`${this.context.apiBasePath}/preview/template`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  }

  previewCanvas(input: PreviewCanvasInput): Promise<PreviewResult> {
    return requestJson(`${this.context.apiBasePath}/preview/canvas`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  }

  previewSafeText(input: PreviewSafeTextInput): Promise<PreviewResult> {
    return requestJson(`${this.context.apiBasePath}/preview/safe-text`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  }

  printArtifact(input: PrintArtifactInput): Promise<PrintResult> {
    return runServicePrintStage(
      { id: input.printerId, name: input.printerName },
      input.artifactId,
      () =>
        requestJson(`${this.context.apiBasePath}/print/artifact`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        })
    )
  }

  printTemplate(input: PrintTemplateInput): Promise<PrintResult> {
    return runServicePrintStage({ id: input.printerId, name: input.printerName }, null, () =>
      requestJson(`${this.context.apiBasePath}/print/template`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      })
    )
  }

  printCanvas(input: PrintCanvasInput): Promise<PrintResult> {
    return runServicePrintStage({ id: input.printerId, name: input.printerName }, null, () =>
      requestJson(`${this.context.apiBasePath}/print/canvas`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      })
    )
  }

  printSafeText(input: PrintSafeTextInput): Promise<PrintResult> {
    return runServicePrintStage({ id: input.printerId, name: input.printerName }, null, () =>
      requestJson(`${this.context.apiBasePath}/print/safe-text`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      })
    )
  }

  async readArtifactData(artifact: PreviewArtifact): Promise<ArtifactData> {
    const packets = await requestJson<{
      artifactId: string
      packetsJsonPath: string
      packets: string[]
      packetCount: number
      totalBytes: number
    }>(`${this.context.apiBasePath}/artifacts/${artifact.id}/packets`)

    return {
      preview: {
        kind: "url",
        url: `${this.context.apiBasePath}/artifacts/${artifact.id}/png`,
      },
      packets,
    }
  }
}

export class BrowserRuntimeApiClient implements ApiClient {
  async listTemplates(): Promise<Template[]> {
    return listBrowserRuntimeTemplates()
  }

  async listPrinters(): Promise<Printer[]> {
    return []
  }

  async probePrinter(): Promise<PrinterProbeResult> {
    throw new Error("browser-static surface does not expose service-api printer probing.")
  }

  async getSyncState(): Promise<SyncState> {
    return emptySyncState()
  }

  async mergeSyncState(state: SyncState): Promise<SyncState> {
    return state
  }

  previewTemplate(input: PreviewTemplateInput): Promise<PreviewResult> {
    return previewTemplateInBrowser(input)
  }

  previewCanvas(input: PreviewCanvasInput): Promise<PreviewResult> {
    return previewCanvasInBrowser(input)
  }

  previewSafeText(input: PreviewSafeTextInput): Promise<PreviewResult> {
    return previewSafeTextInBrowser(input)
  }

  async printArtifact(input: PrintArtifactInput): Promise<PrintResult> {
    return {
      id: `browser-artifact-${input.artifactId}`,
      status: "ready",
    }
  }

  async printTemplate(input: PrintTemplateInput): Promise<PrintResult> {
    return {
      preview: await this.previewTemplate(input),
      status: "ready",
    }
  }

  async printCanvas(input: PrintCanvasInput): Promise<PrintResult> {
    return {
      preview: await this.previewCanvas(input),
      status: "ready",
    }
  }

  async printSafeText(input: PrintSafeTextInput): Promise<PrintResult> {
    return {
      preview: await this.previewSafeText(input),
      status: "ready",
    }
  }

  async readArtifactData(artifact: PreviewArtifact): Promise<ArtifactData> {
    const stored = await readBrowserArtifact(artifact.id)
    return stored.data
  }
}

/**
 * Reads the demo runtime live on every call. The Inspector changes share state
 * after this client is constructed, so a snapshot in the constructor would make
 * every control inert.
 */
function readDemoShare(): { network: DemoNetworkMode; data: DemoDataMode } {
  const share = getDemoRuntime()?.share
  return {
    network: share?.network ?? "healthy",
    data: share?.data ?? "seeded",
  }
}

/**
 * Module-level so `Object.create`-derived story clients keep working: a private
 * `#method` would fail its brand check on a prototype clone.
 */
function assertSimulatedNetwork(): void {
  const { network } = readDemoShare()
  if (network === "offline") {
    throw new Error("演示断网：本次请求在模拟层被拒绝，未发出真实网络请求。")
  }
  if (network === "failing") {
    throw new Error("演示接口失败：这是模拟的失败响应，真实后端未被调用。")
  }
}

export class DemoApiClient implements ApiClient {
  constructor(readonly context: AppContext) {}

  async listTemplates(): Promise<Template[]> {
    assertSimulatedNetwork()
    return readDemoShare().data === "empty" ? [] : fallbackTemplates
  }

  async listPrinters(): Promise<Printer[]> {
    assertSimulatedNetwork()
    return readDemoShare().data === "empty" ? [] : seededPrinters
  }

  async probePrinter(input: {
    printerId: string
    printerName?: string
  }): Promise<PrinterProbeResult> {
    assertSimulatedNetwork()
    await sleep(360)
    return {
      ok: true,
      printerId: input.printerId,
      printerName: input.printerName,
      stage: "complete",
      message: "Demo probe completed successfully.",
      log: ["demo: open", "demo: connect", "demo: complete"],
      timingsMs: {
        connectMs: 320,
        discoverServiceMs: 140,
        discoverCharacteristicMs: 120,
        disconnectMs: 80,
      },
    }
  }

  async getSyncState(): Promise<SyncState> {
    return emptySyncState()
  }

  async mergeSyncState(state: SyncState): Promise<SyncState> {
    return state
  }

  async previewTemplate(input: PreviewTemplateInput): Promise<PreviewResult> {
    assertSimulatedNetwork()
    await sleep(420)
    recordDemoMutation({ kind: "preview", label: `模拟预览模板 ${input.templateId}` })
    return previewTemplateInBrowser(input)
  }

  async previewCanvas(input: PreviewCanvasInput): Promise<PreviewResult> {
    assertSimulatedNetwork()
    await sleep(420)
    return previewCanvasInBrowser(input)
  }

  async previewSafeText(input: PreviewSafeTextInput): Promise<PreviewResult> {
    assertSimulatedNetwork()
    await sleep(360)
    return previewSafeTextInBrowser(input)
  }

  async printArtifact(input: PrintArtifactInput): Promise<PrintResult> {
    assertDemoWriteAllowed()
    assertSimulatedNetwork()
    await sleep(980)
    recordDemoMutation({
      kind: "print",
      label: `模拟打印 ${input.printerName ?? input.printerId}`,
    })
    return {
      id: `demo-artifact-${input.artifactId}`,
      status: "completed",
    }
  }

  async printTemplate(input: PrintTemplateInput): Promise<PrintResult> {
    assertDemoWriteAllowed()
    assertSimulatedNetwork()
    const preview = await this.previewTemplate(input)
    await sleep(980)
    recordDemoMutation({ kind: "print", label: `模拟打印模板 ${input.templateId}` })
    return {
      preview,
      job: {
        id: `demo-template-${input.templateId}`,
        status: "completed",
        artifactId: preview.artifact.id,
        printerId: input.printerId,
      },
    }
  }

  async printCanvas(input: PrintCanvasInput): Promise<PrintResult> {
    assertDemoWriteAllowed()
    assertSimulatedNetwork()
    const preview = await this.previewCanvas(input)
    await sleep(980)
    recordDemoMutation({ kind: "print", label: `模拟打印画布 ${input.canvas.id}` })
    return {
      preview,
      job: {
        id: `demo-canvas-${input.canvas.id}`,
        status: "completed",
        artifactId: preview.artifact.id,
        printerId: input.printerId,
      },
    }
  }

  async printSafeText(input: PrintSafeTextInput): Promise<PrintResult> {
    assertDemoWriteAllowed()
    assertSimulatedNetwork()
    const preview = await this.previewSafeText(input)
    await sleep(980)
    recordDemoMutation({ kind: "print", label: `模拟打印文本 ${input.title}` })
    return {
      preview,
      job: {
        id: "demo-safe-text",
        status: "completed",
        artifactId: preview.artifact.id,
        printerId: input.printerId,
      },
    }
  }

  async readArtifactData(artifact: PreviewArtifact): Promise<ArtifactData> {
    const stored = await readBrowserArtifact(artifact.id)
    return stored.data
  }
}

export function createApiClient(context: AppContext): ApiClient {
  if (context.mode === "demo") {
    return new DemoApiClient(context)
  }
  return context.surface === "browser-static"
    ? new BrowserRuntimeApiClient()
    : new HttpApiClient(context)
}

export async function loadSetup(
  client: ApiClient,
  printers: Printer[],
  preferredName: string
): Promise<SetupRefreshResult> {
  const nextPrinters = await client.listPrinters()
  const preferredPrinter = nextPrinters.find((printer) => printer.name === preferredName)
  const matchingPrinter = nextPrinters.find((printer) =>
    printers.some((item) => item.id === printer.id)
  )
  const singletonPrinter = nextPrinters.length === 1 ? nextPrinters[0] : null

  if (preferredPrinter) {
    return {
      printers: nextPrinters,
      selectedPrinter: preferredPrinter,
      selectedPrinterReason: "preferred-name",
    }
  }

  if (matchingPrinter) {
    return {
      printers: nextPrinters,
      selectedPrinter: matchingPrinter,
      selectedPrinterReason: "same-id",
    }
  }

  if (singletonPrinter) {
    return {
      printers: nextPrinters,
      selectedPrinter: singletonPrinter,
      selectedPrinterReason: "singleton",
    }
  }

  return {
    printers: nextPrinters,
    selectedPrinter: null,
    selectedPrinterReason: "none",
  }
}
