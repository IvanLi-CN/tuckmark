#!/usr/bin/env node
/**
 * Real-provider smoke of the in-product assistant.
 *
 * Runs one text-only turn through the real harness against the configured
 * OpenAI-compatible provider. Skips with exit code 0 when no assistant
 * provider is configured through `Tuckmark/ai.json` or `TUCKMARK_AI_*`.
 * The API key is never printed.
 */
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { AssistantHarness } from "../packages/assistant/src/harness.js"
import { AssistantConfigService } from "../packages/server/src/assistant/config.js"

const STREAM_TIMEOUT_MS = 90_000

const config = new AssistantConfigService()
const provider = await config.resolve()
if (provider === undefined) {
  console.log(
    `[assistant-smoke] skipped: no assistant provider configured at ${config.configPath} and no complete TUCKMARK_AI_BASE_URL/TUCKMARK_AI_MODEL/TUCKMARK_AI_API_KEY set.`
  )
  process.exit(0)
}

const providerHost = new URL(provider.baseUrl).host
console.log(`[assistant-smoke] provider ${providerHost}, model ${provider.model}`)

const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-assistant-smoke-"))
let harness: AssistantHarness | undefined
try {
  harness = await AssistantHarness.open({
    layout: path.join(root, ".tuckmark"),
    provider: () => config.resolve(),
    instructions: "只回复用户要求的词，不要添加解释。",
    tools: [],
    streamTimeoutMs: STREAM_TIMEOUT_MS,
  })
  const conversationId = "conv-smoke"
  const submitted = await harness.submit({
    conversationId,
    requestId: "smoke-1",
    content: "只回复 pong",
  })
  if (!submitted.ok) {
    throw new Error(`submit failed: ${submitted.error.code}: ${submitted.error.message}`)
  }
  const settled = await harness.waitForTurn(conversationId, submitted.value.submissionId)
  if (!settled.ok) {
    throw new Error(`turn failed: ${settled.error.code}: ${settled.error.message}`)
  }
  if (settled.value.status !== "completed") {
    throw new Error(`turn ${settled.value.status}: ${settled.value.reason ?? "unknown"}`)
  }
  const snapshot = await harness.snapshot(conversationId)
  if (!snapshot.ok) {
    throw new Error(`snapshot failed: ${snapshot.error.code}: ${snapshot.error.message}`)
  }
  const text = snapshot.value.messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("")
  if (text.trim().length === 0) throw new Error("the provider returned no assistant text")
  console.log(
    `[assistant-smoke] ok: ${text.trim().length} characters, ${snapshot.value.usage.requests} request(s), ${snapshot.value.usage.totalTokens} tokens`
  )
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  const redacted =
    provider.apiKey.length === 0 ? message : message.split(provider.apiKey).join("[redacted]")
  console.error(`[assistant-smoke] failed: ${redacted}`)
  process.exitCode = 1
} finally {
  await harness?.close()
  await rm(root, { recursive: true, force: true })
}
