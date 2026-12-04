import type { AssistantErrorCode } from "@tuckmark/assistant"

/** HTTP-facing assistant failure; route handlers serialize it as the locked error body. */
export class AssistantHttpError extends Error {
  readonly retryable: boolean
  readonly extra: Record<string, unknown>

  constructor(
    readonly status: number,
    readonly code: AssistantErrorCode,
    message: string,
    options: { retryable?: boolean; extra?: Record<string, unknown>; cause?: unknown } = {}
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = "AssistantHttpError"
    this.retryable = options.retryable ?? false
    this.extra = options.extra ?? {}
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
