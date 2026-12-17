import { describe, expect, it } from "vitest"

import { collectDirectoryFilesFromDirectoryHandle } from "./data-directory-service.js"

interface DirectoryTree {
  [key: string]: string | DirectoryTree
}

function createNotFoundError(message: string): Error {
  return Object.assign(new Error(message), { name: "NotFoundError" })
}

function createDirectoryHandle(name: string, tree: DirectoryTree): FileSystemDirectoryHandle {
  const createFile = (fileName: string, directory: DirectoryTree): FileSystemFileHandle =>
    ({
      kind: "file",
      name: fileName,
      async getFile() {
        const content = directory[fileName]
        if (typeof content !== "string") {
          throw createNotFoundError(`Missing file: ${fileName}`)
        }
        return {
          name: fileName,
          size: content.length,
          lastModified: 0,
          async text() {
            return content
          },
        } as File
      },
    }) as FileSystemFileHandle

  const createDirectory = (
    directoryName: string,
    value: DirectoryTree
  ): FileSystemDirectoryHandle =>
    ({
      kind: "directory",
      name: directoryName,
      async *values() {
        for (const [entryName, entryValue] of Object.entries(value)) {
          yield typeof entryValue === "string"
            ? createFile(entryName, value)
            : createDirectory(entryName, entryValue)
        }
      },
      async getDirectoryHandle(entryName: string) {
        const next = value[entryName]
        if (!next || typeof next === "string") {
          throw createNotFoundError(`Missing directory: ${entryName}`)
        }
        return createDirectory(entryName, next)
      },
      async getFileHandle(entryName: string) {
        if (typeof value[entryName] !== "string") {
          throw createNotFoundError(`Missing file: ${entryName}`)
        }
        return createFile(entryName, value)
      },
      async removeEntry() {},
      async queryPermission() {
        return "granted" as const
      },
      async requestPermission() {
        return "granted" as const
      },
      async isSameEntry() {
        return false
      },
      async resolve() {
        return null
      },
      async *entries() {},
      async *keys() {},
      async *[Symbol.asyncIterator]() {},
    }) as FileSystemDirectoryHandle

  return createDirectory(name, tree)
}

describe("data directory archive walk", () => {
  it("keeps diagnostics logs and backups out of the managed business tree", async () => {
    const handle = createDirectoryHandle("data", {
      "manifest.json": "{}",
      "settings/app-settings.json": "{}",
      logs: {
        "web-20261217.jsonl": '{"id":"log-event"}\n',
        "devd-20261217.jsonl": '{"id":"server-event"}\n',
      },
      backups: {
        manual: {
          "backup.json": "{}",
        },
      },
      inventory: {
        materials: {
          "material-1.json": "{}",
        },
      },
    })

    const files = await collectDirectoryFilesFromDirectoryHandle(handle)
    expect(files.has("manifest.json")).toBe(true)
    expect(files.has("inventory/materials/material-1.json")).toBe(true)
    for (const key of files.keys()) {
      expect(key.startsWith("logs/")).toBe(false)
      expect(key.startsWith("backups/")).toBe(false)
    }
    expect([...files.values()].join("\n")).not.toContain("log-event")
    expect([...files.values()].join("\n")).not.toContain("server-event")
  })
})
