import { recordDemoMutation } from "./demo-runtime.js"

/**
 * Demo writes must never touch durable browser storage. Every demo-owned key
 * lives in this process-local map so a reload returns to the seeded scene and a
 * real workspace can never be contaminated by a demo session.
 */
const memory = new Map<string, string>()

export const demoMemoryStorage = {
  getItem(key: string): string | null {
    return memory.get(key) ?? null
  },
  setItem(key: string, value: string): void {
    memory.set(key, value)
  },
  removeItem(key: string): void {
    memory.delete(key)
  },
  reset(): void {
    memory.clear()
  },
}

export function readDemoJson<T>(key: string, fallback: T): T {
  const raw = memory.get(key)
  if (!raw) {
    return fallback
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeDemoJson(key: string, value: unknown, label: string): void {
  memory.set(key, JSON.stringify(value))
  recordDemoMutation({ kind: "sync", label })
}
