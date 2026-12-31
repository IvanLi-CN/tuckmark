# ADR 0007: Command Palette Launches The Single Assistant Surface Through A Capability Registry

## Status

Accepted

## Context

Tuckmark's Web workbench has five formal pages, a right-side assistant sheet, and a full-page `/assistant` route. CLI, the in-product assistant, and Web pages each expose overlapping label-printing capabilities, but there is no single keyboard-first entry point and no checked-in capability catalog that keeps their supported surfaces, approval rules, and runtime availability aligned. Adding a command palette with AI conversation and file intake creates three tempting shortcuts: embedding a second chat UI inside the palette, uploading files to a new server endpoint, and mirroring every CLI command as an inline form. Each would fork an existing contract: assistant state, browser-local attachments, or business-write approvals.

## Decision

- The command palette is a workbench shell overlay, not a route. It supports `Cmd/Ctrl+K`, keeps `Cmd/Ctrl+J` for the assistant sheet, and is available in `browser-static`, `server-http`, and `demo` through the same component tree and capability gating.
- v1 palette actions are limited to navigation, search (pages, commands, templates, materials, recent templates), read-only device actions, inline confirmation for printing the current preview, the v1 handoff catalog (template import confirmation, contextual template/material handoffs, archive filters, ZIP archive handoff, and `/system` cards), and `launchAI`. Complex writes, destructive actions, data-directory/backup/restore/ZIP flows, diagnostics clearing, assistant-history clearing, and provider/key configuration are handoffs to canonical surfaces or absent from the palette.
- AI launch is a single-use handoff. The palette closes, and the browser assistant harness creates a new conversation on the active assistant surface (opening the right sheet when it is closed, or staying on `/assistant` when already there) with the prompt, attachments, context summary, and a unique `requestId`. The same `requestId` is idempotent across conversation creation and turn submission; existing running generations are not interrupted. The palette never calls the model provider or renders a second message/streaming/approval UI.
- Non-serializable handoff payloads (for example a template-package `File`) use an in-memory `PaletteHandoffState` keyed by `requestId`, consumed once by the target surface and discarded on reload, cancel, or failure; it never enters URLs, IndexedDB, logs, or audit.
- Deep-link handoffs reuse the existing `templateId` query parameter on `/templates` and `/canvas` (not a new `template` parameter); `/templates` must consume `templateId` for selection and support `panel=batch`, while `/inventory` and `/system` add their documented `panel`/`archived` parameters.
- Attachments reuse `assistant-browser/attachments` in both the palette and the assistant panel, with shared file picker, drag/drop, and paste intake. Parsing stays in the browser; there is no `/api/upload` or `/api/assistant/*` endpoint. JSON template packages are validated with `parseUserTemplatePackage` and route through in-memory `PaletteHandoffState` to a template import confirmation preview (name, dimensions, fields, target storage) before any save; ZIP data archives hand off to `/system?panel=data-storage`; legacy `.xls`/`.ods`/`.numbers` files fail inline with a conversion hint.
- Capabilities are declared once as a pure-data manifest in `packages/core`, exported through a browser-safe subpath (for example `@tuckmark/core/capabilities`) so the Web app does not pull Node-only root modules. The manifest carries stable `id`, `title`, `domain`, `effect`, `surfaces`, and `runtimeAvailability`; each surface binding declares its own `mode` (`direct | confirm | assistant-approval | handoff | launch | unsupported`) so the same capability can be direct in CLI, approval-gated in the assistant, and confirmed or handed off in the palette. Capability-level palette modes describe how a capability is carried in the palette; the v1 action and handoff catalogs define the user-visible entries. CLI commands, assistant tools, and palette actions reference those IDs; contract tests fail on unregistered capabilities or missing adapter coverage. The Markdown capability matrix is a projection of the manifest, not a second source of truth.
- Business writes keep the existing boundaries: the assistant write whitelist remains `templates_save`, `inventory_save_material`, `inventory_import_materials`, `inventory_apply_adjustment`, and `print_execute`; palette `run` actions are read-only or single-step confirmed; all other writes go through existing runtime stores, revision checks, and confirmations.

## Considered Options

- **Inline chat inside the command palette**: rejected. It would duplicate conversation state, streaming, tool cards, approvals, retry/interrupt handling, and history, and would create two assistant surfaces to keep in sync.
- **Server-side upload endpoint for palette files**: rejected. The browser assistant harness is intentionally BYOK and server-free; adding an upload API would introduce a new privacy, storage, and cleanup surface and contradict the local attachment contract.
- **Palette mirrors the full CLI surface with inline forms**: rejected. It would duplicate inventory, canvas, batch, and data-directory forms, and would make destructive/admin operations too easy to reach without the canonical confirmations and protection snapshots.
- **Docs-only capability matrix**: rejected. A static table drifts from three adapters; a pure-data manifest plus coverage tests keeps the matrix and implementations aligned.
- **Palette always opens a new assistant sheet even on `/assistant`**: rejected. Reusing the active assistant surface avoids nested or duplicate assistant UIs and keeps route context intact.

## Consequences

- `apps/web` needs a launch contract from the palette to the assistant runtime: create one new conversation, submit one turn with a stable `requestId`, reuse the active assistant surface, and preserve the palette draft on close/reopen within the page session.
- The assistant panel and palette must share paste-to-attach behavior and attachment limits; adding paste only to the palette would create a visible behavior split.
- `packages/core` gains a pure capability manifest and contract tests; `packages/cli`, the assistant tool adapter, and the palette adapter must map to registered IDs. The capability matrix, SPEC, and manifest must change together.
- No server API is added for the palette, uploads, or assistant handoff. Provider keys remain in browser IndexedDB and never enter the palette or diagnostics.
- Users pay one extra handoff click for complex writes and destructive actions; in exchange, the palette does not become a second settings/editor surface and cannot bypass existing approvals or revision checks.
- Some palette actions depend on runtime capabilities (for example `artifacts_get` exists only on `browser-static`, and print requires a preview plus a selected printer); unavailable actions must show a reason and a canonical entry instead of silently disappearing or falling back.
