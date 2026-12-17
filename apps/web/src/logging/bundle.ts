import { strToU8, zipSync } from "fflate"

import type { DiagnosticsEnvironment } from "./environment.js"
import { sanitizeDiagnosticEvent } from "./sanitize.js"
import type {
  DiagnosticEvent,
  DiagnosticLevel,
  DiagnosticRetentionPolicy,
  DiagnosticScope,
} from "./types.js"
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_RETENTION,
  DIAGNOSTIC_SCOPES,
  DIAGNOSTICS_BUNDLE_SCHEMA,
  DIAGNOSTICS_ENVIRONMENT_FILE,
  DIAGNOSTICS_EVENTS_FILE,
  DIAGNOSTICS_MANIFEST_FILE,
  DIAGNOSTICS_SUMMARY_FILE,
} from "./types.js"

export type DiagnosticsBundlePersistence = {
  readonly mode: "indexeddb" | "memory-only" | "degraded" | "disabled"
  readonly reason: string | null
}

export type DiagnosticsBundleFile = {
  readonly path: string
  readonly bytes: number
}

export type DiagnosticsBundleManifest = {
  readonly schema: typeof DIAGNOSTICS_BUNDLE_SCHEMA
  readonly createdAt: string
  readonly appVersion: string
  readonly buildRef: string
  readonly surface: string
  readonly mode: string
  readonly route: string
  readonly eventCount: number
  readonly levelCounts: Readonly<Record<DiagnosticLevel, number>>
  readonly scopeCounts: Readonly<Record<DiagnosticScope, number>>
  readonly oldestEventAt: string | null
  readonly newestEventAt: string | null
  readonly retention: DiagnosticRetentionPolicy
  readonly persistence: DiagnosticsBundlePersistence
  readonly files: readonly DiagnosticsBundleFile[]
}

export type DiagnosticsBundle = {
  readonly manifest: DiagnosticsBundleManifest
  readonly environment: DiagnosticsEnvironment
  readonly events: readonly DiagnosticEvent[]
  readonly summary: string
  readonly files: Readonly<Record<string, Uint8Array>>
  readonly zip: Uint8Array
  readonly fileName: string
}

export function createDiagnosticsBundleFileName(date: Date): string {
  const stamp = date.toISOString().replace(/[:.]/gu, "-")
  return `tuckmark-diagnostics-${stamp}.zip`
}

function countByLevel(events: readonly DiagnosticEvent[]): Record<DiagnosticLevel, number> {
  const counts: Record<DiagnosticLevel, number> = { debug: 0, info: 0, warn: 0, error: 0 }
  for (const event of events) {
    counts[event.level] += 1
  }
  return counts
}

function countByScope(events: readonly DiagnosticEvent[]): Record<DiagnosticScope, number> {
  const counts: Record<DiagnosticScope, number> = {
    app: 0,
    route: 0,
    api: 0,
    store: 0,
    print: 0,
    assistant: 0,
    "data-dir": 0,
    pwa: 0,
  }
  for (const event of events) {
    counts[event.scope] += 1
  }
  return counts
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/gu, "\\|").replace(/\r?\n/gu, " ")
}

function describeEvent(event: DiagnosticEvent): string {
  const data = Object.entries(event.data)
    .map(([key, value]) => `${key}=${value === null ? "null" : String(value)}`)
    .join(", ")
  return `${event.code}${data.length > 0 ? ` (${data})` : ""}`
}

export function generateDiagnosticsSummary(input: {
  environment: DiagnosticsEnvironment
  events: readonly DiagnosticEvent[]
  persistence: DiagnosticsBundlePersistence
  retention: DiagnosticRetentionPolicy
  manifestCreatedAt: string
}): string {
  const { environment, events, persistence, retention } = input
  const levels = countByLevel(events)
  const scopes = countByScope(events)
  const errors = events
    .filter((event) => event.level === "error")
    .slice(-10)
    .reverse()
  const lines: string[] = []
  lines.push("# Tuckmark 诊断包")
  lines.push("")
  lines.push(`- 生成时间：${input.manifestCreatedAt}`)
  lines.push(
    `- 应用版本 / 构建：${environment.appVersion || "未知"} / ${environment.buildRef || "未知"}`
  )
  lines.push(`- 运行面 / 模式：${environment.surface} / ${environment.mode}`)
  lines.push(`- 路由：${environment.route}`)
  lines.push(`- 语言：${environment.language ?? "未知"}；时区：${environment.timezone ?? "未知"}`)
  lines.push("")
  lines.push("## 事件统计")
  lines.push("")
  lines.push(`- 事件总数：${events.length}`)
  lines.push(`- 级别：${DIAGNOSTIC_LEVELS.map((level) => `${level} ${levels[level]}`).join(" / ")}`)
  lines.push(`- 范围：${DIAGNOSTIC_SCOPES.map((scope) => `${scope} ${scopes[scope]}`).join(" / ")}`)
  lines.push(
    `- 日志持久化：${persistence.mode}${persistence.reason ? `（原因：${persistence.reason}）` : ""}`
  )
  lines.push(
    `- 保留策略：最多 ${retention.maxEvents} 条 / ${Math.round(retention.maxAgeMs / 86_400_000)} 天 / 约 ${Math.round(retention.maxBytes / (1024 * 1024))} MB`
  )
  lines.push("")
  lines.push("## 最近错误")
  lines.push("")
  if (errors.length === 0) {
    lines.push("记录中没有 error 级别事件。")
  } else {
    lines.push("| 时间 | 范围 | 代码与元数据 | 信息 |")
    lines.push("| --- | --- | --- | --- |")
    for (const event of errors) {
      lines.push(
        `| ${event.timestamp} | ${event.scope} | ${escapeMarkdownCell(describeEvent(event))} | ${escapeMarkdownCell(event.message ?? "")} |`
      )
    }
  }
  lines.push("")
  lines.push("## 隐私")
  lines.push("")
  lines.push(
    "本诊断包只包含元数据事件：范围、稳定代码、方法/路径、状态码、耗时、错误分类与显式允许的字段。不包含 API key、授权头、Cookie、提示词、模型回复、模板/库存/订单内容或绝对文件路径。日志保存在本机浏览器，本包由用户手动导出，不会自动上传。"
  )
  lines.push("")
  return lines.join("\n")
}

export function buildDiagnosticsBundle(input: {
  events: readonly DiagnosticEvent[]
  environment: DiagnosticsEnvironment
  persistence: DiagnosticsBundlePersistence
  retention?: DiagnosticRetentionPolicy
  now?: () => number
}): DiagnosticsBundle {
  const now = input.now ?? (() => Date.now())
  const exportedAt = new Date(now())
  const retention = input.retention ?? DIAGNOSTIC_RETENTION
  const events = input.events
    .map(sanitizeDiagnosticEvent)
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
  const manifestCreatedAt = exportedAt.toISOString()
  const summary = generateDiagnosticsSummary({
    environment: input.environment,
    events,
    persistence: input.persistence,
    retention,
    manifestCreatedAt,
  })
  const eventsJsonl =
    events.length === 0 ? "" : `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
  const environmentBytes = strToU8(`${JSON.stringify(input.environment, null, 2)}\n`)
  const eventBytes = strToU8(eventsJsonl)
  const summaryBytes = strToU8(summary)
  const manifest: DiagnosticsBundleManifest = {
    schema: DIAGNOSTICS_BUNDLE_SCHEMA,
    createdAt: manifestCreatedAt,
    appVersion: input.environment.appVersion,
    buildRef: input.environment.buildRef,
    surface: input.environment.surface,
    mode: input.environment.mode,
    route: input.environment.route,
    eventCount: events.length,
    levelCounts: countByLevel(events),
    scopeCounts: countByScope(events),
    oldestEventAt: events[0]?.timestamp ?? null,
    newestEventAt: events[events.length - 1]?.timestamp ?? null,
    retention,
    persistence: input.persistence,
    files: [
      { path: DIAGNOSTICS_ENVIRONMENT_FILE, bytes: environmentBytes.byteLength },
      { path: DIAGNOSTICS_EVENTS_FILE, bytes: eventBytes.byteLength },
      { path: DIAGNOSTICS_SUMMARY_FILE, bytes: summaryBytes.byteLength },
    ],
  }
  const finalFiles: Record<string, Uint8Array> = {
    [DIAGNOSTICS_MANIFEST_FILE]: strToU8(`${JSON.stringify(manifest, null, 2)}\n`),
    [DIAGNOSTICS_ENVIRONMENT_FILE]: environmentBytes,
    [DIAGNOSTICS_EVENTS_FILE]: eventBytes,
    [DIAGNOSTICS_SUMMARY_FILE]: summaryBytes,
  }
  const zip = zipSync(finalFiles, { level: 6 })
  return {
    manifest,
    environment: input.environment,
    events,
    summary,
    files: finalFiles,
    zip,
    fileName: createDiagnosticsBundleFileName(exportedAt),
  }
}

/** Trigger a browser download for the bundle. Never used automatically. */
export function downloadDiagnosticsBundle(bundle: DiagnosticsBundle): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return false
  }
  const bytes = new Uint8Array(bundle.zip.byteLength)
  bytes.set(bundle.zip)
  const blob = new Blob([bytes.buffer], { type: "application/zip" })
  const url = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = bundle.fileName
    anchor.rel = "noopener"
    anchor.style.display = "none"
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  return true
}
