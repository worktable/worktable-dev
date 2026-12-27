import {
  answerMessage,
  documentReferenceHref,
  parseDocumentReference,
  questionMessage,
  threadQuestions,
  type ThreadAnswer,
  type ThreadLocation,
  type ThreadPostResult,
  type ThreadQuestion,
  type ThreadQuestionLink,
} from "@worktable/types"
import { documentAt } from "./document-query.ts"
import { requireParticipant, resolveParticipant } from "./participant-store.ts"
import { canAccessSpace } from "./team-policy.ts"
import {
  postThreadMessage,
  postThreadMessageWithStored,
  type PostThreadInput,
  type ThreadIdentity,
} from "./thread-service.ts"
import { ThreadError, readThread, withdrawThreadAsk } from "./thread-store.ts"
import { writtenInAppByPerson } from "./written-in-app.ts"

/** A question as an agent writes it: choices and links by name. */
export interface AskedQuestion {
  kind: ThreadQuestion["kind"]
  question: string
  context: string
  choices?: { label: string; note?: string }[]
  recommended?: string
  link?: string
}

/** A review with no choices of its own still has one tap that lets it go on. */
const REVIEW_CHOICES = [{ label: "Looks Good" }]

/**
 * An agent asks a person: an ordinary message assigned to them that says the
 * questions in words, with what the app draws as choices kept beside it.
 */
export async function askInThread(
  identity: ThreadIdentity,
  {
    questions,
    ...post
  }: Omit<PostThreadInput, "body" | "question" | "answers"> & {
    to: string
    questions: AskedQuestion[]
  }
): Promise<ThreadPostResult> {
  const person = await requireParticipant(post.to)
  if (person.kind !== "human")
    throw new ThreadError(
      "FORBIDDEN",
      `${person.name} is an agent. Ask agents with worktable_threads_post.`
    )
  const question = {
    questions: await Promise.all(
      questions.map((asked) => storedQuestion(identity, asked))
    ),
  }
  return postThreadMessage(identity, {
    ...post,
    body: questionMessage(question),
    question,
  })
}

async function storedQuestion(
  identity: ThreadIdentity,
  { kind, question, context, choices, recommended, link }: AskedQuestion
): Promise<ThreadQuestion> {
  if (kind === "review" && !link)
    throw new ThreadError(
      "FORBIDDEN",
      "A review needs link: the Doc or page to look at."
    )
  // What to change is written, so a review has one thing to press: a choice
  // such as "Needs changes" would tell the agent nothing.
  const review = kind === "review"
  const offered = review
    ? REVIEW_CHOICES
    : choices?.length
      ? choices
      : undefined
  const pick = review ? undefined : recommended?.trim().toLowerCase()
  const index = pick
    ? (offered?.findIndex(({ label }) => label.trim().toLowerCase() === pick) ??
      -1)
    : undefined
  if (index === -1)
    throw new ThreadError(
      "FORBIDDEN",
      "recommended must be the label of one of the choices."
    )
  return {
    kind,
    question,
    context,
    ...(offered ? { choices: offered } : {}),
    ...(index === undefined ? {} : { recommended: index }),
    ...(link ? { link: await questionLink(identity, link) } : {}),
  }
}

/** An agent takes back what it asked: nobody has to answer it any more. */
export async function withdrawQuestion(
  identity: ThreadIdentity,
  input: { location: ThreadLocation; threadId: string; messageId: string }
): Promise<{ threadId: string; revision: number; withdrawn: boolean }> {
  const { participant } = await resolveParticipant(identity)
  const thread = await readThread(input.location, input.threadId)
  const message = thread.messages.find(({ id }) => id === input.messageId)
  if (
    message?.authorMemberId !== participant.id ||
    !threadQuestions(thread)[message.id] ||
    !message.responseRequest
  )
    throw new ThreadError(
      "THREAD_NOT_FOUND",
      "You asked no question in that message."
    )
  const { thread: stored, changed } = await withdrawThreadAsk(
    input.location,
    thread.id,
    message.id,
    message.responseRequest.identityId
  )
  return { threadId: stored.id, revision: stored.revision, withdrawn: changed }
}

/** A Doc of this Worktable by its address there, or any other web page. */
async function questionLink(
  identity: ThreadIdentity,
  link: string
): Promise<ThreadQuestionLink> {
  let url: URL | undefined
  try {
    url = new URL(link, "http://worktable.invalid")
  } catch {
    // Refused below with what a link may be.
  }
  const [, space, encoded] =
    url?.pathname.match(/\/spaces\/([^/]+)\/documents\/(.+)$/) ?? []
  if (space && encoded) {
    const spaceId = decodeURIComponent(space)
    const { path } = parseDocumentReference(encoded)
    const document =
      path && canAccessSpace(spaceId, "read")
        ? await documentAt(spaceId, path)
        : undefined
    if (document)
      return {
        title: document.title,
        href: documentReferenceHref(spaceId, document.path),
      }
  }
  if (
    !url ||
    url.host === "worktable.invalid" ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new ThreadError(
      "FORBIDDEN",
      "link must be a Doc's urlToSendInChat or a web address."
    )
  return {
    title: `${url.host}${url.pathname === "/" ? "" : url.pathname}`.slice(
      0,
      200
    ),
    href: url.href,
  }
}

/**
 * A person answers a message's questions in the app: a reply to it that says
 * the answers in words, sent to the agent that asked.
 */
export async function answerThreadQuestions(
  identity: ThreadIdentity,
  input: {
    location: ThreadLocation
    threadId: string
    messageId: string
    answers: ThreadAnswer[]
    idempotencyKey: string
  }
) {
  if (!writtenInAppByPerson(identity))
    throw new ThreadError("FORBIDDEN", "Only a person can answer in the app.")
  const thread = await readThread(input.location, input.threadId)
  const asked = threadQuestions(thread)[input.messageId]
  const message = thread.messages.find(({ id }) => id === input.messageId)
  if (!asked || !message)
    throw new ThreadError("THREAD_NOT_FOUND", "Question not found")
  return postThreadMessageWithStored(identity, {
    location: input.location,
    threadId: input.threadId,
    idempotencyKey: input.idempotencyKey,
    responseTo: message.id,
    responseIdentityId: message.authorIdentityId,
    body: answerMessage(asked, input.answers),
    answers: input.answers,
  })
}
