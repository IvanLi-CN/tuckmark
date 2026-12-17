import { describe, expect, it } from "vitest"

import { isArtifactNotFoundError, readBrowserArtifact } from "./browser-runtime.js"

describe("browser artifact store", () => {
  it("marks an absent record so the assistant can answer not-found", async () => {
    // The predicate and the store's message are one contract: the assistant's
    // artifact resolver turns a miss into null and rethrows everything else.
    const error = await readBrowserArtifact("artifact-missing").then(
      () => null,
      (failure: unknown) => failure
    )
    expect(error).toBeInstanceOf(Error)
    expect(isArtifactNotFoundError(error)).toBe(true)
  })

  it("does not mistake another storage failure for a missing record", () => {
    expect(isArtifactNotFoundError(new Error("IndexedDB read failed"))).toBe(false)
    expect(isArtifactNotFoundError(undefined)).toBe(false)
    expect(isArtifactNotFoundError("Unknown artifact: artifact-1")).toBe(false)
  })
})
