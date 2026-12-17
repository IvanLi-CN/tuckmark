import { describe, expect, it } from "vitest"

import { DiagnosticRingBuffer } from "./ring-buffer.js"
import type { DiagnosticEvent } from "./types.js"

function event(index: number): DiagnosticEvent {
  return {
    id: `event-${index}`,
    timestamp: new Date(Date.UTC(2026, 11, 17, 0, 0, index)).toISOString(),
    level: "info",
    scope: "app",
    code: "app.boot",
    message: null,
    traceId: null,
    data: { index },
  }
}

describe("diagnostic ring buffer", () => {
  it("keeps insertion order while below capacity", () => {
    const ring = new DiagnosticRingBuffer(3)
    ring.push(event(1))
    ring.push(event(2))
    expect(ring.list().map((item) => item.id)).toEqual(["event-1", "event-2"])
    expect(ring.last()?.id).toBe("event-2")
  })

  it("evicts the oldest event once full", () => {
    const ring = new DiagnosticRingBuffer(3)
    for (let index = 1; index <= 5; index += 1) {
      ring.push(event(index))
    }
    expect(ring.size).toBe(3)
    expect(ring.list().map((item) => item.id)).toEqual(["event-3", "event-4", "event-5"])
    expect(ring.last()?.id).toBe("event-5")
  })

  it("returns a copy and clears fully", () => {
    const ring = new DiagnosticRingBuffer(2)
    ring.push(event(1))
    const listed = ring.list()
    listed.pop()
    expect(ring.size).toBe(1)
    ring.clear()
    expect(ring.list()).toEqual([])
    expect(ring.last()).toBeNull()
  })
})
