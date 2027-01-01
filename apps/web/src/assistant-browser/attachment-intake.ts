import {
  type AssistantAttachment,
  AssistantAttachmentError,
  ATTACHMENT_LIMITS,
  attachmentCharCount,
  attachmentTextLimit,
  readAttachment,
} from "./attachments.js"
import {
  routeFile,
  type SystemDataStorageFileRoute,
  type TemplatePackageFileRoute,
} from "./file-router.js"

export type AttachmentIntakeFailure = {
  readonly fileName: string
  readonly message: string
}

export type AttachmentIntakeResult = {
  readonly accepted: readonly AssistantAttachment[]
  readonly failures: readonly AttachmentIntakeFailure[]
  readonly templatePackages: readonly TemplatePackageFileRoute[]
  readonly systemHandoffs: readonly SystemDataStorageFileRoute[]
  /** File-route handoffs in input order; callers act on one at a time. */
  readonly handoffs: readonly (TemplatePackageFileRoute | SystemDataStorageFileRoute)[]
}

/**
 * Route, parse, and bound one batch of picked, dropped, or pasted files.
 *
 * Failed or rejected files are reported per file and never consume the
 * six-ready-attachment budget. Template packages and ZIP archives are returned
 * as handoff descriptors instead of being parsed into assistant attachments.
 */
export async function intakeFiles(
  files: readonly File[],
  existing: readonly AssistantAttachment[] = []
): Promise<AttachmentIntakeResult> {
  const accepted: AssistantAttachment[] = []
  const failures: AttachmentIntakeFailure[] = []
  const templatePackages: TemplatePackageFileRoute[] = []
  const systemHandoffs: SystemDataStorageFileRoute[] = []
  const handoffs: (TemplatePackageFileRoute | SystemDataStorageFileRoute)[] = []
  let count = existing.length

  for (const file of files) {
    const fileName = file.name || "未命名文件"
    const outcome = await routeFile(file)
    if (outcome.kind === "error") {
      failures.push({ fileName: outcome.fileName, message: outcome.message })
      continue
    }
    if (outcome.kind === "template-package") {
      templatePackages.push(outcome)
      handoffs.push(outcome)
      continue
    }
    if (outcome.kind === "system-data-storage") {
      systemHandoffs.push(outcome)
      handoffs.push(outcome)
      continue
    }
    if (count >= ATTACHMENT_LIMITS.maxFiles) {
      failures.push({
        fileName,
        message: `最多保留 ${ATTACHMENT_LIMITS.maxFiles} 个已就绪附件；请先移除一个，或把其余文件留到下一轮。`,
      })
      continue
    }
    try {
      const parsed = await readAttachment(file)
      const pending = [...existing, ...accepted, parsed]
      const limit = attachmentTextLimit(pending)
      const nextChars = attachmentCharCount(pending)
      if (nextChars > limit) {
        const message = `${parsed.name} 使本轮附件文本达到 ${nextChars} 字符，超过本轮 ${limit} 字符上限；请移除部分附件或缩短文本后重试。`
        failures.push({
          fileName: parsed.name,
          message:
            limit === ATTACHMENT_LIMITS.maxNetlistCharsTotal
              ? `netlist-limit：${message}`
              : message,
        })
        continue
      }
      count += 1
      accepted.push(parsed)
    } catch (error) {
      failures.push({
        fileName,
        message:
          error instanceof AssistantAttachmentError
            ? error.message
            : `${fileName} 解析失败，请检查文件是否损坏或另存后重试。`,
      })
    }
  }

  return { accepted, failures, templatePackages, systemHandoffs, handoffs }
}

/** Files attached to a clipboard payload; plain text paste returns an empty list. */
export function pastedFilesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) {
    return []
  }
  const files: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") {
      continue
    }
    const file = item.getAsFile()
    if (file) {
      files.push(file)
    }
  }
  if (files.length === 0) {
    files.push(...Array.from(data.files ?? []))
  }
  return files
}
