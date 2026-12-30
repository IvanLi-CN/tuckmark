import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  adjustInventoryMaterialInDirectory,
  archiveInventoryMaterialInDirectory,
  saveInventoryMaterialToDirectory,
} from "./shared-data-directory.js"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createDataDir(): Promise<string> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "tuckmark-cli-inventory-demand-"))
  tempDirs.push(dataDir)
  await mkdir(path.join(dataDir, "inventory", "materials"), { recursive: true })
  await mkdir(path.join(dataDir, "inventory", "demands"), { recursive: true })
  return dataDir
}

function materialRecord(id: string, currentQuantity: number) {
  return {
    id,
    fullName: "Legacy material",
    currentQuantity,
    createdAt: "2026-07-20T00:00:00.000Z",
    updatedAt: "2026-07-20T00:00:00.000Z",
  }
}

function demandRecord(args: {
  id: string
  materialId: string
  requiredQuantity: number
  activeReservedQuantity: number
}) {
  return {
    id: args.id,
    name: "Legacy demand",
    status: "active",
    lines: [
      {
        id: `${args.id}-line`,
        demandId: args.id,
        materialId: args.materialId,
        fullName: "Legacy material",
        baseQuantity: args.requiredQuantity,
        requiredQuantity: args.requiredQuantity,
        activeReservedQuantity: args.activeReservedQuantity,
        createdAt: "2026-07-20T00:00:00.000Z",
        updatedAt: "2026-07-20T00:00:00.000Z",
      },
    ],
    createdAt: "2026-07-20T00:00:00.000Z",
    updatedAt: "2026-07-20T00:00:00.000Z",
  }
}

describe("shared-data-directory inventory demands", () => {
  it("rejects invalid reservation aggregates on shared-directory inventory reads", async () => {
    const dataDir = await createDataDir()
    const materialId = "legacy-material"
    await writeFile(
      path.join(dataDir, "inventory", "materials", `${materialId}.json`),
      JSON.stringify(materialRecord(materialId, 2))
    )
    await writeFile(
      path.join(dataDir, "inventory", "demands", "invalid-demand.json"),
      JSON.stringify(
        demandRecord({
          id: "invalid-demand",
          materialId,
          requiredQuantity: 5,
          activeReservedQuantity: 3,
        })
      )
    )

    await expect(
      adjustInventoryMaterialInDirectory({
        dataDir,
        materialId,
        input: { kind: "in", quantity: 1, note: "", actor: "cli" },
      })
    ).rejects.toThrow(/有效预留超过当前库存/)
    await expect(archiveInventoryMaterialInDirectory(dataDir, materialId)).rejects.toThrow(
      /有效预留超过当前库存/
    )
    const stored = JSON.parse(
      await readFile(path.join(dataDir, "inventory", "materials", `${materialId}.json`), "utf8")
    ) as { currentQuantity: number }
    expect(stored.currentQuantity).toBe(2)
  })

  it("keeps empty and legacy valid demand files readable", async () => {
    const dataDir = await createDataDir()
    const materialId = "legacy-material"
    await writeFile(
      path.join(dataDir, "inventory", "materials", `${materialId}.json`),
      JSON.stringify(materialRecord(materialId, 2))
    )

    const adjusted = await adjustInventoryMaterialInDirectory({
      dataDir,
      materialId,
      input: { kind: "in", quantity: 1, note: "", actor: "cli" },
    })
    expect(adjusted.material.currentQuantity).toBe(3)
    expect(adjusted.adjustment.quantityAfter).toBe(3)

    await writeFile(
      path.join(dataDir, "inventory", "demands", "legacy-demand.json"),
      JSON.stringify(
        demandRecord({
          id: "legacy-demand",
          materialId,
          requiredQuantity: 2,
          activeReservedQuantity: 2,
        })
      )
    )
    await expect(archiveInventoryMaterialInDirectory(dataDir, materialId)).rejects.toThrow(
      /物料仍被草稿或进行中的需求单引用/
    )
  })

  it("preserves omitted material metadata on directory update and clears it with empty strings", async () => {
    const dataDir = await createDataDir()
    const created = await saveInventoryMaterialToDirectory({
      dataDir,
      material: {
        fullName: "Directory metadata material",
        baseName: "Directory",
        variantName: "Metadata",
        packageName: "SOT-583",
        description: "Directory description",
        deviceDetails: "- Directory detail",
        matrixCode: "DIR-META-001",
        packagingRemark: "reel",
      },
    })

    const preserved = await saveInventoryMaterialToDirectory({
      dataDir,
      material: { id: created.id, fullName: created.fullName },
    })
    expect(preserved).toMatchObject({
      baseName: "Directory",
      variantName: "Metadata",
      packageName: "SOT-583",
      description: "Directory description",
      deviceDetails: "- Directory detail",
      matrixCode: "DIR-META-001",
      packagingRemark: "reel",
    })

    const cleared = await saveInventoryMaterialToDirectory({
      dataDir,
      material: {
        id: created.id,
        fullName: created.fullName,
        baseName: "",
        variantName: "",
        packageName: "",
        description: "",
        deviceDetails: "",
        matrixCode: "",
        packagingRemark: "",
      },
    })
    expect(cleared.baseName).toBeUndefined()
    expect(cleared.variantName).toBeUndefined()
    expect(cleared.packageName).toBeUndefined()
    expect(cleared.description).toBe("")
    expect(cleared.deviceDetails).toBe("")
    expect(cleared.matrixCode).toBeUndefined()
    expect(cleared.packagingRemark).toBe("")
  })
})
