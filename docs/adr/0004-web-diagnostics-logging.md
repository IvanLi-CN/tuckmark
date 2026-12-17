# Browser diagnostic logging and export

Status: Accepted

Phase 1 implementation: `apps/web/src/logging` (shipped)

## Context

Tuckmark's Web app has two runtime surfaces, `browser-static` and `server-http`, and runs the same workbench in both. Until now it had no diagnostic trail: an unexpected route crash, a failed DEVD request, a rejected print, or an assistant provider failure left the user and the owner with nothing but a transient toast or a single persisted data-directory error string.

Support needs three things at different times:

- a local, low-cost trail of what the app did, without turning the product into a telemetry client;
- a single archive the user can export from the failing screen and hand over;
- a way for tooling and the owner to read those records without the browser.

The product already enforces a strong privacy contract: the BYOK provider key must never appear in logs, audit, or exports (`docs/specs/in-product-assistant/SPEC.md`, REQ-ASSISTANT-002/009), and business content (templates, inventory, orders, prompts, model responses) is not diagnostic material.

## Decision

Adopt a three-phase browser-first diagnostics design. Phase 1 ships now; phases 2 and 3 are planned and not part of the phase-1 contract.

### Phase 1 — browser logging and export (implemented)

- **Debug gating**: `info` is the default minimum level. `debug` events are recorded only when explicitly enabled with `?diagnostics=verbose` or `localStorage["tuckmark.diagnostics.level"] = "debug"`, so successful request noise cannot fill retention and evict errors.
- **Contract**: levels `debug | info | warn | error`; scopes `app | route | api | store | print | assistant | data-dir | pwa`; one stable `code` per event class (`app.boot`, `route.changed`, `api.request`, `store.resolved`, `print.stage`, `assistant.turn-settled`, `data-dir.stage`, `pwa.update`, …).
- **Metadata only**: data is an explicitly allowlisted primitive bag at the call site. URL query, fragment and userinfo are stripped; strings are truncated; credential-shaped values and absolute filesystem paths are redacted; content/credential keys are dropped by the logger even if a caller passes them.
- **Storage**: a 500-event memory ring plus IndexedDB persistence (database `tuckmark-diagnostics`, version 1, store `events`). Writes are batched (50 events or 500 ms, flushed in idle time). Retention is 5000 events / 7 days / approximately 2 MB, newest wins. On quota or IndexedDB failure the sink degrades to memory-only exactly once, emits one warn, and `/system` shows the degraded mode. Logging never throws and never blocks rendering or assistant streaming.
- **Capture**: app boot (surface, mode, app version/commit, route, language, user agent), `error` and `unhandledrejection` handlers, route transitions and the router error boundary, fetch entry points (`/api`, `/api/data`, `/api/agent-import`, assistant provider `/models`), runtime store selection and DEVD revision conflicts, print lifecycle for both print paths, assistant turn/tool/approval lifecycle with classified errors, data-directory operations plus the absorbed `lastError`, and PWA update/offline-readiness transitions.
- **Export**: a ZIP with schema `tuckmark-diagnostics-bundle.v1` containing `manifest.json`, `environment.json`, `events.jsonl` and `summary.md`. Export is manual only, from the `/system` diagnostics card or the route error panel.
- **UI**: a `/system` diagnostics card (status, recent error, persistence mode, retention, export, clear) and an optional export action on the route error panel. Clear requires confirmation and deletes only diagnostic events.
- **No network**: no telemetry, analytics, or upload path exists in phase 1.

### Phase 2 — service and data-directory diagnostics (planned)

- DEVD owns `/api/diagnostics`: it accepts browser batches and its own server-side events, and applies the same contract, redaction, and retention.
- `server-http` print/API/data-directory events are captured on the service side, not duplicated by the browser.
- The data directory may store a bounded diagnostics log file next to runtime data; phase 1 deliberately adds no log files there.
- Retention and degradation semantics stay identical so a bundle still means the same thing in both surfaces.

### Phase 3 — readers and support workflow (planned)

- CLI/MCP readers over exported bundles and (phase 2) service diagnostics for the owner.
- A support runbook that maps codes to likely causes and next actions.
- No automatic upload; sharing remains an explicit user action.

## Considered options

- **Send logs to a remote collector**: rejected. It breaks the no-telemetry promise, adds an origin and credentials, and is unnecessary while the product runs locally or as a static build.
- **Write JSONL into the data directory in phase 1**: rejected for this phase. Handles and permissions are optional and fragile in `browser-static`, and the assistant/DEVD failure modes must still be captured when the directory is unavailable.
- **Log to `localStorage` only**: rejected. Synchronous writes on the main thread, ~5 MB shared with product state, no structured retention.
- **Record request/response bodies for diagnosis**: rejected. It is exactly the business content and provider payload this product promises never to persist.
- **A generic third-party logger dependency**: rejected. The requirements are narrow, the privacy rules are product-specific, and `fflate` already covers bundling.

## Consequences

- Diagnostic records are browser-local. Clearing site data removes them; `/system` reports that gap.
- IndexedDB can be unavailable (private modes, hardened browsers). The UI must show memory-only mode rather than pretending persistence works.
- A bundle can be incomplete after a crash before the next 500 ms flush; the memory ring still holds the current page's newest events and is merged into the export.
- Codes are a public-ish contract for support. Renaming one is a deliberate change and should land with the matching docs.
- Phase 2 must reuse the same event contract; a second format would make bundles incomparable.

## Related

- `docs/specs/web-diagnostics/SPEC.md`
- `docs/adr/0003-browser-assistant-harness.md`
- `docs/specs/in-product-assistant/SPEC.md` (REQ-ASSISTANT-002/009)
