/**
 * Local attachment intake for the in-product assistant.
 *
 * Everything is parsed in the browser: documents become plain text that any
 * OpenAI-compatible model can read, images become native image parts. Nothing
 * is uploaded anywhere until the user submits the turn.
 */

import { Inflate } from "fflate"
import type {
  extractText as UnpdfExtractText,
  getDocumentProxy as UnpdfGetDocumentProxy,
} from "unpdf"
import type { PDFDocumentProxy } from "unpdf/pdfjs"
import { NETLIST_MAX_COMPONENTS, NETLIST_MAX_INSTANCES } from "../../../../packages/core/src/web.js"
import { randomId } from "./ids.js"

export type AssistantAttachmentKind = "text" | "pdf" | "spreadsheet" | "image"

export type AssistantAttachment = {
  readonly id: string
  readonly name: string
  readonly mediaType: string
  readonly size: number
  readonly kind: AssistantAttachmentKind
  /** Extracted plain text; null for images, which travel as native parts. */
  readonly text: string | null
  /** Data URL for images; null for documents. */
  readonly dataUrl: string | null
  readonly truncated: boolean
  /** Human-readable ranges the local parser could not process (e.g. PDF pages). */
  readonly unprocessed?: readonly string[]
}

export const ATTACHMENT_LIMITS = {
  maxFiles: 6,
  maxFileBytes: 20 * 1024 * 1024,
  maxTextCharsPerFile: 40_000,
  maxTextCharsTotal: 120_000,
  maxNetlistCharsPerFile: 200_000,
  maxNetlistCharsTotal: 400_000,
  maxPdfPages: 40,
  maxSpreadsheetUncompressedBytes: 8 * 1024 * 1024,
} as const

/**
 * A workbook can be small on disk and still expand to hundreds of megabytes:
 * the sheets are compressed XML. The unpacked size of the workbook parts is
 * checked from the zip directory before any parser sees the file, so a
 * compressible sheet cannot freeze the tab.
 */
const SPREADSHEET_MAX_UNCOMPRESSED_BYTES = ATTACHMENT_LIMITS.maxSpreadsheetUncompressedBytes
/** A workbook needs a bounded number of parts; the directory is walked per entry. */
const SPREADSHEET_MAX_ENTRIES = 4096
/** Preflight inflates in small chunks so a forged size cannot run away at once. */
const SPREADSHEET_INFLATE_CHUNK_BYTES = 1024
/** Extracted page text is held in memory at once, so pages are bounded. */
const PDF_MAX_PAGES = ATTACHMENT_LIMITS.maxPdfPages
/** A single page can still be arbitrarily large inside pdf.js; bound wall time. */
const PDF_PAGE_TIMEOUT_MS = 15_000
/** Bound the wall time of the whole document, not only one page. */
const PDF_TOTAL_TIMEOUT_MS = 45_000

export const ATTACHMENT_ACCEPT =
  ".md,.markdown,.mdx,.txt,.csv,.tsv,.json,.jsonl,.yaml,.yml,.xml,.log,.net,.enet,.cir,.sp,.spice,.xlsx,.xlsm,.pdf,.png,.jpg,.jpeg,.webp,.gif"

const NETLIST_EXTENSIONS: Readonly<Record<string, true>> = {
  net: true,
  enet: true,
  cir: true,
  sp: true,
  spice: true,
  xml: true,
  json: true,
  txt: true,
  csv: true,
  tsv: true,
  xlsx: true,
  xlsm: true,
  pdf: true,
}

function isNetlistName(name: string): boolean {
  return NETLIST_EXTENSIONS[extensionOf(name)] === true
}

export function isNetlistAttachmentName(name: string): boolean {
  return isNetlistName(name)
}

const TEXT_EXTENSIONS = new Set([
  "md",
  "markdown",
  "mdx",
  "txt",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "xml",
  "log",
])

const SPREADSHEET_EXTENSIONS = new Set(["xlsx", "xlsm"])

const LEGACY_SPREADSHEET_EXTENSIONS = new Set(["xls", "ods", "numbers"])

const IMAGE_EXTENSIONS = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
])

/** Exact media types accepted when a pasted or synthetic file has no extension. */
const MEDIA_TYPE_KINDS = new Map<string, AssistantAttachmentKind>([
  ["text/markdown", "text"],
  ["text/x-markdown", "text"],
  ["text/plain", "text"],
  ["text/csv", "text"],
  ["text/tab-separated-values", "text"],
  ["application/json", "text"],
  ["application/jsonl", "text"],
  ["application/x-ndjson", "text"],
  ["application/yaml", "text"],
  ["text/yaml", "text"],
  ["application/x-yaml", "text"],
  ["text/x-yaml", "text"],
  ["application/xml", "text"],
  ["text/xml", "text"],
  ["application/pdf", "pdf"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "spreadsheet"],
  ["application/vnd.ms-excel.sheet.macroenabled.12", "spreadsheet"],
  ["image/png", "image"],
  ["image/jpeg", "image"],
  ["image/webp", "image"],
  ["image/gif", "image"],
])

export class AssistantAttachmentError extends Error {
  readonly code: string | undefined

  constructor(message: string, code?: string) {
    super(message)
    this.name = "AssistantAttachmentError"
    this.code = code
  }
}

function netlistLimitError(message: string): AssistantAttachmentError {
  return new AssistantAttachmentError(`netlist-limit：${message}`, "netlist-limit")
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase()
}

function classify(name: string, mediaType: string): AssistantAttachmentKind {
  const extension = extensionOf(name)
  if (extension === "pdf") {
    return "pdf"
  }
  if (SPREADSHEET_EXTENSIONS.has(extension)) {
    return "spreadsheet"
  }
  if (LEGACY_SPREADSHEET_EXTENSIONS.has(extension)) {
    throw new AssistantAttachmentError(
      `暂不支持 .${extension}，请另存为文本网表/CSV/XLSX 或上传图片后再试。`
    )
  }
  if (IMAGE_EXTENSIONS.has(extension)) {
    return "image"
  }
  if (NETLIST_EXTENSIONS[extension] === true) {
    return "text"
  }
  if (TEXT_EXTENSIONS.has(extension)) {
    return "text"
  }
  if (!extension) {
    const kind = MEDIA_TYPE_KINDS.get(mediaType.toLowerCase())
    if (kind) {
      return kind
    }
  }
  throw new AssistantAttachmentError(
    extension
      ? `暂不支持 .${extension} 文件。请另存为文本网表/CSV/XLSX 或上传图片后再试。`
      : "暂不支持该文件类型。请另存为文本网表/CSV/XLSX 或上传图片后再试。"
  )
}

function resolveMediaType(name: string, mediaType: string, kind: AssistantAttachmentKind): string {
  const extension = extensionOf(name)
  // An image's type comes from its extension first. A `.png` handed over as
  // `application/octet-stream` would otherwise produce a data URL that decides
  // the attachment is not an image at all.
  if (kind === "image") {
    return (
      IMAGE_EXTENSIONS.get(extension) ??
      (mediaType.toLowerCase().startsWith("image/") ? mediaType : "image/png")
    )
  }
  if (mediaType) return mediaType
  if (kind === "pdf") return "application/pdf"
  if (kind === "spreadsheet") {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  }
  return extension === "json" || extension === "jsonl" ? "application/json" : "text/plain"
}

function capText(
  text: string,
  limit: number
): { text: string; truncated: boolean; keptChars: number } {
  if (text.length <= limit) return { text, truncated: false, keptChars: text.length }
  const marker = `\n…（内容过长，已截断；原文 ${text.length} 字符）`
  // Reserve the marker inside the limit so composed attachment text never
  // exceeds the per-message budget the caller checked.
  if (marker.length >= limit) {
    return { text: text.slice(0, limit), truncated: true, keptChars: limit }
  }
  const keptChars = limit - marker.length
  return {
    text: `${text.slice(0, keptChars)}${marker}`,
    truncated: true,
    keptChars,
  }
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return ""
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value)
}

async function readPlainText(file: File, limit: number) {
  return capText(await file.text(), limit)
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

type PassiveKind = "电阻" | "电阻排" | "热敏电阻" | "电容" | "电感"

type NetlistGroup = {
  label: string
  footprint: string
  description: string
  designators: string[]
  partNumbers: string[]
  missing: string[]
  passive: boolean
  count: number
}

function firstField(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = stringField(record, key)
    if (value) return value
  }
  return undefined
}

function parseDescriptionFields(description: string): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const segment of description.split(/[;；]/u)) {
    const separator = segment.search(/[:：]/u)
    if (separator <= 0) continue
    const key = segment.slice(0, separator).trim()
    const value = segment.slice(separator + 1).trim()
    if (key && value && value !== "-") fields[key] = value
  }
  return fields
}

function normalizeSpec(value: string | undefined): string {
  if (!value) return ""
  return value.trim().toLowerCase().replace(/µ|μ/gu, "u").replace(/\s+/gu, " ")
}

type ResistanceUnit = "" | "k" | "M" | "m"

function parseResistanceValue(
  value: string | undefined
): { readonly number: string; readonly unit: ResistanceUnit } | null {
  if (!value) return null
  const trimmed = value.trim().replace(/\s+/gu, "")
  const match = trimmed.match(/^([0-9]+(?:\.[0-9]+)?)([kKmM]?)(?:Ω|ω|ohm|OHM)?$/u)
  if (!match) return null
  const number = match[1]
  const rawUnit = match[2]
  if (!number) return null
  const unit: ResistanceUnit =
    rawUnit === "k" || rawUnit === "K" ? "k" : rawUnit === "M" ? "M" : rawUnit === "m" ? "m" : ""
  return { number, unit }
}

function normalizeResistanceValue(value: string | undefined): string {
  if (!value) return ""
  const parsed = parseResistanceValue(value)
  if (parsed) return `${parsed.number}${parsed.unit}Ω`
  return normalizeSpec(value)
}

function displayResistanceValue(value: string): string {
  const parsed = parseResistanceValue(value)
  return parsed ? `${parsed.number}${parsed.unit}Ω` : value.trim()
}

function getPassiveKind(
  props: Record<string, unknown>,
  designator: string | undefined,
  description: string
): PassiveKind | null {
  const type = stringField(props, "Type") ?? ""
  const lowerType = type.toLowerCase()
  const prefix = designator?.match(/^[A-Za-z]+/u)?.[0]?.toUpperCase() ?? ""
  if (
    lowerType.includes("电感") ||
    description.includes("电感") ||
    description.includes("电感值") ||
    prefix === "L"
  ) {
    return "电感"
  }
  if (
    lowerType.includes("电容") ||
    description.includes("电容") ||
    description.includes("容值") ||
    prefix === "C"
  ) {
    return "电容"
  }
  if (
    lowerType.includes("电阻") ||
    description.includes("电阻") ||
    description.includes("阻值") ||
    prefix === "R" ||
    prefix === "RN"
  ) {
    if (description.includes("B值") || lowerType.includes("热敏")) return "热敏电阻"
    if (prefix === "RN" || props["Number of Resistors"] !== undefined) return "电阻排"
    return "电阻"
  }
  return null
}

function buildPassiveGroup(args: {
  props: Record<string, unknown>
  designator: string | undefined
  footprint: string
  description: string
  kind: PassiveKind
}): { key: string; group: NetlistGroup } | null {
  const { props, designator, footprint, description, kind } = args
  const parsed = parseDescriptionFields(description)
  const described = (key: string): string | undefined => parsed[key]
  const value =
    firstField(props, ["Value", "Resistance @ 25℃", "Capacitance"]) ??
    described("阻值") ??
    described("容值") ??
    described("电感值")
  if (!value) return null
  const tolerance = firstField(props, ["Tolerance"]) ?? described("精度")
  const voltage =
    firstField(props, [
      "Voltage Rating",
      "Voltage Rated",
      "Voltage-Supply(Max)",
      "Voltage-Supply",
      "Voltage",
    ]) ??
    described("额定电压") ??
    described("工作电压") ??
    described("最大工作电压")
  const power =
    firstField(props, ["Power(Watts)"]) ?? described("功率") ?? described("单个元件功率")
  const temperatureCoefficient =
    firstField(props, ["Temperature Coefficient"]) ??
    described("温度系数") ??
    described("材质(温度系数)")
  const current = firstField(props, ["Current Rating"]) ?? described("额定电流")
  const saturation =
    firstField(props, ["Current - Saturation(Isat)", "Current - Saturation (Isat)"]) ??
    described("饱和电流(Isat)")
  const bConstant = firstField(props, ["B Constant (25℃/50℃)"]) ?? described("B值(25℃/50℃)")
  const bTolerance = firstField(props, ["B Constant Tolerance"]) ?? described("B值精度")
  const resistorCount = firstField(props, ["Number of Resistors"]) ?? described("电阻器数")
  const dcr = firstField(props, ["DC Resistance(DCR)"]) ?? described("直流电阻(DCR)")
  const type = firstField(props, ["Type"])
  const displayValue =
    kind === "电阻" || kind === "电阻排" || kind === "热敏电阻"
      ? normalizeResistanceValue(value)
      : normalizeSpec(value)
  const specs: string[] = [value]
  if (kind === "电阻" || kind === "电阻排" || kind === "热敏电阻") {
    specs[0] = displayResistanceValue(value)
  }
  if (footprint) specs.push(footprint)
  if (tolerance) specs.push(tolerance)
  if (voltage) specs.push(voltage)
  if (power) specs.push(power)
  if (current) specs.push(current)
  if (saturation && saturation !== current) specs.push(`饱和${saturation}`)
  if (temperatureCoefficient) specs.push(temperatureCoefficient)
  if (bConstant) specs.push(`B${bConstant}`)
  if (bTolerance) specs.push(`B精度${bTolerance}`)
  if (dcr) specs.push(`DCR${dcr}`)
  const missing: string[] = []
  if (value.toUpperCase() !== "DNP") {
    if (kind === "电容") {
      if (!tolerance) missing.push("精度")
      if (!voltage) missing.push("耐压")
      if (!temperatureCoefficient) missing.push("介质")
    } else if (kind === "电感") {
      if (!tolerance) missing.push("精度")
      if (!current) missing.push("额定电流")
    } else if (kind === "热敏电阻") {
      if (!tolerance) missing.push("阻值精度")
      if (!bConstant) missing.push("B值")
      if (!power) missing.push("功率")
    } else {
      if (!tolerance) missing.push("精度")
      if (!voltage) missing.push("耐压")
      if (!power) missing.push("功率")
    }
  }
  const partNumbers = [
    stringField(props, "Manufacturer Part"),
    stringField(props, "Supplier Part"),
  ].filter((part): part is string => Boolean(part))
  const key = [
    "passive",
    kind,
    normalizeSpec(partNumbers[0] ?? ""),
    normalizeSpec(type),
    displayValue,
    normalizeSpec(footprint),
    normalizeSpec(tolerance),
    normalizeSpec(voltage),
    normalizeSpec(power),
    normalizeSpec(temperatureCoefficient),
    normalizeSpec(current),
    normalizeSpec(saturation),
    normalizeSpec(bConstant),
    normalizeSpec(bTolerance),
    normalizeSpec(resistorCount),
    normalizeSpec(dcr),
  ].join("|")
  return {
    key,
    group: {
      label: specs.join("/"),
      footprint,
      description: "",
      designators: designator ? [designator] : [],
      partNumbers,
      missing,
      passive: true,
      count: 1,
    },
  }
}

function formatGroupLine(group: NetlistGroup): string {
  const parts = [`- ${group.label}`]
  if (!group.passive && group.footprint) parts.push(`封装 ${group.footprint}`)
  parts.push(`数量 ${group.count}`)
  if (group.designators.length > 0) parts.push(`位号 ${group.designators.join(",")}`)
  if (group.partNumbers.length > 0) parts.push(`参考料号 ${group.partNumbers.join(", ")}`)
  if (group.missing.length > 0) parts.push(`参数未提供 ${group.missing.join("/")}`)
  if (!group.passive && group.description) parts.push(group.description.slice(0, 160))
  return parts.join(" | ")
}

type FormattedEasyEdaNetlist = {
  readonly text: string
  readonly unprocessed: readonly string[]
}

function formatEasyEdaNetlist(raw: string, limit: number): FormattedEasyEdaNetlist | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const root = asObject(parsed)
  const components = asObject(root?.components)
  if (!components) return null
  const entries = Object.values(components)
  if (entries.length > NETLIST_MAX_INSTANCES) {
    throw netlistLimitError(
      `EasyEDA 网表器件数 ${entries.length} 超过上限 ${NETLIST_MAX_INSTANCES}。`
    )
  }
  const groups = new Map<string, NetlistGroup>()
  const lineLengths = new Map<NetlistGroup, number>()
  let totalLineChars = 0
  let componentCount = 0
  const skipped: string[] = []
  const headerFor = (count: number) => `EasyEDA 网表（${count} 个器件，按关键参数/型号合并）：`
  const checkBudget = () => {
    const header = headerFor(componentCount)
    const total = header.length + 1 + totalLineChars + Math.max(0, groups.size - 1)
    if (total > limit) {
      throw netlistLimitError(
        `网表文本至少 ${total} 字符，超过单文件 ${limit} 字符上限；请拆分网表后重试。`
      )
    }
  }
  for (const [entryIndex, rawComponent] of entries.entries()) {
    const props = asObject(asObject(rawComponent)?.props)
    if (!props) {
      skipped.push(`第 ${entryIndex + 1} 个器件缺少 props`)
      continue
    }
    const designator = stringField(props, "Designator")
    const footprint =
      stringField(props, "Supplier Footprint") ?? stringField(props, "FootprintName") ?? ""
    const description = stringField(props, "Description") ?? ""
    const kind = getPassiveKind(props, designator, description)
    const passive = kind
      ? buildPassiveGroup({ props, designator, footprint, description, kind })
      : null
    let key: string
    let group: NetlistGroup
    if (passive) {
      key = passive.key
      group = passive.group
    } else {
      const name =
        firstField(props, [
          "Manufacturer Part",
          "Supplier Part",
          "LCSC Part Name",
          "Value",
          "DeviceName",
        ]) ?? designator
      if (!name) {
        skipped.push(`第 ${entryIndex + 1} 个器件缺少型号/值`)
        continue
      }
      key = `part|${name}|${footprint}|${description}`
      group = {
        label: name,
        footprint,
        description,
        designators: designator ? [designator] : [],
        partNumbers: [],
        missing: [],
        passive: false,
        count: 1,
      }
    }
    const existing = groups.get(key)
    if (existing) {
      const previousLength = lineLengths.get(existing) ?? 0
      existing.count += 1
      if (designator) existing.designators.push(designator)
      for (const partNumber of group.partNumbers) {
        if (!existing.partNumbers.includes(partNumber)) existing.partNumbers.push(partNumber)
      }
      const nextLength = formatGroupLine(existing).length
      lineLengths.set(existing, nextLength)
      totalLineChars += nextLength - previousLength
    } else {
      if (groups.size >= NETLIST_MAX_COMPONENTS) {
        throw netlistLimitError(
          `EasyEDA 网表候选数 ${groups.size + 1} 超过上限 ${NETLIST_MAX_COMPONENTS}。`
        )
      }
      groups.set(key, group)
      const lineLength = formatGroupLine(group).length
      lineLengths.set(group, lineLength)
      totalLineChars += lineLength
    }
    componentCount += 1
    if (componentCount > NETLIST_MAX_INSTANCES) {
      throw netlistLimitError(
        `EasyEDA 网表器件数 ${componentCount} 超过上限 ${NETLIST_MAX_INSTANCES}。`
      )
    }
    checkBudget()
  }
  if (groups.size === 0) return null
  const lines = [...groups.values()].map(formatGroupLine)
  const warning = skipped.length > 0 ? `\n未处理：${skipped.join("、")}` : ""
  const text = `${headerFor(componentCount)}\n${lines.join("\n")}${warning}`
  if (text.length > limit) {
    throw netlistLimitError(
      `网表文本 ${text.length} 字符，超过单文件 ${limit} 字符上限；请拆分网表后重试。`
    )
  }
  return { text, unprocessed: skipped }
}

async function readNetlistText(file: File, limit: number) {
  const raw = await file.text()
  if (extensionOf(file.name) === "enet") {
    const formatted = formatEasyEdaNetlist(raw, limit)
    if (formatted) {
      if (formatted.text.length > limit) {
        throw netlistLimitError(
          `网表文本 ${formatted.text.length} 字符，超过单文件 ${limit} 字符上限；请拆分网表后重试。`
        )
      }
      return {
        text: formatted.text,
        truncated: formatted.unprocessed.length > 0,
        ...(formatted.unprocessed.length > 0 ? { unprocessed: formatted.unprocessed } : {}),
      }
    }
  }
  if (raw.length > limit) {
    throw netlistLimitError(
      `网表文本 ${raw.length} 字符，超过单文件 ${limit} 字符上限；请拆分网表后重试。`
    )
  }
  return { text: raw, truncated: false }
}

type SpreadsheetZipEntry = {
  readonly compressed: number
  readonly uncompressed: number
  readonly compression: number
  readonly localOffset: number
}

/**
 * Inflate one deflated entry with a hard output budget.
 *
 * fflate's one-shot `inflateSync` trusts the declared output size and keeps
 * decoding the whole stream even after the buffer is full, so forged sizes can
 * burn unbounded CPU while writing into a tiny buffer. Feeding small chunks to
 * the streaming inflater and checking the accumulated output after each push
 * bounds the work even when every size field in the archive lies.
 *
 * Returns the actual uncompressed size, `limit + 1` when it exceeds the
 * budget, or -1 when the stream cannot be decoded.
 */
function boundedInflateSize(data: Uint8Array, limit: number): number {
  let total = 0
  let exceeded = false
  const inflater = new Inflate((chunk) => {
    total += chunk.length
    if (total > limit) exceeded = true
  })
  try {
    if (data.length === 0) {
      inflater.push(new Uint8Array(0), true)
    } else {
      for (let offset = 0; offset < data.length; offset += SPREADSHEET_INFLATE_CHUNK_BYTES) {
        const end = Math.min(data.length, offset + SPREADSHEET_INFLATE_CHUNK_BYTES)
        inflater.push(data.subarray(offset, end), end === data.length)
        if (exceeded) return limit + 1
      }
    }
  } catch {
    return -1
  }
  return exceeded ? limit + 1 : total
}

/**
 * Sum the unpacked sizes of the workbook parts the parser will inflate.
 *
 * Mirrors fflate's async `unzip` selection because that is what the parser
 * calls: the *last* end-of-directory signature in the final 65558 bytes wins,
 * the entry count comes from the "entries on this disk" field, and a zip64
 * locator switches fflate to a zip64 directory we deliberately refuse to walk.
 * A directory that cannot be read or that disagrees with the parser returns
 * -1: the caller refuses the archive instead of guessing.
 *
 * Declared sizes are only a cheap first pass: a forged central directory can
 * claim tiny sizes for a stream that expands far past the budget. Local
 * headers are cross-checked and every XML part is inflated with a bounded
 * budget, so the work is capped by the real output rather than the metadata.
 */
function spreadsheetUncompressedBytes(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 22) return -1
  let endOfDirectory = -1
  for (let offset = bytes.length - 22; offset >= 0; offset -= 1) {
    if (bytes.length - offset > 65558) break
    if (view.getUint32(offset, true) !== 0x06054b50) continue
    endOfDirectory = offset
    break
  }
  if (endOfDirectory < 0) return -1
  // fflate switches to the zip64 directory when this locator sits right
  // before the EOCD; refusing keeps our count from disagreeing with it.
  if (endOfDirectory >= 20 && view.getUint32(endOfDirectory - 20, true) === 0x07064b50) {
    return -1
  }
  // fflate reads the "entries on this disk" field (offset + 8), not the
  // "total entries" field at offset + 10. A forged mismatch between the two
  // must not make this scan count zero while the parser walks the directory.
  const entriesOnDisk = view.getUint16(endOfDirectory + 8, true)
  const totalEntries = view.getUint16(endOfDirectory + 10, true)
  // 0xffff is the zip64 saturation marker, not a count: the real total lives
  // in the zip64 end-of-directory record this scan deliberately does not walk.
  if (entriesOnDisk === 0xffff || totalEntries === 0xffff) return -1
  if (entriesOnDisk !== totalEntries) return -1
  const count = entriesOnDisk
  if (count > SPREADSHEET_MAX_ENTRIES) return -1
  const directorySize = view.getUint32(endOfDirectory + 12, true)
  let offset = view.getUint32(endOfDirectory + 16, true)
  if (offset + directorySize > bytes.length) return -1
  const decoder = new TextDecoder()
  let total = 0
  const xmlEntries: SpreadsheetZipEntry[] = []
  for (let index = 0; index < count; index += 1) {
    // A partial or malformed directory is unknown, not empty: the caller turns
    // -1 into a refusal instead of letting the parser inflate the archive.
    if (offset + 46 > bytes.length) return -1
    if (view.getUint32(offset, true) !== 0x02014b50) return -1
    const compression = view.getUint16(offset + 10, true)
    const compressed = view.getUint32(offset + 20, true)
    const uncompressed = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const localOffset = view.getUint32(offset + 42, true)
    const nextOffset = offset + 46 + nameLength + extraLength + commentLength
    if (nextOffset > bytes.length) return -1
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    // Count exactly what the parser inflates: every XML part of the package,
    // wherever its relationships point. Counting only `xl/worksheets/` would let
    // a spec-legal sheet elsewhere in the package — or any other XML part —
    // expand into memory uninspected.
    if (name.endsWith(".xml") || name.endsWith(".xml.rels")) {
      if (uncompressed === 0xffffffff || compressed === 0xffffffff) return -1
      // Deflate allocates the declared uncompressed size; a stored entry
      // copies its compressed bytes. Counting the larger covers both without
      // trusting a forged size field pair.
      total += Math.max(uncompressed, compressed)
      if (!Number.isSafeInteger(total)) return -1
      // Cheap declared-size refusal keeps huge metadata-only archives from
      // reaching the per-entry validation below.
      if (total > SPREADSHEET_MAX_UNCOMPRESSED_BYTES) return total
      xmlEntries.push({ compressed, uncompressed, compression, localOffset })
    }
    offset = nextOffset
  }
  let actualTotal = 0
  for (const entry of xmlEntries) {
    if (entry.localOffset + 30 > bytes.length) return -1
    if (view.getUint32(entry.localOffset, true) !== 0x04034b50) return -1
    const localFlags = view.getUint16(entry.localOffset + 6, true)
    const localCompression = view.getUint16(entry.localOffset + 8, true)
    if (localCompression !== entry.compression) return -1
    const localCompressed = view.getUint32(entry.localOffset + 18, true)
    const localUncompressed = view.getUint32(entry.localOffset + 22, true)
    const hasDescriptor = (localFlags & 0x0008) !== 0
    if (!hasDescriptor) {
      if (localCompressed !== entry.compressed || localUncompressed !== entry.uncompressed) {
        return -1
      }
    } else if (
      (localCompressed !== 0 && localCompressed !== entry.compressed) ||
      (localUncompressed !== 0 && localUncompressed !== entry.uncompressed)
    ) {
      return -1
    }
    const localNameLength = view.getUint16(entry.localOffset + 26, true)
    const localExtraLength = view.getUint16(entry.localOffset + 28, true)
    const dataStart = entry.localOffset + 30 + localNameLength + localExtraLength
    if (dataStart > bytes.length || entry.compressed > bytes.length - dataStart) return -1
    const compressedBytes = bytes.subarray(dataStart, dataStart + entry.compressed)
    if (entry.compression === 0) {
      actualTotal += compressedBytes.length
    } else if (entry.compression === 8) {
      const remaining = SPREADSHEET_MAX_UNCOMPRESSED_BYTES - actualTotal
      if (remaining < 0) return SPREADSHEET_MAX_UNCOMPRESSED_BYTES + 1
      const expanded = boundedInflateSize(compressedBytes, remaining)
      if (expanded < 0) return -1
      if (expanded > remaining) return SPREADSHEET_MAX_UNCOMPRESSED_BYTES + 1
      actualTotal += expanded
    } else {
      return -1
    }
    if (actualTotal > SPREADSHEET_MAX_UNCOMPRESSED_BYTES) {
      return SPREADSHEET_MAX_UNCOMPRESSED_BYTES + 1
    }
  }
  return actualTotal
}

async function readSpreadsheet(file: File, limit: number) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const expanded = spreadsheetUncompressedBytes(bytes)
  if (expanded < 0) {
    throw new AssistantAttachmentError(
      "无法读取表格的 zip 目录（文件可能已损坏或使用了 ZIP64）；请另存为 .csv 后重试。"
    )
  }
  if (expanded > SPREADSHEET_MAX_UNCOMPRESSED_BYTES) {
    throw new AssistantAttachmentError(
      `表格展开后约 ${formatAttachmentSize(expanded)}，超过 ${formatAttachmentSize(SPREADSHEET_MAX_UNCOMPRESSED_BYTES)} 解析上限；请拆分工作表或另存为 .csv。`
    )
  }
  const { default: readXlsxFile } = await import("read-excel-file/browser")
  let sheets: Awaited<ReturnType<typeof readXlsxFile>>
  try {
    sheets = await readXlsxFile(bytes)
  } catch (error) {
    throw new AssistantAttachmentError(
      `无法解析表格：${error instanceof Error ? error.message : "文件已损坏"}`
    )
  }
  const lines: string[] = []
  let bodyChars = 0
  let exhaustedAt: { sheetIndex: number; rowIndex: number } | null = null
  const rowSpans: { sheetIndex: number; rowIndex: number; start: number; end: number }[] = []
  const pushLine = (line: string) => {
    bodyChars += line.length + (lines.length > 0 ? 1 : 0)
    lines.push(line)
  }
  for (let sheetIndex = 0; sheetIndex < sheets.length; sheetIndex += 1) {
    const sheet = sheets[sheetIndex]
    if (!sheet) continue
    pushLine(`## 工作表：${sheet.sheet}`)
    let stopped = false
    for (let rowIndex = 0; rowIndex < sheet.data.length; rowIndex += 1) {
      const row = sheet.data[rowIndex]
      if (!row) continue
      const rendered = row.map(formatCell).join("\t")
      if (rendered.trim().length === 0) continue
      const rowStart = bodyChars + (lines.length > 0 ? 1 : 0)
      pushLine(rendered)
      rowSpans.push({ sheetIndex, rowIndex, start: rowStart, end: bodyChars })
      if (bodyChars > limit) {
        exhaustedAt = { sheetIndex, rowIndex }
        stopped = true
        break
      }
    }
    if (stopped) break
    pushLine("")
  }
  const full = lines.join("\n").trimEnd()
  const buildUnprocessed = (cappedTruncated: boolean, keptChars: number): string[] => {
    const unprocessed: string[] = []
    // The truncation marker is reserved inside the limit, so rows are retained
    // only up to the prefix capText kept rather than the raw `limit`.
    let stopSheetIndex: number | null = null
    let partialRowNumber: number | null = null
    let firstUnprocessedRow: number | null = null
    if (cappedTruncated) {
      const span = rowSpans.find((entry) => entry.end > keptChars)
      if (span) {
        stopSheetIndex = span.sheetIndex
        if (span.start < keptChars) {
          partialRowNumber = span.rowIndex + 1
          firstUnprocessedRow = partialRowNumber + 1
        } else {
          firstUnprocessedRow = span.rowIndex + 1
        }
      }
    } else if (exhaustedAt) {
      // Trimming trailing whitespace kept the whole crossing row; later rows are
      // still unprocessed because reading stopped there.
      stopSheetIndex = exhaustedAt.sheetIndex
      firstUnprocessedRow = exhaustedAt.rowIndex + 2
    }
    if (stopSheetIndex !== null) {
      const stoppedSheet = sheets[stopSheetIndex]
      if (stoppedSheet) {
        const sheetName = stoppedSheet.sheet
        if (partialRowNumber !== null) {
          unprocessed.push(`工作表“${sheetName}”第 ${partialRowNumber} 行尾部`)
        }
        if (firstUnprocessedRow !== null && firstUnprocessedRow <= stoppedSheet.data.length) {
          unprocessed.push(
            `工作表“${sheetName}”第 ${firstUnprocessedRow}-${stoppedSheet.data.length} 行`
          )
        }
      }
      for (let sheetIndex = stopSheetIndex + 1; sheetIndex < sheets.length; sheetIndex += 1) {
        const sheet = sheets[sheetIndex]
        if (!sheet) continue
        const rowCount = sheet.data.length
        unprocessed.push(
          rowCount > 0 ? `工作表“${sheet.sheet}”第 1-${rowCount} 行` : `工作表“${sheet.sheet}”`
        )
      }
    } else if (cappedTruncated) {
      unprocessed.push(`超出 ${limit} 字符上限后的文本`)
    }
    return unprocessed
  }
  let effectiveLimit = limit
  let capped = capText(full, effectiveLimit)
  let unprocessed = buildUnprocessed(capped.truncated, capped.keptChars)
  let note = unprocessed.length > 0 ? `\n未处理：${unprocessed.join("、")}` : ""
  // The serialized note is part of the model-visible attachment budget. Reserve
  // it inside the per-file limit so two max-size workbooks still fit the total.
  for (
    let iteration = 0;
    iteration < 8 && capped.text.length + note.length > limit;
    iteration += 1
  ) {
    effectiveLimit = Math.max(0, limit - note.length)
    capped = capText(full, effectiveLimit)
    unprocessed = buildUnprocessed(capped.truncated, capped.keptChars)
    note = unprocessed.length > 0 ? `\n未处理：${unprocessed.join("、")}` : ""
  }
  const { keptChars: _keptChars, ...cappedText } = capped
  return {
    ...cappedText,
    truncated: capped.truncated || exhaustedAt !== null,
    unprocessed,
  }
}

class PdfPageTimeoutError extends Error {
  constructor() {
    super("PDF page extraction timed out")
    this.name = "PdfPageTimeoutError"
  }
}

class PdfTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PdfTimeoutError"
  }
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => Error
): Promise<T> {
  const guarded = promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  )
  if (timeoutMs <= 0) throw onTimeout()
  const timeout = Promise.withResolvers<{ ok: "timeout" }>()
  const timer = setTimeout(() => timeout.resolve({ ok: "timeout" }), timeoutMs)
  try {
    const outcome = await Promise.race([guarded, timeout.promise])
    if (outcome.ok === "timeout") throw onTimeout()
    if (!outcome.ok) throw outcome.error
    return outcome.value
  } finally {
    clearTimeout(timer)
  }
}

async function releasePdf(pdf: object, timeoutMs: number): Promise<void> {
  if (!("destroy" in pdf) || typeof pdf.destroy !== "function") return
  let destroying: Promise<unknown>
  try {
    destroying = Promise.resolve(pdf.destroy()).catch(() => undefined)
  } catch {
    return
  }
  if (timeoutMs <= 0) return
  try {
    await raceWithTimeout(destroying, timeoutMs, () => new PdfTimeoutError("PDF release timed out"))
  } catch {
    // Releasing the document is best-effort cleanup; a stuck destroy must not
    // extend the total read budget.
  }
}

async function readPdf(file: File, limit: number) {
  const deadline = Date.now() + PDF_TOTAL_TIMEOUT_MS
  let extractText: typeof UnpdfExtractText
  let getDocumentProxy: typeof UnpdfGetDocumentProxy
  try {
    const unpdf = await raceWithTimeout(
      import("unpdf"),
      deadline - Date.now(),
      () => new PdfTimeoutError("PDF loading timed out")
    )
    extractText = unpdf.extractText
    getDocumentProxy = unpdf.getDocumentProxy
  } catch (error) {
    if (error instanceof PdfTimeoutError) {
      throw new AssistantAttachmentError("PDF 加载超时（超过总时间上限）；请拆分或另存后再试。")
    }
    throw new AssistantAttachmentError(
      `无法解析 PDF：${error instanceof Error ? error.message : "文件已损坏"}`
    )
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(
      await raceWithTimeout(
        file.arrayBuffer(),
        deadline - Date.now(),
        () => new PdfTimeoutError("PDF loading timed out")
      )
    )
  } catch (error) {
    if (error instanceof PdfTimeoutError) {
      throw new AssistantAttachmentError("PDF 加载超时（超过总时间上限）；请拆分或另存后再试。")
    }
    throw new AssistantAttachmentError(
      `无法解析 PDF：${error instanceof Error ? error.message : "文件已损坏"}`
    )
  }
  let pdf: PDFDocumentProxy
  let loading: Promise<PDFDocumentProxy> | undefined
  try {
    loading = getDocumentProxy(bytes)
    pdf = await raceWithTimeout(
      loading,
      deadline - Date.now(),
      () => new PdfTimeoutError("PDF loading timed out")
    )
  } catch (error) {
    if (error instanceof PdfTimeoutError) {
      if (loading) {
        void loading.then(
          (latePdf) => releasePdf(latePdf, 0),
          () => undefined
        )
      }
      throw new AssistantAttachmentError("PDF 加载超时（超过总时间上限）；请拆分或另存后再试。")
    }
    throw new AssistantAttachmentError(
      `无法解析 PDF：${error instanceof Error ? error.message : "文件已损坏"}`
    )
  }
  const totalPages = pdf.numPages
  const chunks: string[] = []
  const pageSpans: { page: number; start: number; end: number; partial: boolean }[] = []
  let bodyChars = 0
  let extracted = 0
  let lastPage = 0
  let stoppedByLimit = false
  let timedOutPage: number | null = null
  let totalBudgetExceeded = false
  let failedPage: number | null = null
  let failedPageMessage: string | null = null
  const maxParsedPage = Math.min(totalPages, PDF_MAX_PAGES)
  // `limit` is the total extracted-character budget for the whole document.
  // unpdf/pdf.js has no AbortSignal for extractText: a timed-out page promise
  // may keep running until the finally block destroys the document, but we
  // stop awaiting it and never start another page after a timeout/failure.
  const extractPage = (page: number, timeoutMs: number): Promise<string> =>
    raceWithTimeout(
      Promise.resolve(
        extractText(pdf, {
          pages: [page],
          mergePages: true,
        })
      ).then((result) => result.text),
      timeoutMs,
      () => new PdfPageTimeoutError()
    )
  try {
    // One page per call: a generated PDF can carry a very compressible text
    // stream, and inflating every selected page at once would materialize the
    // whole document before the character cap could stop it.
    for (let page = 1; page <= maxParsedPage; page += 1) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        timedOutPage = page
        totalBudgetExceeded = true
        break
      }
      // The per-page timer never outlives the document's total budget.
      const pageTimeout = Math.min(PDF_PAGE_TIMEOUT_MS, remainingMs)
      const limitedByTotal = remainingMs <= PDF_PAGE_TIMEOUT_MS
      let text: string
      try {
        text = (await extractPage(page, pageTimeout)).trim()
      } catch (error) {
        if (error instanceof PdfPageTimeoutError) {
          timedOutPage = page
          totalBudgetExceeded = limitedByTotal || Date.now() >= deadline
          break
        }
        // A single unreadable page must not throw away the pages already
        // extracted; stop here and report this page and the rest as unprocessed.
        failedPage = page
        failedPageMessage = error instanceof Error ? error.message : String(error)
        break
      }
      if (text.length === 0) continue
      const marker = `## 第 ${page} 页`
      const block = `${marker}\n${text}`
      const separator = chunks.length > 0 ? 1 : 0
      const remaining = limit - extracted - separator
      if (block.length > remaining) {
        // Keep only the prefix that fits before the cap: the rest of this page
        // is reported as unprocessed instead of being held in memory.
        if (remaining > marker.length + 1) {
          const keptBlock = block.slice(0, remaining)
          const start = bodyChars + separator
          chunks.push(keptBlock)
          extracted += remaining + separator
          bodyChars += keptBlock.length + separator
          pageSpans.push({ page, start, end: bodyChars, partial: true })
          lastPage = page
        }
        stoppedByLimit = true
        break
      }
      const start = bodyChars + separator
      chunks.push(block)
      extracted += block.length + separator
      bodyChars += block.length + separator
      pageSpans.push({ page, start, end: bodyChars, partial: false })
      lastPage = page
      if (extracted >= limit) {
        // The header is prepended below and does not fit in the remaining
        // budget, so the final cap cuts this page's tail.
        stoppedByLimit = true
        break
      }
    }
  } catch (error) {
    throw new AssistantAttachmentError(
      `无法解析 PDF：${error instanceof Error ? error.message : "文件已损坏"}`
    )
  } finally {
    // unpdf types the proxy without pdfjs' destroy; releasing the worker
    // document is still required after a bounded read.
    await releasePdf(pdf, deadline - Date.now())
  }
  const body = chunks.join("\n").trim()
  if (body.length === 0) {
    if (failedPage !== null) {
      throw new AssistantAttachmentError(
        `PDF 第 ${failedPage} 页解析失败，未能提取文本${failedPageMessage ? `：${failedPageMessage}` : ""}；请拆分或另存后再试。`
      )
    }
    if (timedOutPage !== null) {
      throw new AssistantAttachmentError(
        `PDF 第 ${timedOutPage} 页解析超时，未能提取文本；请拆分或另存后再试。`
      )
    }
    throw new AssistantAttachmentError(
      "该 PDF 没有可提取的文本层（可能是扫描件），当前不支持 OCR。"
    )
  }
  const formatRange = (start: number, end: number) =>
    start === end ? `第 ${start} 页` : `第 ${start}-${end} 页`
  const baseUnprocessed: string[] = []
  if (timedOutPage !== null) {
    baseUnprocessed.push(`第 ${timedOutPage} 页（解析超时）`)
    if (timedOutPage < maxParsedPage) {
      baseUnprocessed.push(formatRange(timedOutPage + 1, maxParsedPage))
    }
  } else if (failedPage !== null) {
    baseUnprocessed.push(`第 ${failedPage} 页（解析失败）`)
    if (failedPage < maxParsedPage) {
      baseUnprocessed.push(formatRange(failedPage + 1, maxParsedPage))
    }
  } else if (stoppedByLimit && lastPage < maxParsedPage) {
    baseUnprocessed.push(formatRange(lastPage + 1, maxParsedPage))
  }
  if (totalPages > PDF_MAX_PAGES) {
    baseUnprocessed.push(formatRange(PDF_MAX_PAGES + 1, totalPages))
  }
  const buildHeader = (items: readonly string[]) => {
    const headerParts = [`共 ${totalPages} 页`]
    if (timedOutPage !== null) {
      headerParts.push(
        totalBudgetExceeded
          ? `第 ${timedOutPage} 页解析超时（超过总时间上限）`
          : `第 ${timedOutPage} 页解析超时`
      )
    }
    if (failedPage !== null) headerParts.push(`第 ${failedPage} 页解析失败`)
    if (
      totalPages > PDF_MAX_PAGES &&
      !stoppedByLimit &&
      timedOutPage === null &&
      failedPage === null
    ) {
      headerParts.push(`仅解析前 ${PDF_MAX_PAGES} 页，未处理：${items.join("、")}`)
    } else if (items.length > 0) {
      headerParts.push(`未处理：${items.join("、")}`)
    }
    return `（${headerParts.join("；")}）`
  }
  const describeBodyTruncation = (
    retainedBodyChars: number,
    previous: readonly string[]
  ): string[] => {
    const issues: string[] = []
    for (const span of pageSpans) {
      if (retainedBodyChars <= span.start) {
        issues.push(`第 ${span.page} 页`)
      } else if (span.partial || retainedBodyChars < span.end) {
        issues.push(`第 ${span.page} 页尾部`)
      }
    }
    // A shorter header can pull one more character across a page boundary,
    // flipping whole-page and tail wording back and forth. Keep the
    // conservative whole-page wording once it was reported.
    for (const issue of previous) {
      if (!/^第 \d+ 页$/u.test(issue)) continue
      const tailIndex = issues.indexOf(`${issue}尾部`)
      if (tailIndex >= 0) issues[tailIndex] = issue
    }
    return issues
  }
  let unprocessed = [...baseUnprocessed]
  let header = buildHeader(unprocessed)
  let capped = capText(`${header}\n${body}`, limit)
  for (let iteration = 0; iteration < pageSpans.length + 4; iteration += 1) {
    const bodyStart = header.length + 1
    const retainedBodyChars = capped.truncated
      ? Math.max(0, capped.keptChars - bodyStart)
      : body.length
    const next = [...baseUnprocessed, ...describeBodyTruncation(retainedBodyChars, unprocessed)]
    const unchanged =
      next.length === unprocessed.length && next.every((item, index) => item === unprocessed[index])
    if (unchanged) {
      break
    }
    unprocessed = next
    header = buildHeader(unprocessed)
    capped = capText(`${header}\n${body}`, limit)
  }
  return {
    text: capped.text,
    truncated:
      capped.truncated ||
      stoppedByLimit ||
      totalPages > PDF_MAX_PAGES ||
      timedOutPage !== null ||
      failedPage !== null ||
      unprocessed.length > 0,
    unprocessed,
  }
}

function toBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

async function readDataUrl(file: File, mediaType: string): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.length === 0) {
    throw new AssistantAttachmentError("无法读取图片数据。")
  }
  return `data:${mediaType};base64,${toBase64(bytes)}`
}

/** Parse one picked file into text, or into a data URL for images. */
export async function readAttachment(file: File): Promise<AssistantAttachment> {
  const name = file.name || "未命名文件"
  if (file.size === 0) {
    throw new AssistantAttachmentError(`${name} 是空文件。`)
  }
  if (file.size > ATTACHMENT_LIMITS.maxFileBytes) {
    throw new AssistantAttachmentError(
      `${name} 超过 ${formatAttachmentSize(ATTACHMENT_LIMITS.maxFileBytes)} 上限。`
    )
  }
  const kind = classify(name, file.type)
  const mediaType = resolveMediaType(name, file.type, kind)
  const limit = isNetlistName(name)
    ? ATTACHMENT_LIMITS.maxNetlistCharsPerFile
    : kind === "pdf" || kind === "spreadsheet"
      ? ATTACHMENT_LIMITS.maxNetlistCharsPerFile
      : ATTACHMENT_LIMITS.maxTextCharsPerFile
  const parsed =
    kind === "image"
      ? { text: null, dataUrl: await readDataUrl(file, mediaType), truncated: false }
      : kind === "pdf"
        ? { ...(await readPdf(file, limit)), dataUrl: null }
        : kind === "spreadsheet"
          ? { ...(await readSpreadsheet(file, limit)), dataUrl: null }
          : isNetlistName(name)
            ? { ...(await readNetlistText(file, limit)), dataUrl: null }
            : { ...(await readPlainText(file, limit)), dataUrl: null }
  return {
    id: randomId(),
    name,
    mediaType,
    size: file.size,
    kind,
    text: parsed.text,
    dataUrl: parsed.dataUrl,
    truncated: parsed.truncated,
    ...("unprocessed" in parsed && parsed.unprocessed ? { unprocessed: parsed.unprocessed } : {}),
  }
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function attachmentKindLabel(kind: AssistantAttachmentKind): string {
  switch (kind) {
    case "pdf":
      return "PDF"
    case "spreadsheet":
      return "表格"
    case "image":
      return "图片"
    default:
      return "文本"
  }
}

function escapeAttribute(value: string): string {
  return value.replace(/["\n\r]/g, "_")
}

function escapeBody(value: string): string {
  // Only the closing sentinel is escaped: doubling every backslash would
  // corrupt the common body (paths, LaTeX, JSON escapes) the model reads, while
  // a body that already contains the escaped form is the rarer case and only
  // displays without its backslash.
  return value.replaceAll("</attachment>", "<\\/attachment>")
}

function attachmentUnprocessedNote(attachment: AssistantAttachment): string {
  if (attachment.kind !== "spreadsheet" || !attachment.unprocessed?.length) return ""
  return `\n未处理：${attachment.unprocessed.join("、")}`
}

function attachmentBlock(attachment: AssistantAttachment): string {
  const name = escapeAttribute(attachment.name)
  const header = `<attachment name="${name}" type="${attachment.kind}" bytes="${attachment.size}">`
  const body =
    attachment.text === null
      ? ""
      : `\n${escapeBody(`${attachment.text}${attachmentUnprocessedNote(attachment)}`)}\n`
  return `${header}${body}</attachment>`
}

/**
 * Model-facing user text: the typed message followed by one block per
 * attachment. Blocks are parsed back out for display, so this is the single
 * canonical serialization.
 */
export function attachmentTextLimit(
  attachments: readonly Pick<AssistantAttachment, "kind" | "name">[]
): number {
  const netlist = attachments.some(
    (attachment) =>
      attachment.kind === "pdf" ||
      attachment.kind === "spreadsheet" ||
      isNetlistName(attachment.name)
  )
  return netlist ? ATTACHMENT_LIMITS.maxNetlistCharsTotal : ATTACHMENT_LIMITS.maxTextCharsTotal
}

export function composeMessageText(
  content: string,
  attachments: readonly AssistantAttachment[]
): string {
  const totalChars = attachmentCharCount(attachments)
  const limit = attachmentTextLimit(attachments)
  if (totalChars > limit) {
    const message = `附件文本合计 ${totalChars} 字符，超过单条消息 ${limit} 字符上限；请移除部分附件后重试。`
    throw limit === ATTACHMENT_LIMITS.maxNetlistCharsTotal
      ? netlistLimitError(message)
      : new AssistantAttachmentError(message)
  }
  const blocks = attachments.map(attachmentBlock)
  return [content.trim(), ...blocks].filter((part) => part.length > 0).join("\n\n")
}

export type AssistantMessageSegment =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "attachment"
      readonly name: string
      readonly attachmentKind: AssistantAttachmentKind
      readonly bytes: number
      readonly text: string
    }

const ATTACHMENT_BLOCK =
  /<attachment name="([^"]*)" type="([a-z]+)" bytes="(\d+)">\n?([\s\S]*?)\n?<\/attachment>/g

function normalizeKind(value: string): AssistantAttachmentKind {
  return value === "pdf" || value === "spreadsheet" || value === "image" ? value : "text"
}

/** Split a stored user message back into prose and attachment blocks. */
export function splitMessageText(text: string): AssistantMessageSegment[] {
  const segments: AssistantMessageSegment[] = []
  let cursor = 0
  for (const match of text.matchAll(ATTACHMENT_BLOCK)) {
    const index = match.index ?? 0
    if (index > cursor) {
      const prose = text.slice(cursor, index).trim()
      if (prose.length > 0) segments.push({ kind: "text", text: prose })
    }
    segments.push({
      kind: "attachment",
      name: match[1],
      attachmentKind: normalizeKind(match[2]),
      bytes: Number(match[3]),
      // Attachment bodies escape their own closing tag so they cannot end
      // the block early; the escaped form is reversed here so the text the
      // user sees is the text that was attached.
      // Not trimmed: the framing newlines are already consumed by the pattern,
      // and trimming here would silently strip whitespace the file really had.
      text: match[4].replaceAll("<\\/attachment>", "</attachment>"),
    })
    cursor = index + match[0].length
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor).trim()
    if (tail.length > 0) segments.push({ kind: "text", text: tail })
  }
  return segments
}

/** Total extracted characters, used to enforce the per-message budget. */
export function attachmentCharCount(attachments: readonly AssistantAttachment[]): number {
  return attachments.reduce(
    (total, attachment) =>
      total +
      (attachment.text?.length ?? 0) +
      (attachment.text === null ? 0 : attachmentUnprocessedNote(attachment).length),
    0
  )
}

/** Tell the model which picked files failed so a partial result is marked partial. */
export function composeAttachmentFailureNotice(
  failures: string | null,
  acceptedCount: number
): string | null {
  if (!failures || acceptedCount === 0) return null
  return `附件部分失败：${failures}。本次仅处理 ${acceptedCount} 个成功附件；请将识别结果标记为部分覆盖（coverage.partial=true）并在 coverage.unprocessed 中列出未处理文件。`
}
