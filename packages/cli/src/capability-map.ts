import type { CapabilityId } from "@tuckmark/core/capabilities"

/**
 * CLI command adapter map. Every deterministic CLI path is attributed to one
 * or more registered capabilities so the v1 matrix and CLI surface cannot
 * drift independently.
 */
export function resolveCliCapabilityIds(argv: readonly string[]): CapabilityId[] {
  const command = argv[0] ?? "help"
  const subcommand = argv[1] ?? ""
  const rest = argv.slice(2)
  const ids: CapabilityId[] = []
  const add = (...next: CapabilityId[]) => {
    for (const id of next) {
      if (!ids.includes(id)) {
        ids.push(id)
      }
    }
  }

  switch (command) {
    case "templates":
      add("template.search")
      break
    case "template":
      switch (subcommand) {
        case "list":
        case "show":
          add("template.search")
          break
        case "import":
          add("template.save", "template.import_package")
          break
        case "export":
          add("template.export")
          if (rest.includes("--version")) {
            add("template.version_history")
          }
          break
        case "versions":
        case "restore-version":
          add("template.version_history")
          break
        case "update":
        case "rename":
        case "archive":
        case "restore":
        case "delete":
          add("template.lifecycle")
          break
      }
      break
    case "inventory":
      switch (subcommand) {
        case "list":
        case "show":
          add("inventory.search")
          break
        case "create":
        case "update":
          add("inventory.save_material")
          if (rest.includes("--bindings")) {
            add("inventory.binding_print")
          }
          break
        case "archive":
        case "restore":
        case "delete":
          add("inventory.archive")
          break
        case "adjust":
          add("inventory.adjust")
          break
        case "print":
          add("inventory.binding_print")
          break
      }
      break
    case "agent-import":
      add("inventory.agent_import")
      break
    case "config":
      add("system.data_directory")
      break
    case "printers":
      add("device.list_probe", "system.runtime_status")
      break
    case "probe":
      add("device.list_probe")
      break
    case "preview":
      add("preview.artifact")
      break
    case "batch-preview":
      add("batch.organize", "batch.preview_print")
      break
    case "print": {
      const args = argv.slice(1)
      const artifactIndex = args.indexOf("--artifact")
      const hasArtifact = artifactIndex >= 0 && artifactIndex + 1 < args.length
      add(
        !hasArtifact && args.includes("--artifacts")
          ? "batch.preview_print"
          : "print.single_preview"
      )
      break
    }
    case "template-package":
      switch (subcommand) {
        case "validate":
          add("template.import_package")
          break
        case "preview":
        case "packets":
          add("preview.artifact")
          break
        case "print":
          add("print.single_preview")
          break
      }
      break
    case "diagnostics":
      add("system.diagnostics")
      break
  }

  return ids
}
