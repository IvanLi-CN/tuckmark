# Tuckmark Glossary

Terms used across Tuckmark product and engineering documents. This file is glossary only; product truth lives in `PRODUCT.md`, design truth in `DESIGN.md`, and release truth in `docs/quality-release-contract.md`.

## Product and runtime

- `Tuckmark`: the product and repository-owned contract.
- `detonger`: the lower transport and printer-control layer; an implementation dependency, not the product brand.
- `DEVD`: the local Tuckmark service process that owns business data and exposes `/api` in the `server-http` runtime.
- `artifact`: a rendered preview or printable output tracked by Tuckmark.
- `browser-direct print path`: the Web path where the browser renders, encodes, and sends print data to hardware over Web Bluetooth.
- `service-api print path`: the Web path where the app asks the service runtime API to control hardware on its behalf.
- `Web app static runtime`: the owner-facing static deployment that runs fully in the browser.
- `server runtime`: the `/api`-backed Web deployment surface.
- `browser runtime`: the pure browser-local Web runtime surface.
- `demo mode`: the formal Web route tree backed by the Mock API layer with explicit hardware simulation.
- `host-tools archive`: a platform-native archive containing the public Tuckmark executables, private detonger helpers, and released Agent Skills.
- `release intent`: an immutable authority to publish one merged pull request at one exact merge commit with one legal release type and channel.
- `release-intent snapshot`: the durable record of a label-gated or manually promoted release intent.
- `release-intent promotion`: an audited post-merge action that derives a new releasable intent from an immutable skipped snapshot without altering it.

## Workspaces and UI

- `template workspace`: the route-owned structured print-entry workspace for system and user templates.
- `canvas workspace`: the route-owned freeform template editor for scratch drafts, system-template copies, and user templates.
- `inventory workspace`: the route-owned inventory browser and editor for materials, stock adjustments, template bindings, and inventory label printing.
- `device drawer`: the shared right-side drawer for device selection, print-path status, and device actions.
- `command palette`: the keyboard-first workbench overlay that searches and navigates, runs read-only or single-step confirmed actions, hands complex or destructive actions to canonical surfaces, and launches an `assistant conversation`; it is not a page and does not own conversation state.
- `palette action`: one selectable `command palette` entry; it may navigate, search, run a read-only or single-step confirmed action, hand off to a canonical workbench surface, or launch the `assistant`.
- `capability registry`: the single catalog of product capabilities with stable ids, effects, supported surfaces, per-surface modes, and runtime availability; the CLI, `assistant`, and `command palette` adapters reference it instead of maintaining separate feature lists.
- `assistant launch handoff`: the `command palette`'s single-use handoff that opens a new `assistant conversation` with the submitted prompt, attachments, and context summary; the `browser assistant harness` owns the resulting `assistant turn`.
- `palette handoff state`: the in-memory, consume-once payload that lets a `command palette` hand non-serializable context (for example a template package file) to a canonical workbench surface; it is never persisted in URLs, browser storage, logs, or audit.
- `recent activity registry`: the browser-local metadata registry that records recent templates and recent prints.
- `focus-paired dual-pane`: the narrow desktop responsive contract that keeps the center workspace visible and swaps the active side pair based on user focus.

## Diagnostics

- `diagnostic event`: one metadata-only record with level, scope, stable code, trace id and explicitly allowlisted fields; never contains credentials, prompts, business content or absolute file paths.
- `diagnostics bundle`: the manual ZIP export (`tuckmark.diagnostics-bundle.v1`) containing `manifest.json`, `environment.json`, `events.jsonl` and `summary.md`.
- `log sink`: a diagnostics consumer that stores events; phase 1 has a bounded memory ring and a batched browser IndexedDB sink.

## Templates

- `system template`: a read-only built-in template definition owned by the product.
- `user template`: an owner-authored template that can be edited in the canvas workspace and printed from the template or inventory workspace.
- `working copy`: the editable state of one user template, distinct from its saved versions.
- `saved version`: an immutable snapshot of a user template that can be restored by creating a new version.
- `template candidate package`: an AI-produced user-template package before validation and save; it is not a canvas draft, working copy, or saved version.

## Inventory

- `material`: a tracked inventory item with a stable identity, stock quantity, and optional template binding.
- `inventory adjustment`: a recorded stock change for one material.
- `demand`: a named requirement set for one build or project, with a lifecycle and demand lines.
- `demand line`: one requirement inside a demand, carrying either a bound material or an unresolved component identity, and a required quantity.
- `required quantity`: the quantity a demand line or netlist requires; distinct from inbound quantity and current stock.
- `stock reservation`: an active claim of available stock for a demand line; it reduces available quantity without changing physical stock and is consumed by outbound or released.
- `available quantity`: a material's on-hand quantity minus its active stock reservations.
- `shortage`: the part of a demand line's required quantity not covered by fulfilled quantity and active stock reservations.
- `build quantity`: the number of builds a demand covers; it multiplies per-build base quantities into required quantities.
- `unresolved demand line`: a demand line with no bound material; it cannot hold stock reservations.
- `fulfilled quantity`: the quantity of a demand line already consumed by linked outbound adjustments.
- `released quantity`: the cumulative quantity of a demand line's reservations that were released; it is historical and does not reduce the current requirement.

## Assistant

- `assistant`: the in-product AI surface that turns natural language into candidate templates, batch rows, and evidence-backed answers inside the workbench.
- `browser assistant harness`: the assistant runtime that runs in `apps/web` on the AI SDK model/tool loop; shared by `browser-static` and `server-http`, never a server service.
- `browser assistant store`: the browser IndexedDB store that owns assistant conversations, messages, jobs, approvals, usage, and audit.
- `provider configuration`: the browser-local BYOK baseUrl, model, and apiKey used by the assistant; never a server configuration file.
- `assistant conversation`: one chat thread with the assistant, owned by the browser assistant store; never called a session.
- `assistant turn`: one user submission and the generation it triggers; the user-visible unit of assistant work.
- `generation task`: the browser-local work record for one assistant turn; panel close and route changes do not stop it, while a full page reload marks an in-flight stream interrupted.
- `assistant approval`: the single-use in-conversation confirmation for one write tool; distinct from the agent-import confirmation page.
- `assistant attachment`: a user-supplied file parsed locally in the browser and attached to an `assistant turn`; it is not uploaded to a Tuckmark service.
- `assistant context summary`: the route-scoped facts attached to an assistant turn (route, template identity, element count, inventory scope); the launch-time snapshot is shown in the pre-send summary and “what was sent” view, conversation context persists route, template id, and includeDraft, while the context chip renders the current route summary and notes route changes; printer and readiness are read separately through runtime status.
