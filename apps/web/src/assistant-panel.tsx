import type {
  AssistantApproval,
  AssistantConversationMeta,
  AssistantError,
  AssistantMessage,
  AssistantMessagePart,
  AssistantSnapshot,
  AssistantToolCallPart,
  AssistantToolResultPart,
} from "@tuckmark/assistant"
import {
  AlertCircle,
  Bot,
  Info,
  MessageSquare,
  Plus,
  RefreshCcw,
  Rows3,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wrench,
} from "lucide-react"
import React from "react"

import { AssistantApprovalCard } from "./assistant-approval-card.js"
import type { AssistantBatchApplyPayload, AssistantBatchTemplate } from "./assistant-batch.js"
import { AssistantBatchPanel } from "./assistant-batch-panel.js"
import {
  type AssistantClient,
  type AssistantClientErrorCode,
  type AssistantStatus,
  createAssistantClient,
  isAssistantClientError,
  pollAssistantSnapshot,
} from "./assistant-client.js"
import { AssistantContextChip, type AssistantRouteContext } from "./assistant-context-chip.js"
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { ConfirmDialog } from "./components/ui/dialog.js"
import { SegmentedTabs } from "./components/ui/segmented-tabs.js"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select.js"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "./components/ui/sheet.js"
import { Textarea } from "./components/ui/textarea.js"
import { cn } from "./lib/utils.js"
import { MarkdownContent } from "./markdown-content.js"
import type { AppContext } from "./types.js"

const ACTIVE_CONVERSATION_KEY = "tuckmark.assistant.activeConversation"

const ERROR_LABELS: Record<string, string> = {
  "provider-unconfigured": "尚未配置 AI 服务",
  "provider-auth": "Provider 认证失败",
  "provider-rate-limit": "请求过于频繁",
  "provider-timeout": "请求超时",
  "provider-invalid-response": "Provider 返回格式不兼容",
  "tool-error": "工具执行失败",
  "approval-expired": "审批已过期",
  "revision-conflict": "模板已被修改",
  "budget-exceeded": "已达到单轮上限",
  interrupted: "生成已中断",
  "invalid-request": "请求无效",
  "conversation-not-found": "会话不存在",
  "storage-error": "本地存储失败",
  "storage-quota": "浏览器存储空间不足",
  "service-unavailable": "无法连接本地助手服务",
  "invalid-response": "本地服务响应无效",
  "assistant-unavailable": "内置助手不可用",
}

const PROVIDER_FIX_CODES: readonly AssistantClientErrorCode[] = [
  "provider-unconfigured",
  "provider-auth",
  "provider-invalid-response",
  "service-unavailable",
  "assistant-unavailable",
]

type AssistantNotice = {
  code: AssistantClientErrorCode
  message: string
  retryable: boolean
  /** Only a failed submission can be retried with its original request id. */
  action?: "submit"
}

function noticeFromError(error: unknown): AssistantNotice {
  if (isAssistantClientError(error)) {
    return { code: error.code, message: error.message, retryable: error.retryable }
  }
  return {
    code: "service-unavailable",
    message: error instanceof Error ? error.message : "发生了未知错误。",
    retryable: true,
  }
}

function noticeFromAssistantError(error: AssistantError): AssistantNotice {
  return { code: error.code, message: error.message, retryable: error.retryable }
}

function errorLabel(code: string): string {
  return ERROR_LABELS[code] ?? code
}

function createRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function readStoredConversationId(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_CONVERSATION_KEY)
  } catch {
    return null
  }
}

function storeConversationId(conversationId: string | null): void {
  try {
    if (conversationId) {
      window.localStorage.setItem(ACTIVE_CONVERSATION_KEY, conversationId)
    } else {
      window.localStorage.removeItem(ACTIVE_CONVERSATION_KEY)
    }
  } catch {
    // Storage can be unavailable in private or embedded contexts.
  }
}

function conversationLabel(conversation: AssistantConversationMeta): string {
  const title = conversation.title?.trim()
  return title && title.length > 0 ? title : "新对话"
}

function useIsMobilePanel(): boolean {
  const [mobile, setMobile] = React.useState(false)
  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return
    }
    const query = window.matchMedia("(max-width: 640px)")
    const update = () => setMobile(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  return mobile
}

function messageText(message: AssistantMessage): string {
  return message.parts
    .filter((part): part is Extract<AssistantMessagePart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return "参数无法显示。"
  }
}

function AssistantToolPart({ part }: { part: AssistantToolCallPart | AssistantToolResultPart }) {
  if (part.type === "tool-call") {
    return (
      <details className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs">
        <summary className="flex cursor-pointer items-center gap-2 text-muted-foreground">
          <Wrench className="size-3.5" />
          <span>
            调用工具 <code className="font-mono text-foreground">{part.name}</code>
          </span>
        </summary>
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
          {formatJson(part.arguments)}
        </pre>
      </details>
    )
  }
  return (
    <details className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs">
      <summary className="flex cursor-pointer items-center gap-2 text-muted-foreground">
        <Wrench className="size-3.5" />
        <span>
          {part.name} {part.isError ? "失败" : "完成"}
        </span>
      </summary>
      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
        {part.text}
      </pre>
    </details>
  )
}

function TypingDots({ label }: { label: string }) {
  return (
    <span className="flex items-center gap-1.5" role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="size-1.5 animate-bounce rounded-full bg-current motion-reduce:animate-none"
          style={{ animationDelay: `${index * 140}ms`, animationDuration: "1s" }}
        />
      ))}
    </span>
  )
}

function AssistantMessageBubble({
  message,
  pending,
}: {
  message: AssistantMessage
  pending?: boolean
}) {
  if (message.role === "user") {
    return (
      <div className="flex items-end justify-end gap-2">
        {pending ? (
          <span
            data-assistant-sending="true"
            className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground"
          >
            <span className="size-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
            发送中
          </span>
        ) : null}
        <div
          data-assistant-role="user"
          className="max-w-[88%] rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-sm leading-6 whitespace-pre-wrap text-primary-foreground"
        >
          {messageText(message)}
        </div>
      </div>
    )
  }

  if (message.role === "tool") {
    return (
      <div className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs text-muted-foreground">
        <details>
          <summary className="cursor-pointer">工具结果</summary>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px]">
            {messageText(message)}
          </pre>
        </details>
      </div>
    )
  }

  return (
    <div className="grid max-w-[95%] gap-2">
      <div className="rounded-2xl rounded-bl-sm border border-border/70 bg-card px-4 py-3">
        <div className="grid gap-2">
          {message.parts.map((part) =>
            part.type === "text" ? (
              part.text.trim() ? (
                <MarkdownContent
                  key={`${message.id}-text-${part.text}`}
                  value={part.text}
                  emptyText=""
                />
              ) : null
            ) : (
              <AssistantToolPart
                key={`${message.id}-tool-${part.type === "tool-call" ? part.id : part.toolCallId}`}
                part={part}
              />
            )
          )}
        </div>
        {message.status === "streaming" ? (
          <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <TypingDots label="助手正在生成" />
            <span>{message.parts.length === 0 ? "思考中…" : "生成中…"}</span>
          </p>
        ) : null}
        {message.status === "aborted" ? (
          <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <Square className="size-3" />
            <span>已中断，未生成完整回复。</span>
          </p>
        ) : null}
      </div>
      {message.error ? (
        <p className="text-xs text-destructive">
          {errorLabel(message.error.code)}：{message.error.message}
        </p>
      ) : null}
    </div>
  )
}

function AssistantNoticeBanner({
  notice,
  onRetry,
  onOpenSystem,
  onFillComposer,
}: {
  notice: AssistantNotice
  onRetry?: () => void
  onOpenSystem?: () => void
  onFillComposer?: () => void
}) {
  const needsProviderFix = PROVIDER_FIX_CODES.includes(notice.code)
  return (
    <Alert variant="destructive">
      <AlertCircle className="mt-0.5 size-4" />
      <AlertTitle>{errorLabel(notice.code)}</AlertTitle>
      <AlertDescription className="grid gap-2">
        <span>{notice.message}</span>
        <span className="flex flex-wrap gap-2">
          {needsProviderFix && onOpenSystem ? (
            <Button type="button" size="sm" variant="outline" onClick={onOpenSystem}>
              前往 /system 配置
            </Button>
          ) : null}
          {notice.retryable && onRetry ? (
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              <RefreshCcw className="size-3.5" />
              重试
            </Button>
          ) : null}
          {onFillComposer ? (
            <Button type="button" size="sm" variant="ghost" onClick={onFillComposer}>
              填入输入框
            </Button>
          ) : null}
        </span>
      </AlertDescription>
    </Alert>
  )
}

type AssistantPanelBodyProps = {
  routeContext: AssistantRouteContext
  client: AssistantClient | null
  onOpenSystem?: () => void
  batchTemplates?: readonly AssistantBatchTemplate[]
  onApplyBatchRows?: (payload: AssistantBatchApplyPayload) => void
  apiBasePath: string
}

function AssistantUnavailableState() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <SheetTitle className="sr-only">Tuckmark 助手</SheetTitle>
      <div className="flex size-12 items-center justify-center rounded-full bg-secondary">
        <Bot className="size-6 text-secondary-foreground" />
      </div>
      <h2 className="text-lg font-semibold">AI 当前不可用</h2>
      <p className="max-w-sm text-sm leading-6 text-muted-foreground">
        浏览器本地助手没有初始化成功。请确认浏览器允许 IndexedDB，并在 /system 检查 provider 配置。
      </p>
      <p className="max-w-sm text-xs leading-5 text-muted-foreground">
        现有 Agent 包与 CLI 路径不受影响，可继续使用。
      </p>
    </div>
  )
}

function AssistantPanelBody({
  routeContext,
  client,
  onOpenSystem,
  batchTemplates = [],
  onApplyBatchRows,
  apiBasePath,
}: AssistantPanelBodyProps) {
  const [status, setStatus] = React.useState<AssistantStatus | null>(null)
  const [statusError, setStatusError] = React.useState<AssistantNotice | null>(null)
  const [statusLoading, setStatusLoading] = React.useState(true)
  const [conversations, setConversations] = React.useState<AssistantConversationMeta[]>([])
  const [conversationsError, setConversationsError] = React.useState<AssistantNotice | null>(null)
  const [activeId, setActiveId] = React.useState<string | null>(null)
  const [snapshot, setSnapshot] = React.useState<AssistantSnapshot | null>(null)
  const [snapshotError, setSnapshotError] = React.useState<AssistantNotice | null>(null)
  const [composer, setComposer] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [awaitingTurn, setAwaitingTurn] = React.useState(false)
  const [stopping, setStopping] = React.useState(false)
  const [approvalBusyId, setApprovalBusyId] = React.useState<string | null>(null)
  const [actionError, setActionError] = React.useState<AssistantNotice | null>(null)
  const [lastSubmission, setLastSubmission] = React.useState<{
    requestId: string
    content: string
  } | null>(null)
  const [refreshNonce, setRefreshNonce] = React.useState(0)
  const [creatingConversation, setCreatingConversation] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<AssistantConversationMeta | null>(null)
  const [mode, setMode] = React.useState<"chat" | "batch">("chat")
  const routeContextRef = React.useRef(routeContext)
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  routeContextRef.current = routeContext

  const activeConversation =
    conversations.find((conversation) => conversation.id === activeId) ?? null
  const isRunning = snapshot?.status === "running"
  const fatalNotice =
    actionError && PROVIDER_FIX_CODES.includes(actionError.code) ? actionError : null
  const providerBlocked = Boolean(
    !status?.configured || statusError !== null || fatalNotice !== null
  )
  const canType = client !== null && !providerBlocked
  const canSend = Boolean(
    client &&
      activeId &&
      canType &&
      !submitting &&
      !awaitingTurn &&
      !isRunning &&
      composer.trim().length > 0
  )

  const refresh = React.useCallback(() => {
    setRefreshNonce((current) => current + 1)
  }, [])

  const reloadStatus = React.useCallback(async () => {
    if (!client) {
      return
    }
    setStatusLoading(true)
    setStatusError(null)
    try {
      setStatus(await client.getStatus())
      setActionError(null)
    } catch (error) {
      setStatusError(noticeFromError(error))
    } finally {
      setStatusLoading(false)
    }
  }, [client])

  const reloadConversations = React.useCallback(async () => {
    if (!client) {
      return
    }
    setConversationsError(null)
    try {
      setConversations(await client.listConversations())
    } catch (error) {
      setConversationsError(noticeFromError(error))
    }
  }, [client])

  React.useEffect(() => {
    if (!client) {
      return
    }
    let cancelled = false
    const load = async () => {
      setStatusLoading(true)
      const [statusResult, listResult] = await Promise.allSettled([
        client.getStatus(),
        client.listConversations(),
      ])
      if (cancelled) {
        return
      }
      setStatusLoading(false)
      if (statusResult.status === "fulfilled") {
        setStatus(statusResult.value)
        setStatusError(null)
      } else {
        setStatus(null)
        setStatusError(noticeFromError(statusResult.reason))
      }

      if (listResult.status === "rejected") {
        setConversationsError(noticeFromError(listResult.reason))
        return
      }

      let nextConversations = listResult.value
      if (nextConversations.length === 0) {
        setCreatingConversation(true)
        try {
          const created = await client.createConversation({
            context: {
              route: routeContextRef.current.route,
              templateId: routeContextRef.current.templateId,
              includeDraft: false,
            },
          })
          if (cancelled) {
            return
          }
          nextConversations = [created]
        } catch (error) {
          if (!cancelled) {
            setConversationsError(noticeFromError(error))
          }
        } finally {
          if (!cancelled) {
            setCreatingConversation(false)
          }
        }
      }

      if (cancelled) {
        return
      }
      setConversations(nextConversations)
      // A scripted scene pins the conversation it means to show; otherwise the
      // last-used conversation from localStorage wins.
      const preferred = client.getPreferredConversationId?.() ?? null
      const stored = preferred ?? readStoredConversationId()
      const nextActive =
        nextConversations.find((conversation) => conversation.id === stored) ??
        nextConversations[0] ??
        null
      setActiveId(nextActive?.id ?? null)
      storeConversationId(nextActive?.id ?? null)
      const initialComposer = client.getInitialComposer?.() ?? null
      if (initialComposer !== null) {
        setComposer(initialComposer)
      }
      const initialMode = client.getInitialMode?.() ?? null
      if (initialMode !== null) {
        setMode(initialMode)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [client])

  React.useEffect(() => {
    if (!client || !activeId) {
      setSnapshot(null)
      setSnapshotError(null)
      return
    }
    void refreshNonce
    if (client.subscribeSnapshot) {
      return client.subscribeSnapshot(
        activeId,
        (next) => {
          setSnapshot(next)
          setSnapshotError(null)
          setAwaitingTurn(false)
        },
        (error) => setSnapshotError(noticeFromError(error))
      )
    }
    return pollAssistantSnapshot({
      client,
      conversationId: activeId,
      onSnapshot: (next) => {
        setSnapshot(next)
        setSnapshotError(null)
        setAwaitingTurn(false)
      },
      onError: (error) => setSnapshotError(noticeFromError(error)),
    })
  }, [client, activeId, refreshNonce])

  React.useEffect(() => {
    const element = scrollRef.current
    if (element) {
      element.scrollTop = element.scrollHeight
    }
    void snapshot?.sequence
    void snapshot?.messages.length
  }, [snapshot])

  const submit = React.useCallback(
    async (content: string, requestId?: string) => {
      const trimmed = content.trim()
      if (!client || !activeId || !trimmed || !status?.configured) {
        return
      }
      const nextRequestId = requestId ?? createRequestId()
      setSubmitting(true)
      setActionError(null)
      setLastSubmission({ requestId: nextRequestId, content: trimmed })
      // Clear the composer immediately so the sent text leaves the input even
      // when the provider call fails; the failed turn keeps its own banner and
      // a retry path so nothing is lost.
      setComposer("")
      try {
        await client.submitMessage(activeId, { requestId: nextRequestId, content: trimmed })
        setAwaitingTurn(true)
        refresh()
      } catch (error) {
        setActionError({ ...noticeFromError(error), action: "submit" })
      } finally {
        setSubmitting(false)
      }
    },
    [activeId, client, refresh, status?.configured]
  )

  const stop = React.useCallback(async () => {
    if (!client || !activeId) {
      return
    }
    setStopping(true)
    setActionError(null)
    try {
      await client.stop(activeId)
      refresh()
    } catch (error) {
      setActionError(noticeFromError(error))
      refresh()
    } finally {
      setStopping(false)
    }
  }, [activeId, client, refresh])

  const decideApproval = React.useCallback(
    async (approval: AssistantApproval, decision: "confirm" | "cancel") => {
      if (!client || !activeId) {
        return
      }
      setApprovalBusyId(approval.id)
      setActionError(null)
      try {
        await client.confirmApproval(activeId, approval.id, decision)
        refresh()
      } catch (error) {
        setActionError(noticeFromError(error))
        // A failed confirmation still settles the approval server-side (for
        // example a 409 revision conflict), so pull the terminal state.
        refresh()
      } finally {
        setApprovalBusyId(null)
      }
    },
    [activeId, client, refresh]
  )

  const createConversation = React.useCallback(async () => {
    if (!client) {
      return
    }
    setCreatingConversation(true)
    setActionError(null)
    try {
      const created = await client.createConversation({
        context: {
          route: routeContextRef.current.route,
          templateId: routeContextRef.current.templateId,
          includeDraft: false,
        },
      })
      setConversations((current) => [created, ...current])
      setActiveId(created.id)
      storeConversationId(created.id)
      setSnapshot(null)
      setLastSubmission(null)
      setComposer("")
    } catch (error) {
      setActionError(noticeFromError(error))
    } finally {
      setCreatingConversation(false)
    }
  }, [client])

  const selectConversation = React.useCallback((conversationId: string) => {
    setActiveId(conversationId)
    storeConversationId(conversationId)
    setSnapshot(null)
    setSnapshotError(null)
    setActionError(null)
    setLastSubmission(null)
    setComposer("")
  }, [])

  const confirmDelete = React.useCallback(async () => {
    if (!client || !deleteTarget) {
      return
    }
    const target = deleteTarget
    setDeleteTarget(null)
    setActionError(null)
    try {
      await client.deleteConversation(target.id)
      const remaining = conversations.filter((conversation) => conversation.id !== target.id)
      setConversations(remaining)
      if (activeId === target.id) {
        const nextActive = remaining[0] ?? null
        setActiveId(nextActive?.id ?? null)
        storeConversationId(nextActive?.id ?? null)
        setSnapshot(null)
        setLastSubmission(null)
      }
    } catch (error) {
      setActionError(noticeFromError(error))
    }
  }, [activeId, client, conversations, deleteTarget])

  const retryLastSubmission = React.useCallback(() => {
    if (!lastSubmission) {
      return
    }
    void submit(lastSubmission.content, lastSubmission.requestId)
  }, [lastSubmission, submit])

  const failedTurn = [...(snapshot?.turns ?? [])].reverse().find((turn) => turn.error)
  const failedTurnUserMessage =
    failedTurn && snapshot
      ? snapshot.messages.find((message) => message.id === failedTurn.userMessageId)
      : undefined
  const failedTurnText = failedTurnUserMessage ? messageText(failedTurnUserMessage) : null
  const fillFailedTurn = React.useCallback(() => {
    if (failedTurnText) {
      setComposer(failedTurnText)
    }
  }, [failedTurnText])

  if (!client) {
    return <AssistantUnavailableState />
  }

  const statusBadge = statusError
    ? { label: "服务不可用", variant: "destructive" as const }
    : status === null
      ? { label: statusLoading ? "连接中" : "未连接", variant: "outline" as const }
      : !status.configured
        ? { label: "未配置", variant: "outline" as const }
        : isRunning
          ? { label: "生成中", variant: "default" as const }
          : { label: "已就绪", variant: "secondary" as const }

  return (
    <div className="tm-assistant flex h-full min-h-0 flex-col">
      <SheetHeader className="shrink-0 gap-3 border-b border-border/70 px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pr-14">
          <div className="grid gap-1">
            <SheetTitle className="flex items-center gap-2 text-base">
              <Sparkles className="size-4 text-primary" />
              Tuckmark 助手
            </SheetTitle>
            <p className="text-xs text-muted-foreground">
              {status?.configured
                ? `${status.model ?? "未命名模型"} · ${status.providerHost ?? "本地 provider"}`
                : "在 /system 配置 OpenAI-compatible provider 后启用。"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="新建对话"
              disabled={creatingConversation}
              onClick={() => void createConversation()}
            >
              <Plus className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="删除当前对话"
              disabled={!activeConversation}
              onClick={() => setDeleteTarget(activeConversation)}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
        {conversations.length > 0 ? (
          <Select value={activeId ?? undefined} onValueChange={selectConversation}>
            <SelectTrigger aria-label="选择对话">
              <SelectValue placeholder="选择对话" />
            </SelectTrigger>
            <SelectContent>
              {conversations.map((conversation) => (
                <SelectItem key={conversation.id} value={conversation.id}>
                  {conversationLabel(conversation)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <p className="text-xs text-muted-foreground">
            {creatingConversation ? "正在创建对话…" : "暂无对话。"}
          </p>
        )}
      </SheetHeader>

      <div className="shrink-0 border-b border-border/70 px-4 py-2">
        <SegmentedTabs
          ariaLabel="助手模式"
          value={mode}
          onValueChange={(value) => setMode(value === "batch" ? "batch" : "chat")}
          mode="icon-text"
          size="sm"
          items={[
            { value: "chat", name: "对话", icon: MessageSquare },
            { value: "batch", name: "批量", icon: Rows3 },
          ]}
        />
      </div>

      {mode === "batch" ? (
        <AssistantBatchPanel
          templates={batchTemplates}
          defaultTemplateId={routeContext.templateId}
          onApply={onApplyBatchRows}
        />
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" ref={scrollRef}>
            <div
              className="grid gap-4"
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
            >
              {statusError ? (
                <AssistantNoticeBanner
                  notice={statusError}
                  onRetry={() => void reloadStatus()}
                  onOpenSystem={onOpenSystem}
                />
              ) : null}
              {conversationsError ? (
                <AssistantNoticeBanner
                  notice={conversationsError}
                  onRetry={() => void reloadConversations()}
                  onOpenSystem={onOpenSystem}
                />
              ) : null}
              {snapshotError ? (
                <AssistantNoticeBanner
                  notice={snapshotError}
                  onRetry={refresh}
                  onOpenSystem={onOpenSystem}
                />
              ) : null}
              {actionError ? (
                <AssistantNoticeBanner
                  notice={actionError}
                  onRetry={
                    actionError.action === "submit" && lastSubmission
                      ? retryLastSubmission
                      : undefined
                  }
                  onOpenSystem={onOpenSystem}
                />
              ) : null}

              {snapshot && snapshot.messages.length === 0 && !isRunning ? (
                <div className="grid gap-2 rounded-xl border border-dashed border-border/80 px-4 py-6 text-center">
                  <p className="text-sm font-medium">描述你要做的标签</p>
                  <p className="text-xs leading-5 text-muted-foreground">
                    也可以询问模板字段、库存位置或打印状态。助手只读取当前路由需要的最小信息。
                  </p>
                </div>
              ) : null}

              {(() => {
                const messages = snapshot?.messages ?? []
                const lastIndex = messages.length - 1
                const last = messages[lastIndex]
                // While the provider has not produced any assistant output the
                // newest user message is the one still in flight.
                const sendingId =
                  (submitting || awaitingTurn) && last?.role === "user" ? last.id : null
                return messages.map((message, index) => (
                  <AssistantMessageBubble
                    key={message.id}
                    message={message}
                    pending={message.id === sendingId && index === lastIndex}
                  />
                ))
              })()}

              {snapshot?.approvals.map((approval) => (
                <AssistantApprovalCard
                  key={approval.id}
                  approval={approval}
                  busy={approvalBusyId === approval.id}
                  onConfirm={(entry) => void decideApproval(entry, "confirm")}
                  onCancel={(entry) => void decideApproval(entry, "cancel")}
                  apiBasePath={apiBasePath}
                />
              ))}

              {failedTurn?.error ? (
                <AssistantNoticeBanner
                  notice={noticeFromAssistantError(failedTurn.error)}
                  onRetry={
                    failedTurnText && lastSubmission?.content === failedTurnText
                      ? retryLastSubmission
                      : undefined
                  }
                  onFillComposer={
                    failedTurnText && lastSubmission?.content !== failedTurnText
                      ? fillFailedTurn
                      : undefined
                  }
                  onOpenSystem={onOpenSystem}
                />
              ) : null}

              {awaitingTurn ? (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <TypingDots label="等待助手开始" />
                  <span>已提交，等待助手开始…</span>
                </p>
              ) : null}
            </div>
          </div>

          <div className="shrink-0 border-t border-border/70 px-4 py-3">
            <AssistantContextChip
              context={routeContext}
              message={composer}
              conversationRoute={activeConversation?.context.route ?? null}
              onNewConversation={() => void createConversation()}
            />
            {!status?.configured && !statusError ? (
              <Alert className="mt-3">
                <Info className="mt-0.5 size-4" />
                <AlertTitle>尚未配置 AI 服务</AlertTitle>
                <AlertDescription className="grid gap-2">
                  <span>保存 baseUrl、model 与 apiKey 后即可使用；历史会话仍可阅读。</span>
                  {onOpenSystem ? (
                    <Button type="button" size="sm" variant="outline" onClick={onOpenSystem}>
                      前往 /system 配置
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}
            <div className="mt-3 overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm transition-shadow focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/30">
              <Textarea
                aria-label="助手消息"
                className="min-h-20 resize-none rounded-none border-0 bg-transparent px-3 py-2.5 shadow-none focus-visible:ring-0"
                placeholder={
                  canType
                    ? "描述标签用途、尺寸与字段，或询问模板、库存和打印状态…"
                    : "配置本地 AI 服务后可输入消息。"
                }
                value={composer}
                disabled={!canType}
                onChange={(event) => setComposer(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault()
                    if (canSend) {
                      void submit(composer)
                    }
                  }
                }}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-2 py-1.5">
                <span className="px-1 text-[10px] leading-4 text-muted-foreground">
                  Cmd/Ctrl+Enter 发送 · 不会自动保存
                </span>
                {isRunning ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={stopping}
                    onClick={() => void stop()}
                  >
                    <Square className="size-3.5" />
                    <span>{stopping ? "停止中…" : "停止"}</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canSend}
                    onClick={() => void submit(composer)}
                  >
                    <Send className="size-3.5" />
                    <span>{submitting ? "提交中…" : "发送"}</span>
                  </Button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除对话？"
        description="只删除这条助手会话，不会影响模板、库存、用量或审计。"
        confirmLabel="删除"
        confirmVariant="destructive"
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setDeleteTarget(null)
          }
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  )
}

export type AssistantPanelProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  context: AppContext
  routeContext: AssistantRouteContext
  /** Omit to resolve from `context`; pass `null` to force the unavailable surface. */
  client?: AssistantClient | null
  /** Template fields available to batch intake. */
  batchTemplates?: readonly AssistantBatchTemplate[]
  /** Hand parsed rows to the template workspace batch table. */
  onApplyBatchRows?: (payload: AssistantBatchApplyPayload) => void
  onOpenSystem?: () => void
}

export function AssistantPanel({
  open,
  onOpenChange,
  context,
  routeContext,
  client,
  batchTemplates,
  onApplyBatchRows,
  onOpenSystem,
}: AssistantPanelProps) {
  const defaultClient = React.useMemo(
    () => (client === undefined ? createAssistantClient(context) : null),
    [client, context]
  )
  const assistantClient = client === undefined ? defaultClient : client
  const isMobile = useIsMobilePanel()

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        id="assistant-panel"
        side={isMobile ? "bottom" : "right"}
        aria-describedby="assistant-panel-description"
        className="tm-assistant-sheet flex w-full flex-col gap-0 p-0 sm:max-w-[560px]"
      >
        <SheetDescription id="assistant-panel-description" className="sr-only">
          Tuckmark 内置助手会话、审批与上下文说明。
        </SheetDescription>
        <AssistantPanelBody
          routeContext={routeContext}
          client={assistantClient}
          onOpenSystem={onOpenSystem}
          batchTemplates={batchTemplates}
          onApplyBatchRows={onApplyBatchRows}
          apiBasePath={context.apiBasePath}
        />
      </SheetContent>
    </Sheet>
  )
}

export type WorkbenchAssistantProps = {
  context: AppContext
  routeContext: AssistantRouteContext
  client?: AssistantClient | null
  batchTemplates?: readonly AssistantBatchTemplate[]
  onApplyBatchRows?: (payload: AssistantBatchApplyPayload) => void
  onOpenSystem?: () => void
}

export function WorkbenchAssistant({
  context,
  routeContext,
  client,
  batchTemplates,
  onApplyBatchRows,
  onOpenSystem,
}: WorkbenchAssistantProps) {
  const [open, setOpen] = React.useState(false)

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
        return
      }
      if (event.key.toLowerCase() !== "j") {
        return
      }
      event.preventDefault()
      setOpen((current) => !current)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        className={cn("rounded-full px-3")}
        aria-label={open ? "关闭助手" : "打开助手"}
        aria-expanded={open}
        aria-controls="assistant-panel"
        aria-keyshortcuts="Meta+J Control+J"
        onClick={() => setOpen((current) => !current)}
      >
        <Sparkles className="size-4" />
        <span className="hidden sm:inline">助手</span>
      </Button>
      <AssistantPanel
        open={open}
        onOpenChange={setOpen}
        context={context}
        routeContext={routeContext}
        client={client}
        batchTemplates={batchTemplates}
        onApplyBatchRows={onApplyBatchRows}
        onOpenSystem={() => {
          setOpen(false)
          onOpenSystem?.()
        }}
      />
    </>
  )
}
