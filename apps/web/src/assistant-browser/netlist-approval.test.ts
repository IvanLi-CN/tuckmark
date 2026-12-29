import { describe, expect, it } from "vitest"

import {
  buildNetlistApprovalBatch,
  matchNetlistCandidate,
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
})
