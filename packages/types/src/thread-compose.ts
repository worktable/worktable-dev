import {
  THREAD_IDENTITY_NAME_MAX_LENGTH,
  type ConversationIdentity,
  type ThreadMember,
  type ParticipantRef,
} from "./threads"
import { threadLinkLabel } from "./thread-files"
export type ConversationIdentityOption = Pick<
  ConversationIdentity,
  "id" | "memberId" | "name" | "default"
>

/**
 * The agent a person talks to one-to-one, whom their messages there address
 * without saying so, as the thread's first message did.
 */
export function directAgentIdentity(
  members: ThreadMember[],
  identities: ConversationIdentityOption[],
  participants: Array<Pick<ParticipantRef, "id">>,
  viewerMemberId?: string
): ConversationIdentityOption | undefined {
  if (!viewerMemberId || members.length !== 2) return undefined
  const viewer = members.find((member) => member.id === viewerMemberId)
  if (viewer?.kind !== "human") return undefined
  const agent = members.find(
    (member) => member.id !== viewerMemberId && member.kind === "agent"
  )
  if (
    !agent ||
    !participants.some((participant) => participant.id === agent.id)
  )
    return undefined
  return identities.find(
    (identity) => identity.memberId === agent.id && identity.default
  )
}

export interface DraftComment {
  key: string
  messageId: string
  author: string
  quote: string
  text: string
}

// A quote is evidence, never another request to an @name or another file link.
// Keep the source address and words readable by plain-text agents too.
export function commentMarkdown(comment: DraftComment) {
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

/**
 * How a Doc linked in a message reads while it is written: its name in brackets
 * nobody types. It becomes a link when the message goes, unless its name was
 * changed or taken out.
 */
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

export function withDocLinks(
  value: string,
  docs: Array<{ token: string; title?: string; href: string }>
) {
  const byToken = new Map(docs.map((doc) => [doc.token, doc]))
  return value.replace(/〔[^〔〕\n]+〕/g, (token) => {
    const doc = byToken.get(token)
    if (!doc) return token
    const href = doc.href.replaceAll("(", "%28").replaceAll(")", "%29")
    return `[${threadLinkLabel(doc.title ?? token.slice(1, -1))}](${href})`
  })
}

/** An @ being typed, and the words after it up to the cursor. */
export interface ThreadMentionQuery {
  start: number
  end: number
  query: string
}

const THREAD_MENTION_QUERY_PATTERN = new RegExp(
  `(?:^|[^\\p{L}\\p{N}_@])@([^\\n@]{0,${THREAD_IDENTITY_NAME_MAX_LENGTH}})$`,
  "u"
)

export function threadMentionQuery(
  value: string,
  cursor: number
): ThreadMentionQuery | undefined {
  const match = THREAD_MENTION_QUERY_PATTERN.exec(value.slice(0, cursor))
  if (!match) return undefined
  const query = match[1] ?? ""
  return {
    start: cursor - query.length - 1,
    end: cursor,
    query: query.trimStart(),
  }
}

/** Puts something in place of what was typed after the @. */
export function replaceThreadMention(
  value: string,
  mention: Pick<ThreadMentionQuery, "start" | "end">,
  words: string
): { value: string; cursor: number } {
  const suffix = value.slice(mention.end)
  const token = words + (/^\s/u.test(suffix) ? "" : " ")
  return {
    value: value.slice(0, mention.start) + token + suffix,
    cursor: mention.start + token.length,
  }
}

export interface ThreadSubmissionIdentity {
  fingerprint: string
  idempotencyKey: string
}

/**
 * Keep one request identity for an unchanged draft. A lost HTTP response can
 * then be retried without creating another durable message.
 */
export function retainThreadSubmission(
  current: ThreadSubmissionIdentity | undefined,
  fingerprint: string,
  createIdempotencyKey: () => string
): ThreadSubmissionIdentity {
  if (current?.fingerprint === fingerprint) return current
  return {
    fingerprint,
    idempotencyKey: createIdempotencyKey(),
  }
}

/**
 * The request a send makes. A draft sent before and left unchanged is the
 * same message: it keeps its key, and, if the responder it was sent with is
 * the only difference, that responder too, so a retry after a lost response
 * finds the message already posted instead of posting it twice. That happens
 * when the thread now names responders another way, as the chat look drops a
 * chosen one. Any other change sends a new message under a new key.
 *
 * A fingerprint is the attempt's intent as JSON; see `responseIdentityId`.
 */
export function retainThreadSend(
  current: ThreadSubmissionIdentity | undefined,
  fingerprint: string,
  createIdempotencyKey: () => string
): {
  submission: ThreadSubmissionIdentity
  /** The responder the earlier attempt was sent with, when it differs. */
  responseIdentityId?: string | null
} {
  if (current && current.fingerprint !== fingerprint) {
    const sent = intent(current.fingerprint)
    const now = intent(fingerprint)
    if (
      sent &&
      now &&
      sent.responseIdentityId !== now.responseIdentityId &&
      JSON.stringify({ ...sent, responseIdentityId: null }) ===
        JSON.stringify({ ...now, responseIdentityId: null })
    ) {
      return {
        submission: current,
        responseIdentityId: (sent.responseIdentityId as string | null) ?? null,
      }
    }
  }
  return {
    submission: retainThreadSubmission(
      current,
      fingerprint,
      createIdempotencyKey
    ),
  }
}

function intent(fingerprint: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(fingerprint)
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}
