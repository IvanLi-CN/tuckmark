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
import { joinDemoPath, resolveRuntimeEntryPath } from "./demo-url-state.js"
import { runtimeStorageKey } from "./runtime-storage.js"

describe("demo path joining", () => {
  it("treats the server-http root base as empty", () => {
    expect(joinDemoPath("/", "/canvas")).toBe("/canvas")
    expect(joinDemoPath("", "/canvas")).toBe("/canvas")
    expect(joinDemoPath("/demo", "/canvas")).toBe("/demo/canvas")
  })

  it("resolves the runtime entry as the demo mount sibling", () => {
    expect(resolveRuntimeEntryPath("/demo")).toBe("/")
    expect(resolveRuntimeEntryPath("/tuckmark/demo")).toBe("/tuckmark/")
    expect(resolveRuntimeEntryPath("")).toBe("/")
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
})

describe("demo bootstrap scene selection", () => {
  afterEach(() => {
    resetDemoBootstrapForTest()
  })

  it("keeps a formal route in runtime mode on the runtime entry", () => {
    expect(ensureDemoBootstrap("", "/system", { demoOnlyBuild: false })).toEqual({
      kind: "runtime",
    })
  })

  it("boots demo on the demo entry even for an unmapped path", () => {
    expect(ensureDemoBootstrap("", "/unmapped/deep", { demoOnlyBuild: true })).toEqual({
      kind: "demo",
    })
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
