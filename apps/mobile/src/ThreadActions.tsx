import { useState } from "react"
import { TextInput, View } from "react-native"
import { Alert } from "./alert"
import { useQueryClient } from "@tanstack/react-query"
import { setStringAsync } from "expo-clipboard"
import Archive from "lucide-react-native/icons/archive"
import ArchiveRestore from "lucide-react-native/icons/archive-restore"
import Clock from "lucide-react-native/icons/clock-3"
import Infinite from "lucide-react-native/icons/infinity"
import LinkIcon from "lucide-react-native/icons/link"
import Pencil from "lucide-react-native/icons/pencil"
import type {
  ThreadLifetimeResult,
  ThreadListItem,
  ThreadReadResult,
  ThreadRenameResult,
} from "../../../packages/types/src/threads"
import {
  THREAD_LIFETIME_KEY,
  THREAD_TITLE_MAX_LENGTH,
  type ThreadLifetimeState,
} from "../../../packages/types/src/constants"
import { notice } from "./Notice"
import { request } from "./device"
import { threadPath } from "./model"
import {
  archiveList,
  detail,
  refresh,
  threadList,
  threadLists,
  useSession,
  type Conversation,
} from "./session"
import { Action, Choice, Sheet, SheetField, layout as s, useColors } from "./ui"

type Listed = { threads: ThreadListItem[] }

/** Name a thread, a group, a Space: one line and Save. */
export function NameSheet({
  title,
  label,
  value = "",
  max,
  action = "Save",
  save,
  close,
}: {
  title: string
  label: string
  value?: string
  max: number
  action?: string
  save: (name: string) => void
  close: () => void
}) {
  const c = useColors()
  const [text, set] = useState(value)
  const next = text.trim()
  const done = () => {
    if (!next) return
    close()
    if (next !== value) save(next)
  }
  return (
    <Sheet title={title} close={close}>
      <View style={[s.inset, { gap: 10 }]}>
        <SheetField
          selectTextOnFocus
          placeholder={label}
          value={text}
          maxLength={max}
          onChangeText={set}
          returnKeyType="done"
          onSubmitEditing={done}
        />
        <View style={{ alignItems: "flex-end" }}>
          <Action primary label={action} disabled={!next} onPress={done} />
        </View>
      </View>
    </Sheet>
  )
}

function useThreadChanges(t: Conversation) {
  const cache = useQueryClient()
  const { origin, workspace } = useSession()
  const path = detail(t)
  return {
    async lifetime(state: ThreadLifetimeState): Promise<boolean> {
      // It leaves the list it's in as soon as someone says so.
      if (state !== "kept")
        for (const [key, gone] of [
          [threadList, state === "archived"],
          [archiveList, state === "temporary"],
        ] as const)
          if (gone)
            cache.setQueryData<Listed>(
              [key],
              (list) =>
                list && {
                  ...list,
                  threads: list.threads.filter((item) => item.id !== t.id),
                }
            )
      try {
        const next = await request<ThreadLifetimeResult>(
          origin,
          path + "/lifetime",
          "PUT",
          { state },
          workspace.contentEpoch
        )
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
      } catch {
        Alert.alert(
          state === "archived"
            ? "Couldn’t archive this thread"
            : "Couldn’t change this thread"
        )
        return false
      } finally {
        refresh(cache, ...threadLists)
      }
    },
    async rename(title: string) {
      try {
        const next = await request<ThreadRenameResult>(
          origin,
          path,
          "PATCH",
          { title, expectedTitle: t.title },
          workspace.contentEpoch
        )
        const change = {
          title: next.title,
          revision: next.revision,
          updatedAt: next.updatedAt,
        }
        cache.setQueryData<ThreadReadResult>([path], (read) =>
          read && read.thread.revision <= next.revision
            ? { ...read, thread: { ...read.thread, ...change } }
            : read
        )
        for (const key of [threadList, archiveList])
          cache.setQueryData<Listed>(
            [key],
            (list) =>
              list && {
                ...list,
                threads: list.threads.map((item) =>
                  item.id === t.id ? { ...item, ...change } : item
                ),
              }
          )
      } catch {
        refresh(cache, ...threadLists, path)
        Alert.alert("Couldn’t rename this thread")
      }
    },
  }
}

/** What can be done with a thread, wherever it is listed or open. */
export function ThreadChoices({
  t,
  kept,
  archived,
  change = true,
  rename,
  close,
}: {
  /** Its title is the one a rename expects to replace. */
  t: Conversation
  kept: boolean
  archived: boolean
  /** Whether this person can change it. */
  change?: boolean
  rename: () => void
  close: () => void
}) {
  const { origin } = useSession()
  const { lifetime } = useThreadChanges(t)
  const set = (state: ThreadLifetimeState) => async () => {
    close()
    if (!(await lifetime(state))) return
    if (state === "archived")
      notice("Archived", () => void lifetime(kept ? "kept" : "temporary"))
    else if (state === "kept") notice("Kept. It won’t archive.")
    else if (archived) notice("Restored")
  }
  return (
    <>
      <Choice
        icon={LinkIcon}
        label="Copy Link"
        onPress={() => {
          close()
          void setStringAsync(origin + threadPath(t.id, t.space))
        }}
      />
      {change && <Choice icon={Pencil} label="Rename" onPress={rename} />}
      {change &&
        (archived ? (
          <Choice
            icon={ArchiveRestore}
            label="Restore"
            onPress={set("temporary")}
          />
        ) : (
          <>
            <Choice
              icon={kept ? Clock : Infinite}
              label={kept ? "Make Temporary" : "Keep"}
              onPress={set(kept ? "temporary" : "kept")}
            />
            <Choice icon={Archive} label="Archive" onPress={set("archived")} />
          </>
        ))}
    </>
  )
}
export function RenameThread({
  t,
  close,
}: {
  t: Conversation
  close: () => void
}) {
  const { rename } = useThreadChanges(t)
  return (
    <NameSheet
      title="Rename Thread"
      label="Thread name"
      value={t.title}
      max={THREAD_TITLE_MAX_LENGTH}
      save={(title) => void rename(title)}
      close={close}
    />
  )
}
