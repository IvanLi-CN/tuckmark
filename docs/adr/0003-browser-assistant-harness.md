# Browser assistant harness

Status: Accepted

Supersedes: ADR 0002

## Context

Tuckmark's first assistant implementation runs only in `server-http` on the
Node-only `@earendil-works/pi-durable` harness. The product now requires the
assistant on the online Pages surface, with the user's own provider key and no
local service. The user also requires the agent harness itself to live in the
Web app, not behind DEVD.

ADR 0002 rejected Vercel AI SDK and LangGraph because they did not provide
Tuckmark's approval, revision, and local-storage semantics. That is still true:
the harness must not own business writes. What changed is that AI SDK v7 now
provides a browser-compatible model/tool loop, multi-step `stopWhen`, streaming,
and `toolApproval`; Tuckmark can own persistence, approval records, business
writes, and revision checks around it without writing its own loop.

## Decision

- Run the assistant harness in `apps/web` with Vercel AI SDK v7 (`ai`,
  `@ai-sdk/openai-compatible`). Use `Chat`/`streamText` with tools, `stopWhen`,
  and `toolApproval`. Do not implement a custom agent loop.
- Use a browser transport with direct provider access. Provider configuration
  (baseUrl, model, apiKey) lives in browser IndexedDB. The key is BYOK: no shared
  key, no server key, no server proxy. Providers without browser CORS are
  unsupported and must return a classified error.
- Use the same browser harness in `browser-static` and `server-http`. The
  difference is the tool adapter: browser-static tools read and write
  browser-local stores and use the browser-direct print path; server-http tools
  call the existing runtime stores and DEVD APIs. `demo` uses a scripted mock
  transport and never touches the network.
- Persist conversations, messages, jobs, approvals, usage, and audit in
  IndexedDB. Keep 30 days or 200 conversations; keep audit for 90 days. No JSONL
  and no server assistant database.
- Keep every business write behind the existing runtime stores:
  `saveUserTemplate`, `saveInventoryMaterial`,
  `applyInventoryMaterialAdjustment`, and the active print path. AI SDK
  `toolApproval` gates write tools; the app owns the approval UI, single-use and
  expiry rules, audit, and no-auto-replay behavior.
- Remove the server assistant runtime: `packages/server/src/assistant`,
  `/api/assistant/*`, server `ai.json`, and the related tests and config.
  `packages/assistant` keeps only the shared display and persistence contracts
  the Web app imports; its provider, harness, storage, and tools modules go.
  The CLI, MCP, and HTTP agent surfaces remain unchanged.
- v1 tools: read tools for templates, artifacts, inventory, printers, and
  runtime state; write tools `templates_save`, `inventory_save_material`,
  `inventory_import_materials` (a batch the user approves row by row),
  `inventory_apply_adjustment`, and `print_execute`. No shell, filesystem,
  data-directory, archive, backup, delete, or archive-template tools.

## Considered Options

- **Keep the server harness and leave `browser-static` unavailable**: rejected
  by the product requirement that online Pages must run real AI.
- **Port `pi-durable` to the browser**: rejected. It depends on Node `fs` and
  JSONL, is experimental, and would still need a browser storage adapter.
- **Write a custom browser loop**: rejected. It duplicates the expensive parts
  of an agent harness and was explicitly ruled out by the user.
- **OpenAI Agents SDK**: rejected. It is OpenAI-centric, a weaker fit for
  OpenAI-compatible BYOK providers, and its browser story is less clear.
- **LangGraph**: rejected. Its graph/checkpointer model is heavier than this
  task needs.
- **Vercel AI SDK v7**: chosen. It is browser-compatible, supports
  OpenAI-compatible providers, streaming, multi-step tools, tool approval, and
  deterministic test models.

## Consequences

- The BYOK key lives in IndexedDB. It is not encrypted at rest by default, and
  XSS can read it. The UI must warn, allow clearing, never log it, and keep it
  out of the static bundle. CSP and dependency review matter.
- Browser CORS is a hard constraint. A provider that does not allow browser
  requests is unsupported; there is no fallback proxy.
- In-flight generation cannot survive a full page reload. Conversations, tool
  results, and approvals persist; an interrupted turn is marked interrupted and
  can be retried. Panel close and route changes must not stop the runtime, but a
  reload cannot resume a provider stream. This is a deliberate tradeoff of the
  browser harness.
- The AI SDK adds bundle weight. Lazy-load the assistant and report the chunk
  size.
- Removing the server harness is a breaking change. Old `ai.json`, JSONL
  conversations, approvals, and `/api/assistant/*` are not migrated. Users
  reconfigure the provider in `/system`; old files are not read. User data is
  not deleted automatically; cleanup is documented.
- Tool approval is now AI SDK `toolApproval`. The app still owns the approval
  record, expiry, audit, and single-use semantics.
- Business writes still use the existing runtime stores and DEVD conflict
  semantics. Browser-local writes are local and must be labelled as such.
- `browser-static` now runs real AI. `demo` remains mock. The "AI needs a local
  service" state is removed.

## Related

- `docs/specs/in-product-assistant/SPEC.md`
- `docs/prd/in-product-assistant.md`
- ADR 0002 (superseded)
