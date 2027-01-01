import { CAPABILITY_REGISTRY, getCapability } from "@tuckmark/core/capabilities"
import { describe, expect, it } from "vitest"

import { resolveCliCapabilityIds } from "./capability-map.js"

const CLI_COMMAND_SAMPLES: readonly (readonly string[])[] = [
  ["templates"],
  ["template", "list"],
  ["template", "show"],
  ["template", "import", "--file", "package.json"],
  ["template", "export", "--id", "label"],
  ["template", "export", "--id", "label", "--version", "v1"],
  ["template", "versions", "--id", "label"],
  ["template", "restore-version", "--id", "label", "--version", "v1"],
  ["template", "update", "--id", "label"],
  ["template", "rename", "--id", "label", "--name", "Label"],
  ["template", "archive", "--id", "label"],
  ["template", "restore", "--id", "label"],
  ["template", "delete", "--id", "label"],
  ["inventory", "list"],
  ["inventory", "show", "--id", "mat-1"],
  ["inventory", "create", "--full-name", "Label"],
  ["inventory", "create", "--full-name", "Label", "--bindings", "[]"],
  ["inventory", "update", "--id", "mat-1"],
  ["inventory", "update", "--id", "mat-1", "--bindings", "[]"],
  ["inventory", "archive", "--id", "mat-1"],
  ["inventory", "restore", "--id", "mat-1"],
  ["inventory", "delete", "--id", "mat-1"],
  ["inventory", "adjust", "--id", "mat-1"],
  ["inventory", "print", "--id", "mat-1"],
  ["agent-import", "catalog"],
  ["config", "get-data-dir"],
  ["config", "set-data-dir"],
  ["printers"],
  ["probe", "--printer", "p1"],
  ["preview", "--template", "label"],
  ["batch-preview", "--template", "label", "--csv", "rows.csv"],
  ["print", "--printer", "p1", "--artifact", "a1"],
  ["print", "--printer", "p1", "--artifacts", "[]"],
  ["template-package", "validate", "--file", "package.json"],
  ["template-package", "preview", "--file", "package.json"],
  ["template-package", "packets", "--file", "package.json"],
  ["template-package", "print", "--printer", "p1", "--file", "package.json"],
  ["diagnostics", "summary", "--file", "bundle.zip"],
]

describe("CLI capability adapter", () => {
  it("maps every CLI command sample to registered, CLI-supported capabilities", () => {
    for (const argv of CLI_COMMAND_SAMPLES) {
      const ids = resolveCliCapabilityIds(argv)
      expect(ids.length, `no capability mapped for ${argv.join(" ")}`).toBeGreaterThan(0)
      for (const id of ids) {
        const capability = getCapability(id)
        expect(capability, `unregistered capability ${id}`).toBeDefined()
        expect(capability?.surfaces.cli).not.toBe("unsupported")
      }
    }
  })

  it("covers every capability the matrix declares supported on the CLI", () => {
    const covered = new Set(CLI_COMMAND_SAMPLES.flatMap((argv) => resolveCliCapabilityIds(argv)))
    const cliCapabilities = CAPABILITY_REGISTRY.filter(
      (capability) => capability.surfaces.cli !== "unsupported"
    )
    for (const capability of cliCapabilities) {
      expect(covered.has(capability.id), `CLI adapter missing ${capability.id}`).toBe(true)
    }
  })

  it("keeps batch print and single print on distinct capability paths", () => {
    expect(resolveCliCapabilityIds(["print", "--artifacts", "[]"])).toEqual(["batch.preview_print"])
    expect(resolveCliCapabilityIds(["print", "--artifact", "a1"])).toEqual(["print.single_preview"])
    expect(resolveCliCapabilityIds(["print", "--artifact", "a1", "--artifacts", "[]"])).toEqual([
      "print.single_preview",
    ])
  })

  it("attributes conditional flags to their exact capabilities", () => {
    expect(
      resolveCliCapabilityIds(["template", "export", "--id", "label", "--version", "v1"])
    ).toEqual(["template.export", "template.version_history"])
    expect(
      resolveCliCapabilityIds(["inventory", "create", "--full-name", "Label", "--bindings", "[]"])
    ).toEqual(["inventory.save_material", "inventory.binding_print"])
    expect(resolveCliCapabilityIds(["inventory", "print", "--id", "mat-1"])).toEqual([
      "inventory.binding_print",
    ])
  })
})
