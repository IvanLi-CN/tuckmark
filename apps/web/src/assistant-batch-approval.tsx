import type {
  AssistantApprovalBatch,
  AssistantApprovalItem,
  AssistantApprovalItemDecision,
  AssistantApprovalItemVerdict,
} from "@tuckmark/assistant"
import { Check, ChevronDown, ListChecks, Maximize2, RotateCcw, X } from "lucide-react"
import React from "react"

import { tallyVerdicts } from "./assistant-browser/approval-batch.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog.js"

type Decision = AssistantApprovalItemDecision

type Draft = {
  decision: Decision
  reason: string
}

/** Two surfaces render the same triage state: the card and the full view. */
type BatchView = "compact" | "full"

const DECISIONS: readonly Decision[] = ["add", "skip", "problem"]

const DECISION_LABELS: Record<Decision, string> = {
  add: "添加",
  skip: "跳过",
  problem: "有问题",
}

const DECISION_VARIANTS: Record<Decision, "default" | "secondary" | "outline"> = {
  add: "default",
  skip: "secondary",
  problem: "outline",
}

/** At this many rows the stacked card layout stops being scannable. */
const TABLE_LAYOUT_MIN_ITEMS = 6

const FIELD_LIST_CLASS = "grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[11px]"

export type AssistantBatchApprovalProps = {
  batch: Extract<AssistantApprovalBatch, { kind: "inventory-import" }>
  disabled?: boolean
  onConfirm: (verdicts: readonly AssistantApprovalItemVerdict[]) => void
  onCancel: () => void
}

function isFormField(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
}

/**
 * Row ids key the per-row drafts, so a repeated id makes two rows share one
 * decision. The writer refuses such a batch; the card has to say so instead of
 * letting the user triage rows that will never be written.
 */
function firstDuplicateItemId(items: readonly AssistantApprovalItem[]): string | null {
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(item.id)) return item.id
    seen.add(item.id)
  }
  return null
}

/**
 * Triage state for one batch write.
 *
 * The compact card and the full view are two renderings of the same state, so a
 * decision taken in either one survives opening or closing the other, and only
 * the surface the user is on keeps its own row and reason refs for focus.
 */
function useBatchApproval(
  items: readonly AssistantApprovalItem[],
  disabled: boolean,
  onConfirm: (verdicts: readonly AssistantApprovalItemVerdict[]) => void
) {
  const [drafts, setDrafts] = React.useState<Record<string, Draft>>({})
  const [cursor, setCursor] = React.useState(0)
  /**
   * One confirmation per approval: the caller owns `disabled`, but a double
   * click or two Cmd/Ctrl+Enter presses can land before that prop updates.
   */
  const submittedRef = React.useRef(false)
  const [expanded, setExpanded] = React.useState<string | null>(null)
  const [pendingReason, setPendingReason] = React.useState<{
    view: BatchView
    itemId: string
  } | null>(null)
  const rowRefs = React.useRef<Record<BatchView, Array<HTMLButtonElement | null>>>({
    compact: [],
    full: [],
  })
  const reasonRefs = React.useRef<Record<BatchView, Record<string, HTMLInputElement | null>>>({
    compact: {},
    full: {},
  })

  const verdicts = React.useMemo(
    () =>
      items.map((item): AssistantApprovalItemVerdict => {
        const draft = drafts[item.id]
        const decision = draft?.decision ?? "add"
        const reason = draft?.reason.trim() ?? ""
        // The draft keeps a typed reason so toggling back to "problem" restores
        // it, but an add row never reports a reason: sending one would describe
        // a decision the row does not carry.
        return {
          itemId: item.id,
          decision,
          reason: decision === "add" || reason.length === 0 ? null : reason,
        }
      }),
    [drafts, items]
  )

  const tally = tallyVerdicts(items, verdicts)

  React.useEffect(() => {
    if (pendingReason === null) {
      return
    }
    reasonRefs.current[pendingReason.view][pendingReason.itemId]?.focus()
    setPendingReason(null)
  }, [pendingReason])

  const focusRow = React.useCallback(
    (view: BatchView, index: number) => {
      const next = Math.max(0, Math.min(items.length - 1, index))
      setCursor(next)
      rowRefs.current[view][next]?.focus()
    },
    [items.length]
  )

  const mark = React.useCallback(
    (view: BatchView, index: number, decision: Decision) => {
      const item = items[index]
      if (!item) {
        return
      }
      setDrafts((current) => ({
        ...current,
        [item.id]: { decision, reason: current[item.id]?.reason ?? "" },
      }))
      setCursor(index)
      if (decision === "problem") {
        // A problem row is only useful with its reason, so the input takes
        // focus as soon as the row is marked.
        setExpanded(item.id)
        setPendingReason({ view, itemId: item.id })
      }
    },
    [items]
  )

  const submit = React.useCallback(() => {
    if (disabled || submittedRef.current) {
      return
    }
    submittedRef.current = true
    onConfirm(verdicts)
  }, [disabled, onConfirm, verdicts])

  // The latch only covers one attempt. A failed confirm re-enables the card,
  // and a new batch may reuse this instance: leaving the flag set made every
  // later click and Cmd/Ctrl+Enter a silent no-op.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the latch is a ref, so the effect body reads neither value; it must still re-run when the card is handed back or a new batch arrives.
  React.useEffect(() => {
    submittedRef.current = false
  }, [disabled, items])

  const resetAll = React.useCallback(() => {
    setDrafts((current) => {
      const next: Record<string, Draft> = {}
      for (const item of items) {
        next[item.id] = { decision: "add", reason: current[item.id]?.reason ?? "" }
      }
      return next
    })
  }, [items])

  const setReason = (itemId: string, decision: Decision, reason: string) => {
    setDrafts((current) => ({
      ...current,
      [itemId]: { decision: current[itemId]?.decision ?? decision, reason },
    }))
  }

  const toggleExpanded = (itemId: string) => {
    setExpanded((current) => (current === itemId ? null : itemId))
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, view: BatchView) => {
    // Buttons and inputs are disabled once the approval is running; shortcuts
    // must not keep changing a decision that was already submitted.
    if (disabled) {
      return
    }
    // A Chinese IME reports Enter/Escape while committing a candidate. Acting on
    // those would move the cursor and swallow the commit.
    if (event.nativeEvent.isComposing) {
      return
    }
    if (event.metaKey || event.ctrlKey) {
      if (event.key === "Enter") {
        event.preventDefault()
        submit()
      }
      return
    }
    // Row actions belong to the row the user is actually on; tabbing to a
    // control sets the cursor before any key reaches this handler.
    const active =
      event.target instanceof HTMLElement ? event.target.closest("[data-row-index]") : null
    const activeIndex = Number(active?.getAttribute("data-row-index") ?? Number.NaN)
    if (Number.isInteger(activeIndex) && activeIndex >= 0 && activeIndex !== cursor) {
      setCursor(activeIndex)
    }
    const index = Number.isInteger(activeIndex) && activeIndex >= 0 ? activeIndex : cursor
    if (isFormField(event.target)) {
      if (event.key === "Escape") {
        event.preventDefault()
        focusRow(view, index)
      } else if (event.key === "Enter") {
        event.preventDefault()
        focusRow(view, index + 1)
      }
      return
    }
    if (event.target instanceof HTMLButtonElement && (event.key === "Enter" || event.key === " ")) {
      // Space and Enter belong to the focused button.
      return
    }
    switch (event.key) {
      case "ArrowDown":
      case "j":
        focusRow(view, index + 1)
        break
      case "ArrowUp":
      case "k":
        focusRow(view, index - 1)
        break
      case "1":
      case "a":
        mark(view, index, "add")
        break
      case "2":
      case "s":
        mark(view, index, "skip")
        break
      case "3":
      case "p":
        mark(view, index, "problem")
        break
      case "r": {
        const item = items[index]
        if (item) {
          // A row marked add has no reason input, so `r` would be a silent no-op
          // there: attaching a reason means flagging the row.
          const current = drafts[item.id]?.decision
          mark(view, index, current === undefined || current === "add" ? "problem" : current)
          setPendingReason({ view, itemId: item.id })
        }
        break
      }
      default:
        return
    }
    event.preventDefault()
  }

  return {
    drafts,
    cursor,
    expanded,
    verdicts,
    tally,
    setCursor,
    mark,
    setReason,
    resetAll,
    submit,
    toggleExpanded,
    handleKeyDown,
    rowRef: (view: BatchView, index: number) => (node: HTMLButtonElement | null) => {
      rowRefs.current[view][index] = node
    },
    reasonRef: (view: BatchView, itemId: string) => (node: HTMLInputElement | null) => {
      reasonRefs.current[view][itemId] = node
    },
  }
}

type BatchApprovalState = ReturnType<typeof useBatchApproval>

function TallyLine({
  itemCount,
  source,
  tally,
}: {
  itemCount: number
  source: string | null
  tally: BatchApprovalState["tally"]
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
      <span className="flex items-center gap-1.5 font-medium text-foreground">
        <ListChecks className="size-3.5 text-primary" />
        {itemCount} 项待确认{source ? ` · ${source}` : ""}
      </span>
      {/* The counts change on every decision; only a polite live region
          tells a keyboard or screen-reader user about the new totals. */}
      <span
        className="text-muted-foreground"
        data-assistant-batch-tally="true"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        添加 <strong className="text-foreground">{tally.add}</strong> · 跳过{" "}
        <strong className="text-foreground">{tally.skip}</strong> · 有问题{" "}
        <strong className="text-foreground">{tally.problem}</strong>
      </span>
    </div>
  )
}

function DecisionButtons({
  index,
  decision,
  dense,
  disabled,
  onMark,
}: {
  index: number
  decision: Decision
  dense: boolean
  disabled: boolean
  onMark: (decision: Decision) => void
}) {
  return (
    // The three labels never wrap: a wrapped group used to grow the row.
    <div className="flex flex-nowrap items-center gap-1" data-assistant-batch-actions="true">
      {DECISIONS.map((value) => (
        <Button
          key={value}
          type="button"
          size="sm"
          variant={decision === value ? "default" : "outline"}
          className={`shrink-0 ${dense ? "h-5 px-1 text-[10px]" : "h-7 px-2 text-xs"}`}
          aria-pressed={decision === value}
          aria-label={`第 ${index + 1} 项标记为${DECISION_LABELS[value]}`}
          disabled={disabled}
          onClick={() => onMark(value)}
        >
          {DECISION_LABELS[value]}
        </Button>
      ))}
    </div>
  )
}

function ReasonInput({
  inputRef,
  index,
  decision,
  value,
  disabled,
  onChange,
}: {
  inputRef: (node: HTMLInputElement | null) => void
  index: number
  decision: Decision
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      disabled={disabled}
      aria-label={`第 ${index + 1} 项理由`}
      placeholder={
        decision === "problem" ? "哪里有问题？例如封装与型号不符（选填）" : "跳过原因（选填）"
      }
      className="h-7 w-full rounded-md border border-input bg-background px-2 text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  )
}

function FieldList({ item, className }: { item: AssistantApprovalItem; className: string }) {
  return (
    <dl className={className}>
      {Object.entries(item.fields).map(([key, value]) => (
        <React.Fragment key={key}>
          <dt className="text-muted-foreground">{key}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  )
}

function ShortcutHint() {
  const keys = [
    ["↑/↓", "换行"],
    ["1", "添加"],
    ["2", "跳过"],
    ["3", "有问题"],
    ["r", "理由"],
    ["⌘/Ctrl+Enter", "提交"],
  ] as const
  return (
    <p className="text-[10px] leading-4 text-muted-foreground">
      跳过与有问题的行不会写入，理由会随审批结果交给助手。快捷键：
      {keys.map(([key, label]) => (
        <React.Fragment key={key}>
          <kbd className="mx-0.5 rounded border border-border px-1">{key}</kbd>
          {label} ·{" "}
        </React.Fragment>
      ))}
    </p>
  )
}

/**
 * Per-row triage of a batch write.
 *
 * Every row starts as "add", so a plain confirm keeps the whole batch, and the
 * shortcuts let a user clear a long import without reaching for the mouse:
 * arrows or j/k move the row cursor, 1/2/3 mark add/skip/problem, r edits the
 * optional reason, and Cmd/Ctrl+Enter submits.
 *
 * The card stays compact on purpose: rows carry a label and a detail, and the
 * full view opens the same rows with every field that will be written.
 * Short batches stay as stacked cards; past five rows the same rows render as
 * a table so the list stays scannable.
 */
export function AssistantBatchApproval({
  batch,
  disabled = false,
  onConfirm,
  onCancel,
}: AssistantBatchApprovalProps) {
  const items = batch.items
  const state = useBatchApproval(items, disabled, onConfirm)
  const [fullOpen, setFullOpen] = React.useState(false)
  const usesTable = items.length >= TABLE_LAYOUT_MIN_ITEMS
  const duplicateRowId = firstDuplicateItemId(items)

  const decisionOf = (item: AssistantApprovalItem): Decision =>
    state.drafts[item.id]?.decision ?? "add"
  const reasonOf = (item: AssistantApprovalItem): string => state.drafts[item.id]?.reason ?? ""

  const labelButton = (item: AssistantApprovalItem, index: number, dense: boolean) => (
    <button
      ref={state.rowRef("compact", index)}
      type="button"
      aria-expanded={state.expanded === item.id}
      aria-label={`第 ${index + 1} 项：${item.label}，展开字段`}
      title={item.label}
      disabled={disabled}
      onClick={() => {
        state.setCursor(index)
        state.toggleExpanded(item.id)
      }}
      className={
        dense ? "flex w-full min-w-0 items-center gap-1 text-left" : "min-w-0 flex-1 text-left"
      }
    >
      <span className="flex min-w-0 flex-1 items-center gap-1">
        <span
          className={
            dense
              ? "line-clamp-2 text-[11px] font-medium leading-snug break-words"
              : "truncate text-xs font-medium"
          }
        >
          {item.label}
        </span>
        <ChevronDown
          className={`size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${
            state.expanded === item.id ? "rotate-180" : ""
          }`}
        />
      </span>
      {item.detail ? (
        <span
          className={
            dense
              ? "block truncate text-[10px] text-muted-foreground"
              : "block truncate text-[11px] text-muted-foreground"
          }
        >
          {item.detail}
        </span>
      ) : null}
    </button>
  )

  return (
    <>
      <div
        role="toolbar"
        aria-orientation="vertical"
        aria-label="批量审批逐项确认"
        onKeyDown={(event) => state.handleKeyDown(event, "compact")}
        className="grid min-w-0 gap-2"
        data-assistant-approval-batch={batch.kind}
        data-assistant-batch-cursor={state.cursor}
        data-assistant-batch-surface="compact"
      >
        <TallyLine itemCount={items.length} source={batch.source} tally={state.tally} />
        {duplicateRowId === null ? null : (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive"
          >
            这批数据存在重复的行标识（{duplicateRowId}
            ），逐项决定会互相覆盖，写入会被拒绝；请让助手重新整理这一批。
          </p>
        )}

        {usesTable ? (
          <div
            className="max-h-[26rem] overflow-auto rounded-lg border border-border/60 bg-background/40"
            data-assistant-batch-layout="table"
          >
            <table className="w-full table-fixed border-collapse text-[11px]">
              <colgroup>
                <col className="w-6" />
                <col />
                <col className="w-[7.5rem]" />
              </colgroup>
              <thead className="sticky top-0 z-10 bg-card text-left text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5 font-medium">#</th>
                  <th className="px-2 py-1.5 font-medium">物料</th>
                  <th className="px-2 py-1.5 font-medium">处理</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, index) => {
                  const decision = decisionOf(item)
                  return (
                    <React.Fragment key={item.id}>
                      <tr
                        data-row-index={index}
                        data-row-decision={decision}
                        onFocusCapture={() => state.setCursor(index)}
                        className={`border-t border-border/50 align-top ${
                          index === state.cursor ? "bg-accent/30" : ""
                        }`}
                      >
                        <td className="px-2 py-1.5 text-right font-mono text-muted-foreground">
                          {index + 1}
                        </td>
                        <td className="min-w-0 px-2 py-1.5">{labelButton(item, index, true)}</td>
                        <td className="px-2 py-1.5">
                          <DecisionButtons
                            index={index}
                            decision={decision}
                            dense
                            disabled={disabled}
                            onMark={(next) => state.mark("compact", index, next)}
                          />
                        </td>
                      </tr>
                      {decision === "add" ? null : (
                        <tr data-row-index={index}>
                          <td />
                          <td colSpan={2} className="px-2 pb-1.5">
                            <ReasonInput
                              inputRef={state.reasonRef("compact", item.id)}
                              index={index}
                              decision={decision}
                              value={reasonOf(item)}
                              disabled={disabled}
                              onChange={(value) => state.setReason(item.id, decision, value)}
                            />
                          </td>
                        </tr>
                      )}
                      {state.expanded === item.id ? (
                        <tr>
                          <td />
                          <td colSpan={2} className="px-2 pb-2">
                            <FieldList item={item} className={FIELD_LIST_CLASS} />
                          </td>
                        </tr>
                      ) : null}
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="grid max-h-[22rem] gap-1.5 overflow-y-auto pr-1">
            {items.map((item, index) => {
              const decision = decisionOf(item)
              return (
                <li
                  key={item.id}
                  data-row-index={index}
                  data-row-decision={decision}
                  onFocusCapture={() => state.setCursor(index)}
                  className={`grid min-w-0 gap-1.5 rounded-lg border px-2.5 py-2 ${
                    index === state.cursor
                      ? "border-ring/70 bg-background"
                      : "border-border/60 bg-background/40"
                  }`}
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <span className="mt-1 w-4 shrink-0 text-right font-mono text-[11px] text-muted-foreground">
                      {index + 1}
                    </span>
                    {labelButton(item, index, false)}
                    <Badge variant={DECISION_VARIANTS[decision]} className="shrink-0">
                      {DECISION_LABELS[decision]}
                    </Badge>
                  </div>

                  <div className="pl-6">
                    <DecisionButtons
                      index={index}
                      decision={decision}
                      dense={false}
                      disabled={disabled}
                      onMark={(next) => state.mark("compact", index, next)}
                    />
                  </div>

                  {decision === "add" ? null : (
                    <div className="pl-6" data-row-index={index}>
                      <ReasonInput
                        inputRef={state.reasonRef("compact", item.id)}
                        index={index}
                        decision={decision}
                        value={reasonOf(item)}
                        disabled={disabled}
                        onChange={(value) => state.setReason(item.id, decision, value)}
                      />
                    </div>
                  )}

                  {state.expanded === item.id ? (
                    <div className="pl-6">
                      <FieldList item={item} className={FIELD_LIST_CLASS} />
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={disabled} onClick={state.submit}>
            <Check className="size-4" />
            <span>
              {state.tally.add === 0 ? "提交（不写入）" : `确认导入 ${state.tally.add} 项`}
            </span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={state.resetAll}
          >
            <RotateCcw className="size-4" />
            <span>全部添加</span>
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onCancel}>
            <X className="size-4" />
            <span>取消</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ml-auto h-7 px-2 text-xs text-primary hover:text-primary"
            data-assistant-batch-open-full="true"
            onClick={() => setFullOpen(true)}
          >
            <Maximize2 className="size-3.5" />
            <span>完整视图</span>
          </Button>
        </div>

        <ShortcutHint />
      </div>

      {/* A sibling in the React tree, not a child of the handler above: a portal
        still bubbles React events to its ancestors, so nesting the dialog there
        sent every dialog key to the compact surface and acted on rows behind
        the modal. */}
      <Dialog open={fullOpen} onOpenChange={setFullOpen}>
        <DialogContent
          className="grid max-h-[min(88dvh,56rem)] w-[min(1120px,calc(100vw-2rem))] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0"
          data-assistant-batch-dialog="true"
        >
          <DialogHeader className="border-b border-border/70 px-5 py-4">
            <DialogTitle className="flex items-center gap-2">
              <ListChecks className="size-4 text-primary" />
              完整批量审批
            </DialogTitle>
            <DialogDescription>
              {items.length} 项待确认{batch.source ? ` · ${batch.source}` : ""}
              ，每行列出将写入的全部字段。卡片里的标记与这里的标记是同一份草稿。
            </DialogDescription>
          </DialogHeader>

          <div
            role="toolbar"
            aria-orientation="vertical"
            aria-label="完整批量审批逐项确认"
            onKeyDown={(event) => state.handleKeyDown(event, "full")}
            className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-3 px-5 py-4"
            data-assistant-batch-surface="full"
          >
            <TallyLine itemCount={items.length} source={batch.source} tally={state.tally} />

            <div
              className="max-h-full min-h-0 overflow-auto rounded-lg border border-border/60 bg-background/40"
              data-assistant-batch-layout="full"
            >
              <table className="w-full min-w-[44rem] table-fixed border-collapse text-xs">
                <colgroup>
                  <col className="w-10" />
                  <col className="w-[16rem]" />
                  <col />
                  <col className="w-[11rem]" />
                </colgroup>
                <thead className="sticky top-0 z-10 bg-card text-left text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">#</th>
                    <th className="px-3 py-2 font-medium">物料</th>
                    <th className="px-3 py-2 font-medium">写入字段</th>
                    <th className="px-3 py-2 font-medium">处理</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, index) => {
                    const decision = decisionOf(item)
                    return (
                      <React.Fragment key={item.id}>
                        <tr
                          data-row-index={index}
                          data-row-decision={decision}
                          onFocusCapture={() => state.setCursor(index)}
                          className={`border-t border-border/50 align-top ${
                            index === state.cursor ? "bg-accent/30" : ""
                          }`}
                        >
                          <td className="px-3 py-2 text-right font-mono text-muted-foreground">
                            {index + 1}
                          </td>
                          <td className="min-w-0 px-3 py-2">
                            <button
                              ref={state.rowRef("full", index)}
                              type="button"
                              aria-label={`第 ${index + 1} 项：${item.label}`}
                              title={item.label}
                              disabled={disabled}
                              onClick={() => state.setCursor(index)}
                              className="flex w-full min-w-0 items-start gap-1 text-left"
                            >
                              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="text-xs font-medium break-words">
                                  {item.label}
                                </span>
                                {item.detail ? (
                                  <span className="text-[11px] text-muted-foreground">
                                    {item.detail}
                                  </span>
                                ) : null}
                              </span>
                            </button>
                          </td>
                          <td className="min-w-0 px-3 py-2">
                            <FieldList item={item} className={FIELD_LIST_CLASS} />
                          </td>
                          <td className="px-3 py-2">
                            <DecisionButtons
                              index={index}
                              decision={decision}
                              dense={false}
                              disabled={disabled}
                              onMark={(next) => state.mark("full", index, next)}
                            />
                          </td>
                        </tr>
                        {decision === "add" ? null : (
                          <tr data-row-index={index}>
                            <td />
                            <td colSpan={3} className="px-3 pb-2">
                              <ReasonInput
                                inputRef={state.reasonRef("full", item.id)}
                                index={index}
                                decision={decision}
                                value={reasonOf(item)}
                                disabled={disabled}
                                onChange={(value) => state.setReason(item.id, decision, value)}
                              />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" disabled={disabled} onClick={state.submit}>
                  <Check className="size-4" />
                  <span>
                    {state.tally.add === 0 ? "提交（不写入）" : `确认导入 ${state.tally.add} 项`}
                  </span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={state.resetAll}
                >
                  <RotateCcw className="size-4" />
                  <span>全部添加</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={onCancel}
                >
                  <X className="size-4" />
                  <span>取消</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => setFullOpen(false)}
                >
                  <span>收起</span>
                </Button>
              </div>
              <ShortcutHint />
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
