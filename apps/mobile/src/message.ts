import type {
  ThreadPostResponse,
  ThreadReadResult,
} from "../../../packages/types/src/threads"
import {
  commentMarkdown,
  docToken,
  withDocLinks,
  type DraftComment,
} from "../../../packages/types/src/thread-compose"
import {
  threadFileMarkdown,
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
  /** Where it stands in the text. */
  token: string
  title: string
  path: string
  spaceId: string
  /** What the server calls it. Asked for as the message goes. */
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
/** Links a Doc where someone is writing, as its name in the text. */
export function docLink(
  text: string,
  doc: Pick<DocLink, "title" | "path" | "spaceId">
): DocLink {
  return { ...doc, token: docToken(doc.title, text), documentId: "" }
}
/** Up to 0.9 a linked Doc stood apart from the text. Now it is in it. */
export function withTokens(draft: Draft): Draft {
  let { text } = draft
  const docs = draft.docs.map((doc) => {
    if (doc.token) return doc
    const token = docToken(doc.title, text)
    text = [text, token].filter(Boolean).join("\n\n")
    return { ...doc, token }
  })
  return { ...draft, text, docs }
}
/** The Docs still named in the text. */
export const docsIn = (d: Pick<Draft, "text" | "docs">) =>
  d.docs.filter((doc) => d.text.includes(doc.token))
/** What was written, as someone reads it. */
export const readable = (text: string) =>
  text.replace(/〔([^〔〕\n]+)〕/g, "$1")
/** Taking a bit off a Doc's name takes all of it out. */
export function withoutBroken(text: string, docs: DocLink[]) {
  for (const { token } of docs)
    if (!text.includes(token))
      text = text.replace(token.slice(0, -1), "").replace(token.slice(1), "")
  return text
}
export function messageBody(d: Draft) {
  if (d.files.some((f) => !f.file)) throw Error("Finish uploading attachments.")
  return [
    ...d.comments.map(commentMarkdown),
    readable(
      withDocLinks(
        d.text.trim(),
        d.docs.map((doc) => ({
          ...doc,
          href:
            documentPath(doc.spaceId, doc.path) +
            (doc.documentId && "?wtRef=" + encodeURIComponent(doc.documentId)),
        }))
      )
    ),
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
