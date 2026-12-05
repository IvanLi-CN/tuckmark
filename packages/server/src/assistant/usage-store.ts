/**
 * Aggregate usage ledger of the in-product assistant.
 *
 * Harness usage lives inside each conversation directory and disappears with
 * it. This ledger keeps the last projected usage of every conversation so
 * retention or explicit deletion removes directories without losing totals.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"

import type { AssistantUsage, AssistantUsageBucket } from "@tuckmark/assistant"

const USAGE_SCHEMA = "tuckmark.assistant-usage.v1"

type StoredUsage = {
  readonly schema: typeof USAGE_SCHEMA
  readonly updatedAt: string
  readonly conversations: Record<string, AssistantUsage>
}

function emptyBucket(): AssistantUsageBucket {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
    cost: 0,
  }
}

function emptyUsage(): AssistantUsage {
  return {
    ...emptyBucket(),
    requests: 0,
    models: {},
    tools: {},
  }
}

function addBucket(total: AssistantUsageBucket, next: AssistantUsageBucket): AssistantUsageBucket {
  return {
    input: total.input + next.input,
    output: total.output + next.output,
    cacheRead: total.cacheRead + next.cacheRead,
    cacheWrite: total.cacheWrite + next.cacheWrite,
    reasoning: total.reasoning + next.reasoning,
    totalTokens: total.totalTokens + next.totalTokens,
    cost: total.cost + next.cost,
  }
}

function addUsage(total: AssistantUsage, next: AssistantUsage): AssistantUsage {
  const models = { ...total.models }
  for (const [key, bucket] of Object.entries(next.models)) {
    models[key] = addBucket(models[key] ?? emptyBucket(), bucket)
  }
  const tools = { ...total.tools }
  for (const [key, bucket] of Object.entries(next.tools)) {
    tools[key] = addBucket(tools[key] ?? emptyBucket(), bucket)
  }
  return {
    ...addBucket(total, next),
    requests: total.requests + next.requests,
    models,
    tools,
  }
}

function isUsage(value: unknown): value is AssistantUsage {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.input === "number" &&
    typeof record.output === "number" &&
    typeof record.totalTokens === "number" &&
    typeof record.requests === "number" &&
    typeof record.models === "object" &&
    record.models !== null &&
    typeof record.tools === "object" &&
    record.tools !== null
  )
}

export class AssistantUsageStore {
  #queue: Promise<void> = Promise.resolve()
  readonly #path: string

  constructor(
    assistantDir: string,
    private readonly now: () => number = Date.now
  ) {
    this.#path = path.join(assistantDir, "usage.json")
  }

  async record(conversationId: string, usage: AssistantUsage): Promise<void> {
    const work = async () => {
      const stored = await this.#read()
      await this.#write({
        ...stored,
        updatedAt: new Date(this.now()).toISOString(),
        conversations: { ...stored.conversations, [conversationId]: usage },
      })
    }
    const next = this.#queue.then(work, work)
    this.#queue = next.catch(() => undefined)
    await next
  }

  async aggregate(): Promise<AssistantUsage> {
    await this.#queue
    const stored = await this.#read()
    let total = emptyUsage()
    for (const usage of Object.values(stored.conversations)) {
      total = addUsage(total, usage)
    }
    return total
  }

  async #read(): Promise<StoredUsage> {
    try {
      const raw = await readFile(this.#path, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        (parsed as Record<string, unknown>).schema === USAGE_SCHEMA
      ) {
        const conversations = (parsed as Record<string, unknown>).conversations
        if (typeof conversations === "object" && conversations !== null) {
          const entries = Object.entries(conversations as Record<string, unknown>).filter(
            (entry): entry is [string, AssistantUsage] => isUsage(entry[1])
          )
          return {
            schema: USAGE_SCHEMA,
            updatedAt:
              typeof (parsed as Record<string, unknown>).updatedAt === "string"
                ? ((parsed as Record<string, unknown>).updatedAt as string)
                : new Date(0).toISOString(),
            conversations: Object.fromEntries(entries),
          }
        }
      }
    } catch {
      // Missing or corrupt usage projection starts empty.
    }
    return { schema: USAGE_SCHEMA, updatedAt: new Date(0).toISOString(), conversations: {} }
  }

  async #write(stored: StoredUsage): Promise<void> {
    await mkdir(path.dirname(this.#path), { recursive: true })
    const temporary = `${this.#path}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, "utf8")
    await rename(temporary, this.#path)
  }
}
