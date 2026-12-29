/**
 * Local attachment intake for the in-product assistant.
 *
 * Everything is parsed in the browser: documents become plain text that any
 * OpenAI-compatible model can read, images become native image parts. Nothing
 * is uploaded anywhere until the user submits the turn.
 */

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
} as const

/**
 * A workbook can be small on disk and still expand to hundreds of megabytes:
 * the sheets are compressed XML. The unpacked size of the workbook parts is
 * checked from the zip directory before any parser sees the file, so a
 * compressible sheet cannot freeze the tab.
 */
const SPREADSHEET_MAX_UNCOMPRESSED_BYTES = 8 * 1024 * 1024
/** Extracted page text is held in memory at once, so pages are bounded. */
const PDF_MAX_PAGES = 40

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
  "html",
  "htm",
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

export class AssistantAttachmentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AssistantAttachmentError"
  }
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase()
}

function classify(name: string, mediaType: string): AssistantAttachmentKind {
  const extension = extensionOf(name)
  if (extension === "pdf" || mediaType === "application/pdf") {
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
  if (mediaType.startsWith("image/")) {
    if (mediaType === "image/svg+xml") {
      return "text"
    }
    if ([...IMAGE_EXTENSIONS.values()].includes(mediaType)) {
      return "image"
    }
  }
  if (mediaType.startsWith("text/") || mediaType === "application/json") {
    return "text"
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
      IMAGE_EXTENSIONS.get(extension) ?? (mediaType.startsWith("image/") ? mediaType : "image/png")
    )
  }
  if (mediaType) return mediaType
  if (kind === "pdf") return "application/pdf"
  if (kind === "spreadsheet") {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  }
  return extension === "json" || extension === "jsonl" ? "application/json" : "text/plain"
}

function capText(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false }
  return {
    text: `${text.slice(0, limit)}\n…（内容过长，已截断；原文 ${text.length} 字符）`,
    truncated: true,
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

function formatEasyEdaNetlist(raw: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const root = asObject(parsed)
  const components = asObject(root?.components)
  if (!components) return null
  const groups = new Map<string, NetlistGroup>()
  let componentCount = 0
  for (const rawComponent of Object.values(components)) {
    const props = asObject(asObject(rawComponent)?.props)
    if (!props) continue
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
      if (!name) continue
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
      existing.count += 1
      if (designator) existing.designators.push(designator)
      for (const partNumber of group.partNumbers) {
        if (!existing.partNumbers.includes(partNumber)) existing.partNumbers.push(partNumber)
      }
    } else {
      groups.set(key, group)
    }
    componentCount += 1
  }
  if (groups.size === 0) return null
  const lines = [...groups.values()].map((group) => {
    const parts = [`- ${group.label}`]
    if (!group.passive && group.footprint) parts.push(`封装 ${group.footprint}`)
    parts.push(`数量 ${group.count}`)
    if (group.designators.length > 0) parts.push(`位号 ${group.designators.join(",")}`)
    if (group.partNumbers.length > 0) parts.push(`参考料号 ${group.partNumbers.join(", ")}`)
    if (group.missing.length > 0) parts.push(`参数未提供 ${group.missing.join("/")}`)
    if (!group.passive && group.description) parts.push(group.description.slice(0, 160))
    return parts.join(" | ")
  })
  return `EasyEDA 网表（${componentCount} 个器件，按关键参数/型号合并）：\n${lines.join("\n")}`
}

async function readNetlistText(file: File, limit: number) {
  const raw = await file.text()
  if (extensionOf(file.name) === "enet") {
    const formatted = formatEasyEdaNetlist(raw)
    if (formatted) {
      if (formatted.length > limit) {
        throw new AssistantAttachmentError(
          `网表文本 ${formatted.length} 字符，超过单文件 ${limit} 字符上限；请拆分网表后重试。`
        )
      }
      return { text: formatted, truncated: false }
    }
  }
  if (raw.length > limit) {
    throw new AssistantAttachmentError(
      `网表文本 ${raw.length} 字符，超过单文件 ${limit} 字符上限；请拆分网表后重试。`
    )
  }
  return { text: raw, truncated: false }
}

/**
 * Sum the unpacked sizes of the workbook parts the parser will inflate.
 *
 * Reads the zip central directory only, so it costs one pass over the file
 * and no decompression. A directory that cannot be read, and a zip64 archive
 * whose real sizes live outside the 32-bit fields, return -1: the parser would
 * have to buffer the whole file, which is exactly what this check refuses.
 */
function spreadsheetUncompressedBytes(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const earliest = Math.max(0, bytes.length - 0xffff - 22)
  let endOfDirectory = -1
  for (let offset = bytes.length - 22; offset >= earliest; offset -= 1) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue
    // A comment can carry a forged end-of-directory record. Only the record
    // whose comment ends exactly at the end of the file describes this archive;
    // accepting any later signature would let such a record claim zero entries
    // and report a bogus total.
    if (offset + 22 + view.getUint16(offset + 20, true) !== bytes.length) continue
    endOfDirectory = offset
    break
  }
  if (endOfDirectory < 0) return -1
  const count = view.getUint16(endOfDirectory + 10, true)
  // 0xffff is the zip64 saturation marker, not a count: the real total lives
  // in the zip64 end-of-directory record this scan deliberately does not walk.
  if (count === 0xffff) return -1
  const directorySize = view.getUint32(endOfDirectory + 12, true)
  let offset = view.getUint32(endOfDirectory + 16, true)
  if (offset + directorySize > bytes.length) return -1
  const decoder = new TextDecoder()
  let total = 0
  for (let index = 0; index < count; index += 1) {
    // A partial or malformed directory is unknown, not empty: the caller turns
    // -1 into a refusal instead of letting the parser inflate the archive.
    if (offset + 46 > bytes.length) return -1
    if (view.getUint32(offset, true) !== 0x02014b50) return -1
    const uncompressed = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    // Count exactly what the parser inflates: every XML part of the package,
    // wherever its relationships point. Counting only `xl/worksheets/` would let
    // a spec-legal sheet elsewhere in the package — or any other XML part —
    // expand into memory uninspected.
    if (name.endsWith(".xml") || name.endsWith(".xml.rels")) {
      if (uncompressed === 0xffffffff) return -1
      total += uncompressed
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  return total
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
  let chars = 0
  let exhausted = false
  for (const sheet of sheets) {
    lines.push(`## 工作表：${sheet.sheet}`)
    chars += sheet.sheet.length + 8
    for (const row of sheet.data) {
      const rendered = row.map(formatCell).join("\t")
      if (rendered.trim().length === 0) continue
      lines.push(rendered)
      chars += rendered.length + 1
      if (chars > limit) {
        exhausted = true
        break
      }
    }
    if (exhausted) break
    lines.push("")
  }
  return capText(lines.join("\n").trimEnd(), limit)
}

async function readPdf(file: File, limit: number) {
  const { extractText, getDocumentProxy } = await import("unpdf")
  const bytes = new Uint8Array(await file.arrayBuffer())
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>
  try {
    pdf = await getDocumentProxy(bytes)
  } catch (error) {
    throw new AssistantAttachmentError(
      `无法解析 PDF：${error instanceof Error ? error.message : "文件已损坏"}`
    )
  }
  const totalPages = pdf.numPages
  const chunks: string[] = []
  let extracted = 0
  let lastPage = 0
  let stoppedByLimit = false
  try {
    // One page per call: a generated PDF can carry a very compressible text
    // stream, and inflating every selected page at once would materialize the
    // whole document before the character cap could stop it.
    for (let page = 1; page <= Math.min(totalPages, PDF_MAX_PAGES); page += 1) {
      const result = (await extractText(pdf, {
        pages: [page],
        mergePages: true,
      })) as { totalPages: number; text: string }
      const text = result.text.trim()
      if (text.length === 0) continue
      const marker = `## 第 ${page} 页`
      chunks.push(`${marker}\n${text}`)
      extracted += text.length + marker.length
      lastPage = page
      if (extracted >= limit) {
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
    void (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.()
  }
  const body = chunks.join("\n").trim()
  if (body.length === 0) {
    throw new AssistantAttachmentError(
      "该 PDF 没有可提取的文本层（可能是扫描件），当前不支持 OCR。"
    )
  }
  const maxParsedPage = Math.min(totalPages, PDF_MAX_PAGES)
  const unprocessed: string[] = []
  if (stoppedByLimit && lastPage < maxParsedPage) {
    unprocessed.push(
      lastPage + 1 === maxParsedPage
        ? `第 ${maxParsedPage} 页`
        : `第 ${lastPage + 1}-${maxParsedPage} 页`
    )
  }
  if (totalPages > PDF_MAX_PAGES) {
    unprocessed.push(`第 ${PDF_MAX_PAGES + 1}-${totalPages} 页`)
  }
  const headerParts = [`共 ${totalPages} 页`]
  if (totalPages > PDF_MAX_PAGES && !stoppedByLimit) {
    headerParts.push(`仅解析前 ${PDF_MAX_PAGES} 页，未处理：${unprocessed.join("、")}`)
  } else if (unprocessed.length > 0) {
    headerParts.push(`未处理：${unprocessed.join("、")}`)
  }
  const header = `（${headerParts.join("；")}）`
  const capped = capText(`${header}\n${body}`, limit)
  if (capped.truncated) {
    if (!stoppedByLimit || lastPage >= maxParsedPage) {
      unprocessed.push(`超出 ${limit} 字符上限后的文本`)
    }
  }
  return {
    ...capped,
    truncated: capped.truncated || totalPages > PDF_MAX_PAGES,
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

function attachmentBlock(attachment: AssistantAttachment): string {
  const name = escapeAttribute(attachment.name)
  const header = `<attachment name="${name}" type="${attachment.kind}" bytes="${attachment.size}">`
  const body = attachment.text === null ? "" : `\n${escapeBody(attachment.text)}\n`
  return `${header}${body}</attachment>`
}

/**
 * Model-facing user text: the typed message followed by one block per
 * attachment. Blocks are parsed back out for display, so this is the single
 * canonical serialization.
 */
export function composeMessageText(
  content: string,
  attachments: readonly AssistantAttachment[]
): string {
  const totalChars = attachmentCharCount(attachments)
  const limit = attachments.some(
    (attachment) =>
      attachment.kind === "pdf" ||
      attachment.kind === "spreadsheet" ||
      isNetlistName(attachment.name)
  )
    ? ATTACHMENT_LIMITS.maxNetlistCharsTotal
    : ATTACHMENT_LIMITS.maxTextCharsTotal
  if (totalChars > limit) {
    throw new AssistantAttachmentError(
      `附件文本合计 ${totalChars} 字符，超过单条消息 ${limit} 字符上限；请移除部分附件后重试。`
    )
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
  return attachments.reduce((total, attachment) => total + (attachment.text?.length ?? 0), 0)
}

/** Tell the model which picked files failed so a partial result is marked partial. */
export function composeAttachmentFailureNotice(
  failures: string | null,
  acceptedCount: number
): string | null {
  if (!failures || acceptedCount === 0) return null
  return `附件部分失败：${failures}。本次仅处理 ${acceptedCount} 个成功附件；请将识别结果标记为部分覆盖（coverage.partial=true）并在 coverage.unprocessed 中列出未处理文件。`
}
