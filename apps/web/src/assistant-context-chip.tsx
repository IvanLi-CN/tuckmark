import { Info, Route } from "lucide-react"

import {
  type AssistantAttachment,
  attachmentKindLabel,
  formatAttachmentSize,
} from "./assistant-browser/attachments.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover.js"

export type AssistantRouteContext = {
  route: string
  templateId: string | null
  templateName: string | null
  elementCount: number | null
  inventoryScope: string | null
}

const ROUTE_LABELS: Record<string, string> = {
  "/": "工作台",
  "/templates": "模板",
  "/canvas": "画布",
  "/inventory": "库存",
  "/system": "系统",
}

function routeLabel(route: string): string {
  return ROUTE_LABELS[route] ?? route
}

function contextSummary(context: AssistantRouteContext): string {
  const parts = [routeLabel(context.route)]
  if (context.templateName) {
    parts.push(context.templateName)
  } else if (context.templateId) {
    parts.push(context.templateId)
  }
  if (context.elementCount !== null) {
    parts.push(`${context.elementCount} 个元素`)
  }
  if (context.inventoryScope) {
    parts.push(`库存 ${context.inventoryScope}`)
  }
  return parts.join(" · ")
}

type AssistantContextChipProps = {
  context: AssistantRouteContext
  message: string
  attachments?: readonly AssistantAttachment[]
  conversationRoute?: string | null
  onNewConversation?: () => void
}

export function AssistantContextChip({
  context,
  message,
  attachments = [],
  conversationRoute = null,
  onNewConversation,
}: AssistantContextChipProps) {
  const routeChanged = conversationRoute !== null && conversationRoute !== context.route

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="outline" className="max-w-full gap-1.5 py-1">
        <Route className="size-3.5 shrink-0" />
        <span className="truncate">{contextSummary(context)}</span>
      </Badge>
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs">
            <Info className="size-3.5" />
            <span>本次发送了什么</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="grid gap-3 text-xs">
          <div className="grid gap-1">
            <span className="font-medium text-foreground">本次发送</span>
            <p className="text-muted-foreground">用户消息 + 路由摘要。仅此而已。</p>
          </div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
            <dt className="text-muted-foreground">用户消息</dt>
            <dd className="break-words text-foreground">
              {message.trim() ? message.trim() : "（尚未输入）"}
            </dd>
            <dt className="text-muted-foreground">路由</dt>
            <dd className="break-all font-mono text-foreground">{context.route}</dd>
            <dt className="text-muted-foreground">模板</dt>
            <dd className="break-all text-foreground">
              {context.templateName
                ? `${context.templateName}（${context.templateId ?? "无 ID"}）`
                : (context.templateId ?? "未选择模板")}
            </dd>
            <dt className="text-muted-foreground">元素数量</dt>
            <dd className="text-foreground">
              {context.elementCount === null ? "未读取" : `${context.elementCount} 个`}
            </dd>
            <dt className="text-muted-foreground">库存范围</dt>
            <dd className="break-all text-foreground">{context.inventoryScope ?? "未指定"}</dd>
            <dt className="text-muted-foreground">附件</dt>
            <dd className="break-words text-foreground">
              {attachments.length === 0
                ? "未添加附件"
                : attachments
                    .map(
                      (attachment) =>
                        `${attachment.name}（${attachmentKindLabel(attachment.kind)} · ${formatAttachmentSize(attachment.size)}）`
                    )
                    .join("；")}
            </dd>
          </dl>
          <div className="grid gap-1 border-t border-border/70 pt-2">
            <span className="font-medium text-foreground">不会发送</span>
            <p className="text-muted-foreground">
              完整草稿、库存明细、订单内容、密钥与历史会话。v1 不提供“带上当前草稿”开关。
            </p>
          </div>
          {routeChanged ? (
            <div className="grid gap-2 border-t border-border/70 pt-2">
              <p className="text-muted-foreground">
                当前会话开始于 {routeLabel(conversationRoute ?? "")}，新消息仍属于该会话。
              </p>
              {onNewConversation ? (
                <Button type="button" size="sm" variant="outline" onClick={onNewConversation}>
                  新建对话以携带当前路由
                </Button>
              ) : null}
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  )
}
