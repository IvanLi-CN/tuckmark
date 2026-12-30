import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { generateText } from "ai"
import { logApiRequest } from "../logging/helpers.js"
import { diagnostics } from "../logging/index.js"
import type { BrowserProviderConfig } from "./contracts.js"

export type ProviderErrorCode =
  | "provider-unconfigured"
  | "provider-auth"
  | "provider-unreachable"
  | "provider-cors"
  | "model-not-found"
  | "provider-rate-limit"
  | "provider-timeout"
  | "provider-invalid-response"

export class AssistantProviderError extends Error {
  readonly code: ProviderErrorCode

  constructor(code: ProviderErrorCode, message: string) {
    super(message)
    this.name = "AssistantProviderError"
    this.code = code
  }
}

export type ProviderTestResult = {
  readonly ok: boolean
  readonly code: ProviderErrorCode | "ok"
  readonly message: string
  readonly hint: string
}

export function providerHost(baseUrl: string | null): string | null {
  if (!baseUrl) return null
  try {
    return new URL(baseUrl).host
  } catch {
    return null
  }
}

export function createBrowserProvider(config: BrowserProviderConfig) {
  return createOpenAICompatible({
    name: "tuckmark-browser",
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
    // Usage is opt-in on this adapter: without it the finish chunk carries no
    // counts, so the per-turn token budget never fires and the ledger records
    // zeros for every step.
    includeUsage: true,
  })
}

function classifyProviderError(error: unknown): ProviderTestResult {
  const message = error instanceof Error ? error.message : String(error)
  const lower = message.toLowerCase()
  // The SDK carries the HTTP status on the error and the provider's own body
  // need not repeat it, so a plain 429 or 401 would otherwise be unknown.
  const status = (error as { statusCode?: unknown } | null)?.statusCode
  if (
    status === 401 ||
    status === 403 ||
    lower.includes("401") ||
    lower.includes("incorrect api key") ||
    lower.includes("unauthorized")
  ) {
    return {
      ok: false,
      code: "provider-auth",
      message: "provider 认证失败。",
      hint: "检查 API key 是否有效，以及它是否属于当前 baseUrl。",
    }
  }
  if (status === 429 || lower.includes("429") || lower.includes("rate limit")) {
    return {
      ok: false,
      code: "provider-rate-limit",
      message: "provider 限流。",
      hint: "稍后重试，或检查 provider 的配额。",
    }
  }
  if (
    lower.includes("model") &&
    (lower.includes("not found") || lower.includes("does not exist"))
  ) {
    return {
      ok: false,
      code: "model-not-found",
      message: "provider 找不到该模型。",
      hint: "检查 model 名称是否与 provider 暴露的模型一致。",
    }
  }
  if (error instanceof TypeError || lower.includes("failed to fetch") || lower.includes("cors")) {
    return {
      ok: false,
      code: "provider-cors",
      // A browser fetch reports both a blocked CORS preflight and an
      // unreachable host as the same opaque failure, so the message names
      // both instead of asserting CORS.
      message: "浏览器无法连接 provider。",
      hint: "浏览器不区分 CORS 拦截与网络不可达：先确认 baseUrl 可访问，并确认 provider 允许浏览器直连（CORS）。",
    }
  }
  if (lower.includes("timeout") || lower.includes("aborted")) {
    return {
      ok: false,
      code: "provider-timeout",
      message: "provider 请求超时。",
      hint: "检查网络与 baseUrl，或稍后重试。",
    }
  }
  return {
    ok: false,
    code: "provider-invalid-response",
    message: "provider 返回了无法识别的结果。",
    hint: "确认它是 OpenAI-compatible 的 chat completions 服务。",
  }
}

export async function testBrowserProvider(
  config: BrowserProviderConfig
): Promise<ProviderTestResult> {
  if (!config.baseUrl.trim() || !config.model.trim() || !config.apiKey.trim()) {
    return {
      ok: false,
      code: "provider-unconfigured",
      message: "provider 配置不完整。",
      hint: "填写 baseUrl、model 与 apiKey 后再测试。",
    }
  }
  const provider = createBrowserProvider(config)
  try {
    await generateText({
      model: provider.chatModel(config.model),
      prompt: "Reply with OK.",
      maxOutputTokens: 4,
      // The probe reports the provider's answer; an SDK retry would hide a
      // rate limit behind two extra attempts and a longer wait.
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(15_000),
    })
    return {
      ok: true,
      code: "ok",
      message: "连接成功。",
      hint: "",
    }
  } catch (error) {
    return classifyProviderError(error)
  }
}

export async function listBrowserModels(input: {
  baseUrl: string
  apiKey: string
}): Promise<string[]> {
  const baseUrl = input.baseUrl.trim()
  const apiKey = input.apiKey.trim()
  if (!baseUrl || !apiKey) {
    throw new AssistantProviderError(
      "provider-unconfigured",
      "填写 baseUrl 与 API Key 后才能读取上游模型列表。"
    )
  }
  let response: Response
  try {
    const traceId = diagnostics.createTraceId("provider")
    const startedAt = Date.now()
    const modelsPath = `${baseUrl.replace(/\/+$/u, "")}/models`
    try {
      response = await fetch(modelsPath, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(15_000),
      })
    } catch (error) {
      logApiRequest(diagnostics, {
        client: "assistant-provider",
        method: "GET",
        path: modelsPath,
        status: null,
        ok: false,
        durationMs: Date.now() - startedAt,
        traceId,
      })
      throw error
    }
    logApiRequest(diagnostics, {
      client: "assistant-provider",
      method: "GET",
      path: modelsPath,
      status: response.status,
      ok: response.ok,
      durationMs: Date.now() - startedAt,
      traceId,
    })
  } catch (error) {
    throw new AssistantProviderError(
      error instanceof TypeError ? "provider-cors" : "provider-unreachable",
      error instanceof TypeError ? "浏览器无法直连 provider 的 /models。" : "无法读取上游模型列表。"
    )
  }
  if (!response.ok) {
    const code: ProviderErrorCode =
      response.status === 401 || response.status === 403
        ? "provider-auth"
        : response.status === 429
          ? "provider-rate-limit"
          : "provider-invalid-response"
    throw new AssistantProviderError(code, `读取模型列表失败（HTTP ${response.status}）。`)
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: Array<{ id?: unknown }>
    models?: Array<{ id?: unknown } | string>
  } | null
  const raw = payload?.data ?? payload?.models ?? []
  const models = raw
    .map((entry) => (typeof entry === "string" ? entry : entry.id))
    .filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
  if (models.length === 0) {
    throw new AssistantProviderError(
      "provider-invalid-response",
      "provider 的 /models 没有返回可用模型。"
    )
  }
  return [...new Set(models)].sort((left, right) => left.localeCompare(right))
}

export async function getConfiguredProvider(
  getConfig: () => Promise<BrowserProviderConfig | null>
) {
  const config = await getConfig()
  if (!config?.baseUrl.trim() || !config.model.trim() || !config.apiKey.trim()) {
    throw new AssistantProviderError(
      "provider-unconfigured",
      "尚未配置 OpenAI-compatible provider。请在 /system 填写 baseUrl、model 与 apiKey。"
    )
  }
  return { config, provider: createBrowserProvider(config) }
}
