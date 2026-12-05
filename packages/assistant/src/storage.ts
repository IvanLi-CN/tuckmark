/**
 * On-disk layout of the assistant.
 *
 * One conversation owns one directory; the harness owns the `harness/`
 * subdirectory and the application owns `meta.json` beside it. Nothing here
 * writes inside the harness directory.
 *
 * ```text
 * .tuckmark/assistant/
 *   conversations/<id>/meta.json
 *   conversations/<id>/harness/       # JsonlStorage
 * ```
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { Context } from "@earendil-works/chord"
import {
  type JsonlStorage,
  openNodeJsonlStorage,
} from "@earendil-works/pi-durable/storage/jsonl/node"

import type { AssistantConversationMeta } from "./contracts.js"

/** Default root, relative to the working directory of the local service. */
export const DEFAULT_ASSISTANT_ROOT = ".tuckmark"

const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export type AssistantLayout = {
  readonly root: string
  readonly assistantDir: string
  readonly conversationsDir: string
  conversationDir(conversationId: string): string
  harnessDir(conversationId: string): string
  metaPath(conversationId: string): string
}

/** Reject ids that could escape the conversations directory. */
export function assertConversationId(conversationId: string): void {
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) {
    throw new TypeError(
      `Invalid assistant conversation id "${conversationId}": expected 1-64 characters of [A-Za-z0-9._-]`
    )
  }
}

/** Resolve the assistant directory layout below `root`. */
export function resolveAssistantLayout(root: string = DEFAULT_ASSISTANT_ROOT): AssistantLayout {
  const assistantDir = join(root, "assistant")
  const conversationsDir = join(assistantDir, "conversations")
  const conversationDir = (conversationId: string): string => {
    assertConversationId(conversationId)
    return join(conversationsDir, conversationId)
  }
  return {
    root,
    assistantDir,
    conversationsDir,
    conversationDir,
    harnessDir: (conversationId) => join(conversationDir(conversationId), "harness"),
    metaPath: (conversationId) => join(conversationDir(conversationId), "meta.json"),
  }
}

/** Open (creating when absent) the JSONL storage of one conversation. */
export async function openConversationStorage(
  layout: AssistantLayout,
  conversationId: string,
  context: Context
): Promise<JsonlStorage> {
  const directory = layout.harnessDir(conversationId)
  await mkdir(directory, { recursive: true })
  return openNodeJsonlStorage(directory, context)
}

/** Whether a conversation directory exists. */
export async function conversationExists(
  layout: AssistantLayout,
  conversationId: string
): Promise<boolean> {
  try {
    const entries = await readdir(layout.conversationDir(conversationId))
    return entries.length > 0
  } catch {
    return false
  }
}

/** Read app-owned conversation metadata, or `undefined` when absent. */
export async function readConversationMeta(
  layout: AssistantLayout,
  conversationId: string
): Promise<AssistantConversationMeta | undefined> {
  try {
    const raw = await readFile(layout.metaPath(conversationId), "utf8")
    const parsed: unknown = JSON.parse(raw)
    return isConversationMeta(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Write app-owned conversation metadata through a temporary file and rename. */
export async function writeConversationMeta(
  layout: AssistantLayout,
  conversationId: string,
  meta: AssistantConversationMeta
): Promise<void> {
  const directory = layout.conversationDir(conversationId)
  await mkdir(directory, { recursive: true })
  const target = layout.metaPath(conversationId)
  const temporary = `${target}.tmp`
  await writeFile(temporary, `${JSON.stringify(meta, null, 2)}\n`, "utf8")
  await rename(temporary, target)
}

/** List conversation ids that have a directory, in ascending order. */
export async function listConversationIds(layout: AssistantLayout): Promise<string[]> {
  try {
    const entries = await readdir(layout.conversationsDir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && CONVERSATION_ID_PATTERN.test(entry.name))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** Delete one conversation directory, including its harness storage. */
export async function deleteConversation(
  layout: AssistantLayout,
  conversationId: string
): Promise<void> {
  await rm(layout.conversationDir(conversationId), { recursive: true, force: true })
}

function isConversationMeta(value: unknown): value is AssistantConversationMeta {
  if (typeof value !== "object" || value === null) return false
  const candidate = value as Record<string, unknown>
  const context = candidate.context
  return (
    candidate.schema === "tuckmark.assistant-conversation.v1" &&
    typeof candidate.id === "string" &&
    (candidate.title === null || typeof candidate.title === "string") &&
    typeof candidate.createdAt === "string" &&
    typeof candidate.updatedAt === "string" &&
    (candidate.status === "active" || candidate.status === "deleted") &&
    typeof context === "object" &&
    context !== null &&
    typeof (context as Record<string, unknown>).route === "string" &&
    ((context as Record<string, unknown>).templateId === null ||
      typeof (context as Record<string, unknown>).templateId === "string") &&
    typeof (context as Record<string, unknown>).includeDraft === "boolean"
  )
}
