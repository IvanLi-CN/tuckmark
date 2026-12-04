/**
 * Append-only tool audit of the in-product assistant.
 *
 * Records tool name, a short argument summary, result status, business
 * revision and time. It never stores API keys or full message bodies.
 * Retention is 90 days, rotated by size at 10 MB.
 */
import { randomUUID } from "node:crypto"
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"

import type { AssistantAuditEntry } from "@tuckmark/assistant"

export type { AssistantAuditEntry, AssistantAuditStatus } from "@tuckmark/assistant"

const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const AUDIT_MAX_BYTES = 10 * 1024 * 1024
const AUDIT_MAX_ENTRIES = 5_000

export type AssistantAuditRecord = Omit<AssistantAuditEntry, "id" | "at">

function isAuditEntry(value: unknown): value is AssistantAuditEntry {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.id === "string" &&
    typeof record.at === "string" &&
    (record.conversationId === undefined || typeof record.conversationId === "string") &&
    typeof record.tool === "string" &&
    (record.status === "ok" ||
      record.status === "error" ||
      record.status === "approval_required") &&
    typeof record.argumentsDigest === "string" &&
    typeof record.argumentsSummary === "string"
  )
}

export class AssistantAuditStore {
  readonly #path: string
  #queue: Promise<void> = Promise.resolve()

  constructor(
    assistantDir: string,
    private readonly now: () => number = Date.now
  ) {
    this.#path = path.join(assistantDir, "audit.jsonl")
  }

  async record(input: AssistantAuditRecord): Promise<void> {
    const entry: AssistantAuditEntry = {
      id: `audit-${randomUUID()}`,
      at: new Date(this.now()).toISOString(),
      ...input,
    }
    const work = async () => {
      await mkdir(path.dirname(this.#path), { recursive: true })
      await this.#rotateIfNeeded()
      await appendFile(this.#path, `${JSON.stringify(entry)}\n`, "utf8")
    }
    const next = this.#queue.then(work, work)
    this.#queue = next.catch(() => undefined)
    await next
  }

  async list(limit = 100): Promise<AssistantAuditEntry[]> {
    await this.#queue
    const cutoff = this.now() - AUDIT_RETENTION_MS
    let raw: string
    try {
      raw = await readFile(this.#path, "utf8")
    } catch {
      return []
    }
    const entries: AssistantAuditEntry[] = []
    for (const line of raw.split("\n")) {
      if (line.trim().length === 0) continue
      try {
        const parsed: unknown = JSON.parse(line)
        if (isAuditEntry(parsed) && Date.parse(parsed.at) >= cutoff) entries.push(parsed)
      } catch {
        // A torn line is ignored; the next append keeps the file readable.
      }
    }
    return entries.slice(-Math.max(1, Math.min(limit, AUDIT_MAX_ENTRIES)))
  }

  async #rotateIfNeeded(): Promise<void> {
    let size: number
    try {
      size = (await stat(this.#path)).size
    } catch {
      return
    }
    if (size <= AUDIT_MAX_BYTES) return
    const cutoff = this.now() - AUDIT_RETENTION_MS
    const kept: string[] = []
    try {
      const raw = await readFile(this.#path, "utf8")
      for (const line of raw.split("\n")) {
        if (line.trim().length === 0) continue
        try {
          const parsed: unknown = JSON.parse(line)
          if (isAuditEntry(parsed) && Date.parse(parsed.at) >= cutoff) kept.push(line)
        } catch {
          // Drop unreadable lines during rotation.
        }
      }
    } catch {
      return
    }
    await writeFile(
      this.#path,
      kept.length === 0 ? "" : `${kept.slice(-AUDIT_MAX_ENTRIES).join("\n")}\n`,
      "utf8"
    )
  }
}
