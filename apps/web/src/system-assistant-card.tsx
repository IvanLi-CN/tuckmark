import type {
  AssistantAuditEntry,
  AssistantAuditStatus,
  AssistantTaskSummary,
  AssistantTurnStatus,
  AssistantUsage,
} from "@tuckmark/assistant"
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  History,
  Info,
  ListChecks,
  RefreshCcw,
  Save,
  ScanSearch,
  Trash2,
} from "lucide-react"
import React from "react"

import {
  type AssistantClient,
  type AssistantConfigView,
  type AssistantConnectionTest,
  type AssistantConnectionTestCode,
  type AssistantStatus,
  createAssistantClient,
  isAssistantClientError,
} from "./assistant-client.js"
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card.js"
import { Combobox } from "./components/ui/combobox.js"
import { ConfirmDialog } from "./components/ui/dialog.js"
import { Input } from "./components/ui/input.js"
import { Label } from "./components/ui/label.js"
import type { AppContext } from "./types.js"

const TURN_LIMITS = "每轮最多 8 个模型步、12 次工具调用、5 分钟"
const MAX_TURN_TOKENS_LIMIT = 10_000_000

const CONNECTION_CODE_LABELS: Record<AssistantConnectionTestCode, string> = {
  ok: "连接成功",
  "provider-unconfigured": "缺少配置",
  "provider-auth": "API Key 被拒绝",
  "provider-unreachable": "地址不可达",
  "model-not-found": "模型不存在",
  "provider-rate-limit": "请求过于频繁",
  "provider-timeout": "请求超时",
  "provider-invalid-response": "响应格式不兼容",
  "invalid-request": "请求无效",
}

const TASK_STATUS_LABELS: Record<AssistantTurnStatus, string> = {
  queued: "排队中",
  running: "生成中",
  completed: "已完成",
  failed: "失败",
  aborted: "已中止",
}

const TASK_STATUS_VARIANTS: Record<
  AssistantTurnStatus,
  "default" | "secondary" | "outline" | "destructive"
> = {
  queued: "outline",
  running: "default",
  completed: "secondary",
  failed: "destructive",
  aborted: "outline",
}

const AUDIT_STATUS_LABELS: Record<AssistantAuditStatus, string> = {
  ok: "成功",
  error: "失败",
  approval_required: "等待审批",
}

const AUDIT_STATUS_VARIANTS: Record<
  AssistantAuditStatus,
  "default" | "secondary" | "outline" | "destructive"
> = {
  ok: "secondary",
  error: "destructive",
  approval_required: "default",
}

function formatTimestamp(value: number | string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return "未知时间"
  }
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}

function errorMessage(error: unknown, fallback: string): string {
  if (isAssistantClientError(error) || error instanceof Error) {
    return error.message
  }
  return fallback
}

type ConfigFormState = {
  baseUrl: string
  model: string
  apiKey: string
  maxTurnTokens: string
  supportsVision: boolean
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("zh-CN").format(value)
}

function formatCost(value: number): string {
  return value === 0 ? "0" : value.toFixed(4)
}

function validateConfig(form: ConfigFormState): string | null {
  const baseUrl = form.baseUrl.trim()
  if (!baseUrl) {
    return "请填写 baseUrl。"
  }
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    return "baseUrl 不是有效 URL。"
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "baseUrl 只支持 http 或 https。"
  }
  if (parsed.username || parsed.password) {
    return "baseUrl 不能包含凭据，请把密钥填在 apiKey。"
  }
  if (!form.model.trim()) {
    return "请填写模型名。"
  }
  const maxTurnTokens = form.maxTurnTokens.trim()
  if (maxTurnTokens.length > 0) {
    if (!/^\d+$/u.test(maxTurnTokens)) {
      return "单轮 token 上限必须是正整数。"
    }
    const parsed = Number(maxTurnTokens)
    if (parsed < 1 || parsed > MAX_TURN_TOKENS_LIMIT) {
      return `单轮 token 上限必须在 1 到 ${MAX_TURN_TOKENS_LIMIT} 之间。`
    }
  }
  return null
}

function UsageSummary({
  usage,
  maxTurnTokens,
}: {
  usage: AssistantUsage | null
  maxTurnTokens: number | null
}) {
  if (!usage) {
    return <p className="text-sm text-muted-foreground">用量暂不可用。</p>
  }
  const models = Object.entries(usage.models)
  return (
    <div className="grid gap-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="tm-list-item">
          <span>累计 token</span>
          <strong>{formatNumber(usage.totalTokens)}</strong>
        </div>
        <div className="tm-list-item">
          <span>模型调用</span>
          <strong>{formatNumber(usage.requests)}</strong>
        </div>
        <div className="tm-list-item">
          <span>输入 / 输出</span>
          <strong>
            {formatNumber(usage.input)} / {formatNumber(usage.output)}
          </strong>
        </div>
        <div className="tm-list-item">
          <span>费用（估算）</span>
          <strong>{formatCost(usage.cost)}</strong>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {TURN_LIMITS}
        {maxTurnTokens === null ? "" : `、${formatNumber(maxTurnTokens)} token`}
        ；超限会保留已生成内容。
      </p>
      {models.length > 0 ? (
        <div className="grid gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">按模型</span>
          {models.map(([model, bucket]) => (
            <div key={model} className="tm-list-item">
              <span className="break-all font-mono text-xs">{model}</span>
              <strong className="text-xs">{formatNumber(bucket.totalTokens)} tokens</strong>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

type SystemAssistantCardProps = {
  context: AppContext
  client?: AssistantClient | null
}

export function SystemAssistantCard({ context, client }: SystemAssistantCardProps) {
  const defaultClient = React.useMemo(
    () => (client === undefined ? createAssistantClient(context) : null),
    [client, context]
  )
  const assistantClient = client === undefined ? defaultClient : client
  const isDemo = context.mode === "demo"
  const isStatic = context.surface === "browser-static" && !isDemo

  const [status, setStatus] = React.useState<AssistantStatus | null>(null)
  const [config, setConfig] = React.useState<AssistantConfigView | null>(null)
  const [statusError, setStatusError] = React.useState<string | null>(null)
  const [usage, setUsage] = React.useState<AssistantUsage | null>(null)
  const [usageError, setUsageError] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [form, setForm] = React.useState<ConfigFormState>({
    baseUrl: "",
    model: "",
    apiKey: "",
    maxTurnTokens: "",
    supportsVision: false,
  })
  const [formError, setFormError] = React.useState<string | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [testing, setTesting] = React.useState(false)
  const [modelOptions, setModelOptions] = React.useState<string[]>([])
  const [modelsLoading, setModelsLoading] = React.useState(false)
  const [modelsError, setModelsError] = React.useState<string | null>(null)
  const [saveNotice, setSaveNotice] = React.useState<string | null>(null)
  const [testResult, setTestResult] = React.useState<AssistantConnectionTest | null>(null)
  const [tasks, setTasks] = React.useState<AssistantTaskSummary[]>([])
  const [tasksError, setTasksError] = React.useState<string | null>(null)
  const [audit, setAudit] = React.useState<AssistantAuditEntry[]>([])
  const [auditError, setAuditError] = React.useState<string | null>(null)
  const [activityLoading, setActivityLoading] = React.useState(false)
  const [clearOpen, setClearOpen] = React.useState(false)
  const [clearing, setClearing] = React.useState(false)
  const [clearNotice, setClearNotice] = React.useState<{ ok: boolean; message: string } | null>(
    null
  )
  /**
   * Answers belong to the configuration they were requested for. Clearing or
   * editing the provider while a request is in flight must drop its result
   * instead of showing a verdict for a provider the user already left.
   */
  const configEpochRef = React.useRef(0)
  /**
   * Bumped only by the provider fields. A model list and a connection verdict
   * describe the provider they were requested for, while the model name is a
   * value the user edits *while* reading those answers.
   */
  const providerEpochRef = React.useRef(0)

  /**
   * Edit one provider field and invalidate every answer requested for the
   * previous configuration, so a late connection test or model list cannot
   * report on values the user already changed.
   */
  const editForm = React.useCallback((patch: Partial<typeof form>) => {
    configEpochRef.current += 1
    if (patch.baseUrl !== undefined || patch.apiKey !== undefined) {
      providerEpochRef.current += 1
      // Answers already on screen describe the provider the user just left:
      // the option list would offer models this baseUrl never served, and a
      // settled verdict would vouch for a configuration never tested.
      setModelOptions([])
      setModelsError(null)
      setTestResult(null)
    }
    setForm((current) => ({ ...current, ...patch }))
  }, [])

  const loadStatus = React.useCallback(async () => {
    if (!assistantClient) {
      return
    }
    setLoading(true)
    setStatusError(null)
    try {
      const next = await assistantClient.getStatus()
      setStatus(next)
      setForm((current) => ({
        ...current,
        model: current.model || (next.model ?? ""),
      }))
    } catch (error) {
      setStatusError(
        isAssistantClientError(error)
          ? error.message
          : error instanceof Error
            ? error.message
            : "无法读取 AI 状态。"
      )
    } finally {
      setLoading(false)
    }
  }, [assistantClient])

  const loadConfig = React.useCallback(async () => {
    if (!assistantClient) {
      return
    }
    try {
      const next = await assistantClient.getConfig()
      setConfig(next)
      setForm((current) => ({
        baseUrl: current.baseUrl || (next.baseUrl ?? ""),
        model: current.model || (next.model ?? ""),
        apiKey: current.apiKey,
        maxTurnTokens:
          current.maxTurnTokens || (next.maxTurnTokens === null ? "" : String(next.maxTurnTokens)),
        supportsVision: current.supportsVision || next.supportsVision === true,
      }))
    } catch {
      // Status still carries the fields needed to show readiness.
    }
  }, [assistantClient])

  const loadUsage = React.useCallback(async () => {
    if (!assistantClient) {
      return
    }
    setUsageError(null)
    try {
      setUsage(await assistantClient.getUsage())
    } catch (error) {
      setUsageError(
        isAssistantClientError(error)
          ? error.message
          : error instanceof Error
            ? error.message
            : "无法读取 AI 用量。"
      )
    }
  }, [assistantClient])

  const loadActivity = React.useCallback(async () => {
    if (!assistantClient) {
      return
    }
    setActivityLoading(true)
    setTasksError(null)
    setAuditError(null)
    const [taskResult, auditResult] = await Promise.allSettled([
      assistantClient.getTasks(),
      assistantClient.getAudit(),
    ])
    if (taskResult.status === "fulfilled") {
      setTasks(taskResult.value)
    } else {
      setTasksError(errorMessage(taskResult.reason, "无法读取最近任务。"))
    }
    if (auditResult.status === "fulfilled") {
      setAudit(auditResult.value)
    } else {
      setAuditError(errorMessage(auditResult.reason, "无法读取审计记录。"))
    }
    setActivityLoading(false)
  }, [assistantClient])

  const clearHistory = React.useCallback(async () => {
    if (!assistantClient) {
      return
    }
    setClearing(true)
    setClearNotice(null)
    try {
      const result = await assistantClient.clearConversations()
      setClearNotice({
        ok: true,
        message: `已删除 ${result.deleted} 条对话历史；用量、审计与业务数据保留。`,
      })
      await Promise.all([loadUsage(), loadActivity()])
    } catch (error) {
      setClearNotice({ ok: false, message: errorMessage(error, "清空历史失败。") })
    } finally {
      setClearing(false)
    }
  }, [assistantClient, loadActivity, loadUsage])

  React.useEffect(() => {
    if (!assistantClient) {
      return
    }
    void loadStatus()
    void loadConfig()
    void loadUsage()
    void loadActivity()
  }, [assistantClient, loadActivity, loadConfig, loadStatus, loadUsage])

  const saveConfig = React.useCallback(async () => {
    if (!assistantClient) {
      return
    }
    const validationError = validateConfig(form)
    if (validationError) {
      setFormError(validationError)
      return
    }
    setFormError(null)
    setSaveNotice(null)
    setTestResult(null)
    setSaving(true)
    try {
      const next = await assistantClient.saveConfig({
        baseUrl: form.baseUrl.trim(),
        model: form.model.trim(),
        ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
        maxTurnTokens: form.maxTurnTokens.trim() ? Number(form.maxTurnTokens.trim()) : null,
        supportsVision: form.supportsVision,
      })
      setConfig(next)
      setStatus((current) => ({
        configured: next.configured,
        model: next.model,
        providerHost: next.providerHost,
        capabilities: current?.capabilities ?? null,
        available: current?.available,
      }))
      setStatusError(null)
      setForm((current) => ({
        baseUrl: next.baseUrl ?? current.baseUrl,
        model: next.model ?? current.model,
        apiKey: "",
        maxTurnTokens: next.maxTurnTokens === null ? "" : String(next.maxTurnTokens),
        supportsVision: next.supportsVision === true,
      }))
      setSaveNotice("已保存，无需重启即可使用。")
      void loadStatus()
    } catch (error) {
      setFormError(
        isAssistantClientError(error)
          ? error.message
          : error instanceof Error
            ? error.message
            : "保存配置失败。"
      )
    } finally {
      setSaving(false)
    }
  }, [assistantClient, form, loadStatus])

  const testConnection = React.useCallback(async () => {
    if (!assistantClient) {
      return
    }
    const validationError = validateConfig(form)
    if (validationError) {
      setFormError(validationError)
      return
    }
    setFormError(null)
    setSaveNotice(null)
    setTesting(true)
    setTestResult(null)
    const epoch = configEpochRef.current
    try {
      const result = await assistantClient.testConfig({
        baseUrl: form.baseUrl.trim(),
        model: form.model.trim(),
        ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
      })
      if (epoch === configEpochRef.current) setTestResult(result)
    } catch (error) {
      // The verdict belongs to baseUrl, model and key, so any edit to them
      // invalidates it.
      if (epoch === configEpochRef.current) {
        setTestResult({
          ok: false,
          code: "provider-unreachable",
          message: isAssistantClientError(error)
            ? error.message
            : error instanceof Error
              ? error.message
              : "连接测试失败。",
          hint: "检查 baseUrl、网络与 API Key 后重试。",
        })
      }
    } finally {
      // The pending flag belongs to this panel's request, not to the
      // configuration the answer describes: editing a field mid-test drops the
      // verdict but must still hand the button back.
      setTesting(false)
    }
  }, [assistantClient, form])

  const clearConfig = React.useCallback(async () => {
    if (!assistantClient?.clearConfig) return
    // Clearing invalidates every answer requested for the old configuration.
    configEpochRef.current += 1
    providerEpochRef.current += 1
    setClearing(true)
    setFormError(null)
    setSaveNotice(null)
    setTestResult(null)
    setModelOptions([])
    setModelsError(null)
    // The epoch bump makes an in-flight test drop its answer, so the pending
    // flag would otherwise stay set forever.
    setTesting(false)
    try {
      await assistantClient.clearConfig()
      setConfig(null)
      setStatus(null)
      setForm({ baseUrl: "", model: "", apiKey: "", maxTurnTokens: "", supportsVision: false })
      await loadStatus()
      setSaveNotice("provider 配置已清除。")
    } catch (error) {
      setFormError(
        isAssistantClientError(error)
          ? error.message
          : error instanceof Error
            ? error.message
            : "清除配置失败。"
      )
    } finally {
      setClearing(false)
    }
  }, [assistantClient, loadStatus])

  const loadModels = React.useCallback(async () => {
    if (!assistantClient?.listModels) return
    if (!form.baseUrl.trim()) {
      setModelsError("先填写 baseUrl。")
      return
    }
    setModelsLoading(true)
    setModelsError(null)
    // Only the provider fields can invalidate this answer; a model typed while
    // the list loads is the case the branch below deliberately keeps.
    const epoch = providerEpochRef.current
    try {
      const requestedBaseUrl = form.baseUrl.trim()
      const models = await assistantClient.listModels({
        baseUrl: requestedBaseUrl,
        model: form.model.trim(),
        ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
      })
      if (epoch !== providerEpochRef.current) {
        return
      }
      setModelOptions(models)
      // The answer belongs to the provider that was asked: if the user typed
      // a model meanwhile, keep it, and never treat these options as current
      // for a different baseUrl.
      setForm((current) =>
        current.baseUrl.trim() !== requestedBaseUrl || current.model.trim()
          ? current
          : models[0]
            ? { ...current, model: models[0] }
            : current
      )
    } catch (error) {
      // An error from a configuration the user already left must not reappear.
      if (epoch === providerEpochRef.current) {
        setModelsError(errorMessage(error, "无法读取上游模型列表。"))
      }
    } finally {
      // The spinner belongs to this panel, not to the request: always release it.
      setModelsLoading(false)
    }
  }, [assistantClient, form.apiKey, form.baseUrl, form.model])

  const statusBadge = statusError
    ? { label: "服务不可用", variant: "destructive" as const }
    : !status
      ? { label: loading ? "读取中" : "未知", variant: "outline" as const }
      : status.configured
        ? { label: "已配置", variant: "secondary" as const }
        : { label: "未配置", variant: "outline" as const }

  return (
    <Card className="tm-panel">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <CardTitle as="h2" className="flex items-center gap-2">
              <Bot className="size-5 text-primary" />
              AI 助手
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              配置 OpenAI-compatible provider，并查看本机累计用量。
            </p>
          </div>
          <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        {isStatic ? (
          <Alert>
            <Info className="mt-0.5 size-4" />
            <AlertTitle>浏览器本地 AI</AlertTitle>
            <AlertDescription>
              provider 配置与密钥只保存在当前浏览器的 IndexedDB 中，不会进入静态包或服务端。
              provider 必须允许浏览器 CORS；不支持时助手会明确报错。
            </AlertDescription>
          </Alert>
        ) : null}

        {isDemo ? (
          <Alert>
            <Info className="mt-0.5 size-4" />
            <AlertTitle>Demo 模式</AlertTitle>
            <AlertDescription>
              助手使用脚本化 Mock 回复，不读取真实配置、密钥或数据目录，也不会发起网络请求。
            </AlertDescription>
          </Alert>
        ) : null}

        {statusError ? (
          <Alert variant="destructive">
            <AlertCircle className="mt-0.5 size-4" />
            <AlertTitle>无法读取 AI 状态</AlertTitle>
            <AlertDescription className="grid gap-2">
              <span>{statusError}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void loadStatus()}>
                <RefreshCcw className="size-3.5" />
                重试
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {status ? (
          <div className="grid gap-2">
            <div className="tm-list-item">
              <span>模型</span>
              <strong className="break-all font-mono text-xs">{status.model ?? "未设置"}</strong>
            </div>
            <div className="tm-list-item">
              <span>Provider host</span>
              <strong className="break-all font-mono text-xs">
                {status.providerHost ?? "未设置"}
              </strong>
            </div>
            <div className="tm-list-item">
              <span>API Key</span>
              <strong>{config ? (config.apiKeyConfigured ? "已保存" : "未保存") : "未知"}</strong>
            </div>
            <div className="tm-list-item">
              <span>单轮 token 上限</span>
              <strong>
                {config?.maxTurnTokens === null || config === null
                  ? "未设置"
                  : formatNumber(config.maxTurnTokens)}
              </strong>
            </div>
            <div className="tm-list-item">
              <span>能力探测</span>
              <strong className="text-xs">
                {status.capabilities
                  ? [
                      status.capabilities.streaming ? "流式" : null,
                      status.capabilities.toolCalls ? "工具调用" : null,
                      status.capabilities.vision ? "视觉" : null,
                    ]
                      .filter(Boolean)
                      .join(" / ") || "未探测"
                  : "未探测"}
              </strong>
            </div>
          </div>
        ) : null}

        {!isDemo ? (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              void saveConfig()
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="assistant-base-url">baseUrl</Label>
              <Input
                id="assistant-base-url"
                value={form.baseUrl}
                placeholder="https://api.openai.com/v1"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  editForm({ baseUrl: value })
                  setFormError(null)
                  setSaveNotice(null)
                }}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="assistant-api-key">API Key</Label>
              <Input
                id="assistant-api-key"
                type="password"
                value={form.apiKey}
                placeholder={
                  config?.apiKeyConfigured || status?.configured ? "已保存，留空保持不变" : "sk-…"
                }
                autoComplete="new-password"
                onChange={(event) => {
                  const value = event.currentTarget.value
                  editForm({ apiKey: value })
                  setFormError(null)
                  setSaveNotice(null)
                }}
              />
              <p className="text-xs text-muted-foreground">
                密钥只写入当前浏览器的 IndexedDB，不会回显或进入静态包、导出、备份与审计。
                清除站点数据会移除它。
              </p>
            </div>
            <div className="grid gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="assistant-model">模型</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={modelsLoading || !assistantClient?.listModels}
                  onClick={() => void loadModels()}
                >
                  <RefreshCcw className="size-3.5" />
                  <span>{modelsLoading ? "读取中…" : "刷新模型"}</span>
                </Button>
              </div>
              <Combobox
                id="assistant-model"
                value={form.model}
                options={modelOptions.map((model) => ({ label: model, value: model }))}
                placeholder="选择或手动输入模型"
                autoComplete="off"
                spellCheck={false}
                emptyText="没有匹配的上游模型"
                expandLabel="展开模型选项"
                collapseLabel="收起模型选项"
                onValueChange={(value) => {
                  editForm({ model: value })
                  setFormError(null)
                  setSaveNotice(null)
                }}
                onValueCommit={(value) => {
                  editForm({ model: value })
                }}
              />
              {modelsError ? (
                <p role="alert" className="text-xs text-destructive">
                  {modelsError}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {modelOptions.length > 0
                    ? `已加载 ${modelOptions.length} 个上游模型，可输入筛选或手动填写。`
                    : "可从上游读取模型列表，也可手动输入模型名。"}
                </p>
              )}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="assistant-max-turn-tokens">单轮 token 上限（可选）</Label>
              <Input
                id="assistant-max-turn-tokens"
                inputMode="numeric"
                value={form.maxTurnTokens}
                placeholder="留空表示不限制"
                autoComplete="off"
                onChange={(event) => {
                  const value = event.currentTarget.value
                  setForm((current) => ({ ...current, maxTurnTokens: value }))
                  setFormError(null)
                  setSaveNotice(null)
                }}
              />
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.supportsVision}
                onChange={(event) => {
                  const checked = event.currentTarget.checked
                  setForm((current) => ({ ...current, supportsVision: checked }))
                  setFormError(null)
                  setSaveNotice(null)
                }}
              />
              <span>
                当前模型支持图片输入
                <span className="block text-xs text-muted-foreground">
                  仅在上游模型声明视觉能力时启用；未启用时图片附件会被拒绝。
                </span>
              </span>
            </label>
            {formError ? (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            ) : null}
            {saveNotice ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <CheckCircle2 className="size-4 text-primary" />
                {saveNotice}
              </p>
            ) : null}
            {testResult ? (
              <Alert variant={testResult.ok ? "default" : "destructive"}>
                {testResult.ok ? (
                  <CheckCircle2 className="mt-0.5 size-4" />
                ) : (
                  <AlertCircle className="mt-0.5 size-4" />
                )}
                <AlertTitle>{CONNECTION_CODE_LABELS[testResult.code]}</AlertTitle>
                <AlertDescription className="grid gap-1">
                  <span>{testResult.message}</span>
                  {testResult.hint ? (
                    <span className="text-xs text-muted-foreground">{testResult.hint}</span>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {/* One mutation at a time: a clear racing a save can persist the
                  key the user just erased. */}
              <Button type="submit" disabled={saving || clearing}>
                <Save className="size-4" />
                <span>{saving ? "保存中…" : "保存配置"}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={testing || clearing}
                onClick={() => void testConnection()}
              >
                <ScanSearch className="size-4" />
                <span>{testing ? "测试中…" : "测试连接"}</span>
              </Button>
              {assistantClient?.clearConfig ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={clearing || saving || testing}
                  onClick={() => void clearConfig()}
                >
                  <Trash2 className="size-4" />
                  <span>{clearing ? "清除中…" : "清除配置"}</span>
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}

        <div className="grid gap-2 border-t border-border/70 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium">累计用量</span>
            {assistantClient ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => void loadUsage()}>
                <RefreshCcw className="size-3.5" />
                刷新
              </Button>
            ) : null}
          </div>
          {usageError ? <p className="text-sm text-destructive">{usageError}</p> : null}
          <UsageSummary usage={usage} maxTurnTokens={config?.maxTurnTokens ?? null} />
        </div>

        {assistantClient ? (
          <>
            <div className="grid gap-2 border-t border-border/70 pt-4" data-assistant-tasks="true">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-sm font-medium">
                  <ListChecks className="size-4 text-primary" />
                  最近任务{tasks.length > 0 ? `（${tasks.length}）` : ""}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={activityLoading}
                  onClick={() => void loadActivity()}
                >
                  <RefreshCcw className="size-3.5" />
                  刷新
                </Button>
              </div>
              {tasksError ? <p className="text-sm text-destructive">{tasksError}</p> : null}
              {tasks.length === 0 ? (
                <p className="text-sm text-muted-foreground">暂无助手任务。</p>
              ) : (
                <ul className="grid gap-2">
                  {tasks.slice(0, 8).map((task) => (
                    <li
                      key={`${task.conversationId}-${task.turnId}`}
                      className="tm-list-item flex-wrap items-start gap-2"
                    >
                      <span className="grid min-w-0 gap-0.5">
                        <span className="truncate text-xs font-medium">
                          {task.conversationTitle?.trim() || task.conversationId}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {formatTimestamp(task.updatedAt)} · {task.modelSteps} 步 ·{" "}
                          {task.toolCalls} 次工具
                        </span>
                        {task.error ? (
                          <span className="text-xs text-destructive">{task.error.message}</span>
                        ) : null}
                      </span>
                      <Badge variant={TASK_STATUS_VARIANTS[task.status]}>
                        {TASK_STATUS_LABELS[task.status]}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="grid gap-2 border-t border-border/70 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-sm font-medium">
                  <History className="size-4 text-primary" />
                  审计记录{audit.length > 0 ? `（${audit.length}）` : ""}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={activityLoading}
                  onClick={() => void loadActivity()}
                >
                  <RefreshCcw className="size-3.5" />
                  刷新
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                只记录工具名、参数摘要、结果状态、业务修订号与时间；不含密钥与完整消息。
              </p>
              {auditError ? <p className="text-sm text-destructive">{auditError}</p> : null}
              {audit.length === 0 ? (
                <p className="text-sm text-muted-foreground">暂无审计记录。</p>
              ) : (
                <ul className="grid gap-2">
                  {audit.slice(0, 20).map((entry) => (
                    <li
                      key={entry.id}
                      className="grid gap-1 rounded-lg border border-border/70 p-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <code className="break-all font-mono text-xs">{entry.tool}</code>
                        <Badge variant={AUDIT_STATUS_VARIANTS[entry.status]}>
                          {AUDIT_STATUS_LABELS[entry.status]}
                        </Badge>
                      </div>
                      <p className="break-all text-xs text-muted-foreground">
                        {entry.argumentsSummary || "无参数摘要"}
                      </p>
                      <span className="text-[11px] text-muted-foreground">
                        {formatTimestamp(entry.at)}
                        {entry.revision === undefined ? "" : ` · 修订 ${entry.revision}`}
                        {entry.code ? ` · ${entry.code}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {audit.length > 20 ? (
                <p className="text-xs text-muted-foreground">
                  显示最近 20 条，共 {audit.length} 条。
                </p>
              ) : null}
            </div>

            <div className="grid gap-2 border-t border-border/70 pt-4">
              <span className="flex items-center gap-2 text-sm font-medium">
                <Trash2 className="size-4 text-destructive" />
                清空历史
              </span>
              <p className="text-xs text-muted-foreground">
                清空会删除全部助手会话目录与审批记录；累计用量、审计与业务数据保留。
              </p>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={clearing}
                  onClick={() => setClearOpen(true)}
                >
                  <Trash2 className="size-4" />
                  <span>{clearing ? "清空中…" : "清空全部历史"}</span>
                </Button>
              </div>
              {clearNotice ? (
                <p
                  role={clearNotice.ok ? "status" : "alert"}
                  className={
                    clearNotice.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"
                  }
                >
                  {clearNotice.message}
                </p>
              ) : null}
            </div>
          </>
        ) : null}
      </CardContent>
      <ConfirmDialog
        open={clearOpen}
        title="清空全部助手历史？"
        description="将删除所有助手会话目录与审批记录。累计用量、审计记录与业务数据不会删除。"
        confirmLabel="清空历史"
        confirmVariant="destructive"
        onOpenChange={setClearOpen}
        onConfirm={() => void clearHistory()}
      />
    </Card>
  )
}
