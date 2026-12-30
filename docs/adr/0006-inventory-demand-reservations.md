# Inventory demand reservations

Status: Accepted

## Context

Tuckmark inventory v1 tracks one physical `currentQuantity` per material plus append-only `in`, `out`, and `correction` adjustments. It cannot represent a build or project requirement, protect stock for that requirement, or distinguish on-hand, reserved, and available stock. Netlist recognition can identify components and required quantities, but there is no demand object to receive them.

## Decision

- Introduce a first-class `demand` (需求单) with `draft` / `active` / `completed` / `cancelled` status, `buildQuantity`, optional source, and `demand line` records. A demand line is either bound to an active material or kept as an `unresolved` line that cannot reserve stock.
- Represent stock locking as a `stock reservation` on the demand line, not as a physical stock bucket. `currentQuantity` remains physical on-hand; `available quantity = currentQuantity - active reservations`. Reserving never changes `currentQuantity` or creates an inventory adjustment.
- Make inventory adjustments reservation-aware: unlinked `out` may use only available stock; a demand-linked `out` consumes only that line's active reservation and decrements `currentQuantity`; `correction` cannot lower `currentQuantity` below active reservations; `in` increases on-hand/available without auto-filling reservations.
- Activating a demand automatically reserves available stock up to each bound line's requirement, allows partial reservation and visible shortage, and never prioritizes or queues demands. Manual reservation increase, decrease, and release are explicit owner actions.
- Keep reservations per demand line with active, fulfilled, and released quantities, reusing the inventory adjustment ledger for consumption history instead of adding a separate reservation event ledger.
- Support the same semantics in `browser-static` (browser-local storage) and `server-http` (DEVD data directory), include demands and reservations in existing ZIP export, backup, and archive import/replace, and enforce existing revision/409 conflict semantics.
- The assistant may create or update demand drafts from netlist candidates only through an approval-gated tool. Activation, reservation, consumption, completion, and cancellation remain explicit owner actions in `/inventory`. No ad-hoc reservation without a demand, no automatic expiry, no automatic material creation, and no location/batch/serial dimensions in v1.

## Considered Options

- **Hard lock / move quantity into a locked bucket**: rejected. It mutates or hides physical stock, complicates `in`/`out`/`correction` reconciliation, and makes on-hand truth depend on lock state.
- **Advisory reservation only**: rejected. Showing planned usage without blocking unlinked `out` or `correction` does not protect stock for a demand.
- **No demand entity; lock individual materials directly**: rejected. It loses the build/project source, lifecycle, partial fulfillment, unresolved components, and per-line history.
- **Separate reservation event ledger**: rejected. Demand-line quantities plus linked `out` adjustments already preserve consumption history without a second accounting model.
- **Automatic reservation top-up on inbound stock**: rejected. Inbound stock must not be silently consumed by waiting demands; allocation stays explicit and first-come with visible shortages.

## Consequences

- Every inventory adjustment path (Web, assistant tools, CLI, Agent import) must enforce the same reservation invariants; existing paths cannot bypass them.
- Existing archives remain readable; new archives carry demand records and optional demand links on adjustments. Archive validation must check references and reservation totals.
- The `/inventory` workspace gains demand routes and material on-hand/reserved/available columns; no new top-level page is added.
- Demand history and completed/cancelled records are retained; deleting an assistant conversation does not delete an approved demand.
- Purchase orders, demand priority/queueing, location/batch/serial dimensions, auto-expiry, and CLI/MCP demand commands remain out of scope.

## Related

- `docs/specs/inventory-demand-reservations/SPEC.md`
- `docs/specs/netlist-component-recognition/SPEC.md`
- `docs/specs/in7xq-tuckmark-shared-inventory-and-template-mainline/SPEC.md`
- `docs/adr/0003-browser-assistant-harness.md`
