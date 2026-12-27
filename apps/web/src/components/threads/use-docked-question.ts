import { useMemo, useSyncExternalStore } from "react"
import {
  answerMessage,
  messageQuestion,
  questionMessage,
  type ThreadLocation,
  type ThreadMessage,
  type ThreadReadResult,
} from "@worktable/types"
import { closedHere } from "@/lib/held-send"
import { answersOnTheirWay, useQuestions } from "@/lib/questions"

const NONE: ThreadMessage[] = []

/**
 * The oldest question the thread still asks the reader, for above its message
 * box, and the messages with it taken out of them until it is answered.
 */
export function useDockedQuestion(
  location: ThreadLocation,
  data: ThreadReadResult | undefined
) {
  const closed = useSyncExternalStore(closedHere.subscribe, closedHere.get)
  const messages = data?.thread.messages ?? NONE
  const identities = data?.thread.identities
  const viewerIdentities = useMemo(
    () =>
      new Set(
        identities?.flatMap((identity) =>
          identity.memberId === data?.viewerMemberId ? [identity.id] : []
        )
      ),
    [identities, data?.viewerMemberId]
  )
  const open = messages.find(
    (message) =>
      messageQuestion(message) &&
      message.responseRequest?.status === "open" &&
      viewerIdentities.has(message.responseRequest.identityId) &&
      !closed.has(message.id)
  )
  const set = open && messageQuestion(open)
  const questions = useQuestions(
    open && set
      ? {
          location,
          threadId: data!.thread.id,
          messageId: open.id,
          asker:
            identities?.find(({ id }) => id === open.authorIdentityId)?.name ??
            "your agent",
          set,
        }
      : undefined
  )
  const openId = open?.id
  const shown = useMemo(() => {
    if (!messages.some(messageQuestion)) return messages
    const list = messages.flatMap((message): ThreadMessage[] => {
      const asked = messageQuestion(message)
      if (!asked) return [message]
      if (message.id === openId) return []
      return [{ ...message, body: questionMessage(asked, { choices: false }) }]
    })
    // An answer shows at once, while it can still be taken back.
    for (const message of messages) {
      const answers =
        message.responseRequest?.status === "open" && closed.has(message.id)
          ? answersOnTheirWay(message.id)
          : undefined
      if (!answers || !data) continue
      list.push({
        id: `sending_${message.id}`,
        sequence: messages.at(-1)!.sequence + 1,
        authorIdentityId: data.viewerIdentityId,
        authorMemberId: data.viewerMemberId,
        notifyIdentityIds: [],
        body: answerMessage(messageQuestion(message)!, answers),
        idempotencyKey: `sending_${message.id}`,
        createdAt: new Date().toISOString(),
      } as ThreadMessage)
    }
    return list
  }, [messages, openId, closed, data])
  return { questions, messages: shown }
}
