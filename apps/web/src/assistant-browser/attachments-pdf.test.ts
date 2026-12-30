import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const destroy = vi.fn(async () => undefined)
  const getDocumentProxy = vi.fn(async (_bytes: Uint8Array) => ({
    numPages: 45,
    destroy,
  }))
  const extractText = vi.fn(
    async (
      _pdf: unknown,
      options: { pages?: number[] }
    ): Promise<{ totalPages: number; text: string }> => ({
      totalPages: 45,
      text: `page ${options.pages?.[0] ?? 0}`,
    })
  )
  return { destroy, getDocumentProxy, extractText }
})

vi.mock("unpdf", () => ({
  getDocumentProxy: mocks.getDocumentProxy,
  extractText: mocks.extractText,
}))

import { readAttachment } from "./attachments.js"

beforeEach(() => {
  mocks.destroy.mockClear()
  mocks.getDocumentProxy.mockReset()
  mocks.getDocumentProxy.mockImplementation(async () => ({
    numPages: 45,
    destroy: mocks.destroy,
  }))
  mocks.extractText.mockReset()
  mocks.extractText.mockImplementation(async (_pdf, options) => ({
    totalPages: 45,
    text: `page ${options.pages?.[0] ?? 0}`,
  }))
})

describe("assistant PDF partial coverage", () => {
  it("marks pages beyond the local limit and lists the unprocessed range", async () => {
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "board-45-pages.pdf", { type: "application/pdf" })
    )
    expect(attachment.kind).toBe("pdf")
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(["第 41-45 页"])
    expect(attachment.text).toContain("## 第 1 页")
    expect(attachment.text).toContain("page 1")
    expect(attachment.text).toContain("仅解析前 40 页，未处理：第 41-45 页")
  })

  it("reports the truncated tail of the current page when the character limit stops extraction", async () => {
    mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 5, destroy: mocks.destroy })
    mocks.extractText.mockImplementation(async (_pdf, options) => {
      const page = options.pages?.[0] ?? 0
      return { totalPages: 5, text: page === 1 ? "x".repeat(250_000) : `page ${page}` }
    })
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "huge-page.pdf", { type: "application/pdf" })
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(expect.arrayContaining(["第 1 页尾部", "第 2-5 页"]))
    expect(attachment.text?.length).toBeLessThanOrEqual(200_000)
    expect(attachment.text).not.toContain("page 2")
  })

  it("keeps a conservative whole-page report when the header crosses a page boundary", async () => {
    mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 2, destroy: mocks.destroy })
    mocks.extractText.mockImplementation(async (_pdf, options) => ({
      totalPages: 2,
      text: (options.pages?.[0] ?? 0) === 1 ? "x".repeat(199_945) : "y".repeat(1_000),
    }))
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "boundary-flip.pdf", { type: "application/pdf" })
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(["第 2 页"])
    expect(attachment.text?.length).toBeLessThanOrEqual(200_000)
  })

  it("aborts a stalled page after the per-page timeout and keeps earlier pages", async () => {
    vi.useFakeTimers()
    try {
      mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 3, destroy: mocks.destroy })
      mocks.extractText.mockImplementation((_pdf, options) => {
        const page = options.pages?.[0] ?? 0
        if (page === 1) return Promise.resolve({ totalPages: 3, text: "page 1" })
        return new Promise<{ totalPages: number; text: string }>(() => {})
      })
      const pending = readAttachment(
        new File([new Uint8Array([1, 2, 3])], "stalled.pdf", { type: "application/pdf" })
      )
      for (let index = 0; index < 20; index += 1) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(20_000)
      const attachment = await pending
      expect(attachment.text).toContain("page 1")
      expect(attachment.truncated).toBe(true)
      expect(attachment.unprocessed).toEqual(
        expect.arrayContaining(["第 2 页（解析超时）", "第 3 页"])
      )
      expect(mocks.destroy).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps earlier pages when a later page fails to parse", async () => {
    mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 3, destroy: mocks.destroy })
    mocks.extractText.mockImplementation(async (_pdf, options) => {
      const page = options.pages?.[0] ?? 0
      if (page === 2) throw new Error("bad page stream")
      return { totalPages: 3, text: `page ${page}` }
    })
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "broken-page.pdf", { type: "application/pdf" })
    )
    expect(attachment.text).toContain("page 1")
    expect(attachment.text).not.toContain("page 3")
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(
      expect.arrayContaining(["第 2 页（解析失败）", "第 3 页"])
    )
    expect(mocks.destroy).toHaveBeenCalled()
  })

  it("stops at the total extraction budget and keeps earlier pages", async () => {
    vi.useFakeTimers()
    try {
      mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 10, destroy: mocks.destroy })
      mocks.extractText.mockImplementation((_pdf, options) => {
        const page = options.pages?.[0] ?? 0
        const deferred = Promise.withResolvers<{ totalPages: number; text: string }>()
        setTimeout(() => deferred.resolve({ totalPages: 10, text: `page ${page}` }), 10_000)
        return deferred.promise
      })
      const pending = readAttachment(
        new File([new Uint8Array([1, 2, 3])], "slow.pdf", { type: "application/pdf" })
      )
      for (let index = 0; index < 20; index += 1) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(45_000)
      const attachment = await pending
      expect(attachment.text).toContain("page 1")
      expect(attachment.text).toContain("page 4")
      expect(attachment.text).not.toContain("page 5")
      expect(attachment.truncated).toBe(true)
      expect(attachment.unprocessed).toEqual(
        expect.arrayContaining(["第 5 页（解析超时）", "第 6-10 页"])
      )
      expect(mocks.destroy).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("reports the current page tail when a page exactly fills the character limit", async () => {
    mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 3, destroy: mocks.destroy })
    mocks.extractText.mockImplementation(async (_pdf, options) => {
      const page = options.pages?.[0] ?? 0
      return {
        totalPages: 3,
        text: page === 1 ? "x".repeat(199_991) : `page ${page}`,
      }
    })
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "exact-limit.pdf", { type: "application/pdf" })
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(expect.arrayContaining(["第 1 页尾部", "第 2-3 页"]))
    expect(attachment.text?.length).toBeLessThanOrEqual(200_000)
    expect(attachment.text).not.toContain("page 2")
  })

  it("reports the previous page tail when the next page cannot fit and header consumes the budget", async () => {
    mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 2, destroy: mocks.destroy })
    mocks.extractText.mockImplementation(async (_pdf, options) => ({
      totalPages: 2,
      text: (options.pages?.[0] ?? 0) === 1 ? "x".repeat(199_990) : "y",
    }))
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "boundary-tail.pdf", { type: "application/pdf" })
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(expect.arrayContaining(["第 1 页尾部", "第 2 页"]))
    expect(attachment.text?.length).toBeLessThanOrEqual(200_000)
  })

  it("reports a fully removed short last page after the header cap", async () => {
    mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 2, destroy: mocks.destroy })
    mocks.extractText.mockImplementation(async (_pdf, options) => ({
      totalPages: 2,
      text: (options.pages?.[0] ?? 0) === 1 ? "x".repeat(199_980) : "y",
    }))
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "removed-last-page.pdf", {
        type: "application/pdf",
      })
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(expect.arrayContaining(["第 1 页尾部", "第 2 页"]))
    expect(attachment.unprocessed).not.toContain("第 2 页尾部")
    expect(attachment.text?.length).toBeLessThanOrEqual(200_000)
  })

  it("formats a single unprocessed page without a range", async () => {
    mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 41, destroy: mocks.destroy })
    mocks.extractText.mockImplementation(async (_pdf, options) => ({
      totalPages: 41,
      text: `page ${options.pages?.[0] ?? 0}`,
    }))
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "41-pages.pdf", { type: "application/pdf" })
    )
    expect(attachment.unprocessed).toEqual(["第 41 页"])
  })

  it("bounds a stalled file read by the total budget", async () => {
    vi.useFakeTimers()
    try {
      const file = new File([new Uint8Array([1, 2, 3])], "stalled-read.pdf", {
        type: "application/pdf",
      })
      Object.defineProperty(file, "arrayBuffer", {
        value: () => new Promise<ArrayBuffer>(() => {}),
      })
      const pending = readAttachment(file)
      const rejection = expect(pending).rejects.toThrow("PDF 加载超时")
      for (let index = 0; index < 20; index += 1) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(45_000)
      await rejection
      expect(mocks.getDocumentProxy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("marks truncated when the character cap cuts a page inside trailing whitespace", async () => {
    mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 2, destroy: mocks.destroy })
    mocks.extractText.mockImplementation(async (_pdf, options) => {
      const page = options.pages?.[0] ?? 0
      return {
        totalPages: 2,
        text: page === 1 ? "x".repeat(199_900) + " ".repeat(200) + "y".repeat(100) : "page 2",
      }
    })
    const attachment = await readAttachment(
      new File([new Uint8Array([1, 2, 3])], "whitespace-cut.pdf", { type: "application/pdf" })
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(expect.arrayContaining(["第 1 页尾部", "第 2 页"]))
    expect(attachment.text?.length).toBeLessThanOrEqual(200_000)
  })

  it("bounds document loading by the total budget and reports the timeout cleanly", async () => {
    vi.useFakeTimers()
    try {
      const stuck = Promise.withResolvers<{ numPages: number; destroy: typeof mocks.destroy }>()
      mocks.getDocumentProxy.mockImplementationOnce(() => stuck.promise)
      const pending = readAttachment(
        new File([new Uint8Array([1, 2, 3])], "slow-load.pdf", { type: "application/pdf" })
      )
      const rejection = expect(pending).rejects.toThrow("PDF 加载超时")
      for (let index = 0; index < 20; index += 1) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(45_000)
      await rejection
      expect(mocks.extractText).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("bounds document cleanup by the remaining total budget", async () => {
    vi.useFakeTimers()
    try {
      const stuck = Promise.withResolvers<undefined>()
      const destroy = vi.fn(() => stuck.promise)
      mocks.getDocumentProxy.mockResolvedValueOnce({ numPages: 1, destroy })
      mocks.extractText.mockResolvedValueOnce({ totalPages: 1, text: "page 1" })
      const pending = readAttachment(
        new File([new Uint8Array([1, 2, 3])], "slow-destroy.pdf", { type: "application/pdf" })
      )
      for (let index = 0; index < 20; index += 1) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(45_000)
      const attachment = await pending
      expect(attachment.text).toContain("page 1")
      expect(attachment.truncated).toBe(false)
      expect(destroy).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("uses the remaining total budget for pages after loading", async () => {
    vi.useFakeTimers()
    try {
      mocks.getDocumentProxy.mockImplementationOnce(() => {
        const deferred = Promise.withResolvers<{
          numPages: number
          destroy: typeof mocks.destroy
        }>()
        setTimeout(() => deferred.resolve({ numPages: 2, destroy: mocks.destroy }), 40_000)
        return deferred.promise
      })
      mocks.extractText.mockImplementation((_pdf, options) => {
        const page = options.pages?.[0] ?? 0
        const deferred = Promise.withResolvers<{ totalPages: number; text: string }>()
        setTimeout(() => deferred.resolve({ totalPages: 2, text: `page ${page}` }), 10_000)
        return deferred.promise
      })
      const pending = readAttachment(
        new File([new Uint8Array([1, 2, 3])], "slow-load-budget.pdf", { type: "application/pdf" })
      )
      const rejection = expect(pending).rejects.toThrow("PDF 第 1 页解析超时")
      for (let index = 0; index < 20; index += 1) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(40_000)
      for (let index = 0; index < 20; index += 1) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(5_000)
      await rejection
      expect(mocks.destroy).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
