import { describe, expect, it, vi } from "vitest"

import type { ApiClient } from "../api-client.js"
import { createAssistantTools } from "./tools.js"

describe("browser assistant tools", () => {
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
    const execute = tools["print.execute"]?.execute as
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
