import { useState } from "react"
import { Text } from "react-native"
import { setStringAsync } from "expo-clipboard"
import AtSign from "lucide-react-native/icons/at-sign"
import Copy from "lucide-react-native/icons/copy"
import MessageSquarePlus from "lucide-react-native/icons/message-square-plus"
import Reply from "lucide-react-native/icons/reply"
import RotateCw from "lucide-react-native/icons/rotate-cw"
import TextSelect from "lucide-react-native/icons/text-select"
import Undo from "lucide-react-native/icons/undo-2"
import X from "lucide-react-native/icons/x"
import { markdownPlainText } from "../../../packages/types/src/markdown"
import type {
  ThreadActivity,
  ThreadMessage,
  ThreadReadResult,
} from "../../../packages/types/src/threads"
import { Actions, acts } from "./actions"
import { dayLabel, timeOf } from "./dates"
import { ActionSheet, backToMenu } from "./Menu"
import type { Look } from "./Message"
import type { useThreadChanges } from "./thread-changes"
import { Avatar, Choice, layout as s, Option, Sheet, useColors } from "./ui"

const quickReactions = ["👍", "❤️", "😂", "🎉", "👀", "✅"]

/** What can be done with a message that was held. */
export function MessageSheet({
  message,
  who,
  read,
  look,
  changes,
  reply,
  comment,
  select,
  close,
}: {
  message: ThreadMessage
  who: string
  read: ThreadReadResult
  look: (id: string) => Look | undefined
  changes: ReturnType<typeof useThreadChanges>
  reply: () => void
  comment: () => void
  select: () => void
  close: () => void
}) {
  const [assigning, assign] = useState(false)
  const { members, identities } = read.thread
  const asked =
    message.responseRequest?.status === "open"
      ? message.responseRequest.identityId
      : undefined
  const give = (identity: string | null) => {
    close()
    void changes.assign(message.id, identity)
  }
  if (assigning)
    return (
      <Sheet
        title="Assign"
        close={close}
        back={backToMenu(() => assign(false))}
      >
        {identities
          .filter((i) => i.status === "active" && i.default)
          .map((identity) => (
            <Option
              key={identity.id}
              label={identity.name}
              leading={
                <Avatar
                  name={identity.name}
                  id={identity.memberId}
                  {...look(identity.memberId)}
                />
              }
              on={asked === identity.id}
              onPress={() => give(identity.id)}
            />
          ))}
        {asked && <Choice icon={X} label="No One" onPress={() => give(null)} />}
      </Sheet>
    )
  return (
    <ActionSheet
      title={who}
      sub={dayLabel(message.createdAt) + ", " + timeOf(message.createdAt)}
      close={close}
      quick={quickReactions.map((emoji) => ({
        label: emoji,
        on: !!message.reactions?.some(
          (r) => r.by === read.viewerMemberId && r.emoji === emoji
        ),
        run: () => changes.react(message.id, emoji),
      }))}
      of={acts(
        { icon: Reply, label: "Reply", run: reply },
        { icon: MessageSquarePlus, label: "Comment", run: comment },
        members.length > 2 && {
          icon: AtSign,
          label: "Assign",
          detail: identities.find((i) => i.id === asked)?.name,
          leads: true,
          run: () => assign(true),
        },
        {
          icon: Copy,
          label: "Copy",
          run: () => void setStringAsync(markdownPlainText(message.body)),
        },
        { icon: TextSelect, label: "Select Text", run: select }
      )}
    />
  )
}

/** Why an agent didn't finish, and what to do about it. */
export function FailureSheet({
  activity,
  change,
  changes,
  close,
}: {
  activity: ThreadActivity
  /** Whether this person can change the thread. */
  change: boolean
  changes: ReturnType<typeof useThreadChanges>
  close: () => void
}) {
  const c = useColors()
  return (
    <Sheet title="Didn’t finish" close={close}>
      <Text style={[s.body, s.inset, { color: c.reading, marginBottom: 8 }]}>
        {activity.error?.code === "REMOTE_EXECUTION_UNCONFIRMED"
          ? "No reply received. Check the agent before trying again."
          : activity.error?.message || "The agent didn’t receive this message."}
      </Text>
      {change && activity.identityId && (
        <Actions
          close={close}
          of={acts(
            {
              icon: RotateCw,
              label: "Retry",
              run: () => void changes.settle(activity, "retry"),
            },
            {
              icon: Undo,
              label: "Withdraw",
              run: () => void changes.settle(activity, "withdraw"),
            }
          )}
        />
      )}
    </Sheet>
  )
}
