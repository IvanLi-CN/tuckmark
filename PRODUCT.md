# Tuckmark Product Contract

## Product Definition

Tuckmark is an agent-native label printing product register.

It is the owner-facing and agent-facing product surface that sits above
`detonger`, the transport and device-control layer. Tuckmark owns:

- template-driven label authoring
- preview and artifact lifecycle
- structured input and batch flows
- HTTP, CLI, MCP, and Web surfaces
- release and demo contracts exposed from this repository

`detonger` remains a lower-level dependency. It is not the product brand and
not the product contract boundary.

## Product Surfaces

- `apps/web`: the canonical Web surface and the canonical owner-facing Web demo
- `packages/server`: the HTTP runtime surface that serves `/api`
- `packages/cli`: the CLI surface that ships in the release bundle
- `packages/mcp`: the MCP surface for agent integration
- `packages/core`: the shared domain and rendering layer

## Canonical Web Experience

The canonical owner-facing Web surface is a desktop workbench with five formal
pages:

- `home`
- `templates`
- `canvas`
- `inventory`
- `system`

The shell uses a single route tree and a single layout contract:

- top: shared header with product mark, navigation, and device entry
- middle: routed workspace content
- bottom: shared status footer

The shell also exposes the command palette as a keyboard-first overlay, not a route page. It searches and navigates, runs read-only or single-step confirmed actions, hands complex or destructive actions to canonical surfaces, and launches an assistant conversation with locally parsed attachments; it does not own conversation state or add a server upload endpoint. Capability support across the CLI, the in-product assistant, and the command palette is declared once in the capability registry and projected as the capability matrix.

The `templates`, `canvas`, and `inventory` pages are the formal production
workspaces. They share the same print artifact seam even though they expose
different editing and browsing models.

`templates` remains the structured print-entry workspace. It groups read-only
system templates and user templates in one list.
Selecting a template card enters structured row entry directly, while template
editing remains an explicit secondary action.

`canvas` is the template editor workspace. It supports scratch drafts, editable
copies of system templates, and user templates with save, save as, and version
history semantics. Version history is opened from the save actions instead of
occupying the main inspector rail full time.

`inventory` is the material workspace. It lists materials and stock
adjustments, edits material details and template bindings, and prints inventory
labels through the same artifact seam.

User-template storage follows the runtime surface. In `server-http`, DEVD owns
user templates, saved versions, working copies, and inventory bindings. In
`browser-static`, user templates remain local to the current browser. The two
surfaces do not sync user templates automatically.

## Print Path Contract

The Web product exposes two formal print paths:

- `browser-direct print path`
- `service-api print path`

These are product-level capabilities with independent switches and independent
dependency boundaries.

The browser-direct path is a pure-browser path. In supported secure-context
browsers, it renders, encodes, and sends print payloads without runtime server
packet helpers.

The service-api path is the runtime path that delegates hardware control to the
service program API. When enabled, it must fail fast at startup if detonger or
its required runtime assets are not ready.

## Web Runtime Contract

The owner-facing Web app reuses one route tree, one component tree, and one
artifact seam across every runtime surface.

The product exposes two explicit Web surfaces:

- `browser-static`: static browser runtime for GitHub Pages and custom-domain
  root deployment
- `server-http`: server-backed runtime that exposes `/api`
- `server-http` uses DEVD as the exclusive owner of templates, drafts, settings, inventory, backups, and archives. Browser-local storage and directory authorization are not fallback data sources on this surface.

The product exposes two explicit Web modes:

- `runtime`: the formal product path
- `demo`: a controlled subset of the same app surface, backed by mock transport

Mode selection is explicit and URL-first:

- `?demo=<scene-id>`: enter `demo` at that scene
  (`workbench`, `templates`, `canvas`, `inventory`, `system`, `agent-import`)
- `?demo=true`: enter `demo` on the current route (the workbench at `/`)
- `?demo=false`, no query parameter: stay on `runtime`
- `d_persona`, `d_network`, `d_data`: demo-only share state, never product parameters

The demo runtime is a bootstrap precondition, not a flag on the live app:

- demo runtime state and the transport guard install before authentication,
  initial data requests, and live stream subscriptions
- the transport guard blocks `/api/**`, `/health`, and cross-origin requests, so
  a demo session cannot reach a real backend, even on the `server-http` build
- an unknown scene or a failed install stops at the demo error surface; the app
  never degrades into `runtime`

`browser-static` and `server-http` keep the same formal route structure. Demo
behavior must never fork into a separate demo-only page tree; the demo mode
shares this app tree, route tree, and transport contract.

Static deployments keep browser history routing semantics and must ship a
`404.html` fallback for deep-link recovery, so a copied demo link recovers into
the demo entry instead of the docs or runtime entry.

The Pages artifact contains the single `browser-static` app at `/`, including
the PWA contract. Demo is a mode on that entry, not a second build target.

`browser-static` is a Progressive Web App after the first successful online
load. It precaches the workbench app shell and static runtime assets so the
formal pages can refresh offline, while new versions cache in the background
silently and prompt for a user-confirmed refresh only after the update is ready
to activate.

GitHub Pages is an owner-facing static Web runtime. It is not a Storybook
replacement, not a docs site, and not a second product surface.

## In-Product Assistant

The in-product assistant is a Web workbench surface. Its harness runs in
`apps/web` and is shared by `browser-static` and `server-http`; it is not a
server service and does not add `/api/assistant/*`.

The assistant uses a user-supplied OpenAI-compatible provider and key (BYOK).
The key lives in browser IndexedDB and must never enter the static bundle, the
server configuration, exports, backups, audit, logs, or error responses.
Providers must allow browser CORS; unsupported providers fail explicitly.

Business writes stay behind existing runtime stores and approvals. In
`browser-static`, template and inventory writes are browser-local and print
uses the browser-direct path. In `server-http`, the same harness calls the
DEVD-backed runtime stores and the active print path. `demo` is mock only.

Panel close and route changes do not stop a running generation. A full page
reload marks an in-flight stream as interrupted and allows a retry; it does not
resume the provider stream, and write tools are never auto-replayed.

The command palette may launch a new assistant conversation through a single-use handoff that carries the prompt, locally parsed attachments, and the route context summary. The browser assistant harness owns the resulting conversation, streaming, approvals, and history; the palette does not render a second chat surface. Attachment intake is shared by the assistant panel and the command palette and never uploads files to a Tuckmark server.

## Release Contract

This repository releases a single product line.

- canonical release target: GitHub Releases
- version model: one SemVer line for the whole product
- channels: `stable` and `preview`
- bundled artifacts: four platform-native host-tools archives and `SHA256SUMS`

There is no `component:*` version line in this repository.

## Repository Truth

Repository-local declarations are the source of truth for:

- release intent and label policy
- required checks and branch protection expectations
- Pages behavior and base path assumptions
- bootstrap and worktree setup expectations

GitHub repository settings must be aligned to those checked-in declarations.
