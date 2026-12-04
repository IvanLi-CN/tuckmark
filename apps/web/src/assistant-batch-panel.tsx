import { AlertCircle, CheckCircle2, ClipboardPaste, Info, Rows3, Table2 } from "lucide-react"
import React from "react"

import {
  ASSISTANT_BATCH_MAX_ROWS,
  ASSISTANT_BATCH_PREVIEW_ROWS,
  type AssistantBatchApplyPayload,
  type AssistantBatchParseResult,
  type AssistantBatchTemplate,
  parseAssistantBatch,
} from "./assistant-batch.js"
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { Label } from "./components/ui/label.js"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select.js"
import { Textarea } from "./components/ui/textarea.js"

const ISSUE_LABELS: Record<string, string> = {
  missing: "缺失",
  duplicate: "重复",
  overlong: "超长",
  unknown: "未知字段",
}

type AssistantBatchPanelProps = {
  templates: readonly AssistantBatchTemplate[]
  defaultTemplateId: string | null
  onApply: ((payload: AssistantBatchApplyPayload) => void) | undefined
}

function issueSummary(result: AssistantBatchParseResult): string {
  const counts = new Map<string, number>()
  for (const issue of result.issues) {
    counts.set(issue.kind, (counts.get(issue.kind) ?? 0) + 1)
  }
  if (counts.size === 0) {
    return "未发现问题"
  }
  return [...counts.entries()]
    .map(([kind, count]) => `${ISSUE_LABELS[kind] ?? kind} ${count}`)
    .join(" · ")
}

export function AssistantBatchPanel({
  templates,
  defaultTemplateId,
  onApply,
}: AssistantBatchPanelProps) {
  const [selectedTemplateId, setSelectedTemplateId] = React.useState<string | null>(
    defaultTemplateId
  )
  const [text, setText] = React.useState("")
  const [result, setResult] = React.useState<AssistantBatchParseResult | null>(null)
  const [applied, setApplied] = React.useState(false)

  const activeTemplate =
    templates.find((template) => template.id === selectedTemplateId) ?? templates[0] ?? null

  const parse = React.useCallback(() => {
    if (!activeTemplate || text.trim().length === 0) {
      return
    }
    setResult(parseAssistantBatch(text, activeTemplate))
    setApplied(false)
  }, [activeTemplate, text])

  const apply = React.useCallback(() => {
    if (!result || !onApply) {
      return
    }
    onApply({
      templateId: result.templateId,
      rows: result.rows.map((row) => ({ values: row.values })),
    })
    setApplied(true)
  }, [onApply, result])

  if (templates.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-8 text-center">
        <div className="grid gap-2">
          <Rows3 className="mx-auto size-6 text-muted-foreground" />
          <p className="text-sm font-medium">当前没有可用的模板字段</p>
          <p className="text-xs leading-5 text-muted-foreground">
            先在模板页选择或创建模板，再回到助手批量录入数据。解析只在本机进行。
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto px-4 py-4">
      <Alert>
        <Info className="mt-0.5 size-4" />
        <AlertTitle>只在本机解析</AlertTitle>
        <AlertDescription>
          粘贴的文本或 CSV 不会发送到模型 provider。应用只填充模板批量表，不会打印或写入 DEVD
          模板与库存。
        </AlertDescription>
      </Alert>

      <div className="grid gap-1.5">
        <Label htmlFor="assistant-batch-template">目标模板</Label>
        <Select
          value={activeTemplate?.id}
          onValueChange={(value) => {
            setSelectedTemplateId(value)
            setResult(null)
            setApplied(false)
          }}
        >
          <SelectTrigger id="assistant-batch-template" aria-label="批量目标模板">
            <SelectValue placeholder="选择模板" />
          </SelectTrigger>
          <SelectContent>
            {templates.map((template) => (
              <SelectItem key={template.id} value={template.id}>
                {template.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {activeTemplate
            ? `字段：${activeTemplate.fields.map((field) => field.label).join(" · ")}`
            : "选择模板后读取字段。"}
        </p>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="assistant-batch-input">粘贴文本或 CSV</Label>
        <Textarea
          id="assistant-batch-input"
          className="min-h-32 resize-y font-mono text-xs"
          placeholder={"收件人,地址,追踪号\nKoha,Tokyo,TRK-001\nSora,Osaka,TRK-002"}
          value={text}
          onChange={(event) => {
            setText(event.currentTarget.value)
            setResult(null)
            setApplied(false)
          }}
        />
        <p className="text-xs text-muted-foreground">
          自动识别逗号、制表符、分号或竖线；首行可包含字段键或字段名作为表头。最多处理{" "}
          {ASSISTANT_BATCH_MAX_ROWS} 行。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={text.trim().length === 0 || activeTemplate === null}
          onClick={parse}
        >
          <ClipboardPaste className="size-4" />
          <span>解析预览</span>
        </Button>
        {result ? (
          <span className="text-xs text-muted-foreground">
            {result.totalRows} 行 · {result.delimiterLabel}分隔 ·{" "}
            {result.hasHeader ? "已识别表头" : "无表头"}
          </span>
        ) : null}
      </div>

      {result ? (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={result.issues.length === 0 ? "secondary" : "outline"}>
              {issueSummary(result)}
            </Badge>
            {result.truncated ? (
              <Badge variant="outline">仅前 {ASSISTANT_BATCH_MAX_ROWS} 行</Badge>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <span className="flex items-center gap-2 text-xs font-medium">
              <Table2 className="size-3.5" />
              字段映射
            </span>
            <ul className="grid gap-1 rounded-lg border border-border/70 p-2 text-xs">
              {result.columns.map((column) => {
                const field = result.fields.find((entry) => entry.key === column.fieldKey)
                return (
                  <li
                    key={`${column.index}-${column.header}`}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <code className="font-mono text-foreground">
                      {column.header || `第 ${column.index + 1} 列`}
                    </code>
                    <span className="text-muted-foreground">→</span>
                    {field ? (
                      <span className="text-foreground">
                        {field.label}（{field.key}）
                      </span>
                    ) : (
                      <span className="text-destructive">忽略：未知字段</span>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>

          {result.issues.length > 0 ? (
            <div className="grid gap-1.5">
              <span className="flex items-center gap-2 text-xs font-medium">
                <AlertCircle className="size-3.5 text-destructive" />
                问题（{result.issues.length}）
              </span>
              <ul className="grid max-h-40 gap-1 overflow-y-auto rounded-lg border border-border/70 p-2 text-xs">
                {result.issues.slice(0, 30).map((issue) => (
                  <li key={issue.message}>
                    <Badge variant="outline" className="mr-2">
                      {ISSUE_LABELS[issue.kind] ?? issue.kind}
                    </Badge>
                    <span className="text-muted-foreground">{issue.message}</span>
                  </li>
                ))}
                {result.issues.length > 30 ? (
                  <li className="text-muted-foreground">
                    还有 {result.issues.length - 30} 条问题未显示。
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}

          <div className="grid gap-1.5">
            <span className="text-xs font-medium">
              预览前 {Math.min(ASSISTANT_BATCH_PREVIEW_ROWS, result.previewRows.length)} 行，共{" "}
              {result.totalRows} 行
            </span>
            <div className="overflow-x-auto rounded-lg border border-border/70">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 font-medium">#</th>
                    {result.fields.map((field) => (
                      <th key={field.key} className="px-2 py-1.5 font-medium">
                        {field.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.previewRows.map((row) => (
                    <tr key={row.index} className="border-t border-border/60">
                      <td className="px-2 py-1.5 text-muted-foreground">{row.index}</td>
                      {result.fields.map((field) => {
                        const value = row.values[field.key] ?? ""
                        const overlong = row.issues.some(
                          (issue) => issue.kind === "overlong" && issue.fieldKey === field.key
                        )
                        const missing = row.issues.some(
                          (issue) => issue.kind === "missing" && issue.fieldKey === field.key
                        )
                        return (
                          <td
                            key={field.key}
                            className={
                              missing
                                ? "px-2 py-1.5 text-destructive"
                                : overlong
                                  ? "px-2 py-1.5 text-amber-600 dark:text-amber-400"
                                  : "px-2 py-1.5"
                            }
                          >
                            {value || (missing ? "缺失" : "—")}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={!onApply || applied || result.rows.length === 0}
              onClick={apply}
            >
              <Rows3 className="size-4" />
              <span>{applied ? "已应用到批量表" : "应用到批量表"}</span>
            </Button>
            {applied ? (
              <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
                <CheckCircle2 className="size-3.5 text-primary" />
                已填充 {result.rows.length} 行，未触发打印或 DEVD 写入。
              </span>
            ) : null}
            {onApply === undefined ? (
              <span className="text-xs text-muted-foreground">当前页面没有批量表。</span>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            应用会替换当前批量表的行；不会触发打印，也不会写入 DEVD 模板或库存。
          </p>
        </div>
      ) : null}
    </div>
  )
}
