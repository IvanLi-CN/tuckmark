#!/usr/bin/env node
/**
 * Performance probe for the assistant v1 slice.
 *
 * Measures against a real Express app, real AssistantService and a local fake
 * OpenAI-compatible SSE provider:
 *  - POST /api/assistant/conversations/:id/messages acknowledgement latency
 *  - GET  /api/assistant/conversations/:id snapshot p50/p95 with 200 messages
 *
 * The browser-level panel-open latency is measured by
 * `bun run --filter @tuckmark/web test:e2e:assistant`.
 */
import { once } from "node:events"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

import {
  beginSse,
  endSse,
  finishChunk,
  startFakeOpenAIServer,
  textChunk,
  writeSseChunk,
} from "../packages/assistant/src/fake-openai-server.js"
import { AssistantConfigService } from "../packages/server/src/assistant/config.js"
import { AssistantService } from "../packages/server/src/assistant/service.js"
import { DevdDataService } from "../packages/server/src/devd-data-service.js"
import { createApp, type ServerService } from "../packages/server/src/index.js"

const SEED_TURNS = 100
const SUBMIT_SAMPLES = 20
const SNAPSHOT_SAMPLES = 40
const SUBMIT_P95_BUDGET_MS = 300
const SNAPSHOT_P95_BUDGET_MS = 200

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index] ?? 0
}

function stats(values: readonly number[]) {
  return {
    count: values.length,
    p50: Number(percentile(values, 50).toFixed(2)),
    p95: Number(percentile(values, 95).toFixed(2)),
    min: Number(Math.min(...values).toFixed(2)),
    max: Number(Math.max(...values).toFixed(2)),
  }
}

async function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

const provider = await startFakeOpenAIServer(({ response }) => {
  beginSse(response)
  writeSseChunk(response, textChunk("ok"))
  writeSseChunk(response, finishChunk("stop"))
  endSse(response)
})

const root = await mkdtemp(path.join(os.tmpdir(), "tuckmark-assistant-perf-"))
const dataDir = path.join(root, "data")
const configDir = path.join(root, "config")
await mkdir(dataDir, { recursive: true })

try {
  const configService = new AssistantConfigService({ configDir, env: {} })
  await configService.save({
    baseUrl: provider.baseUrl,
    model: "fake-model",
    apiKey: "sk-perf",
  })

  const serverService = {
    listTemplates: async () => [],
    listPrinters: async () => [],
    probePrinter: async () => ({ ok: false }),
    listArtifacts: async () => [],
    getArtifact: async () => undefined,
    previewTemplate: async () => ({ artifact: undefined }),
    previewCanvas: async () => ({ artifact: undefined }),
  } as unknown as ServerService
  const dataService = new DevdDataService(dataDir)
  const assistantService = new AssistantService({
    dataDir,
    serverService,
    dataService,
    configService,
    env: {},
  })
  const app = createApp(serverService, { devdDataService: dataService, assistantService })
  const server = app.listen(0, "127.0.0.1")
  await once(server, "listening")
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  try {
    const conversationResponse = await fetch(`${baseUrl}/api/assistant/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ route: "/templates", templateId: null, includeDraft: false }),
    })
    const { conversation } = (await conversationResponse.json()) as {
      conversation: { id: string }
    }
    const conversationId = conversation.id

    async function snapshot() {
      const response = await fetch(`${baseUrl}/api/assistant/conversations/${conversationId}`)
      if (!response.ok) throw new Error(`snapshot failed: ${response.status}`)
      return (await response.json()) as {
        conversation: { status: string; messages: unknown[]; turns: Array<{ status: string }> }
      }
    }

    async function submit(content: string): Promise<number> {
      const started = performance.now()
      const response = await fetch(
        `${baseUrl}/api/assistant/conversations/${conversationId}/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content, requestId: `req-${content}-${crypto.randomUUID()}` }),
        }
      )
      const elapsed = performance.now() - started
      if (response.status !== 202) throw new Error(`submit failed: ${response.status}`)
      await response.arrayBuffer()
      return elapsed
    }

    async function waitSettled(expectedTurns: number): Promise<void> {
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        const { conversation: view } = await snapshot()
        const turn = view.turns.at(-1)
        if (
          view.turns.length >= expectedTurns &&
          turn !== undefined &&
          turn.status !== "running" &&
          turn.status !== "queued"
        ) {
          return
        }
        await delay(15)
      }
      throw new Error("turn did not settle")
    }

    await submit("warmup")
    await waitSettled(1)

    const submitSamples: number[] = []
    for (let index = 0; index < SUBMIT_SAMPLES; index += 1) {
      submitSamples.push(await submit(`ack-${index}`))
      await waitSettled(index + 2)
    }

    for (let index = SUBMIT_SAMPLES; index < SEED_TURNS; index += 1) {
      await submit(`seed-${index}`)
      await waitSettled(index + 2)
    }
    const seeded = await snapshot()

    const snapshotSamples: number[] = []
    for (let index = 0; index < SNAPSHOT_SAMPLES; index += 1) {
      const started = performance.now()
      await snapshot()
      snapshotSamples.push(performance.now() - started)
    }

    const submitStats = stats(submitSamples)
    const snapshotStats = stats(snapshotSamples)
    console.log(
      JSON.stringify(
        {
          messages: seeded.conversation.messages.length,
          submitAckMs: { ...submitStats, budget: SUBMIT_P95_BUDGET_MS },
          snapshot200Ms: { ...snapshotStats, budget: SNAPSHOT_P95_BUDGET_MS },
          withinBudget:
            submitStats.p95 <= SUBMIT_P95_BUDGET_MS && snapshotStats.p95 <= SNAPSHOT_P95_BUDGET_MS,
        },
        null,
        2
      )
    )
    if (submitStats.p95 > SUBMIT_P95_BUDGET_MS || snapshotStats.p95 > SNAPSHOT_P95_BUDGET_MS) {
      process.exitCode = 1
    }
  } finally {
    await assistantService.close()
    server.closeAllConnections()
    server.close()
    await once(server, "close")
  }
} finally {
  await provider.close()
  await rm(root, { recursive: true, force: true })
}
