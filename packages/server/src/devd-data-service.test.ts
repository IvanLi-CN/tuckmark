import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  DevdDataConflictError,
  DevdDataService,
  DevdDataUnavailableError,
} from "./devd-data-service.js"

const cleanupPaths: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(
    cleanupPaths.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  )
})

function mockDocument(name: string) {
  return {
    version: 1 as const,
    unit: "mm" as const,
    id: "mock-document",
    presetId: "custom",
    name,
    source: { kind: "scratch" as const, presetId: "custom" },
    width: 48,
    height: 24,
    fields: [{ key: "name", label: "Name", required: false, multiline: false }],
    elements: [],
    editor: { gridEnabled: true, gridSize: 1 as const, snapEnabled: true, snapStep: 1 as const },
  }
}

describe("DevdDataService", () => {
  it("claims an empty directory before the first data mutation", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)

    new DevdDataService(root)

    await expect(
      readFile(path.join(root, ".tuckmark", "devd-owner.json"), "utf8")
    ).resolves.toContain("tuckmark.devd-owner.v1")
  })

  it("rejects a second live owner and recovers a stale process lock", async () => {
    const liveRoot = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    const staleRoot = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(liveRoot, staleRoot)

    new DevdDataService(liveRoot)
    expect(() => new DevdDataService(liveRoot)).toThrow(DevdDataUnavailableError)

    await mkdir(path.join(staleRoot, ".tuckmark"), { recursive: true })
    await writeFile(
      path.join(staleRoot, ".tuckmark", "devd-live.lock"),
      JSON.stringify({
        schema: "tuckmark.devd-live-lock.v1",
        pid: 2147483647,
        token: "stale-mock-owner",
        claimedAt: "2030-07-01T00:00:00.000Z",
      })
    )
    new DevdDataService(staleRoot)
    await expect(
      readFile(path.join(staleRoot, ".tuckmark", "devd-live.lock"), "utf8")
    ).resolves.toContain(`"pid":${process.pid}`)
  })

  it("recovers a lock whose PID was reused by another process", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    await mkdir(path.join(root, ".tuckmark"), { recursive: true })
    await writeFile(
      path.join(root, ".tuckmark", "devd-live.lock"),
      JSON.stringify({
        schema: "tuckmark.devd-live-lock.v1",
        pid: process.pid,
        token: "reused-pid-mock-owner",
        claimedAt: "2030-07-01T00:00:00.000Z",
        processStartIdentity: "stale-mock-process-start",
      })
    )

    new DevdDataService(root)

    await expect(
      readFile(path.join(root, ".tuckmark", "devd-live.lock"), "utf8")
    ).resolves.not.toContain("reused-pid-mock-owner")
  })

  it("reclaims a recovery guard left behind by a stopped process", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const controlDirectory = path.join(root, ".tuckmark")
    await mkdir(controlDirectory, { recursive: true })
    await writeFile(
      path.join(controlDirectory, "devd-live.lock.recovery"),
      JSON.stringify({
        schema: "tuckmark.devd-live-lock.v1",
        pid: 2147483647,
        token: "stale-mock-recovery",
        claimedAt: "2030-07-01T00:00:00.000Z",
      })
    )

    new DevdDataService(root)

    await expect(
      readFile(path.join(controlDirectory, "devd-live.lock"), "utf8")
    ).resolves.toContain(`"pid":${process.pid}`)
    await expect(
      stat(path.join(controlDirectory, "devd-live.lock.recovery"))
    ).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("persists a template command and rejects a stale revision", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)

    expect((await service.status()).revision).toBe(0)

    const saved = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: { name: "Mock cable", document: mockDocument("Mock cable") },
    })
    expect(saved.revision).toBe(1)
    expect((await service.runtimeSnapshot()).templates).toHaveLength(1)

    await expect(
      service.mutateRuntime({
        command: "rename-template",
        expectedRevision: 0,
        args: { templateId: saved.data.template.id, name: "Stale rename" },
      })
    ).rejects.toBeInstanceOf(DevdDataConflictError)
  })

  it("atomically rejects create-only template ID collisions", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const created = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: {
        templateId: "existing-template",
        createOnly: true,
        name: "Existing template",
        document: mockDocument("Existing template"),
      },
    })

    await expect(
      service.mutateRuntime({
        command: "save-template",
        expectedRevision: created.revision,
        args: {
          templateId: "existing-template",
          createOnly: true,
          name: "Replacement template",
          document: mockDocument("Replacement template"),
        },
      })
    ).rejects.toThrow("Template already exists")
    expect((await service.runtimeSnapshot()).versions).toHaveLength(1)
  })

  it("updates and restores templates only from a matching template baseline", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const created = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: { name: "Editable mock", document: mockDocument("Editable mock") },
    })
    const templateId = created.data.template.id as string
    const baselineVersionId = created.data.version.id as string
    const baselineWorkingCopyUpdatedAt = created.data.workingCopy.updatedAt as string

    const updated = await service.mutateRuntime({
      command: "update-template-package",
      expectedRevision: created.revision,
      args: {
        templateId,
        name: "Edited mock",
        document: mockDocument("Edited mock"),
        baselineVersionId,
        baselineWorkingCopyUpdatedAt,
      },
    })
    expect(updated.data.template.name).toBe("Edited mock")

    await expect(
      service.mutateRuntime({
        command: "update-template-package",
        expectedRevision: updated.revision,
        args: {
          templateId,
          name: "Stale edit",
          document: mockDocument("Stale edit"),
          baselineVersionId,
          baselineWorkingCopyUpdatedAt,
        },
      })
    ).rejects.toThrow("Template changed after export")

    const restored = await service.mutateRuntime({
      command: "restore-template-version",
      expectedRevision: updated.revision,
      args: {
        templateId,
        versionId: baselineVersionId,
        baselineVersionId: updated.data.version.id,
        baselineWorkingCopyUpdatedAt: updated.data.workingCopy.updatedAt,
      },
    })
    expect(restored.data.version).toMatchObject({
      version: 3,
      sourceVersionId: baselineVersionId,
    })
    expect((await service.runtimeSnapshot()).versions).toHaveLength(3)
  })

  it("preserves grid and snap settings in templates and working copies", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const document = {
      ...mockDocument("Configured mock"),
      editor: {
        gridEnabled: true,
        gridSize: 5 as const,
        snapEnabled: true,
        snapStep: 0.25 as const,
      },
    }

    const saved = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: { name: "Configured mock", document },
    })
    await service.mutateRuntime({
      command: "replace-working-copy",
      expectedRevision: saved.revision,
      args: {
        source: { kind: "scratch", presetId: "configured" },
        document,
      },
    })

    const snapshot = await service.runtimeSnapshot()
    expect(snapshot.versions.at(-1)?.document.editor).toEqual(document.editor)
    expect(snapshot.workingCopies.at(-1)?.draft.editor).toEqual(document.editor)
  })

  it("persists scratch and preset working copies at source-specific paths", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)

    await service.mutateRuntime({
      command: "replace-working-copy",
      expectedRevision: 0,
      args: {
        source: { kind: "scratch", presetId: "custom" },
        document: mockDocument("Scratch mock"),
      },
    })
    await service.mutateRuntime({
      command: "replace-working-copy",
      expectedRevision: 1,
      args: {
        source: { kind: "preset-template", presetId: "shipping-wide" },
        document: {
          ...mockDocument("Preset mock"),
          presetId: "shipping-wide",
          source: { kind: "preset-template", presetId: "shipping-wide" },
        },
      },
    })

    await expect(
      readFile(path.join(root, "drafts", "scratch", "custom.json"), "utf8")
    ).resolves.toContain("Scratch mock")
    await expect(
      readFile(path.join(root, "drafts", "preset-template", "shipping-wide.json"), "utf8")
    ).resolves.toContain("Preset mock")
    expect((await service.runtimeSnapshot()).workingCopies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceKey: "scratch:custom" }),
        expect.objectContaining({ sourceKey: "preset:shipping-wide" }),
      ])
    )
  })

  it("persists one suggested-use string and rejects the retired collection key", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)

    const saved = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: {
        name: "Recommended mock template",
        document: {
          ...mockDocument("Recommended mock template"),
          recommendedUse: "electronics",
        },
      },
    })

    const snapshot = await service.runtimeSnapshot()
    expect(snapshot.templates[0]).toMatchObject({
      recommendedUse: "electronics",
    })
    expect(snapshot.templates[0]).not.toHaveProperty("recommendedUses")
    expect(snapshot.versions[0]?.document).not.toHaveProperty("recommendedUses")
    expect(snapshot.workingCopies[0]?.draft).not.toHaveProperty("recommendedUses")

    await expect(
      service.mutateRuntime({
        command: "save-template",
        expectedRevision: saved.revision,
        args: {
          name: "Rejected mock template",
          document: {
            ...mockDocument("Rejected mock template"),
            recommendedUses: ["electronics"],
          },
        },
      })
    ).rejects.toThrow(/Unrecognized key/)
  })

  it("rejects the retired collection key from durable runtime records", async () => {
    for (const recordType of ["template", "version", "working-copy"] as const) {
      const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
      cleanupPaths.push(root)
      const service = new DevdDataService(root)
      const saved = await service.mutateRuntime({
        command: "save-template",
        expectedRevision: 0,
        args: {
          name: "Durable mock template",
          document: {
            ...mockDocument("Durable mock template"),
            recommendedUse: "electronics",
          },
        },
      })
      const templateRoot = path.join(root, "templates", saved.data.template.id)
      const filePath =
        recordType === "template"
          ? path.join(templateRoot, "template.json")
          : recordType === "version"
            ? path.join(templateRoot, "versions", `${saved.data.version.id}.json`)
            : path.join(templateRoot, "working-copy.json")
      const stored = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>
      const invalid =
        recordType === "template"
          ? { ...stored, recommendedUses: ["electronics"] }
          : recordType === "version"
            ? {
                ...stored,
                document: {
                  ...(stored.document as Record<string, unknown>),
                  recommendedUses: ["electronics"],
                },
              }
            : {
                ...stored,
                draft: {
                  ...(stored.draft as Record<string, unknown>),
                  recommendedUses: ["electronics"],
                },
              }
      await writeFile(filePath, JSON.stringify(invalid))

      await expect(service.runtimeSnapshot()).rejects.toThrow(/Unrecognized key/)
    }
  })

  it("reads legacy null-width text only from persisted working copies", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const source = { kind: "scratch" as const, presetId: "legacy-datamatrix" }
    const document = {
      ...mockDocument("Legacy Data Matrix"),
      id: "legacy-datamatrix",
      presetId: "legacy-datamatrix",
      source,
      elements: [
        {
          id: "legacy-datamatrix-symbol",
          kind: "datamatrix",
          x: 30,
          y: 2,
          size: 12,
          value: "TM-0001",
          rotation: 0,
          meta: { name: "Data Matrix", visible: true, locked: false },
        },
        {
          id: "legacy-auto-width-text",
          kind: "text",
          x: 2.5,
          y: 2.75,
          width: null,
          height: 4.25,
          fontSize: 4.25,
          fontFamily: "inter",
          lineHeight: 1.2,
          fontWeight: "normal",
          align: "left",
          verticalAlign: "top",
          stretchX: false,
          stretchY: false,
          autoWrap: true,
          verticalText: false,
          value: "Rack",
          rotation: 0,
          meta: { name: "Legacy text", visible: true, locked: false },
        },
      ],
    }
    const filePath = path.join(root, "drafts", "scratch", "legacy-datamatrix.json")
    await mkdir(path.dirname(filePath), { recursive: true })
    await writeFile(
      filePath,
      JSON.stringify({
        sourceKey: "scratch:legacy-datamatrix",
        source,
        draft: document,
        updatedAt: "2026-08-28T00:00:00.000Z",
      })
    )

    const snapshot = await service.runtimeSnapshot()
    expect(snapshot.workingCopies[0]?.draft.elements[0]).toMatchObject({
      kind: "datamatrix",
      size: 12,
    })
    expect(snapshot.workingCopies[0]?.draft.elements[0]).not.toHaveProperty("width")
    expect(snapshot.workingCopies[0]?.draft.elements[1]).toMatchObject({
      kind: "text",
      width: null,
    })

    await expect(
      service.mutateRuntime({
        command: "replace-working-copy",
        expectedRevision: 0,
        args: { source, document },
      })
    ).rejects.toThrow(/expected number, received null/)
  })

  it("keeps persisted version documents strict about text width", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const created = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: { name: "Strict version", document: mockDocument("Strict version") },
    })
    const versionPath = path.join(
      root,
      "templates",
      created.data.template.id as string,
      "versions",
      `${created.data.version.id as string}.json`
    )
    const version = JSON.parse(await readFile(versionPath, "utf8")) as {
      document: { elements: unknown[] }
    }
    version.document.elements = [
      {
        id: "legacy-auto-width-text",
        kind: "text",
        x: 2.5,
        y: 2.75,
        width: null,
        height: 4.25,
        fontSize: 4.25,
        fontFamily: "inter",
        lineHeight: 1.2,
        fontWeight: "normal",
        align: "left",
        verticalAlign: "top",
        stretchX: false,
        stretchY: false,
        autoWrap: true,
        verticalText: false,
        value: "Rack",
        rotation: 0,
        meta: { name: "Legacy text", visible: true, locked: false },
      },
    ]
    await writeFile(versionPath, JSON.stringify(version))

    await expect(service.runtimeSnapshot()).rejects.toThrow(/expected number, received null/)
  })

  it("allows an explicit empty suggested-use value to clear existing metadata", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)

    const created = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: {
        name: "Clearable mock template",
        document: {
          ...mockDocument("Clearable mock template"),
          recommendedUse: "electronics",
        },
      },
    })

    await service.mutateRuntime({
      command: "save-template",
      expectedRevision: created.revision,
      args: {
        templateId: created.data.template.id,
        name: "Clearable mock template",
        document: {
          ...mockDocument("Clearable mock template"),
          recommendedUse: "",
        },
      },
    })

    expect((await service.runtimeSnapshot()).templates[0]?.recommendedUse).toBeUndefined()
  })

  it("patches user metadata without creating a version and syncs the working copy", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const created = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: {
        name: "Metadata template",
        document: { ...mockDocument("Metadata template"), recommendedUse: "electronics" },
      },
    })
    const templateId = created.data.template.id as string
    const before = await service.runtimeSnapshot()
    const updated = await service.mutateRuntime({
      command: "update-template-metadata",
      expectedRevision: created.revision,
      args: {
        templateId,
        patch: { description: "Updated metadata", recommendedUse: "" },
      },
    })
    expect(updated.revision).toBe(created.revision + 1)
    const after = await service.runtimeSnapshot()
    expect(after.versions.filter((version) => version.templateId === templateId)).toHaveLength(
      before.versions.filter((version) => version.templateId === templateId).length
    )
    expect(after.templates[0]).toMatchObject({
      id: templateId,
      description: "Updated metadata",
    })
    expect(after.templates[0]?.recommendedUse).toBeUndefined()
    expect(after.workingCopies[0]?.draft).toMatchObject({
      description: "Updated metadata",
    })
    expect(after.workingCopies[0]?.draft.recommendedUse).toBeUndefined()
  })

  it("retains bounded saved and autosaved versions at the established cadence", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-01T00:00:00.000Z"))
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    let revision = 0
    let templateId = ""

    for (let version = 1; version <= 21; version += 1) {
      const saved = await service.mutateRuntime({
        command: "save-template",
        expectedRevision: revision,
        args: {
          ...(templateId ? { templateId } : {}),
          name: "Retained mock template",
          document: mockDocument(`Saved ${version}`),
        },
      })
      revision = saved.revision
      templateId = saved.data.template.id
      vi.advanceTimersByTime(1)
    }

    let snapshot = await service.runtimeSnapshot()
    const savedVersions = snapshot.versions.filter(
      (version) => version.templateId === templateId && version.kind === "saved"
    )
    expect(savedVersions).toHaveLength(20)
    expect(savedVersions.map((version) => version.version).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 2)
    )

    await service.mutateRuntime({
      command: "save-autosave",
      expectedRevision: revision,
      args: {
        templateId,
        source: { kind: "user-template", templateId },
        document: mockDocument("Too soon"),
      },
    })
    revision += 1
    expect(
      (await service.runtimeSnapshot()).versions.filter((version) => version.kind === "autosave")
    ).toHaveLength(1)

    for (let autosave = 2; autosave <= 11; autosave += 1) {
      vi.advanceTimersByTime(5 * 60 * 1000)
      const saved = await service.mutateRuntime({
        command: "save-autosave",
        expectedRevision: revision,
        args: {
          templateId,
          source: { kind: "user-template", templateId },
          document: mockDocument(`Autosave ${autosave}`),
        },
      })
      revision = saved.revision
    }

    snapshot = await service.runtimeSnapshot()
    const autosaves = snapshot.versions
      .filter((version) => version.templateId === templateId && version.kind === "autosave")
      .sort((left, right) => left.version - right.version)
    expect(autosaves).toHaveLength(10)
    expect(autosaves.at(0)?.version).toBe(23)
    expect(autosaves.at(-1)?.version).toBe(32)

    const currentTemplate = snapshot.templates.find((template) => template.id === templateId)
    const currentWorkingCopy = snapshot.workingCopies.find(
      (workingCopy) => workingCopy.sourceKey === `user:${templateId}`
    )
    const autosaveId = autosaves[0]?.id
    if (!autosaveId || !currentTemplate || !currentWorkingCopy) {
      throw new Error("Expected retained template history and a current working copy.")
    }
    await service.mutateRuntime({
      command: "restore-template-version",
      expectedRevision: revision,
      args: {
        templateId,
        versionId: autosaveId,
        baselineVersionId: currentTemplate.currentVersionId,
        baselineWorkingCopyUpdatedAt: currentWorkingCopy.updatedAt,
      },
    })
    const afterRestore = await service.runtimeSnapshot()
    expect(
      afterRestore.versions.filter(
        (version) => version.templateId === templateId && version.kind === "autosave"
      )
    ).toHaveLength(10)
    const savedAfterRestore = afterRestore.versions.filter(
      (version) => version.templateId === templateId && version.kind === "saved"
    )
    expect(savedAfterRestore).toHaveLength(21)
    expect(savedAfterRestore.map((version) => version.id)).toEqual(
      expect.arrayContaining(savedVersions.map((version) => version.id))
    )
    expect(
      savedAfterRestore.find((version) => version.sourceVersionId === autosaveId)
    ).toBeDefined()
  })

  it("writes only runtime records changed by a routine command", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const first = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: { name: "Unchanged mock template", document: mockDocument("Unchanged mock template") },
    })
    const second = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 1,
      args: { name: "Renamed mock template", document: mockDocument("Renamed mock template") },
    })
    const untouchedPath = path.join(root, "templates", first.data.template.id, "template.json")
    const before = await stat(untouchedPath)

    await new Promise((resolve) => setTimeout(resolve, 20))
    await service.mutateRuntime({
      command: "rename-template",
      expectedRevision: 2,
      args: { templateId: second.data.template.id, name: "Renamed mock template again" },
    })

    expect((await stat(untouchedPath)).mtimeMs).toBe(before.mtimeMs)
  })

  it("writes only inventory records changed by a routine adjustment", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { id: "unchanged-material", fullName: "Unchanged mock material" },
    })
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 1,
      args: { id: "adjusted-material", fullName: "Adjusted mock material" },
    })
    const untouchedPath = path.join(root, "inventory", "materials", "unchanged-material.json")
    const before = await stat(untouchedPath)

    await new Promise((resolve) => setTimeout(resolve, 20))
    await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 2,
      args: { materialId: "adjusted-material", input: { kind: "in", quantity: 3 } },
    })

    expect((await stat(untouchedPath)).mtimeMs).toBe(before.mtimeMs)
  })

  it("retains Markdown device details through a DEVD inventory save", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)

    const saved = await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: {
        id: "markdown-material",
        fullName: "Markdown mock material",
        description: "Mock overview",
        deviceDetails: "## Mock detail\n\n- Verified field",
      },
    })

    expect(saved.data).toMatchObject({
      description: "Mock overview",
      deviceDetails: "## Mock detail\n\n- Verified field",
    })
  })

  it("preserves omitted material metadata on update and clears it with explicit empty strings", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-material-metadata-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const created = await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: {
        id: "metadata-material",
        fullName: "Metadata mock material",
        baseName: "Metadata",
        variantName: "Mock",
        packageName: "SOT-583",
        description: "Mock description",
        deviceDetails: "## Mock detail",
        matrixCode: "META-MOCK-001",
        packagingRemark: "reel",
      },
    })

    const preserved = await service.mutateInventory({
      command: "save-material",
      expectedRevision: 1,
      args: { id: created.data.id, fullName: created.data.fullName },
    })
    expect(preserved.data).toMatchObject({
      baseName: "Metadata",
      variantName: "Mock",
      packageName: "SOT-583",
      description: "Mock description",
      deviceDetails: "## Mock detail",
      matrixCode: "META-MOCK-001",
      packagingRemark: "reel",
    })

    const cleared = await service.mutateInventory({
      command: "save-material",
      expectedRevision: 2,
      args: {
        id: created.data.id,
        fullName: created.data.fullName,
        baseName: "",
        variantName: "",
        packageName: "",
        description: "",
        deviceDetails: "",
        matrixCode: "",
        packagingRemark: "",
      },
    })
    expect(cleared.data.baseName).toBeUndefined()
    expect(cleared.data.variantName).toBeUndefined()
    expect(cleared.data.packageName).toBeUndefined()
    expect(cleared.data.description).toBe("")
    expect(cleared.data.deviceDetails).toBe("")
    expect(cleared.data.matrixCode).toBeUndefined()
    expect(cleared.data.packagingRemark).toBe("")
  })

  it("rejects purging a template referenced by an inventory label", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const saved = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: { name: "Mock label", document: mockDocument("Mock label") },
    })
    const templateId = saved.data.template.id
    const timestamp = "2026-07-01T00:00:00.000Z"
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 1,
      args: {
        id: "mock-material",
        fullName: "Mock material",
        labelBindings: [
          {
            id: "mock-binding",
            templateSource: "user-template",
            templateId,
            templateName: "Mock label",
            printQuantity: 1,
            fieldOverrides: {},
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      },
    })

    await expect(
      service.mutateRuntime({
        command: "purge-template",
        expectedRevision: 2,
        args: { templateId },
      })
    ).rejects.toThrow("still referenced by the inventory material")
    expect((await service.runtimeSnapshot()).templates.map((template) => template.id)).toContain(
      templateId
    )
  })

  it("creates a complete manual backup of every durable data domain", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const timestamp = "2026-08-01T00:00:00.000Z"
    const saved = await service.mutateRuntime({
      command: "save-template",
      expectedRevision: 0,
      args: { name: "Backup mock label", document: mockDocument("Backup mock label") },
    })
    const templateId = saved.data.template.id as string
    await service.mutateRuntime({
      command: "replace-working-copy",
      expectedRevision: 1,
      args: {
        source: { kind: "scratch", presetId: "backup-scratch" },
        document: mockDocument("Backup scratch"),
      },
    })
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 2,
      args: {
        id: "backup-material",
        fullName: "Backup mock material",
        baseName: "Backup",
        variantName: "Mock",
        packageName: "SOT-583",
        matrixCode: "BACKUP-MOCK-001",
        description: "Complete backup fixture",
        packagingRemark: "reel",
        labelBindings: [
          {
            id: "backup-binding",
            templateSource: "user-template",
            templateId,
            templateName: "Backup mock label",
            printQuantity: 2,
            fieldOverrides: { value: "backup" },
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      },
    })
    await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 3,
      args: {
        materialId: "backup-material",
        input: { kind: "in", quantity: 12, note: "backup fixture", actor: "test" },
      },
    })
    const expected = await service.exportArchive()

    const backup = await service.createBackup(4)
    const persisted = JSON.parse(
      await readFile(path.join(root, "backups", "manual", backup.data.name), "utf8")
    )

    expect(backup.revision).toBe(5)
    expect(persisted).toMatchObject({ schema: "tuckmark.devd-data-archive.v1" })
    expect(persisted.runtime.settings).toEqual(expected.runtime.settings)
    expect(persisted.runtime.templates).toEqual(expected.runtime.templates)
    expect(persisted.runtime.versions).toEqual(expected.runtime.versions)
    expect(persisted.runtime.workingCopies).toEqual(expected.runtime.workingCopies)
    expect(persisted.inventory).toEqual(expected.inventory)
  })

  it("rejects conflicting archive merges and protects replace imports", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const archive = await service.exportArchive()
    archive.runtime.templates.push({
      id: "same-template",
      name: "Imported",
      description: "",
      width: 40,
      height: 30,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
      currentVersionId: "same-version",
      fieldOrder: [],
    })
    archive.runtime.versions.push({
      id: "same-version",
      templateId: "same-template",
      version: 1,
      kind: "saved",
      createdAt: "2026-07-01T00:00:00.000Z",
      label: "Mock imported version",
      document: mockDocument("Imported"),
    })
    await service.mutateRuntime({
      command: "replace-snapshot",
      expectedRevision: 0,
      args: { snapshot: archive.runtime },
    })
    await service.mutateRuntime({
      command: "replace-working-copy",
      expectedRevision: 1,
      args: {
        source: { kind: "scratch", presetId: "custom" },
        document: mockDocument("Discarded scratch mock"),
      },
    })
    const inspection = await service.inspectArchive(archive)
    expect(inspection.conflicts).toContain("template:same-template")
    await expect(
      service.importArchive({
        archive,
        archiveHash: inspection.archiveHash,
        mode: "merge",
        expectedRevision: 2,
      })
    ).rejects.toThrow("Archive merge conflicts")

    const replaced = await service.importArchive({
      archive,
      archiveHash: inspection.archiveHash,
      mode: "replace",
      expectedRevision: 2,
    })
    expect(replaced.revision).toBe(3)
    expect((await readdir(path.join(root, "backups", "protection"))).length).toBe(1)
    await expect(
      readFile(path.join(root, "drafts", "scratch", "custom.json"), "utf8")
    ).rejects.toMatchObject({
      code: "ENOENT",
    })
    expect((await service.runtimeSnapshot()).workingCopies).toEqual([])
  })

  it("retains only the newest twenty DEVD protection snapshots", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const archive = await service.exportArchive()
    const inspection = await service.inspectArchive(archive)
    let revision = 0

    for (let index = 0; index < 21; index += 1) {
      const result = await service.importArchive({
        archive,
        archiveHash: inspection.archiveHash,
        mode: "replace",
        expectedRevision: revision,
      })
      revision = result.revision
    }

    expect((await readdir(path.join(root, "backups", "protection"))).length).toBe(20)
  })

  it("rejects an incomplete archive before creating a transaction", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const archive = await service.exportArchive()
    const malformed = structuredClone(archive) as Record<string, any>
    delete malformed.runtime.settings

    await expect(service.inspectArchive(malformed)).rejects.toThrow()
    await expect(readdir(path.join(root, ".transactions"))).rejects.toMatchObject({
      code: "ENOENT",
    })
  })

  it("rejects archive working copies and versions with invalid canvas records", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)

    const invalidWorkingCopyArchive = await service.exportArchive()
    invalidWorkingCopyArchive.runtime.workingCopies.push({
      sourceKey: "invalid:mock",
      source: { kind: "invalid", presetId: "mock" },
      draft: {},
      updatedAt: "2026-07-01T00:00:00.000Z",
    } as any)
    await expect(service.inspectArchive(invalidWorkingCopyArchive)).rejects.toThrow()

    const invalidVersionArchive = await service.exportArchive()
    invalidVersionArchive.runtime.templates.push({
      id: "invalid-version-template",
      name: "Invalid version template",
      description: "",
      width: 40,
      height: 20,
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      archivedAt: null,
      currentVersionId: "invalid-version",
      fieldOrder: [],
    })
    invalidVersionArchive.runtime.versions.push({
      id: "invalid-version",
      templateId: "invalid-version-template",
      version: 1,
      kind: "saved",
      createdAt: "2026-07-01T00:00:00.000Z",
      label: "Invalid mock version",
      document: {},
    } as any)
    await expect(service.inspectArchive(invalidVersionArchive)).rejects.toThrow()

    const invalidElementArchive = await service.exportArchive()
    invalidElementArchive.runtime.templates.push({
      id: "invalid-element-template",
      name: "Invalid element template",
      description: "",
      width: 40,
      height: 20,
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      archivedAt: null,
      currentVersionId: "invalid-element-version",
      fieldOrder: [],
    })
    invalidElementArchive.runtime.versions.push({
      id: "invalid-element-version",
      templateId: "invalid-element-template",
      version: 1,
      kind: "saved",
      createdAt: "2026-07-01T00:00:00.000Z",
      label: "Invalid mock element",
      document: { ...mockDocument("Invalid mock element"), elements: [{}] },
    } as any)
    await expect(service.inspectArchive(invalidElementArchive)).rejects.toThrow()
  })

  it("rejects duplicate records inside an imported archive", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const archive = await service.exportArchive()
    const timestamp = "2026-07-01T00:00:00.000Z"
    const template = {
      id: "duplicate-template",
      name: "Duplicate template",
      description: "",
      width: 40,
      height: 20,
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
      currentVersionId: "duplicate-version",
      fieldOrder: [],
    }
    archive.runtime.templates.push(template, { ...template })
    await expect(service.inspectArchive(archive)).rejects.toThrow("duplicate template")

    const materialArchive = await service.exportArchive()
    const material = {
      id: "duplicate-material-a",
      fullName: "Duplicate material",
      description: "",
      deviceDetails: "",
      matrixCode: "DUPLICATE-MATRIX",
      packagingRemark: "",
      currentQuantity: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
      labelBindings: [],
    }
    materialArchive.inventory.materials.push(material, {
      ...material,
      id: "duplicate-material-b",
    })
    await expect(service.inspectArchive(materialArchive)).rejects.toThrow("duplicate material name")
  })

  it("rejects archives with orphaned cross-record references", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const archive = await service.exportArchive()
    archive.inventory.adjustments.push({
      id: "orphan-adjustment",
      materialId: "missing-material",
      kind: "in",
      quantityDelta: 3,
      targetQuantity: null,
      quantityAfter: 3,
      note: "mock orphan",
      actor: "mock",
      createdAt: "2026-07-01T00:00:00.000Z",
    })

    await expect(service.inspectArchive(archive)).rejects.toThrow("unknown material")

    const templateArchive = await service.exportArchive()
    templateArchive.runtime.templates.push({
      id: "orphan-template",
      name: "Orphan template",
      description: "",
      width: 40,
      height: 20,
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      archivedAt: null,
      currentVersionId: "missing-version",
      fieldOrder: [],
    })
    await expect(service.inspectArchive(templateArchive)).rejects.toThrow("unknown current version")
  })

  it("recovers a prepared transaction through the shared data service", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    await mkdir(path.join(root, ".tuckmark", "transactions"), { recursive: true })
    await writeFile(
      path.join(root, ".tuckmark", "transactions", "recover.json"),
      JSON.stringify({
        schema: "tuckmark.devd-data-transaction.v1",
        revision: 1,
        writes: [
          {
            relativePath: "inventory/materials/recovered-material.json",
            value: {
              id: "recovered-material",
              fullName: "Recovered mock material",
              description: "",
              packagingRemark: "",
              currentQuantity: 1,
              createdAt: "2026-07-01T00:00:00.000Z",
              updatedAt: "2026-07-01T00:00:00.000Z",
              labelBindings: [],
            },
          },
        ],
        deletes: [],
        event: { revision: 1, domains: ["inventory"], reason: "recovered-mock" },
      })
    )
    const service = new DevdDataService(root)

    expect((await service.readMaterials()).data.map((material) => material.id)).toContain(
      "recovered-material"
    )
    expect((await service.status()).revision).toBe(1)
  })

  it("persists demand reservations, linked outbound consumption, and archive export", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-data-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { id: "demand-material", fullName: "Demand mock material" },
    })
    await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 1,
      args: {
        materialId: "demand-material",
        input: { kind: "in", quantity: 10, actor: "web" },
      },
    })
    const draft = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 2,
      args: {
        name: "DEVD 需求",
        lines: [
          {
            materialId: "demand-material",
            fullName: "Demand mock material",
            baseQuantity: 5,
          },
        ],
      },
    })
    const demandId = draft.data.id
    const lineId = draft.data.lines[0].id

    const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8")) as {
      counts: { demands: number }
    }
    expect(manifest.counts).toMatchObject({ demands: 1 })

    const active = await service.mutateInventory({
      command: "activate-demand",
      expectedRevision: 3,
      args: { demandId, actor: "web" },
    })
    expect(active.data.lines[0].activeReservedQuantity).toBe(5)

    const consumed = await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 4,
      args: {
        materialId: "demand-material",
        input: {
          kind: "out",
          quantity: 2,
          actor: "web",
          demandId,
          demandLineId: lineId,
        },
      },
    })
    expect(consumed.data.material.currentQuantity).toBe(8)
    expect(consumed.data.demand.lines[0]).toMatchObject({
      fulfilledQuantity: 2,
      activeReservedQuantity: 3,
    })

    const archive = await service.exportArchive()
    expect(archive.inventory.demands).toHaveLength(1)
    expect(archive.inventory.demands[0]?.lines[0]?.activeReservedQuantity).toBe(3)
    const inspection = await service.inspectArchive(archive)
    expect(inspection.summary.demands).toBe(1)
    const broken = structuredClone(archive)
    const brokenDemand = broken.inventory.demands[0]
    const brokenLine = brokenDemand?.lines[0]
    if (!brokenDemand || !brokenLine) throw new Error("missing demand fixture")
    brokenLine.materialId = "missing-material"
    await expect(service.inspectArchive(broken)).rejects.toThrow(/不存在的物料|unknown material/)
  })

  it("imports legacy DEVD archives without demands and preserves demands across replace", async () => {
    const sourceRoot = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-archive-source-"))
    const targetRoot = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-archive-target-"))
    cleanupPaths.push(sourceRoot, targetRoot)
    const source = new DevdDataService(sourceRoot)
    await source.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { id: "archive-material", fullName: "Archive mock material" },
    })
    await source.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 1,
      args: {
        materialId: "archive-material",
        input: { kind: "in", quantity: 8, actor: "test" },
      },
    })
    const draft = await source.mutateInventory({
      command: "save-demand",
      expectedRevision: 2,
      args: {
        name: "Archive demand",
        source: "archive.enet",
        lines: [
          { materialId: "archive-material", fullName: "Archive mock material", baseQuantity: 3 },
        ],
      },
    })
    const active = await source.mutateInventory({
      command: "activate-demand",
      expectedRevision: 3,
      args: { demandId: draft.data.id, actor: "test" },
    })
    const archive = await source.exportArchive()
    expect(archive.inventory.demands[0]?.lines[0]?.activeReservedQuantity).toBe(3)

    const target = new DevdDataService(targetRoot)
    const fullInspection = await target.inspectArchive(archive)
    expect(fullInspection.summary.demands).toBe(1)
    await target.importArchive({
      archive,
      archiveHash: fullInspection.archiveHash,
      mode: "replace",
      expectedRevision: 0,
    })
    const restored = await target.listDemands()
    expect(restored).toHaveLength(1)
    expect(restored[0]?.status).toBe("active")
    expect(restored[0]?.lines[0]?.activeReservedQuantity).toBe(3)

    const legacy = structuredClone(archive) as Record<string, any>
    delete legacy.inventory.demands
    const legacyInspection = await target.inspectArchive(legacy)
    expect(legacyInspection.summary.demands).toBe(0)
    await target.importArchive({
      archive: legacy,
      archiveHash: legacyInspection.archiveHash,
      mode: "replace",
      expectedRevision: (await target.status()).revision,
    })
    expect(await target.listDemands()).toEqual([])
    expect(active.data.lines[0]?.activeReservedQuantity).toBe(3)
  })

  it("rejects concurrent demand writes on a stale revision without partial updates", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-demand-conflict-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { id: "conflict-material", fullName: "Conflict mock material" },
    })
    await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 1,
      args: {
        materialId: "conflict-material",
        input: { kind: "in", quantity: 10, actor: "test" },
      },
    })
    const draft = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 2,
      args: {
        name: "Conflict demand",
        lines: [
          { materialId: "conflict-material", fullName: "Conflict mock material", baseQuantity: 5 },
        ],
      },
    })
    const results = await Promise.allSettled([
      service.mutateInventory({
        command: "activate-demand",
        expectedRevision: 3,
        args: { demandId: draft.data.id, actor: "tab-a" },
      }),
      service.mutateInventory({
        command: "activate-demand",
        expectedRevision: 3,
        args: { demandId: draft.data.id, actor: "tab-b" },
      }),
    ])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    const rejected = results.find((result) => result.status === "rejected")
    if (!rejected || rejected.status !== "rejected") throw new Error("missing conflict")
    expect(rejected.reason).toMatchObject({ code: "revision_conflict" })
    expect((await service.status()).revision).toBe(4)
    const [demand] = await service.listDemands()
    expect(demand?.name).toBe("Conflict demand")
    expect(demand?.status).toBe("active")
    expect(demand?.lines[0]?.activeReservedQuantity).toBe(5)
  })

  it("updates an active demand only after confirming reservation release", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-demand-edit-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { id: "edit-material", fullName: "Edit mock material" },
    })
    await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 1,
      args: {
        materialId: "edit-material",
        input: { kind: "in", quantity: 10, actor: "web" },
      },
    })
    const draft = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 2,
      args: {
        name: "DEVD 可编辑需求",
        buildQuantity: 2,
        lines: [
          {
            materialId: "edit-material",
            fullName: "Edit mock material",
            baseQuantity: 3,
          },
        ],
      },
    })
    const demandId = draft.data.id
    const line = draft.data.lines[0]
    const active = await service.mutateInventory({
      command: "activate-demand",
      expectedRevision: 3,
      args: { demandId, actor: "web" },
    })
    expect(active.data.lines[0].activeReservedQuantity).toBe(6)

    const args = {
      id: demandId,
      name: "DEVD 可编辑需求",
      buildQuantity: 1,
      lines: [
        {
          id: line.id,
          materialId: "edit-material",
          fullName: "Edit mock material",
          baseQuantity: 3,
        },
      ],
      actor: "web",
    }
    await expect(
      service.mutateInventory({ command: "save-demand", expectedRevision: 4, args })
    ).rejects.toThrow(/需要释放 3 个有效预留/)
    const updated = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 4,
      args: { ...args, confirmReservationRelease: true },
    })
    expect(updated.data.lines[0]).toMatchObject({
      requiredQuantity: 3,
      activeReservedQuantity: 3,
      releasedQuantity: 3,
    })
  })

  it("preserves omitted demand metadata and source when updating a draft", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-demand-metadata-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const draft = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 0,
      args: {
        name: "DEVD 元数据需求",
        source: "board.net",
        buildQuantity: 2,
        lines: [
          {
            fullName: "TPS62933DRLR",
            packageName: "SOT-583",
            description: "同步降压",
            deviceDetails: "- 输入 28V",
            baseQuantity: 2,
            quantityOverridden: true,
            requiredQuantity: 5,
          },
        ],
      },
    })
    const demandId = draft.data.id
    const line = draft.data.lines[0]
    if (!line) throw new Error("missing demand line")

    const preserved = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 1,
      args: {
        id: demandId,
        name: draft.data.name,
        lines: [{ id: line.id, fullName: line.fullName, baseQuantity: 2 }],
      },
    })
    expect(preserved.data.createdAt).toBe(draft.data.createdAt)
    expect(preserved.data.source).toBe("board.net")
    expect(preserved.data.buildQuantity).toBe(2)
    expect(preserved.data.lines[0]).toMatchObject({
      packageName: "SOT-583",
      description: "同步降压",
      deviceDetails: "- 输入 28V",
      quantityOverridden: true,
      requiredQuantity: 5,
      createdAt: line.createdAt,
    })

    const cleared = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 2,
      args: {
        id: demandId,
        name: draft.data.name,
        source: null,
        buildQuantity: 2,
        lines: [
          {
            id: line.id,
            fullName: line.fullName,
            packageName: "",
            description: "",
            deviceDetails: "",
            baseQuantity: 2,
          },
        ],
      },
    })
    expect(cleared.data.source).toBeNull()
    expect(cleared.data.lines[0]?.packageName).toBeUndefined()
    expect(cleared.data.lines[0]?.description).toBe("")
    expect(cleared.data.lines[0]?.deviceDetails).toBe("")
  })

  it("stores demand idempotency keys on creation and preserves them on update", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-demand-idempotency-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    const draft = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 0,
      args: {
        name: "DEVD 幂等需求",
        idempotencyKey: "approval-789",
        lines: [{ fullName: "TPS62933DRLR", baseQuantity: 1 }],
      },
    })
    expect(draft.data.idempotencyKey).toBe("approval-789")
    const line = draft.data.lines[0]
    if (!line) throw new Error("missing demand line")

    const updated = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 1,
      args: {
        id: draft.data.id,
        name: draft.data.name,
        idempotencyKey: "overwrite-attempt",
        lines: [{ id: line.id, fullName: line.fullName, baseQuantity: 1 }],
      },
    })
    expect(updated.data.idempotencyKey).toBe("approval-789")
    const [stored] = await service.listDemands()
    expect(stored?.idempotencyKey).toBe("approval-789")
  })

  it("rejects corrupt reservation aggregates when reading legacy or modified demand files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-demand-aggregate-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { id: "aggregate-material", fullName: "Aggregate mock material" },
    })
    await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 1,
      args: {
        materialId: "aggregate-material",
        input: { kind: "in", quantity: 2, actor: "web" },
      },
    })
    const demandPath = path.join(root, "inventory", "demands", "legacy-demand.json")
    await mkdir(path.dirname(demandPath), { recursive: true })
    const legacyDemand = {
      id: "legacy-demand",
      name: "Legacy demand",
      status: "active",
      lines: [
        {
          id: "legacy-demand-line",
          demandId: "legacy-demand",
          materialId: "aggregate-material",
          fullName: "Aggregate mock material",
          baseQuantity: 2,
          requiredQuantity: 2,
          activeReservedQuantity: 2,
          createdAt: "2026-07-20T00:00:00.000Z",
          updatedAt: "2026-07-20T00:00:00.000Z",
        },
      ],
      createdAt: "2026-07-20T00:00:00.000Z",
      updatedAt: "2026-07-20T00:00:00.000Z",
    }
    await writeFile(demandPath, JSON.stringify(legacyDemand))
    const listed = await service.listDemands()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({
      buildQuantity: 1,
      lines: [
        {
          description: "",
          deviceDetails: "",
          activeReservedQuantity: 2,
        },
      ],
    })
    expect(listed[0]?.lines[0]?.packageName).toBeUndefined()

    await writeFile(
      demandPath,
      JSON.stringify({
        ...legacyDemand,
        lines: [
          {
            ...legacyDemand.lines[0],
            requiredQuantity: 5,
            activeReservedQuantity: 3,
          },
        ],
      })
    )
    await expect(service.listDemands()).rejects.toThrow(/有效预留超过当前库存/)
    await expect(service.readDemands()).rejects.toThrow(/有效预留超过当前库存/)

    await writeFile(
      demandPath,
      JSON.stringify({
        ...legacyDemand,
        status: "draft",
        lines: [
          {
            ...legacyDemand.lines[0],
            fulfilledQuantity: 1,
          },
        ],
      })
    )
    await expect(service.listDemands()).rejects.toThrow(/草稿需求行不能有消耗或预留数量/)
    await expect(service.readDemands()).rejects.toThrow(/草稿需求行不能有消耗或预留数量/)
  })

  it("rejects demand links on non-out adjustments without writing inventory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-demand-link-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { id: "link-material", fullName: "Link mock material" },
    })
    const draft = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 1,
      args: {
        name: "Link demand",
        lines: [{ materialId: "link-material", fullName: "Link mock material", baseQuantity: 1 }],
      },
    })
    const line = draft.data.lines[0]
    if (!line) throw new Error("missing demand line")

    await expect(
      service.mutateInventory({
        command: "apply-adjustment",
        expectedRevision: 2,
        args: {
          materialId: "link-material",
          input: {
            kind: "in",
            quantity: 1,
            actor: "web",
            demandId: draft.data.id,
            demandLineId: line.id,
          },
        },
      })
    ).rejects.toThrow(/只有出库可以关联需求行/)
    expect((await service.status()).revision).toBe(2)
    expect((await service.readMaterials()).data[0]?.currentQuantity).toBe(0)
    expect((await service.readAdjustments("link-material")).data).toEqual([])
  })

  it("auto-completes an active demand after an edit leaves every line fulfilled", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-devd-demand-auto-complete-"))
    cleanupPaths.push(root)
    const service = new DevdDataService(root)
    await service.mutateInventory({
      command: "save-material",
      expectedRevision: 0,
      args: { id: "auto-material", fullName: "Auto mock material" },
    })
    await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 1,
      args: {
        materialId: "auto-material",
        input: { kind: "in", quantity: 10, actor: "web" },
      },
    })
    const draft = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 2,
      args: {
        name: "Auto complete demand",
        lines: [{ materialId: "auto-material", fullName: "Auto mock material", baseQuantity: 6 }],
      },
    })
    const active = await service.mutateInventory({
      command: "activate-demand",
      expectedRevision: 3,
      args: { demandId: draft.data.id, actor: "web" },
    })
    const line = active.data.lines[0]
    if (!line) throw new Error("missing active demand line")
    await service.mutateInventory({
      command: "apply-adjustment",
      expectedRevision: 4,
      args: {
        materialId: "auto-material",
        input: {
          kind: "out",
          quantity: 2,
          actor: "web",
          demandId: draft.data.id,
          demandLineId: line.id,
        },
      },
    })
    const completed = await service.mutateInventory({
      command: "save-demand",
      expectedRevision: 5,
      args: {
        id: draft.data.id,
        name: draft.data.name,
        buildQuantity: 1,
        lines: [
          {
            id: line.id,
            materialId: "auto-material",
            fullName: "Auto mock material",
            baseQuantity: 6,
            quantityOverridden: true,
            requiredQuantity: 2,
          },
        ],
        actor: "web",
        confirmReservationRelease: true,
      },
    })
    expect(completed.data.status).toBe("completed")
    expect(completed.data.lines[0]).toMatchObject({
      fulfilledQuantity: 2,
      activeReservedQuantity: 0,
      releasedQuantity: 4,
    })
  })
})
