import {
  type InventoryDirectorySnapshot,
  inventoryDirectorySnapshotSchema,
  sortInventoryAdjustmentsNewestFirst,
  sortInventoryDemandsNewestFirst,
  sortInventoryMaterialsByName,
} from "@tuckmark/inventory"
import { resolveRuntimeStorage, runtimeStorageKey } from "./demo/runtime-storage.js"

const INVENTORY_BROWSER_STORAGE_KEY = "tuckmark.inventory-snapshot.v1"

/** Used only when no runtime storage exists at all (SSR / private failure). */
let memorySnapshot = createEmptyInventorySnapshot()

function createEmptyInventorySnapshot(): InventoryDirectorySnapshot {
  return {
    materials: [],
    adjustments: [],
    demands: [],
  }
}

function normalizeInventorySnapshot(
  snapshot: InventoryDirectorySnapshot
): InventoryDirectorySnapshot {
  const normalized = inventoryDirectorySnapshotSchema.parse(snapshot)
  return {
    materials: [...normalized.materials].sort(sortInventoryMaterialsByName),
    adjustments: [...normalized.adjustments].sort(sortInventoryAdjustmentsNewestFirst),
    demands: [...normalized.demands].sort(sortInventoryDemandsNewestFirst),
  }
}

export function readBrowserLocalInventorySnapshot(): InventoryDirectorySnapshot {
  const target = resolveRuntimeStorage()
  if (!target) {
    return memorySnapshot
  }
  try {
    const raw = target.getItem(runtimeStorageKey(INVENTORY_BROWSER_STORAGE_KEY))
    if (!raw) {
      return createEmptyInventorySnapshot()
    }
    return normalizeInventorySnapshot(JSON.parse(raw) as InventoryDirectorySnapshot)
  } catch {
    return createEmptyInventorySnapshot()
  }
}

export function writeBrowserLocalInventorySnapshot(snapshot: InventoryDirectorySnapshot): void {
  const normalized = normalizeInventorySnapshot(snapshot)
  memorySnapshot = normalized
  resolveRuntimeStorage()?.setItem(
    runtimeStorageKey(INVENTORY_BROWSER_STORAGE_KEY),
    JSON.stringify(normalized)
  )
}
