import { describe, expect, it } from "vitest"

import { PALETTE_TOP_LEVEL_ACTIONS } from "./catalog.js"
import { searchPaletteItems } from "./search.js"

const actions = PALETTE_TOP_LEVEL_ACTIONS.filter(
  (action) =>
    action.kind !== "search" && !action.id.startsWith("nav-") && action.id !== "ask-assistant"
)

const templates = [
  {
    id: "shipping",
    name: "配送标签",
    description: "收件人与地址",
    source: "system" as const,
    width: 100,
    height: 60,
    fieldLabels: ["收件人", "地址"],
    elementCount: null,
  },
  {
    id: "asset",
    name: "资产标签",
    description: "资产编号与批次",
    source: "user-template" as const,
    width: 60,
    height: 40,
    fieldLabels: ["型号", "批次"],
    elementCount: 3,
  },
]

const materials = [
  {
    id: "mat-1",
    fullName: "0603 电阻",
    description: "10k 1%",
    packageName: "0603",
    matrixCode: "R-0603",
    currentQuantity: 120,
    archived: false,
  },
]

const recentTemplates = [
  {
    id: "shipping",
    name: "配送标签",
    description: "收件人与地址",
    usedAt: "2026-12-28T00:00:00.000Z",
  },
]

describe("palette search", () => {
  it("searches pages, commands, templates, materials and recent templates only", () => {
    const results = searchPaletteItems({
      query: "标签",
      actions,
      templates,
      materials,
      recentTemplates,
    })
    expect(results.some((item) => item.kind === "template")).toBe(true)
    expect(results.some((item) => item.kind === "recent-template")).toBe(true)
    expect(
      results.every((item) =>
        ["action", "page", "template", "material", "recent-template"].includes(item.kind)
      )
    ).toBe(true)
  })

  it("matches material fields and template fields", () => {
    const materialResults = searchPaletteItems({
      query: "0603",
      actions,
      templates,
      materials,
      recentTemplates,
    })
    expect(
      materialResults.some((item) => item.kind === "material" && item.material.id === "mat-1")
    ).toBe(true)
    const templateResults = searchPaletteItems({
      query: "批次",
      actions,
      templates,
      materials,
      recentTemplates,
    })
    expect(
      templateResults.some((item) => item.kind === "template" && item.template.id === "asset")
    ).toBe(true)
  })

  it("matches multiple tokens with AND semantics and case folding", () => {
    const both = searchPaletteItems({
      query: "0603 电阻",
      actions,
      templates,
      materials,
      recentTemplates,
    })
    expect(both.some((item) => item.kind === "material" && item.material.id === "mat-1")).toBe(true)
    const noMatch = searchPaletteItems({
      query: "0603 批次",
      actions,
      templates,
      materials,
      recentTemplates,
    })
    expect(noMatch.some((item) => item.kind === "material")).toBe(false)
    const upper = searchPaletteItems({
      query: "R-0603",
      actions,
      templates,
      materials,
      recentTemplates,
    })
    expect(upper.some((item) => item.kind === "material" && item.material.id === "mat-1")).toBe(
      true
    )
  })

  it("returns no results for an empty query and never invents records", () => {
    expect(
      searchPaletteItems({ query: "  ", actions, templates, materials, recentTemplates })
    ).toEqual([])
    expect(
      searchPaletteItems({
        query: "不存在的打印历史 artifact",
        actions,
        templates,
        materials,
        recentTemplates,
      })
    ).toEqual([])
  })
})
