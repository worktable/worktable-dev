import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  lazy,
  Suspense,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { type PendingItem, type ThreadLocation } from "@worktable/types"
import { Composer } from "@/components/composer"
import { ItemFrame } from "@/components/inbox/item-frame"
import { ItemPlace } from "@/components/inbox/item-place"
import {
  GuestReviews,
  JoinRequest,
  PausedComments,
  SpaceGuestRequest,
  SpaceQuiet,
  Undelivered,
  VisitorComments,
} from "@/components/inbox/other-items"
import { NoteHint, QuestionCard } from "@/components/inbox/question-card"
import { SkillJob } from "@/components/inbox/skill-job"
import { ViewerFoot } from "@/components/viewer/viewer-dialog"
import {
  detailKey,
  dropPending,
  finishPending,
  pendingKey,
} from "@/lib/activity"
import { prepareReply } from "@/lib/annotations-api"
import { createClientId } from "@/lib/client-id"
import { holdSend } from "@/lib/held-send"
import { HttpError } from "@/lib/http"
import { answeredHere } from "@/lib/inbox-words"
import { useActorName } from "@/lib/queries"
import { answerPlaceholder } from "@/lib/question-words"
import { useQuestions } from "@/lib/questions"
import { postThreadReply, readThreadMessage } from "@/lib/threads-api"
import { useShowPosted } from "@/lib/use-thread-mutations"

type Asked = Extract<PendingItem, { kind: "threadRequest" | "commentRequest" }>

/** Every kind is finished here, and the next one takes its place. */
export function ItemDetail({
  item,
  onUndone,
}: {
  item: PendingItem
  /** Shows it again when what closed it is undone. */
  onUndone: () => void
}) {
  switch (item.kind) {
    case "threadRequest":
    case "commentRequest":
      return answeredHere(item) ? (
        <Asked item={item} onUndone={onUndone} />
      ) : (
        <GuestReviews item={item} />
      )
    case "skillProposal":
      return <SkillJob item={item} onUndone={onUndone} />
    case "deliveryFailed":
      return <Undelivered item={item} onUndone={onUndone} />
    case "agentJoinRequest":
      return <JoinRequest item={item} onUndone={onUndone} />
    case "spaceGuest":
      return <SpaceGuestRequest item={item} onUndone={onUndone} />
    case "spaceQuiet":
      return <SpaceQuiet item={item} onUndone={onUndone} />
    case "visitorComments":
      return <VisitorComments item={item} onUndone={onUndone} />
    case "visitorCommentsPaused":
      return <PausedComments item={item} onUndone={onUndone} />
  }
}

const locationOf = (item: { spaceId: string | null }): ThreadLocation =>
  item.spaceId
    ? { kind: "space", spaceId: item.spaceId }
    : { kind: "worktable" }

/** Unsent replies, kept while the app is open: Undo and Back find them. */
const replies = new Map<string, string>()

/** Someone's question or message, answered or let go in place. */
function Asked({ item, onUndone }: { item: Asked; onUndone: () => void }) {
  const nameOf = useActorName()
  const { over } = useContext(ItemPlace)
  const queryClient = useQueryClient()
  const showPosted = useShowPosted()
  const box = useRef<HTMLTextAreaElement>(null)
  const viewerBox = useRef<HTMLTextAreaElement>(null)
  const key = pendingKey(item)
  const draftKey = detailKey(item)
  const [reply, writeReply] = useState(() => replies.get(draftKey) ?? "")
  const setReply = (text: string) => {
    replies.set(draftKey, text)
    writeReply(text)
  }
  const who = nameOf(item.from)
  const questions = useQuestions(
    item.kind === "threadRequest" && item.question
      ? {
          location: locationOf(item),
          threadId: item.threadId,
          messageId: item.messageId,
          asker: who,
          set: item.question,
          onUndone,
        }
      : undefined
  )
  const drop = () => dropPending(queryClient, [key])

  const letGo = () =>
    holdSend({
      closes: [key],
      undone: onUndone,
      said: questions ? "Dismissed" : "Done",
      send: async () => {
        try {
          await finishPending(item.id, undefined, item.at)
        } catch (error) {
          // Answered or taken back since: it is closed all the same.
          if (!(error instanceof HttpError && error.status === 404)) throw error
        }
        await drop()
      },
    })

  const sendReply = () => {
    const body = reply.trim()
    if (!body) return
    const idempotencyKey = createClientId("inbox-reply")
    const sendComment =
      item.kind === "commentRequest" &&
      prepareReply(item.spaceId, item.annotationId, body, idempotencyKey)
    holdSend({
      closes: [key],
      undone: onUndone,
      said: `Sent to ${who}`,
      send: async () => {
        if (item.kind === "threadRequest") {
          await showPosted(
            await postThreadReply(locationOf(item), item.threadId, {
              body,
              idempotencyKey,
              // What they read, whatever has come since.
              inReplyTo: item.excerptMessageId ?? item.messageId,
              // A reply asks an agent to go on, and asks a person nothing.
              ...(item.from.kind === "agent"
                ? { to: item.from.id }
                : { responseIdentityId: null }),
            })
          )
        } else if (sendComment) await sendComment()
        replies.delete(draftKey)
        await drop()
      },
    })
  }

  return (
    <ItemFrame
      item={item}
      aside={{
        label: !questions
          ? "Done"
          : // Over a Doc, it isn't the drawer that goes.
            over
            ? "Dismiss Question"
            : "Dismiss",
        run: letGo,
      }}
      footer={
        questions ? (
          <div className="flex flex-col">
            <Composer
              ref={box}
              layout="chat"
              placement="inline"
              value={questions.text}
              onChange={questions.setText}
              onSubmit={() => questions.answer({ text: questions.text.trim() })}
              pending={false}
              maxLength={10_000}
              placeholder={answerPlaceholder(questions.question)}
              label="Write your answer"
              sendLabel="Send answer"
            />
            {questions.text.trim() && <NoteHint questions={questions} />}
          </div>
        ) : (
          <Composer
            ref={box}
            layout="chat"
            placement="inline"
            value={reply}
            onChange={setReply}
            onSubmit={sendReply}
            pending={false}
            placeholder={`Reply to ${who}`}
            label="Write a reply"
            sendLabel="Send reply"
          />
        )
      }
    >
      {questions ? (
        <div
          key={questions.step}
          className="flex flex-1 animate-in flex-col duration-200 fade-in-0 slide-in-from-right-6 motion-reduce:animate-none md:flex-none"
        >
          <QuestionCard questions={questions} note={questions.text} />
        </div>
      ) : (
        <Words
          item={item}
          footer={(close) => (
            <ViewerFoot>
              <Composer
                ref={viewerBox}
                layout="chat"
                placement="inline"
                value={reply}
                onChange={setReply}
                onSubmit={() => {
                  close()
                  sendReply()
                }}
                pending={false}
                placeholder={`Reply to ${who}`}
                label="Write a reply"
                sendLabel="Send reply"
              />
            </ViewerFoot>
          )}
        />
      )}
    </ItemFrame>
  )
}

const MessageWords = lazy(() => import("@/components/inbox/message-words"))

/** What they wrote: how it begins, then all of it as the thread shows it. */
function Words({
  item,
  footer,
}: {
  item: Asked
  /** Stays under its pictures while one is open. */
  footer: (close: () => void) => ReactNode
}) {
  const asked = item.kind === "threadRequest" ? item : undefined
  const messageId = asked && (asked.excerptMessageId ?? asked.messageId)
  const { data } = useQuery({
    queryKey: ["thread-message", messageId],
    queryFn: () =>
      asked && messageId
        ? readThreadMessage(locationOf(asked), asked.threadId, messageId)
        : null,
    enabled: Boolean(asked),
    staleTime: Infinity,
  })
  const begins = (
    <p className="text-[0.9375rem] leading-[1.55rem] break-words whitespace-pre-line text-foreground">
      {item.excerpt}
    </p>
  )
  return (
    <div className="mt-5">
      {asked && messageId && data ? (
        <Suspense fallback={begins}>
          <MessageWords
            location={locationOf(asked)}
            threadId={asked.threadId}
            messageId={messageId}
            body={data.message.body}
            footer={footer}
          />
        </Suspense>
      ) : (
        begins
      )}
    </div>
  )
}
