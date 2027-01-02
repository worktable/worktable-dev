import { useContext, useEffect, useRef, useState } from "react"
import { Text, View } from "react-native"
import { useQueryClient } from "@tanstack/react-query"
import { randomUUID } from "expo-crypto"
import Check from "lucide-react-native/icons/check"
import type { ThreadMessage } from "../../../packages/types/src/threads"
import { answerPlaceholder, noteHint } from "../../web/src/lib/question-words"
import { request, RequestError } from "./device"
import { holdSend, justAnswered } from "./held"
import { Asks, ItemFrame, ItemPlace } from "./ItemFrame"
import { useTyping } from "./KeyboardRoom"
import type { Waiting } from "./model"
import { ViewerBar, ViewerFoot } from "./FilePreview"
import { FadeIn } from "./motion"
import {
  open,
  useFollow,
  type Nav,
  type Routes,
  type Screen,
} from "./navigation"
import {
  JoinRequest,
  PausedComments,
  Undelivered,
  VisitorComments,
} from "./OtherItems"
import { AnswerBox, QuestionCard } from "./Question"
import { useDraft } from "./drafts"
import { useAnswer, useClosed, useQuestions } from "./questions"
import { RichMessage } from "./RichMessage"
import { forgetPending } from "./sending"
import {
  base,
  fromRow,
  refresh,
  threadLists,
  usePending,
  useRead,
  useSession,
} from "./session"
import { SkillJob } from "./SkillJob"
import { Busy, Failure } from "./states"
import { Swipe } from "./Swipe"
import {
  Action,
  Empty,
  layout as s,
  sheetGone,
  Top,
  useColors,
  useLarge,
} from "./ui"

export type ItemNav = Parameters<typeof useFollow>[0]

/** Lets something go without answering it. */
export function useLetGo() {
  const { origin, workspace } = useSession()
  const cache = useQueryClient()
  return (row: Waiting, undone?: () => void) =>
    holdSend(
      {
        closes: [row.id],
        said: row.question ? "Dismissed" : "Done",
        problem: "Couldn’t mark this done",
        undone,
        send: async () => {
          try {
            await request(
              origin,
              "pending/done",
              "POST",
              {
                id: row.id,
                at: row.at && new Date(row.at).toISOString(),
              },
              workspace.contentEpoch
            )
          } catch (error) {
            // Answered or taken back since: it is closed all the same.
            if (!(error instanceof RequestError && error.status === 404))
              throw error
          }
          forgetPending(cache, row.id)
          refresh(cache, ...threadLists, "pending")
        },
      },
      !!undone
    )
}

/** What an item leads to can be read and answered in one go. */
export function carrying(nav: ItemNav, id: string): ItemNav {
  return {
    ...nav,
    push: (...args: Parameters<Nav["push"]>) => {
      const [name, params] = args
      if (name === "Web")
        nav.push("Web", { ...(params as Routes["Web"]), inbox: id })
      else nav.push(...args)
    },
  }
}

/** The Inbox one thing at a time: what is answered makes way for the next. */
export function ItemScreen({ route, navigation }: Screen<"Item">) {
  const pending = usePending()
  const c = useColors()
  const { rows } = pending
  const [id, show] = useState(route.params.id)
  // Back from a Doc, which says what comes next.
  useEffect(() => show(route.params.id), [route.params.id, route.params.jump])
  // Where the open one sits, so that once it is closed the next takes over.
  const [place, setPlace] = useState(0)
  const found = rows.findIndex((row) => row.id === id)
  const at = found < 0 ? Math.min(place, rows.length - 1) : found
  // Answered somewhere else while someone writes here: what they wrote about
  // stays in front of them until they are done with it.
  const closed = useClosed()
  const writing = useRef(new Set<string>())
  const typing = useTyping()
  const last = useRef<Waiting>(undefined)
  const stays =
    found < 0 &&
    writing.current.has(id) &&
    last.current?.id === id &&
    !closed.has(id) &&
    !closed.has(last.current.messageId ?? "")
      ? last.current
      : undefined
  const row = stays ?? rows[at]
  last.current = row
  if (found >= 0 && found !== place) setPlace(found)
  if (found < 0 && row && !stays) show(row.id)
  // One that was just answered is still drawn on its way out.
  const drawn = useRef(new Map<string, Waiting>())
  drawn.current = new Map(
    [...drawn.current.values(), ...rows, ...(row ? [row] : [])].map((one) => [
      one.id,
      one,
    ])
  )
  /** What is on either side of one, or of where it was. */
  const beside = (id: string) => {
    const at = rows.findIndex((one) => one.id === id)
    return at < 0
      ? { previous: rows[place - 1]?.id, next: rows[place]?.id }
      : { previous: rows[at - 1]?.id, next: rows[at + 1]?.id }
  }
  return (
    <>
      <Top
        title="Inbox"
        right={
          rows.length > 1 && (
            <Text style={[s.detail, { color: c.muted, marginRight: 10 }]}>
              {at + 1} of {rows.length}
            </Text>
          )
        }
        back={() => navigation.goBack()}
      />
      {row ? (
        <View style={s.fill} onStartShouldSetResponderCapture={justAnswered}>
          <Swipe
            at={row.id}
            {...beside(row.id)}
            go={show}
            // A finger in a field moves its cursor.
            locked={typing}
            page={(id) => {
              const row = drawn.current.get(id)
              return row ? (
                <Page
                  // The next question in a thread opens fresh.
                  key={row.messageId || row.id}
                  row={row}
                  {...beside(id)}
                  several={rows.length > 1}
                  show={show}
                  navigation={navigation}
                  writing={(on) => {
                    if (on) writing.current.add(id)
                    else writing.current.delete(id)
                  }}
                />
              ) : null
            }}
          />
        </View>
      ) : pending.data ? (
        <Empty icon={Check} title="You’re all caught up" />
      ) : pending.isError ? (
        <Failure retry={() => void pending.refetch()} />
      ) : (
        <Busy round />
      )}
    </>
  )
}

function Page({
  row,
  previous,
  next,
  several,
  show,
  navigation,
  writing,
}: {
  row: Waiting
  previous?: string
  next?: string
  several: boolean
  show: (id: string) => void
  navigation: ItemNav
  writing: (on: boolean) => void
}) {
  const nav = carrying(navigation, row.id)
  return (
    <ItemPlace
      value={{
        steps: several
          ? {
              previous: previous ? () => show(previous) : undefined,
              next: next ? () => show(next) : undefined,
            }
          : undefined,
      }}
    >
      <Opened
        row={row}
        visit={() => open(nav, fromRow(row))}
        undone={() => show(row.id)}
        nav={nav}
        writing={writing}
      />
    </ItemPlace>
  )
}

type Shown = {
  row: Waiting
  /** Opens where it lives. */
  visit: () => void
  undone: () => void
}

/** Every kind is finished here, and the next one takes its place. */
export function Opened({
  nav,
  writing,
  ...shown
}: Shown & { nav: ItemNav; writing: (on: boolean) => void }) {
  const { row, visit } = shown
  const { item } = row
  switch (item?.kind) {
    case "skillProposal":
      return <SkillJob {...shown} item={item} />
    case "deliveryFailed":
      return <Undelivered {...shown} item={item} />
    case "agentJoinRequest":
      return <JoinRequest {...shown} item={item} />
    case "visitorComments":
      return <VisitorComments {...shown} item={item} />
    case "visitorCommentsPaused":
      return <PausedComments {...shown} item={item} />
  }
  if (row.here) return <Asked {...shown} nav={nav} writing={writing} />
  return (
    <ItemFrame row={row} visit={visit}>
      <Asks title={row.asks} />
      <View style={{ marginTop: 20 }}>
        <Action outline label={row.opens} onPress={visit} />
      </View>
    </ItemFrame>
  )
}

/** Someone's question or message, answered or let go. */
function Asked({
  row,
  nav,
  visit,
  undone,
  writing,
}: Shown & {
  nav: ItemNav
  /** Told whether something is written here that hasn't gone. */
  writing: (on: boolean) => void
}) {
  const c = useColors()
  const { over } = useContext(ItemPlace)
  const cache = useQueryClient()
  const { origin, workspace } = useSession()
  const follow = useFollow(nav)
  const letGo = useLetGo()
  const send = useAnswer()
  // The same while others write there, as this screen is.
  const { draft, store } = useDraft("inbox/" + (row.messageId || row.id))
  const reply = draft.text
  const write = (text: string) => {
    store.change({ text })
    store.persist()
  }
  const asked = {
    space: row.spaceId,
    thread: row.threadId ?? "",
    title: row.title,
    message: row.messageId ?? "",
    asker: row.who,
    undone,
  }
  const questions = useQuestions(
    row.question && { ...asked, set: row.question }
  )
  const written = !!(questions ? questions.text : reply).trim()
  useEffect(() => {
    writing(written)
    return () => writing(false)
  }, [written])
  function sendReply() {
    const body = reply.trim()
    const back = () => write(body)
    write("")
    if (row.threadId)
      return send(
        asked,
        body,
        {
          // A reply asks an agent to go on, and asks a person nothing.
          to: row.fromAgent ? row.actorId : undefined,
          // What they read, whatever has come since.
          read: row.wordsId ?? row.messageId,
        },
        back
      )
    const { person } = workspace
    const idempotencyKey = randomUUID()
    holdSend(
      {
        closes: [row.id],
        said: "Sent to " + row.who,
        problem: "Couldn’t send your reply",
        undone,
        back,
        send: async () => {
          await request(
            origin,
            `spaces/${encodeURIComponent(row.spaceId!)}/annotations/${row.annotationId}/replies`,
            "POST",
            {
              body,
              idempotencyKey,
              author: person && {
                type: "user",
                id: person.id,
                name: person.name,
              },
            },
            workspace.contentEpoch
          )
          forgetPending(cache, row.id)
          refresh(cache, "pending")
        },
      },
      true
    )
  }
  // Above the keyboard, large letters leave room for the writing alone.
  const typing = useTyping()
  const crowded = useLarge() && typing
  const hint =
    !crowded && questions?.text.trim() && noteHint(questions.question)
  return (
    <ItemFrame
      row={row}
      visit={visit}
      aside={{
        label: !questions
          ? "Done"
          : // Over a Doc, it isn't the sheet that goes.
            over
            ? "Dismiss Question"
            : "Dismiss",
        run: () => letGo(row, undone),
      }}
      footer={
        <>
          {!!hint && (
            <Text
              maxFontSizeMultiplier={1.6}
              style={[
                s.detail,
                { color: c.muted, paddingHorizontal: 8, paddingBottom: 8 },
              ]}
            >
              {hint}
            </Text>
          )}
          {questions ? (
            <AnswerBox
              value={questions.text}
              change={questions.setText}
              send={() => questions.answer({ text: questions.text.trim() })}
              placeholder={answerPlaceholder(questions.question)}
            />
          ) : (
            <AnswerBox
              value={reply}
              change={(text) => store.change({ text })}
              send={sendReply}
              placeholder={"Reply to " + row.who}
            />
          )}
        </>
      }
    >
      {questions ? (
        <FadeIn grow key={questions.step}>
          <QuestionCard
            questions={questions}
            note={questions.text}
            follow={follow}
          />
        </FadeIn>
      ) : (
        <ViewerFoot
          value={(_, close) => (
            <ViewerBar>
              <AnswerBox
                value={reply}
                change={(text) => store.change({ text })}
                send={() => {
                  close()
                  void sheetGone().then(sendReply)
                }}
                placeholder={"Reply to " + row.who}
              />
            </ViewerBar>
          )}
        >
          <Words row={row} follow={follow} visit={visit} />
        </ViewerFoot>
      )}
    </ItemFrame>
  )
}

/** What they wrote. A long message is read whole once it is open. */
function Words({
  row,
  follow,
  visit,
}: {
  row: Waiting
  follow: (path: string, title?: string) => void
  visit: () => void
}) {
  const c = useColors()
  const path = base(row.spaceId) + "/" + row.threadId
  const { data } = useRead<{ message: ThreadMessage }>(
    path + "/messages/" + (row.wordsId ?? row.messageId),
    !!row.threadId
  )
  return row.threadId && data ? (
    <RichMessage
      body={data.message.body}
      path={path}
      web={follow}
      jump={visit}
      menu={visit}
    />
  ) : (
    <Text style={[s.body, { color: c.ink }]}>{row.asks}</Text>
  )
}
