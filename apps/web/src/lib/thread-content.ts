import {
  commentMarkdown,
  threadFileMarkdown,
  withDocLinks,
  type ThreadFile,
} from "@worktable/types"
import { documentHref } from "./document-views"
import type { ThreadDraftState } from "./thread-submission"

export { docToken, type DraftComment } from "@worktable/types"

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

/** The text sent is also the retry fingerprint. A reference the person
 * removed or edited in the textarea no longer points anywhere. */
export function threadDraftBody(draft: ThreadDraftState) {
  const body = withDocLinks(
    draft.value.trim(),
    (draft.docs ?? []).map((doc) => ({
      ...doc,
      href: `${documentHref(doc.spaceId, doc.path)}?wtRef=${encodeURIComponent(doc.documentId)}`,
    }))
  )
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
