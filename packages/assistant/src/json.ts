/**
 * Canonical runtime type guard for JSON-shaped provider payloads.
 *
 * The assistant package has no shared schema validator for raw provider
 * responses, so this is the single guard every module uses.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
