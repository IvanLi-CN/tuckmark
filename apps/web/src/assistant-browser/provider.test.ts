import { afterEach, describe, expect, it, vi } from "vitest"

import { AssistantProviderError, listBrowserModels } from "./provider.js"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("listBrowserModels", () => {
  it("trims baseUrl and apiKey before requesting the model list", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "model-b" }, { id: "model-a" }, { id: "model-a" }] }),
    }))
    vi.stubGlobal("fetch", fetchMock)

    const models = await listBrowserModels({
      baseUrl: "  https://example.test/v1///  ",
      apiKey: "  secret-key  ",
    })
    expect(models).toEqual(["model-a", "model-b"])
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/v1/models",
      expect.objectContaining({ headers: { Authorization: "Bearer secret-key" } })
    )
  })

  it("rejects whitespace-only configuration before fetching", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    await expect(listBrowserModels({ baseUrl: "   ", apiKey: "secret" })).rejects.toBeInstanceOf(
      AssistantProviderError
    )
    await expect(
      listBrowserModels({ baseUrl: "https://example.test/v1", apiKey: "   " })
    ).rejects.toBeInstanceOf(AssistantProviderError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
