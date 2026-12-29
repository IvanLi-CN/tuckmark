import { describe, expect, it } from "vitest"

import {
  isNetlistConflictAttention,
  netlistComponentFieldConflicts,
  validateNetlistCandidatePackage,
} from "./netlist-candidates.js"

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
            evidence: [{ sourceName: "board.enet", locator: "line 1-2", excerpt: "R1 R2" }],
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
            evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
            needsAttention: [],
          },
          {
            id: "c2",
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
    expect(result.package.coverage.partial).toBe(true)
    expect(result.package.coverage.unprocessed).toEqual(["模型未说明未处理范围"])
  })

  it("auto-marks partial coverage when declared and actual counts differ", () => {
    const result = validateNetlistCandidatePackage(
      packageWith({
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 2,
          componentCount: 1,
          declaredCount: 4,
          partial: false,
          unprocessed: [],
        },
      })
    )
    expect(result.errors).toEqual([])
    expect(result.package.coverage.partial).toBe(true)
    expect(result.package.coverage.unprocessed).toContain("声明 4 个实例，实际识别 2 个")
  })

  it("auto-marks partial coverage when unprocessed ranges are present", () => {
    const result = validateNetlistCandidatePackage(
      packageWith({
        coverage: {
          format: "pdf",
          formatConfidence: 0.9,
          instanceCount: 2,
          componentCount: 1,
          declaredCount: 2,
          partial: false,
          unprocessed: ["第 41-45 页"],
        },
      })
    )
    expect(result.package.coverage.partial).toBe(true)
    expect(result.warnings.some((warning) => warning.includes("自动标记为部分覆盖"))).toBe(true)
  })

  it("validates a maximum-size package without losing instances", () => {
    const instances = Array.from({ length: 2_000 }, (_, index) => ({
      designator: `R${index + 1}`,
      partName: "",
      value: "10k",
      packageName: "0402",
      quantity: 1,
      evidence: {
        sourceName: "board.enet",
        locator: `line ${index + 1}`,
        excerpt: `R${index + 1} 10k`,
      },
    }))
    const components = Array.from({ length: 1_000 }, (_, index) => ({
      id: `c${index + 1}`,
      fullName: "10kΩ/0402",
      packageName: "0402",
      quantity: 2,
      designators: [`R${index * 2 + 1}`, `R${index * 2 + 2}`],
      evidence: [
        {
          sourceName: "board.enet",
          locator: `line ${index * 2 + 1}-${index * 2 + 2}`,
          excerpt: `R${index * 2 + 1} R${index * 2 + 2} 10k`,
        },
      ],
      needsAttention: [],
    }))
    const result = validateNetlistCandidatePackage(
      packageWith({
        instances,
        components,
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 2_000,
          componentCount: 1_000,
          declaredCount: 2_000,
          partial: false,
          unprocessed: [],
        },
      })
    )
    expect(result.errors).toEqual([])
    expect(result.package.instances).toHaveLength(2_000)
    expect(result.package.components).toHaveLength(1_000)
  })

  it("rejects unreferenced and duplicate instances and propagates generated warnings", () => {
    const result = validateNetlistCandidatePackage(
      packageWith({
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
            designator: "R1",
            partName: "",
            value: "10k",
            packageName: "0402",
            quantity: 1,
            evidence: { sourceName: "board.enet", locator: "line 2", excerpt: "R1 10k" },
          },
          {
            designator: "R2",
            partName: "",
            value: "10k",
            packageName: "0402",
            quantity: 1,
            evidence: { sourceName: "board.enet", locator: "line 3", excerpt: "R2 10k" },
          },
        ],
        components: [
          {
            id: "c1",
            fullName: "",
            packageName: "0402",
            quantity: 1,
            designators: ["R1"],
            evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" }],
            needsAttention: [],
          },
        ],
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 3,
          componentCount: 1,
          declaredCount: 3,
          partial: false,
          unprocessed: [],
        },
      })
    )
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("实例位号重复：R1"),
        expect.stringContaining("实例 R2 未被任何候选引用"),
      ])
    )
    expect(result.package.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("缺少 fullName")])
    )
  })

  it("requires evidence and flags instances without partName or value", () => {
    const result = validateNetlistCandidatePackage(
      packageWith({
        instances: [
          {
            designator: "R1",
            partName: "",
            value: "",
            packageName: "0402",
            quantity: 1,
            evidence: { sourceName: "board.enet", locator: null, excerpt: "" },
          },
        ],
        components: [
          {
            id: "c1",
            fullName: "10kΩ/0402",
            packageName: "0402",
            quantity: 1,
            designators: ["R1"],
            evidence: [],
            needsAttention: [],
          },
        ],
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 1,
          componentCount: 1,
          declaredCount: 1,
          partial: false,
          unprocessed: [],
        },
      })
    )
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("候选 c1 缺少证据"),
        expect.stringContaining("实例 R1 的证据缺少 excerpt 或 locator"),
      ])
    )
    expect(result.package.components[0]?.needsAttention).toEqual(
      expect.arrayContaining([expect.stringContaining("缺少料号与值")])
    )
    expect(result.package.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("需要关注")])
    )
  })

  it("flags conflicting instance values within one candidate", () => {
    const result = validateNetlistCandidatePackage(
      packageWith({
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
            value: "20k",
            packageName: "0402",
            quantity: 1,
            evidence: { sourceName: "board.enet", locator: "line 2", excerpt: "R2 20k" },
          },
        ],
      })
    )
    expect(result.errors).toEqual([])
    expect(result.package.components[0]?.needsAttention).toEqual(
      expect.arrayContaining([expect.stringContaining("实例值冲突：10k、20k")])
    )
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringContaining("实例值冲突")]))
  })

  it("flags partName and package conflicts as blocking attention", () => {
    const result = validateNetlistCandidatePackage(
      packageWith({
        instances: [
          {
            designator: "R1",
            partName: "RC0402",
            value: "10k",
            packageName: "0402",
            quantity: 1,
            evidence: { sourceName: "board.enet", locator: "line 1", excerpt: "R1 10k" },
          },
          {
            designator: "R2",
            partName: "RC0603",
            value: "10k",
            packageName: "0603",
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
      })
    )
    expect(result.errors).toEqual([])
    const attention = result.package.components[0]?.needsAttention ?? []
    expect(attention).toEqual(
      expect.arrayContaining([
        "实例料号冲突：RC0402、RC0603",
        "实例封装冲突：0402、0603",
        "候选封装 0402 与实例封装冲突：0402、0603",
      ])
    )
    expect(attention.every(isNetlistConflictAttention)).toBe(true)
    expect(isNetlistConflictAttention("实例 R1 缺少料号与值")).toBe(false)
    expect(
      netlistComponentFieldConflicts("0402", [
        { partName: "RC0402", value: "10k", packageName: "0402" },
      ])
    ).toEqual([])
  })
})
