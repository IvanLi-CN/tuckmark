import {
  AlertCircle,
  CheckCircle2,
  Download,
  RefreshCcw,
  ScrollText,
  ShieldCheck,
  Trash2,
} from "lucide-react"
import React from "react"

import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card.js"
import { ConfirmDialog } from "./components/ui/dialog.js"
import {
  type DiagnosticEvent,
  type DiagnosticStatus,
  diagnostics,
  diagnosticsDataDirectory,
} from "./logging/index.js"

type DataDirectoryMode = "off" | "remote" | "file" | "degraded"

function describeDataDirectory(input: {
  mode: DataDirectoryMode
  reason: string | null
  unavailableReason: string | null
  available: boolean
}): { label: string; detail: string } {
  if (!input.available && input.mode !== "degraded") {
    return {
      label: "不可用",
      detail: input.unavailableReason ?? "当前环境无法写入数据目录日志。",
    }
  }
  switch (input.mode) {
    case "remote":
      return {
        label: "DEVD 数据目录（server-http）",
        detail: "日志批次由 DEVD 追加到数据目录 logs/ 下的每日文件中。",
      }
    case "file":
      return {
        label: "数据目录文件（browser-static）",
        detail: "日志通过已接入的数据目录句柄追加到 logs/ 下的每日文件中。",
      }
    case "degraded":
      return {
        label: "已降级为仅浏览器",
        detail: input.reason ?? "写入数据目录失败，诊断日志只保留在浏览器。",
      }
    case "off":
      return {
        label: "已关闭",
        detail: "默认关闭；开启后只把元数据日志追加到数据目录 logs/。",
      }
  }
}

type ExportNotice = { ok: boolean; message: string }

function formatEventTime(event: DiagnosticEvent | null): string {
  if (!event) {
    return "未记录"
  }
  const date = new Date(event.timestamp)
  if (Number.isNaN(date.getTime())) {
    return event.timestamp
  }
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date)
}

function describePersistence(status: DiagnosticStatus): { label: string; detail: string } {
  switch (status.persistence) {
    case "indexeddb":
      return { label: "IndexedDB", detail: "诊断事件按批次持久化到本机浏览器。" }
    case "degraded":
      return {
        label: "仅内存（已降级）",
        detail:
          status.persistenceReason === "quota"
            ? "浏览器存储配额不足，已停止持久化，只在当前页面保留最近事件。"
            : "IndexedDB 写入失败，已停止持久化，只在当前页面保留最近事件。",
      }
    case "memory-only":
      return {
        label: "仅内存",
        detail:
          status.persistenceReason === "unavailable"
            ? "当前浏览器环境不支持 IndexedDB，只在当前页面保留最近事件。"
            : "诊断持久化未启用，只在当前页面保留最近事件。",
      }
    case "disabled":
      return { label: "仅内存", detail: "诊断持久化未启用，只在当前页面保留最近事件。" }
  }
}

function describeRetention(status: DiagnosticStatus): string {
  const policy = status.retention
  const days = Math.round(policy.maxAgeMs / 86_400_000)
  const megabytes = Math.round(policy.maxBytes / (1024 * 1024))
  return `最多 ${policy.maxEvents} 条 / ${days} 天 / 约 ${megabytes} MB`
}

export function SystemDiagnosticsCard() {
  const status = React.useSyncExternalStore(
    diagnostics.subscribe,
    diagnostics.getStatus,
    diagnostics.getStatus
  )
  const dataDirectory = React.useSyncExternalStore(
    diagnosticsDataDirectory.subscribe,
    diagnosticsDataDirectory.status,
    diagnosticsDataDirectory.status
  )
  const [exporting, setExporting] = React.useState(false)
  const [clearing, setClearing] = React.useState(false)
  const [clearOpen, setClearOpen] = React.useState(false)
  const [dataDirectoryBusy, setDataDirectoryBusy] = React.useState(false)
  const [notice, setNotice] = React.useState<ExportNotice | null>(null)

  React.useEffect(() => {
    void diagnosticsDataDirectory.refreshAvailability()
  }, [])

  const handleDataDirectoryToggle = React.useCallback(async () => {
    setDataDirectoryBusy(true)
    setNotice(null)
    try {
      await diagnosticsDataDirectory.setEnabled(!diagnosticsDataDirectory.status().enabled)
    } finally {
      setDataDirectoryBusy(false)
    }
  }, [])

  const persistence = describePersistence(status)
  const dataDirectoryState = describeDataDirectory({
    mode: dataDirectory.mode,
    reason: dataDirectory.reason,
    unavailableReason: dataDirectory.unavailableReason,
    available: dataDirectory.available,
  })
  const dataDirectoryTarget = dataDirectory.target ?? "尚未写入"
  const persistedCount = status.persistedEventCount ?? 0
  const totalCount = Math.max(status.memoryEventCount, persistedCount)
  const hasError = status.lastError !== null

  const handleExport = React.useCallback(async () => {
    setExporting(true)
    setNotice(null)
    try {
      const result = await diagnostics.downloadBundle()
      setNotice(
        result.downloaded
          ? {
              ok: true,
              message: `已导出 ${result.fileName}（${result.eventCount} 条事件）。`,
            }
          : {
              ok: false,
              message: `已生成 ${result.fileName}，但当前环境无法触发下载。`,
            }
      )
    } catch {
      setNotice({ ok: false, message: "诊断包导出失败，请稍后重试。" })
    } finally {
      setExporting(false)
    }
  }, [])

  const handleClear = React.useCallback(async () => {
    setClearing(true)
    setNotice(null)
    try {
      await diagnostics.clear()
      setNotice({ ok: true, message: "已清除本机诊断日志。" })
    } catch {
      setNotice({ ok: false, message: "清除诊断日志失败，请稍后重试。" })
    } finally {
      setClearing(false)
    }
  }, [])

  return (
    <>
      <Card className="tm-panel">
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle as="h2">诊断日志</CardTitle>
            {hasError ? (
              <Badge variant="destructive">
                <AlertCircle className="size-3.5" />
                有错误记录
              </Badge>
            ) : (
              <Badge variant="secondary">
                <CheckCircle2 className="size-3.5" />
                运行正常
              </Badge>
            )}
          </div>
          <div className="text-sm text-muted-foreground">
            记录应用启动、路由、API、存储、打印、助手、数据目录与 PWA
            的元数据事件。默认只保存在本机浏览器，不会自动上传；可在下方选择同时写入数据目录 logs/。
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          {status.persistence === "indexeddb" ? (
            <Alert>
              <ShieldCheck className="mt-0.5 size-4" />
              <AlertTitle>浏览器诊断日志已启用</AlertTitle>
              <AlertDescription>
                只记录范围、稳定代码、方法/路径、状态码、耗时与脱敏后的错误分类；不包含 API
                key、提示词、模板、库存、订单内容或绝对文件路径。
              </AlertDescription>
            </Alert>
          ) : (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 size-4" />
              <AlertTitle>诊断日志仅保存在内存</AlertTitle>
              <AlertDescription>{persistence.detail}</AlertDescription>
            </Alert>
          )}

          <div className="grid gap-3 text-sm text-muted-foreground">
            <div className="tm-list-item">
              <span>持久化模式</span>
              <strong>{persistence.label}</strong>
            </div>
            <div className="tm-list-item">
              <span>事件数量</span>
              <strong>
                {totalCount} 条（内存 {status.memoryEventCount} / 持久化 {persistedCount}）
              </strong>
            </div>
            <div className="tm-list-item">
              <span>保留策略</span>
              <strong>{describeRetention(status)}</strong>
            </div>
            <div className="tm-list-item">
              <span>最近错误</span>
              <strong>
                {status.lastError
                  ? `${formatEventTime(status.lastError)} · ${status.lastError.scope} · ${status.lastError.code}`
                  : "无"}
              </strong>
            </div>
            <div className="tm-list-item">
              <span>数据目录日志</span>
              <button
                type="button"
                role="switch"
                aria-checked={dataDirectory.enabled}
                aria-label="数据目录诊断日志"
                disabled={dataDirectoryBusy || (!dataDirectory.available && !dataDirectory.enabled)}
                onClick={() => void handleDataDirectoryToggle()}
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  dataDirectory.enabled
                    ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-700"
                    : "border-border bg-muted text-muted-foreground"
                } disabled:cursor-not-allowed disabled:opacity-50`}
              >
                <span
                  aria-hidden="true"
                  className={`size-2 rounded-full ${
                    dataDirectory.enabled ? "bg-emerald-500" : "bg-muted-foreground/50"
                  }`}
                />
                {dataDirectory.enabled ? "已开启" : "已关闭"}
              </button>
            </div>
            <div className="tm-list-item">
              <span>数据目录模式</span>
              <strong>{dataDirectoryState.label}</strong>
            </div>
            <div className="tm-list-item">
              <span>日志文件</span>
              <strong>{dataDirectoryTarget}</strong>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            {dataDirectoryState.detail}
            {dataDirectory.enabled && dataDirectory.target
              ? ` 当前目标：${dataDirectory.target}（每日一个文件，5 MB 分段，保留 7 天）。`
              : ""}
            {" logs/ 不进入备份、导出包或 archive restore。"}
          </p>

          {status.lastError?.message ? (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 size-4" />
              <AlertTitle>最近一条错误</AlertTitle>
              <AlertDescription>{status.lastError.message}</AlertDescription>
            </Alert>
          ) : null}

          {notice ? (
            <Alert variant={notice.ok ? "default" : "destructive"}>
              {notice.ok ? (
                <CheckCircle2 className="mt-0.5 size-4" />
              ) : (
                <AlertCircle className="mt-0.5 size-4" />
              )}
              <AlertDescription>{notice.message}</AlertDescription>
            </Alert>
          ) : null}

          <div
            className="flex flex-wrap items-center gap-2"
            role="toolbar"
            aria-label="诊断日志操作"
          >
            <Button
              type="button"
              size="sm"
              disabled={exporting}
              onClick={() => void handleExport()}
            >
              {exporting ? (
                <RefreshCcw className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              <span>{exporting ? "正在导出" : "导出诊断包"}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={clearing}
              onClick={() => setClearOpen(true)}
            >
              <Trash2 className="size-4" />
              <span>清除诊断日志</span>
            </Button>
          </div>

          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <ScrollText className="mt-0.5 size-3.5 shrink-0" />
            <span>
              导出包包含 manifest.json、environment.json、events.jsonl 与 summary.md；DEVD
              可达时会附带 server-events.jsonl。清除只删除诊断事件，
              不会删除模板、草稿、库存或数据目录内容。
            </span>
          </p>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={clearOpen}
        title="清除本机诊断日志"
        description="只会删除保存在本机浏览器中的诊断事件，不会删除模板、库存、草稿或数据目录中的业务数据。"
        cancelLabel="取消"
        confirmLabel="清除诊断日志"
        confirmVariant="destructive"
        onOpenChange={setClearOpen}
        onConfirm={() => void handleClear()}
      />
    </>
  )
}
