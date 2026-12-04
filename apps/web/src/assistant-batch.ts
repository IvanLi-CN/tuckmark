/**
 * Deterministic batch intake for the assistant panel.
 *
 * Parsing stays in the browser: pasted rows are never sent to the model
 * provider, and applying a result only fills the template workspace batch
 * table. There is no print or DEVD write path here.
 */

export type AssistantBatchField = {
  key: string
  label: string
  required: boolean
  multiline?: boolean
}

export type AssistantBatchTemplate = {
  id: string
  name: string
  fields: readonly AssistantBatchField[]
}

export type AssistantBatchIssueKind = "missing" | "duplicate" | "overlong" | "unknown"

export type AssistantBatchIssue = {
  kind: AssistantBatchIssueKind
  /** 1-based data row number; `null` for a column-level issue. */
  row: number | null
  /** 1-based column number; `null` for a row-level issue. */
  column: number | null
  fieldKey: string | null
  message: string
}

export type AssistantBatchColumn = {
  index: number
  header: string
  fieldKey: string | null
}

export type AssistantBatchRow = {
  /** 1-based data row number, after the optional header. */
  index: number
  values: Record<string, string>
  issues: readonly AssistantBatchIssue[]
}

export type AssistantBatchParseResult = {
  templateId: string
  templateName: string
  delimiter: string
  delimiterLabel: string
  hasHeader: boolean
  fields: readonly AssistantBatchField[]
  columns: readonly AssistantBatchColumn[]
  rows: readonly AssistantBatchRow[]
  previewRows: readonly AssistantBatchRow[]
  totalRows: number
  issues: readonly AssistantBatchIssue[]
  truncated: boolean
}

export type AssistantBatchParseOptions = {
  /** Force header handling; omit to auto-detect from the first row. */
  hasHeader?: boolean
  delimiter?: string
}

export type AssistantBatchApplyPayload = {
  templateId: string
  rows: readonly { values: Record<string, string> }[]
}

export const ASSISTANT_BATCH_PREVIEW_ROWS = 5
export const ASSISTANT_BATCH_MAX_ROWS = 500
export const ASSISTANT_BATCH_MAX_VALUE_LENGTH = 120
export const ASSISTANT_BATCH_MAX_MULTILINE_LENGTH = 500

const DELIMITER_LABELS: Record<string, string> = {
  ",": "逗号",
  "\t": "制表符",
  ";": "分号",
  "|": "竖线",
}

const DELIMITERS = [",", "\t", ";", "|"] as const

const EMPTY_VALUE_TOKENS: Record<string, true> = {
  "": true,
  "-": true,
  "—": true,
  "–": true,
  "n/a": true,
  na: true,
  null: true,
  none: true,
  nil: true,
  无: true,
  空: true,
  未填: true,
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/gu, " ")
}

function normalizeCell(value: string): string {
  const trimmed = value.trim()
  return EMPTY_VALUE_TOKENS[normalizeToken(trimmed)] === true ? "" : trimmed
}

function fieldForColumn(header: string, fields: readonly AssistantBatchField[]) {
  const normalized = normalizeToken(header)
  if (normalized.length === 0) {
    return undefined
  }
  return fields.find(
    (field) =>
      normalizeToken(field.key) === normalized || normalizeToken(field.label) === normalized
  )
}

/** Split one pasted block into rows. Handles quoted cells and embedded newlines. */
export function tokenizeAssistantBatch(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] as string
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        cell += character
      }
      continue
    }
    if (character === '"' && cell.trim().length === 0) {
      cell = ""
      quoted = true
      continue
    }
    if (character === delimiter) {
      row.push(cell)
      cell = ""
      continue
    }
    if (character === "\r") {
      continue
    }
    if (character === "\n") {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
      continue
    }
    cell += character
  }
  row.push(cell)
  rows.push(row)
  return rows.filter((entry) => entry.some((value) => value.trim().length > 0))
}

/** Pick the delimiter with the most unquoted occurrences on the first line. */
export function detectAssistantBatchDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/u).find((line) => line.trim().length > 0) ?? ""
  let best: string = ","
  let bestCount = 0
  for (const delimiter of DELIMITERS) {
    let count = 0
    let quoted = false
    for (const character of firstLine) {
      if (character === '"') {
        quoted = !quoted
      } else if (!quoted && character === delimiter) {
        count += 1
      }
    }
    if (count > bestCount) {
      best = delimiter
      bestCount = count
    }
  }
  return best
}

function detectHeader(
  firstRow: readonly string[],
  fields: readonly AssistantBatchField[]
): boolean {
  const cells = firstRow.filter((cell) => cell.trim().length > 0)
  if (cells.length === 0) {
    return false
  }
  const matches = cells.filter((cell) => fieldForColumn(cell, fields) !== undefined).length
  return matches > 0 && matches * 2 >= cells.length
}

function valueLimit(field: AssistantBatchField): number {
  return field.multiline === true
    ? ASSISTANT_BATCH_MAX_MULTILINE_LENGTH
    : ASSISTANT_BATCH_MAX_VALUE_LENGTH
}

export function parseAssistantBatch(
  text: string,
  template: AssistantBatchTemplate,
  options: AssistantBatchParseOptions = {}
): AssistantBatchParseResult {
  const delimiter = options.delimiter ?? detectAssistantBatchDelimiter(text)
  const matrix = tokenizeAssistantBatch(text, delimiter)
  const firstRow = matrix[0] ?? []
  const hasHeader = options.hasHeader ?? detectHeader(firstRow, template.fields)
  const dataRows = hasHeader ? matrix.slice(1) : matrix

  const columnCount = matrix.reduce((max, row) => Math.max(max, row.length), 0)
  const usedFieldKeys = new Set<string>()
  const columns: AssistantBatchColumn[] = []
  const columnIssues: AssistantBatchIssue[] = []

  for (let index = 0; index < columnCount; index += 1) {
    const rawHeader = (hasHeader ? firstRow[index] : undefined)?.trim() ?? ""
    let field = hasHeader ? fieldForColumn(rawHeader, template.fields) : template.fields[index]
    let header = rawHeader
    if (!hasHeader) {
      header = field?.label ?? `第 ${index + 1} 列`
    }
    if (field !== undefined && usedFieldKeys.has(field.key)) {
      columnIssues.push({
        kind: "unknown",
        row: null,
        column: index + 1,
        fieldKey: field.key,
        message: `第 ${index + 1} 列与前面的列重复映射到字段「${field.label}」，已忽略。`,
      })
      field = undefined
    }
    if (field !== undefined) {
      usedFieldKeys.add(field.key)
    } else if (hasHeader && rawHeader.length > 0) {
      columnIssues.push({
        kind: "unknown",
        row: null,
        column: index + 1,
        fieldKey: null,
        message: `未知列「${rawHeader}」，当前模板没有对应字段，已忽略。`,
      })
    }
    columns.push({ index, header, fieldKey: field?.key ?? null })
  }

  const missingFields = template.fields.filter((field) => !usedFieldKeys.has(field.key))
  for (const field of missingFields) {
    if (field.required) {
      columnIssues.push({
        kind: "missing",
        row: null,
        column: null,
        fieldKey: field.key,
        message: `必填字段「${field.label}」没有任何列映射，所有行都会缺失。`,
      })
    }
  }

  const rows: AssistantBatchRow[] = []
  const rowIssues: AssistantBatchIssue[] = []
  const seen = new Map<string, number>()
  let truncated = false

  for (const [offset, cells] of dataRows.entries()) {
    if (rows.length >= ASSISTANT_BATCH_MAX_ROWS) {
      truncated = true
      break
    }
    const index = offset + 1
    const values: Record<string, string> = Object.fromEntries(
      template.fields.map((field) => [field.key, ""])
    )
    for (const column of columns) {
      if (column.fieldKey === null) {
        continue
      }
      values[column.fieldKey] = normalizeCell(cells[column.index] ?? "")
    }

    const issues: AssistantBatchIssue[] = []
    for (const field of template.fields) {
      const value = values[field.key] ?? ""
      if (field.required && value.length === 0) {
        issues.push({
          kind: "missing",
          row: index,
          column: null,
          fieldKey: field.key,
          message: `第 ${index} 行缺少必填字段「${field.label}」。`,
        })
      }
      const limit = valueLimit(field)
      if (value.length > limit) {
        issues.push({
          kind: "overlong",
          row: index,
          column: null,
          fieldKey: field.key,
          message: `第 ${index} 行的「${field.label}」有 ${value.length} 个字符，超过 ${limit} 字符上限。`,
        })
      }
    }

    const signature = template.fields.map((field) => values[field.key] ?? "").join("\u0000")
    const hasValue = template.fields.some((field) => (values[field.key] ?? "").length > 0)
    const previous = seen.get(signature)
    if (hasValue && previous !== undefined) {
      issues.push({
        kind: "duplicate",
        row: index,
        column: null,
        fieldKey: null,
        message: `第 ${index} 行与第 ${previous} 行完全重复。`,
      })
    } else if (hasValue) {
      seen.set(signature, index)
    }

    rowIssues.push(...issues)
    rows.push({ index, values, issues })
  }

  const issues = [...columnIssues, ...rowIssues]
  return {
    templateId: template.id,
    templateName: template.name,
    delimiter,
    delimiterLabel: DELIMITER_LABELS[delimiter] ?? `「${delimiter}」`,
    hasHeader,
    fields: template.fields,
    columns,
    rows,
    previewRows: rows.slice(0, ASSISTANT_BATCH_PREVIEW_ROWS),
    totalRows: rows.length,
    issues,
    truncated,
  }
}

// ---------------------------------------------------------------------------
// Apply channel
// ---------------------------------------------------------------------------

type AssistantBatchApplyListener = (payload: AssistantBatchApplyPayload) => void

const applyListeners = new Set<AssistantBatchApplyListener>()
let pendingApply: AssistantBatchApplyPayload | null = null

/**
 * Hand parsed rows to the mounted template workspace. When the workspace is
 * not mounted yet, the payload is kept until it subscribes.
 */
export function requestAssistantBatchApply(payload: AssistantBatchApplyPayload): void {
  if (applyListeners.size === 0) {
    pendingApply = payload
    return
  }
  for (const listener of applyListeners) {
    listener(payload)
  }
}

export function subscribeAssistantBatchApply(listener: AssistantBatchApplyListener): () => void {
  applyListeners.add(listener)
  if (pendingApply !== null) {
    const payload = pendingApply
    pendingApply = null
    listener(payload)
  }
  return () => {
    applyListeners.delete(listener)
  }
}

/** Test seam: drop a queued payload without a subscriber. */
export function resetAssistantBatchApply(): void {
  pendingApply = null
  applyListeners.clear()
}
