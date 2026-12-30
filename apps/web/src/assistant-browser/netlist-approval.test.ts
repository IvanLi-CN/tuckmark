import { describe, expect, it } from "vitest"

import {
  buildNetlistApprovalBatch,
  matchNetlistCandidate,
  netlistBatchMatchMaterials,
  readNetlistCandidateToolArgs,
  resolveNetlistCandidateVerdicts,
} from "./netlist-approval.js"

function packageValue(overrides: Record<string, unknown> = {}) {
  return {
    schema: "tuckmark.netlist-components.v1",
    source: { name: "board.enet", inputType: "text", format: "enet" },
    instances: [
      {
        designator: "C1",
        partName: "",
        value: "100nF",
        packageName: "0402",
        quantity: 1,
        evidence: { sourceName: "board.enet", locator: "line 1", excerpt: "C1 100nF" },
      },
    ],
    components: [
      {
        id: "c1",
        fullName: "100nF/0402/±10%/50V/X7R",
        packageName: "0402",
        quantity: 1,
        designators: ["C1"],
        evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "C1 100nF" }],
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
    warnings: [],
    ...overrides,
  }
}

const material = {
  id: "material-1",
  fullName: "100nF/0402/±10%/50V/X7R",
  packageName: "0402",
  currentQuantity: 7,
  description: "",
  deviceDetails: "",
  packagingRemark: "",
  createdAt: "2026-07-20T00:00:00.000Z",
  updatedAt: "2026-07-20T00:00:00.000Z",
  labelBindings: [],
}

describe("netlist approval helpers", () => {
  it("matches exact inventory, reports case/parameter hints as ambiguous, and keeps new items", () => {
    const args = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue(),
    })
    const batch = buildNetlistApprovalBatch(args, [material])
    expect(batch.items[0]?.match).toMatchObject({
      status: "existing",
      materialId: "material-1",
      currentQuantity: 7,
    })

    const component = args.package.components[0]
    if (!component) throw new Error("missing component")
    expect(
      matchNetlistCandidate({ ...component, fullName: "100nf/0402/±10%/50V/X7R" }, [material])
        .status
    ).toBe("ambiguous")
    expect(
      matchNetlistCandidate({ ...component, fullName: "100nF/0402/±10%/50V/X7R 陶瓷电容" }, [
        material,
      ]).status
    ).toBe("ambiguous")
    expect(matchNetlistCandidate({ ...component, fullName: "10kΩ/0402" }, [material]).status).toBe(
      "new"
    )
  })

  it("requires a single action and explicit partial acknowledgement", () => {
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
        coverage: {
          format: "pdf",
          formatConfidence: 0.8,
          instanceCount: 1,
          componentCount: 1,
          declaredCount: 1,
          partial: true,
          unprocessed: ["page 3"],
        },
      }),
    })
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [material],
        verdicts: [{ itemId: "c1", decision: "add", reason: null }],
      })
    ).toThrow(/请选择/)
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [material],
        verdicts: [{ itemId: "c1", decision: "add", reason: null, action: "create-demand" }],
      })
    ).toThrow(/部分覆盖/)
    const resolved = resolveNetlistCandidateVerdicts({
      toolArgs,
      materials: [material],
      verdicts: [
        {
          itemId: "c1",
          decision: "add",
          reason: null,
          action: "create-demand",
          partialConfirmed: true,
          edits: { quantity: 2, designators: ["C1", "C2"], fullName: "100nF/0402" },
        },
      ],
    })
    expect(resolved.action).toBe("create-demand")
    expect(resolved.selected[0]).toMatchObject({
      fullName: "100nF/0402",
      quantity: 2,
      designators: ["C1", "C2"],
    })
  })

  it("accepts split rows from one candidate and rejects duplicate row ids", () => {
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue(),
    })
    const resolved = resolveNetlistCandidateVerdicts({
      toolArgs,
      materials: [material],
      verdicts: [
        {
          itemId: "c1",
          rowId: "c1~1",
          decision: "add",
          reason: null,
          action: "create-demand",
          edits: { fullName: "100nF/0402-A", quantity: 1, designators: ["C1"] },
        },
        {
          itemId: "c1",
          rowId: "c1~2",
          decision: "add",
          reason: null,
          action: "create-demand",
          edits: { fullName: "100nF/0402-B", quantity: 1, designators: ["C2"] },
        },
      ],
    })
    expect(resolved.selected.map((row) => ({ id: row.id, designators: row.designators }))).toEqual([
      { id: "c1~1", designators: ["C1"] },
      { id: "c1~2", designators: ["C2"] },
    ])
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [material],
        verdicts: [
          { itemId: "c1", rowId: "c1~1", decision: "add", reason: null, action: "create-demand" },
          { itemId: "c1", rowId: "c1~1", decision: "skip", reason: null, action: "create-demand" },
        ],
      })
    ).toThrow(/重复标记/)
  })

  it("marks explicit package and base name clearing for existing-material writes", () => {
    const base = packageValue()
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
        components: [{ ...base.components[0], baseName: "100nF" }],
      }),
    })
    const resolved = resolveNetlistCandidateVerdicts({
      toolArgs,
      materials: [material],
      verdicts: [
        {
          itemId: "c1",
          decision: "add",
          reason: null,
          action: "write-materials",
          edits: {
            fullName: "100nF/0402/±10%/50V/X7R",
            baseName: "",
            packageName: "",
            quantity: 1,
            designators: ["C1"],
          },
        },
      ],
    })
    expect(resolved.selected[0]).toMatchObject({
      baseName: "",
      baseNameCleared: true,
      packageName: "",
      packageNameCleared: true,
    })
  })

  it("applies per-instance edits and rejects inconsistent designator totals", () => {
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue(),
    })
    const resolved = resolveNetlistCandidateVerdicts({
      toolArgs,
      materials: [material],
      verdicts: [
        {
          itemId: "c1",
          decision: "add",
          reason: null,
          action: "create-demand",
          edits: {
            fullName: "100nF/0402",
            instances: [
              {
                designator: "C1",
                partName: "",
                value: "100nF",
                packageName: "0402",
                quantity: 2,
              },
            ],
          },
        },
      ],
    })
    expect(resolved.selected[0]).toMatchObject({
      quantity: 2,
      designators: ["C1"],
    })
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [material],
        verdicts: [
          {
            itemId: "c1",
            decision: "add",
            reason: null,
            action: "create-demand",
            edits: {
              fullName: "100nF/0402",
              quantity: 3,
              instances: [
                {
                  designator: "C1",
                  partName: "",
                  value: "100nF",
                  packageName: "0402",
                  quantity: 2,
                },
              ],
            },
          },
        ],
      })
    ).toThrow(/数量与实例合计/)
  })

  it("honors merged-away skips and rejects designators shared by two selected rows", () => {
    const components = [
      {
        id: "c1",
        fullName: "10kΩ/0402",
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
        quantity: 1,
        designators: ["R2"],
        evidence: [{ sourceName: "board.enet", locator: "line 2", excerpt: "R2 10k" }],
        needsAttention: [],
      },
    ]
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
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
        components,
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 2,
          componentCount: 2,
          declaredCount: 2,
          partial: false,
          unprocessed: [],
        },
      }),
    })
    const resolved = resolveNetlistCandidateVerdicts({
      toolArgs,
      materials: [],
      verdicts: [
        { itemId: "c1", rowId: "c1", decision: "add", reason: null, action: "write-materials" },
        {
          itemId: "c2",
          rowId: "c2",
          decision: "skip",
          reason: "已合并到上一行",
          action: "write-materials",
        },
      ],
    })
    expect(resolved.selected.map((row) => row.id)).toEqual(["c1"])
    expect(resolved.skipped).toEqual([{ id: "c2", reason: "已合并到上一行" }])

    const duplicated = components.map((component) => ({
      ...component,
      fullName: `${component.fullName}-${component.id}`,
      quantity: 2,
      designators: ["R1", "R2"],
    }))
    const duplicatedArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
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
        components: duplicated,
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 2,
          componentCount: 2,
          declaredCount: 2,
          partial: false,
          unprocessed: [],
        },
      }),
    })
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs: duplicatedArgs,
        materials: [],
        verdicts: [
          { itemId: "c1", decision: "add", reason: null, action: "write-materials" },
          { itemId: "c2", decision: "add", reason: null, action: "write-materials" },
        ],
      })
    ).toThrow(/位号 R1/)
  })

  it("propagates validator warnings, drops skipped rows, and preserves omitted instance edits", () => {
    const base = packageValue()
    const component = base.components[0]
    if (!component) throw new Error("missing component")
    const args = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
        components: [
          { ...component, id: "c1", fullName: "", skipped: true },
          { ...component, id: "c2", fullName: "100nF/0402/±10%/50V/X7R" },
        ],
        coverage: {
          ...base.coverage,
          componentCount: 2,
        },
      }),
    })
    expect(args.package.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("缺少 fullName")])
    )
    const batch = buildNetlistApprovalBatch(args, [])
    expect(batch.items.map((item) => item.id)).toEqual(["c2"])
    expect(batch.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("缺少 fullName")])
    )
    const resolved = resolveNetlistCandidateVerdicts({
      toolArgs: args,
      materials: [],
      verdicts: [
        {
          itemId: "c2",
          decision: "add",
          reason: null,
          action: "write-materials",
          edits: { fullName: "100nF/0402", instances: [{ quantity: 1 }] },
        },
      ],
    })
    expect(resolved.selected[0]).toMatchObject({
      fullName: "100nF/0402",
      designators: ["C1"],
      quantity: 1,
    })
  })

  it("rejects missing fullName instead of deriving one from instance values", () => {
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
        components: [
          {
            id: "c1",
            fullName: "",
            packageName: "0402",
            quantity: 1,
            designators: ["C1"],
            evidence: [{ sourceName: "board.enet", locator: "line 1", excerpt: "C1 100nF" }],
            needsAttention: [],
          },
        ],
      }),
    })
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [],
        verdicts: [
          {
            itemId: "c1",
            decision: "add",
            reason: null,
            action: "create-demand",
            edits: {
              fullName: "",
              instances: [{ designator: "C1", value: "100nF", packageName: "0402" }],
            },
          },
        ],
      })
    ).toThrow(/缺少 fullName/)
  })

  it("rejects duplicate fullName for both create-demand and write-materials", () => {
    const components = [
      {
        id: "c1",
        fullName: "10kΩ/0402",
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
        quantity: 1,
        designators: ["R2"],
        evidence: [{ sourceName: "board.enet", locator: "line 2", excerpt: "R2 10k" }],
        needsAttention: [],
      },
    ]
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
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
        components,
        coverage: {
          format: "enet",
          formatConfidence: 1,
          instanceCount: 2,
          componentCount: 2,
          declaredCount: 2,
          partial: false,
          unprocessed: [],
        },
      }),
    })
    for (const action of ["create-demand", "write-materials"] as const) {
      expect(() =>
        resolveNetlistCandidateVerdicts({
          toolArgs,
          materials: [],
          verdicts: [
            { itemId: "c1", decision: "add", reason: null, action },
            { itemId: "c2", decision: "add", reason: null, action },
          ],
        })
      ).toThrow(/fullName 重复：10kΩ\/0402/)
    }
  })

  it("blocks unresolved field conflicts for both actions and allows explicit skip", () => {
    const base = packageValue()
    const component = base.components[0]
    if (!component) throw new Error("missing component")
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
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
          {
            designator: "R3",
            partName: "",
            value: "10k",
            packageName: "0603",
            quantity: 1,
            evidence: { sourceName: "board.enet", locator: "line 3", excerpt: "R3 10k" },
          },
        ],
        components: [
          {
            ...component,
            id: "c1",
            fullName: "10kΩ/0402",
            quantity: 2,
            designators: ["R1", "R2"],
          },
          {
            ...component,
            id: "c2",
            fullName: "10kΩ/0603",
            packageName: "0603",
            quantity: 1,
            designators: ["R3"],
            evidence: [{ sourceName: "board.enet", locator: "line 3", excerpt: "R3 10k" }],
          },
        ],
        coverage: {
          ...base.coverage,
          instanceCount: 3,
          componentCount: 2,
          declaredCount: 3,
        },
      }),
    })
    expect(toolArgs.package.components[0]?.needsAttention).toEqual(
      expect.arrayContaining(["实例值冲突：10k、20k"])
    )
    for (const action of ["create-demand", "write-materials"] as const) {
      expect(() =>
        resolveNetlistCandidateVerdicts({
          toolArgs,
          materials: [],
          verdicts: [
            { itemId: "c1", decision: "add", reason: null, action },
            { itemId: "c2", decision: "add", reason: null, action },
          ],
        })
      ).toThrow(/候选 c1 存在未解决冲突：实例值冲突：10k、20k/)
    }
    const resolved = resolveNetlistCandidateVerdicts({
      toolArgs,
      materials: [],
      verdicts: [
        { itemId: "c1", decision: "skip", reason: "值冲突待确认", action: "create-demand" },
        { itemId: "c2", decision: "add", reason: null, action: "create-demand" },
      ],
    })
    expect(resolved.selected.map((row) => row.id)).toEqual(["c2"])
    expect(resolved.skipped).toEqual([{ id: "c1", reason: "值冲突待确认" }])
  })

  it("recomputes derived baseName/variantName after fullName edits", () => {
    const base = packageValue()
    const component = base.components[0]
    if (!component) throw new Error("missing component")
    const derivedArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
        components: [
          { ...component, fullName: "10kΩ/0402", baseName: "10kΩ", variantName: "0402" },
        ],
      }),
    })
    const derived = resolveNetlistCandidateVerdicts({
      toolArgs: derivedArgs,
      materials: [],
      verdicts: [
        {
          itemId: "c1",
          decision: "add",
          reason: null,
          action: "write-materials",
          edits: { fullName: "20kΩ/0402" },
        },
      ],
    })
    expect(derived.selected[0]).toMatchObject({
      fullName: "20kΩ/0402",
      baseName: "20kΩ",
      variantName: "0402",
    })

    const singleName = resolveNetlistCandidateVerdicts({
      toolArgs: derivedArgs,
      materials: [],
      verdicts: [
        {
          itemId: "c1",
          decision: "add",
          reason: null,
          action: "write-materials",
          edits: { fullName: "20kΩ" },
        },
      ],
    })
    expect(singleName.selected[0]).toMatchObject({
      fullName: "20kΩ",
      baseName: "20kΩ",
      variantName: "",
    })

    const explicitArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
        components: [
          {
            ...component,
            fullName: "10kΩ/0402",
            baseName: "RC0402",
            variantName: "10k",
          },
        ],
      }),
    })
    const explicit = resolveNetlistCandidateVerdicts({
      toolArgs: explicitArgs,
      materials: [],
      verdicts: [
        {
          itemId: "c1",
          decision: "add",
          reason: null,
          action: "write-materials",
          edits: { fullName: "20kΩ/0402" },
        },
      ],
    })
    expect(explicit.selected[0]).toMatchObject({
      fullName: "20kΩ/0402",
      baseName: "RC0402",
      variantName: "10k",
    })
  })

  it("rejects invalid or missing actions and unapproved batch items", () => {
    const base = packageValue()
    const component = base.components[0]
    const instance = base.instances[0]
    if (!component || !instance) throw new Error("missing fixture")
    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue({
        instances: [
          { ...instance, designator: "C1" },
          {
            ...instance,
            designator: "C2",
            evidence: { sourceName: "board.enet", locator: "line 2", excerpt: "C2 100nF" },
          },
        ],
        components: [
          { ...component, id: "c1", designators: ["C1"], fullName: "100nF/0402-A" },
          {
            ...component,
            id: "c2",
            designators: ["C2"],
            fullName: "100nF/0402-B",
            evidence: [{ sourceName: "board.enet", locator: "line 2", excerpt: "C2 100nF" }],
          },
        ],
        coverage: {
          ...base.coverage,
          instanceCount: 2,
          componentCount: 2,
          declaredCount: 2,
        },
      }),
    })
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [],
        verdicts: [
          {
            itemId: "c1",
            decision: "add",
            reason: null,
            action: "bogus" as never,
          },
        ],
      })
    ).toThrow(/动作无法识别/)
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [],
        verdicts: [
          { itemId: "c1", decision: "add", reason: null, action: "create-demand" },
          { itemId: "c2", decision: "add", reason: null },
        ],
      })
    ).toThrow(/请选择/)
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [],
        verdicts: [{ itemId: "c1", decision: "add", reason: null, action: "create-demand" }],
      })
    ).toThrow(/缺少候选 c2/)
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [],
        verdicts: [
          { itemId: "c1", decision: "add", reason: null, action: "create-demand" },
          { itemId: "c2", decision: "add", reason: null, action: "write-materials" },
        ],
      })
    ).toThrow(/只能选择/)
  })

  it("normalizes ohm suffixes and ignores empty normalized names", () => {
    const component = packageValue().components[0]
    if (!component) throw new Error("missing component")
    const resistor = {
      ...material,
      id: "material-r",
      fullName: "10kΩ/0402",
      packageName: "0402",
      currentQuantity: 3,
    }
    expect(matchNetlistCandidate({ ...component, fullName: "10k/0402" }, [resistor]).status).toBe(
      "ambiguous"
    )
    expect(
      matchNetlistCandidate({ ...component, fullName: "10k ohm/0402" }, [resistor]).status
    ).toBe("ambiguous")
    const capacitor = { ...material, id: "material-c", fullName: "电容", packageName: "" }
    const resistorWord = { ...material, id: "material-rw", fullName: "电阻", packageName: "" }
    expect(matchNetlistCandidate({ ...component, fullName: "电阻" }, [capacitor]).status).toBe(
      "new"
    )
    expect(matchNetlistCandidate({ ...component, fullName: "电阻" }, [resistorWord]).status).toBe(
      "existing"
    )
  })

  it("carries the full inventory snapshot so edited names match non-original materials", () => {
    const args = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue(),
    })
    const other = {
      ...material,
      id: "material-2",
      fullName: "20kΩ/0402",
      currentQuantity: 12,
    }
    const archived = {
      ...material,
      id: "material-archived",
      fullName: "10kΩ/0603",
      packageName: "0603",
      currentQuantity: 3,
      archivedAt: "2026-01-01T00:00:00.000Z",
    }
    const batch = buildNetlistApprovalBatch(args, [material, other, archived])
    expect(batch.materials).toHaveLength(3)
    expect(batch.materials).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "material-2", currentQuantity: 12 }),
        expect.objectContaining({
          id: "material-archived",
          archivedAt: "2026-01-01T00:00:00.000Z",
        }),
      ])
    )
    const known = netlistBatchMatchMaterials(batch)
    expect(known).toHaveLength(3)
    expect(
      matchNetlistCandidate({ fullName: "20kΩ/0402", packageName: "0402" }, known)
    ).toMatchObject({
      status: "existing",
      materialId: "material-2",
      currentQuantity: 12,
    })
  })

  it("reports archived same-name materials as ambiguous and blocks write-materials", () => {
    const component = packageValue().components[0]
    if (!component) throw new Error("missing component")
    const archived = {
      ...material,
      id: "material-archived",
      archivedAt: "2026-01-01T00:00:00.000Z",
    }
    const archivedMatch = matchNetlistCandidate(component, [archived])
    expect(archivedMatch).toMatchObject({ status: "ambiguous", materialId: null })
    expect(archivedMatch.note).toContain("库存中存在已归档同名物料")

    const toolArgs = readNetlistCandidateToolArgs({
      name: "控制板",
      package: packageValue(),
    })
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: [archived],
        verdicts: [{ itemId: "c1", decision: "add", reason: null, action: "write-materials" }],
      })
    ).toThrow(/已归档同名物料/u)
    const demand = resolveNetlistCandidateVerdicts({
      toolArgs,
      materials: [archived],
      verdicts: [{ itemId: "c1", decision: "add", reason: null, action: "create-demand" }],
    })
    expect(demand.selected[0]?.match).toMatchObject({ status: "ambiguous", materialId: null })

    const duplicate = [material, { ...material, id: "material-2" }]
    expect(() =>
      resolveNetlistCandidateVerdicts({
        toolArgs,
        materials: duplicate,
        verdicts: [{ itemId: "c1", decision: "add", reason: null, action: "write-materials" }],
      })
    ).toThrow(/库存匹配存在歧义/u)
  })
})
