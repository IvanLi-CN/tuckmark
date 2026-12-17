import { afterEach, describe, expect, it } from "vitest"

import { setRuntimeDataMode } from "../runtime-data-mode.js"
import { ensureDemoBootstrap, resetDemoBootstrapForTest } from "./demo-bootstrap.js"
import {
  assertDemoWriteAllowed,
  clearDemoRuntime,
  getDemoWriteBlockedMessage,
  installDemoRuntime,
  routeToDemoScene,
} from "./demo-runtime.js"
import {
  joinDemoPath,
  parseDemoRequest,
  resolveRuntimeEntryPath,
  withDemoSearch,
} from "./demo-url-state.js"
import { runtimeStorageKey } from "./runtime-storage.js"

describe("demo path joining", () => {
  it("treats the server-http root base as empty", () => {
    expect(joinDemoPath("/", "/canvas")).toBe("/canvas")
    expect(joinDemoPath("", "/canvas")).toBe("/canvas")
    expect(joinDemoPath("/tuckmark", "/canvas")).toBe("/tuckmark/canvas")
  })

  it("resolves the runtime entry as the deployed entry root", () => {
    expect(resolveRuntimeEntryPath("")).toBe("/")
    expect(resolveRuntimeEntryPath("/")).toBe("/")
    expect(resolveRuntimeEntryPath("/tuckmark")).toBe("/tuckmark/")
  })
})

describe("demo storage namespace", () => {
  afterEach(() => {
    setRuntimeDataMode(null)
  })

  it("preserves the separator so each demo namespace keeps its own keys", () => {
    setRuntimeDataMode("demo")
    expect(runtimeStorageKey("tuckmark:canvas-draft:v1:x")).toBe("tuckmark.demo:canvas-draft:v1:x")
    expect(runtimeStorageKey("tuckmark.sync-state.v1")).toBe("tuckmark.demo.sync-state.v1")
    expect(runtimeStorageKey("tuckmark.demo:canvas-draft:v1:x")).toBe(
      "tuckmark.demo:canvas-draft:v1:x"
    )
  })

  it("leaves runtime keys untouched outside demo", () => {
    expect(runtimeStorageKey("tuckmark:canvas-draft:v1:x")).toBe("tuckmark:canvas-draft:v1:x")
  })
})

describe("demo scene mapping", () => {
  it("keeps detail routes on their parent scene", () => {
    expect(routeToDemoScene("/inventory/abc")).toBe("inventory")
    expect(routeToDemoScene("/canvas/draft-processing")).toBe("canvas")
    expect(routeToDemoScene("/agent-import/demo")).toBe("agent-import")
  })

  it("resolves the assistant page and keeps presets across demo navigation", () => {
    expect(parseDemoRequest("?demo=assistant")).toMatchObject({
      kind: "demo",
      sceneId: "assistant",
    })
    expect(routeToDemoScene("/assistant")).toBe("assistant")
    expect(withDemoSearch("/assistant?preset=approval", "?demo=inventory")).toBe(
      "/assistant?preset=approval&demo=assistant"
    )
  })
})

describe("demo bootstrap scene selection", () => {
  afterEach(() => {
    resetDemoBootstrapForTest()
  })

  it("keeps a formal route in runtime mode without a demo request", () => {
    expect(ensureDemoBootstrap("", "/system")).toEqual({ kind: "runtime" })
  })

  it("boots demo when the entry names a scene", () => {
    expect(ensureDemoBootstrap("?demo=canvas", "/canvas")).toEqual({ kind: "demo" })
  })
})

describe("demo persona writes", () => {
  afterEach(() => {
    clearDemoRuntime()
  })

  it("blocks a reviewer write and allows an owner write", () => {
    installDemoRuntime({
      sceneId: "workbench",
      share: { persona: "reviewer", network: "healthy", data: "seeded" },
    })
    expect(() => assertDemoWriteAllowed()).toThrow(getDemoWriteBlockedMessage("reviewer"))

    installDemoRuntime({
      sceneId: "workbench",
      share: { persona: "owner", network: "healthy", data: "seeded" },
    })
    expect(() => assertDemoWriteAllowed()).not.toThrow()
  })

  it("is a no-op outside demo", () => {
    expect(() => assertDemoWriteAllowed()).not.toThrow()
  })
})
