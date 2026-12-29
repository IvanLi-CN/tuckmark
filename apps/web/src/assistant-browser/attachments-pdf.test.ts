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
})
