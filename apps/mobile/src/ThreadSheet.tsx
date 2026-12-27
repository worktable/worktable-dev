import { useState } from "react"
import { StyleSheet, Text, View } from "react-native"
import { Alert } from "./alert"
import CircleAlert from "lucide-react-native/icons/circle-alert"
import Paperclip from "lucide-react-native/icons/paperclip"
import Search from "lucide-react-native/icons/search"
import type {
  ThreadActivity,
  ThreadMember,
  ThreadReadResult,
} from "../../../packages/types/src/threads"
import { markdownPlainText } from "../../../packages/types/src/markdown"
import type { ThreadSharedItem } from "../../../packages/types/src/thread-files"
import {
  isStoredThreadArchived,
  threadLifetimeChoice,
} from "../../../packages/types/src/constants"
import { request } from "./device"
import { FilePreview } from "./FilePreview"
import { documentPath } from "./model"
import { sharedFiles, useRead, useSession, type Conversation } from "./session"
import { Busy, Failure } from "./states"
import { RenameThread, ThreadChoices } from "./ThreadActions"
import { TypingDots } from "./motion"
import { useFile } from "./RichMessage"
import {
  Action,
  Avatar,
  Choice,
  docIcon,
  Empty,
  RowLink,
  Sheet,
  layout as s,
  stamp,
  useColors,
} from "./ui"
import { clock, type Look } from "./Message"

function SharedFiles({
  path,
  members,
  close,
  jump,
  follow,
}: {
  path: string
  members: { id: string; name: string }[]
  close: () => void
  jump: (id: string) => void
  follow: (path: string, title?: string) => void
}) {
  const { origin } = useSession()
  const q = useRead<ThreadSharedItem[]>(sharedFiles(path))
  async function doc(item: ThreadSharedItem & { kind: "doc" }) {
    try {
      const found = await request<{ spaceId: string; path: string }>(
        origin,
        "spaces/" +
          encodeURIComponent(item.spaceId) +
          "/documents/reference?format=json&id=" +
          encodeURIComponent(item.documentId)
      )
      close()
      follow(documentPath(found.spaceId, found.path), item.title)
    } catch {
      Alert.alert(
        "Couldn’t open this Doc",
        "It may have been removed, or you may no longer have access."
      )
    }
  }
  const [open, show] = useState<ThreadSharedItem & { kind: "file" }>()
  const file = useFile(path, open?.file, !!open)
  return (
    <Sheet title="Shared Files" close={close}>
      {q.isError ? (
        <Failure retry={() => void q.refetch()} />
      ) : !q.data ? (
        <Busy />
      ) : !q.data.length ? (
        <Empty title="No files or Docs yet" icon={Paperclip} />
      ) : (
        q.data.map((item) => (
          <RowLink
            key={
              item.kind === "file"
                ? item.file.id
                : item.spaceId + "/" + item.documentId
            }
            icon={
              item.kind === "file"
                ? docIcon("worktable.file", item.file.name)
                : docIcon()
            }
            title={item.kind === "file" ? item.file.name : item.title}
            detail={[
              members.find((member) => member.id === item.authorMemberId)?.name,
              stamp(Date.parse(item.createdAt)),
            ]
              .filter(Boolean)
              .join(" · ")}
            trailing={
              <Action
                compact
                icon={Search}
                label="Show in Thread"
                onPress={() => {
                  close()
                  jump(item.messageId)
                }}
              />
            }
            onPress={() => (item.kind === "file" ? show(item) : void doc(item))}
          />
        ))
      )}
      {open && (
        <FilePreview
          path={path + "/files/" + open.file.id}
          name={open.file.name}
          uri={file.data}
          loading={file.isFetching}
          retry={file.isError ? () => void file.refetch() : undefined}
          close={() => show(undefined)}
        />
      )}
    </Sheet>
  )
}

const when = (iso: string) => {
  const date = new Date(iso)
  return date.toDateString() === new Date().toDateString()
    ? clock(iso)
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
        ", " +
        clock(iso)
}
/** One member: how far they've read, and what an agent is doing here. */
function Member({
  member,
  read,
  look,
  working,
  failed,
  jump,
}: {
  member: ThreadMember
  read: ThreadReadResult
  look?: Look
  working: boolean
  failed: boolean
  jump: (id: string) => void
}) {
  const c = useColors()
  const place = read.places?.find((place) => place.memberId === member.id)
  const seen =
    place && read.messages.findLast((m) => m.sequence <= place.sequence)
  const turn = working
    ? read.turns?.find((turn) => turn.memberId === member.id)
    : undefined
  const activity = working
    ? read.activities.find(
        (item) =>
          item.participantId === member.id &&
          (item.state === "working" || item.state === "receiving")
      )
    : undefined
  const request =
    activity && read.messages.find((m) => m.id === activity.messageId)
  const details = [
    turn?.startedAt && "Started " + when(turn.startedAt),
    activity?.receivedCharacters
      ? activity.receivedCharacters.toLocaleString() + " characters received"
      : activity && "Updated " + when(activity.updatedAt),
    place &&
      (place.sequence >= read.cursor
        ? "Seen latest"
        : seen
          ? "Seen " + when(seen.createdAt)
          : "Seen earlier"),
  ].filter(Boolean)
  return (
    <View style={[s.item, { minHeight: 50, paddingVertical: 6 }]}>
      <Avatar name={member.name} id={member.id} {...look} />
      <View style={s.fill}>
        <Text numberOfLines={1} style={[s.label, { color: c.ink }]}>
          {member.name}
        </Text>
        {request && (
          <Text
            numberOfLines={1}
            accessibilityRole="link"
            onPress={() => jump(request.id)}
            style={[s.detail, { color: c.focus }]}
          >
            {markdownPlainText(request.body).trim() || "Go to Request"}
          </Text>
        )}
        {details.map((line) => (
          <Text
            key={line}
            numberOfLines={1}
            style={[s.small, { color: c.muted }]}
          >
            {line}
          </Text>
        ))}
      </View>
      {working ? (
        <View style={[s.row, { gap: 6 }]}>
          <TypingDots color={c.muted} size={4} gap={2} />
          <Text style={[s.small, { color: c.muted }]}>
            {activity?.state === "receiving" ? "Responding" : "Working"}
          </Text>
        </View>
      ) : failed ? (
        <View style={[s.row, { gap: 4 }]}>
          <CircleAlert size={14} color={c.warning} />
          <Text style={[s.small, { color: c.warning }]}>Didn’t finish</Text>
        </View>
      ) : null}
    </View>
  )
}

/** Who is in a thread, and what can be done with it. */
export function ThreadSheet({
  t,
  path,
  read,
  look,
  working,
  failed,
  close,
  search,
  jump,
  follow,
}: {
  t: Conversation
  path: string
  read: ThreadReadResult
  look: (id: string) => Look | undefined
  working: Set<string>
  /** What an agent took and didn't finish, by message. */
  failed: Map<string, ThreadActivity>
  close: () => void
  search: () => void
  jump: (id: string) => void
  follow: (path: string, title?: string) => void
}) {
  const c = useColors()
  const [view, setView] = useState<"rename" | "files">()
  const { thread } = read
  const archived = isStoredThreadArchived(thread, Date.now())
  const kept = threadLifetimeChoice(thread)?.state === "kept"
  const others = thread.members.filter((m) => m.id !== read.viewerMemberId)
  const conversation = { ...t, title: thread.title }
  if (view === "rename") return <RenameThread t={conversation} close={close} />
  if (view === "files")
    return (
      <SharedFiles
        path={path}
        members={thread.members}
        close={close}
        jump={jump}
        follow={follow}
      />
    )
  return (
    <Sheet title={thread.title} close={close}>
      {others.map((member) => (
        <Member
          key={member.id}
          member={member}
          read={read}
          look={look(member.id)}
          working={working.has(member.id)}
          failed={[...failed.values()].some(
            (activity) => activity.participantId === member.id
          )}
          jump={(id) => {
            close()
            jump(id)
          }}
        />
      ))}
      <View
        style={{
          height: StyleSheet.hairlineWidth,
          backgroundColor: c.line,
          marginVertical: 6,
        }}
      />
      <Choice icon={Search} label="Search This Thread" onPress={search} />
      <Choice
        icon={Paperclip}
        label="Shared Files"
        onPress={() => setView("files")}
      />
      <ThreadChoices
        t={conversation}
        kept={kept}
        archived={archived}
        change={read.canRename}
        rename={() => setView("rename")}
        close={close}
      />
    </Sheet>
  )
}
