import { describe, expect, it } from "vitest"

import { validateNetlistCandidatePackage } from "./netlist-candidates.js"

function packageWith(overrides: Record<string, unknown> = {}) {
  return {
    schema: "tuckmark.netlist-components.v1",
    source: { name: "board.enet", inputType: "text", format: "enet" },
    instances: [
      {
        designator: "R1",
        partName: "",
        value: "10k",
        packageName: "0402",
        quantity: 1,
        evidence: { sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" },
      },
      {
        designator: "R2",
        partName: "",
        value: "10k",
        packageName: "0402",
        quantity: 1,
        evidence: { sourceName: "board.enet", locator: "line 2", excerpt: "R2 10k" },
      },
    ],
    components: [
      {
        id: "c1",
        fullName: "10kΩ/0402",
        packageName: "0402",
        quantity: 2,
        designators: ["R1", "R2"],
        evidence: [{ sourceName: "board.enet", locator: "line 1-2", excerpt: "R1 R2" }],
        needsAttention: [],
      },
    ],
    coverage: {
      format: "enet",
      formatConfidence: 1,
      instanceCount: 2,
      componentCount: 1,
      declaredCount: 2,
      partial: false,
      unprocessed: [],
    },
    warnings: [],
    ...overrides,
  }
}

describe("netlist candidate contract", () => {
  it("accepts a valid package and flags quantity mismatches", () => {
    const valid = validateNetlistCandidatePackage(packageWith())
    expect(valid.errors).toEqual([])

    const invalid = validateNetlistCandidatePackage(
      packageWith({
        components: [
          {
            id: "c1",
            fullName: "10kΩ/0402",
            packageName: "0402",
            quantity: 3,
            designators: ["R1", "R2"],
            evidence: [],
            needsAttention: [],
          },
        ],
      })
    )
    expect(invalid.errors).toContain("候选 c1 的数量 3 与位号实例合计 2 不一致。")
  })

  it("reports missing fullName and duplicate designators across candidates", () => {
    const result = validateNetlistCandidatePackage(
      packageWith({
        components: [
          {
            id: "c1",
            fullName: "",
            packageName: "0402",
            quantity: 1,
            designators: ["R1"],
            evidence: [],
            needsAttention: [],
          },
          {
            id: "c2",
            fullName: "10kΩ/0402",
            packageName: "0402",
            quantity: 2,
            designators: ["R1", "R2"],
            evidence: [],
            needsAttention: [],
          },
        ],
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 2,
          componentCount: 2,
          declaredCount: 2,
          partial: false,
          unprocessed: [],
        },
      })
    )
    expect(result.warnings.some((warning) => warning.includes("缺少 fullName"))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes("同时出现在多个候选"))).toBe(true)
  })

  it("flags partial coverage without unprocessed items", () => {
    const result = validateNetlistCandidatePackage(
      packageWith({
        coverage: {
          format: "pdf",
          formatConfidence: 0.9,
          instanceCount: 2,
          componentCount: 1,
          declaredCount: 2,
          partial: true,
          unprocessed: [],
        },
      })
    )
    expect(result.warnings.some((warning) => warning.includes("部分覆盖"))).toBe(true)
  })
})
