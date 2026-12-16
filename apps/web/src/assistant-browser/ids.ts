/**
 * Random id for assistant records.
 *
 * `crypto.randomUUID` only exists in a secure context, and the workbench is also
 * served over plain HTTP from a LAN address, where saving a template, a
 * conversation or an attachment must still work.
 */
export function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
