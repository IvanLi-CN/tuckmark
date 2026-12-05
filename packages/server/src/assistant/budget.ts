/**
 * Durable projection of per-turn budget violations.
 *
 * The harness aborts a turn when the server monitor stops it, which stores the
 * turn as `aborted`. The violation file lets every later snapshot keep showing
 * `budget-exceeded` for that turn while the generated content stays untouched.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"

import type { AssistantError, AssistantLayout } from "@tuckmark/assistant"

const BUDGET_SCHEMA = "tuckmark.assistant-budget.v1"
const MAX_VIOLATIONS = 50

export type AssistantBudgetReason = "model-steps" | "tool-calls" | "wall-clock" | "tokens"

export type AssistantBudgetViolation = {
  readonly turnId: string
  readonly submissionId: string
  readonly reason: AssistantBudgetReason
  readonly message: string
  readonly at: number
}

type StoredBudget = {
  readonly schema: typeof BUDGET_SCHEMA
  readonly violations: AssistantBudgetViolation[]
}

function isViolation(value: unknown): value is AssistantBudgetViolation {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.turnId === "string" &&
    typeof record.submissionId === "string" &&
    (record.reason === "model-steps" ||
      record.reason === "tool-calls" ||
      record.reason === "wall-clock" ||
      record.reason === "tokens") &&
    typeof record.message === "string" &&
    typeof record.at === "number"
  )
}

export function budgetErrorOf(violation: AssistantBudgetViolation): AssistantError {
  return {
    code: "budget-exceeded",
    message: violation.message,
    retryable: true,
  }
}

export class AssistantBudgetStore {
  #queue: Promise<void> = Promise.resolve()

  constructor(private readonly layout: AssistantLayout) {}

  async list(conversationId: string): Promise<AssistantBudgetViolation[]> {
    await this.#queue
    const stored = await this.#read(conversationId)
    return stored.violations
  }

  async record(conversationId: string, violation: AssistantBudgetViolation): Promise<void> {
    const work = async () => {
      const stored = await this.#read(conversationId)
      const violations = [
        ...stored.violations.filter((item) => item.turnId !== violation.turnId),
        violation,
      ]
      await this.#write(conversationId, violations.slice(-MAX_VIOLATIONS))
    }
    const next = this.#queue.then(work, work)
    this.#queue = next.catch(() => undefined)
    await next
  }

  async #read(conversationId: string): Promise<StoredBudget> {
    try {
      const raw = await readFile(this.#path(conversationId), "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        (parsed as Record<string, unknown>).schema === BUDGET_SCHEMA &&
        Array.isArray((parsed as Record<string, unknown>).violations)
      ) {
        return {
          schema: BUDGET_SCHEMA,
          violations: ((parsed as Record<string, unknown>).violations as unknown[]).filter(
            isViolation
          ),
        }
      }
    } catch {
      // Missing or corrupt budget projection starts empty.
    }
    return { schema: BUDGET_SCHEMA, violations: [] }
  }

  async #write(conversationId: string, violations: AssistantBudgetViolation[]): Promise<void> {
    const target = this.#path(conversationId)
    await mkdir(path.dirname(target), { recursive: true })
    const temporary = `${target}.${process.pid}.tmp`
    const stored: StoredBudget = { schema: BUDGET_SCHEMA, violations }
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, "utf8")
    await rename(temporary, target)
  }

  #path(conversationId: string): string {
    return path.join(this.layout.conversationDir(conversationId), "budget.json")
  }
}
