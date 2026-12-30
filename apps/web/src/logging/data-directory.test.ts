import { describe, expect, it, vi } from "vitest"

import {
  DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY,
  DiagnosticsDataDirectoryPersistence,
} from "./data-directory.js"
import { DIAGNOSTIC_CODES, DIAGNOSTIC_LOG_SEGMENT_BYTES, type DiagnosticEvent } from "./types.js"

const NOW = Date.parse("2026-12-17T08:00:00.000Z")

function createEvent(index: number, overrides: Partial<DiagnosticEvent> = {}): DiagnosticEvent {
  return {
    id: `event-${index}`,
    timestamp: new Date(NOW + index).toISOString(),
    level: "warn",
    scope: "api",
    code: DIAGNOSTIC_CODES.apiRequest,
    message: "API 请求失败。",
    traceId: `trace-${index}`,
    data: {
      method: "GET",
      path: "/api/data/status",
      status: 503,
      requestId: `trace-${index}`,
    },
    ...overrides,
  }
}

function createMemoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
    removeItem: (key: string) => {
      values.delete(key)
    },
  }
}

function createNotFoundError(message: string): Error {
  return Object.assign(new Error(message), { name: "NotFoundError" })
}

/** Minimal in-memory File System Access directory used as the `logs/` handle. */
function createFakeLogsDirectory(
  files: Map<string, string>,
  permission: PermissionState = "granted"
) {
  const fileHandle = (name: string): FileSystemFileHandle =>
    ({
      kind: "file",
      name,
      async getFile() {
        return new File([files.get(name) ?? ""], name)
      },
      async createWritable(options?: FileSystemCreateWritableOptions) {
        let content = options?.keepExistingData ? (files.get(name) ?? "") : ""
        return {
          async seek() {},
          async write(value: unknown) {
            if (typeof value === "string") {
              content += value
              return
            }
            if (value instanceof Blob) {
              content += await value.text()
              return
            }
            if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
              content += new TextDecoder().decode(value)
            }
          },
          async truncate() {},
          async close() {
            files.set(name, content)
          },
        } as unknown as FileSystemWritableFileStream
      },
    }) as FileSystemFileHandle

  const directory: FileSystemDirectoryHandle = {
    kind: "directory",
    name: "logs",
    async getDirectoryHandle() {
      return directory
    },
    async getFileHandle(name: string, options?: FileSystemGetFileOptions) {
      if (!files.has(name) && !options?.create) {
        throw createNotFoundError(`Missing file: ${name}`)
      }
      if (!files.has(name)) {
        files.set(name, "")
      }
      return fileHandle(name)
    },
    async removeEntry(name: string) {
      files.delete(name)
    },
    async queryPermission() {
      return permission
    },
    async requestPermission() {
      return permission
    },
    async isSameEntry() {
      return false
    },
    async resolve() {
      return null
    },
    async *entries() {},
    async *values() {
      for (const name of files.keys()) {
        yield fileHandle(name)
      }
    },
    async *keys() {
      for (const name of files.keys()) {
        yield name
      }
    },
    async *[Symbol.asyncIterator]() {},
  } as FileSystemDirectoryHandle
  return directory
}

function createDirectoryRoot(logs: FileSystemDirectoryHandle): FileSystemDirectoryHandle {
  return {
    kind: "directory",
    name: "data",
    async getDirectoryHandle() {
      return logs
    },
    async getFileHandle() {
      throw createNotFoundError("No files at the root.")
    },
    async removeEntry() {},
    async queryPermission() {
      return "granted"
    },
    async requestPermission() {
      return "granted"
    },
    async isSameEntry() {
      return false
    },
    async resolve() {
      return null
    },
    async *entries() {},
    async *values() {},
    async *keys() {},
    async *[Symbol.asyncIterator]() {},
  } as FileSystemDirectoryHandle
}

describe("data directory diagnostics persistence", () => {
  it("stays off by default and never contacts DEVD", async () => {
    const fetchMock = vi.fn()
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage: createMemoryStorage(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => NOW,
    })
    persistence.configure({ surface: "server-http", mode: "runtime" })
    expect(persistence.status()).toMatchObject({ mode: "off", enabled: false, target: null })

    persistence.enqueue(createEvent(1))
    await persistence.flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("batches to POST /api/diagnostics/events and degrades once when DEVD rejects it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    const onDegraded = vi.fn()
    const storage = createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" })
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => NOW,
      onDegraded,
    })
    persistence.configure({ surface: "server-http", mode: "runtime" })
    expect(persistence.status()).toMatchObject({
      mode: "remote",
      enabled: true,
      target: "logs/web-20261217.jsonl",
    })

    persistence.enqueue(createEvent(1, { data: { status: 503, apiKey: "SENTINEL-KEY" } }))
    persistence.enqueue(createEvent(2))
    await persistence.flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("/api/diagnostics/events")
    expect(init.method).toBe("POST")
    const body = JSON.parse(String(init.body)) as { events: DiagnosticEvent[] }
    expect(body.events).toHaveLength(2)
    expect(body.events[0]?.data).not.toHaveProperty("apiKey")
    expect(JSON.stringify(body)).not.toContain("SENTINEL-KEY")

    const failing = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
      fetchImpl: vi
        .fn()
        .mockResolvedValue(new Response("nope", { status: 503 })) as unknown as typeof fetch,
      now: () => NOW,
      onDegraded,
    })
    failing.configure({ surface: "server-http", mode: "runtime" })
    failing.enqueue(createEvent(3))
    await failing.flush()
    expect(failing.status()).toMatchObject({
      mode: "degraded",
      reason: "DEVD diagnostics rejected the batch (HTTP 503).",
    })
    expect(onDegraded).toHaveBeenCalledTimes(1)

    failing.enqueue(createEvent(4))
    await failing.flush()
    expect(failing.status().mode).toBe("degraded")
  })

  it("flushes immediately at the 50 event batch threshold", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => NOW,
    })
    persistence.configure({ surface: "server-http", mode: "runtime" })
    for (let index = 0; index < 50; index += 1) {
      persistence.enqueue(createEvent(index))
    }
    await persistence.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect((JSON.parse(String(init.body)) as { events: unknown[] }).events).toHaveLength(50)
  })

  it("restores remote mode when availability refreshes after a degraded batch", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("nope", { status: 503 }))
      .mockResolvedValue(new Response('{"accepted":1}', { status: 200 }))
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => NOW,
    })
    persistence.configure({ surface: "server-http", mode: "runtime" })
    expect(persistence.status().mode).toBe("remote")

    persistence.enqueue(createEvent(1))
    await persistence.flush()
    expect(persistence.status()).toMatchObject({ mode: "degraded", available: true })

    await persistence.refreshAvailability()
    expect(persistence.status()).toMatchObject({
      mode: "remote",
      reason: null,
      available: true,
      unavailableReason: null,
    })

    persistence.enqueue(createEvent(2))
    await persistence.flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("appends browser-static events to logs/web-YYYYMMDD.jsonl through the handle", async () => {
    const files = new Map<string, string>()
    const handle = createFakeLogsDirectory(files)
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "browser-static",
      storage: createMemoryStorage(),
      loadHandle: async () => createDirectoryRoot(handle),
      now: () => NOW,
    })
    persistence.configure({ surface: "browser-static", mode: "runtime" })
    await persistence.setEnabled(true)
    expect(persistence.status()).toMatchObject({
      mode: "file",
      enabled: true,
      target: "logs/web-20261217.jsonl",
    })

    persistence.enqueue(
      createEvent(1, {
        message: "Bearer SENTINEL-BEARER",
        data: { status: 503, prompt: "SENTINEL-PROMPT", headers: "SENTINEL-HEADERS" },
      })
    )
    await persistence.flush()

    const written = files.get("web-20261217.jsonl") ?? ""
    expect(written).toContain("event-1")
    expect(written).not.toContain("SENTINEL-BEARER")
    expect(written).not.toContain("SENTINEL-PROMPT")
    expect(written).not.toContain("SENTINEL-HEADERS")
    expect(written).not.toContain("/Users/")
  })

  it("keeps events emitted before browser-static activation finishes", async () => {
    const files = new Map<string, string>()
    const handle = createFakeLogsDirectory(files)
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "browser-static",
      storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
      loadHandle: async () => createDirectoryRoot(handle),
      now: () => NOW,
    })
    persistence.configure({ surface: "browser-static", mode: "runtime" })
    persistence.enqueue(createEvent(1))
    for (let index = 0; index < 12; index += 1) await Promise.resolve()
    await persistence.flush()
    expect(files.get("web-20261217.jsonl") ?? "").toContain("event-1")
  })

  it("segments at 5 MB and prunes files older than seven days", async () => {
    const files = new Map<string, string>([
      ["web-20261217.jsonl", "x".repeat(DIAGNOSTIC_LOG_SEGMENT_BYTES)],
      ["web-20260101.jsonl", "old"],
    ])
    const handle = createFakeLogsDirectory(files)
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "browser-static",
      storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
      loadHandle: async () => createDirectoryRoot(handle),
      now: () => NOW,
    })
    persistence.configure({ surface: "browser-static", mode: "runtime" })
    await persistence.setEnabled(true)
    persistence.enqueue(createEvent(1))
    await persistence.flush()

    expect(files.has("web-20261217-01.jsonl")).toBe(true)
    expect(files.get("web-20261217-01.jsonl")).toContain("event-1")
    expect(files.has("web-20260101.jsonl")).toBe(false)
  })

  it("caps daily segments and rotates the oldest browser log segment", async () => {
    const files = new Map<string, string>()
    for (let segment = 0; segment < 20; segment += 1) {
      const name =
        segment === 0
          ? "web-20261217.jsonl"
          : `web-20261217-${String(segment).padStart(2, "0")}.jsonl`
      files.set(
        name,
        JSON.stringify(
          createEvent(segment, { timestamp: new Date(NOW + segment * 100).toISOString() })
        )
      )
    }
    const handle = createFakeLogsDirectory(files)
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "browser-static",
      storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
      loadHandle: async () => createDirectoryRoot(handle),
      now: () => NOW,
      segmentBytes: 1,
    })
    persistence.configure({ surface: "browser-static", mode: "runtime" })
    await persistence.setEnabled(true)
    persistence.enqueue(createEvent(1, { timestamp: new Date(NOW + 5_000).toISOString() }))
    await persistence.flush()

    expect(files.size).toBe(20)
    expect(files.get("web-20261217.jsonl")).toContain("event-1")
    expect(files.has("web-20261217-19.jsonl")).toBe(true)

    persistence.enqueue(createEvent(2, { timestamp: new Date(NOW + 5_001).toISOString() }))
    await persistence.flush()
    expect(files.get("web-20261217.jsonl")).toContain("event-1")
    expect(files.get("web-20261217-01.jsonl")).toContain("event-2")
    expect(files.get("web-20261217-01.jsonl")).not.toContain("event-1")
  })

  it("disables the toggle without an attached data directory", async () => {
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "browser-static",
      storage: createMemoryStorage(),
      loadHandle: async () => null,
      now: () => NOW,
    })
    persistence.configure({ surface: "browser-static", mode: "runtime" })
    await persistence.refreshAvailability()
    expect(persistence.status()).toMatchObject({
      available: false,
      unavailableReason: "尚未连接数据目录；请先在数据目录卡片接入目录。",
    })
    await persistence.setEnabled(true)
    expect(persistence.status()).toMatchObject({ mode: "degraded", enabled: true })
  })

  it("never writes in demo mode even with a stored opt-in", async () => {
    const fetchMock = vi.fn()
    const files = new Map<string, string>()
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
      fetchImpl: fetchMock as unknown as typeof fetch,
      loadHandle: async () => createDirectoryRoot(createFakeLogsDirectory(files)),
      now: () => NOW,
    })
    persistence.configure({ surface: "server-http", mode: "demo" })
    expect(persistence.status()).toMatchObject({
      available: false,
      enabled: false,
      unavailableReason: "演示模式不会写入真实数据目录。",
    })
    persistence.enqueue(createEvent(1))
    await persistence.flush()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(files.size).toBe(0)
  })

  it("flushes a pending batch on the two second timer", async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
      const persistence = new DiagnosticsDataDirectoryPersistence({
        surface: "server-http",
        storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
        fetchImpl: fetchMock as unknown as typeof fetch,
        now: () => NOW,
      })
      persistence.configure({ surface: "server-http", mode: "runtime" })
      persistence.enqueue(createEvent(1))
      expect(fetchMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(2_000)
      await persistence.flush()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("reads sanitized DEVD events for the exported bundle", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          events: [
            {
              id: "server-1",
              timestamp: "2026-12-17T08:00:00.000Z",
              level: "warn",
              scope: "api",
              code: "api.request",
              message: "Bearer SENTINEL-BEARER",
              traceId: "trace-1",
              data: { status: 503, apiKey: "SENTINEL-KEY" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    )
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage: createMemoryStorage(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => NOW,
    })
    persistence.configure({ surface: "server-http", mode: "runtime" })
    const result = await persistence.readServerEvents()
    expect(result.state).toBe("included")
    expect(result.events).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledWith("/api/diagnostics/events?limit=5000&source=devd", {
      headers: { accept: "application/json" },
    })
    expect(result.events[0]?.message).toBe("credential [redacted]")
    expect(result.events[0]?.data).not.toHaveProperty("apiKey")

    const unavailable = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage: createMemoryStorage(),
      fetchImpl: vi.fn().mockRejectedValue(new Error("offline")) as unknown as typeof fetch,
      now: () => NOW,
    })
    unavailable.configure({ surface: "server-http", mode: "runtime" })
    expect(await unavailable.readServerEvents()).toEqual({ state: "unavailable", events: [] })

    const browserStatic = new DiagnosticsDataDirectoryPersistence({
      surface: "browser-static",
      storage: createMemoryStorage(),
      now: () => NOW,
    })
    expect(await browserStatic.readServerEvents()).toEqual({ state: "none", events: [] })
  })

  it("calls fetch with a global receiver for remote writes and server event reads", async () => {
    const receivers: unknown[] = []
    const fetchImpl = vi.fn(function (this: unknown) {
      receivers.push(this)
      return Promise.resolve(new Response("{}", { status: 200 }))
    })
    const persistence = new DiagnosticsDataDirectoryPersistence({
      surface: "server-http",
      storage: createMemoryStorage({ [DIAGNOSTICS_DATA_DIRECTORY_STORAGE_KEY]: "true" }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
    })
    persistence.configure({ surface: "server-http", mode: "runtime" })

    persistence.enqueue(createEvent(1))
    await persistence.flush()
    await persistence.readServerEvents()

    expect(receivers).toHaveLength(2)
    expect(receivers.every((receiver) => receiver === globalThis)).toBe(true)
  })
})
