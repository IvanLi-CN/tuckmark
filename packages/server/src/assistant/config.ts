/**
 * Provider configuration of the in-product assistant.
 *
 * Precedence is environment over `Tuckmark/ai.json`. The file lives outside the
 * DEVD data directory and is written `0600`; the key is write-only and never
 * appears in a response, log line or audit record.
 */
import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"

import {
  type AssistantConfigSource,
  type AssistantConfigStatus,
  type AssistantConfigTestResult,
  type AssistantConfigView,
  normalizeOpenAIBaseUrl,
} from "@tuckmark/assistant"
import { z } from "zod"

import { type DevdConfigOptions, resolveDevdConfigPath } from "../devd-config.js"
import { AssistantHttpError, messageOf } from "./errors.js"

const CONFIG_SCHEMA = "tuckmark.assistant-config.v1"
const TEST_TIMEOUT_MS = 10_000
const MAX_DETAIL_LENGTH = 300

export const ASSISTANT_ENV_KEYS = {
  baseUrl: "TUCKMARK_AI_BASE_URL",
  apiKey: "TUCKMARK_AI_API_KEY",
  model: "TUCKMARK_AI_MODEL",
  maxTurnTokens: "TUCKMARK_AI_MAX_TURN_TOKENS",
} as const

const MAX_TURN_TOKENS_LIMIT = 10_000_000

const configFileSchema = z.object({
  schema: z.literal(CONFIG_SCHEMA),
  baseUrl: z.string().min(1),
  model: z.string().min(1),
  apiKey: z.string().min(1),
  maxTurnTokens: z.number().int().positive().optional().catch(undefined),
})

type ConfigFile = z.infer<typeof configFileSchema>

export type {
  AssistantCapabilityStatus,
  AssistantConfigSource,
  AssistantConfigStatus,
  AssistantConfigTestCode,
  AssistantConfigTestResult,
  AssistantConfigView,
} from "@tuckmark/assistant"

export type AssistantConfigTestInput = {
  readonly baseUrl?: string
  readonly model?: string
  readonly apiKey?: string
}

export type AssistantConfigServiceOptions = DevdConfigOptions & {
  /** Overrides the platform config path, used by tests. */
  readonly configPath?: string
}

function resolveAssistantConfigPath(options: AssistantConfigServiceOptions = {}): string {
  if (options.configPath) return options.configPath
  return path.join(path.dirname(resolveDevdConfigPath(options)), "ai.json")
}

function providerHostOf(baseUrl: string | null): string | null {
  if (baseUrl === null) return null
  try {
    return new URL(baseUrl).host
  } catch {
    return null
  }
}

function normalizeOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : undefined
}

function parseTokenCap(value: string | undefined): number | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  const parsed = Number(trimmed)
  return Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_TURN_TOKENS_LIMIT
    ? parsed
    : undefined
}

function redact(message: string, apiKey: string | undefined): string {
  const bounded = message.slice(0, MAX_DETAIL_LENGTH)
  return apiKey && apiKey.length > 0 ? bounded.replaceAll(apiKey, "[redacted]") : bounded
}

export class AssistantConfigService {
  readonly configPath: string
  readonly #env: NodeJS.ProcessEnv

  constructor(options: AssistantConfigServiceOptions = {}) {
    this.configPath = resolveAssistantConfigPath(options)
    this.#env = options.env ?? process.env
  }

  /** Effective provider config, or `undefined` when any required value is missing. */
  async resolve(): Promise<{ baseUrl: string; apiKey: string; model: string } | undefined> {
    const effective = await this.#resolveValues()
    if (!effective.baseUrl || !effective.apiKey || !effective.model) return undefined
    try {
      return {
        baseUrl: normalizeOpenAIBaseUrl(effective.baseUrl),
        apiKey: effective.apiKey,
        model: effective.model,
      }
    } catch {
      return undefined
    }
  }

  async view(): Promise<AssistantConfigView> {
    const effective = await this.#resolveValues()
    const baseUrl = normalizeOptional(effective.baseUrl) ?? null
    const model = normalizeOptional(effective.model) ?? null
    const apiKeyConfigured = Boolean(normalizeOptional(effective.apiKey))
    let validBaseUrl: string | null = null
    if (baseUrl !== null) {
      try {
        validBaseUrl = normalizeOpenAIBaseUrl(baseUrl)
      } catch {
        validBaseUrl = null
      }
    }
    return {
      configured: validBaseUrl !== null && model !== null && apiKeyConfigured,
      baseUrl: validBaseUrl,
      model,
      apiKeyConfigured,
      providerHost: providerHostOf(validBaseUrl),
      maxTurnTokens: effective.maxTurnTokens ?? null,
      source: effective.source,
    }
  }

  async status(): Promise<AssistantConfigStatus> {
    const view = await this.view()
    return {
      configured: view.configured,
      model: view.model,
      providerHost: view.providerHost,
      capabilities: {
        provider: "openai-completions",
        streaming: view.configured,
        toolCalls: view.configured,
        vision: false,
        webSearch: false,
      },
    }
  }

  /**
   * Persist base URL, model and (optionally) a new key.
   *
   * An omitted or empty key keeps the stored key, so the settings form can be
   * submitted without ever reading the secret back.
   */
  async save(input: {
    baseUrl: string
    model: string
    apiKey?: string
    maxTurnTokens?: number | null
  }): Promise<AssistantConfigView> {
    const baseUrl = this.#validateBaseUrl(input.baseUrl)
    const model = input.model.trim()
    if (model.length === 0 || model.length > 200) {
      throw new AssistantHttpError(
        400,
        "invalid-request",
        "模型名不能为空，且不能超过 200 个字符。"
      )
    }
    const stored = await this.#readFile()
    const apiKey = normalizeOptional(input.apiKey) ?? stored?.apiKey
    if (!apiKey) {
      throw new AssistantHttpError(400, "invalid-request", "首次配置需要提供 API key。")
    }
    const maxTurnTokens =
      input.maxTurnTokens === undefined
        ? stored?.maxTurnTokens
        : input.maxTurnTokens === null
          ? undefined
          : input.maxTurnTokens
    if (
      maxTurnTokens !== undefined &&
      (!Number.isInteger(maxTurnTokens) ||
        maxTurnTokens <= 0 ||
        maxTurnTokens > MAX_TURN_TOKENS_LIMIT)
    ) {
      throw new AssistantHttpError(
        400,
        "invalid-request",
        `token 上限必须是 1 到 ${MAX_TURN_TOKENS_LIMIT} 之间的整数。`
      )
    }
    this.#writeFile({
      schema: CONFIG_SCHEMA,
      baseUrl,
      model,
      apiKey,
      ...(maxTurnTokens === undefined ? {} : { maxTurnTokens }),
    })
    return await this.view()
  }

  /** Effective per-turn token cap, or `null` when the user did not configure one. */
  async maxTurnTokens(): Promise<number | null> {
    return (await this.#resolveValues()).maxTurnTokens ?? null
  }

  /** Minimal OpenAI-compatible connectivity probe; never returns the key. */
  async test(input: AssistantConfigTestInput = {}): Promise<AssistantConfigTestResult> {
    const effective = await this.#resolveValues()
    const baseUrl = normalizeOptional(input.baseUrl) ?? normalizeOptional(effective.baseUrl)
    const model = normalizeOptional(input.model) ?? normalizeOptional(effective.model)
    const apiKey = normalizeOptional(input.apiKey) ?? normalizeOptional(effective.apiKey)
    if (!baseUrl || !model || !apiKey) {
      return {
        ok: false,
        code: "provider-unconfigured",
        message: "缺少 baseUrl、model 或 apiKey。",
        hint: "在 /system 的 AI 配置中填写完整的三项。",
      }
    }
    let normalizedBaseUrl: string
    try {
      normalizedBaseUrl = normalizeOpenAIBaseUrl(baseUrl)
    } catch (error) {
      return {
        ok: false,
        code: "provider-unconfigured",
        message: messageOf(error),
        hint: "baseUrl 必须是 http(s) 且不能包含凭据、查询参数或片段。",
      }
    }
    let response: Response
    try {
      response = await fetch(`${normalizedBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1,
          stream: false,
        }),
        signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      })
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError"
      return {
        ok: false,
        code: timedOut ? "provider-timeout" : "provider-unreachable",
        message: redact(messageOf(error), apiKey),
        hint: timedOut
          ? "请求超时，检查网络或 provider 响应时间。"
          : "检查 baseUrl、网络与代理，确认 provider 正在监听。",
      }
    }
    const detail = redact(await response.text().catch(() => ""), apiKey).trim()
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        code: "provider-auth",
        message: `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
        hint: "API key 无效或没有该模型权限；重新保存 key 后再测试。",
      }
    }
    if (response.status === 429) {
      return {
        ok: false,
        code: "provider-rate-limit",
        message: `HTTP 429${detail ? `: ${detail}` : ""}`,
        hint: "稍后重试，或检查 provider 配额。",
      }
    }
    if (response.status === 408 || response.status === 504) {
      return {
        ok: false,
        code: "provider-timeout",
        message: `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
        hint: "检查网络或 provider 超时设置。",
      }
    }
    if (response.status === 404 || response.status === 400) {
      const lower = detail.toLowerCase()
      if (lower.includes("model")) {
        return {
          ok: false,
          code: "model-not-found",
          message: `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
          hint: "模型名在该 provider 中不可用；检查 model 字段。",
        }
      }
      return {
        ok: false,
        code: "invalid-request",
        message: `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
        hint: "provider 拒绝了探测请求；确认它是 OpenAI-compatible 接口。",
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        code: "provider-invalid-response",
        message: `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
        hint: "确认 baseUrl 指向 OpenAI-compatible /v1 接口。",
      }
    }
    let payload: unknown
    try {
      payload = JSON.parse(detail.length === 0 ? "{}" : detail)
    } catch {
      return {
        ok: false,
        code: "provider-invalid-response",
        message: "provider 返回了非 JSON 响应。",
        hint: "确认 baseUrl 指向 OpenAI-compatible /v1 接口。",
      }
    }
    if (typeof payload !== "object" || payload === null) {
      return {
        ok: false,
        code: "provider-invalid-response",
        message: "provider 响应不是 JSON 对象。",
        hint: "确认 baseUrl 指向 OpenAI-compatible /v1 接口。",
      }
    }
    const record = payload as Record<string, unknown>
    if (Array.isArray(record.choices) || record.object === "chat.completion") {
      return {
        ok: true,
        code: "ok",
        message: `已连接 ${providerHostOf(normalizedBaseUrl) ?? "provider"}，模型 ${model} 可用。`,
        hint: "配置已生效，可直接使用助手。",
      }
    }
    return {
      ok: false,
      code: "provider-invalid-response",
      message: "provider 响应缺少 choices，可能不是 OpenAI-compatible 接口。",
      hint: "确认 baseUrl 指向 OpenAI-compatible /v1 接口。",
    }
  }

  async #resolveValues(): Promise<{
    baseUrl: string | undefined
    apiKey: string | undefined
    model: string | undefined
    maxTurnTokens: number | undefined
    source: AssistantConfigSource
  }> {
    const stored = await this.#readFile()
    const envBaseUrl = normalizeOptional(this.#env[ASSISTANT_ENV_KEYS.baseUrl])
    const envApiKey = normalizeOptional(this.#env[ASSISTANT_ENV_KEYS.apiKey])
    const envModel = normalizeOptional(this.#env[ASSISTANT_ENV_KEYS.model])
    const envMaxTurnTokens = parseTokenCap(this.#env[ASSISTANT_ENV_KEYS.maxTurnTokens])
    const hasEnv =
      envBaseUrl !== undefined ||
      envApiKey !== undefined ||
      envModel !== undefined ||
      envMaxTurnTokens !== undefined
    const source: AssistantConfigSource =
      hasEnv && stored ? "mixed" : hasEnv ? "environment" : stored ? "file" : "unconfigured"
    return {
      baseUrl: envBaseUrl ?? stored?.baseUrl,
      apiKey: envApiKey ?? stored?.apiKey,
      model: envModel ?? stored?.model,
      maxTurnTokens: envMaxTurnTokens ?? stored?.maxTurnTokens,
      source,
    }
  }

  #validateBaseUrl(value: string): string {
    try {
      return normalizeOpenAIBaseUrl(value)
    } catch (error) {
      throw new AssistantHttpError(400, "invalid-request", messageOf(error), {
        cause: error,
      })
    }
  }

  async #readFile(): Promise<ConfigFile | undefined> {
    try {
      const raw = await readFile(this.configPath, "utf8")
      const parsed = configFileSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  #writeFile(config: ConfigFile): void {
    const directory = path.dirname(this.configPath)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const temporary = `${this.configPath}.${process.pid}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
      renameSync(temporary, this.configPath)
      if (process.platform !== "win32") chmodSync(this.configPath, 0o600)
    } finally {
      rmSync(temporary, { force: true })
    }
    if (process.platform !== "win32") {
      const mode = statSync(this.configPath).mode & 0o777
      if (mode !== 0o600) chmodSync(this.configPath, 0o600)
    }
  }
}
