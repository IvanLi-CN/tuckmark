import {
  parseUserTemplatePackage,
  type UserTemplatePackage,
} from "../../../../packages/core/src/web.js"
import { ATTACHMENT_LIMITS, formatAttachmentSize } from "./attachments.js"

export type TemplatePackageFileRoute = {
  readonly kind: "template-package"
  readonly fileName: string
  readonly templatePackage: UserTemplatePackage
}

export type SystemDataStorageFileRoute = {
  readonly kind: "system-data-storage"
  readonly fileName: string
  readonly target: "/system?panel=data-storage"
  readonly message: string
}

export type AttachmentFileRoute = {
  readonly kind: "attachment"
  readonly file: File
}

export type FileRouteError = {
  readonly kind: "error"
  readonly fileName: string
  readonly message: string
}

export type FileRouteOutcome =
  | AttachmentFileRoute
  | TemplatePackageFileRoute
  | SystemDataStorageFileRoute
  | FileRouteError

const LEGACY_SPREADSHEET_EXTENSIONS = new Set(["xls", "ods", "numbers"])

function looksLikeTemplatePackage(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  if (
    typeof record.schema === "string" &&
    record.schema.startsWith("tuckmark.user-template-package")
  ) {
    return true
  }
  return "canvas" in record && "elements" in record && "fields" in record
}

/**
 * Shared file routing for the command palette and the assistant panel.
 *
 * Only local classification happens here; nothing is saved, uploaded, or
 * persisted. Template packages and ZIP archives return handoff descriptors so
 * the caller can use the in-memory `PaletteHandoffState` and canonical route.
 */
export async function routeFile(file: File): Promise<FileRouteOutcome> {
  const fileName = file.name || "未命名文件"
  const dot = fileName.lastIndexOf(".")
  const extension = dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase()

  if (LEGACY_SPREADSHEET_EXTENSIONS.has(extension)) {
    return {
      kind: "error",
      fileName,
      message: `暂不支持 .${extension}，请另存为 .xlsx 或 .csv 后再添加。`,
    }
  }

  if (extension === "zip") {
    return {
      kind: "system-data-storage",
      fileName,
      target: "/system?panel=data-storage",
      message: "ZIP 数据归档会交给系统数据存储页面处理；面板不解析、不导入。",
    }
  }

  if (extension === "json") {
    if (file.size > ATTACHMENT_LIMITS.maxFileBytes) {
      return {
        kind: "error",
        fileName,
        message: `${fileName} 超过 ${formatAttachmentSize(ATTACHMENT_LIMITS.maxFileBytes)} 上限。`,
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(await file.text())
    } catch (error) {
      return {
        kind: "error",
        fileName,
        message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
      }
    }
    if (looksLikeTemplatePackage(parsed)) {
      try {
        return {
          kind: "template-package",
          fileName,
          templatePackage: parseUserTemplatePackage(parsed),
        }
      } catch (error) {
        return {
          kind: "error",
          fileName,
          message: `模板包校验失败：${error instanceof Error ? error.message : String(error)}`,
        }
      }
    }
  }

  return { kind: "attachment", file }
}
