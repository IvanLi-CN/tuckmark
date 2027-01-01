import type {
  AssistantApproval,
  AssistantApprovalItemVerdict,
  AssistantConversationMeta,
  AssistantError,
  AssistantFilePart,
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
  Maximize2,
  MessageSquare,
  PanelRight,
  Paperclip,
  Plus,
  RefreshCcw,
  Rows3,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-react"
import React from "react"

import { AssistantApprovalCard } from "./assistant-approval-card.js"
import type { AssistantBatchApplyPayload, AssistantBatchTemplate } from "./assistant-batch.js"
import { AssistantBatchPanel } from "./assistant-batch-panel.js"
import {
  type AttachmentIntakeFailure,
  intakeFiles,
  pastedFilesFromClipboard,
} from "./assistant-browser/attachment-intake.js"
import {
  type AssistantAttachment,
  AssistantAttachmentError,
  ATTACHMENT_ACCEPT,
  attachmentCharCount,
  attachmentKindLabel,
  attachmentTextLimit,
  composeAttachmentFailureNotice,
  composeMessageText,
  formatAttachmentSize,
  isNetlistAttachmentName,
  splitMessageText,
} from "./assistant-browser/attachments.js"
import type {
  SystemDataStorageFileRoute,
  TemplatePackageFileRoute,
} from "./assistant-browser/file-router.js"
import {
  type AssistantClient,
  type AssistantClientErrorCode,
  type AssistantStatus,
  createAssistantClient,
  isAssistantClientError,
  pollAssistantSnapshot,
} from "./assistant-client.js"
import { AssistantContextChip, type AssistantRouteContext } from "./assistant-context-chip.js"
import {
  acknowledgeAssistantConversationOpen,
  useAssistantConversationOpenRequest,
  useAssistantPanelOpenRequests,
} from "./assistant-runtime.js"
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
import { Textarea } from "./components/ui/textarea.js"
import { cn } from "./lib/utils.js"
import { MarkdownContent } from "./markdown-content.js"
import type { AppContext } from "./types.js"

type PanelAttachmentFailure = AttachmentIntakeFailure & {
  readonly source?: "attachment" | "handoff"
}

const ACTIVE_CONVERSATION_KEY = "tuckmark.assistant.activeConversation"

/** Only a drag that carries operating-system files is an attachment drop. */
function isFileDrag(event: React.DragEvent<HTMLElement>): boolean {
  return event.dataTransfer.types.includes("Files")
}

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
      <div className="flex w-full min-w-0 items-end justify-end gap-2">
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
          className="min-w-0 max-w-[88%] rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-sm leading-6 break-words text-primary-foreground"
        >
          <div className="grid min-w-0 gap-2">
            {splitMessageText(messageText(message)).map((segment) =>
              segment.kind === "text" ? (
                <p key={`text-${segment.text}`} className="whitespace-pre-wrap break-words">
                  {segment.text}
                </p>
              ) : (
                <details
                  key={`attachment-${segment.name}-${segment.bytes}`}
                  className="min-w-0 rounded-lg border border-primary-foreground/25 bg-primary-foreground/10 px-2.5 py-1.5 text-xs"
                >
                  <summary className="cursor-pointer">
                    {segment.name} · {attachmentKindLabel(segment.attachmentKind)} ·{" "}
                    {formatAttachmentSize(segment.bytes)}
                  </summary>
                  {segment.text ? (
                    <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[11px]">
                      {segment.text}
                    </pre>
                  ) : (
                    <p className="mt-1 text-[11px] opacity-80">图片已作为视觉输入发送。</p>
                  )}
                </details>
              )
            )}
            {message.parts
              .filter((part): part is AssistantFilePart => part.type === "file")
              .map((part) =>
                part.mediaType.startsWith("image/") ? (
                  <img
                    key={part.url.slice(-32)}
                    src={part.url}
                    alt={part.filename ?? "附件图片"}
                    className="max-h-40 w-auto max-w-full rounded-md border border-primary-foreground/20"
                  />
                ) : null
              )}
          </div>
        </div>
      </div>
    )
  }

  if (message.role === "tool") {
    return (
      <div className="min-w-0 rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs text-muted-foreground">
        <details>
          <summary className="cursor-pointer">工具结果</summary>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[11px]">
            {messageText(message)}
          </pre>
        </details>
      </div>
    )
  }

  return (
    <div className="grid min-w-0 max-w-[95%] gap-2">
      <div className="min-w-0 rounded-2xl rounded-bl-sm border border-border/70 bg-card px-4 py-3">
        <div className="grid min-w-0 gap-2">
          {message.parts.map((part) =>
            part.type === "text" ? (
              part.text.trim() ? (
                <MarkdownContent
                  key={`${message.id}-text-${part.text}`}
                  value={part.text}
                  emptyText=""
                />
              ) : null
            ) : part.type === "file" ? null : (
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
  onFileHandoff?: (handoff: TemplatePackageFileRoute | SystemDataStorageFileRoute) => void
  batchTemplates?: readonly AssistantBatchTemplate[]
  onApplyBatchRows?: (payload: AssistantBatchApplyPayload) => void
  apiBasePath: string
  onClose?: () => void
  onExpand?: () => void
  /** Set on the full-page surface: the body header switches back to the floating panel. */
  onOpenPanel?: () => void
  /** Set only on the floating panel: pointer-down on the header drags the whole panel. */
  onHeaderPointerDown?: React.PointerEventHandler<HTMLDivElement>
}

function AssistantUnavailableState() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <h2 className="sr-only">Tuckmark 助手</h2>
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
  onFileHandoff,
  batchTemplates = [],
  onApplyBatchRows,
  apiBasePath,
  onClose,
  onExpand,
  onOpenPanel,
  onHeaderPointerDown,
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
  const [attachments, setAttachments] = React.useState<AssistantAttachment[]>([])
  const [attachmentBusy, setAttachmentBusy] = React.useState(false)
  /**
   * The attachments an in-flight intake appends to.
   *
   * Parsing awaits, so two drops can overlap. The ref is the serialized
   * source of truth for the file count and the character budget, and the
   * rendered state follows it.
   */
  const attachmentsRef = React.useRef<readonly AssistantAttachment[]>([])
  const intakeQueue = React.useRef<Promise<void>>(Promise.resolve())
  /** Bumped whenever the active conversation moves; a stale parse is dropped. */
  const intakeEpoch = React.useRef(0)
  const replaceAttachments = React.useCallback((next: readonly AssistantAttachment[]) => {
    attachmentsRef.current = next
    setAttachments([...next])
  }, [])
  const [attachmentFailures, setAttachmentFailures] = React.useState<PanelAttachmentFailure[]>([])
  const attachmentError =
    attachmentFailures.length > 0
      ? attachmentFailures
          .filter((failure) => failure.source !== "handoff")
          .map((failure) => `${failure.fileName}：${failure.message}`)
          .join("；") || null
      : null
  const [submitting, setSubmitting] = React.useState(false)
  const [awaitingTurn, setAwaitingTurn] = React.useState(false)
  const [stopping, setStopping] = React.useState(false)
  const [approvalBusyId, setApprovalBusyId] = React.useState<string | null>(null)
  const [actionError, setActionError] = React.useState<AssistantNotice | null>(null)
  const [lastSubmission, setLastSubmission] = React.useState<{
    requestId: string
    content: string
    attachments: readonly AssistantAttachment[]
    failureNotice: string | null
  } | null>(null)
  const [refreshNonce, setRefreshNonce] = React.useState(0)
  const [creatingConversation, setCreatingConversation] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<AssistantConversationMeta | null>(null)
  const [mode, setMode] = React.useState<"chat" | "batch">("chat")
  const routeContextRef = React.useRef(routeContext)
  const requestedConversationRef = React.useRef<AssistantConversationMeta | null>(null)
  const conversationOpenRequest = useAssistantConversationOpenRequest()
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const dragDepthRef = React.useRef(0)
  const [draggingFiles, setDraggingFiles] = React.useState(false)
  routeContextRef.current = routeContext

  React.useEffect(() => {
    if (!client || !conversationOpenRequest) {
      return
    }
    const { conversation, nonce } = conversationOpenRequest
    requestedConversationRef.current = conversation
    setConversations((current) => [
      conversation,
      ...current.filter((entry) => entry.id !== conversation.id),
    ])
    intakeEpoch.current += 1
    setActiveId(conversation.id)
    storeConversationId(conversation.id)
    setSnapshot(null)
    setSnapshotError(null)
    setActionError(null)
    setLastSubmission(null)
    setComposer("")
    replaceAttachments([])
    setAttachmentFailures([])
    setAttachmentBusy(false)
    acknowledgeAssistantConversationOpen(nonce)
  }, [client, conversationOpenRequest, replaceAttachments])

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
      !attachmentBusy &&
      (composer.trim().length > 0 || attachments.length > 0)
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
      const requestedConversation = requestedConversationRef.current
      if (
        requestedConversation &&
        !nextConversations.some((entry) => entry.id === requestedConversation.id)
      ) {
        nextConversations = [requestedConversation, ...nextConversations]
      }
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
        (requestedConversation
          ? nextConversations.find((entry) => entry.id === requestedConversation.id)
          : undefined) ??
        nextConversations.find((conversation) => conversation.id === stored) ??
        nextConversations[0] ??
        null
      setActiveId(nextActive?.id ?? null)
      requestedConversationRef.current = null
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

  const addFiles = React.useCallback(
    (incoming: FileList | readonly File[]) => {
      // A `FileList` is live: the input clears its value right after this
      // call, so the files must be copied before anything awaits.
      const files = Array.from(incoming)
      if (files.length === 0) {
        return Promise.resolve()
      }
      // Captured before the queue: a task that only starts after a conversation
      // switch still belongs to the conversation the files were dropped into.
      const epoch = intakeEpoch.current
      const task = intakeQueue.current.then(async () => {
        // A switch may have happened while this task waited in the queue; its
        // busy flag and error belong to the conversation the files came from.
        if (epoch !== intakeEpoch.current) {
          return
        }
        setAttachmentBusy(true)
        setAttachmentFailures([])
        try {
          const result = await intakeFiles(files, attachmentsRef.current)
          if (epoch !== intakeEpoch.current) {
            return
          }
          if (result.accepted.length > 0) {
            replaceAttachments([...attachmentsRef.current, ...result.accepted])
          }
          const failures: PanelAttachmentFailure[] = [...result.failures]
          if (result.handoffs.length > 1) {
            for (const handoff of result.handoffs) {
              failures.push({
                fileName: handoff.fileName,
                message: "一次只能处理一个文件路由交接；请分批添加。",
                source: "handoff",
              })
            }
          } else {
            const firstHandoff = result.handoffs[0]
            if (firstHandoff) {
              if (onFileHandoff) {
                onFileHandoff(firstHandoff)
              } else {
                failures.push({
                  fileName: firstHandoff.fileName,
                  message:
                    firstHandoff.kind === "template-package"
                      ? "当前环境无法打开模板导入预览。"
                      : "当前环境无法打开系统数据存储页面。",
                  source: "handoff",
                })
              }
            }
          }
          if (failures.length > 0) {
            setAttachmentFailures(failures)
          }
        } catch (error) {
          if (epoch === intakeEpoch.current) {
            setAttachmentFailures([
              { fileName: "附件", message: error instanceof Error ? error.message : String(error) },
            ])
          }
        } finally {
          if (epoch === intakeEpoch.current) {
            setAttachmentBusy(false)
          }
        }
      })
      intakeQueue.current = task.catch(() => {})
      return task
    },
    [onFileHandoff, replaceAttachments]
  )

  const handlePaste = React.useCallback(
    (event: React.ClipboardEvent<HTMLElement>) => {
      const files = pastedFilesFromClipboard(event.clipboardData)
      if (files.length === 0) {
        return
      }
      event.preventDefault()
      if (!canType || !activeId) {
        setAttachmentFailures([
          {
            fileName: files[0]?.name || "剪贴板文件",
            message: "先完成 AI 服务配置并打开一个会话，再添加附件。",
          },
        ])
        return
      }
      void addFiles(files)
    },
    [activeId, addFiles, canType]
  )

  const handleDragEnter = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!isFileDrag(event)) {
      return
    }
    // Preventing the default here is what tells the browser a file may land
    // inside the panel; without it the cursor stays "no drop".
    event.preventDefault()
    dragDepthRef.current += 1
    setDraggingFiles(true)
  }, [])

  const removeAttachment = React.useCallback(
    (attachmentId: string) => {
      const next = attachmentsRef.current.filter((entry) => entry.id !== attachmentId)
      replaceAttachments(next)
      const limit = attachmentTextLimit(next)
      const chars = attachmentCharCount(next)
      if (chars > limit) {
        setAttachmentFailures((current) => [
          ...current.filter((failure) => !failure.message.includes("字符上限")),
          {
            fileName: "附件",
            message: `当前附件文本合计 ${chars} 字符，超过单条消息 ${limit} 字符上限；请移除部分附件后再发送。`,
          },
        ])
      } else {
        setAttachmentFailures((current) =>
          current.filter((failure) => !failure.message.includes("字符上限"))
        )
      }
    },
    [replaceAttachments]
  )

  const handleDragOver = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!isFileDrag(event)) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }, [])

  const handleDragLeave = React.useCallback((event: React.DragEvent<HTMLElement>) => {
    if (!isFileDrag(event)) {
      return
    }
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setDraggingFiles(false)
    }
  }, [])

  const handleDrop = React.useCallback(
    (event: React.DragEvent<HTMLElement>) => {
      if (!isFileDrag(event)) {
        return
      }
      event.preventDefault()
      dragDepthRef.current = 0
      setDraggingFiles(false)
      if (!canType || !activeId) {
        setAttachmentFailures([
          {
            fileName: event.dataTransfer.files[0]?.name || "拖入的文件",
            message: "先完成 AI 服务配置并打开一个会话，再添加附件。",
          },
        ])
        return
      }
      void addFiles(event.dataTransfer.files)
    },
    [activeId, addFiles, canType]
  )

  // A file dropped outside the panel would otherwise replace the app with the
  // file itself; the assistant swallows those drops while it is mounted.
  React.useEffect(() => {
    const resetDrag = () => {
      dragDepthRef.current = 0
      setDraggingFiles(false)
    }
    const blockFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) {
        event.preventDefault()
      }
    }
    // A drag can end outside the panel (escape, drop on another window) and
    // never reach the element's own dragleave; these settle the overlay.
    const settleDrag = (event: DragEvent) => {
      if (
        event.type === "dragend" ||
        event.type === "drop" ||
        (event.type === "dragleave" && event.relatedTarget === null)
      ) {
        resetDrag()
      }
    }
    window.addEventListener("dragover", blockFileNavigation)
    window.addEventListener("drop", blockFileNavigation)
    window.addEventListener("dragend", settleDrag)
    window.addEventListener("dragleave", settleDrag)
    return () => {
      window.removeEventListener("dragover", blockFileNavigation)
      window.removeEventListener("drop", blockFileNavigation)
      window.removeEventListener("dragend", settleDrag)
      window.removeEventListener("dragleave", settleDrag)
    }
  }, [])

  const submit = React.useCallback(
    async (
      content: string,
      requestId?: string,
      pending: readonly AssistantAttachment[] = attachments,
      clearDraft = true,
      failureNoticeOverride?: string | null
    ) => {
      const trimmed = content.trim()
      if (!client || !activeId || (!trimmed && pending.length === 0) || !status?.configured) {
        return
      }
      const epoch = intakeEpoch.current
      const nextRequestId = requestId ?? createRequestId()
      const failureNotice =
        failureNoticeOverride === undefined
          ? composeAttachmentFailureNotice(attachmentError, pending.length)
          : failureNoticeOverride
      const contentToSend = composeSubmissionText(trimmed, failureNotice)
      // Validate before clearing the draft or recording the submission: an
      // attachment removal can lower the budget below the remaining text, and
      // a throw after setLastSubmission would crash the next render.
      try {
        composeMessageText(contentToSend, pending)
      } catch (error) {
        setAttachmentFailures([
          {
            fileName: "附件",
            message:
              error instanceof AssistantAttachmentError
                ? error.message
                : error instanceof Error
                  ? error.message
                  : "附件文本超过单条消息上限。",
          },
        ])
        return
      }
      setSubmitting(true)
      setActionError(null)
      setLastSubmission({
        requestId: nextRequestId,
        content: trimmed,
        attachments: pending,
        failureNotice,
      })
      // Clear the composer immediately so the sent text leaves the input even
      // when the provider call fails; the failed turn keeps its own banner and
      // a retry path so nothing is lost. A retry of an earlier turn passes
      // `clearDraft: false` so it cannot wipe a draft typed since.
      if (clearDraft) {
        setComposer("")
        replaceAttachments([])
      }
      setAttachmentFailures([])
      try {
        await client.submitMessage(activeId, {
          requestId: nextRequestId,
          content: contentToSend,
          attachments: pending,
        })
        if (epoch === intakeEpoch.current) {
          setAwaitingTurn(true)
          refresh()
        }
      } catch (error) {
        // A thrown submit persisted nothing, so the turn banner has no copy of
        // this text: put it back, but only into a field the user has not
        // already started writing in again, and only while the conversation
        // the submission belonged to is still active.
        if (epoch === intakeEpoch.current) {
          if (clearDraft) {
            setComposer((current) => (current.length === 0 ? trimmed : current))
            if (pending.length > 0 && attachmentsRef.current.length === 0) {
              replaceAttachments(pending)
            }
          }
          setActionError({ ...noticeFromError(error), action: "submit" })
        }
      } finally {
        setSubmitting(false)
      }
    },
    [
      activeId,
      attachmentError,
      attachments,
      client,
      refresh,
      status?.configured,
      replaceAttachments,
    ]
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
    async (
      approval: AssistantApproval,
      decision: "confirm" | "cancel",
      verdicts: readonly AssistantApprovalItemVerdict[] = []
    ) => {
      if (!client || !activeId) {
        return
      }
      setApprovalBusyId(approval.id)
      setActionError(null)
      try {
        await client.confirmApproval(activeId, approval.id, decision, verdicts)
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

  const retryApproval = React.useCallback(
    async (approval: AssistantApproval, verdicts: readonly AssistantApprovalItemVerdict[]) => {
      if (!client?.retryApproval || !activeId) {
        return
      }
      setApprovalBusyId(approval.id)
      setActionError(null)
      try {
        await client.retryApproval(activeId, approval.id, verdicts)
        refresh()
      } catch (error) {
        setActionError(noticeFromError(error))
        refresh()
      } finally {
        setApprovalBusyId(null)
      }
    },
    [activeId, client, refresh]
  )

  const saveReviewDraft = React.useCallback(
    async (approval: AssistantApproval, draft: unknown) => {
      if (!client?.saveReviewDraft || !activeId) return
      try {
        await client.saveReviewDraft(activeId, approval.id, draft)
      } catch {
        // A full or unavailable store must not block the in-memory review.
      }
    },
    [activeId, client]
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
      requestedConversationRef.current = null
      intakeEpoch.current += 1
      setActiveId(created.id)
      storeConversationId(created.id)
      setSnapshot(null)
      setLastSubmission(null)
      setComposer("")
      replaceAttachments([])
      setAttachmentFailures([])
      setAttachmentBusy(false)
    } catch (error) {
      setActionError(noticeFromError(error))
    } finally {
      setCreatingConversation(false)
    }
  }, [client, replaceAttachments])

  const selectConversation = React.useCallback(
    (conversationId: string) => {
      // A parse that started under the previous conversation must not land here.
      requestedConversationRef.current = null
      intakeEpoch.current += 1
      setActiveId(conversationId)
      storeConversationId(conversationId)
      setSnapshot(null)
      setSnapshotError(null)
      setActionError(null)
      setLastSubmission(null)
      setComposer("")
      replaceAttachments([])
      setAttachmentFailures([])
      setAttachmentBusy(false)
    },
    [replaceAttachments]
  )

  const confirmDelete = React.useCallback(async () => {
    if (!client || !deleteTarget) {
      return
    }
    const target = deleteTarget
    setDeleteTarget(null)
    setActionError(null)
    try {
      await client.deleteConversation(target.id)
      if (requestedConversationRef.current?.id === target.id) {
        requestedConversationRef.current = null
      }
      const remaining = conversations.filter((conversation) => conversation.id !== target.id)
      setConversations(remaining)
      if (activeId === target.id) {
        const nextActive = remaining[0] ?? null
        // The deleted conversation's attachments and any parse still queued for
        // it must not follow the user into the next conversation.
        intakeEpoch.current += 1
        setActiveId(nextActive?.id ?? null)
        storeConversationId(nextActive?.id ?? null)
        setSnapshot(null)
        setLastSubmission(null)
        setComposer("")
        replaceAttachments([])
        setAttachmentFailures([])
        setAttachmentBusy(false)
      }
    } catch (error) {
      setActionError(noticeFromError(error))
    }
  }, [activeId, client, conversations, deleteTarget, replaceAttachments])

  const retryLastSubmission = React.useCallback(() => {
    if (!lastSubmission) {
      return
    }
    void submit(
      lastSubmission.content,
      lastSubmission.requestId,
      lastSubmission.attachments,
      false,
      lastSubmission.failureNotice
    )
  }, [lastSubmission, submit])

  const failedTurn = [...(snapshot?.turns ?? [])].reverse().find((turn) => turn.error)
  const failedTurnUserMessage =
    failedTurn && snapshot
      ? snapshot.messages.find((message) => message.id === failedTurn.userMessageId)
      : undefined
  const failedTurnText = failedTurnUserMessage ? messageText(failedTurnUserMessage) : null
  const failedTurnProse = failedTurnText
    ? splitMessageText(failedTurnText)
        .flatMap((segment) => (segment.kind === "text" ? [segment.text] : []))
        .join("\n")
    : null
  // The stored user message is the serialized turn, attachments included, so
  // the retry comparison has to serialize the last submission the same way.
  const lastSubmissionText = lastSubmission
    ? safeComposeMessageText(
        composeSubmissionText(lastSubmission.content, lastSubmission.failureNotice),
        lastSubmission.attachments
      )
    : null
  const fillFailedTurn = React.useCallback(() => {
    if (failedTurnProse) {
      setComposer(failedTurnProse)
    }
  }, [failedTurnProse])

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
    <section
      aria-label="助手面板"
      className="tm-assistant relative flex h-full min-h-0 flex-col"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {draggingFiles ? (
        <div className="pointer-events-none absolute inset-3 z-20 grid place-items-center rounded-xl border-2 border-dashed border-ring bg-background/85">
          <p
            data-assistant-drop-hint="true"
            className="flex items-center gap-2 px-4 text-sm text-foreground"
          >
            <Paperclip className="size-4" />
            <span>松开以添加附件 · PDF / Markdown / 表格 / 图片</span>
          </p>
        </div>
      ) : null}
      <div
        className={cn(
          "shrink-0 border-b border-border/70 px-4 py-4",
          onHeaderPointerDown ? "cursor-grab select-none active:cursor-grabbing" : null
        )}
        data-assistant-drag-handle={onHeaderPointerDown ? "true" : undefined}
        onPointerDown={onHeaderPointerDown}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Sparkles className="size-4 text-primary" />
              Tuckmark 助手
            </h2>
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
            {onExpand ? (
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label="展开为整页"
                title="展开为整页"
                onClick={onExpand}
              >
                <Maximize2 className="size-4" />
              </Button>
            ) : null}
            {onClose ? (
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label="关闭助手"
                title="关闭助手"
                onClick={onClose}
              >
                <X className="size-4" />
              </Button>
            ) : null}
            {onOpenPanel ? (
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label="悬浮面板"
                title="收起到悬浮面板"
                onClick={onOpenPanel}
              >
                <PanelRight className="size-4" />
              </Button>
            ) : null}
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
      </div>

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
              className="mx-auto grid w-full max-w-3xl min-w-0 gap-4"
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
                  onConfirm={(entry, verdicts) => void decideApproval(entry, "confirm", verdicts)}
                  onRetry={
                    client?.retryApproval
                      ? (entry, verdicts) => void retryApproval(entry, verdicts)
                      : undefined
                  }
                  onReviewDraftChange={
                    client?.saveReviewDraft
                      ? (entry, draft) => void saveReviewDraft(entry, draft)
                      : undefined
                  }
                  onCancel={(entry) => void decideApproval(entry, "cancel")}
                  apiBasePath={apiBasePath}
                />
              ))}

              {failedTurn?.error ? (
                <AssistantNoticeBanner
                  notice={noticeFromAssistantError(failedTurn.error)}
                  onRetry={
                    failedTurnText && lastSubmissionText === failedTurnText
                      ? retryLastSubmission
                      : undefined
                  }
                  onFillComposer={
                    failedTurnProse && lastSubmissionText !== failedTurnText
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
            <div className="mx-auto w-full max-w-3xl">
              <AssistantContextChip
                context={routeContext}
                message={composer}
                attachments={attachments}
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
              <section
                aria-label="消息附件投放区"
                onPaste={handlePaste}
                className="mt-3 overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm transition-shadow focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/30"
              >
                {attachments.length > 0 ? (
                  <ul className="flex flex-wrap gap-1.5 px-3 pt-2.5">
                    {attachments.map((attachment) => (
                      <li
                        key={attachment.id}
                        className="flex max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-[11px]"
                      >
                        <Paperclip className="size-3 shrink-0 text-muted-foreground" />
                        <span className="max-w-[12rem] truncate">{attachment.name}</span>
                        <span className="shrink-0 text-muted-foreground">
                          {attachmentKindLabel(attachment.kind)} ·{" "}
                          {formatAttachmentSize(attachment.size)}
                          {attachment.unprocessed && attachment.unprocessed.length > 0
                            ? " · 部分覆盖"
                            : attachment.truncated
                              ? " · 已截断"
                              : ""}
                        </span>
                        <button
                          type="button"
                          aria-label={`移除 ${attachment.name}`}
                          className="text-muted-foreground transition-colors hover:text-foreground"
                          onClick={() => removeAttachment(attachment.id)}
                        >
                          <X className="size-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {attachmentFailures.length > 0 ? (
                  <ul className="grid gap-1 px-3 pt-2 text-[11px] leading-4 text-destructive">
                    {attachmentFailures.map((failure, index) => (
                      <li
                        key={`${failure.fileName}-${failure.message}`}
                        className="flex items-start justify-between gap-2"
                      >
                        <span className="min-w-0 break-words">
                          <strong className="font-medium">{failure.fileName}</strong>：{" "}
                          {failure.message}
                        </span>
                        <button
                          type="button"
                          aria-label={`移除 ${failure.fileName} 的错误`}
                          className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                          onClick={() =>
                            setAttachmentFailures((current) =>
                              current.filter((_, entryIndex) => entryIndex !== index)
                            )
                          }
                        >
                          <X className="size-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {attachments.some(
                  (attachment) =>
                    attachment.kind === "image" || isNetlistAttachmentName(attachment.name)
                ) ? (
                  <p className="px-3 pt-2 text-[11px] leading-4 text-muted-foreground">
                    即将把{" "}
                    {attachments
                      .map((attachment) =>
                        attachment.kind === "image"
                          ? `${attachment.name}（图片）`
                          : `${attachment.name}（${attachment.text?.length ?? 0} 字符）`
                      )
                      .join("、")}{" "}
                    发送给 {status?.providerHost ?? "当前 provider"} / {status?.model ?? "当前模型"}
                    ；内容将离开本机。
                  </p>
                ) : null}
                <Textarea
                  aria-label="助手消息"
                  className="min-h-20 resize-none rounded-none border-0 bg-transparent px-3 py-2.5 shadow-none focus-visible:ring-0"
                  placeholder={
                    canType
                      ? "描述标签用途、尺寸与字段，或附加 PDF、表格、图片后提问…"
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
                  <div className="flex min-w-0 items-center gap-1">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept={ATTACHMENT_ACCEPT}
                      className="hidden"
                      onChange={(event) => {
                        // Copy before clearing: `files` is live and empties
                        // with the input value.
                        const files = Array.from(event.currentTarget.files ?? [])
                        event.currentTarget.value = ""
                        if (files.length > 0) {
                          void addFiles(files)
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-[11px]"
                      aria-label="添加附件"
                      disabled={!canType || attachmentBusy}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Paperclip className="size-3.5" />
                      <span>{attachmentBusy ? "解析中…" : "附件"}</span>
                    </Button>
                    <span className="truncate px-1 text-[10px] leading-4 text-muted-foreground">
                      PDF / Markdown / 表格 / 图片 · Cmd/Ctrl+Enter 发送
                    </span>
                  </div>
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
              </section>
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
    </section>
  )
}

const ASSISTANT_PANEL_WIDTH_KEY = "tuckmark.assistant.panelWidth"
const ASSISTANT_PANEL_MIN_WIDTH = 420
const ASSISTANT_PANEL_MAX_WIDTH = 1120
const ASSISTANT_PANEL_DEFAULT_WIDTH = 720
const ASSISTANT_PANEL_STEP = 32
const ASSISTANT_PANEL_MIN_HEIGHT = 240

/**
 * `localStorage` throws in some privacy modes and when the origin budget is
 * full; a blocked store must only lose the remembered layout, never the panel.
 */
function readStoredValue(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStoredValue(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(key, value)
    }
  } catch {
    // Remembering the layout is optional; the panel still works without it.
  }
}

/** Panel width stays readable but never eats the whole page. */
function clampAssistantPanelWidth(value: number): number {
  const viewportMax =
    typeof window === "undefined" ? ASSISTANT_PANEL_MAX_WIDTH : window.innerWidth - 32
  const max = Math.max(ASSISTANT_PANEL_MIN_WIDTH, Math.min(ASSISTANT_PANEL_MAX_WIDTH, viewportMax))
  return Math.round(Math.min(Math.max(value, ASSISTANT_PANEL_MIN_WIDTH), max))
}

function readAssistantPanelWidth(): number {
  if (typeof window === "undefined") {
    return ASSISTANT_PANEL_DEFAULT_WIDTH
  }
  const stored = readStoredValue(ASSISTANT_PANEL_WIDTH_KEY)
  const parsed = stored === null ? Number.NaN : Number.parseInt(stored, 10)
  return Number.isFinite(parsed) ? clampAssistantPanelWidth(parsed) : ASSISTANT_PANEL_DEFAULT_WIDTH
}

const ASSISTANT_PANEL_POSITION_KEY = "tuckmark.assistant.panelPosition"

type AssistantPanelPosition = { left: number; top: number; height: number }

/** A moved panel stays fully inside the viewport, whatever the width or screen size. */
function clampAssistantPanelPosition(
  position: AssistantPanelPosition,
  width: number
): AssistantPanelPosition {
  const viewportWidth = typeof window === "undefined" ? 0 : window.innerWidth
  const viewportHeight = typeof window === "undefined" ? 0 : window.innerHeight
  const height = Math.min(
    Math.max(position.height, ASSISTANT_PANEL_MIN_HEIGHT),
    Math.max(ASSISTANT_PANEL_MIN_HEIGHT, viewportHeight - 16)
  )
  const maxLeft = Math.max(8, viewportWidth - width - 8)
  const maxTop = Math.max(8, viewportHeight - height - 8)
  return {
    left: Math.round(Math.min(Math.max(position.left, 8), maxLeft)),
    top: Math.round(Math.min(Math.max(position.top, 8), maxTop)),
    height: Math.round(height),
  }
}

function readAssistantPanelPosition(): AssistantPanelPosition | null {
  if (typeof window === "undefined") {
    return null
  }
  const stored = readStoredValue(ASSISTANT_PANEL_POSITION_KEY)
  if (!stored) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(stored)
    if (typeof parsed !== "object" || parsed === null) {
      return null
    }
    const { left, top, height } = parsed as Record<string, unknown>
    if (
      typeof left !== "number" ||
      typeof top !== "number" ||
      typeof height !== "number" ||
      !Number.isFinite(left) ||
      !Number.isFinite(top) ||
      !Number.isFinite(height)
    ) {
      return null
    }
    return clampAssistantPanelPosition({ left, top, height }, readAssistantPanelWidth())
  } catch {
    return null
  }
}

/** Keep the floating panel clear of the page header while the page scrolls. */
function useAssistantPanelTop(open: boolean): number {
  const [top, setTop] = React.useState(96)
  React.useEffect(() => {
    if (!open) {
      return
    }
    const measure = () => {
      const header = document.querySelector("header.tm-header")
      const bottom = header?.getBoundingClientRect().bottom ?? 0
      setTop(Math.max(12, Math.round(bottom + 12)))
    }
    measure()
    window.addEventListener("resize", measure)
    window.addEventListener("scroll", measure, true)
    return () => {
      window.removeEventListener("resize", measure)
      window.removeEventListener("scroll", measure, true)
    }
  }, [open])
  return top
}

function composeSubmissionText(content: string, failureNotice: string | null): string {
  return failureNotice ? `${content}${content ? "\n\n" : ""}${failureNotice}` : content
}

/** Render-time serialization must never throw on an oversized stored submission. */
function safeComposeMessageText(
  content: string,
  attachments: readonly AssistantAttachment[]
): string | null {
  try {
    return composeMessageText(content, attachments)
  } catch {
    return null
  }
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
  onFileHandoff?: (handoff: TemplatePackageFileRoute | SystemDataStorageFileRoute) => void
  /** Open the same conversation as a full page. */
  onOpenPage?: () => void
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
  onFileHandoff,
  onOpenPage,
}: AssistantPanelProps) {
  const defaultClient = React.useMemo(
    () => (client === undefined ? createAssistantClient(context) : null),
    [client, context]
  )
  const assistantClient = client === undefined ? defaultClient : client
  const isMobile = useIsMobilePanel()
  const [width, setWidth] = React.useState(readAssistantPanelWidth)
  const [position, setPosition] = React.useState(readAssistantPanelPosition)
  const panelRef = React.useRef<HTMLElement | null>(null)
  const resizeRef = React.useRef<{
    startX: number
    startWidth: number
    startLeft: number | null
  } | null>(null)
  const dragListenersRef = React.useRef<{
    move: (event: PointerEvent) => void
    end: () => void
  } | null>(null)
  const anchorTop = useAssistantPanelTop(open)

  React.useEffect(() => {
    writeStoredValue(ASSISTANT_PANEL_WIDTH_KEY, String(width))
  }, [width])

  React.useEffect(() => {
    if (position) {
      writeStoredValue(ASSISTANT_PANEL_POSITION_KEY, JSON.stringify(position))
    }
  }, [position])

  React.useEffect(() => {
    const clampToViewport = () => {
      // A wide panel must also shrink when the window does, or it would hang
      // past the right edge until the next manual resize.
      setWidth((current) => clampAssistantPanelWidth(current))
      setPosition((current) => (current ? clampAssistantPanelPosition(current, width) : current))
    }
    clampToViewport()
    window.addEventListener("resize", clampToViewport)
    return () => window.removeEventListener("resize", clampToViewport)
  }, [width])

  React.useEffect(() => {
    return () => {
      const listeners = dragListenersRef.current
      if (!listeners) {
        return
      }
      window.removeEventListener("pointermove", listeners.move)
      window.removeEventListener("pointerup", listeners.end)
      window.removeEventListener("pointercancel", listeners.end)
    }
  }, [])

  React.useEffect(() => {
    if (!open) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return
      }
      // The panel renders its own select and confirmation dialogs. Escape there
      // belongs to the open overlay; closing the panel would discard the
      // composer draft along with it.
      if (
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [data-radix-popper-content-wrapper]'
        ) !== null
      ) {
        return
      }
      event.preventDefault()
      onOpenChange(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onOpenChange, open])

  if (!open) {
    return null
  }

  const close = () => onOpenChange(false)

  /** The panel header moves the whole panel; buttons and selects keep their own clicks. */
  const startMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (isMobile || event.button !== 0) {
      return
    }
    const target = event.target as HTMLElement | null
    if (target?.closest("button, a, input, textarea, select, [role='combobox']")) {
      return
    }
    const rect = panelRef.current?.getBoundingClientRect()
    if (!rect) {
      return
    }
    event.preventDefault()
    const origin = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      left: rect.left,
      top: rect.top,
      height: rect.height,
    }
    const move = (moveEvent: PointerEvent) => {
      setPosition(
        clampAssistantPanelPosition(
          {
            left: origin.left + (moveEvent.clientX - origin.pointerX),
            top: origin.top + (moveEvent.clientY - origin.pointerY),
            height: origin.height,
          },
          width
        )
      )
    }
    const end = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", end)
      window.removeEventListener("pointercancel", end)
      dragListenersRef.current = null
    }
    dragListenersRef.current = { move, end }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", end)
    window.addEventListener("pointercancel", end)
  }

  return (
    <aside
      ref={panelRef}
      id="assistant-panel"
      aria-label="助手会话"
      data-assistant-surface="floating"
      className={cn(
        "tm-assistant-panel fixed z-40 flex flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-[0_24px_64px_rgba(30,22,16,0.28)]",
        isMobile ? "inset-x-2 bottom-2 top-2" : null
      )}
      style={
        isMobile
          ? undefined
          : position
            ? { left: position.left, top: position.top, width, height: position.height }
            : { top: anchorTop, right: 16, bottom: 16, width }
      }
    >
      {isMobile ? null : (
        <hr
          aria-orientation="vertical"
          aria-label="调整助手宽度"
          aria-valuemin={ASSISTANT_PANEL_MIN_WIDTH}
          aria-valuemax={ASSISTANT_PANEL_MAX_WIDTH}
          aria-valuenow={width}
          tabIndex={0}
          data-assistant-resize-handle="true"
          className="absolute inset-y-0 left-0 z-10 m-0 h-auto w-2 cursor-col-resize touch-none border-0 outline-none focus-visible:bg-ring/30"
          onPointerDown={(event) => {
            event.preventDefault()
            event.currentTarget.setPointerCapture(event.pointerId)
            resizeRef.current = {
              startX: event.clientX,
              startWidth: width,
              startLeft: position?.left ?? null,
            }
          }}
          onPointerMove={(event) => {
            const drag = resizeRef.current
            if (!drag) {
              return
            }
            const nextWidth = clampAssistantPanelWidth(
              drag.startWidth + (drag.startX - event.clientX)
            )
            setWidth(nextWidth)
            // The handle is the left edge. An unmoved panel is anchored on the
            // right, so widening moves that edge by itself; a positioned panel
            // is anchored on `left` and would grow the wrong way, until the
            // viewport clamp shifted the whole panel mid-drag.
            const startLeft = drag.startLeft
            if (startLeft !== null) {
              setPosition((current) =>
                current
                  ? clampAssistantPanelPosition(
                      { ...current, left: startLeft - (nextWidth - drag.startWidth) },
                      nextWidth
                    )
                  : current
              )
            }
          }}
          onPointerUp={(event) => {
            resizeRef.current = null
            event.currentTarget.releasePointerCapture(event.pointerId)
          }}
          onPointerCancel={() => {
            resizeRef.current = null
          }}
          onKeyDown={(event) => {
            const delta =
              event.key === "ArrowLeft"
                ? ASSISTANT_PANEL_STEP
                : event.key === "ArrowRight"
                  ? -ASSISTANT_PANEL_STEP
                  : event.key === "Home"
                    ? ASSISTANT_PANEL_MIN_WIDTH - width
                    : event.key === "End"
                      ? ASSISTANT_PANEL_MAX_WIDTH - width
                      : null
            if (delta === null) {
              return
            }
            event.preventDefault()
            const nextWidth = clampAssistantPanelWidth(width + delta)
            // The same left-edge rule applies to the keyboard path.
            if (position) {
              setPosition({ ...position, left: position.left - (nextWidth - width) })
            }
            setWidth(nextWidth)
          }}
        />
      )}
      <AssistantPanelBody
        routeContext={routeContext}
        client={assistantClient}
        onOpenSystem={onOpenSystem}
        onFileHandoff={onFileHandoff}
        batchTemplates={batchTemplates}
        onApplyBatchRows={onApplyBatchRows}
        apiBasePath={context.apiBasePath}
        onClose={close}
        onExpand={onOpenPage}
        onHeaderPointerDown={isMobile ? undefined : startMove}
      />
    </aside>
  )
}

export type AssistantPageProps = {
  apiBasePath: string
  routeContext: AssistantRouteContext
  client: AssistantClient | null
  batchTemplates?: readonly AssistantBatchTemplate[]
  onApplyBatchRows?: (payload: AssistantBatchApplyPayload) => void
  onOpenSystem?: () => void
  onFileHandoff?: (handoff: TemplatePackageFileRoute | SystemDataStorageFileRoute) => void
  onOpenPanel?: () => void
}

/**
 * Full-page assistant surface.
 *
 * It renders the same body as the floating panel, so a conversation keeps its
 * history, approvals and tool results when the user moves between the two.
 */
export function AssistantPage({
  apiBasePath,
  routeContext,
  client,
  batchTemplates,
  onApplyBatchRows,
  onOpenSystem,
  onFileHandoff,
  onOpenPanel,
}: AssistantPageProps) {
  return (
    <div className="tm-assistant-page flex h-full min-h-0 flex-col" data-assistant-surface="page">
      <div className="min-h-0 flex-1 overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <AssistantPanelBody
          routeContext={routeContext}
          client={client}
          onOpenSystem={onOpenSystem}
          onFileHandoff={onFileHandoff}
          batchTemplates={batchTemplates}
          onApplyBatchRows={onApplyBatchRows}
          apiBasePath={apiBasePath}
          onOpenPanel={onOpenPanel}
        />
      </div>
    </div>
  )
}

export type WorkbenchAssistantProps = {
  context: AppContext
  routeContext: AssistantRouteContext
  client?: AssistantClient | null
  batchTemplates?: readonly AssistantBatchTemplate[]
  onApplyBatchRows?: (payload: AssistantBatchApplyPayload) => void
  onOpenSystem?: () => void
  onFileHandoff?: (handoff: TemplatePackageFileRoute | SystemDataStorageFileRoute) => void
  onOpenPage?: () => void
  /** The full-page route hides the floating surface and its toggle. */
  hidden?: boolean
}

export function WorkbenchAssistant({
  context,
  routeContext,
  client,
  batchTemplates,
  onApplyBatchRows,
  onOpenSystem,
  onFileHandoff,
  onOpenPage,
  hidden = false,
}: WorkbenchAssistantProps) {
  const [open, setOpen] = React.useState(false)
  const openRequests = useAssistantPanelOpenRequests()
  const handledOpenRequestRef = React.useRef(0)

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (hidden) {
        return
      }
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
  }, [hidden])

  React.useEffect(() => {
    if (hidden) {
      setOpen(false)
    }
  }, [hidden])

  React.useEffect(() => {
    if (openRequests === 0 || openRequests === handledOpenRequestRef.current) {
      return
    }
    handledOpenRequestRef.current = openRequests
    if (!hidden) {
      setOpen(true)
    }
  }, [hidden, openRequests])

  if (hidden) {
    return null
  }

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
        onFileHandoff={onFileHandoff}
        onOpenSystem={() => {
          setOpen(false)
          onOpenSystem?.()
        }}
        onOpenPage={onOpenPage}
      />
    </>
  )
}
