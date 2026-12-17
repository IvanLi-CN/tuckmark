# Browser diagnostic logging and export

Status: Accepted

Phase 1 implementation: `apps/web/src/logging` (shipped)

Phase 2 implementation: `packages/core/src/diagnostics.ts`, `packages/server/src/diagnostics.ts`, `apps/web/src/logging/data-directory.ts` (shipped)

Phase 3 implementation: `packages/cli/src/diagnostics.ts`, `packages/cli/src/index.ts`, `docs/diagnostics.md` (shipped)

## Context

Tuckmark's Web app has two runtime surfaces, `browser-static` and `server-http`, and runs the same workbench in both. Until now it had no diagnostic trail: an unexpected route crash, a failed DEVD request, a rejected print, or an assistant provider failure left the user and the owner with nothing but a transient toast or a single persisted data-directory error string.

Support needs three things at different times:

- a local, low-cost trail of what the app did, without turning the product into a telemetry client;
- a single archive the user can export from the failing screen and hand over;
- a way for tooling and the owner to read those records without the browser.

The product already enforces a strong privacy contract: the BYOK provider key must never appear in logs, audit, or exports (`docs/specs/in-product-assistant/SPEC.md`, REQ-ASSISTANT-002/009), and business content (templates, inventory, orders, prompts, model responses) is not diagnostic material.

## Decision

Adopt a three-phase browser-first diagnostics design. Phases 1, 2 and 3 are implemented; the privacy and event contracts remain unchanged across phases.

### Phase 1 — browser logging and export (implemented)

- **Debug gating**: `info` is the default minimum level. `debug` events are recorded only when explicitly enabled with `?diagnostics=verbose` or `localStorage["tuckmark.diagnostics.level"] = "debug"`, so successful request noise cannot fill retention and evict errors.
- **Contract**: levels `debug | info | warn | error`; scopes `app | route | api | store | print | assistant | data-dir | pwa`; one stable `code` per event class (`app.boot`, `route.changed`, `api.request`, `store.resolved`, `print.stage`, `assistant.turn-settled`, `data-dir.stage`, `pwa.update`, …).
- **Metadata only**: data is an explicitly allowlisted primitive bag at the call site. URL query, fragment and userinfo are stripped; strings are truncated; credential-shaped values and absolute filesystem paths are redacted; content/credential keys are dropped by the logger even if a caller passes them.
- **Storage**: a 500-event memory ring plus IndexedDB persistence (database `tuckmark-diagnostics`, version 1, store `events`). Writes are batched (50 events or 500 ms, flushed in idle time). Retention is 5000 events / 7 days / approximately 2 MB, newest wins. On quota or IndexedDB failure the sink degrades to memory-only exactly once, emits one warn, and `/system` shows the degraded mode. Logging never throws and never blocks rendering or assistant streaming.
- **Capture**: app boot (surface, mode, app version/commit, route, language, user agent), `error` and `unhandledrejection` handlers, route transitions and the router error boundary, fetch entry points (`/api`, `/api/data`, `/api/agent-import`, assistant provider `/models`), runtime store selection and DEVD revision conflicts, print lifecycle for both print paths, assistant turn/tool/approval lifecycle with classified errors, data-directory operations plus the absorbed `lastError`, and PWA update/offline-readiness transitions.
- **Export**: a ZIP with schema `tuckmark-diagnostics-bundle.v1` containing `manifest.json`, `environment.json`, `events.jsonl` and `summary.md`. Export is manual only, from the `/system` diagnostics card or the route error panel.
- **UI**: a `/system` diagnostics card (status, recent error, persistence mode, retention, export, clear) and an optional export action on the route error panel. Clear requires confirmation and deletes only diagnostic events.
- **No network**: no telemetry, analytics, or upload path exists in phase 1.

### Phase 2 — service and data-directory diagnostics (implemented)

- The event contract, level/scope/code constants, bundle schema constants and sanitizers move to `packages/core/src/diagnostics.ts`, exported from both `@tuckmark/core` entry points. Web and DEVD now share one format; a bundle is comparable across surfaces.
- DEVD owns `/api/diagnostics` behind the existing loopback + local-origin guard: `GET /status`, `GET /events` (merged by default; optional `source=all|devd|web` filter, sanitized, capped) and `POST /events` (zod-validated, 200 events / 256 KB per batch, deduplicated by event id, re-sanitized).
- `<dataDir>/logs/` holds daily JSONL: `devd-YYYYMMDD.jsonl` for server events and `web-YYYYMMDD.jsonl` for accepted browser batches. Files segment at 5 MB (`-01`, `-02`, …) and are pruned after 7 days. Writes are serialized, fail-open, and degrade to memory with a `degradedReason` in `/status`.
- Request correlation: the Web fetch clients send their trace id as `x-tuckmark-request-id`; DEVD validates or replaces it, echoes it on every response, and records it in both its `api.request` metadata and any failure event. A failing request is identifiable across `events.jsonl` and `server-events.jsonl`.
- Server-side capture: `api.request` for `/api/data/**` and `/api/agent-import/**` (method, path, status, duration, request id; never query, body or headers), sanitized server/data-directory failures, and data-directory backup/archive/restore failures. Successful requests stay at `debug` and are dropped by the default minimum level, so retention holds failures rather than request noise. Browser-only UI actions are not duplicated.
- `logs/` is outside the business data tree: DEVD transactions refuse `logs/` paths, and backup, archive export, restore and archive replacement never read, write or delete it. Diagnostics survive a restore because they are not business data.
- Web opt-in: `/system` gains a data-directory toggle, default off (`localStorage["tuckmark.diagnostics.data-directory"]`). In `server-http` it batch-posts 50 events or every 2 s to DEVD; in `browser-static` it appends through the optional data-directory handle with the same batching, 5 MB segmentation and 7-day pruning. Without a handle the toggle is disabled with explanatory copy; a failed sink degrades to browser-only with one warn. Demo never touches the real data directory.
- Bundle: `tuckmark.diagnostics-bundle.v1` gains an optional `server-events.jsonl` (DEVD events only, fetched with `source=devd`) and `manifest.serverEvents` (`included | unavailable | none`). DEVD events are re-sanitized before zipping. A phase 1 reader still accepts a bundle without the file.

### Phase 3 — readers and support workflow (implemented)

- A read-only `tuckmark diagnostics` CLI command group (`summary`, `query`, `manifest`) reads an explicit `--file` diagnostics bundle ZIP or raw JSONL log. It never derives or reads the data directory, never calls DEVD IPC/HTTP, never contacts the network and never uploads. No `--instance` is required.
- `summary` prints a compact manifest/environment summary, level/scope counts, first/last timestamps, skipped-line count and grouped problem events: error-level and warn-level groups are listed separately, each capped at 20 groups with count, first/last timestamps and latest sanitized message plus an omitted-group count; `--json` returns the same data as structured JSON (`errorGroups` and `warningGroups` families).
- `query` filters by exact level, code prefix, inclusive ISO-8601 `--since` and `--trace` (matching `traceId` or `data.requestId`). Default output is compact oldest-first JSONL; `--json` wraps metadata and events. `--limit` defaults to 200 and caps at 5000, reporting truncation in JSON metadata and on stderr for default output.
- `manifest` prints the full bundle manifest and environment; raw JSONL inputs fail clearly because they have no manifest.
- The reader detects ZIP vs JSONL, requires valid schema markers and `events.jsonl` in a bundle, accepts optional `server-events.jsonl`, ignores other members and does not extract to disk. It caps input at 50 MB, selected uncompressed members at 20 MB and events at 100000 to reject oversized or zip-bomb-like input. JSONL lines are re-parsed and re-sanitized through the shared core contract; torn lines are skipped and counted; a file with zero valid events and malformed lines fails non-zero. All errors exit non-zero with one concise stderr message and no stack trace.
- `docs/diagnostics.md` is the support runbook: export entry points, bundle contents, privacy contract, copy-paste agent workflow with a browser/DEVD correlation example, exact `--json` shapes, exit codes and a common-code troubleshooting table.
- No MCP tools, new Agent Skills, automatic upload, aggregation or remote storage are added; MCP remains an optional future extension outside phase 3.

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
- Phase 2 reuses the same event contract; a second format would make bundles incomparable.
- The data directory now contains `logs/` beside business JSON. It is deliberately excluded from every business archive, backup and restore path, so restoring data never rolls diagnostics back.
- Support must read two surfaces: browser events in `events.jsonl` and DEVD events in `server-events.jsonl`. Correlation relies on the request id carried by both.
- Support reads both surfaces through the CLI without touching the data directory or DEVD process: the diagnostics commands only read the explicit `--file` path and can be handed the exported ZIP or a raw JSONL log directly.

## Related

- `docs/specs/web-diagnostics/SPEC.md`
- `docs/diagnostics.md`
- `docs/adr/0003-browser-assistant-harness.md`
- `docs/specs/in-product-assistant/SPEC.md` (REQ-ASSISTANT-002/009)
