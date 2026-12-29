import { useEffect, useRef, useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { useQueryClient } from "@tanstack/react-query"
import { randomUUID } from "expo-crypto"
import ArrowDown from "lucide-react-native/icons/arrow-down"
import ArrowUp from "lucide-react-native/icons/arrow-up"
import Check from "lucide-react-native/icons/check"
import type { ThreadMessage } from "../../../packages/types/src/threads"
import { answerPlaceholder, noteHint } from "../../web/src/lib/question-words"
import { request, RequestError } from "./device"
import { holdSend } from "./held"
import { ItemFace } from "./Inbox"
import type { Waiting } from "./model"
import { FadeIn } from "./motion"
import { open, useFollow, type Screen } from "./navigation"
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
import { Busy, Failure } from "./states"
import {
  Action,
  Empty,
  layout as s,
  Top,
  useColors,
  useFit,
  useLarge,
} from "./ui"

type Nav = Screen<"Item">["navigation"]

/** Lets something go without answering it. */
export function useLetGo() {
  const { origin, workspace } = useSession()
  const cache = useQueryClient()
  return (row: Waiting, undone?: () => void) =>
    holdSend(
      {
        id: row.id,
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

/** The Inbox one thing at a time: what is answered makes way for the next. */
export function ItemScreen({ route, navigation: nav }: Screen<"Item">) {
  const pending = usePending()
  const { rows } = pending
  const [id, show] = useState(route.params.id)
  // Where the open one sits, so that once it is closed the next takes over.
  const [place, setPlace] = useState(0)
  const found = rows.findIndex((row) => row.id === id)
  const at = found < 0 ? Math.min(place, rows.length - 1) : found
  // Answered somewhere else while someone writes here: what they wrote about
  // stays in front of them until they are done with it.
  const closed = useClosed()
  const writing = useRef(false)
  const last = useRef<Waiting>(undefined)
  const stays =
    found < 0 &&
    writing.current &&
    last.current?.id === id &&
    !closed.has(id) &&
    !closed.has(last.current.messageId ?? "")
      ? last.current
      : undefined
  const row = stays ?? rows[at]
  last.current = row
  if (found >= 0 && found !== place) setPlace(found)
  if (found < 0 && row && !stays) show(row.id)
  return (
    <>
      <Top
        title="Inbox"
        sub={rows.length > 1 ? `${at + 1} of ${rows.length}` : undefined}
        back={() => nav.goBack()}
        right={
          rows.length > 1 && (
            <>
              <Action
                compact
                icon={ArrowUp}
                label="Previous"
                disabled={at < 1}
                onPress={() => show(rows[at - 1]!.id)}
              />
              <Action
                compact
                icon={ArrowDown}
                label="Next"
                disabled={at >= rows.length - 1}
                onPress={() => show(rows[at + 1]!.id)}
              />
            </>
          )
        }
      />
      {row ? (
        // The next question in a thread opens fresh.
        <Opened
          key={row.messageId || row.id}
          row={row}
          nav={nav}
          undone={() => show(row.id)}
          writing={(on) => {
            writing.current = on
          }}
        />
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

function Opened({
  row,
  nav,
  undone,
  writing,
}: {
  row: Waiting
  nav: Nav
  undone: () => void
  /** Told whether something is written here that hasn't gone. */
  writing: (on: boolean) => void
}) {
  const c = useColors()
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
  const visit = () => open(nav, fromRow(row))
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
        id: row.id,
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
  const large = useLarge()
  const fit = useFit()
  const away = row.here && (
    <Action
      label={questions ? "Dismiss" : "Done"}
      tone={c.muted}
      onPress={() => letGo(row, undone)}
    />
  )
  const hint = questions?.text.trim() && noteHint(questions.question)
  return (
    <View style={s.fill}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: 12,
        }}
      >
        <View style={[s.row, { gap: 12, marginBottom: 20 }]}>
          <ItemFace row={row} />
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={row.opens}
            hitSlop={8}
            onPress={visit}
            style={({ pressed }) => [s.fill, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text numberOfLines={1} style={[s.title, { color: c.ink }]}>
              {row.who}
            </Text>
            {!!row.place && (
              <Text numberOfLines={1} style={[s.detail, { color: c.muted }]}>
                {row.place}
              </Text>
            )}
          </Pressable>
          {!large && away}
        </View>
        {questions ? (
          <FadeIn grow key={questions.step}>
            <QuestionCard
              questions={questions}
              note={questions.text}
              follow={follow}
            />
          </FadeIn>
        ) : row.here ? (
          <Words row={row} follow={follow} visit={visit} />
        ) : (
          <>
            <Text
              maxFontSizeMultiplier={fit(row.asks, 26, 40)}
              style={[s.display, { color: c.ink, marginBottom: 20 }]}
            >
              {row.asks}
            </Text>
            <Action outline label={row.opens} onPress={visit} />
          </>
        )}
        {large && (
          <View style={{ alignItems: "flex-start", marginTop: 12 }}>
            {away}
          </View>
        )}
      </ScrollView>
      {row.here && (
        <View style={{ paddingHorizontal: 12, paddingBottom: 9 }}>
          {!!hint && (
            <Text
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
        </View>
      )}
    </View>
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
