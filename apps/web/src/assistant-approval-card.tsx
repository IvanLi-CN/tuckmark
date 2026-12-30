import type {
  AssistantApproval,
  AssistantApprovalItemVerdict,
  AssistantJsonObject,
} from "@tuckmark/assistant"
import { AlertCircle, CheckCircle2, Clock3, ImageOff, ShieldCheck, XCircle } from "lucide-react"
import React from "react"

import { AssistantBatchApproval } from "./assistant-batch-approval.js"
import { clearNetlistReviewDraft } from "./assistant-browser/netlist-review-storage.js"
import { AssistantNetlistApproval } from "./assistant-netlist-approval.js"
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { Card, CardContent } from "./components/ui/card.js"

type AssistantApprovalCardProps = {
  approval: AssistantApproval
  busy?: boolean
  onConfirm: (
    approval: AssistantApproval,
    verdicts?: readonly AssistantApprovalItemVerdict[]
  ) => void
  /** Retry a failed netlist review with the retained edits. */
  onRetry?: (approval: AssistantApproval, verdicts: readonly AssistantApprovalItemVerdict[]) => void
  onCancel: (approval: AssistantApproval) => void
  /** Persist netlist review edits in the assistant store. */
  onReviewDraftChange?: (approval: AssistantApproval, draft: unknown) => void
  /** API mount point of the local service; used to resolve artifact URLs. */
  apiBasePath?: string
}

const STATUS_LABELS: Record<AssistantApproval["status"], string> = {
  pending: "等待确认",
  confirmed: "已确认",
  failed: "执行失败",
  expired: "已过期",
  cancelled: "已取消",
  retrying: "重试中",
}

const STATUS_VARIANTS: Record<
  AssistantApproval["status"],
  "default" | "secondary" | "outline" | "destructive"
> = {
  pending: "default",
  confirmed: "secondary",
  failed: "destructive",
  expired: "outline",
  cancelled: "outline",
  retrying: "default",
}

function formatExpiry(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return "未知"
  }
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}

function formatResultData(data: unknown): string {
  try {
    const serialized = JSON.stringify(data)
    return serialized.length > 240 ? `${serialized.slice(0, 240)}…` : serialized
  } catch {
    return "结果无法显示。"
  }
}

type ApprovalPreviewView = {
  pngUrl: string | null
  svgUrl: string | null
  width: number | null
  height: number | null
  canvasWidth: number | null
  canvasHeight: number | null
  fieldCount: number | null
  elementCount: number | null
}

function readPreviewNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** A preview URL counts only when it is non-empty: "" must not win over the artifact route. */
function readPreviewUrl(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null
}

function readApprovalPreview(
  preview: AssistantJsonObject | null | undefined,
  apiBasePath: string
): ApprovalPreviewView | null {
  if (preview === null || preview === undefined) {
    return null
  }
  const basePath = apiBasePath.replace(/\/+$/u, "")
  const artifactId = typeof preview.artifactId === "string" ? preview.artifactId : null
  const canvas =
    typeof preview.canvas === "object" && preview.canvas !== null && !Array.isArray(preview.canvas)
      ? (preview.canvas as AssistantJsonObject)
      : null
  const fields = Array.isArray(preview.fields) ? preview.fields : null
  const view: ApprovalPreviewView = {
    pngUrl:
      readPreviewUrl(preview.pngUrl) ??
      (artifactId ? `${basePath}/artifacts/${encodeURIComponent(artifactId)}/png` : null),
    svgUrl:
      readPreviewUrl(preview.svgUrl) ??
      (artifactId ? `${basePath}/artifacts/${encodeURIComponent(artifactId)}/svg` : null),
    width: readPreviewNumber(preview.width),
    height: readPreviewNumber(preview.height),
    canvasWidth: canvas === null ? null : readPreviewNumber(canvas.width),
    canvasHeight: canvas === null ? null : readPreviewNumber(canvas.height),
    fieldCount: fields === null ? null : fields.length,
    elementCount: readPreviewNumber(preview.elementCount),
  }
  return view.pngUrl === null && view.width === null && view.height === null ? null : view
}

export function AssistantApprovalCard({
  approval,
  busy = false,
  onConfirm,
  onRetry,
  onCancel,
  onReviewDraftChange,
  apiBasePath = "/api",
}: AssistantApprovalCardProps) {
  const isPending = approval.status === "pending"
  const result = approval.result
  const preview = readApprovalPreview(approval.preview, apiBasePath)
  const batch = approval.batch ?? null
  const canRetryNetlist =
    approval.status === "failed" &&
    approval.expiresAt > Date.now() &&
    batch?.kind === "netlist-candidates" &&
    onRetry !== undefined
  const [previewFailed, setPreviewFailed] = React.useState(false)
  React.useEffect(() => {
    if (batch?.kind !== "netlist-candidates") return
    const settled =
      approval.status === "cancelled" ||
      approval.status === "expired" ||
      (approval.status === "confirmed" && result !== undefined && result !== null)
    if (settled) clearNetlistReviewDraft(approval.id)
  }, [approval.id, approval.status, batch?.kind, result])
  // A batch carries its own rows; the artifact preview block would only repeat
  // "no preview" above them, so a batch shows the block only when there is
  // something to say about its own preview.
  const showPreview = batch === null ? isPending || preview !== null : preview !== null
  const hasPreviewImage = Boolean(preview?.pngUrl) && !previewFailed

  return (
    <Card className="border-primary/30 bg-primary/5" aria-label={`审批：${approval.title}`}>
      <CardContent className="grid gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="grid min-w-0 gap-1">
            <div className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheck className="size-4 text-primary" />
              <span className="truncate">{approval.title}</span>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">{approval.summary}</p>
          </div>
          <Badge variant={STATUS_VARIANTS[approval.status]}>{STATUS_LABELS[approval.status]}</Badge>
        </div>

        <div
          className={
            hasPreviewImage
              ? "grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(11rem,17rem)] sm:items-start"
              : "grid gap-3"
          }
          data-assistant-approval-preview={
            showPreview ? (preview ? "ready" : "fallback") : undefined
          }
        >
          <div className="grid min-w-0 content-start gap-2">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <dt>工具</dt>
              <dd className="min-w-0 break-all font-mono text-foreground">{approval.tool}</dd>
              {approval.target ? (
                <>
                  <dt>目标位置</dt>
                  <dd className="min-w-0 break-all text-foreground">{approval.target}</dd>
                </>
              ) : null}
              <dt>输入摘要</dt>
              <dd className="min-w-0 break-all font-mono text-foreground">
                {approval.inputDigest}
              </dd>
              {isPending ? (
                <>
                  <dt>有效期至</dt>
                  <dd className="flex items-center gap-1 text-foreground">
                    <Clock3 className="size-3" />
                    {formatExpiry(approval.expiresAt)}
                  </dd>
                </>
              ) : null}
            </dl>

            {showPreview && !hasPreviewImage ? (
              <div className="flex items-start gap-2 rounded-lg border border-dashed border-border/80 px-3 py-2 text-xs text-muted-foreground">
                <ImageOff className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  {preview
                    ? previewFailed
                      ? "预览图加载失败，artifact 可能已被清理；确认前请核对摘要与输入摘要。"
                      : "审批记录没有可用的预览图，仅显示已保存的尺寸信息。"
                    : "此审批没有预览 artifact。确认前请核对摘要与输入摘要。"}
                </span>
              </div>
            ) : null}

            {preview ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {preview.width !== null && preview.height !== null ? (
                  <span>
                    {preview.width} × {preview.height} dots
                  </span>
                ) : null}
                {preview.canvasWidth !== null && preview.canvasHeight !== null ? (
                  <span>
                    {preview.canvasWidth} × {preview.canvasHeight} mm
                  </span>
                ) : null}
                {preview.fieldCount !== null ? <span>{preview.fieldCount} 个字段</span> : null}
                {preview.elementCount !== null ? <span>{preview.elementCount} 个元素</span> : null}
                {preview.svgUrl ? (
                  <a
                    href={preview.svgUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    查看 SVG
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>

          {hasPreviewImage && preview?.pngUrl ? (
            <div className="overflow-hidden rounded-lg border border-border/70 bg-background">
              <img
                src={preview.pngUrl}
                alt={`${approval.title} 预览`}
                className="mx-auto h-auto max-h-44 w-full object-contain"
                loading="lazy"
                onError={() => setPreviewFailed(true)}
              />
            </div>
          ) : null}
        </div>

        {batch && (isPending || canRetryNetlist) ? (
          batch.kind === "netlist-candidates" ? (
            <AssistantNetlistApproval
              batch={batch}
              approvalId={approval.id}
              initialDraft={approval.reviewDraft ?? null}
              disabled={busy}
              retry={canRetryNetlist}
              onDraftChange={
                onReviewDraftChange ? (draft) => onReviewDraftChange(approval, draft) : undefined
              }
              onConfirm={(verdicts) =>
                canRetryNetlist ? onRetry?.(approval, verdicts) : onConfirm(approval, verdicts)
              }
              onCancel={canRetryNetlist ? undefined : () => onCancel(approval)}
            />
          ) : (
            <AssistantBatchApproval
              batch={batch}
              disabled={busy}
              onConfirm={(verdicts) => onConfirm(approval, verdicts)}
              onCancel={() => onCancel(approval)}
            />
          )
        ) : null}

        {isPending && batch === null ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => onConfirm(approval)}>
              <CheckCircle2 className="size-4" />
              <span>批准并保存</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onCancel(approval)}
            >
              <XCircle className="size-4" />
              <span>取消</span>
            </Button>
          </div>
        ) : null}

        {approval.status === "confirmed" && result ? (
          <Alert>
            <CheckCircle2 className="mt-0.5 size-4" />
            <AlertTitle>操作已完成</AlertTitle>
            <AlertDescription>
              <span className="break-all font-mono text-xs">
                {result.status === "ok"
                  ? formatResultData(result.data)
                  : `${result.code}：${result.message}`}
              </span>
            </AlertDescription>
          </Alert>
        ) : null}

        {approval.status === "failed" && result ? (
          <Alert variant="destructive">
            <AlertCircle className="mt-0.5 size-4" />
            <AlertTitle>操作失败</AlertTitle>
            <AlertDescription>
              {result.status === "error" ? `${result.code}：${result.message}` : "未知错误。"}
              {canRetryNetlist ? (
                <p className="mt-1">候选与编辑已保留，可修改后重新提交。</p>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {approval.status === "expired" ? (
          <p className="text-xs text-muted-foreground">
            审批已过期，未执行任何写入。请让助手重新生成候选后再确认。
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}
