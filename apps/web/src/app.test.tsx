// @vitest-environment jsdom

import { act } from "react"
import ReactDOM from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { emptySyncState, resolveTextLayout } from "../../../packages/core/src/web.js"
import type { ApiClient } from "./api-client.js"
import { App } from "./app.js"
import {
  createDraftFromPreset,
  getDraftStorageKey,
  getElementSelectionBounds,
  getPresetById,
  toggleElementBinding,
} from "./canvas-editor-model.js"
import {
  cancelPendingPastePlacement,
  classifyCanvasWheelIntent,
  confirmPendingPastePlacement,
  createCanvasStateFromDraft,
  createSelectionDragPreview,
  isCanvasRuntimeDataReloading,
  isTransformerInteractionTarget,
  movePendingPasteToPoint,
  normalizeCanvasWheelDeltas,
  normalizeTransformedElementGeometry,
  openCanvasVersion,
  panViewportByWheel,
  preloadCanvasWorkspaceRouteData,
  projectCanvasTransformerBoxToStage,
  projectStageTransformerBoxToCanvas,
  returnToCurrentCanvasDraft,
  startClipboardPastePlacement,
  zoomViewportAtPointer,
} from "./canvas-page.js"
import { RuntimeDataSourceChangedError } from "./cross-tab-coordinator.js"
import { buildInputFromTemplate, fallbackTemplates } from "./demo-data.js"
import { CANVAS_DOTS_PER_MILLIMETER } from "./lib/canvas-units.js"
import { loadRecentActivity } from "./lib/recent-activity.js"
import type { PwaUpdateSnapshot } from "./pwa-lifecycle.js"
import type {
  AppContext,
  CanvasDraftElement,
  PreviewArtifact,
  UserTemplateVersionSnapshot,
} from "./types.js"
import * as userTemplateStoreModule from "./user-template-store.js"
import {
  archiveUserTemplate,
  loadWorkingCopy,
  readUserTemplateHistory,
  replaceUserTemplateWorkingCopy,
  resetUserTemplateStoreForTest,
  saveUserTemplate,
  saveUserTemplateAutosave,
} from "./user-template-store.js"
import {
  resolveWorkbenchNavigationPhase,
  WorkbenchApp,
  WorkbenchAppStory,
} from "./workbench-app.js"

let heldUserTemplateLoadRelease: (() => void) | null = null

const browserPrinterMocks = vi.hoisted(() => ({
  connectBrowserPrinter: vi.fn(),
  getSelectedBrowserPrinter: vi.fn(),
  isBrowserPrintSupported: vi.fn(),
  printPreviewArtifact: vi.fn(),
  restoreBrowserPrinter: vi.fn(),
}))

const browserPayloadMocks = vi.hoisted(() => ({
  materializeBrowserArtifactData: vi.fn(),
}))

const pwaToastMocks = vi.hoisted(() => ({
  applyPwaUpdate: vi.fn(),
  usePwaUpdate: vi.fn<() => PwaUpdateSnapshot>(() => ({
    status: "idle",
    source: "none",
    registration: null,
    waitingWorker: null,
    detectedBuildMetadata: null,
    error: null,
  })),
}))

vi.mock("react-konva", async () => {
  const React = await import("react")
  const createMockNode = (options?: { imperativeHandle?: object }) =>
    React.forwardRef<object, React.HTMLAttributes<HTMLElement>>(function MockNode(props, ref) {
      const { children } = props
      React.useImperativeHandle<object, object>(ref, () => options?.imperativeHandle ?? {}, [])
      return React.createElement("div", null, children)
    })

  return {
    Group: createMockNode(),
    Layer: createMockNode(),
    Line: createMockNode(),
    Rect: createMockNode(),
    Stage: createMockNode(),
    Text: createMockNode(),
    Transformer: createMockNode({
      imperativeHandle: {
        nodes() {},
        shouldOverdrawWholeArea() {},
        getLayer() {
          return {
            batchDraw() {},
          }
        },
      },
    }),
  }
})

vi.mock("./browser-printer.js", () => browserPrinterMocks)
vi.mock("./browser-print-payload.js", () => browserPayloadMocks)
vi.mock("./pwa-update-toast.js", async () => {
  const React = await import("react")
  return {
    applyPwaUpdate: pwaToastMocks.applyPwaUpdate,
    usePwaUpdate: pwaToastMocks.usePwaUpdate,
    PwaUpdateToast({
      snapshot,
      onUpdate,
    }: {
      snapshot: { status: string; error: string | null }
      onUpdate: () => void
    }) {
      const [confirmOpen, setConfirmOpen] = React.useState(false)
      if (snapshot.status !== "ready") {
        return null
      }
      return React.createElement(
        "aside",
        { "aria-label": "Tuckmark Web update status" },
        React.createElement("span", null, "新版本可用"),
        React.createElement(
          "button",
          {
            onClick: () => setConfirmOpen(true),
          },
          "更新"
        ),
        confirmOpen
          ? React.createElement(
              "div",
              { role: "dialog", "aria-label": "确认更新 Tuckmark Web" },
              React.createElement("p", null, "更新会刷新当前页面。"),
              React.createElement(
                "button",
                {
                  onClick: () => setConfirmOpen(false),
                },
                "稍后"
              ),
              React.createElement(
                "button",
                {
                  onClick: () => {
                    setConfirmOpen(false)
                    onUpdate()
                  },
                },
                "更新"
              )
            )
          : null
      )
    },
  }
})

const fetchMock = vi.fn<typeof fetch>()
const originalFetch = globalThis.fetch
const originalIndexedDb = globalThis.indexedDB
const originalMatchMedia = window.matchMedia
const originalNavigatorClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")
const originalNavigatorLocks = Object.getOwnPropertyDescriptor(navigator, "locks")
const originalClipboardItem = globalThis.ClipboardItem
const originalSecureContext = Object.getOwnPropertyDescriptor(window, "isSecureContext")
const originalHistoryPushState = window.history.pushState
const originalHistoryReplaceState = window.history.replaceState
let mountedRoot: ReturnType<typeof ReactDOM.createRoot> | null = null
let viewportWidth = 1440

function queueFetchJsonResponsesByRequest(responses: Record<string, unknown | unknown[]>): void {
  const queues = new Map<string, unknown[]>()
  for (const [key, value] of Object.entries(responses)) {
    queues.set(key, Array.isArray(value) ? [...value] : [value])
  }

  fetchMock.mockImplementation(async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase()
    const url = String(input)
    const queue = queues.get(`${method} ${url}`) ?? queues.get(url)
    if (!queue || queue.length === 0) {
      throw new Error(`Unexpected fetch: ${method} ${url}`)
    }

    return new Response(JSON.stringify(queue.shift()))
  })
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key) {
      return store.get(key) ?? null
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key) {
      store.delete(key)
    },
    setItem(key, value) {
      store.set(key, value)
    },
  }
}

function installLocalStorage(storage: Storage): Storage {
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  })
  if (typeof window !== "undefined") {
    Object.defineProperty(window, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    })
  }
  return storage
}

function createCanvasContextStub(): CanvasRenderingContext2D {
  return {
    font: "",
    fillStyle: "#000000",
    scale() {},
    transform() {},
    setTransform() {},
    resetTransform() {},
    translate() {},
    rotate() {},
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    arc() {},
    rect() {},
    clip() {},
    stroke() {},
    fill() {},
    clearRect() {},
    strokeRect() {},
    fillRect() {},
    setLineDash() {},
    measureText(text: string) {
      return { width: Math.max(Array.from(text).length, 1) * 7.25 } as TextMetrics
    },
    drawImage() {},
    getImageData(_sx: number, _sy: number, sw: number, sh: number) {
      const width = Math.max(Math.floor(sw), 1)
      const height = Math.max(Math.floor(sh), 1)
      return {
        data: new Uint8ClampedArray(width * height * 4),
        width,
        height,
        colorSpace: "srgb",
      } as ImageData
    },
    putImageData() {},
  } as unknown as CanvasRenderingContext2D
}

function installCanvasStubs(): void {
  if (typeof HTMLCanvasElement === "undefined") {
    return
  }

  const contextStub = createCanvasContextStub()
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    value: () => contextStub,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(HTMLCanvasElement.prototype, "toDataURL", {
    value: () => "data:image/png;base64,",
    configurable: true,
    writable: true,
  })
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    value: (callback: BlobCallback) => callback(new Blob([""], { type: "image/png" })),
    configurable: true,
    writable: true,
  })
}

const memoryStorage = installLocalStorage(createMemoryStorage())

installCanvasStubs()

type ClipboardBlobMap = Record<string, Blob>

class FakeClipboardItem {
  readonly data: ClipboardBlobMap
  readonly types: string[]

  constructor(data: ClipboardBlobMap) {
    this.data = data
    this.types = Object.keys(data)
  }

  async getType(type: string): Promise<Blob> {
    const blob = this.data[type]
    if (!blob) {
      throw new DOMException(`Missing clipboard type: ${type}`, "NotFoundError")
    }
    return blob
  }
}

function createClipboardItemFromTextMap(data: Record<string, string>) {
  return new FakeClipboardItem(
    Object.fromEntries(
      Object.entries(data).map(([type, value]) => [
        type,
        new Blob([value], {
          type: type.startsWith("web ") ? type.slice(4) : type,
        }),
      ])
    )
  )
}

let clipboardItems: FakeClipboardItem[] = []

const clipboardMocks = vi.hoisted(() => ({
  read: vi.fn(async () => clipboardItems),
  write: vi.fn(async (items: FakeClipboardItem[]) => {
    clipboardItems = items.map((item) => new FakeClipboardItem(item.data))
  }),
}))

function createClipboardData(initial?: Record<string, string>): DataTransfer {
  const store = new Map(Object.entries(initial ?? {}))
  return {
    dropEffect: "none",
    effectAllowed: "all",
    files: {} as FileList,
    items: {} as DataTransferItemList,
    types: Array.from(store.keys()),
    clearData(format?: string) {
      if (format) {
        store.delete(format)
      } else {
        store.clear()
      }
    },
    getData(format: string) {
      return store.get(format) ?? ""
    },
    setData(format: string, data: string) {
      store.set(format, data)
      return true
    },
    setDragImage() {},
  } as DataTransfer
}

function dispatchClipboardEvent(
  type: "copy" | "paste",
  clipboardData: DataTransfer,
  target: Window | HTMLElement = window
) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as ClipboardEvent
  Object.defineProperty(event, "clipboardData", {
    value: clipboardData,
    configurable: true,
  })
  target.dispatchEvent(event)
  return event
}

async function readStoredClipboardText(type: string): Promise<string | null> {
  const item = clipboardItems[0]
  if (!item?.types.includes(type)) {
    return null
  }
  return (await item.getType(type)).text()
}

function matchesMediaQuery(query: string, width: number) {
  if (query.includes("(any-hover: hover)") || query.includes("(hover: hover)")) {
    return true
  }

  if (query.includes("(any-pointer: fine)") || query.includes("(pointer: fine)")) {
    return true
  }

  if (query.includes("(any-hover: none)") || query.includes("(hover: none)")) {
    return false
  }

  if (query.includes("(any-pointer: coarse)") || query.includes("(pointer: coarse)")) {
    return false
  }

  const minMatch = query.match(/\(min-width:\s*(\d+)px\)/)
  if (minMatch) {
    return width >= Number(minMatch[1])
  }

  const maxMatch = query.match(/\(max-width:\s*(\d+)px\)/)
  if (maxMatch) {
    return width <= Number(maxMatch[1])
  }

  return false
}

function createMatchMediaResult(query: string): MediaQueryList {
  return {
    matches: matchesMediaQuery(query, viewportWidth),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return true
    },
  } as MediaQueryList
}

function createFakeIndexedDb(): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, unknown>>>()
  const databaseIndexMaps = new Map<
    string,
    Map<string, Map<string, { keyPath: string | string[]; unique: boolean }>>
  >()

  function createDomStringList(values: string[]): DOMStringList {
    return {
      length: values.length,
      item(index: number) {
        return values[index] ?? null
      },
      contains(value: string) {
        return values.includes(value)
      },
    } as DOMStringList
  }

  function createRequest<T>(): IDBRequest<T> {
    return {
      error: null,
      onerror: null,
      onsuccess: null,
      readyState: "pending",
      result: undefined as T,
      source: null,
      transaction: null,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true
      },
    } as unknown as IDBRequest<T>
  }

  return {
    cmp() {
      return 0
    },
    databases: async () => [],
    deleteDatabase(name: string) {
      databases.delete(name)
      databaseIndexMaps.delete(name)
      const request = createRequest<undefined>() as unknown as {
        readyState: IDBRequestReadyState
        onsuccess: IDBRequest<undefined>["onsuccess"]
      }
      queueMicrotask(() => {
        request.readyState = "done"
        request.onsuccess?.call(request as unknown as IDBRequest<undefined>, new Event("success"))
      })
      return request as unknown as IDBOpenDBRequest
    },
    open(name: string) {
      const request = createRequest<IDBDatabase>() as unknown as IDBOpenDBRequest & {
        readyState: IDBRequestReadyState
        result: IDBDatabase
      }
      queueMicrotask(() => {
        const existing = databases.get(name)
        const stores = existing ?? new Map<string, Map<string, unknown>>()
        const objectStoreIndexMaps =
          databaseIndexMaps.get(name) ??
          new Map<string, Map<string, { keyPath: string | string[]; unique: boolean }>>()
        const database = {
          close() {},
          createObjectStore(storeName: string) {
            if (!stores.has(storeName)) {
              stores.set(storeName, new Map())
            }
            if (!objectStoreIndexMaps.has(storeName)) {
              objectStoreIndexMaps.set(storeName, new Map())
            }
            return {
              createIndex(
                indexName: string,
                keyPath: string | string[],
                options?: IDBIndexParameters
              ) {
                objectStoreIndexMaps
                  .get(storeName)
                  ?.set(indexName, { keyPath, unique: options?.unique ?? false })
                return {} as IDBIndex
              },
            } as IDBObjectStore
          },
          deleteObjectStore() {},
          transaction(storeNames: string | string[]) {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames]
            for (const storeName of names) {
              if (!stores.has(storeName)) {
                stores.set(storeName, new Map())
              }
              if (!objectStoreIndexMaps.has(storeName)) {
                objectStoreIndexMaps.set(storeName, new Map())
              }
            }
            const transaction = {
              error: null,
              onabort: null,
              oncomplete: null,
              onerror: null,
              abort() {},
              commit() {},
              db: database,
              durability: "default",
              mode: "readwrite",
              objectStoreNames: createDomStringList(names),
              objectStore(requestedStoreName: string) {
                const store = stores.get(requestedStoreName) as Map<string, unknown>
                const indexDefinitions = objectStoreIndexMaps.get(requestedStoreName) ?? new Map()

                const readIndexItems = (indexName: string, query: unknown) => {
                  const definition = indexDefinitions.get(indexName)
                  if (!definition) {
                    return []
                  }
                  return Array.from(store.values()).filter((value) => {
                    const record = value as Record<string, unknown>
                    if (Array.isArray(definition.keyPath)) {
                      const expected = Array.isArray(query) ? query : [query]
                      return definition.keyPath.every(
                        (segment: string, index: number) => record[segment] === expected[index]
                      )
                    }
                    return record[definition.keyPath] === query
                  })
                }

                return {
                  get(key: string) {
                    const getRequest = createRequest<unknown>() as unknown as {
                      readyState: IDBRequestReadyState
                      result: unknown
                      onsuccess: IDBRequest<unknown>["onsuccess"]
                    }
                    queueMicrotask(() => {
                      getRequest.readyState = "done"
                      getRequest.result = store.get(key)
                      getRequest.onsuccess?.call(
                        getRequest as unknown as IDBRequest<unknown>,
                        new Event("success")
                      )
                    })
                    return getRequest
                  },
                  getAll() {
                    const getAllRequest = createRequest<unknown[]>() as unknown as {
                      readyState: IDBRequestReadyState
                      result: unknown[]
                      onsuccess: IDBRequest<unknown[]>["onsuccess"]
                    }
                    queueMicrotask(() => {
                      getAllRequest.readyState = "done"
                      getAllRequest.result = Array.from(store.values()).map((value) =>
                        structuredClone(value)
                      )
                      getAllRequest.onsuccess?.call(
                        getAllRequest as unknown as IDBRequest<unknown[]>,
                        new Event("success")
                      )
                    })
                    return getAllRequest
                  },
                  delete(key: string) {
                    const deleteRequest = createRequest<undefined>() as unknown as {
                      readyState: IDBRequestReadyState
                      result: undefined
                      onsuccess: IDBRequest<undefined>["onsuccess"]
                    }
                    queueMicrotask(() => {
                      store.delete(key)
                      deleteRequest.readyState = "done"
                      deleteRequest.result = undefined
                      deleteRequest.onsuccess?.call(
                        deleteRequest as unknown as IDBRequest<undefined>,
                        new Event("success")
                      )
                    })
                    return deleteRequest
                  },
                  clear() {
                    const clearRequest = createRequest<undefined>() as unknown as {
                      readyState: IDBRequestReadyState
                      result: undefined
                      onsuccess: IDBRequest<undefined>["onsuccess"]
                    }
                    queueMicrotask(() => {
                      store.clear()
                      clearRequest.readyState = "done"
                      clearRequest.result = undefined
                      clearRequest.onsuccess?.call(
                        clearRequest as unknown as IDBRequest<undefined>,
                        new Event("success")
                      )
                    })
                    return clearRequest
                  },
                  index(indexName: string) {
                    return {
                      objectStore: this as IDBObjectStore,
                      getAll(query?: unknown) {
                        const request = createRequest<unknown[]>() as unknown as {
                          readyState: IDBRequestReadyState
                          result: unknown[]
                          onsuccess: IDBRequest<unknown[]>["onsuccess"]
                        }
                        queueMicrotask(() => {
                          request.readyState = "done"
                          request.result = readIndexItems(indexName, query).map((value) =>
                            structuredClone(value)
                          )
                          request.onsuccess?.call(
                            request as unknown as IDBRequest<unknown[]>,
                            new Event("success")
                          )
                        })
                        return request
                      },
                      getAllKeys(query?: unknown) {
                        const request = createRequest<unknown[]>() as unknown as {
                          readyState: IDBRequestReadyState
                          result: unknown[]
                          onsuccess: IDBRequest<unknown[]>["onsuccess"]
                        }
                        queueMicrotask(() => {
                          request.readyState = "done"
                          request.result = readIndexItems(indexName, query).map((value) => {
                            const record = value as Record<string, unknown>
                            return String(record.id ?? record.sourceKey ?? "")
                          })
                          request.onsuccess?.call(
                            request as unknown as IDBRequest<unknown[]>,
                            new Event("success")
                          )
                        })
                        return request
                      },
                    } as IDBIndex
                  },
                  put(value: { artifact: { id: string } }) {
                    const putRequest = createRequest<string>() as unknown as {
                      readyState: IDBRequestReadyState
                      result: string
                      onsuccess: IDBRequest<string>["onsuccess"]
                    }
                    queueMicrotask(() => {
                      const record = value as Record<string, unknown>
                      const artifact =
                        typeof record.artifact === "object" && record.artifact !== null
                          ? (record.artifact as { id?: string })
                          : undefined
                      const key = String(record.id ?? record.sourceKey ?? artifact?.id ?? "")
                      store.set(key, structuredClone(value))
                      putRequest.readyState = "done"
                      putRequest.result = key
                      putRequest.onsuccess?.call(
                        putRequest as unknown as IDBRequest<string>,
                        new Event("success")
                      )
                      transaction.oncomplete?.(new Event("complete") as Event)
                    })
                    return putRequest
                  },
                } as IDBObjectStore
              },
              addEventListener() {},
              removeEventListener() {},
              dispatchEvent() {
                return true
              },
            } as unknown as IDBTransaction
            return transaction
          },
          onabort: null,
          onclose: null,
          onerror: null,
          onversionchange: null,
          addEventListener() {},
          removeEventListener() {},
          dispatchEvent() {
            return true
          },
          name,
          objectStoreNames: createDomStringList(Array.from(stores.keys())),
          version: 1,
        } as unknown as IDBDatabase

        request.result = database
        if (!existing) {
          databases.set(name, stores)
          databaseIndexMaps.set(name, objectStoreIndexMaps)
          request.onupgradeneeded?.(new Event("upgradeneeded") as IDBVersionChangeEvent)
        }
        request.readyState = "done"
        request.onsuccess?.(new Event("success") as Event)
      })
      return request
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true
    },
  } as unknown as IDBFactory
}

const serverRuntimeContext: AppContext = {
  apiBasePath: "/api",
  basePath: "",
  surface: "server-http",
  mode: "runtime",
  capabilities: {
    browserDirectPrintPath: "available",
    serviceApiPrintPath: "available",
  },
}

const browserRuntimeContext: AppContext = {
  apiBasePath: "",
  basePath: "",
  surface: "browser-static",
  mode: "runtime",
  capabilities: {
    browserDirectPrintPath: "available",
    serviceApiPrintPath: "disabled",
  },
}

const demoContext: AppContext = {
  apiBasePath: "",
  basePath: "",
  surface: "browser-static",
  mode: "demo",
  capabilities: {
    browserDirectPrintPath: "mocked",
    serviceApiPrintPath: "mocked",
  },
}

function makeArtifact(
  artifactId: string,
  templateId = "shipping-compact",
  source: PreviewArtifact["source"] = "template"
): PreviewArtifact {
  return {
    id: artifactId,
    name: templateId === "safe-text-label" ? "Safe Text Label" : "Shipping Label",
    templateId,
    source,
    createdAt: "2026-06-20T00:00:00.000Z",
    pngPath: `/tmp/${artifactId}.png`,
    bitmapPath: `/tmp/${artifactId}.bin`,
    svgPath: `/tmp/${artifactId}.svg`,
    width: 384,
    height: 120,
    renderOptions: {
      printerModel: "P2",
      printerDpi: 203,
      printWidthDots: 384,
      previewScale: 4,
      paperType: templateId === "safe-text-label" ? "continuous" : "gap",
      threshold: 150,
      xOffsetDots: 0,
      yOffsetDots: 0,
      printStrengthLevel: 0,
    },
    input: {},
  }
}

function makeBrowserMaterialization(kind: "template" | "canvas" | "safe-text" = "template") {
  const artifact =
    kind === "canvas"
      ? makeArtifact("artifact-browser-canvas-1", "canvas-1", "canvas")
      : makeArtifact(
          kind === "template" ? "artifact-browser-1" : "artifact-browser-safe-1",
          kind === "template" ? "shipping-compact" : "safe-text-label",
          kind === "template" ? "template" : "safe_text"
        )

  return {
    artifact,
    data: {
      preview: {
        kind: "data-url" as const,
        dataUrl: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
      },
      packets: {
        artifactId: artifact.id,
        packetsJsonPath: "browser://packets",
        packets: ["AA=="],
        packetCount: 1,
        totalBytes: 1,
      },
    },
  }
}

async function flush(times = 3): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve()
  }
}

async function advanceAnimationFrames(frameCount = 2): Promise<void> {
  await vi.advanceTimersByTimeAsync(Math.max(1, frameCount) * 16)
  await flush(1)
}

async function settleWorkbenchUi(times = 8): Promise<void> {
  await act(async () => {
    await flush(1)
    await vi.dynamicImportSettled()
    await advanceAnimationFrames(2)
    await flush(times)
  })
}

async function waitForDeferredHydrationToFinish(maxCycles = 32): Promise<void> {
  for (let cycle = 0; cycle < maxCycles; cycle += 1) {
    const shell = document.querySelector(".tm-shell")
    if (shell?.getAttribute("data-deferred-hydration-pending") !== "true") {
      return
    }

    await act(async () => {
      await advanceAnimationFrames(1)
      await flush(4)
    })
  }

  throw new Error("Timed out waiting for deferred hydration to finish")
}

async function waitForFetchCallCount(count: number, maxCycles = 32): Promise<void> {
  for (let cycle = 0; cycle < maxCycles; cycle += 1) {
    if (fetchMock.mock.calls.length >= count) {
      return
    }

    await act(async () => {
      await advanceAnimationFrames(1)
      await flush(4)
    })
  }

  throw new Error(
    `Timed out waiting for ${count} fetch calls (seen: ${fetchMock.mock.calls
      .map((call) => String(call[0]))
      .join(" | ")})`
  )
}

async function waitForServerRuntimeReady(): Promise<void> {
  await waitForFetchCallCount(2)
  await waitForDeferredHydrationToFinish()
  await act(async () => {
    await flush(4)
  })
}

function queryButton(label: string): HTMLButtonElement {
  const buttons = Array.from(document.querySelectorAll("button"))
  const button = buttons.find((item) => item.textContent?.includes(label)) as
    | HTMLButtonElement
    | undefined
  if (!button) {
    const availableButtons = buttons
      .map((item) => item.textContent?.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" | ")
    const bodyText = document.body.textContent?.replace(/\s+/g, " ").trim() ?? ""
    throw new Error(
      `Missing button: ${label} @ ${window.location.pathname} (available: ${availableButtons}) body=${bodyText}`
    )
  }
  return button
}

/** Icon buttons carry only an `aria-label`, so text matching cannot reach them. */
function queryLabelledButton(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.getAttribute("aria-label") === label
  ) as HTMLButtonElement | undefined
  if (!button) {
    const bodyText = document.body.textContent?.replace(/\s+/g, " ").trim() ?? ""
    throw new Error(
      `Missing labelled button: ${label} @ ${window.location.pathname} body=${bodyText.slice(0, 400)}`
    )
  }
  return button
}

function queryTemplateGroup(label: string): HTMLElement {
  const group = Array.from(document.querySelectorAll(".tm-template-group")).find((item) =>
    item.textContent?.includes(label)
  ) as HTMLElement | undefined
  if (!group) {
    throw new Error(`Missing template group: ${label}`)
  }
  return group
}

function dispatchPointerLikeEvent(
  target: Element,
  type: string,
  init: Record<string, number | string | boolean>
): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  for (const [key, value] of Object.entries(init)) {
    Object.defineProperty(event, key, {
      value,
      configurable: true,
    })
  }
  target.dispatchEvent(event)
}

function decodeSvgDataUrlMarkup(dataUrl: string): string {
  const marker = "data:image/svg+xml;charset=utf-8,"
  if (!dataUrl.startsWith(marker)) {
    throw new Error(`Unexpected SVG data url: ${dataUrl.slice(0, 32)}`)
  }
  return decodeURIComponent(dataUrl.slice(marker.length))
}

async function openDeviceDrawer(): Promise<void> {
  await act(async () => {
    const deviceButtons = Array.from(document.querySelectorAll("button")).filter((item) =>
      item.textContent?.includes("选择设备")
    )
    deviceButtons[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await flush()
  })
}

function queryCanvasLayerNameInputs(): HTMLInputElement[] {
  return Array.from(
    document.querySelectorAll('.tm-layer-list--inspector input[aria-label$="图层名称"]')
  ) as HTMLInputElement[]
}

async function selectFirstCanvasLayer(): Promise<HTMLInputElement> {
  const [layerNameInput] = queryCanvasLayerNameInputs()
  if (!layerNameInput) {
    throw new Error("Missing first canvas layer input")
  }

  await act(async () => {
    layerNameInput.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await flush()
  })

  return layerNameInput
}

function dispatchWindowKey(key: string, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, ...options })
  window.dispatchEvent(event)
  return event
}

function _clickNav(label: string): Promise<void> {
  return act(async () => {
    queryButton(label).dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await flush()
  })
}

async function resetMountedRoot(): Promise<void> {
  if (!mountedRoot) {
    return
  }

  await act(async () => {
    mountedRoot?.unmount()
    await flush(1)
  })
  mountedRoot = null
}

async function renderApp(context: AppContext, client?: ApiClient, path = "/"): Promise<void> {
  await resetMountedRoot()
  document.body.innerHTML = '<div id="root"></div>'
  const rootElement = document.getElementById("root")
  if (!rootElement) {
    throw new Error("Missing root element")
  }

  window.history.replaceState({}, "", path)

  await act(async () => {
    mountedRoot = ReactDOM.createRoot(rootElement)
    mountedRoot.render(<App context={context} client={client} />)
    await flush(1)
  })
  await settleWorkbenchUi()
}

async function renderWorkbenchApp(
  context: AppContext,
  canvasScenario: Parameters<typeof WorkbenchApp>[0]["canvasScenario"],
  path = "/canvas"
): Promise<void> {
  await resetMountedRoot()
  document.body.innerHTML = '<div id="root"></div>'
  const rootElement = document.getElementById("root")
  if (!rootElement) {
    throw new Error("Missing root element")
  }

  window.history.replaceState({}, "", path)

  await act(async () => {
    mountedRoot = ReactDOM.createRoot(rootElement)
    mountedRoot.render(<WorkbenchApp context={context} canvasScenario={canvasScenario} />)
    await flush(1)
  })
  await settleWorkbenchUi()
}

function beginHoldingUserTemplateLoad(): Promise<void> {
  return new Promise<void>((resolve) => {
    heldUserTemplateLoadRelease = () => {
      heldUserTemplateLoadRelease = null
      resolve()
    }
  })
}

function releaseHeldUserTemplateLoad(): void {
  heldUserTemplateLoadRelease?.()
}

beforeEach(async () => {
  vi.useFakeTimers()
  fetchMock.mockReset()
  clipboardItems = []
  clipboardMocks.read.mockClear()
  clipboardMocks.write.mockClear()
  Object.defineProperty(globalThis, "__TUCKMARK_APP_VERSION__", {
    value: "0.1.0",
    configurable: true,
  })
  Object.defineProperty(globalThis, "__TUCKMARK_BUILD_REF__", {
    value: "",
    configurable: true,
  })
  Object.defineProperty(globalThis, "__TUCKMARK_REPOSITORY_URL__", {
    value: "https://github.com/IvanLi-CN/tuckmark",
    configurable: true,
  })
  Object.defineProperty(globalThis, "__TUCKMARK_RIGHTS_URL__", {
    value: "https://ivanli.cc/",
    configurable: true,
  })
  globalThis.fetch = fetchMock
  globalThis.indexedDB = createFakeIndexedDb()
  viewportWidth = 1440
  window.matchMedia = vi.fn((query: string) => createMatchMediaResult(query))
  Object.defineProperty(navigator, "clipboard", {
    value: clipboardMocks,
    configurable: true,
  })
  Object.defineProperty(globalThis, "ClipboardItem", {
    value: FakeClipboardItem,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(window, "isSecureContext", {
    value: true,
    configurable: true,
  })
  Object.defineProperty(navigator, "locks", {
    value: {
      request: async (
        _name: string,
        _options: unknown,
        callback: () => Promise<unknown>
      ): Promise<unknown> => await callback(),
    },
    configurable: true,
  })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

  browserPrinterMocks.isBrowserPrintSupported.mockReturnValue(true)
  browserPrinterMocks.getSelectedBrowserPrinter.mockReturnValue(null)
  browserPrinterMocks.connectBrowserPrinter.mockReset()
  browserPrinterMocks.connectBrowserPrinter.mockResolvedValue({
    deviceId: "browser-printer-1",
    name: "Browser P2",
  })
  browserPrinterMocks.printPreviewArtifact.mockReset()
  browserPrinterMocks.printPreviewArtifact.mockResolvedValue({
    artifactId: "artifact-browser-1",
    printer: {
      deviceId: "browser-printer-1",
      name: "Browser P2",
    },
    statusCode: 0,
    printable: 0,
    message: "浏览器蓝牙打印已提交。",
    packetCount: 1,
    totalBytes: 1,
  })
  browserPrinterMocks.restoreBrowserPrinter.mockReset()
  browserPrinterMocks.restoreBrowserPrinter.mockResolvedValue(null)

  browserPayloadMocks.materializeBrowserArtifactData.mockReset()
  browserPayloadMocks.materializeBrowserArtifactData.mockImplementation(async (source) =>
    makeBrowserMaterialization(source.kind)
  )
  pwaToastMocks.applyPwaUpdate.mockReset()
  pwaToastMocks.usePwaUpdate.mockReturnValue({
    status: "idle",
    source: "none",
    registration: null,
    waitingWorker: null,
    detectedBuildMetadata: null,
    error: null,
  })

  memoryStorage.clear()
  await resetUserTemplateStoreForTest()
})

afterEach(async () => {
  await resetMountedRoot()
  globalThis.fetch = originalFetch
  globalThis.indexedDB = originalIndexedDb
  window.matchMedia = originalMatchMedia
  if (originalNavigatorClipboard) {
    Object.defineProperty(navigator, "clipboard", originalNavigatorClipboard)
  } else {
    Reflect.deleteProperty(navigator, "clipboard")
  }
  if (originalNavigatorLocks) {
    Object.defineProperty(navigator, "locks", originalNavigatorLocks)
  } else {
    Reflect.deleteProperty(navigator, "locks")
  }
  if (originalClipboardItem) {
    Object.defineProperty(globalThis, "ClipboardItem", {
      value: originalClipboardItem,
      configurable: true,
      writable: true,
    })
  } else {
    Reflect.deleteProperty(globalThis, "ClipboardItem")
  }
  if (originalSecureContext) {
    Object.defineProperty(window, "isSecureContext", originalSecureContext)
  } else {
    Reflect.deleteProperty(window, "isSecureContext")
  }
  Reflect.deleteProperty(globalThis, "__TUCKMARK_APP_VERSION__")
  Reflect.deleteProperty(globalThis, "__TUCKMARK_BUILD_REF__")
  Reflect.deleteProperty(globalThis, "__TUCKMARK_REPOSITORY_URL__")
  Reflect.deleteProperty(globalThis, "__TUCKMARK_RIGHTS_URL__")
  Object.defineProperty(window.history, "pushState", {
    value: originalHistoryPushState,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(window.history, "replaceState", {
    value: originalHistoryReplaceState,
    configurable: true,
    writable: true,
  })
  document.body.innerHTML = ""
  window.history.replaceState({}, "", "/")
  vi.useRealTimers()
})

describe("web workbench app", () => {
  it("renders the four-page shell on the homepage", async () => {
    await renderApp(browserRuntimeContext)

    expect(document.body.textContent).toContain("打印工作台")
    expect(document.body.textContent).toContain("主页")
    expect(document.body.textContent).toContain("模板")
    expect(document.body.textContent).toContain("画布")
    expect(document.body.textContent).toContain("系统")
    expect(document.body.textContent).toContain("Browser static")
    expect(document.body.textContent).toContain("Runtime mode")
    expect(document.body.textContent).toContain("GitHub")
    expect(document.body.textContent).toContain("v0.1.0")
    expect(document.body.textContent).toContain("© 2026 Ivan Li")
    expect(document.body.textContent).not.toContain("Releases")
    expect(document.body.textContent).toContain("Service API: disabled")
    expect(document.body.textContent).toContain("Browser direct: available")
    expect(document.body.textContent).not.toContain("build ")

    const githubLink = document.querySelector<HTMLAnchorElement>(
      'a[href="https://github.com/IvanLi-CN/tuckmark"]'
    )
    const rightsLink = document.querySelector<HTMLAnchorElement>('a[href="https://ivanli.cc/"]')
    expect(githubLink?.textContent).toBe("GitHub")
    expect(rightsLink?.textContent).toBe("© 2026 Ivan Li")
  })

  it("renders draft processing without the ordinary workbench exit paths", async () => {
    await renderWorkbenchApp(
      browserRuntimeContext,
      "wide-default",
      "/canvas/draft-processing?presetId=shipping-wide"
    )

    expect(document.body.textContent).toContain("草稿处理")
    expect(document.body.textContent).toContain("标签编辑台")
    expect(document.querySelector('[aria-label="Main navigation"]')).toBeNull()
    expect(document.querySelector(".tm-footer")).toBeNull()
    expect(document.querySelectorAll("a")).toHaveLength(0)
    expect(document.querySelector('button[aria-label="返回草稿处理弹窗"]')?.textContent).toContain(
      "返回"
    )
  })

  it("keeps saved drafts inside the restricted processing route", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const saved = await saveUserTemplate({
      name: "Draft Processing Template",
      document: {
        ...baseDraft,
        name: "Draft Processing Template",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas/draft-processing?source=user-template&templateId=${saved.template.id}`
    )
    await flush(8)

    await act(async () => {
      queryButton("保存").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(12)
    })

    expect(window.location.pathname).toBe("/canvas/draft-processing")
    expect(window.location.search).toContain(`templateId=${saved.template.id}`)
    expect(document.querySelector('[aria-label="Main navigation"]')).toBeNull()
  })

  it("keeps the runtime shell hidden while the startup overlay is still active", async () => {
    document.body.innerHTML = '<div id="root"></div>'
    const rootElement = document.getElementById("root")
    if (!rootElement) {
      throw new Error("Missing root element")
    }

    window.history.replaceState({}, "", "/")

    await act(async () => {
      mountedRoot = ReactDOM.createRoot(rootElement)
      mountedRoot.render(<App context={browserRuntimeContext} />)
      await flush(1)
    })

    await act(async () => {
      await vi.dynamicImportSettled()
      await flush(1)
    })

    const shell = document.querySelector<HTMLElement>(".tm-shell")
    expect(shell).not.toBeNull()
    expect(shell?.getAttribute("data-shell-ready")).toBe("false")
    expect(shell?.hidden).toBe(true)
    expect(document.querySelector(".tm-launch-progress-rail")).not.toBeNull()
  })

  it("keeps owner-facing startup copy generic while the overlay is active", async () => {
    document.body.innerHTML = '<div id="root"></div>'
    const rootElement = document.getElementById("root")
    if (!rootElement) {
      throw new Error("Missing root element")
    }

    window.history.replaceState({}, "", "/")

    await act(async () => {
      mountedRoot = ReactDOM.createRoot(rootElement)
      mountedRoot.render(<App context={browserRuntimeContext} />)
      await flush(1)
    })

    await act(async () => {
      await vi.dynamicImportSettled()
      await flush(1)
    })

    expect(document.body.textContent).toContain("正在准备工作台")
    expect(document.body.textContent).not.toContain("启动运行时引导")
    expect(document.body.textContent).not.toContain("装载当前页面模块")
    expect(document.body.textContent).not.toContain("准备当前页面状态")
    expect(document.body.textContent).not.toContain("补齐离线资源缓存")
    expect(document.body.textContent).not.toContain("进入后继续补齐")
    expect(document.querySelector(".tm-launch-checklist")).toBeNull()
    expect(document.querySelector(".tm-launch-note")).toBeNull()
  })

  it("mounts a preloaded canvas route without flashing the canvas loading placeholder", async () => {
    const path = "/canvas?source=preset-template&templateId=cable-tag"
    await preloadCanvasWorkspaceRouteData(path)

    document.body.innerHTML = '<div id="root"></div>'
    const rootElement = document.getElementById("root")
    if (!rootElement) {
      throw new Error("Missing root element")
    }

    window.history.replaceState({}, "", path)

    await act(async () => {
      mountedRoot = ReactDOM.createRoot(rootElement)
      mountedRoot.render(<App context={browserRuntimeContext} />)
      await flush(1)
    })

    expect(document.body.textContent).not.toContain("正在读取当前画布草稿")
    expect(document.body.textContent).not.toContain("正在读取画布")
    expect(document.body.textContent).toContain("正在准备工作台")

    await settleWorkbenchUi()

    expect(document.body.textContent).toContain("系统模板：Cable Tag")
  })

  it("shows phase-based startup progress while bootstrap work is still pending", async () => {
    const actualStore = await vi.importActual<typeof import("./user-template-store.js")>(
      "./user-template-store.js"
    )
    const loadPromise = beginHoldingUserTemplateLoad()
    const listUserTemplatesSpy = vi.spyOn(userTemplateStoreModule, "listUserTemplates")
    listUserTemplatesSpy.mockImplementation(async () => {
      await loadPromise
      return actualStore.listUserTemplates()
    })

    try {
      await renderApp(browserRuntimeContext)

      expect(document.body.textContent).toContain("打印工作台")
      expect(document.body.textContent).not.toContain("工作台已就绪")
      expect(document.body.textContent).not.toContain("正在后台补齐模板、设置与最近状态。")
      expect(document.body.textContent).not.toContain("Deferred hydration")
      expect(document.body.textContent).not.toContain("Offline warmup")

      const shell = document.querySelector<HTMLElement>(".tm-shell")
      expect(shell?.getAttribute("data-shell-ready")).toBe("true")
      expect(shell?.getAttribute("data-deferred-hydration-pending")).toBe("true")
      expect(document.querySelector(".tm-launch-progress-rail")).toBeNull()

      releaseHeldUserTemplateLoad()
      await flush(8)
    } finally {
      releaseHeldUserTemplateLoad()
      vi.restoreAllMocks()
    }
  })

  it("reveals the target page before settling template background work", () => {
    expect(
      resolveWorkbenchNavigationPhase("holding", {
        routerStatus: "idle",
        workbenchFetchCount: 2,
      })
    ).toBe("revealed")
    expect(
      resolveWorkbenchNavigationPhase("pending", {
        routerStatus: "idle",
        workbenchFetchCount: 0,
      })
    ).toBe("revealed")
  })

  it("keeps template navigation progress monotonic while background queries finish", () => {
    expect(
      resolveWorkbenchNavigationPhase("revealed", {
        routerStatus: "idle",
        workbenchFetchCount: 2,
      })
    ).toBe("revealed")
    expect(
      resolveWorkbenchNavigationPhase("revealed", {
        routerStatus: "idle",
        workbenchFetchCount: 0,
      })
    ).toBe("settling")
    expect(
      resolveWorkbenchNavigationPhase("settling", {
        routerStatus: "idle",
        workbenchFetchCount: 1,
      })
    ).toBe("settling")
    expect(
      resolveWorkbenchNavigationPhase("settling", {
        routerStatus: "pending",
        workbenchFetchCount: 0,
      })
    ).toBe("settling")
  })

  it("renders settling navigation progress at full width", async () => {
    await resetMountedRoot()
    document.body.innerHTML = '<div id="root"></div>'
    const rootElement = document.getElementById("root")
    if (!rootElement) {
      throw new Error("Missing root element")
    }

    window.history.replaceState({}, "", "/templates")

    await act(async () => {
      mountedRoot = ReactDOM.createRoot(rootElement)
      mountedRoot.render(
        <WorkbenchAppStory
          context={browserRuntimeContext}
          initialEntries={["/templates"]}
          navigationStateOverride={{
            active: true,
            fromPath: "/",
            id: 1,
            phase: "settling",
            startedAt: Date.now(),
            toPath: "/templates",
          }}
        />
      )
      await flush(1)
    })
    await settleWorkbenchUi()

    const shell = document.querySelector<HTMLElement>(".tm-shell")
    const progress = document.querySelector<HTMLElement>(".tm-nav-progress")
    const bar = document.querySelector<HTMLElement>(".tm-nav-progress__bar")

    expect(shell?.getAttribute("data-navigation-phase")).toBe("settling")
    expect(progress?.classList.contains("tm-nav-progress--active")).toBe(true)
    expect(bar?.getAttribute("style")).toContain("scaleX(1)")
  })

  it("does not force template query refresh after navigating into a warm templates route", async () => {
    const listUserTemplatesSpy = vi.spyOn(userTemplateStoreModule, "listUserTemplates")
    const listArchivedUserTemplatesSpy = vi.spyOn(
      userTemplateStoreModule,
      "listArchivedUserTemplates"
    )

    try {
      await renderApp(browserRuntimeContext)
      listUserTemplatesSpy.mockClear()
      listArchivedUserTemplatesSpy.mockClear()

      await act(async () => {
        const nav = document.querySelector("a[href='/templates']") as HTMLAnchorElement | null
        nav?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
        await flush(1)
      })
      await settleWorkbenchUi()

      expect(window.location.pathname).toBe("/templates")
      expect(document.body.textContent).toContain("模板列表")
      expect(listUserTemplatesSpy).not.toHaveBeenCalled()
      expect(listArchivedUserTemplatesSpy).not.toHaveBeenCalled()
    } finally {
      listUserTemplatesSpy.mockRestore()
      listArchivedUserTemplatesSpy.mockRestore()
    }
  })

  it("renders tagged owner-facing builds as version with build reference in tooltip only", async () => {
    Object.defineProperty(globalThis, "__TUCKMARK_APP_VERSION__", {
      value: "0.2.0-preview.11",
      configurable: true,
    })
    Object.defineProperty(globalThis, "__TUCKMARK_BUILD_REF__", {
      value: "e4994267326eb940dca6878193b0c514e69a7f0e",
      configurable: true,
    })

    await renderApp(browserRuntimeContext)

    expect(document.body.textContent).toContain("v0.2.0-preview.11")
    expect(document.body.textContent).not.toContain("build e499426")
    const taggedFooterMeta = document.querySelector<HTMLAnchorElement>(".tm-footer__meta")
    expect(taggedFooterMeta?.textContent).toContain("v0.2.0-preview.11")
    expect(taggedFooterMeta?.getAttribute("href")).toBe(
      "https://octo-rill.ivanli.cc/IvanLi-CN/tuckmark/releases?highlight=tag%3Av0.2.0-preview.11&highlight_active=tag%3Av0.2.0-preview.11"
    )
    expect(taggedFooterMeta?.getAttribute("target")).toBe("_blank")
    expect(taggedFooterMeta?.getAttribute("rel")).toBe("noreferrer")

    await act(async () => {
      taggedFooterMeta?.focus()
      taggedFooterMeta?.dispatchEvent(new FocusEvent("focus", { bubbles: true }))
      taggedFooterMeta?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
      await flush()
    })

    const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]')
    expect(tooltip?.textContent).toContain("build e499426")
  })

  it("renders untagged owner-facing builds as build reference only", async () => {
    Object.defineProperty(globalThis, "__TUCKMARK_APP_VERSION__", {
      value: "",
      configurable: true,
    })
    Object.defineProperty(globalThis, "__TUCKMARK_BUILD_REF__", {
      value: "e499426",
      configurable: true,
    })

    await renderApp(browserRuntimeContext)

    expect(document.body.textContent).toContain("build e499426")
    expect(document.body.textContent).not.toContain("v0.1.0")
    const untaggedFooterMeta = document.querySelector<HTMLElement>(".tm-footer__meta")
    expect(untaggedFooterMeta?.getAttribute("tabindex")).toBeNull()
    expect(untaggedFooterMeta?.tagName).toBe("SPAN")
  })

  it("keeps tagged owner-facing builds unlinked when the repository URL cannot be mapped", async () => {
    Object.defineProperty(globalThis, "__TUCKMARK_APP_VERSION__", {
      value: "0.2.0-preview.11",
      configurable: true,
    })
    Object.defineProperty(globalThis, "__TUCKMARK_BUILD_REF__", {
      value: "e499426",
      configurable: true,
    })
    Object.defineProperty(globalThis, "__TUCKMARK_REPOSITORY_URL__", {
      value: "https://example.test/not-github",
      configurable: true,
    })

    await renderApp(browserRuntimeContext)

    const taggedFooterMeta = document.querySelector<HTMLElement>(".tm-footer__meta")
    expect(taggedFooterMeta?.textContent).toContain("v0.2.0-preview.11")
    expect(taggedFooterMeta?.tagName).toBe("SPAN")
  })

  it("shows a non-blocking PWA update prompt when a new browser-static version is ready", async () => {
    pwaToastMocks.usePwaUpdate.mockReturnValue({
      status: "ready",
      source: "service-worker",
      registration: null,
      waitingWorker: null,
      detectedBuildMetadata: null,
      error: null,
    })

    await renderApp(browserRuntimeContext)

    expect(document.body.textContent).toContain("新版本可用")

    await act(async () => {
      queryButton("更新").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush()
    })

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("更新会刷新当前页面")
    expect(pwaToastMocks.applyPwaUpdate).not.toHaveBeenCalled()

    const confirmButton = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (button) => button.textContent?.includes("更新")
    )
    if (!confirmButton) {
      throw new Error("Missing PWA update confirmation button")
    }

    await act(async () => {
      confirmButton.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush()
    })

    expect(pwaToastMocks.applyPwaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ready" })
    )
  })

  it("reuses the same owner-facing prompt when a version probe detects a stranded client", async () => {
    pwaToastMocks.usePwaUpdate.mockReturnValue({
      status: "ready",
      source: "version-probe",
      registration: null,
      waitingWorker: null,
      detectedBuildMetadata: {
        appVersion: "",
        buildRef: "e499426",
      },
      error: null,
    })

    await renderApp(browserRuntimeContext)

    expect(document.body.textContent).toContain("新版本可用")
    expect(document.querySelector('[aria-label="Tuckmark Web update status"]')).not.toBeNull()
  })

  it("keeps new-version caching silent until the update is ready", async () => {
    pwaToastMocks.usePwaUpdate.mockReturnValue({
      status: "installing",
      source: "service-worker",
      registration: null,
      waitingWorker: null,
      detectedBuildMetadata: null,
      error: null,
    })

    await renderApp(browserRuntimeContext)

    expect(document.body.textContent).not.toContain("新版本可用")
    expect(document.body.textContent).not.toContain("正在缓存")
    expect(document.querySelector('[aria-label="Tuckmark Web update status"]')).toBeNull()
  })

  it("marks shared shell chrome as non-selectable", async () => {
    await renderApp(browserRuntimeContext)

    const shell = document.querySelector(".tm-shell") as HTMLElement | null
    const header = document.querySelector(".tm-header") as HTMLElement | null
    const footer = document.querySelector(".tm-footer") as HTMLElement | null
    const navLink = document.querySelector(".tm-nav__link") as HTMLElement | null

    expect(shell?.className).toContain("tm-selectable-none")
    expect(header?.className).toContain("tm-selectable-none")
    expect(footer?.className).toContain("tm-selectable-none")
    expect(navLink?.className).toContain("tm-selectable-none")
  })

  it("renders template workspace and submits preview through /api on server-http runtime", async () => {
    queueFetchJsonResponsesByRequest({
      "GET /api/templates": { templates: fallbackTemplates },
      "GET /api/printers": {
        printers: [
          {
            id: "printer-1",
            name: "Mock P2",
            capabilities: {
              printWidthDots: 384,
              supportedPaperTypes: ["continuous", "gap"],
            },
          },
        ],
      },
      "POST /api/preview/template": { artifact: makeArtifact("artifact-1") },
      "GET /api/artifacts/artifact-1/packets": {
        artifactId: "artifact-1",
        packetsJsonPath: "/tmp/artifact-1.packets.json",
        packets: ["AA=="],
        packetCount: 1,
        totalBytes: 1,
      },
    })

    await renderApp(serverRuntimeContext)
    await waitForServerRuntimeReady()

    await act(async () => {
      const nav = document.querySelector("a[href='/templates']") as HTMLAnchorElement | null
      nav?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(1)
    })
    await settleWorkbenchUi()

    await act(async () => {
      queryButton("生成预览").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(document.body.textContent).toContain("模板列表")
    expect(fetchMock.mock.calls.some((call) => call[0] === "/api/preview/template")).toBe(true)
    expect(
      fetchMock.mock.calls.some(
        (call) =>
          String(call[0]).includes("/api/artifacts/") && String(call[0]).endsWith("/packets")
      )
    ).toBe(true)
  })

  it("binds history state methods before navigating to a lazy route", async () => {
    queueFetchJsonResponsesByRequest({
      "GET /api/templates": { templates: fallbackTemplates },
      "GET /api/printers": {
        printers: [
          {
            id: "printer-1",
            name: "Mock P2",
            capabilities: {
              printWidthDots: 384,
              supportedPaperTypes: ["continuous", "gap"],
            },
          },
        ],
      },
    })

    Object.defineProperty(window.history, "pushState", {
      value: function pushState(
        this: History,
        data: unknown,
        unused: string,
        url?: string | URL | null
      ) {
        if (this !== window.history) {
          throw new TypeError("Illegal invocation")
        }
        return originalHistoryPushState.call(window.history, data, unused, url)
      },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window.history, "replaceState", {
      value: function replaceState(
        this: History,
        data: unknown,
        unused: string,
        url?: string | URL | null
      ) {
        if (this !== window.history) {
          throw new TypeError("Illegal invocation")
        }
        return originalHistoryReplaceState.call(window.history, data, unused, url)
      },
      configurable: true,
      writable: true,
    })

    await renderApp(serverRuntimeContext)
    await waitForServerRuntimeReady()

    await act(async () => {
      const nav = document.querySelector("a[href='/templates']") as HTMLAnchorElement | null
      nav?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(1)
    })
    await settleWorkbenchUi()

    expect(window.location.pathname).toBe("/templates")
    expect(document.body.textContent).toContain("模板列表")
    expect(document.body.textContent).not.toContain("Something went wrong!")
  })

  it("auto-generates template preview when a table row is selected on server-http runtime", async () => {
    queueFetchJsonResponsesByRequest({
      "GET /api/templates": { templates: fallbackTemplates },
      "GET /api/printers": {
        printers: [
          {
            id: "printer-1",
            name: "Mock P2",
            capabilities: {
              printWidthDots: 384,
              supportedPaperTypes: ["continuous", "gap"],
            },
          },
        ],
      },
      "POST /api/preview/template": { artifact: makeArtifact("artifact-auto-1") },
      "GET /api/artifacts/artifact-auto-1/packets": {
        artifactId: "artifact-auto-1",
        packetsJsonPath: "/tmp/artifact-auto-1.packets.json",
        packets: ["AA=="],
        packetCount: 1,
        totalBytes: 1,
      },
    })

    await renderApp(serverRuntimeContext)
    await waitForServerRuntimeReady()

    await act(async () => {
      const nav = document.querySelector("a[href='/templates']") as HTMLAnchorElement | null
      nav?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(1)
    })
    await settleWorkbenchUi()

    await act(async () => {
      const firstRow = document.querySelector(".tm-table tbody tr") as HTMLTableRowElement | null
      firstRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(fetchMock.mock.calls.some((call) => call[0] === "/api/preview/template")).toBe(true)
    expect(
      fetchMock.mock.calls.some(
        (call) =>
          String(call[0]).includes("/api/artifacts/") && String(call[0]).endsWith("/packets")
      )
    ).toBe(true)
  })

  it("debounces template preview refresh after editing the selected row", async () => {
    queueFetchJsonResponsesByRequest({
      "GET /api/templates": { templates: fallbackTemplates },
      "GET /api/printers": {
        printers: [
          {
            id: "printer-1",
            name: "Mock P2",
            capabilities: {
              printWidthDots: 384,
              supportedPaperTypes: ["continuous", "gap"],
            },
          },
        ],
      },
      "POST /api/preview/template": [
        { artifact: makeArtifact("artifact-auto-1") },
        { artifact: makeArtifact("artifact-auto-2") },
      ],
      "GET /api/artifacts/artifact-auto-1/packets": {
        artifactId: "artifact-auto-1",
        packetsJsonPath: "/tmp/artifact-auto-1.packets.json",
        packets: ["AA=="],
        packetCount: 1,
        totalBytes: 1,
      },
      "GET /api/artifacts/artifact-auto-2/packets": {
        artifactId: "artifact-auto-2",
        packetsJsonPath: "/tmp/artifact-auto-2.packets.json",
        packets: ["AA=="],
        packetCount: 1,
        totalBytes: 1,
      },
    })

    await renderApp(serverRuntimeContext)
    await waitForServerRuntimeReady()

    await act(async () => {
      const nav = document.querySelector("a[href='/templates']") as HTMLAnchorElement | null
      nav?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(1)
    })
    await settleWorkbenchUi()

    await act(async () => {
      const firstRow = document.querySelector(".tm-table tbody tr") as HTMLTableRowElement | null
      firstRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(
      fetchMock.mock.calls.filter((call) => call[0] === "/api/preview/template").length
    ).toBeGreaterThanOrEqual(1)

    await act(async () => {
      const firstCellButton = document.querySelector(
        ".tm-table tbody tr button.tm-table__cell"
      ) as HTMLButtonElement | null
      firstCellButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush()
    })

    const input = document.querySelector(".tm-table tbody tr input") as HTMLInputElement | null
    expect(input).not.toBeNull()

    await act(async () => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
      descriptor?.set?.call(input, "Koha Cat Updated")
      input?.dispatchEvent(new Event("input", { bubbles: true }))
      await flush()
    })

    const previewCallsAfterEdit = fetchMock.mock.calls.filter(
      (call) => call[0] === "/api/preview/template"
    ).length
    expect(previewCallsAfterEdit).toBeGreaterThanOrEqual(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(319)
      await flush()
    })

    const previewCallsBeforeDebounce = fetchMock.mock.calls.filter(
      (call) => call[0] === "/api/preview/template"
    ).length
    expect(previewCallsBeforeDebounce).toBe(previewCallsAfterEdit)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
      await flush(4)
    })

    expect(
      fetchMock.mock.calls.filter((call) => call[0] === "/api/preview/template").length
    ).toBeGreaterThan(previewCallsBeforeDebounce)
    expect(
      fetchMock.mock.calls.some(
        (call) =>
          String(call[0]).includes("/api/artifacts/") && String(call[0]).endsWith("/packets")
      )
    ).toBe(true)
  })

  it("keeps template editing inputs selectable while display cells stay chrome-like", async () => {
    queueFetchJsonResponsesByRequest({
      "GET /api/templates": { templates: fallbackTemplates },
      "GET /api/printers": {
        printers: [
          {
            id: "printer-1",
            name: "Mock P2",
            capabilities: {
              printWidthDots: 384,
              supportedPaperTypes: ["continuous", "gap"],
            },
          },
        ],
      },
      "POST /api/preview/template": { artifact: makeArtifact("artifact-selectable") },
    })

    await renderApp(serverRuntimeContext)
    await waitForServerRuntimeReady()

    await act(async () => {
      const nav = document.querySelector("a[href='/templates']") as HTMLAnchorElement | null
      nav?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(1)
    })
    await settleWorkbenchUi()

    await act(async () => {
      const firstRow = document.querySelector(".tm-table tbody tr") as HTMLTableRowElement | null
      firstRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    const firstCellButton = document.querySelector(
      ".tm-table tbody tr button.tm-table__cell"
    ) as HTMLButtonElement | null
    expect(firstCellButton).not.toBeNull()

    await act(async () => {
      firstCellButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush()
    })

    const input = document.querySelector(".tm-table tbody tr input") as HTMLInputElement | null
    expect(input).not.toBeNull()
    expect(input?.className).toContain("tm-selectable-text")
  })

  it("keeps layer name copyable without breaking layer selection", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    const layerNameInput = document.querySelector(
      '.tm-layer-list--inspector input[aria-label$="图层名称"]'
    ) as HTMLInputElement | null
    expect(layerNameInput).not.toBeNull()
    expect(layerNameInput?.className).toContain("tm-selectable-text")

    await act(async () => {
      layerNameInput?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush()
    })

    const removedHeaderStatus = document.querySelector(
      'input[aria-label="当前选择状态"]'
    ) as HTMLInputElement | null
    expect(removedHeaderStatus).toBeNull()
    const canvasStatus = document.querySelector(
      'input[aria-label="当前画布状态"]'
    ) as HTMLInputElement | null
    expect(canvasStatus?.value).toBe("已选 1 项")
  })

  it("starts keyboard clipboard pastes in placement mode and confirms on Enter", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    await selectFirstCanvasLayer()
    const originalLayerCount = queryCanvasLayerNameInputs().length

    const clipboardData = createClipboardData()
    const copyEvent = dispatchClipboardEvent("copy", clipboardData)
    await flush(2)

    expect(copyEvent.defaultPrevented).toBe(true)
    expect(clipboardData.getData("application/x.tuckmark-canvas-elements+json")).toContain(
      "tuckmark-canvas-elements"
    )

    const pasteEvent = dispatchClipboardEvent("paste", clipboardData)
    await flush(4)

    expect(pasteEvent.defaultPrevented).toBe(true)
    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount + 1)
    expect(document.body.textContent).toContain("移动鼠标以放置，单击确认，按 Esc 取消。")
    expect(document.body.textContent).toContain("单色编辑，所见即所得。")
    expect(document.body.textContent).not.toContain("粘贴预览会跟随鼠标，单击确认落位。")

    await act(async () => {
      dispatchWindowKey("Enter")
      await flush(4)
    })

    expect(document.body.textContent).toContain("已粘贴 1 个图层。")
  })

  it("accepts async clipboard custom payloads during keyboard placement paste", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    await selectFirstCanvasLayer()
    const originalLayerCount = queryCanvasLayerNameInputs().length

    await act(async () => {
      queryButton("拷贝").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    const clipboardPayload = await readStoredClipboardText(
      "web application/x.tuckmark-canvas-elements+json"
    )
    expect(clipboardPayload).not.toBeNull()

    const clipboardData = createClipboardData({
      "web application/x.tuckmark-canvas-elements+json": clipboardPayload ?? "",
    })
    dispatchClipboardEvent("paste", clipboardData)
    await flush(4)

    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount + 1)
    expect(document.body.textContent).toContain("移动鼠标以放置，单击确认，按 Esc 取消。")
  })

  it("round-trips Data Matrix layers through clipboard payloads", async () => {
    await renderWorkbenchApp(browserRuntimeContext, "datamatrix-selected")
    await flush(4)

    const originalLayerCount = queryCanvasLayerNameInputs().length
    const clipboardData = createClipboardData()
    const copyEvent = dispatchClipboardEvent("copy", clipboardData)
    await flush(2)

    expect(copyEvent.defaultPrevented).toBe(true)
    expect(clipboardData.getData("application/x.tuckmark-canvas-elements+json")).toContain(
      '"kind":"datamatrix"'
    )
    expect(clipboardData.getData("text/plain")).toContain(
      "rack-a.lan-01|TM-0001|https://tuckmark.local"
    )

    const pasteEvent = dispatchClipboardEvent("paste", clipboardData)
    await flush(4)

    expect(pasteEvent.defaultPrevented).toBe(true)
    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount + 1)
    expect(document.body.textContent).toContain("移动鼠标以放置，单击确认，按 Esc 取消。")

    await act(async () => {
      dispatchWindowKey("Enter")
      await flush(4)
    })

    expect(document.body.textContent).toContain("已粘贴 1 个图层。")
  })

  it("uses navigator clipboard buttons and waits for placement confirmation", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    await selectFirstCanvasLayer()
    const originalLayerCount = queryCanvasLayerNameInputs().length

    await act(async () => {
      queryButton("拷贝").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(clipboardMocks.write).toHaveBeenCalledTimes(1)
    await expect(
      readStoredClipboardText("web application/x.tuckmark-canvas-elements+json")
    ).resolves.toContain("tuckmark-canvas-elements")

    await act(async () => {
      queryButton("粘贴").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(clipboardMocks.read).toHaveBeenCalledTimes(1)
    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount + 1)
    expect(document.body.textContent).toContain("移动鼠标以放置，单击确认，按 Esc 取消。")
    expect(document.body.textContent).toContain("单色编辑，所见即所得。")
    expect(queryButton("粘贴").disabled).toBe(true)
    expect(queryButton("新副本").disabled).toBe(true)
    expect(queryButton("删除").disabled).toBe(true)

    await act(async () => {
      dispatchWindowKey("Enter")
      await flush(4)
    })

    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount + 1)
    expect(document.body.textContent).toContain("已粘贴 1 个图层。")
  })

  it("accepts keyboard clipboard payloads during async button placement paste", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    await selectFirstCanvasLayer()
    const originalLayerCount = queryCanvasLayerNameInputs().length
    const clipboardData = createClipboardData()
    dispatchClipboardEvent("copy", clipboardData)
    await flush(2)

    clipboardItems = [
      createClipboardItemFromTextMap({
        "application/x.tuckmark-canvas-elements+json": clipboardData.getData(
          "application/x.tuckmark-canvas-elements+json"
        ),
      }),
    ]

    await act(async () => {
      queryButton("粘贴").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount + 1)
    expect(document.body.textContent).toContain("移动鼠标以放置，单击确认，按 Esc 取消。")
  })

  it("converts plain-text paste into a pending text layer and confirms on Enter", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    const clipboardData = createClipboardData({
      "text/plain": "Line 1\nLine 2",
    })

    dispatchClipboardEvent("paste", clipboardData)
    await flush(4)

    const fontSizeInput = document.querySelector<HTMLInputElement>("#text-font-size")
    const wrapButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("自动换行")
    ) as HTMLButtonElement | null
    const adaptiveButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("自适应")
    ) as HTMLButtonElement | null

    expect(document.body.textContent).toContain("移动鼠标以放置，单击确认，按 Esc 取消。")
    expect(document.querySelector('label[for="text-font-size"]')?.textContent).toBe("字号")
    expect(fontSizeInput).not.toBeNull()
    expect(Number.parseFloat(fontSizeInput?.value ?? "0")).toBeGreaterThan(0)
    expect(fontSizeInput?.disabled).toBe(true)
    expect(wrapButton?.getAttribute("aria-pressed")).toBe("false")
    expect(wrapButton?.disabled).toBe(true)
    expect(adaptiveButton?.getAttribute("aria-pressed")).toBe("true")

    await act(async () => {
      dispatchWindowKey("Enter")
      await flush(4)
    })

    expect(document.body.textContent).toContain("已将剪贴板文本粘贴为新文本图层。")
    expect(document.querySelector<HTMLTextAreaElement>("#text-value")?.value).toBe("Line 1\nLine 2")
  })

  it("cancels pending placement paste on Escape", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    const originalLayerCount = queryCanvasLayerNameInputs().length
    const clipboardData = createClipboardData({
      "text/plain": "Cancelled",
    })

    dispatchClipboardEvent("paste", clipboardData)
    await flush(4)

    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount + 1)
    expect(document.body.textContent).toContain("移动鼠标以放置，单击确认，按 Esc 取消。")

    await act(async () => {
      dispatchWindowKey("Escape")
      await flush(4)
    })

    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount)
    expect(document.body.textContent).toContain("已取消粘贴放置。")
  })

  it("tracks pending placement outside liveDraft until confirmation", () => {
    const draft = createDraftFromPreset(getPresetById("shipping-wide"))
    draft.editor.snapEnabled = false
    const sourceElement = draft.elements.find((element) => element.kind === "text")
    if (!sourceElement) {
      throw new Error("expected a text element in shipping-wide")
    }

    const initialState = createCanvasStateFromDraft(draft, {
      selectedIds: [sourceElement.id],
    })
    const previewState = startClipboardPastePlacement(
      initialState,
      {
        kind: "canvas",
        payload: {
          version: 1,
          kind: "tuckmark-canvas-elements",
          elements: [sourceElement],
        },
        signature: "text-source",
      },
      { width: 760, height: 520 },
      { x: 32.4, y: 18.6 }
    )

    expect(previewState.liveDraft.elements).toHaveLength(draft.elements.length)
    expect(previewState.draft.elements).toHaveLength(draft.elements.length + 1)
    expect(previewState.pendingPaste).not.toBeNull()

    const initialPreviewElement = previewState.draft.elements.find((element) =>
      previewState.pendingPaste?.ids.includes(element.id)
    )
    if (!initialPreviewElement) {
      throw new Error("expected initial pending preview element")
    }

    const movedState = movePendingPasteToPoint(previewState, { x: 40.4, y: 22.6 })
    const pendingElement = movedState.draft.elements.find((element) =>
      movedState.pendingPaste?.ids.includes(element.id)
    )
    if (!pendingElement) {
      throw new Error("expected pending preview element")
    }

    const pendingBounds = getElementSelectionBounds(pendingElement)
    expect(pendingBounds.x + pendingBounds.width / 2).toBeCloseTo(40.4, 0)
    expect(pendingBounds.y + pendingBounds.height / 2).toBeCloseTo(22.6, 0)

    const confirmedState = confirmPendingPastePlacement(movedState)
    expect(confirmedState.pendingPaste).toBeNull()
    expect(confirmedState.liveDraft.elements).toHaveLength(draft.elements.length + 1)
    expect(confirmedState.historyIndex).toBe(1)
    expect(confirmedState.outputStatus).toContain("已粘贴 1 个图层。")
  })

  it("uses historical editor settings while viewing a version", () => {
    const currentDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    currentDraft.editor.gridEnabled = false
    currentDraft.editor.gridSize = 5
    currentDraft.editor.snapEnabled = false
    currentDraft.editor.snapStep = 0.5

    const versionDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    versionDraft.editor.gridSize = 2
    versionDraft.editor.snapStep = 0.25
    const version: UserTemplateVersionSnapshot = {
      id: "version-grid-size",
      templateId: "shipping-wide",
      version: 1,
      kind: "saved",
      createdAt: "2026-07-18T00:00:00.000Z",
      label: "已保存版本 1",
      document: versionDraft,
    }

    const preview = openCanvasVersion(createCanvasStateFromDraft(currentDraft), version)
    expect(preview.liveDraft.editor.gridSize).toBe(5)
    expect(preview.draft.editor.gridSize).toBe(2)
    expect(preview.gridSize).toBe(2)
    expect(preview.draft.editor.snapStep).toBe(0.25)
    expect(preview.snapStep).toBe(0.25)
    expect(preview.gridEnabled).toBe(true)
    expect(preview.snapEnabled).toBe(true)

    const returned = returnToCurrentCanvasDraft(preview)
    expect(returned.readOnlyVersion).toBeNull()
    expect(returned.draft.editor.gridSize).toBe(5)
    expect(returned.gridSize).toBe(5)
    expect(returned.draft.editor.snapStep).toBe(0.5)
    expect(returned.snapStep).toBe(0.5)
    expect(returned.gridEnabled).toBe(false)
    expect(returned.snapEnabled).toBe(false)
  })

  it("does not route a nested Transformer handle event into element dragging", () => {
    const transformer = {
      className: "Transformer",
      getParent: () => null,
    }
    const transformerHandle = {
      className: "Rect",
      getParent: () => transformer,
    }
    const elementHitTarget = {
      className: "Rect",
      getParent: () => null,
    }

    expect(isTransformerInteractionTarget(transformerHandle as never)).toBe(true)
    expect(isTransformerInteractionTarget(elementHitTarget as never)).toBe(false)
  })

  it("zooms around the pointer", () => {
    const viewport = { x: 120, y: 56, scale: 2 }
    const pointer = { x: 360, y: 216 }
    const canvasPoint = {
      x: (pointer.x - viewport.x) / (viewport.scale * CANVAS_DOTS_PER_MILLIMETER),
      y: (pointer.y - viewport.y) / (viewport.scale * CANVAS_DOTS_PER_MILLIMETER),
    }

    const zoomed = zoomViewportAtPointer(viewport, pointer, -1)

    expect(zoomed.scale).toBeGreaterThan(viewport.scale)
    expect((pointer.x - zoomed.x) / (zoomed.scale * CANVAS_DOTS_PER_MILLIMETER)).toBeCloseTo(
      canvasPoint.x
    )
    expect((pointer.y - zoomed.y) / (zoomed.scale * CANVAS_DOTS_PER_MILLIMETER)).toBeCloseTo(
      canvasPoint.y
    )
    expect(zoomViewportAtPointer({ ...viewport, scale: 5 }, pointer, -1).scale).toBe(5)
    expect(zoomViewportAtPointer({ ...viewport, scale: 0.45 }, pointer, 1).scale).toBe(0.45)
  })

  it("separates fine pan gestures from coarse wheel zoom", () => {
    expect(classifyCanvasWheelIntent(96, 0, 0, false, false)).toBe("pan")
    expect(classifyCanvasWheelIntent(0, 8, 0, false, false)).toBe("defer")
    expect(classifyCanvasWheelIntent(0, 64, 0, false, false)).toBe("zoom")
    expect(classifyCanvasWheelIntent(0, 8, 8, false, false)).toBe("pan")
    expect(classifyCanvasWheelIntent(96, 0, 8, true, false)).toBe("zoom")
    expect(panViewportByWheel({ scale: 1.5, x: 100, y: 200 }, 24, -36)).toEqual({
      scale: 1.5,
      x: 76,
      y: 236,
    })
    expect(
      normalizeCanvasWheelDeltas(0, 3, WheelEvent.DOM_DELTA_LINE, { width: 800, height: 600 })
    ).toEqual({
      deltaX: 0,
      deltaY: 48,
    })
    expect(
      normalizeCanvasWheelDeltas(1, -1, WheelEvent.DOM_DELTA_PAGE, { width: 800, height: 600 })
    ).toEqual({
      deltaX: 800,
      deltaY: -600,
    })
  })

  it("converts Transformer boxes between stage and canvas coordinates before snapping", () => {
    const viewport = { x: 120, y: 56, scale: 2 }
    const stageBox = { x: 184, y: 120, width: 160, height: 96, rotation: 0 }

    expect(projectStageTransformerBoxToCanvas(stageBox, viewport)).toEqual({
      x: 4,
      y: 4,
      width: 10,
      height: 6,
      rotation: 0,
    })
    expect(
      projectCanvasTransformerBoxToStage(
        {
          x: 4,
          y: 4,
          width: 10,
          height: 6,
          rotation: 0,
        },
        viewport
      )
    ).toEqual(stageBox)
  })

  it("moves the whole selected set during drag previews instead of only the grabbed element", () => {
    const draft = createDraftFromPreset(getPresetById("shipping-wide"))
    const selectedElements = draft.elements.filter(
      (element) => element.kind === "text" || element.kind === "qr"
    )
    const [draggedElement, companionElement] = selectedElements
    if (!draggedElement || !companionElement) {
      throw new Error("expected draggable multi-selection elements")
    }

    const preview = createSelectionDragPreview(
      draft,
      draggedElement.id,
      [draggedElement.id, companionElement.id],
      { x: draggedElement.x + 4.4, y: draggedElement.y + 7.6 },
      { x: 0, y: 0 },
      { x: 0, y: 0, scale: 1 },
      true
    )

    if (!preview) {
      throw new Error("expected drag preview")
    }

    const draggedPreview = preview.draft.elements.find(
      (element) => element.id === draggedElement.id
    )
    const companionPreview = preview.draft.elements.find(
      (element) => element.id === companionElement.id
    )
    if (!draggedPreview || !companionPreview) {
      throw new Error("expected moved preview elements")
    }

    expect(draggedPreview.x).toBeCloseTo(draggedElement.x + preview.deltaX, 6)
    expect(draggedPreview.y).toBeCloseTo(draggedElement.y + preview.deltaY, 6)
    expect(companionPreview.x).toBeCloseTo(companionElement.x + preview.deltaX, 6)
    expect(companionPreview.y).toBeCloseTo(companionElement.y + preview.deltaY, 6)
  })

  it("restores the previous selection when pending placement is cancelled", () => {
    const draft = createDraftFromPreset(getPresetById("shipping-wide"))
    const sourceElement = draft.elements.find((element) => element.kind === "text")
    if (!sourceElement) {
      throw new Error("expected a text element in shipping-wide")
    }

    const initialState = createCanvasStateFromDraft(draft, {
      selectedIds: [sourceElement.id],
    })
    const previewState = startClipboardPastePlacement(
      initialState,
      {
        kind: "text",
        text: "Preview",
        signature: "text:Preview",
      },
      { width: 760, height: 520 },
      { x: 28, y: 16 }
    )

    const cancelledState = cancelPendingPastePlacement(previewState)
    expect(cancelledState.pendingPaste).toBeNull()
    expect(cancelledState.draft.elements).toHaveLength(draft.elements.length)
    expect(cancelledState.liveDraft.elements).toHaveLength(draft.elements.length)
    expect(cancelledState.selectedIds).toEqual([sourceElement.id])
    expect(cancelledState.outputStatus).toContain("已取消粘贴放置。")
  })

  it("rejects malformed structured clipboard payloads without crashing paste", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    const originalLayerCount = queryCanvasLayerNameInputs().length
    const clipboardData = createClipboardData({
      "application/x.tuckmark-canvas-elements+json": JSON.stringify({
        version: 1,
        kind: "tuckmark-canvas-elements",
        elements: [
          {
            id: "rect-bad",
            kind: "rect",
            x: 2,
            y: 2,
            width: 10,
            height: 4,
            strokeWidth: 1,
            fill: "#111111",
            stroke: "#111111",
            radius: 0,
          },
        ],
      }),
    })

    dispatchClipboardEvent("paste", clipboardData)
    await flush(4)

    expect(queryCanvasLayerNameInputs()).toHaveLength(originalLayerCount)
    expect(document.body.textContent).toContain("剪贴板中的画布内容不可用。")
  })

  it("keeps copy enabled and paste disabled in read-only history mode", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const saved = await saveUserTemplate({
      name: "Readonly Clipboard",
      document: {
        ...baseDraft,
        name: "Readonly Clipboard",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=user-template&templateId=${saved.template.id}&panel=versions`
    )
    await flush(8)

    const versionButton = document.querySelector(
      ".tm-version-list__item"
    ) as HTMLButtonElement | null
    expect(versionButton).not.toBeNull()

    await act(async () => {
      versionButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    await selectFirstCanvasLayer()

    expect(queryButton("拷贝").disabled).toBe(false)
    expect(queryButton("粘贴").disabled).toBe(true)

    await act(async () => {
      queryButton("拷贝").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(clipboardMocks.write).toHaveBeenCalledTimes(1)
  })

  it("disables clipboard buttons when async clipboard support is unavailable", async () => {
    Object.defineProperty(window, "isSecureContext", {
      value: false,
      configurable: true,
    })

    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    await selectFirstCanvasLayer()

    expect(queryButton("拷贝").disabled).toBe(true)
    expect(queryButton("粘贴").disabled).toBe(true)
  })

  it("updates canvas inspector text fields without retaining the React event", async () => {
    await renderApp(browserRuntimeContext, undefined, "/canvas")
    await flush(4)

    const recipientLayerNameInput = document.querySelector(
      'input[aria-label="收件人 图层名称"]'
    ) as HTMLInputElement | null
    expect(recipientLayerNameInput).not.toBeNull()

    await act(async () => {
      recipientLayerNameInput?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush()
    })

    const textValue = document.querySelector("#text-value") as HTMLTextAreaElement | null
    expect(textValue).not.toBeNull()

    await act(async () => {
      if (!textValue) {
        throw new Error("Missing selected text inspector")
      }
      textValue.value = "Edited recipient"
      textValue.dispatchEvent(new Event("input", { bubbles: true }))
      await flush(4)
    })

    const updatedTextValue = document.querySelector("#text-value") as HTMLTextAreaElement | null
    expect(updatedTextValue?.value).toBe("Edited recipient")
    expect(document.getElementById("root")?.innerHTML).not.toBe("")
  })

  it("keeps inline text editing aligned with centered text metrics", async () => {
    await renderWorkbenchApp(browserRuntimeContext, "text-centered-selected")
    await flush(4)

    const inlineEditor = document.querySelector(
      'textarea[aria-label="画布文本内联编辑"]'
    ) as HTMLTextAreaElement | null
    expect(inlineEditor).not.toBeNull()

    const editorFrame = inlineEditor?.parentElement as HTMLDivElement | null
    expect(editorFrame).not.toBeNull()

    const scale = parseFloat(editorFrame?.style.width ?? "0") / 32
    const layout = resolveTextLayout({
      text: "MMM",
      fontSize: 8.9,
      fontFamily: "arial",
      fontWeight: "bold",
      width: 32,
      height: 14,
      lineHeight: 1.2,
      align: "center",
      verticalAlign: "middle",
      stretchXGrow: false,
      stretchXShrink: false,
      stretchYGrow: false,
      stretchYShrink: false,
      autoWrap: false,
      adaptiveFontSize: false,
      verticalText: false,
      maxLines: 1,
      measureText: ({ text }) => ({
        width: Math.max(Array.from(text).length, 1) * 7.25,
      }),
    })

    expect(parseFloat(inlineEditor?.style.left ?? "0")).toBeCloseTo(layout.contentX * scale, 3)
    expect(parseFloat(inlineEditor?.style.width ?? "0")).toBeCloseTo(layout.contentWidth * scale, 3)
    expect(parseFloat(inlineEditor?.style.top ?? "0")).toBeCloseTo(
      (layout.contentY + layout.textOffsetY) * scale,
      3
    )
  })

  it("preserves the chosen alignment cell when justify is enabled", async () => {
    await renderWorkbenchApp(browserRuntimeContext, "text-selected")
    await flush(4)

    const centeredAlignButton = document.querySelector(
      'button[aria-label="文本居中对齐"]'
    ) as HTMLButtonElement | null
    const justifyButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("两端对齐")
    ) as HTMLButtonElement | null

    expect(centeredAlignButton).not.toBeNull()
    expect(justifyButton).not.toBeNull()

    await act(async () => {
      centeredAlignButton?.click()
      await flush()
    })

    await act(async () => {
      justifyButton?.click()
      await flush()
    })

    expect(centeredAlignButton?.getAttribute("aria-pressed")).toBe("true")
    expect(justifyButton?.getAttribute("aria-pressed")).toBe("true")
  })

  it("auto-switches justify off when horizontal grow is enabled while keeping horizontal squeeze compatible", async () => {
    await renderWorkbenchApp(browserRuntimeContext, "text-selected")
    await flush(4)

    const justifyButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("两端对齐")
    ) as HTMLButtonElement | null
    const horizontalGrowButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("水平拉升")
    ) as HTMLButtonElement | null
    const horizontalShrinkButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("水平挤压")
    ) as HTMLButtonElement | null

    expect(justifyButton).not.toBeNull()
    expect(horizontalGrowButton).not.toBeNull()
    expect(horizontalShrinkButton).not.toBeNull()

    await act(async () => {
      justifyButton?.click()
      await flush()
    })
    expect(justifyButton?.getAttribute("aria-pressed")).toBe("true")

    await act(async () => {
      horizontalGrowButton?.click()
      await flush()
    })
    expect(horizontalGrowButton?.getAttribute("aria-pressed")).toBe("true")
    expect(justifyButton?.getAttribute("aria-pressed")).toBe("false")

    await act(async () => {
      horizontalShrinkButton?.click()
      await flush()
    })
    expect(horizontalGrowButton?.getAttribute("aria-pressed")).toBe("true")
    expect(horizontalShrinkButton?.getAttribute("aria-pressed")).toBe("true")
  })

  it("disables wrap and font size editing while adaptive fitting is enabled", async () => {
    await renderWorkbenchApp(browserRuntimeContext, "text-selected")
    await flush(4)

    const adaptiveButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("自适应")
    ) as HTMLButtonElement | null
    const wrapButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("自动换行")
    ) as HTMLButtonElement | null
    const fontSizeInput = document.getElementById("text-font-size") as HTMLInputElement | null

    expect(adaptiveButton).not.toBeNull()
    expect(wrapButton).not.toBeNull()
    expect(fontSizeInput).not.toBeNull()
    expect(wrapButton?.getAttribute("aria-pressed")).toBe("true")
    expect(wrapButton?.disabled).toBe(false)
    expect(fontSizeInput?.disabled).toBe(false)

    await act(async () => {
      adaptiveButton?.click()
      await flush(4)
    })

    expect(adaptiveButton?.getAttribute("aria-pressed")).toBe("true")
    expect(wrapButton?.getAttribute("aria-pressed")).toBe("false")
    expect(wrapButton?.disabled).toBe(true)
    expect(fontSizeInput?.disabled).toBe(true)

    await act(async () => {
      adaptiveButton?.click()
      await flush(4)
    })

    expect(adaptiveButton?.getAttribute("aria-pressed")).toBe("false")
    expect(wrapButton?.getAttribute("aria-pressed")).toBe("true")
    expect(wrapButton?.disabled).toBe(false)
    expect(fontSizeInput?.disabled).toBe(false)
  })

  it("defaults new text elements to adaptive sizing with wrap off", async () => {
    await renderWorkbenchApp(browserRuntimeContext, "text-ready")
    await flush(4)

    const fontSizeInput = document.getElementById("text-font-size") as HTMLInputElement | null
    const wrapButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("自动换行")
    ) as HTMLButtonElement | null
    const horizontalShrinkButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("水平挤压")
    ) as HTMLButtonElement | null
    const adaptiveButton = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("自适应")
    ) as HTMLButtonElement | null

    expect(fontSizeInput).not.toBeNull()
    expect(fontSizeInput?.value).toBe("5.0")
    expect(fontSizeInput?.disabled).toBe(true)
    expect(wrapButton).not.toBeNull()
    expect(horizontalShrinkButton).not.toBeNull()
    expect(adaptiveButton).not.toBeNull()
    expect(wrapButton?.getAttribute("aria-pressed")).toBe("false")
    expect(wrapButton?.disabled).toBe(true)
    expect(horizontalShrinkButton?.getAttribute("aria-pressed")).toBe("true")
    expect(adaptiveButton?.getAttribute("aria-pressed")).toBe("true")
  })

  it("keeps justify inline editing aligned for middle anchored text", async () => {
    await renderWorkbenchApp(browserRuntimeContext, "text-justify-centered-selected")
    await flush(4)

    const inlineEditor = document.querySelector(
      'textarea[aria-label="画布文本内联编辑"]'
    ) as HTMLTextAreaElement | null
    expect(inlineEditor).not.toBeNull()

    const editorFrame = inlineEditor?.parentElement as HTMLDivElement | null
    expect(editorFrame).not.toBeNull()

    const scale = parseFloat(editorFrame?.style.width ?? "0") / 21.3
    const layout = resolveTextLayout({
      text: "Koha Cat",
      fontSize: 3.5,
      fontFamily: "system-sans",
      fontWeight: "bold",
      width: 21.3,
      height: 6.6,
      lineHeight: 1.2,
      align: "justify",
      verticalAlign: "middle",
      stretchXGrow: false,
      stretchXShrink: false,
      stretchYGrow: false,
      stretchYShrink: false,
      autoWrap: true,
      adaptiveFontSize: false,
      verticalText: false,
      maxLines: 1,
      measureText: ({ text }) => ({
        width: Math.max(Array.from(text).length, 1) * 1.9,
      }),
    })

    expect(parseFloat(inlineEditor?.style.top ?? "0")).toBeCloseTo(layout.contentY * scale, 3)
  })

  it("keeps justify inline editing aligned for top anchored text", async () => {
    await renderWorkbenchApp(browserRuntimeContext, "text-justify-top-selected")
    await flush(4)

    const inlineEditor = document.querySelector(
      'textarea[aria-label="画布文本内联编辑"]'
    ) as HTMLTextAreaElement | null
    expect(inlineEditor).not.toBeNull()

    const editorFrame = inlineEditor?.parentElement as HTMLDivElement | null
    expect(editorFrame).not.toBeNull()

    const scale = parseFloat(editorFrame?.style.width ?? "0") / 22.5
    const layout = resolveTextLayout({
      text: "Name",
      fontSize: 4.3,
      fontFamily: "system-sans",
      fontWeight: "bold",
      width: 22.5,
      height: 12,
      lineHeight: 1.2,
      align: "justify",
      verticalAlign: "top",
      stretchXGrow: false,
      stretchXShrink: false,
      stretchYGrow: false,
      stretchYShrink: false,
      autoWrap: true,
      adaptiveFontSize: false,
      verticalText: false,
      maxLines: 1,
      measureText: ({ text }) => ({
        width: Math.max(Array.from(text).length, 1) * 2.32,
      }),
    })

    expect(parseFloat(inlineEditor?.style.top ?? "0")).toBeCloseTo(
      (layout.contentY + layout.textOffsetY) * scale,
      3
    )
  })

  it("does not hydrate legacy browser sync state on server-http startup", async () => {
    queueFetchJsonResponsesByRequest({
      "GET /api/templates": { templates: fallbackTemplates },
      "GET /api/printers": {
        printers: [
          {
            id: "printer-1",
            name: "Mock P2",
            capabilities: {
              printWidthDots: 384,
              supportedPaperTypes: ["continuous", "gap"],
            },
          },
        ],
      },
    })
    window.localStorage.setItem("tuckmark.sync-state.v1", '{"browserOnly":true}')

    await renderApp(serverRuntimeContext)
    await waitForServerRuntimeReady()
    await flush(6)

    expect(document.body.textContent).not.toContain("Shipping Label")
    expect(document.body.textContent).toContain("最近打印还没有打印记录。")
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/api/sync"))).toBe(false)
  })

  it("restores browser-local recent activity metadata on server-http startup", async () => {
    queueFetchJsonResponsesByRequest({
      "GET /api/templates": { templates: fallbackTemplates },
      "GET /api/printers": {
        printers: [
          {
            id: "printer-1",
            name: "Mock P2",
            capabilities: {
              printWidthDots: 384,
              supportedPaperTypes: ["continuous", "gap"],
            },
          },
        ],
      },
    })
    window.localStorage.setItem(
      "tuckmark.recent-activity.v1",
      JSON.stringify({
        templates: [
          {
            id: "browser-local-recent-template",
            name: "Browser-local recent template",
            description: "Presentation metadata",
            usedAt: "2026-07-30T10:00:00.000Z",
          },
        ],
        prints: [],
      })
    )

    await renderApp(serverRuntimeContext)
    await waitForServerRuntimeReady()
    await flush(6)

    expect(document.body.textContent).toContain("Browser-local recent template")
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/api/sync"))).toBe(false)
  })

  it("restores browser printer state into the device button label", async () => {
    browserPrinterMocks.restoreBrowserPrinter.mockResolvedValue({
      deviceId: "browser-printer-1",
      name: "Browser P2",
    })

    await renderApp(browserRuntimeContext)
    await flush()

    expect(browserPrinterMocks.restoreBrowserPrinter).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain("Browser P2")
  })

  it("opens the device drawer and connects browser direct printer", async () => {
    await renderApp(browserRuntimeContext)
    await openDeviceDrawer()

    expect(document.body.textContent).toContain("设备与打印路径")

    await act(async () => {
      queryButton("连接浏览器直连打印机").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(browserPrinterMocks.connectBrowserPrinter).toHaveBeenCalledOnce()
  })

  it("keeps the device drawer open after chooser cancel and allows an immediate retry", async () => {
    browserPrinterMocks.connectBrowserPrinter
      .mockRejectedValueOnce(
        Object.assign(new Error("已取消选择蓝牙打印机。"), { code: "cancelled" as const })
      )
      .mockResolvedValueOnce({
        deviceId: "browser-printer-1",
        name: "Browser P2",
      })

    await renderApp(browserRuntimeContext)
    await openDeviceDrawer()

    await act(async () => {
      queryButton("连接浏览器直连打印机").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(document.body.textContent).toContain("设备与打印路径")
    expect(document.body.textContent).toContain("已取消连接")
    expect(document.body.textContent).toContain("可直接再次点击下方按钮重试。")

    await act(async () => {
      queryButton("连接浏览器直连打印机").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(browserPrinterMocks.connectBrowserPrinter).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain("Browser P2")
    expect(document.body.textContent).not.toContain("已取消连接")
  })

  it("keeps hard browser-direct failures inside the device drawer", async () => {
    browserPrinterMocks.connectBrowserPrinter.mockRejectedValueOnce(new Error("GATT 连接失败。"))

    await renderApp(browserRuntimeContext)
    await openDeviceDrawer()

    await act(async () => {
      queryButton("连接浏览器直连打印机").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(document.body.textContent).toContain("设备与打印路径")
    expect(document.body.textContent).toContain("连接失败")
    expect(document.body.textContent).toContain("GATT 连接失败。")

    await act(async () => {
      queryButton("关闭").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush()
    })

    expect(document.body.textContent).toContain("设备与打印路径")
    expect(document.body.textContent).not.toContain("连接失败")
  })

  it("shows a busy state while browser-direct connection is in flight", async () => {
    let resolveConnect: ((value: { deviceId: string; name: string }) => void) | null = null
    browserPrinterMocks.connectBrowserPrinter.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConnect = resolve
        })
    )

    await renderApp(browserRuntimeContext)
    await openDeviceDrawer()

    await act(async () => {
      queryButton("连接浏览器直连打印机").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(2)
    })

    expect(queryButton("连接中…").disabled).toBe(true)

    await act(async () => {
      resolveConnect?.({
        deviceId: "browser-printer-1",
        name: "Browser P2",
      })
      await flush(4)
    })

    expect(document.body.textContent).toContain("Browser P2")
    expect(queryButton("重新连接浏览器直连打印机").disabled).toBe(false)
  })

  it("clears temporary drawer feedback after the drawer is closed and reopened", async () => {
    browserPrinterMocks.connectBrowserPrinter.mockRejectedValueOnce(
      Object.assign(new Error("已取消选择蓝牙打印机。"), { code: "cancelled" as const })
    )

    await renderApp(browserRuntimeContext)
    await openDeviceDrawer()

    await act(async () => {
      queryButton("连接浏览器直连打印机").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(document.body.textContent).toContain("已取消连接")

    await act(async () => {
      queryButton("Close").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush()
    })

    expect(document.body.textContent).not.toContain("设备与打印路径")

    await openDeviceDrawer()

    expect(document.body.textContent).toContain("设备与打印路径")
    expect(document.body.textContent).not.toContain("已取消连接")
  })

  it("keeps service-api probe failures inside the device drawer", async () => {
    await renderApp(browserRuntimeContext)
    await openDeviceDrawer()

    await act(async () => {
      queryButton("探测设备").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(document.body.textContent).toContain("设备与打印路径")
    expect(document.body.textContent).toContain("探测失败")
    expect(document.body.textContent).toContain("先选择一个 service-api 打印机。")
  })

  it("renders the demo assistant scene from the selected preset", async () => {
    await renderApp(demoContext, undefined, "/?demo=true&preset=approval")

    // Opening the assistant must show the pinned preset scene.
    await act(async () => {
      const trigger = Array.from(document.querySelectorAll("button")).find(
        (button) => button.getAttribute("aria-label") === "打开助手"
      )
      trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(6)
    })
    await settleWorkbenchUi()

    expect(document.body.textContent).toContain("保存模板候选")
    expect(document.body.textContent).toContain("等待确认")
  })

  it("keeps the assistant page query when collapsing back to the panel", async () => {
    // A reload lands on the page with its query already in the URL, so the
    // page's own search is the only record of which scene it was showing.
    await renderApp(demoContext, undefined, "/assistant?demo=true&preset=approval")
    expect(document.body.textContent).toContain("等待确认")

    await act(async () => {
      queryLabelledButton("悬浮面板").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(6)
    })
    await settleWorkbenchUi()

    expect(window.location.pathname).toBe("/")
    expect(new URLSearchParams(window.location.search).get("preset")).toBe("approval")
    expect(document.body.textContent).toContain("等待确认")
  })

  it("carries the inventory scope onto the assistant page", async () => {
    // The page path has no inventory segment, so the scope the conversation
    // was started in cannot be re-derived from `/assistant`.
    await renderApp(demoContext, undefined, "/inventory/mat_demo_1?demo=true&preset=approval")

    await act(async () => {
      // The panel may already be open from an earlier test in this file; the
      // trigger only exists while it is closed.
      const trigger = Array.from(document.querySelectorAll("button")).find(
        (item) => item.getAttribute("aria-label") === "打开助手"
      )
      trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(6)
    })
    await settleWorkbenchUi()
    expect(document.body.textContent).toContain("库存 mat_demo_1")

    await act(async () => {
      queryLabelledButton("展开为整页").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(6)
    })
    await settleWorkbenchUi()

    expect(window.location.pathname).toBe("/assistant")
    expect(document.body.textContent).toContain("库存 mat_demo_1")
  })

  it("keeps demo mode on the formal app surface without touching hardware APIs", async () => {
    const demoClient: ApiClient = {
      async listTemplates() {
        return fallbackTemplates
      },
      async listPrinters() {
        return []
      },
      async probePrinter(input) {
        return {
          ok: true,
          printerId: input.printerId,
          printerName: input.printerName,
          stage: "complete",
          message: "成功仿真",
          log: [],
          timingsMs: {},
        }
      },
      async getSyncState() {
        return emptySyncState()
      },
      async mergeSyncState(state) {
        return state
      },
      async previewTemplate() {
        return { artifact: makeArtifact("artifact-demo-1") }
      },
      async previewCanvas() {
        return { artifact: makeArtifact("artifact-demo-canvas-1", "canvas-1", "canvas") }
      },
      async previewSafeText() {
        return { artifact: makeArtifact("artifact-demo-safe-1", "safe-text-label", "safe_text") }
      },
      async printArtifact() {
        return {
          id: "demo-job-1",
          status: "completed",
        }
      },
      async printTemplate() {
        return {
          preview: { artifact: makeArtifact("artifact-demo-1") },
          job: {
            id: "demo-template-1",
            status: "completed",
            artifactId: "artifact-demo-1",
            printerId: "demo-printer",
          },
        }
      },
      async printCanvas() {
        return {
          preview: { artifact: makeArtifact("artifact-demo-canvas-1", "canvas-1", "canvas") },
          job: {
            id: "demo-canvas-1",
            status: "completed",
            artifactId: "artifact-demo-canvas-1",
            printerId: "demo-printer",
          },
        }
      },
      async printSafeText() {
        return {
          preview: {
            artifact: makeArtifact("artifact-demo-safe-1", "safe-text-label", "safe_text"),
          },
          job: {
            id: "demo-safe-1",
            status: "completed",
            artifactId: "artifact-demo-safe-1",
            printerId: "demo-printer",
          },
        }
      },
      async readArtifactData(artifact) {
        return {
          preview: {
            kind: "data-url",
            dataUrl: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
          },
          packets: {
            artifactId: artifact.id,
            packetsJsonPath: "browser://packets",
            packets: ["AA=="],
            packetCount: 1,
            totalBytes: 1,
          },
        }
      },
    }

    await renderApp(demoContext, demoClient)

    expect(document.body.textContent).toContain("Demo mode")

    await act(async () => {
      const nav = document.querySelector("a[href='/templates']") as HTMLAnchorElement | null
      nav?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(1)
    })
    await settleWorkbenchUi()

    await act(async () => {
      queryButton("生成预览").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    await act(async () => {
      queryButton("直接打印").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(document.body.textContent).toContain("completed")
    expect(browserPrinterMocks.restoreBrowserPrinter).not.toHaveBeenCalled()
    expect(browserPrinterMocks.connectBrowserPrinter).not.toHaveBeenCalled()
    expect(browserPrinterMocks.printPreviewArtifact).not.toHaveBeenCalled()
  })

  it("keeps the source user-template working copy when saving as a new template", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const saved = await saveUserTemplate({
      name: "Source Template",
      document: {
        ...baseDraft,
        name: "Source Template",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    const unsavedDraft = structuredClone(saved.workingCopy.draft)
    unsavedDraft.name = "Source Template Draft"
    unsavedDraft.fields = unsavedDraft.fields.map((field, index) =>
      index === 0 ? { ...field, defaultValue: "Unsaved Receiver" } : field
    )
    await saveUserTemplateAutosave({
      templateId: saved.template.id,
      source: { kind: "user-template", templateId: saved.template.id },
      document: unsavedDraft,
      sourceVersionId: saved.version.id,
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=user-template&templateId=${saved.template.id}`
    )
    await flush(8)

    await act(async () => {
      queryButton("另存为").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const nameInput = document.querySelector<HTMLInputElement>('[role="dialog"] input')
    if (!nameInput) {
      throw new Error("Missing template name input")
    }
    const saveButton = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (button) => button.textContent?.includes("保存")
    )
    if (!saveButton) {
      throw new Error("Missing template name save button")
    }

    await act(async () => {
      nameInput.value = "Copied Template"
      nameInput.dispatchEvent(new Event("input", { bubbles: true }))
      saveButton.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const templates = await readUserTemplateHistory(saved.template.id)
    expect(templates?.autosaves).toHaveLength(1)

    const workingCopy = await loadWorkingCopy({
      kind: "user-template",
      templateId: saved.template.id,
    })
    expect(workingCopy?.draft.name).toBe("Source Template Draft")
  })

  it("uses imported package sample values for initial template rows", () => {
    const importedTemplate = {
      id: "imported-component",
      name: "Imported Component",
      description: "",
      width: 192,
      height: 96,
      fields: [
        {
          key: "part",
          label: "Part",
          required: false,
          defaultValue: "INA226",
          sampleValue: "INA219",
        },
      ],
    }

    expect(buildInputFromTemplate(importedTemplate)).toMatchObject({ part: "INA219" })
    expect(
      buildInputFromTemplate({
        ...importedTemplate,
        id: "shipping-compact",
      })
    ).toMatchObject({ part: "INA219" })
  })

  it("does not create an autosave when opening an unchanged user template", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const saved = await saveUserTemplate({
      name: "Stable Template",
      document: {
        ...baseDraft,
        name: "Stable Template",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=user-template&templateId=${saved.template.id}`
    )
    await flush(8)

    expect(document.body.textContent).toContain("用户模板：Stable Template")
    const history = await readUserTemplateHistory(saved.template.id)
    expect(history?.autosaves).toHaveLength(0)
  })

  it("locks canvas interactions until the new runtime generation finishes loading", () => {
    expect(
      isCanvasRuntimeDataReloading({
        loadedGeneration: 4,
        runtimeDataGeneration: 5,
        runtimeDataReplacementActive: false,
      })
    ).toBe(true)
    expect(
      isCanvasRuntimeDataReloading({
        loadedGeneration: 5,
        runtimeDataGeneration: 5,
        runtimeDataReplacementActive: true,
      })
    ).toBe(true)
    expect(
      isCanvasRuntimeDataReloading({
        loadedGeneration: 5,
        runtimeDataGeneration: 5,
        runtimeDataReplacementActive: false,
      })
    ).toBe(false)
  })

  it("does not persist user-template undo state into scratch draft storage", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const saved = await saveUserTemplate({
      name: "Undo Source",
      document: {
        ...baseDraft,
        name: "Undo Source",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    const savedDraftStorageKey = getDraftStorageKey("shipping-wide")
    expect(memoryStorage.getItem(savedDraftStorageKey)).toBeNull()

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=user-template&templateId=${saved.template.id}`
    )
    await flush(8)

    await act(async () => {
      queryButton("文本").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    await act(async () => {
      queryButton("撤销").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    expect(memoryStorage.getItem(savedDraftStorageKey)).toBeNull()
  })

  it("prefers synced scratch drafts over stale indexeddb working copies on startup", async () => {
    const preset = getPresetById("shipping-wide")
    const syncedDraft = createDraftFromPreset(preset)
    syncedDraft.name = "Synced scratch draft"
    window.localStorage.setItem(getDraftStorageKey(preset.id), JSON.stringify(syncedDraft))

    const staleDraft = structuredClone(syncedDraft)
    staleDraft.name = "Stale indexeddb draft"
    await saveUserTemplateAutosave({
      source: { kind: "scratch", presetId: preset.id },
      document: staleDraft,
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=scratch&presetId=${preset.id}`
    )
    await flush(8)

    expect(document.body.textContent).toContain("当前草稿：Synced scratch draft")
    expect(document.body.textContent).not.toContain("当前草稿：Stale indexeddb draft")
  })

  it("prefers synced preset-template drafts over stale indexeddb working copies on startup", async () => {
    const syncedDraft = createDraftFromPreset(getPresetById("ops-tag"))
    syncedDraft.presetId = "cable-tag"
    syncedDraft.source = { kind: "preset-template", presetId: "cable-tag" }
    syncedDraft.name = "Synced preset draft"
    const syncedDraftFirstElement = syncedDraft.elements[0]
    if (!syncedDraftFirstElement) {
      throw new Error("expected preset draft to include at least one element")
    }
    syncedDraft.elements = [
      ...syncedDraft.elements,
      { ...syncedDraftFirstElement, id: "extra-text" },
    ]
    window.localStorage.setItem(getDraftStorageKey("cable-tag"), JSON.stringify(syncedDraft))

    const staleDraft = structuredClone(syncedDraft)
    staleDraft.name = "Stale preset draft"
    staleDraft.elements = staleDraft.elements.slice(0, -1)
    await saveUserTemplateAutosave({
      source: { kind: "preset-template", presetId: "cable-tag" },
      document: staleDraft,
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      "/canvas?source=preset-template&templateId=cable-tag"
    )
    await flush(8)

    expect(document.body.textContent).toContain("系统模板：Synced preset draft")
    expect(document.body.textContent).not.toContain("系统模板：Stale preset draft")
  })

  it("uses the cached user-template working copy before the async draft load settles", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const textElement = baseDraft.elements.find((element) => element.kind === "text")
    if (!textElement) {
      throw new Error("expected shipping-wide preset to include a text element")
    }
    const boundDraft = toggleElementBinding(baseDraft, textElement.id, true)
    const saved = await saveUserTemplate({
      name: "Async Preview",
      document: {
        ...boundDraft,
        name: "Async Preview",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    const loadPromise = beginHoldingUserTemplateLoad()
    const originalLoadWorkingCopy = userTemplateStoreModule.loadWorkingCopy
    const loadWorkingCopySpy = vi.spyOn(userTemplateStoreModule, "loadWorkingCopy")
    loadWorkingCopySpy.mockImplementation(async (source) => {
      if (source.kind === "user-template" && source.templateId === saved.template.id) {
        await loadPromise
      }
      return originalLoadWorkingCopy(source)
    })

    try {
      await renderApp(browserRuntimeContext, undefined, "/templates")
      await flush(2)

      await act(async () => {
        const targetCard = Array.from(document.querySelectorAll(".tm-template-card")).find((item) =>
          item.textContent?.includes("Async Preview")
        ) as HTMLElement | undefined
        const surface = targetCard?.querySelector(
          ".tm-template-card__surface"
        ) as HTMLButtonElement | null
        surface?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
        await flush(1)
      })

      expect(queryButton("生成预览").disabled).toBe(false)
      expect(document.body.textContent).not.toContain("正在读取本地模板草稿。")

      await act(async () => {
        queryButton("生成预览").dispatchEvent(new MouseEvent("click", { bubbles: true }))
        await flush(8)
      })

      expect(browserPayloadMocks.materializeBrowserArtifactData).toHaveBeenCalled()

      releaseHeldUserTemplateLoad()
      await flush(8)
    } finally {
      releaseHeldUserTemplateLoad()
      vi.restoreAllMocks()
    }
  })

  it("persists grid and snap toggles into the user-template working copy", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const saved = await saveUserTemplate({
      name: "Assist Settings",
      document: {
        ...baseDraft,
        name: "Assist Settings",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=user-template&templateId=${saved.template.id}`
    )
    await flush(8)

    const gridButton = queryButton("网格")
    const contextMenuEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    })
    gridButton.dispatchEvent(contextMenuEvent)
    await act(async () => {
      await flush(4)
    })
    expect(contextMenuEvent.defaultPrevented).toBe(true)
    expect(gridButton.getAttribute("aria-pressed")).toBe("true")
    queryButton("2mm").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await act(async () => {
      await flush(4)
    })

    const snapContextMenuEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    })
    queryButton("吸附").dispatchEvent(snapContextMenuEvent)
    await act(async () => {
      await flush(4)
    })
    expect(snapContextMenuEvent.defaultPrevented).toBe(true)
    queryButton("1/2 格").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await act(async () => {
      await flush(4)
    })

    await act(async () => {
      queryButton("文本").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })
    await act(async () => {
      queryButton("撤销").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })
    const afterUndo = await loadWorkingCopy({
      kind: "user-template",
      templateId: saved.template.id,
    })
    expect(afterUndo?.draft.editor.gridSize).toBe(2)
    expect(afterUndo?.draft.editor.snapStep).toBe(0.5)

    await act(async () => {
      gridButton.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    queryButton("吸附").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))
    await act(async () => {
      await flush(4)
    })
    queryButton("1/4 格").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await act(async () => {
      await flush(4)
    })

    await act(async () => {
      queryButton("吸附").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(4)
    })

    const workingCopy = await loadWorkingCopy({
      kind: "user-template",
      templateId: saved.template.id,
    })
    expect(workingCopy?.draft.editor.gridEnabled).toBe(false)
    expect(workingCopy?.draft.editor.gridSize).toBe(2)
    expect(workingCopy?.draft.editor.snapEnabled).toBe(false)
    expect(workingCopy?.draft.editor.snapStep).toBe(0.25)
  })

  it("normalizes transformed element geometry without changing freeform dimensions", () => {
    const rect: CanvasDraftElement = {
      id: "rect-1",
      kind: "rect",
      x: 3.7,
      y: 6.2,
      width: 28.9,
      height: 10.9,
      strokeWidth: 0.25,
      fill: "none",
      stroke: "#111111",
      radius: 20,
      rotation: 17,
      meta: { name: "Rect", visible: true, locked: false },
    }

    expect(normalizeTransformedElementGeometry(rect)).toMatchObject({
      x: 3.7,
      y: 6.2,
      width: 28.9,
      height: 10.9,
      radius: 5.45,
      rotation: 17,
    })

    const text: CanvasDraftElement = {
      id: "text-1",
      kind: "text",
      x: 1.4,
      y: 2.6,
      width: 24.1,
      height: 11.9,
      fontSize: 4.4,
      fontFamily: "arial",
      lineHeight: 1.2,
      fontWeight: "bold",
      align: "left",
      verticalAlign: "top",
      stretchXGrow: false,
      stretchXShrink: false,
      stretchYGrow: false,
      stretchYShrink: false,
      autoWrap: true,
      adaptiveFontSize: false,
      verticalText: false,
      value: "20kΩ",
      rotation: 13,
      meta: { name: "Text", visible: true, locked: false },
    }

    expect(normalizeTransformedElementGeometry(text)).toMatchObject({
      x: 1.4,
      y: 2.6,
      width: 24.1,
      height: 11.9,
      fontSize: 4.4,
      rotation: 13,
    })
  })

  it("keeps a restored saved version as the current working copy after reopening", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const firstSave = await saveUserTemplate({
      name: "Restore Target",
      document: {
        ...baseDraft,
        name: "Restore Target",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    const secondDraft = structuredClone(firstSave.workingCopy.draft)
    secondDraft.name = "Restore Target v2"
    await saveUserTemplate({
      name: "Restore Target v2",
      templateId: firstSave.template.id,
      sourceVersionId: firstSave.version.id,
      document: secondDraft,
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=user-template&templateId=${firstSave.template.id}&panel=versions`
    )
    await flush(8)

    await act(async () => {
      const savedVersionButton = Array.from(
        document.querySelectorAll(".tm-version-list__item")
      ).find((item) => item.textContent?.includes(firstSave.version.label)) as
        | HTMLButtonElement
        | undefined
      savedVersionButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    await act(async () => {
      queryButton("恢复").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const workingCopy = await loadWorkingCopy({
      kind: "user-template",
      templateId: firstSave.template.id,
    })
    expect(workingCopy?.draft.name).toBe("Restore Target")
    expect(workingCopy?.baseVersionId).toBe(firstSave.version.id)

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=user-template&templateId=${firstSave.template.id}`
    )
    await flush(8)

    expect(document.body.textContent).toContain("用户模板：Restore Target")
    expect(document.body.textContent).not.toContain("用户模板：Restore Target v2")

    const workingCopyAfterReopen = await loadWorkingCopy({
      kind: "user-template",
      templateId: firstSave.template.id,
    })
    expect(workingCopyAfterReopen?.draft.name).toBe("Restore Target")
  })

  it("safely ignores version restore when data replacement has started", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const firstSave = await saveUserTemplate({
      name: "Fenced Restore",
      document: {
        ...baseDraft,
        name: "Fenced Restore",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })
    const secondDraft = structuredClone(firstSave.workingCopy.draft)
    secondDraft.name = "Fenced Restore v2"
    await saveUserTemplate({
      name: secondDraft.name,
      templateId: firstSave.template.id,
      sourceVersionId: firstSave.version.id,
      document: secondDraft,
    })
    const invalidateSpy = vi
      .spyOn(userTemplateStoreModule, "invalidateCanvasDraftGeneration")
      .mockRejectedValueOnce(new RuntimeDataSourceChangedError())

    try {
      await renderApp(
        browserRuntimeContext,
        undefined,
        `/canvas?source=user-template&templateId=${firstSave.template.id}&panel=versions`
      )
      await flush(8)

      await act(async () => {
        const savedVersionButton = Array.from(
          document.querySelectorAll(".tm-version-list__item")
        ).find((item) => item.textContent?.includes(firstSave.version.label)) as
          | HTMLButtonElement
          | undefined
        savedVersionButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
        await flush(8)
      })

      await act(async () => {
        queryButton("恢复").dispatchEvent(new MouseEvent("click", { bubbles: true }))
        await flush(8)
      })

      await expect(
        loadWorkingCopy({ kind: "user-template", templateId: firstSave.template.id })
      ).resolves.toMatchObject({ draft: { name: "Fenced Restore v2" } })
    } finally {
      invalidateSpy.mockRestore()
    }
  })

  it("blocks routed canvas interactions until the requested preset-template draft loads", async () => {
    const loadPromise = beginHoldingUserTemplateLoad()
    const originalLoadWorkingCopy = userTemplateStoreModule.loadWorkingCopy
    const loadWorkingCopySpy = vi.spyOn(userTemplateStoreModule, "loadWorkingCopy")
    loadWorkingCopySpy.mockImplementation(async (source) => {
      if (source.kind === "preset-template" && source.presetId === "cable-tag") {
        await loadPromise
      }
      return originalLoadWorkingCopy(source)
    })

    try {
      await renderApp(
        browserRuntimeContext,
        undefined,
        "/canvas?source=preset-template&templateId=cable-tag"
      )
      await flush(1)

      expect(document.body.textContent).toContain("正在读取画布")
      expect(queryButton("保存").disabled).toBe(true)
      expect(queryButton("另存为").disabled).toBe(true)
      expect(queryButton("重置草稿").disabled).toBe(true)
      expect(document.body.textContent).not.toContain("可编辑文本")

      releaseHeldUserTemplateLoad()
      await flush(8)
    } finally {
      releaseHeldUserTemplateLoad()
      vi.restoreAllMocks()
    }
  })

  it("surfaces route load failures instead of falling back to an unrelated draft", async () => {
    const originalLoadWorkingCopy = userTemplateStoreModule.loadWorkingCopy
    const loadWorkingCopySpy = vi.spyOn(userTemplateStoreModule, "loadWorkingCopy")
    loadWorkingCopySpy.mockImplementation(async (source) => {
      if (source.kind === "preset-template" && source.presetId === "cable-tag") {
        throw new Error("missing requested draft")
      }
      return originalLoadWorkingCopy(source)
    })

    try {
      await renderApp(
        browserRuntimeContext,
        undefined,
        "/canvas?source=preset-template&templateId=cable-tag"
      )
      await flush(8)

      expect(document.body.textContent).toContain("missing requested draft")
      expect(document.body.textContent).not.toContain("快递单宽版")
      expect(document.body.textContent).not.toContain("系统模板：Cable Tag")
    } finally {
      vi.restoreAllMocks()
    }
  })

  it("keeps scratch reset cleared across reload", async () => {
    const preset = getPresetById("shipping-wide")
    const syncedDraft = createDraftFromPreset(preset)
    syncedDraft.name = "Changed scratch"
    const syncedDraftFirstElement = syncedDraft.elements[0]
    if (!syncedDraftFirstElement) {
      throw new Error("expected scratch draft to include at least one element")
    }
    syncedDraft.elements = [
      ...syncedDraft.elements,
      { ...syncedDraftFirstElement, id: "extra-text" },
    ]
    window.localStorage.setItem(getDraftStorageKey(preset.id), JSON.stringify(syncedDraft))
    await saveUserTemplateAutosave({
      source: { kind: "scratch", presetId: preset.id },
      document: syncedDraft,
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=scratch&presetId=${preset.id}`
    )
    await flush(8)

    await act(async () => {
      queryButton("重置草稿").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    expect(window.localStorage.getItem(getDraftStorageKey(preset.id))).toBeNull()

    await renderApp(
      browserRuntimeContext,
      undefined,
      `/canvas?source=scratch&presetId=${preset.id}`
    )
    await flush(8)

    expect(document.body.textContent).toContain("当前草稿：快递单宽版")
    expect(document.body.textContent).not.toContain("当前草稿：Changed scratch")
  })

  it("keeps preset-template reset cleared across reload", async () => {
    const presetDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    presetDraft.presetId = "cable-tag"
    presetDraft.source = { kind: "preset-template", presetId: "cable-tag" }
    presetDraft.name = "Changed preset copy"
    window.localStorage.setItem(getDraftStorageKey("cable-tag"), JSON.stringify(presetDraft))
    await saveUserTemplateAutosave({
      source: { kind: "preset-template", presetId: "cable-tag" },
      document: presetDraft,
    })

    await renderApp(
      browserRuntimeContext,
      undefined,
      "/canvas?source=preset-template&templateId=cable-tag"
    )
    await flush(8)

    await act(async () => {
      queryButton("重置草稿").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    expect(window.localStorage.getItem(getDraftStorageKey("cable-tag"))).toBeNull()

    await renderApp(
      browserRuntimeContext,
      undefined,
      "/canvas?source=preset-template&templateId=cable-tag"
    )
    await flush(8)

    expect(document.body.textContent).toContain("系统模板：Cable Tag")
    expect(document.body.textContent).not.toContain("系统模板：Changed preset copy")
  })

  it("records recent template usage when previewing a user template row", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const saved = await saveUserTemplate({
      name: "Recent User Template",
      description: "User template recent activity",
      document: {
        ...baseDraft,
        name: "Recent User Template",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    await act(async () => {
      const targetCard = Array.from(document.querySelectorAll(".tm-template-card")).find((item) =>
        item.textContent?.includes("Recent User Template")
      ) as HTMLElement | undefined
      const surface = targetCard?.querySelector(
        ".tm-template-card__surface"
      ) as HTMLButtonElement | null
      surface?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    await act(async () => {
      queryButton("生成预览").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const recent = loadRecentActivity()
    expect(recent.templates[0]?.id).toBe(saved.template.id)
    expect(recent.templates[0]?.name).toBe("Recent User Template")
  })

  it("opens the large-grid template menu from the bottom-right icon trigger", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    await saveUserTemplate({
      name: "Grid Menu Trigger",
      document: {
        ...baseDraft,
        name: "Grid Menu Trigger",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    const trigger = document.querySelector(
      "button[aria-label='Grid Menu Trigger 更多操作']"
    ) as HTMLButtonElement | null
    expect(trigger).not.toBeNull()

    await act(async () => {
      trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const menu = document.querySelector("[role='menu']") as HTMLElement | null
    expect(menu).not.toBeNull()
    expect(menu?.textContent).toContain("编辑")
    expect(menu?.textContent).toContain("重命名")
    expect(menu?.textContent).toContain("归档")
  })

  it("opens the template menu on touch long press without relying on the native context menu", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    await saveUserTemplate({
      name: "Touch Long Press",
      document: {
        ...baseDraft,
        name: "Touch Long Press",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    const targetCard = Array.from(document.querySelectorAll(".tm-template-card")).find((item) =>
      item.textContent?.includes("Touch Long Press")
    ) as HTMLElement | undefined
    const surface = targetCard?.querySelector(
      ".tm-template-card__surface"
    ) as HTMLButtonElement | null
    if (!surface) {
      throw new Error("missing template-card surface for long press test")
    }

    await act(async () => {
      dispatchPointerLikeEvent(surface, "pointerdown", {
        pointerId: 7,
        pointerType: "touch",
        button: 0,
        clientX: 264,
        clientY: 332,
        isPrimary: true,
      })
      await vi.advanceTimersByTimeAsync(421)
      await flush(8)
    })

    const menu = document.querySelector("[role='menu']") as HTMLElement | null
    expect(menu).not.toBeNull()
    expect(menu?.textContent).toContain("重命名")
    expect(menu?.textContent).toContain("归档")

    await act(async () => {
      dispatchPointerLikeEvent(surface, "pointerup", {
        pointerId: 7,
        pointerType: "touch",
        button: 0,
        clientX: 264,
        clientY: 332,
        isPrimary: true,
      })
      surface.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    expect(document.querySelector("[role='menu']")).not.toBeNull()
  })

  it("archives the active user template, clears selection when the group empties, and supports undo", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    await saveUserTemplate({
      name: "Undo Archive",
      description: "Archive this user template",
      document: {
        ...baseDraft,
        name: "Undo Archive",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    const targetCard = Array.from(document.querySelectorAll(".tm-template-card")).find((item) =>
      item.textContent?.includes("Undo Archive")
    ) as HTMLElement | undefined

    await act(async () => {
      const surface = targetCard?.querySelector(
        ".tm-template-card__surface"
      ) as HTMLButtonElement | null
      surface?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    await act(async () => {
      targetCard?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          clientX: 320,
          clientY: 320,
        })
      )
      await flush(8)
    })

    await act(async () => {
      queryButton("归档").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const archivedUserGroup = queryTemplateGroup("我的模板")
    expect(archivedUserGroup.querySelectorAll(".tm-template-card")).toHaveLength(0)
    expect(document.body.textContent).toContain("已归档模板")
    expect(document.body.textContent).toContain("Undo Archive")
    expect(queryButton("生成预览").disabled).toBe(true)
    expect(document.body.textContent).toContain("先选择模板后查看预览与打印。")

    await act(async () => {
      queryButton("撤销").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const restoredUserGroup = queryTemplateGroup("我的模板")
    expect(restoredUserGroup.querySelectorAll(".tm-template-card")).toHaveLength(1)
    expect(restoredUserGroup.textContent).toContain("Undo Archive")
    expect(document.body.textContent).not.toContain("已归档模板")
  })

  it("keeps template-card previews fitted to the full canvas content when text exceeds its frame", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("ops-tag"))
    const firstText = baseDraft.elements.find(
      (element): element is Extract<CanvasDraftElement, { kind: "text" }> => element.kind === "text"
    )
    if (!firstText) {
      throw new Error("missing text element for preview overflow test")
    }

    await saveUserTemplate({
      name: "Preview Overflow",
      document: {
        ...baseDraft,
        name: "Preview Overflow",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
        elements: [
          {
            ...firstText,
            x: -2,
            y: 2,
            width: 11,
            height: 15.5,
            fontSize: 7.1,
            maxLines: 3,
            autoWrap: false,
            adaptiveFontSize: false,
            value: "20kΩ\n厚膜电阻 0402\n50V 1/4W NGC",
            meta: { ...firstText.meta, name: "预览溢出文本" },
          },
        ],
      },
    })

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    const targetCard = Array.from(document.querySelectorAll(".tm-template-card")).find((item) =>
      item.textContent?.includes("Preview Overflow")
    ) as HTMLElement | undefined
    const image = targetCard?.querySelector(".tm-template-card__image") as HTMLImageElement | null
    if (!image) {
      throw new Error("missing template preview image")
    }

    const svgMarkup = decodeSvgDataUrlMarkup(image.src)
    const viewBox = svgMarkup.match(/viewBox="([^"]+)"/)?.[1]
    if (!viewBox) {
      throw new Error("missing preview viewBox")
    }

    const [left, top, width, height] = viewBox.split(/\s+/).map(Number)
    expect(svgMarkup).toContain('overflow="visible"')
    expect(svgMarkup).not.toContain('overflow="hidden"')
    expect(left).toBeLessThan(0)
    expect(top).toBe(0)
    expect(width).toBeGreaterThan(240)
    expect(height).toBeGreaterThan(160)
  })

  it("renames a user template from the template actions menu", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    await saveUserTemplate({
      name: "Rename Me",
      description: "Rename from templates page",
      document: {
        ...baseDraft,
        name: "Rename Me",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    await act(async () => {
      const targetCard = Array.from(document.querySelectorAll(".tm-template-card")).find((item) =>
        item.textContent?.includes("Rename Me")
      ) as HTMLElement | undefined
      targetCard?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          clientX: 280,
          clientY: 320,
        })
      )
      await flush(8)
    })

    await act(async () => {
      queryButton("重命名").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const dialog = document.querySelector("[role='dialog']") as HTMLElement | null
    const input = dialog?.querySelector("input") as HTMLInputElement | null
    expect(input?.value).toBe("Rename Me")

    await act(async () => {
      if (!input) {
        throw new Error("missing rename input")
      }
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
      descriptor?.set?.call(input, "Renamed Template")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await flush(4)
    })

    await act(async () => {
      const saveButton = Array.from(dialog?.querySelectorAll("button") ?? []).find((item) =>
        item.textContent?.includes("保存")
      ) as HTMLButtonElement | undefined
      saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const userGroup = queryTemplateGroup("我的模板")
    expect(userGroup.textContent).toContain("Renamed Template")
    expect(userGroup.textContent).not.toContain("Rename Me")
  })

  it("restores archived templates from /system without dropping saved history or autosaves", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const firstSave = await saveUserTemplate({
      name: "System Restore",
      document: {
        ...baseDraft,
        name: "System Restore",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    const secondDraft = structuredClone(firstSave.workingCopy.draft)
    secondDraft.name = "System Restore v2"
    const secondSave = await saveUserTemplate({
      name: secondDraft.name,
      templateId: firstSave.template.id,
      sourceVersionId: firstSave.version.id,
      document: secondDraft,
    })

    const autosaveDraft = structuredClone(secondSave.workingCopy.draft)
    autosaveDraft.name = "System Restore autosave"
    await saveUserTemplateAutosave({
      templateId: firstSave.template.id,
      source: { kind: "user-template", templateId: firstSave.template.id },
      document: autosaveDraft,
      sourceVersionId: secondSave.version.id,
    })

    await archiveUserTemplate(firstSave.template.id)

    await renderApp(browserRuntimeContext, undefined, "/system")
    await flush(8)

    expect(document.body.textContent).toContain("模板归档")
    expect(document.body.textContent).toContain("System Restore")

    await act(async () => {
      queryButton("恢复模板").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    const restoredHistory = await readUserTemplateHistory(firstSave.template.id)
    expect(restoredHistory?.saved).toHaveLength(2)
    expect(restoredHistory?.autosaves).toHaveLength(1)

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    const userGroup = queryTemplateGroup("我的模板")
    expect(userGroup.textContent).toContain("System Restore")
  })

  it("purges archived templates from /system", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("ops-tag"))
    const saved = await saveUserTemplate({
      name: "System Purge",
      document: {
        ...baseDraft,
        name: "System Purge",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    await archiveUserTemplate(saved.template.id)

    await renderApp(browserRuntimeContext, undefined, "/system")
    await flush(8)

    expect(document.body.textContent).toContain("System Purge")

    await act(async () => {
      queryButton("彻底删除").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    expect(await readUserTemplateHistory(saved.template.id)).toBeNull()
    expect(
      await loadWorkingCopy({
        kind: "user-template",
        templateId: saved.template.id,
      })
    ).toBeNull()
    expect(document.body.textContent).not.toContain("System Purge")
  })

  it("builds /templates columns from the user-template working copy schema", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const textElement = baseDraft.elements.find((element) => element.kind === "text")
    if (!textElement) {
      throw new Error("expected shipping-wide preset to include a text element")
    }
    const boundDraft = toggleElementBinding(baseDraft, textElement.id, true)
    const saved = await saveUserTemplate({
      name: "Schema Current",
      document: {
        ...boundDraft,
        name: "Schema Current",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    const updatedWorkingCopy = structuredClone(saved.workingCopy.draft)
    updatedWorkingCopy.fields = updatedWorkingCopy.fields.map((field, index) =>
      index === 0 ? { ...field, label: "收件人（当前草稿）" } : field
    )

    await replaceUserTemplateWorkingCopy({
      templateId: saved.template.id,
      source: { kind: "user-template", templateId: saved.template.id },
      document: updatedWorkingCopy,
      sourceVersionId: saved.version.id,
    })

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    await act(async () => {
      const targetCard = Array.from(document.querySelectorAll(".tm-template-card")).find((item) =>
        item.textContent?.includes("Schema Current")
      ) as HTMLElement | undefined
      const surface = targetCard?.querySelector(
        ".tm-template-card__surface"
      ) as HTMLButtonElement | null
      surface?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    expect(document.body.textContent).toContain("收件人（当前草稿）")
  })

  it("previews user templates from the persisted working copy instead of the last saved version", async () => {
    const baseDraft = createDraftFromPreset(getPresetById("shipping-wide"))
    const textElement = baseDraft.elements.find((element) => element.kind === "text")
    if (!textElement) {
      throw new Error("expected shipping-wide preset to include a text element")
    }
    const boundDraft = toggleElementBinding(baseDraft, textElement.id, true)
    const saved = await saveUserTemplate({
      name: "Preview Current",
      document: {
        ...boundDraft,
        name: "Preview Current",
        source: { kind: "user-template", templateId: "seed-will-be-replaced" },
      },
    })

    const updatedWorkingCopy = structuredClone(saved.workingCopy.draft)
    updatedWorkingCopy.fields = updatedWorkingCopy.fields.map((field, index) =>
      index === 0 ? { ...field, defaultValue: "Current Working Copy" } : field
    )

    await replaceUserTemplateWorkingCopy({
      templateId: saved.template.id,
      source: { kind: "user-template", templateId: saved.template.id },
      document: updatedWorkingCopy,
      sourceVersionId: saved.version.id,
    })

    await renderApp(browserRuntimeContext, undefined, "/templates")
    await flush(8)

    await act(async () => {
      const targetCard = Array.from(document.querySelectorAll(".tm-template-card")).find((item) =>
        item.textContent?.includes("Preview Current")
      ) as HTMLElement | undefined
      const surface = targetCard?.querySelector(
        ".tm-template-card__surface"
      ) as HTMLButtonElement | null
      surface?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    await act(async () => {
      queryButton("生成预览").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await flush(8)
    })

    expect(browserPayloadMocks.materializeBrowserArtifactData).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "canvas",
        canvas: expect.objectContaining({
          elements: expect.arrayContaining([
            expect.objectContaining({
              kind: "text",
              value: "Current Working Copy",
            }),
          ]),
        }),
      })
    )
  })
})
