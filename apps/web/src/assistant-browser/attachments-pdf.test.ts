import { describe, expect, it, vi } from "vitest"

vi.mock("unpdf", () => ({
  getDocumentProxy: vi.fn(async () => ({
    numPages: 45,
    destroy: vi.fn(async () => undefined),
  })),
  extractText: vi.fn(async (_pdf: unknown, options: { pages: number[] }) => ({
    totalPages: 45,
    text: `page ${options.pages[0] ?? 0}`,
  })),
}))

import { readAttachment } from "./attachments.js"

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
})
