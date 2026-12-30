import { useMemo, useRef } from "react"
import { Text, View } from "react-native"
import { useQueryClient } from "@tanstack/react-query"
import {
  VISITOR_COMMENT_MAX_LENGTH,
  type VisitorCommentsResponse,
} from "../../../packages/types/src/sharing"
import { LEVELS } from "../../web/src/lib/access-levels"
import { request, RequestError } from "./device"
import { useDraft } from "./drafts"
import { holdSend } from "./held"
import { Asks, AnswerTile, ItemFrame } from "./ItemFrame"
import type { ItemOf, Waiting } from "./model"
import { FadeIn } from "./motion"
import { AnswerBox } from "./Question"
import { useClosed } from "./questions"
import { forgetPending } from "./sending"
import {
  base,
  refresh,
  spaceAt,
  threadLists,
  useRead,
  useSession,
} from "./session"
import { Busy, Failure } from "./states"
import { Action, layout as s, radius, useColors } from "./ui"

type Of<K extends NonNullable<Waiting["item"]>["kind"]> = {
  row: Waiting
  item: ItemOf<K>
  visit: () => void
  /** Shows it again when what closed it is undone. */
  undone: () => void
}

type Call = [
  method: "POST" | "PATCH" | "DELETE",
  route: string,
  body?: Record<string, unknown>,
]

/** Closes something with one tap: held for Undo, then sent. */
function useClose(undone: () => void) {
  const cache = useQueryClient()
  const { origin, workspace } = useSession()
  return (
    closes: string[],
    said: string,
    [method, route, body]: Call,
    reads: string[] = [],
    /** Puts back what was written, after Undo. */
    back?: () => void
  ) =>
    holdSend(
      {
        closes,
        said,
        problem: "Couldn’t do this",
        undone,
        back,
        send: async () => {
          try {
            await request(origin, route, method, body, workspace.contentEpoch)
          } catch (error) {
            // Settled somewhere else since: it is closed all the same.
            if (!(error instanceof RequestError && error.status === 404))
              throw error
          }
          forgetPending(cache, ...closes)
          await Promise.all(
            // What closed stays out of sight until the list says so itself.
            reads.map((path) =>
              cache.invalidateQueries({ queryKey: [path], exact: true })
            )
          )
          refresh(cache, "pending")
        },
      },
      true
    )
}

/** A message of this person's that its agent never finished. */
export function Undelivered({
  row,
  item,
  visit,
  undone,
}: Of<"deliveryFailed">) {
  const c = useColors()
  const close = useClose(undone)
  const settle = (said: string, action: "retry" | "withdraw") =>
    close(
      [row.id],
      said,
      [
        "POST",
        `${base(row.spaceId)}/${item.threadId}/messages/${item.messageId}/${action}`,
        { identityId: item.identityId },
      ],
      threadLists
    )
  return (
    <ItemFrame
      row={row}
      visit={visit}
      aside={{ label: "Dismiss", run: () => settle("Dismissed", "withdraw") }}
      footer={
        <Action
          primary
          label="Send Again"
          onPress={() => settle("Sent to " + row.who, "retry")}
        />
      }
    >
      <Asks
        title={row.asks}
        about={[
          item.unconfirmed
            ? `${row.who} started on this, then went quiet. Some of it may already be done.`
            : undefined,
        ]}
      />
      {!!item.excerpt && (
        <View
          style={{
            marginTop: 16,
            padding: 14,
            borderRadius: radius.card,
            borderWidth: 1,
            borderColor: c.panelEdge,
            backgroundColor: c.panel,
          }}
        >
          <Text style={[s.body, { color: c.ink }]}>{item.excerpt}</Text>
        </View>
      )}
    </ItemFrame>
  )
}

/** A member's agent asking to join: choosing its access lets it in. */
export function JoinRequest({
  row,
  item,
  visit,
  undone,
}: Of<"agentJoinRequest">) {
  const close = useClose(undone)
  const route = "agent-connections/" + item.agentId
  return (
    <ItemFrame
      row={row}
      visit={visit}
      aside={{
        label: "Decline",
        run: () =>
          close([row.id], "Declined " + item.agentName, ["DELETE", route]),
      }}
    >
      <Asks title={row.asks} about={["Choose what it can do."]} />
      <View style={{ flexGrow: 1, minHeight: 20 }} />
      <View style={{ gap: 8 }}>
        {LEVELS.map(({ value, label, detail }) => (
          <AnswerTile
            key={value}
            label={label}
            note={detail}
            onPress={() =>
              close([row.id], "Added " + item.agentName, [
                "POST",
                route + "/approve",
                { level: value },
              ])
            }
          />
        ))}
      </View>
    </ItemFrame>
  )
}

/** A link that stopped taking comments after a burst of them. */
export function PausedComments({
  row,
  item,
  visit,
  undone,
}: Of<"visitorCommentsPaused">) {
  const close = useClose(undone)
  const accept = (said: string, acceptComments: boolean) => () =>
    close([row.id], said, [
      "PATCH",
      "shares/links/" + item.linkId,
      { comments: { acceptComments } },
    ])
  return (
    <ItemFrame row={row} visit={visit}>
      <Asks
        title="Take comments again?"
        about={[
          "Many came at once on this link, so Worktable paused new ones.",
        ]}
      />
      <View style={{ flexGrow: 1, minHeight: 20 }} />
      <View style={{ gap: 8 }}>
        <AnswerTile
          label="Take Comments"
          note="People with the link can comment again"
          onPress={accept("Taking comments", true)}
        />
        <AnswerTile
          label="Keep Them Off"
          note="The link still opens"
          onPress={accept("Comments off", false)}
        />
      </View>
    </ItemFrame>
  )
}

/** What visitors wrote on a link, one at a time. */
export function VisitorComments({
  row,
  item,
  visit,
  undone,
}: Of<"visitorComments">) {
  const c = useColors()
  const close = useClose(undone)
  const closed = useClosed()
  const comments = spaceAt(item.spaceId) + "/visitor-comments"
  const path = comments + "?documentId=" + encodeURIComponent(item.documentId)
  const { data, isError, refetch } = useRead<VisitorCommentsResponse>(path)
  // The oldest first, as they were asked.
  const waiting = useMemo(
    () =>
      (data?.comments ?? [])
        .filter(
          (comment) =>
            comment.linkId === item.linkId &&
            comment.status === "new" &&
            comment.body &&
            !closed.has(comment.id)
        )
        .reverse(),
    [data, item.linkId, closed]
  )
  // The last one is still drawn on its way out.
  const drawn = useRef(waiting[0])
  if (waiting[0]) drawn.current = waiting[0]
  const comment = drawn.current
  const { draft, store } = useDraft("visitor/" + (comment?.id ?? row.id))
  if (!comment)
    return (
      <ItemFrame row={row} visit={visit}>
        {isError && !data ? (
          <Failure retry={() => void refetch()} />
        ) : (
          <Busy round />
        )}
      </ItemFrame>
    )
  const name = comment.visitorName ?? "Visitor"
  const write = (text: string) => {
    store.change({ text })
    store.persist()
  }
  const settle = (said: string, action: string, body = {}, back?: () => void) =>
    close(
      // The last one takes the item with it.
      waiting.length > 1 ? [comment.id] : [comment.id, row.id],
      said,
      ["POST", `${comments}/${comment.id}/${action}`, body],
      [path],
      back
    )
  return (
    <ItemFrame
      row={row}
      visit={visit}
      aside={{ label: "Done", run: () => settle("Done", "done") }}
      footer={
        <AnswerBox
          value={draft.text}
          change={(text) => store.change({ text })}
          send={() => {
            const { text } = draft
            write("")
            settle("Sent to " + name, "replies", { body: text.trim() }, () =>
              write(text)
            )
          }}
          placeholder={"Reply to " + name}
          maxLength={VISITOR_COMMENT_MAX_LENGTH}
        />
      }
    >
      <FadeIn key={comment.id}>
        <View style={[s.row, { gap: 8, alignItems: "baseline" }]}>
          <Text style={[s.title, { color: c.ink }]}>{name}</Text>
          {waiting.length > 1 && (
            <Text style={[s.detail, { color: c.muted }]}>
              {waiting.length - 1} more after this
            </Text>
          )}
        </View>
        <Text style={[s.label, { color: c.ink, marginTop: 4 }]}>
          {comment.body}
        </Text>
      </FadeIn>
    </ItemFrame>
  )
}
