import type { DiagnosticEvent } from "./types.js"
import { DIAGNOSTIC_MEMORY_CAPACITY } from "./types.js"

/**
 * Fixed-capacity, oldest-first memory ring. The newest events are the ones a
 * user can export and a support reader needs first; the ring only bounds
 * memory, IndexedDB owns retention.
 */
export class DiagnosticRingBuffer {
  private readonly capacity: number
  private readonly items: Array<DiagnosticEvent | undefined>
  private start = 0
  private count = 0

  constructor(capacity = DIAGNOSTIC_MEMORY_CAPACITY) {
    this.capacity = Math.max(1, Math.floor(capacity))
    this.items = new Array(this.capacity)
  }

  push(event: DiagnosticEvent): void {
    const index = (this.start + this.count) % this.capacity
    this.items[index] = event
    if (this.count < this.capacity) {
      this.count += 1
      return
    }
    this.start = (this.start + 1) % this.capacity
  }

  list(): DiagnosticEvent[] {
    const result: DiagnosticEvent[] = []
    for (let offset = 0; offset < this.count; offset += 1) {
      const event = this.items[(this.start + offset) % this.capacity]
      if (event) {
        result.push(event)
      }
    }
    return result
  }

  last(): DiagnosticEvent | null {
    if (this.count === 0) {
      return null
    }
    const index = (this.start + this.count - 1) % this.capacity
    return this.items[index] ?? null
  }

  get size(): number {
    return this.count
  }

  clear(): void {
    this.items.fill(undefined)
    this.start = 0
    this.count = 0
  }
}
