import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

import {
  CAPABILITY_IDS,
  CAPABILITY_REGISTRY,
  getCapability,
  getRuntimeAvailability,
  isCapabilityId,
  listCapabilities,
} from "../src/capabilities.ts"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
const matrixPath = path.join(repoRoot, "docs/specs/command-palette/contracts/capability-matrix.md")
const registrySourcePath = path.join(repoRoot, "packages/core/src/capabilities.ts")

type MatrixCapabilityRow = {
  id: string
  domain: string
  title: string
  effect: string
  modes: Record<"cli" | "assistant" | "palette", string>
}

type MatrixRuntimeRow = {
  id: string
  runtime: Record<"browser-static" | "server-http" | "demo", string>
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim())
}

function parseModeCell(cell: string): string {
  const match = /^`([a-z-]+)`/u.exec(cell)
  if (!match) {
    throw new Error(`Missing mode in capability matrix cell: ${cell}`)
  }
  return match[1] ?? ""
}

function parseAvailabilityCell(cell: string): string {
  const match = /^`([a-z]+)`$/u.exec(cell)
  if (!match) {
    throw new Error(`Missing runtime availability in capability matrix cell: ${cell}`)
  }
  return match[1] ?? ""
}

function readMatrix(): {
  capabilities: MatrixCapabilityRow[]
  runtime: MatrixRuntimeRow[]
} {
  const lines = readFileSync(matrixPath, "utf8").split("\n")
  const capabilityStart = lines.findIndex((line) =>
    line.startsWith("| capability id | 能力 | effect | CLI | AI 助手 | 命令面板 |")
  )
  if (capabilityStart < 0) {
    throw new Error("Capability table header not found in matrix.")
  }
  const runtimeStart = lines.findIndex((line) =>
    line.startsWith("| capability id | `browser-static` | `server-http` | `demo` |")
  )
  if (runtimeStart < 0) {
    throw new Error("Runtime availability table header not found in matrix.")
  }
  const capabilities: MatrixCapabilityRow[] = []
  for (let index = capabilityStart + 2; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    if (!line.startsWith("| `")) {
      break
    }
    const cells = parseTableRow(line)
    const [idCell, titleCell, effectCell, cliCell, assistantCell, paletteCell] = cells
    const id = (idCell ?? "").replaceAll("`", "")
    const [domain = "", title = ""] = (titleCell ?? "").split(" · ")
    capabilities.push({
      id,
      domain,
      title,
      effect: (effectCell ?? "").replaceAll("`", ""),
      modes: {
        cli: parseModeCell(cliCell ?? ""),
        assistant: parseModeCell(assistantCell ?? ""),
        palette: parseModeCell(paletteCell ?? ""),
      },
    })
  }
  const runtime: MatrixRuntimeRow[] = []
  for (let index = runtimeStart + 2; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    if (!line.startsWith("| `")) {
      break
    }
    const cells = parseTableRow(line)
    const id = (cells[0] ?? "").replaceAll("`", "")
    runtime.push({
      id,
      runtime: {
        "browser-static": parseAvailabilityCell(cells[1] ?? ""),
        "server-http": parseAvailabilityCell(cells[2] ?? ""),
        demo: parseAvailabilityCell(cells[3] ?? ""),
      },
    })
  }
  return { capabilities, runtime }
}

describe("capability registry", () => {
  it("declares every capability once with stable ids, effects, modes and runtime availability", () => {
    expect(CAPABILITY_REGISTRY).toHaveLength(29)
    expect(new Set(CAPABILITY_IDS).size).toBe(CAPABILITY_IDS.length)

    const effects: Record<string, true> = {
      read: true,
      write: true,
      destructive: true,
      device: true,
    }
    const modes: Record<string, true> = {
      direct: true,
      confirm: true,
      "assistant-approval": true,
      handoff: true,
      launch: true,
      unsupported: true,
    }
    const availability: Record<string, true> = {
      available: true,
      unavailable: true,
      simulated: true,
    }

    for (const capability of CAPABILITY_REGISTRY) {
      expect(capability.id.length).toBeGreaterThan(0)
      expect(capability.title.length).toBeGreaterThan(0)
      expect(capability.domain.length).toBeGreaterThan(0)
      expect(effects[capability.effect]).toBe(true)
      expect(Object.keys(capability.surfaces).sort()).toEqual(["assistant", "cli", "palette"])
      expect(Object.keys(capability.runtimeAvailability).sort()).toEqual([
        "browser-static",
        "demo",
        "server-http",
      ])
      for (const mode of Object.values(capability.surfaces)) {
        expect(modes[mode]).toBe(true)
      }
      for (const value of Object.values(capability.runtimeAvailability)) {
        expect(availability[value]).toBe(true)
      }
      expect(getCapability(capability.id)).toBe(capability)
      expect(isCapabilityId(capability.id)).toBe(true)
    }
    expect(listCapabilities()).toBe(CAPABILITY_REGISTRY)
  })

  it("matches the readable v1 capability matrix exactly", () => {
    const matrix = readMatrix()
    expect(matrix.capabilities).toHaveLength(CAPABILITY_REGISTRY.length)
    expect(matrix.runtime).toHaveLength(CAPABILITY_REGISTRY.length)

    for (const capability of CAPABILITY_REGISTRY) {
      const row = matrix.capabilities.find((entry) => entry.id === capability.id)
      expect(row, `missing capability row for ${capability.id}`).toBeDefined()
      expect(row).toEqual({
        id: capability.id,
        domain: capability.domain,
        title: capability.title,
        effect: capability.effect,
        modes: capability.surfaces,
      })

      const runtime = matrix.runtime.find((entry) => entry.id === capability.id)
      expect(runtime, `missing runtime row for ${capability.id}`).toBeDefined()
      expect(runtime?.runtime).toEqual(capability.runtimeAvailability)
      for (const surface of ["browser-static", "server-http", "demo"] as const) {
        expect(getRuntimeAvailability(capability.id, surface)).toBe(
          capability.runtimeAvailability[surface]
        )
      }
    }
  })

  it("keeps the manifest browser-safe and free of runtime dependencies", () => {
    const source = readFileSync(registrySourcePath, "utf8")
    expect(source).not.toMatch(/from\s+["']node:/u)
    expect(source).not.toMatch(/from\s+["']react/u)
    expect(source).not.toMatch(/\bdocument\b|\bwindow\b|\bprocess\.env\b/u)
  })

  it("keeps the assistant write whitelist mapped to approval-gated capabilities", () => {
    const writeCapabilities = CAPABILITY_REGISTRY.filter(
      (capability) => capability.surfaces.assistant === "assistant-approval"
    ).map((capability) => capability.id)
    expect(writeCapabilities.sort()).toEqual(
      [
        "inventory.adjust",
        "inventory.save_material",
        "print.single_preview",
        "template.save",
      ].sort()
    )
  })
})
