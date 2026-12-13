// Attachments travel as Markdown so portable threads, text-only adapters,
// message excerpts and retries all carry the same reference.
import { z } from "zod"
import { DOCUMENT_GENERATION_MAX_ENTRY_BYTES } from "./document-storage-v2"

export const THREAD_FILE_LIMIT = 10
export const ThreadFileName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((name) => !/[\p{Cc}/\\]/u.test(name) && name !== "." && name !== "..")
export const ThreadFileId = z.string().regex(/^att_[a-f0-9]{32}$/)
export const ThreadFileSchema = z.object({
  id: ThreadFileId,
  name: ThreadFileName,
  size: z.number().int().nonnegative().max(DOCUMENT_GENERATION_MAX_ENTRY_BYTES),
})
export type ThreadFile = z.infer<typeof ThreadFileSchema>

export function threadFileHref(file: ThreadFile) {
  return `/threads/files/${file.id}/${file.size}/${encodeURIComponent(file.name).replaceAll("(", "%28").replaceAll(")", "%29")}`
}

// Avoid interpreting punctuation or an @name in a file's title as markup
// or a request for someone to reply.
export function threadLinkLabel(name: string) {
  return name
    .replace(/[\r\n]/g, " ")
    .replace(/[&@\[\]\\*_`<>~]/g, (c) => `&#${c.charCodeAt(0)};`)
}
export function threadFileMarkdown(file: ThreadFile) {
  return `[${threadLinkLabel(file.name)}](${threadFileHref(file)})`
}
export function threadFileFromHref(href: string): ThreadFile | undefined {
  const match =
    /^\/threads\/files\/(att_[a-f0-9]{32})\/(\d{1,16})\/([^/]+)$/.exec(href)
  if (!match) return
  try {
    return ThreadFileSchema.safeParse({
      id: match[1],
      size: Number(match[2]),
      name: decodeURIComponent(match[3]!),
    }).data
  } catch {
    return
  }
}
export function threadFilesIn(body: string): ThreadFile[] {
  const files = new Map<string, ThreadFile>()
  for (const match of body.matchAll(
    /\]\((\/threads\/files\/att_[a-f0-9]{32}\/\d{1,16}\/[^)\s]+)\)/g
  )) {
    const file = threadFileFromHref(match[1]!)
    if (file) files.set(file.id, file)
  }
  return [...files.values()]
}
