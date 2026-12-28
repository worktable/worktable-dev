import { useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type {
  ThreadActivity,
  ThreadLifetimeResult,
  ThreadListItem,
  ThreadReadResult,
} from "../../../packages/types/src/threads"
import { withReaction } from "../../../packages/types/src/reactions"
import {
  THREAD_LIFETIME_KEY,
  type ThreadLifetimeState,
} from "../../../packages/types/src/constants"
import { notice } from "./Notice"
import {
  archiveList,
  detail,
  threadList,
  threadLists,
  type Conversation,
} from "./routes"
import { useWrite, type Patch } from "./write"

type Listed = { threads: ThreadListItem[] }

/** Everything that changes a thread or a message in it, but sending one. */
export function useThreadChanges({
  id,
  space,
}: Pick<Conversation, "id" | "space">) {
  const cache = useQueryClient()
  const write = useWrite()
  return useMemo(() => {
    const path = detail({ id, space })
    const read = () => cache.getQueryData<ThreadReadResult>([path])
    const inRead = (
      patch: Patch,
      change: (read: ThreadReadResult) => ThreadReadResult
    ) => patch<ThreadReadResult>(path, change)

    async function setLifetime(state: ThreadLifetimeState) {
      const done = await write<ThreadLifetimeResult>({
        method: "PUT",
        route: path + "/lifetime",
        body: { state },
        show: (patch) => {
          // It leaves the list it's in as soon as someone says so.
          const leaves =
            state === "archived"
              ? threadList
              : state === "temporary"
                ? archiveList
                : undefined
          if (leaves)
            patch<Listed>(leaves, (list) => ({
              ...list,
              threads: list.threads.filter((item) => item.id !== id),
            }))
        },
        refreshes: threadLists,
        problem:
          state === "archived"
            ? "Couldn’t archive this thread"
            : "Couldn’t change this thread",
      })
      if (!done) return false
      const next = done.value
      cache.setQueryData<ThreadReadResult>([path], (read) =>
        read && read.thread.revision <= next.revision
          ? {
              ...read,
              thread: {
                ...read.thread,
                [THREAD_LIFETIME_KEY]: next.lifetime,
                revision: next.revision,
              },
            }
          : read
      )
      return true
    }

    return {
      /** Says what became of it, and lets an archived one come back. */
      async lifetime(
        state: ThreadLifetimeState,
        before: { kept: boolean; archived: boolean }
      ) {
        if (!(await setLifetime(state))) return
        if (state === "archived")
          notice(
            "Archived",
            () => void setLifetime(before.kept ? "kept" : "temporary")
          )
        else if (state === "kept") notice("Kept. It won’t archive.")
        else if (before.archived) notice("Restored")
      },
      rename: (title: string, before: string) =>
        write({
          method: "PATCH",
          route: path,
          body: { title, expectedTitle: before },
          show: (patch) => {
            inRead(patch, (read) => ({
              ...read,
              thread: { ...read.thread, title },
            }))
            for (const key of threadLists)
              patch<Listed>(key, (list) => ({
                ...list,
                threads: list.threads.map((item) =>
                  item.id === id ? { ...item, title } : item
                ),
              }))
          },
          problem: "Couldn’t rename this thread",
        }),
      react(message: string, emoji: string) {
        const now = read()
        const member = now?.thread.members.find(
          (item) => item.id === now.viewerMemberId
        )
        if (!now || !member) return
        const remove = !!now.messages
          .find((item) => item.id === message)
          ?.reactions?.some(
            (item) => item.by === member.id && item.emoji === emoji
          )
        void write({
          route: path + "/messages/" + message + "/reactions",
          body: { emoji, remove },
          show: (patch) =>
            inRead(patch, (read) => ({
              ...read,
              messages: read.messages.map((item) =>
                item.id === message
                  ? {
                      ...item,
                      reactions: withReaction(
                        item.reactions,
                        { id: member.id, name: member.name, kind: "human" },
                        emoji,
                        remove,
                        new Date().toISOString()
                      ),
                    }
                  : item
              ),
            })),
          streamed: true,
          problem: "Couldn’t update the reaction",
        })
      },
      /** Tries again what an agent didn't finish, or takes it back. */
      settle: (activity: ThreadActivity, action: "retry" | "withdraw") =>
        write({
          route: path + "/messages/" + activity.messageId + "/" + action,
          body: { identityId: activity.identityId },
          refreshes: [path, "pending", ...threadLists],
          problem:
            action === "retry"
              ? "Couldn’t try this again"
              : "Couldn’t withdraw this",
        }),
      /** Who a message waits on. */
      assign: (message: string, identityId: string | null) =>
        write({
          method: "PUT",
          route: path + "/messages/" + message + "/assignment",
          body: { identityId },
          refreshes: [path, "pending", ...threadLists],
          problem: "Couldn’t change who replies",
        }),
    }
  }, [cache, write, id, space])
}
