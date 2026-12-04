/**
 * OpenAI-compatible chat-completions client for the assistant harness.
 *
 * The client speaks the `openai-completions` protocol directly over native
 * `fetch`: no vendor SDK is imported and no retry loop is hidden inside the
 * provider. One request attempt per turn; retries and budgets belong to the
 * application (`maxRetries: 0`).
 *
 * It plugs into pi-ai as a normal `Provider`, so pi-durable drives it through
 * `Models.streamSimple()` exactly like a built-in provider.
 */
import type {
  AssistantMessage,
  AssistantMessageEventStream,
  JsonObject,
  Message,
  Model,
  Provider,
  SimpleStreamOptions,
  StreamOptions,
  TextContent,
  ThinkingContent,
  ToolCall,
  TranscriptContext,
  Usage,
} from "@earendil-works/pi-ai"
import { calculateCost, createProvider } from "@earendil-works/pi-ai/models"
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import { parseStreamingJson } from "@earendil-works/pi-ai/utils/json-parse"
import { contentText, getSystemMessageText } from "@earendil-works/pi-ai/utils/text"
import { getCurrentTools, resolveTranscript } from "@earendil-works/pi-ai/utils/transcript"

import {
  type AssistantErrorCode,
  type AssistantProviderConfig,
  isAssistantErrorCode,
} from "./contracts.js"
import { isRecord } from "./json.js"

/** Stable provider id registered with pi-ai for OpenAI-compatible endpoints. */
export const ASSISTANT_PROVIDER_ID = "tuckmark-openai-compatible"

/** Provider API id; the only protocol v1 accepts. */
export const ASSISTANT_PROVIDER_API = "openai-completions" as const

/** A classified failure raised by the provider client. */
export class AssistantProviderError extends Error {
  readonly code: AssistantErrorCode
  readonly status: number | undefined
  readonly retryable: boolean

  constructor(
    code: AssistantErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = "AssistantProviderError"
    this.code = code
    this.status = options.status
    this.retryable = options.retryable ?? false
  }

  /** Stable `code: message` form persisted on the assistant message. */
  toErrorMessage(): string {
    return `${this.code}: ${this.message}`
  }
}

/** Classify a persisted `code: message` string produced by this client. */
export function classifyProviderErrorMessage(message: string): {
  code: AssistantErrorCode
  detail: string
} {
  const separator = message.indexOf(": ")
  if (separator > 0) {
    const candidate = message.slice(0, separator)
    if (isAssistantErrorCode(candidate) && candidate.startsWith("provider-")) {
      return { code: candidate, detail: message.slice(separator + 2) }
    }
  }
  return { code: "provider-invalid-response", detail: message }
}

/** Validate and normalize an OpenAI-compatible base URL. */
export function normalizeOpenAIBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  if (trimmed.length === 0) {
    throw new AssistantProviderError("provider-unconfigured", "The provider base URL is empty")
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new AssistantProviderError(
      "provider-unconfigured",
      "The provider base URL is not a valid URL"
    )
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AssistantProviderError(
      "provider-unconfigured",
      `Only http and https provider base URLs are supported, received ${url.protocol}`
    )
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new AssistantProviderError(
      "provider-unconfigured",
      "The provider base URL must not embed credentials"
    )
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new AssistantProviderError(
      "provider-unconfigured",
      "The provider base URL must not carry a query or fragment"
    )
  }
  return trimmed.replace(/\/+$/, "")
}

export type OpenAICompletionsProviderOptions = {
  /** Provider id registered with pi-ai. */
  readonly providerId?: string
  readonly providerName?: string
  /** Model id sent to the endpoint and stored in `pi.agent`. */
  readonly model: string
  /** Resolved on every request, so saved key and base-URL changes apply without a restart. */
  readonly resolve: () => Promise<AssistantProviderConfig | undefined>
  readonly contextWindow?: number
  readonly maxTokens?: number
}

/**
 * Build the pi-ai provider for an OpenAI-compatible endpoint.
 *
 * The model catalog holds exactly one model. Auth is resolved per request and
 * also carries the base URL, which pi-ai swaps onto the model before dispatch.
 */
export function createOpenAICompletionsProvider(
  options: OpenAICompletionsProviderOptions
): Provider<"openai-completions"> {
  const providerId = options.providerId ?? ASSISTANT_PROVIDER_ID
  const model: Model<"openai-completions"> = {
    id: options.model,
    name: options.model,
    api: ASSISTANT_PROVIDER_API,
    provider: providerId,
    // Replaced by the base URL returned from auth on every request.
    baseUrl: "http://localhost",
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: options.contextWindow ?? 128_000,
    maxTokens: options.maxTokens ?? 8_192,
    reasoning: false,
  }

  return createProvider({
    id: providerId,
    name: options.providerName ?? "Tuckmark OpenAI-compatible",
    models: [model],
    auth: {
      apiKey: {
        name: "Tuckmark assistant API key",
        resolve: async () => {
          const config = await options.resolve()
          if (config === undefined || config.apiKey.length === 0) {
            return undefined
          }
          return {
            auth: {
              apiKey: config.apiKey,
              baseUrl: normalizeOpenAIBaseUrl(config.baseUrl),
            },
          }
        },
      },
    },
    api: {
      stream: streamOpenAICompletions,
      streamSimple: streamSimpleOpenAICompletions,
    },
  })
}

/**
 * Stream one chat completion.
 *
 * Emits pi-ai's assistant event protocol: `start`, text/thinking/tool-call
 * deltas, `done`, or `error`. Aborting the request signal terminates the
 * stream with an `aborted` error; no request is retried.
 */
export function streamOpenAICompletions(
  model: Model<"openai-completions">,
  context: TranscriptContext,
  options: StreamOptions = {}
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream()
  void runOpenAICompletions(model, context, options, stream)
  return stream
}

function streamSimpleOpenAICompletions(
  model: Model<"openai-completions">,
  context: TranscriptContext,
  options: SimpleStreamOptions = {}
): AssistantMessageEventStream {
  return streamOpenAICompletions(model, context, options)
}

async function runOpenAICompletions(
  model: Model<"openai-completions">,
  context: TranscriptContext,
  options: StreamOptions,
  stream: AssistantMessageEventStream
): Promise<void> {
  const output: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "pending",
    timestamp: Date.now(),
  }
  const blocks = output.content
  const toolArgumentText = new Map<number, string>()
  const toolBlocks = new Map<number, ToolCall>()
  const toolIndexByBlock = new Map<ToolCall, number>()
  let textBlock: TextContent | undefined
  let thinkingBlock: ThinkingContent | undefined
  let sawFinishReason = false
  const timeout =
    options.timeoutMs === undefined ? undefined : createTimeoutSignal(options.timeoutMs)
  const signal = combineSignals(options.signal, timeout?.signal)

  try {
    if (options.apiKey === undefined || options.apiKey.length === 0) {
      throw new AssistantProviderError(
        "provider-unconfigured",
        "No API key is configured for the assistant provider"
      )
    }

    const request = buildRequest(model, context, options)
    const headers = buildHeaders(model, options, options.apiKey)
    const fetchImpl = options.fetch ?? globalThis.fetch
    const response = await fetchImpl(`${normalizeOpenAIBaseUrl(model.baseUrl)}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(request),
      ...(signal === undefined ? {} : { signal }),
    })
    await options.onResponse?.(
      { status: response.status, headers: headersToRecord(response.headers) },
      model
    )
    if (!response.ok) {
      throw await httpError(response)
    }
    if (response.body === null) {
      throw new AssistantProviderError(
        "provider-invalid-response",
        "The provider returned a response without a body"
      )
    }

    stream.push({ type: "start", partial: output })

    const ensureText = (): TextContent => {
      if (textBlock === undefined) {
        textBlock = { type: "text", text: "" }
        blocks.push(textBlock)
        stream.push({
          type: "text_start",
          contentIndex: blocks.indexOf(textBlock),
          partial: output,
        })
      }
      return textBlock
    }
    const ensureThinking = (signature: string): ThinkingContent => {
      if (thinkingBlock === undefined) {
        thinkingBlock = { type: "thinking", thinking: "", thinkingSignature: signature }
        blocks.push(thinkingBlock)
        stream.push({
          type: "thinking_start",
          contentIndex: blocks.indexOf(thinkingBlock),
          partial: output,
        })
      }
      return thinkingBlock
    }

    const consumeChunk = (raw: string): boolean => {
      const chunk = parseChunk(raw)
      if (chunk === undefined) return false
      if (typeof chunk.id === "string" && chunk.id.length > 0) {
        output.responseId ??= chunk.id
      }
      if (typeof chunk.model === "string" && chunk.model.length > 0 && chunk.model !== model.id) {
        output.responseModel ??= chunk.model
      }
      if (isRecord(chunk.usage)) {
        output.usage = normalizeUsage(chunk.usage, model)
      }
      const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined
      if (!isRecord(choice)) return false
      if (typeof choice.finish_reason === "string") {
        sawFinishReason = true
        output.rawStopReason = choice.finish_reason
        const mapped = mapStopReason(choice.finish_reason)
        output.stopReason = mapped.stopReason
        if (mapped.errorMessage !== undefined) {
          output.errorMessage = mapped.errorMessage
        }
      }
      const delta = isRecord(choice.delta) ? choice.delta : undefined
      if (delta === undefined) return false

      if (typeof delta.content === "string" && delta.content.length > 0) {
        const block = ensureText()
        block.text += delta.content
        stream.push({
          type: "text_delta",
          contentIndex: blocks.indexOf(block),
          delta: delta.content,
          partial: output,
        })
      }

      const reasoningDelta = firstString(delta, [
        "reasoning_content",
        "reasoning",
        "reasoning_text",
      ])
      if (reasoningDelta !== undefined) {
        const block = ensureThinking(reasoningDelta.field)
        block.thinking += reasoningDelta.value
        stream.push({
          type: "thinking_delta",
          contentIndex: blocks.indexOf(block),
          delta: reasoningDelta.value,
          partial: output,
        })
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const rawCall of delta.tool_calls) {
          if (!isRecord(rawCall)) continue
          const index = typeof rawCall.index === "number" ? rawCall.index : toolBlocks.size
          let block = toolBlocks.get(index)
          if (block === undefined) {
            block = { type: "toolCall", id: "", name: "", arguments: {} }
            toolBlocks.set(index, block)
            toolIndexByBlock.set(block, index)
            blocks.push(block)
            stream.push({
              type: "toolcall_start",
              contentIndex: blocks.indexOf(block),
              partial: output,
            })
          }
          if (typeof rawCall.id === "string" && rawCall.id.length > 0 && block.id.length === 0) {
            block.id = rawCall.id
          }
          const fn = isRecord(rawCall.function) ? rawCall.function : undefined
          if (typeof fn?.name === "string" && fn.name.length > 0 && block.name.length === 0) {
            block.name = fn.name
          }
          if (typeof fn?.arguments === "string" && fn.arguments.length > 0) {
            const partial = (toolArgumentText.get(index) ?? "") + fn.arguments
            toolArgumentText.set(index, partial)
            block.arguments = parseStreamingJson<JsonObject>(partial)
            stream.push({
              type: "toolcall_delta",
              contentIndex: blocks.indexOf(block),
              delta: fn.arguments,
              partial: output,
            })
          }
        }
      }
      return false
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let done = false
    try {
      while (!done) {
        const read = await reader.read()
        if (read.done) break
        buffer = (buffer + decoder.decode(read.value, { stream: true })).replace(/\r\n/g, "\n")
        let boundary = buffer.indexOf("\n\n")
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const data = sseData(block)
          if (data !== undefined) {
            if (data === "[DONE]") {
              done = true
              break
            }
            consumeChunk(data)
          }
          boundary = buffer.indexOf("\n\n")
        }
      }
      const trailing = sseData(buffer)
      if (!done && trailing !== undefined && trailing !== "[DONE]") {
        consumeChunk(trailing)
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }

    for (const block of blocks) {
      const contentIndex = blocks.indexOf(block)
      if (block.type === "text") {
        stream.push({
          type: "text_end",
          contentIndex,
          content: block.text,
          partial: output,
        })
      } else if (block.type === "thinking") {
        stream.push({
          type: "thinking_end",
          contentIndex,
          content: block.thinking,
          partial: output,
        })
      } else {
        const index = toolIndexByBlock.get(block)
        const partial = index === undefined ? undefined : toolArgumentText.get(index)
        block.arguments = partial === undefined ? {} : parseToolArguments(partial)
        stream.push({
          type: "toolcall_end",
          contentIndex,
          toolCall: block,
          partial: output,
        })
      }
    }

    if (timeout?.signal.aborted === true) {
      throw new AssistantProviderError("provider-timeout", "The provider request timed out", {
        retryable: true,
      })
    }
    if (options.signal?.aborted === true) {
      throw new AssistantProviderError("interrupted", "The provider request was aborted")
    }
    if (!sawFinishReason && output.stopReason === "pending") {
      output.stopReason = blocks.some((block) => block.type === "toolCall") ? "toolUse" : "stop"
    }
    const finalReason = output.stopReason
    if (finalReason === "error") {
      throw new AssistantProviderError(
        "provider-invalid-response",
        output.errorMessage ?? "The provider reported an error stop reason"
      )
    }
    if (finalReason === "pending" || finalReason === "aborted") {
      throw new AssistantProviderError(
        "provider-invalid-response",
        "The provider stream ended before the response was complete"
      )
    }
    stream.push({ type: "done", reason: finalReason, message: output })
    stream.end()
  } catch (error) {
    const classified = classifyFailure(error, {
      aborted: options.signal?.aborted === true,
      timedOut: timeout?.signal.aborted === true,
    })
    output.stopReason = classified.reason
    output.errorMessage = classified.error.toErrorMessage()
    stream.push({ type: "error", reason: classified.reason, error: output })
    stream.end()
  } finally {
    timeout?.cancel()
  }
}

// ---------------------------------------------------------------------------
// Request building
// ---------------------------------------------------------------------------

type OpenAIChatMessage = Record<string, unknown>

type RequestOptions = StreamOptions & { readonly toolChoice?: "auto" | "none" }

function buildRequest(
  model: Model<"openai-completions">,
  context: TranscriptContext,
  options: RequestOptions
): Record<string, unknown> {
  const transcript = resolveTranscript(context, false)
  const messages: OpenAIChatMessage[] = []
  for (const message of transcript.messages) {
    const converted = toOpenAIMessage(message)
    if (converted !== undefined) messages.push(converted)
  }
  const tools = getCurrentTools(context.messages)
  const request: Record<string, unknown> = {
    model: model.id,
    messages,
    stream: true,
    stream_options: { include_usage: true },
  }
  if (tools.length > 0) {
    request.tools = tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters as Record<string, unknown>,
      },
    }))
    request.tool_choice = options.toolChoice ?? "auto"
  }
  if (options.maxTokens !== undefined) request.max_tokens = options.maxTokens
  if (options.temperature !== undefined) request.temperature = options.temperature
  if (options.samplingParams !== undefined) {
    Object.assign(request, options.samplingParams)
  }
  return request
}

function toOpenAIMessage(message: Message): OpenAIChatMessage | undefined {
  if (message.role === "system") {
    const text = getSystemMessageText(message)
    return text.length === 0 ? undefined : { role: "system", content: text }
  }
  if (message.role === "user") {
    const text = contentText(message.content)
    return text.length === 0 ? undefined : { role: "user", content: text }
  }
  if (message.role === "toolResult") {
    return {
      role: "tool",
      tool_call_id: message.toolCallId,
      content: contentText(message.content) || (message.isError ? "error" : ""),
    }
  }
  const text = message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("")
  const toolCalls = message.content.filter((block): block is ToolCall => block.type === "toolCall")
  if (text.length === 0 && toolCalls.length === 0) return undefined
  const converted: OpenAIChatMessage = {
    role: "assistant",
    content: text.length === 0 ? null : text,
  }
  if (toolCalls.length > 0) {
    converted.tool_calls = toolCalls.map((call, index) => ({
      id: call.id.length > 0 ? call.id : `call_${index}`,
      type: "function",
      function: {
        name: call.name,
        arguments: JSON.stringify(call.arguments),
      },
    }))
  }
  return converted
}

function buildHeaders(
  model: Model<"openai-completions">,
  options: StreamOptions,
  apiKey: string
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
    authorization: `Bearer ${apiKey}`,
  }
  for (const [name, value] of Object.entries(model.headers ?? {})) {
    headers[name] = value
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) {
      delete headers[name]
    } else {
      headers[name] = value
    }
  }
  return headers
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

function sseData(block: string): string | undefined {
  if (block.trim().length === 0) return undefined
  const lines: string[] = []
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) continue
    if (!line.startsWith("data:")) continue
    lines.push(line.slice(5).replace(/^ /, ""))
  }
  return lines.length === 0 ? undefined : lines.join("\n")
}

function parseChunk(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    throw new AssistantProviderError(
      "provider-invalid-response",
      "The provider sent a malformed stream payload"
    )
  }
}

function parseToolArguments(partial: string): JsonObject {
  try {
    const parsed: unknown = JSON.parse(partial)
    return isRecord(parsed) ? (parsed as JsonObject) : {}
  } catch {
    return parseStreamingJson<JsonObject>(partial)
  }
}

function mapStopReason(reason: string): {
  stopReason: AssistantMessage["stopReason"]
  errorMessage?: string
} {
  switch (reason) {
    case "stop":
    case "end":
      return { stopReason: "stop" }
    case "length":
      return { stopReason: "length" }
    case "tool_calls":
    case "function_call":
      return { stopReason: "toolUse" }
    case "content_filter":
      return { stopReason: "error", errorMessage: "Provider finish_reason: content_filter" }
    default:
      return { stopReason: "error", errorMessage: `Provider finish_reason: ${reason}` }
  }
}

function normalizeUsage(raw: Record<string, unknown>, model: Model<"openai-completions">): Usage {
  const promptDetails = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : undefined
  const completionDetails = isRecord(raw.completion_tokens_details)
    ? raw.completion_tokens_details
    : undefined
  const promptTokens = firstNumber([raw.prompt_tokens])
  const cacheRead = firstNumber([
    promptDetails?.cached_tokens,
    raw.prompt_cache_hit_tokens,
    raw.cached_tokens,
  ])
  const cacheWrite = firstNumber([promptDetails?.cache_write_tokens])
  const input = Math.max(0, promptTokens - cacheRead - cacheWrite)
  const output = firstNumber([raw.completion_tokens])
  const usage: Usage = {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning: firstNumber([completionDetails?.reasoning_tokens]),
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }
  return { ...usage, cost: calculateCost(model, usage) }
}

async function httpError(response: Response): Promise<AssistantProviderError> {
  const detail = (await response.text().catch(() => "")).slice(0, 500).trim()
  const message = `HTTP ${response.status}${detail.length > 0 ? `: ${detail}` : ""}`
  if (response.status === 401 || response.status === 403) {
    return new AssistantProviderError("provider-auth", message, {
      status: response.status,
      retryable: false,
    })
  }
  if (response.status === 429) {
    return new AssistantProviderError("provider-rate-limit", message, {
      status: response.status,
      retryable: true,
    })
  }
  if (response.status === 408 || response.status === 504) {
    return new AssistantProviderError("provider-timeout", message, {
      status: response.status,
      retryable: true,
    })
  }
  return new AssistantProviderError("provider-invalid-response", message, {
    status: response.status,
    retryable: response.status >= 500,
  })
}

function classifyFailure(
  error: unknown,
  state: { aborted: boolean; timedOut: boolean }
): { reason: "aborted" | "error"; error: AssistantProviderError } {
  if (error instanceof AssistantProviderError) {
    return { reason: error.code === "interrupted" ? "aborted" : "error", error }
  }
  if (state.timedOut) {
    return {
      reason: "error",
      error: new AssistantProviderError("provider-timeout", "The provider request timed out", {
        retryable: true,
      }),
    }
  }
  if (state.aborted || (error instanceof Error && error.name === "AbortError")) {
    return {
      reason: "aborted",
      error: new AssistantProviderError("interrupted", "The provider request was aborted"),
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return {
    reason: "error",
    error: new AssistantProviderError(
      "provider-invalid-response",
      `The provider request failed: ${message}`,
      { cause: error }
    ),
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function firstNumber(values: readonly unknown[]): number {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
  return 0
}

function firstString(
  source: Record<string, unknown>,
  fields: readonly string[]
): { field: string; value: string } | undefined {
  for (const field of fields) {
    const value = source[field]
    if (typeof value === "string" && value.length > 0) return { field, value }
  }
  return undefined
}

function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {}
  headers.forEach((value, name) => {
    record[name] = value
  })
  return record
}

function createTimeoutSignal(timeoutMs: number): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timer),
  }
}

function combineSignals(
  first: AbortSignal | undefined,
  second: AbortSignal | undefined
): AbortSignal | undefined {
  if (first === undefined) return second
  if (second === undefined) return first
  return AbortSignal.any([first, second])
}
