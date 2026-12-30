// @vitest-environment jsdom

import type { InventoryDirectorySnapshot } from "@tuckmark/inventory"
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { RuntimeStoreSnapshot } from "./runtime-store-contract.js"

const handleStoreMocks = vi.hoisted(() => ({
  clearStoredDataDirectoryHandle: vi.fn(),
  loadStoredDataDirectoryHandle: vi.fn(),
  saveDataDirectoryHandle: vi.fn(),
  supportsDirectoryHandles: vi.fn(() => true),
}))

const runtimeStoreMocks = vi.hoisted(() => ({
  exportRuntimeSnapshot: vi.fn(),
  rebindRuntimeStoreForDataDirectoryChange: vi.fn(),
  replaceRuntimeSnapshot: vi.fn(),
}))

vi.mock("./data-directory-handle-store.js", () => handleStoreMocks)
vi.mock("./user-template-store.js", () => runtimeStoreMocks)

import {
  clearEphemeralCanvasDrafts,
  listEphemeralCanvasDrafts,
  recordEphemeralCanvasDraft,
} from "./canvas-draft-ephemeral.js"
import {
  createDraftFromPreset,
  getPresetById,
  loadStoredDraftDocument,
  persistDraftDocument,
} from "./canvas-editor-model.js"
import {
  attachDataDirectory,
  createManualBackup,
  detachDataDirectory,
  exportRuntimeArchive,
  getDataDirectoryStatus,
  importRuntimeArchive,
  inspectConfiguredBackup,
  inspectImportArchiveFile,
  listBackupEntries,
  loadConfiguredDataDirectoryHandle,
  pickDataDirectory,
  readRuntimeSnapshotFromDirectoryHandle,
  restoreConfiguredBackup,
  restoreRuntimeFromConfiguredDirectoryIfNeeded,
  setDataDirectoryRuntimeMode,
  syncConfiguredDataDirectory,
} from "./data-directory-service.js"
import {
  readBrowserLocalInventorySnapshot,
  writeBrowserLocalInventorySnapshot,
} from "./inventory-browser-storage.js"

function createMemoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() {
      return entries.size
    },
    clear() {
      entries.clear()
    },
    getItem(key) {
      return entries.get(key) ?? null
    },
    key(index) {
      return Array.from(entries.keys())[index] ?? null
    },
    removeItem(key) {
      entries.delete(key)
    },
    setItem(key, value) {
      entries.set(key, value)
    },
  }
}

function installLocalStorage(storage: Storage): void {
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(window, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  })
}

function createSnapshot(args: {
  templateIds: string[]
  versionCount: number
  workingCopyCount: number
  updatedAt: string | null
}): RuntimeStoreSnapshot {
  const templates = args.templateIds.map((id) => ({
    id,
    name: id,
    description: "",
    width: 30,
    height: 20,
    createdAt: "2026-07-17T07:00:00.000Z",
    updatedAt: args.updatedAt ?? "2026-07-17T07:00:00.000Z",
    currentVersionId: `version-${id}-1`,
    fieldOrder: [],
  }))
  const versions = Array.from({ length: args.versionCount }, (_, index) => {
    const templateId =
      args.templateIds[index % Math.max(args.templateIds.length, 1)] ?? "template-a"
    return {
      id: `version-${templateId}-${index + 1}`,
      templateId,
      version: index + 1,
      kind: "saved" as const,
      createdAt: args.updatedAt ?? "2026-07-17T07:00:00.000Z",
      label: `Version ${index + 1}`,
      sourceVersionId: undefined,
      document: {
        version: 1 as const,
        id: `draft-${templateId}-${index + 1}`,
        presetId: templateId,
        name: templateId,
        width: 240,
        height: 160,
        elements: [],
        fields: [],
        source: { kind: "user-template" as const, templateId },
        templateId,
        lastSavedAt: args.updatedAt ?? "2026-07-17T07:00:00.000Z",
        editor: {
          gridEnabled: true,
          gridSize: 1 as const,
          snapEnabled: true,
          snapStep: 1 as const,
        },
      },
    }
  })
  const workingCopies = Array.from({ length: args.workingCopyCount }, (_, index) => {
    const templateId =
      args.templateIds[index % Math.max(args.templateIds.length, 1)] ?? "template-a"
    return {
      sourceKey: `user:${templateId}:${index + 1}`,
      source: { kind: "user-template" as const, templateId },
      templateId,
      updatedAt: args.updatedAt ?? "2026-07-17T07:00:00.000Z",
      baseVersionId: versions[index]?.id,
      draft: {
        version: 1 as const,
        id: `working-${templateId}-${index + 1}`,
        presetId: templateId,
        name: templateId,
        width: 240,
        height: 160,
        elements: [],
        fields: [],
        source: { kind: "user-template" as const, templateId },
        templateId,
        lastSavedAt: args.updatedAt ?? "2026-07-17T07:00:00.000Z",
        editor: {
          gridEnabled: true,
          gridSize: 1 as const,
          snapEnabled: true,
          snapStep: 1 as const,
        },
      },
    }
  })
  return {
    schema: "tuckmark.runtime-export.v1",
    exportedAt: "2026-07-17T07:00:00.000Z",
    snapshotUpdatedAt: args.updatedAt,
    settings: {
      version: 2,
      updatedAt: args.updatedAt ?? "1970-01-01T00:00:00.000Z",
      documentDefaults: {
        paperType: "continuous",
        threshold: 150,
      },
      printerModelPresets: {},
      printerDeviceCalibrations: {},
      permissionNudgeSeen: true,
      showTextBoundingBoxes: false,
    },
    templates,
    versions,
    workingCopies,
  }
}

interface DirectoryEntries {
  [key: string]: string | Uint8Array | DirectoryEntries
}

function createNotFoundError(message: string): Error {
  return Object.assign(new Error(message), { name: "NotFoundError" })
}

function createDirectoryHandle(
  name: string,
  tree: DirectoryEntries,
  permission: PermissionState = "granted"
): FileSystemDirectoryHandle {
  const createFile = (fileName: string, directory: DirectoryEntries): FileSystemFileHandle =>
    ({
      kind: "file",
      name: fileName,
      async getFile() {
        const content = directory[fileName]
        if (typeof content !== "string" && !(content instanceof Uint8Array)) {
          throw createNotFoundError(`Missing file: ${fileName}`)
        }
        const bytes = typeof content === "string" ? strToU8(content) : content
        return {
          name: fileName,
          size: bytes.byteLength,
          lastModified: 0,
          async text() {
            return typeof content === "string" ? content : new TextDecoder().decode(bytes)
          },
          async arrayBuffer() {
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
          },
        } as File
      },
      async createWritable() {
        return {
          async write(value: string | ArrayBuffer | Uint8Array) {
            if (typeof value === "string") {
              directory[fileName] = value
            } else if (value instanceof Uint8Array) {
              directory[fileName] = new Uint8Array(value)
            } else {
              directory[fileName] = new Uint8Array(value)
            }
          },
          async close() {},
        } as FileSystemWritableFileStream
      },
    }) as FileSystemFileHandle

  const createDirectory = (
    directoryName: string,
    value: DirectoryEntries
  ): FileSystemDirectoryHandle =>
    ({
      kind: "directory",
      name: directoryName,
      async *values() {
        for (const [entryName, entryValue] of Object.entries(value)) {
          if (typeof entryValue === "string" || entryValue instanceof Uint8Array) {
            yield createFile(entryName, value)
            continue
          }
          yield createDirectory(entryName, entryValue)
        }
      },
      async getDirectoryHandle(entryName: string, options?: FileSystemGetDirectoryOptions) {
        let next = value[entryName]
        if (next === undefined && options?.create) {
          next = {}
          value[entryName] = next
        }
        if (!next || typeof next === "string" || next instanceof Uint8Array) {
          throw createNotFoundError(`Missing directory: ${entryName}`)
        }
        return createDirectory(entryName, next)
      },
      async getFileHandle(entryName: string, options?: FileSystemGetFileOptions) {
        let next = value[entryName]
        if (next === undefined && options?.create) {
          next = ""
          value[entryName] = next
        }
        if (typeof next !== "string" && !(next instanceof Uint8Array)) {
          throw createNotFoundError(`Missing file: ${entryName}`)
        }
        return createFile(entryName, value)
      },
      async removeEntry(entryName: string) {
        delete value[entryName]
      },
      async queryPermission() {
        return permission
      },
      async requestPermission() {
        return permission
      },
    }) as FileSystemDirectoryHandle
  return createDirectory(name, tree)
}

function snapshotToDirectoryTree(snapshot: RuntimeStoreSnapshot): DirectoryEntries {
  const templates = Object.fromEntries(
    snapshot.templates.map((template) => [
      template.id,
      {
        "template.json": JSON.stringify(template),
        versions: Object.fromEntries(
          snapshot.versions
            .filter((version) => version.templateId === template.id)
            .map((version) => [`${version.id}.json`, JSON.stringify(version)])
        ),
        "working-copy.json": JSON.stringify(
          snapshot.workingCopies.find(
            (entry) => entry.source.kind === "user-template" && entry.templateId === template.id
          ) ?? null
        ),
      },
    ])
  )

  for (const [, directory] of Object.entries(templates)) {
    if ((directory as { "working-copy.json": string | null })["working-copy.json"] === "null") {
      delete (directory as { "working-copy.json"?: string })["working-copy.json"]
    }
    if (Object.keys((directory as { versions: Record<string, string> }).versions).length === 0) {
      delete (directory as { versions?: Record<string, string> }).versions
    }
  }

  const drafts = Object.fromEntries(
    snapshot.workingCopies
      .filter((entry) => entry.source.kind !== "user-template")
      .map((entry) => {
        const directory = entry.source.kind === "scratch" ? "scratch" : "preset-template"
        const ref =
          entry.source.kind === "user-template" ? entry.source.templateId : entry.source.presetId
        return [`${directory}/${ref}.json`, JSON.stringify(entry)]
      })
  )

  const draftTree: DirectoryEntries = {}
  for (const [path, value] of Object.entries(drafts)) {
    const [section, fileName] = path.split("/")
    draftTree[section] ??= {}
    ;(draftTree[section] as DirectoryEntries)[fileName] = value
  }

  return {
    "manifest.json": JSON.stringify({
      schema: "tuckmark.data-dir-manifest.v1",
      generatedAt: "2026-07-17T07:30:00.000Z",
      snapshotUpdatedAt: snapshot.snapshotUpdatedAt,
      source: "runtime-sync",
      files: {
        settings: "settings/app-settings.json",
        templatesDir: "templates",
        draftsDir: "drafts",
        backupsDir: "backups",
      },
      counts: {
        templates: snapshot.templates.length,
        versions: snapshot.versions.length,
        workingCopies: snapshot.workingCopies.length,
      },
    }),
    settings: {
      "app-settings.json": JSON.stringify(snapshot.settings),
    },
    templates,
    drafts: draftTree,
  }
}

function readInventoryMaterialFromTree(tree: DirectoryEntries, materialId: string): unknown {
  const inventory = tree.inventory as DirectoryEntries
  const materials = inventory.materials as DirectoryEntries
  return JSON.parse(materials[`${materialId}.json`] as string)
}

beforeEach(() => {
  handleStoreMocks.clearStoredDataDirectoryHandle.mockReset()
  handleStoreMocks.loadStoredDataDirectoryHandle.mockReset()
  handleStoreMocks.saveDataDirectoryHandle.mockReset()
  handleStoreMocks.supportsDirectoryHandles.mockReturnValue(true)
  runtimeStoreMocks.exportRuntimeSnapshot.mockReset()
  runtimeStoreMocks.rebindRuntimeStoreForDataDirectoryChange.mockReset()
  runtimeStoreMocks.rebindRuntimeStoreForDataDirectoryChange.mockResolvedValue(undefined)
  runtimeStoreMocks.replaceRuntimeSnapshot.mockReset()
  installLocalStorage(createMemoryStorage())
  window.history.replaceState({}, "", "/")
  setDataDirectoryRuntimeMode(null)
})

describe("demo data directory isolation", () => {
  it("retains demo directory isolation after SPA navigation removes the query parameter", async () => {
    // The installed runtime mode is the only source of truth: SPA navigation
    // no longer re-parses `?demo` from the URL.
    setDataDirectoryRuntimeMode("demo")
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(
      createDirectoryHandle("Real directory", {})
    )
    window.history.replaceState({}, "", "/system?demo=true")
    window.history.replaceState({}, "", "/templates")

    await expect(loadConfiguredDataDirectoryHandle()).resolves.toBeNull()
    expect(handleStoreMocks.loadStoredDataDirectoryHandle).not.toHaveBeenCalled()
  })

  it("never opens the native directory picker in demo mode", async () => {
    setDataDirectoryRuntimeMode("demo")
    window.history.replaceState({}, "", "/system?demo=true")
    const nativePicker = vi.fn(async () => {
      throw new Error("The real directory picker must not run in demo mode.")
    })
    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true,
      value: nativePicker,
    })

    await expect(pickDataDirectory()).resolves.toMatchObject({
      inspection: {
        kind: "existing",
        handleName: "Demo data directory",
      },
    })
    expect(nativePicker).not.toHaveBeenCalled()
    expect(handleStoreMocks.loadStoredDataDirectoryHandle).not.toHaveBeenCalled()
    expect(handleStoreMocks.saveDataDirectoryHandle).not.toHaveBeenCalled()
  })

  it("keeps attachment and status entirely in memory in demo mode", async () => {
    setDataDirectoryRuntimeMode("demo")
    window.history.replaceState({}, "", "/system?demo=true")
    const snapshot = createSnapshot({
      templateIds: ["demo-template"],
      versionCount: 1,
      workingCopyCount: 1,
      updatedAt: "2026-08-09T08:00:00.000Z",
    })
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    const coordinator = {
      isRuntimeReplacementOwner: () => false,
      runExclusiveRuntimeReplacement: async <T>(task: () => Promise<T>) => await task(),
    }

    await expect(
      attachDataDirectory({
        coordinator: coordinator as never,
        handle: {
          get name() {
            throw new Error("Demo mode must not inspect a real directory handle.")
          },
        } as unknown as FileSystemDirectoryHandle,
        mode: "import-existing",
      })
    ).resolves.toBe("replaced-runtime")

    await expect(getDataDirectoryStatus()).resolves.toMatchObject({
      configured: true,
      directoryName: "Demo data directory",
      health: "healthy",
    })
    expect(handleStoreMocks.loadStoredDataDirectoryHandle).not.toHaveBeenCalled()
    expect(handleStoreMocks.saveDataDirectoryHandle).not.toHaveBeenCalled()
    expect(runtimeStoreMocks.rebindRuntimeStoreForDataDirectoryChange).not.toHaveBeenCalled()
  })

  it("keeps backups and archive replacement out of directory storage in demo mode", async () => {
    setDataDirectoryRuntimeMode("demo")
    window.history.replaceState({}, "", "/system?demo=true")
    await detachDataDirectory()
    const snapshot = createSnapshot({
      templateIds: ["demo-template"],
      versionCount: 1,
      workingCopyCount: 0,
      updatedAt: "2026-08-09T08:00:00.000Z",
    })
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    window.localStorage.setItem(
      "tuckmark.inventory-snapshot.v1",
      JSON.stringify({ materials: [{ id: "runtime-material" }], adjustments: [] })
    )
    const persistentInventoryBefore = window.localStorage.getItem("tuckmark.inventory-snapshot.v1")
    const coordinator = {
      isRuntimeReplacementOwner: () => false,
      runAsWriter: async <T>(task: () => Promise<T>) => await task(),
      runExclusiveRuntimeReplacement: async <T>(task: () => Promise<T>) => await task(),
    }

    await attachDataDirectory({
      coordinator: coordinator as never,
      handle: {} as FileSystemDirectoryHandle,
      mode: "import-existing",
    })
    await expect(createManualBackup({ coordinator: coordinator as never })).resolves.toMatchObject({
      kind: "manual",
      path: "backups/manual/demo-backup.zip",
    })
    await expect(
      listBackupEntries({
        get name() {
          throw new Error("Demo mode must not inspect a real backup directory.")
        },
      } as unknown as FileSystemDirectoryHandle)
    ).resolves.toHaveLength(1)
    await expect(exportRuntimeArchive()).resolves.toEqual({ fileName: "tuckmark-demo-export.zip" })
    await expect(
      importRuntimeArchive({
        coordinator: coordinator as never,
        snapshot,
        inventorySnapshot: readBrowserLocalInventorySnapshot(),
      })
    ).resolves.toBeUndefined()

    expect(handleStoreMocks.loadStoredDataDirectoryHandle).not.toHaveBeenCalled()
    expect(handleStoreMocks.saveDataDirectoryHandle).not.toHaveBeenCalled()
    expect(runtimeStoreMocks.rebindRuntimeStoreForDataDirectoryChange).not.toHaveBeenCalled()
    expect(window.localStorage.getItem("tuckmark.inventory-snapshot.v1")).toBe(
      persistentInventoryBefore
    )
  })

  it("round-trips demand records through a manual backup and restore", async () => {
    setDataDirectoryRuntimeMode("demo")
    window.history.replaceState({}, "", "/system?demo=true")
    await detachDataDirectory()
    const snapshot = createSnapshot({
      templateIds: ["demo-template"],
      versionCount: 1,
      workingCopyCount: 0,
      updatedAt: "2026-08-09T08:00:00.000Z",
    })
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    const inventorySnapshot: InventoryDirectorySnapshot = {
      materials: [
        {
          id: "backup-material",
          fullName: "BACKUP-PART",
          baseName: "BACKUP",
          variantName: "PART",
          packageName: "0402",
          description: "",
          deviceDetails: "",
          matrixCode: "BACKUP-PART-0402",
          packagingRemark: "",
          currentQuantity: 10,
          createdAt: "2026-08-09T08:00:00.000Z",
          updatedAt: "2026-08-09T08:00:00.000Z",
          archivedAt: null,
          labelBindings: [],
        },
      ],
      adjustments: [],
      demands: [
        {
          id: "backup-demand",
          name: "备份需求",
          source: "backup.enet",
          buildQuantity: 1,
          status: "active",
          lines: [
            {
              id: "backup-line",
              demandId: "backup-demand",
              materialId: "backup-material",
              fullName: "BACKUP-PART",
              description: "",
              deviceDetails: "",
              baseQuantity: 3,
              quantityOverridden: false,
              requiredQuantity: 3,
              fulfilledQuantity: 0,
              activeReservedQuantity: 3,
              releasedQuantity: 0,
              createdAt: "2026-08-09T08:00:00.000Z",
              updatedAt: "2026-08-09T08:00:00.000Z",
            },
          ],
          createdAt: "2026-08-09T08:00:00.000Z",
          updatedAt: "2026-08-09T08:00:00.000Z",
        },
      ],
    }
    writeBrowserLocalInventorySnapshot(inventorySnapshot)
    const coordinator = {
      isRuntimeReplacementOwner: () => false,
      runAsWriter: async <T>(task: () => Promise<T>) => await task(),
      runExclusiveRuntimeReplacement: async <T>(task: () => Promise<T>) => await task(),
    }
    await attachDataDirectory({
      coordinator: coordinator as never,
      handle: {} as FileSystemDirectoryHandle,
      mode: "import-existing",
    })
    const entry = await createManualBackup({ coordinator: coordinator as never })
    writeBrowserLocalInventorySnapshot({ materials: [], adjustments: [], demands: [] })

    const inspection = await inspectConfiguredBackup(entry)
    expect(inspection.inventorySnapshot.demands).toHaveLength(1)
    expect(inspection.inventorySnapshot.demands[0]?.lines[0]?.activeReservedQuantity).toBe(3)
    await restoreConfiguredBackup({
      coordinator: coordinator as never,
      entry,
      snapshot: inspection.snapshot,
      inventorySnapshot: inspection.inventorySnapshot,
    })
    expect(readBrowserLocalInventorySnapshot().demands).toEqual(inventorySnapshot.demands)
  })

  it("round-trips demand records through a configured-directory manual backup", async () => {
    setDataDirectoryRuntimeMode("runtime")
    const snapshot = createSnapshot({
      templateIds: ["template-a"],
      versionCount: 1,
      workingCopyCount: 0,
      updatedAt: "2026-08-09T08:00:00.000Z",
    })
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    const tree = snapshotToDirectoryTree(snapshot)
    const material = {
      id: "backup-material",
      fullName: "BACKUP-PART",
      baseName: "BACKUP",
      variantName: "PART",
      packageName: "0402",
      description: "",
      deviceDetails: "",
      matrixCode: "BACKUP-PART-0402",
      packagingRemark: "",
      currentQuantity: 10,
      createdAt: "2026-08-09T08:00:00.000Z",
      updatedAt: "2026-08-09T08:00:00.000Z",
      archivedAt: null,
      labelBindings: [],
    }
    const demand = {
      id: "backup-demand",
      name: "备份需求",
      source: "backup.enet",
      buildQuantity: 1,
      status: "active",
      lines: [
        {
          id: "backup-line",
          demandId: "backup-demand",
          materialId: "backup-material",
          fullName: "BACKUP-PART",
          description: "",
          deviceDetails: "",
          baseQuantity: 3,
          quantityOverridden: false,
          requiredQuantity: 3,
          fulfilledQuantity: 0,
          activeReservedQuantity: 3,
          releasedQuantity: 0,
          createdAt: "2026-08-09T08:00:00.000Z",
          updatedAt: "2026-08-09T08:00:00.000Z",
        },
      ],
      createdAt: "2026-08-09T08:00:00.000Z",
      updatedAt: "2026-08-09T08:00:00.000Z",
    }
    tree.inventory = {
      materials: { "backup-material.json": JSON.stringify(material) },
      adjustments: {},
      demands: { "backup-demand.json": JSON.stringify(demand) },
    }
    const handle = createDirectoryHandle("Tuckmark", tree)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(handle)
    const coordinator = {
      isRuntimeReplacementOwner: () => false,
      runAsWriter: async <T>(task: () => Promise<T>) => await task(),
      runExclusiveRuntimeReplacement: async <T>(task: () => Promise<T>) => await task(),
    }

    const entry = await createManualBackup({ coordinator: coordinator as never })
    expect(entry.kind).toBe("manual")
    const inspection = await inspectConfiguredBackup(entry)
    expect(inspection.inventorySnapshot.demands).toHaveLength(1)
    expect(inspection.inventorySnapshot.demands[0]?.lines[0]?.activeReservedQuantity).toBe(3)

    tree.inventory = { materials: {}, adjustments: {}, demands: {} }
    await restoreConfiguredBackup({
      coordinator: coordinator as never,
      entry,
      snapshot: inspection.snapshot,
      inventorySnapshot: inspection.inventorySnapshot,
    })
    expect(runtimeStoreMocks.replaceRuntimeSnapshot).toHaveBeenCalledWith(inspection.snapshot)
    const restored = await readRuntimeSnapshotFromDirectoryHandle(handle)
    expect(restored.snapshotUpdatedAt).toBe(snapshot.snapshotUpdatedAt)
    const inventoryTree = tree.inventory as DirectoryEntries
    const demandsTree = inventoryTree.demands as DirectoryEntries
    const restoredDemand = JSON.parse(String(demandsTree["backup-demand.json"])) as {
      lines: Array<{ activeReservedQuantity: number }>
    }
    expect(restoredDemand.lines[0]?.activeReservedQuantity).toBe(3)
  })
})

describe("restoreRuntimeFromConfiguredDirectoryIfNeeded", () => {
  const coordinator = {
    isRuntimeReplacementOwner: () => false,
    runExclusiveRuntimeReplacement: async <T>(
      task: () => Promise<T>,
      _options?: { didReplace?: (result: T) => boolean }
    ) => await task(),
  }

  it("restores the configured directory snapshot when it is newer than the runtime store", async () => {
    const runtimeSnapshot = createSnapshot({
      templateIds: ["template-a"],
      versionCount: 1,
      workingCopyCount: 1,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const directorySnapshot = createSnapshot({
      templateIds: ["template-a", "template-b"],
      versionCount: 2,
      workingCopyCount: 2,
      updatedAt: "2026-07-17T07:20:00.000Z",
    })
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(runtimeSnapshot)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(
      createDirectoryHandle("Tuckmark", snapshotToDirectoryTree(directorySnapshot))
    )

    const result = await restoreRuntimeFromConfiguredDirectoryIfNeeded({
      coordinator: coordinator as never,
    })

    expect(result).toBe("restored")
    expect(runtimeStoreMocks.replaceRuntimeSnapshot).toHaveBeenCalledTimes(1)
    expect(runtimeStoreMocks.replaceRuntimeSnapshot.mock.calls[0][0]).toMatchObject({
      snapshotUpdatedAt: "2026-07-17T07:20:00.000Z",
      templates: expect.arrayContaining([
        expect.objectContaining({ id: "template-a" }),
        expect.objectContaining({ id: "template-b" }),
      ]),
    })
  })

  it("restores the directory snapshot when timestamps match but the mirror dominates the runtime counts", async () => {
    const runtimeSnapshot = createSnapshot({
      templateIds: ["template-a"],
      versionCount: 1,
      workingCopyCount: 1,
      updatedAt: "2026-07-17T07:20:00.000Z",
    })
    const directorySnapshot = createSnapshot({
      templateIds: ["template-a", "template-b"],
      versionCount: 2,
      workingCopyCount: 2,
      updatedAt: "2026-07-17T07:20:00.000Z",
    })
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(runtimeSnapshot)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(
      createDirectoryHandle("Tuckmark", snapshotToDirectoryTree(directorySnapshot))
    )

    const result = await restoreRuntimeFromConfiguredDirectoryIfNeeded({
      coordinator: coordinator as never,
    })

    expect(result).toBe("restored")
    expect(runtimeStoreMocks.replaceRuntimeSnapshot).toHaveBeenCalledTimes(1)
  })

  it("keeps the runtime snapshot when it is newer than the directory mirror", async () => {
    const runtimeSnapshot = createSnapshot({
      templateIds: ["template-a", "template-b"],
      versionCount: 2,
      workingCopyCount: 2,
      updatedAt: "2026-07-17T07:30:00.000Z",
    })
    const directorySnapshot = createSnapshot({
      templateIds: ["template-a"],
      versionCount: 1,
      workingCopyCount: 1,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(runtimeSnapshot)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(
      createDirectoryHandle("Tuckmark", snapshotToDirectoryTree(directorySnapshot))
    )

    const result = await restoreRuntimeFromConfiguredDirectoryIfNeeded({
      coordinator: coordinator as never,
    })

    expect(result).toBe("skipped")
    expect(runtimeStoreMocks.replaceRuntimeSnapshot).not.toHaveBeenCalled()
  })
})

describe("browser-local inventory archives", () => {
  const localInventorySnapshot = {
    materials: [
      {
        id: "material-local",
        fullName: "TPS62933DRLR",
        description: "同步降压 28V",
        deviceDetails: "",
        packagingRemark: "编带",
        currentQuantity: 12,
        createdAt: "2026-07-17T07:00:00.000Z",
        updatedAt: "2026-07-17T07:00:00.000Z",
        labelBindings: [],
      },
    ],
    adjustments: [
      {
        id: "adjustment-local",
        materialId: "material-local",
        kind: "in" as const,
        quantityDelta: 12,
        targetQuantity: null,
        quantityAfter: 12,
        note: "initial stock",
        actor: "web",
        createdAt: "2026-07-17T07:00:00.000Z",
      },
    ],
    demands: [
      {
        id: "demand-local",
        name: "TPS62933 控制板",
        source: "board.enet",
        buildQuantity: 1,
        status: "active" as const,
        lines: [
          {
            id: "demand-line-local",
            demandId: "demand-local",
            materialId: "material-local",
            fullName: "TPS62933DRLR",
            description: "",
            deviceDetails: "",
            baseQuantity: 5,
            quantityOverridden: false,
            requiredQuantity: 5,
            fulfilledQuantity: 0,
            activeReservedQuantity: 5,
            releasedQuantity: 0,
            createdAt: "2026-07-17T07:00:00.000Z",
            updatedAt: "2026-07-17T07:00:00.000Z",
          },
        ],
        createdAt: "2026-07-17T07:00:00.000Z",
        updatedAt: "2026-07-17T07:00:00.000Z",
      },
    ],
  }

  it("restores archive inventory into browser-local storage without an attached directory", async () => {
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(null)
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })

    await importRuntimeArchive({
      coordinator: {
        isRuntimeReplacementOwner: () => false,
        runAsWriter: async <T>(task: () => Promise<T>) => await task(),
        runExclusiveRuntimeReplacement: async <T>(task: () => Promise<T>) => await task(),
      } as never,
      snapshot,
      inventorySnapshot: localInventorySnapshot,
    })

    expect(runtimeStoreMocks.replaceRuntimeSnapshot).toHaveBeenCalledWith(snapshot)
    expect(readBrowserLocalInventorySnapshot()).toMatchObject(localInventorySnapshot)
  })

  it("restores an inspected archive into a configured directory", async () => {
    setDataDirectoryRuntimeMode("runtime")
    const snapshot = createSnapshot({
      templateIds: ["template-a"],
      versionCount: 1,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const tree = snapshotToDirectoryTree(snapshot)
    tree.inventory = { materials: {}, adjustments: {}, demands: {} }
    const handle = createDirectoryHandle("Tuckmark", tree)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(handle)
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)

    await importRuntimeArchive({
      coordinator: {
        isRuntimeReplacementOwner: () => false,
        runAsWriter: async <T>(task: () => Promise<T>) => await task(),
        runExclusiveRuntimeReplacement: async <T>(task: () => Promise<T>) => await task(),
      } as never,
      snapshot,
      inventorySnapshot: localInventorySnapshot,
    })

    expect(runtimeStoreMocks.replaceRuntimeSnapshot).toHaveBeenCalledWith(snapshot)
    const inventoryTree = tree.inventory as DirectoryEntries
    const demandsTree = inventoryTree.demands as DirectoryEntries
    const restoredDemand = JSON.parse(String(demandsTree["demand-local.json"])) as {
      lines: Array<{ activeReservedQuantity: number }>
    }
    expect(restoredDemand.lines[0]?.activeReservedQuantity).toBe(5)
    const restored = await readRuntimeSnapshotFromDirectoryHandle(handle)
    expect(restored.templates.map((template) => template.id)).toEqual(["template-a"])
  })

  it("discards legacy and immediate canvas drafts during a forced archive replacement", async () => {
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(null)
    const draft = {
      ...createDraftFromPreset(getPresetById("shipping-wide")),
      width: 241,
    }
    persistDraftDocument(draft)
    recordEphemeralCanvasDraft({
      source: draft.source,
      document: draft,
      updatedAt: "2026-08-09T08:00:00.000Z",
    })
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-08-09T08:00:00.000Z",
    })

    await importRuntimeArchive({
      coordinator: {
        isRuntimeReplacementOwner: () => false,
        runExclusiveRuntimeReplacement: async <T>(task: () => Promise<T>) => await task(),
      } as never,
      snapshot,
      inventorySnapshot: { materials: [], adjustments: [], demands: [] },
      discardDrafts: true,
    })

    expect(loadStoredDraftDocument(draft.presetId)).toBeNull()
    expect(listEphemeralCanvasDrafts()).toEqual([])
    clearEphemeralCanvasDrafts()
  })

  it("exports a complete legacy directory ZIP that v0.9.2 can import", async () => {
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(null)
    const snapshot = createSnapshot({
      templateIds: ["template-a"],
      versionCount: 1,
      workingCopyCount: 1,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const userWorkingCopy = snapshot.workingCopies[0]
    if (!userWorkingCopy) {
      throw new Error("Missing user-template working copy")
    }
    snapshot.workingCopies.push(
      {
        ...userWorkingCopy,
        sourceKey: "scratch:shipping",
        source: { kind: "scratch", presetId: "shipping" },
        draft: {
          ...userWorkingCopy.draft,
          id: "scratch-shipping",
          presetId: "shipping",
          source: { kind: "scratch", presetId: "shipping" },
        },
      },
      {
        ...userWorkingCopy,
        sourceKey: "preset-template:cable-tag",
        source: { kind: "preset-template", presetId: "cable-tag" },
        draft: {
          ...userWorkingCopy.draft,
          id: "preset-cable-tag",
          presetId: "cable-tag",
          source: { kind: "preset-template", presetId: "cable-tag" },
        },
      }
    )
    const inventorySnapshot: InventoryDirectorySnapshot = {
      materials: [
        {
          id: "material-local",
          fullName: "TPS62933DRLR",
          baseName: "TPS62933",
          variantName: "DRLR",
          packageName: "SOT-583",
          description: "同步降压 28V",
          deviceDetails: "",
          matrixCode: "TPS62933DRLR-SOT583",
          packagingRemark: "编带",
          currentQuantity: 12,
          createdAt: "2026-07-17T07:00:00.000Z",
          updatedAt: "2026-07-17T07:00:00.000Z",
          archivedAt: null,
          labelBindings: [
            {
              id: "binding-local",
              templateSource: "user-template",
              templateId: "template-a",
              templateName: "Template A",
              printQuantity: 3,
              fieldOverrides: { value: "12" },
              createdAt: "2026-07-17T07:00:00.000Z",
              updatedAt: "2026-07-17T07:00:00.000Z",
            },
          ],
        },
      ],
      adjustments: [
        {
          id: "adjustment-local",
          materialId: "material-local",
          kind: "in",
          quantityDelta: 12,
          targetQuantity: null,
          quantityAfter: 12,
          note: "initial stock",
          actor: "web",
          createdAt: "2026-07-17T07:00:00.000Z",
        },
      ],
      demands: [
        {
          id: "demand-local",
          name: "TPS62933 控制板",
          source: "board.enet",
          buildQuantity: 1,
          status: "active",
          lines: [
            {
              id: "demand-line-local",
              demandId: "demand-local",
              materialId: "material-local",
              fullName: "TPS62933DRLR",
              description: "",
              deviceDetails: "",
              baseQuantity: 5,
              quantityOverridden: false,
              requiredQuantity: 5,
              fulfilledQuantity: 0,
              activeReservedQuantity: 5,
              releasedQuantity: 0,
              createdAt: "2026-07-17T07:00:00.000Z",
              updatedAt: "2026-07-17T07:00:00.000Z",
            },
          ],
          createdAt: "2026-07-17T07:00:00.000Z",
          updatedAt: "2026-07-17T07:00:00.000Z",
        },
      ],
    }
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    writeBrowserLocalInventorySnapshot(inventorySnapshot)
    const createObjectUrl = vi.fn<(blob: Blob) => string>(() => "blob:tuckmark-test")
    const revokeObjectUrl = vi.fn()
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectUrl })
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectUrl })
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined)

    await exportRuntimeArchive()

    const blob = createObjectUrl.mock.calls[0]?.[0]
    expect(blob).toBeInstanceOf(Blob)
    if (!blob) {
      throw new Error("Missing exported archive blob")
    }
    const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()))
    expect(Object.keys(entries).sort()).toEqual([
      "archive.json",
      "drafts/preset-template/cable-tag.json",
      "drafts/scratch/shipping.json",
      "inventory/adjustments/adjustment-local.json",
      "inventory/demands/demand-local.json",
      "inventory/materials/material-local.json",
      "manifest.json",
      "settings/app-settings.json",
      "templates/template-a/template.json",
      "templates/template-a/versions/version-template-a-1.json",
      "templates/template-a/working-copy.json",
    ])
    const archiveMetadata = JSON.parse(strFromU8(entries["archive.json"] ?? new Uint8Array()))
    expect(archiveMetadata).toMatchObject({
      schema: "tuckmark.runtime-export-archive.v1",
      exportedAt: expect.any(String),
    })

    const inspection = await inspectImportArchiveFile(
      new File([blob], "tuckmark-export.zip", { type: "application/zip" })
    )
    expect(inspection.snapshot.settings).toEqual(snapshot.settings)
    expect(inspection.snapshot.templates).toEqual(snapshot.templates)
    expect(inspection.snapshot.versions).toEqual(snapshot.versions)
    expect(inspection.snapshot.workingCopies).toHaveLength(snapshot.workingCopies.length)
    expect(inspection.snapshot.workingCopies).toEqual(
      expect.arrayContaining(snapshot.workingCopies)
    )
    expect(inspection.inventorySnapshot).toEqual(inventorySnapshot)
    const manifest = JSON.parse(strFromU8(entries["manifest.json"] ?? new Uint8Array()))
    expect(manifest.counts).toMatchObject({ materials: 1, adjustments: 1, demands: 1 })
    expect(click).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:tuckmark-test")
  })

  it("keeps legacy directory ZIP exports importable", async () => {
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const legacyArchive = zipSync({
      "archive.json": strToU8(
        JSON.stringify({
          schema: "tuckmark.runtime-export-archive.v1",
          exportedAt: snapshot.exportedAt,
        })
      ),
      "manifest.json": strToU8(
        JSON.stringify({
          schema: "tuckmark.data-dir-manifest.v1",
          generatedAt: snapshot.exportedAt,
          snapshotUpdatedAt: snapshot.snapshotUpdatedAt,
          source: "backup-archive",
          files: {
            settings: "settings/app-settings.json",
            templatesDir: "templates",
            draftsDir: "drafts",
            inventoryDir: "inventory",
            backupsDir: "backups",
          },
          counts: {
            templates: 0,
            versions: 0,
            workingCopies: 0,
            materials: 0,
            adjustments: 0,
          },
        })
      ),
      "settings/app-settings.json": strToU8(JSON.stringify(snapshot.settings)),
    })

    const inspection = await inspectImportArchiveFile(
      new File([legacyArchive], "legacy-export.zip", { type: "application/zip" })
    )
    expect(inspection.snapshot.schema).toBe("tuckmark.runtime-export.v1")
    expect(inspection.inventorySnapshot).toEqual({ materials: [], adjustments: [], demands: [] })
  })

  it("rejects a directory ZIP when its manifest reports records that are missing", async () => {
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const incompleteArchive = zipSync({
      "archive.json": strToU8(
        JSON.stringify({
          schema: "tuckmark.runtime-export-archive.v1",
          exportedAt: snapshot.exportedAt,
        })
      ),
      "manifest.json": strToU8(
        JSON.stringify({
          schema: "tuckmark.data-dir-manifest.v1",
          generatedAt: snapshot.exportedAt,
          snapshotUpdatedAt: snapshot.snapshotUpdatedAt,
          source: "backup-archive",
          files: {
            settings: "settings/app-settings.json",
            templatesDir: "templates",
            draftsDir: "drafts",
            inventoryDir: "inventory",
            backupsDir: "backups",
          },
          counts: {
            templates: 1,
            versions: 0,
            workingCopies: 0,
            materials: 0,
            adjustments: 0,
          },
        })
      ),
      "settings/app-settings.json": strToU8(JSON.stringify(snapshot.settings)),
    })

    await expect(
      inspectImportArchiveFile(
        new File([incompleteArchive], "incomplete-export.zip", { type: "application/zip" })
      )
    ).rejects.toThrow("ZIP 数据清单与内容不一致。")
  })

  it("keeps previously exported single-snapshot ZIP files importable", async () => {
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const singleSnapshotArchive = zipSync({
      "archive.json": strToU8(
        JSON.stringify({
          schema: "tuckmark.data-archive.v1",
          exportedAt: snapshot.exportedAt,
          runtime: snapshot,
          inventory: localInventorySnapshot,
        })
      ),
    })

    const inspection = await inspectImportArchiveFile(
      new File([singleSnapshotArchive], "single-snapshot-export.zip", {
        type: "application/zip",
      })
    )

    expect(inspection.snapshot).toEqual(snapshot)
    expect(inspection.inventorySnapshot).toEqual(localInventorySnapshot)
  })

  it("imports legacy single-snapshot archives without demand records as empty demands", async () => {
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const legacyArchive = zipSync({
      "archive.json": strToU8(
        JSON.stringify({
          schema: "tuckmark.data-archive.v1",
          exportedAt: snapshot.exportedAt,
          runtime: snapshot,
          inventory: {
            materials: localInventorySnapshot.materials,
            adjustments: localInventorySnapshot.adjustments,
          },
        })
      ),
    })

    const inspection = await inspectImportArchiveFile(
      new File([legacyArchive], "legacy-single-snapshot.zip", { type: "application/zip" })
    )

    expect(inspection.inventorySnapshot).toEqual({
      materials: localInventorySnapshot.materials,
      adjustments: localInventorySnapshot.adjustments,
      demands: [],
    })
  })

  it("rejects imported archives with invalid demand references", async () => {
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const brokenInventory = structuredClone(localInventorySnapshot)
    const line = brokenInventory.demands[0]?.lines[0]
    if (!line) throw new Error("missing demand fixture")
    line.materialId = "missing-material"
    const brokenArchive = zipSync({
      "archive.json": strToU8(
        JSON.stringify({
          schema: "tuckmark.data-archive.v1",
          exportedAt: snapshot.exportedAt,
          runtime: snapshot,
          inventory: brokenInventory,
        })
      ),
    })

    await expect(
      inspectImportArchiveFile(
        new File([brokenArchive], "broken-demand.zip", { type: "application/zip" })
      )
    ).rejects.toThrow(/不存在的物料|unknown material/)
  })
})

describe("directory inventory transaction recovery", () => {
  it("replays a pending adjustment before exporting a directory archive", async () => {
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-27T07:00:00.000Z",
    })
    const material = {
      id: "material-pending",
      fullName: "PENDING-TEST",
      description: "",
      packagingRemark: "",
      currentQuantity: 0,
      createdAt: "2026-07-27T07:00:00.000Z",
      updatedAt: "2026-07-27T07:00:00.000Z",
      labelBindings: [],
    }
    const adjustment = {
      id: "adjustment-pending",
      materialId: material.id,
      kind: "in" as const,
      quantityDelta: 6,
      targetQuantity: null,
      quantityAfter: 6,
      note: "恢复",
      actor: "web",
      createdAt: "2026-07-27T07:01:00.000Z",
    }
    const tree: DirectoryEntries = {
      inventory: {
        materials: {
          "material-pending.json": JSON.stringify(material),
        },
        adjustments: {},
        transactions: {
          "adjustment-pending.json": JSON.stringify({
            schema: "tuckmark.inventory-adjustment-transaction.v1",
            material: {
              ...material,
              currentQuantity: 6,
              updatedAt: adjustment.createdAt,
            },
            adjustment,
          }),
        },
      },
    }
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(
      createDirectoryHandle("Tuckmark", tree)
    )
    const createObjectUrl = vi.fn<(blob: Blob) => string>(() => "blob:tuckmark-test")
    const revokeObjectUrl = vi.fn()
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectUrl })
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectUrl })

    await exportRuntimeArchive()

    expect(readInventoryMaterialFromTree(tree, material.id)).toMatchObject({ currentQuantity: 6 })
    expect(
      JSON.parse(
        ((tree.inventory as DirectoryEntries).adjustments as DirectoryEntries)[
          `${adjustment.id}.json`
        ] as string
      )
    ).toMatchObject(adjustment)
    expect(
      ((tree.inventory as DirectoryEntries).transactions as DirectoryEntries)[
        `${adjustment.id}.json`
      ]
    ).toBeUndefined()
    expect(createObjectUrl).toHaveBeenCalledTimes(1)
  })

  it("propagates directory read failures instead of exporting an empty inventory", async () => {
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(
      createSnapshot({
        templateIds: [],
        versionCount: 0,
        workingCopyCount: 0,
        updatedAt: "2026-07-27T07:00:00.000Z",
      })
    )
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue({
      kind: "directory",
      name: "Tuckmark",
      async getDirectoryHandle() {
        throw Object.assign(new Error("directory unavailable"), { name: "NotAllowedError" })
      },
    } as unknown as FileSystemDirectoryHandle)

    await expect(exportRuntimeArchive()).rejects.toThrow("directory unavailable")
  })
})

describe("inventory directory preservation", () => {
  const localInventorySnapshot = {
    materials: [
      {
        id: "material-local",
        fullName: "TPS62933DRLR",
        description: "同步降压 28V",
        deviceDetails: "",
        packagingRemark: "编带",
        currentQuantity: 12,
        createdAt: "2026-07-17T07:00:00.000Z",
        updatedAt: "2026-07-17T07:00:00.000Z",
        labelBindings: [],
      },
    ],
    adjustments: [],
    demands: [],
  }

  const coordinator = {
    isRuntimeReplacementOwner: () => false,
    runAsWriter: async <T>(task: () => Promise<T>) => await task(),
    runExclusiveRuntimeReplacement: async <T>(task: () => Promise<T>) => await task(),
  } as never

  it("initializes a first attached directory with browser-local inventory", async () => {
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const tree: DirectoryEntries = {}
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(null)
    writeBrowserLocalInventorySnapshot(localInventorySnapshot)

    await attachDataDirectory({
      coordinator,
      handle: createDirectoryHandle("Tuckmark", tree),
      mode: "overwrite-current",
    })

    expect(readInventoryMaterialFromTree(tree, "material-local")).toMatchObject({
      id: "material-local",
      currentQuantity: 12,
    })
    expect(handleStoreMocks.saveDataDirectoryHandle).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Tuckmark" })
    )
    expect(runtimeStoreMocks.rebindRuntimeStoreForDataDirectoryChange).toHaveBeenCalledTimes(1)
  })

  it("does not mirror runtime-store drafts into a forced overwrite attachment", async () => {
    const snapshot = createSnapshot({
      templateIds: ["template-a"],
      versionCount: 1,
      workingCopyCount: 1,
      updatedAt: "2026-08-09T16:00:00.000Z",
    })
    const savedVersion = snapshot.versions[0]
    if (!savedVersion) {
      throw new Error("Expected saved template version")
    }
    snapshot.versions.push({
      ...savedVersion,
      id: "autosave-template-a-2",
      kind: "autosave",
      label: "Autosave 2",
      version: 2,
    })
    const tree: DirectoryEntries = {}
    const handle = createDirectoryHandle("Tuckmark", tree)
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(null)

    await attachDataDirectory({
      coordinator,
      handle,
      mode: "overwrite-current",
      discardDrafts: true,
    })

    const persisted = await readRuntimeSnapshotFromDirectoryHandle(handle)
    expect(persisted.versions).toEqual([
      expect.objectContaining({ id: savedVersion.id, kind: "saved" }),
    ])
    expect(persisted.workingCopies).toEqual([])
  })

  it("restores the previous directory binding when the new runtime store cannot bind", async () => {
    const snapshot = createSnapshot({
      templateIds: ["template-a"],
      versionCount: 1,
      workingCopyCount: 1,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const previousTree: DirectoryEntries = {}
    const candidateTree: DirectoryEntries = {}
    const previousHandle = createDirectoryHandle("PreviousData", previousTree)
    const candidateHandle = createDirectoryHandle("CandidateData", candidateTree)
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    runtimeStoreMocks.rebindRuntimeStoreForDataDirectoryChange.mockRejectedValueOnce(
      new Error("new directory unavailable")
    )
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(previousHandle)

    await expect(
      attachDataDirectory({
        coordinator,
        handle: candidateHandle,
        mode: "overwrite-current",
      })
    ).rejects.toThrow("new directory unavailable")

    expect(handleStoreMocks.saveDataDirectoryHandle).toHaveBeenNthCalledWith(1, candidateHandle)
    expect(handleStoreMocks.saveDataDirectoryHandle).toHaveBeenNthCalledWith(2, previousHandle)
    expect(runtimeStoreMocks.rebindRuntimeStoreForDataDirectoryChange).toHaveBeenCalledTimes(2)
    expect(candidateTree["manifest.json"]).toBeTypeOf("string")
  })

  it("preserves directory inventory during routine runtime synchronization", async () => {
    const snapshot = createSnapshot({
      templateIds: [],
      versionCount: 0,
      workingCopyCount: 0,
      updatedAt: "2026-07-17T07:00:00.000Z",
    })
    const tree: DirectoryEntries = {
      ...snapshotToDirectoryTree(snapshot),
      inventory: {
        materials: {
          "material-local.json": JSON.stringify(localInventorySnapshot.materials[0]),
        },
        adjustments: {},
      },
    }
    const handle = createDirectoryHandle("Tuckmark", tree)
    runtimeStoreMocks.exportRuntimeSnapshot.mockResolvedValue(snapshot)
    handleStoreMocks.loadStoredDataDirectoryHandle.mockResolvedValue(handle)

    await syncConfiguredDataDirectory({ coordinator })

    expect(readInventoryMaterialFromTree(tree, "material-local")).toMatchObject({
      id: "material-local",
      currentQuantity: 12,
    })
  })
})
