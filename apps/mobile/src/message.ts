import type {
  ThreadPostResponse,
  ThreadReadResult,
} from "../../../packages/types/src/threads"
import {
  commentMarkdown,
  type DraftComment,
} from "../../../packages/types/src/thread-compose"
import {
  threadFileMarkdown,
  threadLinkLabel,
  type ThreadFile,
} from "../../../packages/types/src/thread-files"
import { documentPath } from "./model"
import type { Job } from "./outbox"

export type Attachment = {
  uri: string
  name: string
  image?: boolean
  file?: ThreadFile
}
export type DocLink = {
  title: string
  path: string
  spaceId: string
  documentId: string
}
export type Draft = {
  text: string
  reply?: { id: string; name: string; body: string; responds?: boolean }
  comments: DraftComment[]
  files: Attachment[]
  docs: DocLink[]
  ask?: string
  /** Chosen by typing @, so deleting the name takes the choice back. */
  mention?: string
  seedId?: string
}
export function empty(): Draft {
  return { text: "", comments: [], docs: [], files: [] }
}
export function docMarkup(d: DocLink) {
  const href = documentPath(d.spaceId, d.path)
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
  return (
    "[" +
    threadLinkLabel(d.title) +
    "](" +
    href +
    "?wtRef=" +
    encodeURIComponent(d.documentId) +
    ")"
  )
}
export function messageBody(d: Draft) {
  if (d.files.some((f) => !f.file)) throw Error("Finish uploading attachments.")
  return [
    ...d.comments.map(commentMarkdown),
    d.text.trim(),
    ...d.docs.map(docMarkup),
    ...d.files.map((f) => threadFileMarkdown(f.file!)),
  ]
    .filter(Boolean)
    .join("\n\n")
}
const MAX_BODY = 100000
/** Whether the message would be refused, counting links files get only later. */
export function tooLong(d: Draft) {
  const files = d.files.map((f) => ({
    ...f,
    file: f.file ?? { id: "att_" + "0".repeat(32), size: 1e9, name: f.name },
  }))
  return messageBody({ ...d, files }).length > MAX_BODY
}
// What a message says and answers is settled when Send is pressed. Its key goes
// with it, so sending it again finds the first copy instead of adding another.
export function outgoingRequest(job: Job) {
  const body = messageBody(job.draft)
  if (!body || body.length > MAX_BODY) throw Error("Check the message length.")
  const reply = job.draft.reply
  return {
    body,
    to: job.to?.id,
    attachmentIds: job.draft.files.map((f) => f.file!.id),
    inReplyTo: reply?.id ?? job.inReplyTo,
    responseTo: job.apart
      ? null
      : reply
        ? reply.responds
          ? reply.id
          : null
        : undefined,
    // Someone named in a thread that exists says who is asked.
    responseIdentityId:
      job.responder ?? (job.thread && job.to ? undefined : null),
    idempotencyKey: job.key,
    answering: job.answering,
  }
}
export function answering(read?: ThreadReadResult) {
  return read?.messages.findLast(
    (m) => m.authorMemberId !== read.viewerMemberId
  )?.id
}
// Apply the server's receipt while the draft is still on screen. A socket
// refresh may already have brought back a more recent version of this message.
export function withReceipt(
  read: ThreadReadResult | undefined,
  receipt: ThreadPostResponse,
  responseTo?: string | null
) {
  if (
    !read ||
    read.hasGuests ||
    read.thread.id !== receipt.threadId ||
    read.messages.some((m) => m.id === receipt.message.id)
  )
    return read
  const messages = read.messages.map((m) =>
    m.id === responseTo &&
    m.responseRequest?.status === "open" &&
    m.responseRequest.identityId === read.viewerIdentityId
      ? {
          ...m,
          responseRequest: {
            ...m.responseRequest,
            status: "responded" as const,
            respondedBy: receipt.message.id,
          },
        }
      : m
  )
  messages.push(receipt.message)
  return { ...read, messages }
}

/** The name being typed after an @ at the end of the message. */
export function mentionAt(text: string) {
  const match = /(?:^|[^\p{L}\p{N}_@])@([^\n@]{0,40})$/u.exec(text)
  return match
    ? { start: text.length - match[1]!.length - 1, query: match[1]!.trim() }
    : undefined
}
