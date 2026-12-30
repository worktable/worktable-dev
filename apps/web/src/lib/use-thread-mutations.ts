import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import type {
  Reaction,
  ThreadLocation,
  ThreadMessage,
  ThreadPostResponse,
  ThreadReadResult,
} from "@worktable/types"
import { threadLocationKey } from "@worktable/types"
import { isSpaceLive, THREAD_STREAM } from "./space-observation"
import {
  assignThreadMessage,
  createThread,
  postThreadReply,
  reactToThreadMessage,
  readThread,
  readThreadMessage,
} from "./threads-api"
import {
  mergeThreadPage,
  threadListKeys,
  threadQueryKeys,
} from "./threads-queries"

/** Whether this tab hears changes to threads at the location as they happen. */
function threadChangesLive(location: ThreadLocation): boolean {
  return (
    isSpaceLive(THREAD_STREAM) ||
    (location.kind === "space" && isSpaceLive(location.spaceId))
  )
}

// The server announces every thread change; while this tab hears them, it
// applies them as they arrive. Otherwise read the affected queries now.
function refreshThreads(
queryClient: QueryClient,
target: ThreadLocation,
threadId?: string
) {
  if (threadChangesLive(target)) return
  for (const queryKey of [
    ...threadListKeys(target),
    ...(threadId ? [threadQueryKeys.detail(target, threadId)] : []),
  ]) {
    void queryClient.invalidateQueries({ queryKey, exact: true })
  }
}

/** Shows a message the server took, wherever its thread is open. */
export function useShowPosted() {
  const queryClient = useQueryClient()
  const showPosted = async (posted: ThreadPostResponse) => {
    const queryKey = threadQueryKeys.detail(posted.location, posted.threadId)
    // A read that began before the post would land without the message.
    await queryClient.cancelQueries({ queryKey, exact: true })
    const { thread, complete } = applyPostedThreadMessage(
      queryClient.getQueryData<ThreadReadResult>(queryKey),
      posted
    )
    if (thread) queryClient.setQueryData(queryKey, thread)
    if (!complete) {
      void queryClient.invalidateQueries({ queryKey, exact: true })
    }
    // The thread's own update also carries what the post changed elsewhere,
    // such as the request it answered; without the stream, read the thread.
    refreshThreads(queryClient, posted.location, posted.threadId)
  }
  return showPosted
}

export function useThreadMutations(location: ThreadLocation) {
  const queryClient = useQueryClient()
  const showPosted = useShowPosted()

  return {
    assignMessage: useMutation({
      mutationFn: (input: {
        threadId: string
        messageId: string
        identityId: string | null
      }) =>
        assignThreadMessage(
          location,
          input.threadId,
          input.messageId,
          input.identityId
        ),
      onMutate: async (input) => {
        const queryKey = threadQueryKeys.detail(location, input.threadId)
        await queryClient.cancelQueries({ queryKey, exact: true })
        queryClient.setQueryData<ThreadReadResult>(queryKey, (current) =>
          applyThreadAssignment(current, input.messageId, input.identityId)
        )
      },
      onError: (_error, input) => {
        void queryClient.invalidateQueries({
          queryKey: threadQueryKeys.detail(location, input.threadId),
          exact: true,
        })
      },
      onSuccess: (_result, input) =>
        refreshThreads(queryClient, location, input.threadId),
    }),
    react: useMutation({
      mutationFn: (input: {
        threadId: string
        messageId: string
        emoji: string
        remove: boolean
        /** The viewer's own reaction, shown before the server answers. */
        reactions: Reaction[] | undefined
      }) =>
        reactToThreadMessage(location, input.threadId, input.messageId, {
          emoji: input.emoji,
          remove: input.remove,
        }),
      onMutate: async (input) => {
        const queryKey = threadQueryKeys.detail(location, input.threadId)
        await queryClient.cancelQueries({ queryKey, exact: true })
        queryClient.setQueryData<ThreadReadResult>(queryKey, (current) =>
          applyThreadMessageChange(current, input.messageId, (message) =>
            withMessageReactions(message, input.reactions)
          )
        )
      },
      onError: (_error, input) => {
        void queryClient.invalidateQueries({
          queryKey: threadQueryKeys.detail(location, input.threadId),
          exact: true,
        })
      },
      onSuccess: (result, input) => {
        // Only the reactions, and only when nothing newer has: a thread read
        // at a later revision, or a later reaction's answer, already holds
        // them, and the rest of the message may have moved on.
        const key = `${threadLocationKey(location)}:${input.threadId}:${input.messageId}`
        if ((reactionRevisions.get(key) ?? 0) > result.revision) return
        reactionRevisions.set(key, result.revision)
        queryClient.setQueryData<ThreadReadResult>(
          threadQueryKeys.detail(location, input.threadId),
          (current) =>
            current && current.thread.revision > result.revision
              ? current
              : applyThreadMessageChange(current, input.messageId, (message) =>
                  withMessageReactions(message, result.message.reactions)
                )
        )
      },
    }),
    loadOlder: useMutation({
      mutationFn: (input: { threadId: string; before: number }) =>
        readThread(location, input.threadId, { before: input.before }),
      onSuccess: (older, input) => {
        queryClient.setQueryData<ThreadReadResult>(
          threadQueryKeys.detail(location, input.threadId),
          (current) => mergeThreadPage(current, older)
        )
      },
    }),
    loadReplyTarget: useMutation({
      mutationFn: async (input: { threadId: string; messageId: string }) => {
        const { message } = await readThreadMessage(
          location,
          input.threadId,
          input.messageId
        )
        const queryKey = threadQueryKeys.detail(location, input.threadId)
        let current = queryClient.getQueryData<ThreadReadResult>(queryKey)
        if (!current) {
          return readThread(location, input.threadId, {
            before: message.sequence + 1,
          })
        }
        while (message.sequence < current.oldestCursor && current.hasOlder) {
          const previousOldest = current.oldestCursor
          const page = await readThread(location, input.threadId, {
            before: previousOldest,
          })
          current = mergeThreadPage(current, page)
          if (current.oldestCursor >= previousOldest) break
        }
        if (
          !current.messages.some((candidate) => candidate.id === message.id)
        ) {
          throw new Error("Could not load this reply. Try again.")
        }
        return current
      },
      onSuccess: (page, input) => {
        queryClient.setQueryData<ThreadReadResult>(
          threadQueryKeys.detail(location, input.threadId),
          page
        )
      },
    }),
    create: useMutation({
      mutationFn: (input: {
        to?: string
        notifyIdentityIds?: string[]
        responseIdentityId?: string | null
        body: string
        attachmentIds?: string[]
        idempotencyKey: string
      }) => createThread(location, input),
      onSuccess: showPosted,
    }),
    reply: useMutation({
      mutationFn: (input: {
        threadId: string
        body: string
        privateToAgent?: boolean
        attachmentIds?: string[]
        idempotencyKey: string
        notifyIdentityIds?: string[]
        responseIdentityId?: string | null
        inReplyTo?: string
        responseTo?: string | null
        answering?: string
      }) =>
        postThreadReply(location, input.threadId, {
          body: input.body,
          privateToAgent: input.privateToAgent,
          attachmentIds: input.attachmentIds,
          idempotencyKey: input.idempotencyKey,
          notifyIdentityIds: input.notifyIdentityIds,
          responseIdentityId: input.responseIdentityId,
          inReplyTo: input.inReplyTo,
          responseTo: input.responseTo,
          ...(input.answering ? { answering: input.answering } : {}),
        }),
      // The composer clears as soon as the post succeeds; nothing is reread.
      onSuccess: showPosted,
    }),
  }
}

/**
 * The thread revision of the newest reaction answer applied to each message,
 * so an older answer that arrives later doesn't undo a newer one.
 */
const reactionRevisions = new Map<string, number>()

function withMessageReactions(
  message: ThreadMessage,
  reactions: Reaction[] | undefined
): ThreadMessage {
  const next = { ...message }
  if (reactions) next.reactions = reactions
  else delete next.reactions
  return next
}

/**
 * Show a posted message in the open thread from the post response. A gap
 * before it, from messages this tab has not seen, is filled by a read.
 */
export function applyPostedThreadMessage(
  current: ThreadReadResult | undefined,
  posted: ThreadPostResponse
): { thread: ThreadReadResult | undefined; complete: boolean } {
  const message = posted.message
  if (!current || !message) return { thread: current, complete: !current }
  if (current.messages.some((candidate) => candidate.id === message.id)) {
    return { thread: current, complete: true }
  }
  const messages = [...current.messages, message].sort(
    (left, right) => left.sequence - right.sequence
  )
  const activity = posted.activity
  const activities = activity
    ? current.activities
        .filter(
          (candidate) =>
            candidate.messageId !== activity.messageId ||
            candidate.identityId !== activity.identityId
        )
        .concat(activity)
    : current.activities
  return {
    thread: {
      ...current,
      thread: { ...current.thread, messages },
      messages,
      cursor: Math.max(current.cursor, message.sequence),
      activities,
      activity: activities.at(-1),
    },
    complete: message.sequence <= current.cursor + 1,
  }
}

/** The open thread with one message changed; nothing else about it moves. */
function applyThreadMessageChange(
  current: ThreadReadResult | undefined,
  messageId: string,
  change: (message: ThreadMessage) => ThreadMessage
): ThreadReadResult | undefined {
  if (!current) return current
  const update = (message: ThreadMessage) =>
    message.id === messageId ? change(message) : message
  return {
    ...current,
    thread: {
      ...current.thread,
      messages: current.thread.messages.map(update),
    },
    messages: current.messages.map(update),
  }
}

export function applyThreadAssignment(
  current: ThreadReadResult | undefined,
  messageId: string,
  identityId: string | null
): ThreadReadResult | undefined {
  if (!current) return current
  const activities = current.activities.filter(
    (activity) => activity.messageId !== messageId
  )
  const update = (message: ThreadReadResult["messages"][number]) =>
    message.id === messageId
      ? {
          ...message,
          notifyIdentityIds: identityId
            ? message.notifyIdentityIds.filter(
                (candidateId) => candidateId !== identityId
              )
            : message.notifyIdentityIds,
          responseRequest: identityId
            ? { identityId, status: "open" as const }
            : undefined,
        }
      : message
  return {
    ...current,
    thread: {
      ...current.thread,
      messages: current.thread.messages.map(update),
    },
    messages: current.messages.map(update),
    activities,
    activity:
      current.activity?.messageId === messageId
        ? activities.at(-1)
        : current.activity,
  }
}
