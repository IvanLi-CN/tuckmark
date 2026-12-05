# In-product assistant runs on the pi-durable harness

Status: Superseded by ADR 0003

## Context

Tuckmark is adding an in-product assistant that must survive panel close, route changes, page refresh, and DEVD restart. It needs durable turns, tool execution, streaming tool-call parsing, abort, recovery, usage accounting, and context compaction.

The reference blog-26 project uses `@earendil-works/pi-durable` as its agent harness, but with `:memory:` storage per turn while its own SQLite database remains the source of truth for conversations and jobs. Tuckmark has no multi-tenant database and does not need one.

## Decision

Adopt `@earendil-works/pi-durable@1.0.2` with `@earendil-works/pi-ai@1.0.2` and `@earendil-works/chord` as the assistant runtime, isolated behind a single `AssistantHarness` module in `packages/assistant`.

Each assistant conversation gets its own `JsonlStorage` directory under `.tuckmark/assistant/conversations/<id>/harness/`. The harness owns turns, tool calls, task state, and usage. Tuckmark keeps ownership of approvals, audit, usage projection, and every business write; business writes still pass through DEVD and `expectedRevision`. Only business tools are registered, and the harness `CodingTools` (`read`, `write`, `edit`, `bash`) are never installed. v1 enables only `templates.save` as an approval-gated write.

## Considered Options

- **Custom tool loop**: rejected because durable turns, provider-specific tool-call streaming, abort, recovery, and compaction are exactly the parts that are expensive to get right; a small loop would grow into a second harness.
- **`:memory:` harness plus an app-owned store**: this is the reference project's shape. Rejected because Tuckmark would need a second task/message store without having a multi-tenant database to justify it; persistent JSONL already provides recovery and per-conversation deletion.
- **Vercel AI SDK or LangGraph**: rejected because they solve model and tool orchestration but not Tuckmark's approval, revision, and local-storage semantics; the durable state layer would still have to be built.

## Consequences

- `pi-durable` is experimental. Pin `1.0.2`, import it only from `AssistantHarness`, and upgrade only with contract tests and a compiled binary-size report.
- JSONL storage grows with conversation history. Retention (30 days or 200 conversations) deletes whole conversation directories; corruption is isolated to one conversation.
- Tool inputs use TypeBox for the model-visible schema and zod at the business boundary. Contract tests must keep both validators in agreement.
- `pi-ai` installs several provider SDKs. Import only the `openai-completions` subpaths and measure the `bun build --compile` output against the size budget.
- v1 supports only OpenAI-compatible providers. Native Anthropic and Bedrock are deferred until a real blocking need appears.
- `browser-static` does not run the assistant. It keeps the existing agent package and CLI path and shows the assistant as requiring the local service.
