import {
  threadFileMarkdown,
  threadLinkLabel,
  type ThreadFile,
} from "@worktable/types"
import { documentHref } from "./document-views"
import type { ThreadDraftState } from "./thread-submission"

export interface DraftComment {
  key: string
  messageId: string
  author: string
  quote: string
  text: string
}

// A quote is evidence, never another request to an @name or another file link.
// Keep the source address and words readable by plain-text agents too.
function commentMarkdown(comment: DraftComment) {
  const literal = (text: string) =>
    text
      .split(/\r?\n/)
      .map((line) => threadLinkLabel(line).replace(/^([#>+-])/, "\\$1"))
  const source = `> [${threadLinkLabel(comment.author)}](#${comment.messageId})`
  return [
    source,
    ...literal(comment.quote).map((line) => "> " + line),
    "",
    ...literal(comment.text.trim()),
  ].join("\n")
}

export interface DraftDoc {
  token: string
  title?: string
  spaceId: string
  path: string
  documentId: string
  failed?: boolean
}

export interface DraftUpload {
  key: string
  name: string
  source?: File
  file?: ThreadFile
  error?: string
}

export function docToken(title: string, value: string) {
  const name =
    title
      .replace(/[〔〕\r\n]/g, " ")
      .replaceAll("@", "＠")
      .trim() || "Doc"
  let token = `〔${name}〕`
  for (let n = 2; value.includes(token); n++) token = `〔${name} ${n}〕`
  return token
}

/** The text sent is also the retry fingerprint. A reference the person
 * removed or edited in the textarea no longer points anywhere. */
export function threadDraftBody(draft: ThreadDraftState) {
  const docs = new Map(draft.docs?.map((doc) => [doc.token, doc]))
  const body = draft.value.trim().replace(/〔[^〔〕\n]+〕/g, (token) => {
    const doc = docs.get(token)
    if (!doc) return token
    const path = documentHref(doc.spaceId, doc.path)
      .replaceAll("(", "%28")
      .replaceAll(")", "%29")
    return `[${threadLinkLabel(doc.title ?? token.slice(1, -1))}](${path}?wtRef=${encodeURIComponent(doc.documentId)})`
  })
  return [
    ...(draft.comments ?? []).map(commentMarkdown),
    body,
    ...(draft.uploads ?? []).flatMap((item) =>
      item.file ? [threadFileMarkdown(item.file)] : []
    ),
  ]
    .filter(Boolean)
    .join("\n\n")
}
