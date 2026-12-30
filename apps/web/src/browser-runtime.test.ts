import { describe, expect, it } from "vitest"

import {
  isArtifactNotFoundError,
  previewCanvasInBrowser,
  previewSafeTextInBrowser,
  readBrowserArtifact,
} from "./browser-runtime.js"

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

  it("rejects oversized canvas and safe-text previews before rendering", async () => {
    const renderOptions = {
      printerModel: "P2",
      printerDpi: 203,
      paperType: "continuous" as const,
      threshold: 150,
      printWidthDots: 384,
      xOffsetDots: 0,
      yOffsetDots: 0,
      printStrengthLevel: 0 as const,
      previewScale: 4,
    }
    await expect(
      previewCanvasInBrowser({
        canvas: { id: "x", name: "x", width: 4097, height: 96, elements: [] },
        renderOptions,
      })
    ).rejects.toThrow(/too big|maximum|4096/iu)
    await expect(
      previewSafeTextInBrowser({
        text: "Tuckmark",
        title: "Oversized",
        renderOptions: { ...renderOptions, printWidthDots: 100_000 },
      })
    ).rejects.toThrow(/4096|too big|maximum/iu)
  })
})
