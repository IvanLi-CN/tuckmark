import { describe, expect, it, vi } from "vitest"

import type { ApiClient } from "../api-client.js"
import { createAssistantTools, WRITE_TOOL_NAMES } from "./tools.js"

/** Every write tool says so in its own description. */
const APPROVAL_MARKER = "Requires user approval"

describe("browser assistant tools", () => {
  it("ships every write tool in the approval list", () => {
    // The transport derives its approval rules from this list: a renamed or
    // missing write tool would silently run without asking the user. The
    // catalog is checked against what each tool says about itself, so a new
    // write tool that forgets this list fails here instead of in production.
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact: async () => ({ status: "ready" }),
      getRuntimeStatus: async () => ({}),
    })
    const declared = Object.entries(tools)
      .filter(([, definition]) => {
        const description = definition.description
        return typeof description === "string" && description.includes(APPROVAL_MARKER)
      })
      .map(([name]) => name)
    expect(new Set(declared)).toEqual(new Set(WRITE_TOOL_NAMES))
  })

  it("delegates print.execute to the active runtime print path", async () => {
    const printArtifact = vi.fn(async () => ({ status: "ready" }))
    const tools = createAssistantTools({
      surface: "browser-static",
      apiClient: {} as ApiClient,
      previewCandidate: async () => {
        throw new Error("not used")
      },
      printArtifact,
      getRuntimeStatus: async () => ({}),
    })
    const execute = tools.print_execute?.execute as
      | ((input: unknown) => Promise<unknown>)
      | undefined
    expect(execute).toBeTypeOf("function")
    const result = await execute?.({ artifactId: "artifact-1", printerId: "printer-1" })
    expect(printArtifact).toHaveBeenCalledWith({
      artifactId: "artifact-1",
      printerId: "printer-1",
    })
    expect(result).toMatchObject({
      result: { status: "ready" },
      surface: "browser-static",
    })
  })
})
