import { CircleAlertIcon } from "lucide-react"
import type {
  ThreadActivity,
  ThreadHeldTurn,
  ThreadMember,
  ThreadMessage,
  ThreadOpenAsk,
  ThreadPlace,
} from "@worktable/types"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog"
import { cn } from "@worktable/ui/lib/utils"

import { ThreadParticipantAvatar } from "./thread-participant-avatar"
import { useWorkingMembers } from "./use-working-members"
import { failureCounts, waitingAsks } from "./failed-asks"

interface ThreadInfoDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  members: ThreadMember[]
  viewerMemberId: string
  messages: ThreadMessage[]
  /** The newest message in the thread, loaded or not. */
  latestSequence: number
  places: ThreadPlace[]
  turns: ThreadHeldTurn[]
  activities: ThreadActivity[]
  /** The asks the thread still waits on: only their failures show. */
  openAsks?: ThreadOpenAsk[]
}

/**
 * Who is in a thread and how far each has read, from what the thread read
 * already carries: Seen latest, or when the last message they read was
 * sent; and which agents are working on it or didn't finish.
 */
export default function ThreadInfoDialog({
  open,
  onOpenChange,
  members,
  viewerMemberId,
  messages,
  latestSequence,
  places,
  turns,
  activities,
  openAsks,
}: ThreadInfoDialogProps) {
  const waiting = waitingAsks(openAsks)
  const others = members.filter((member) => member.id !== viewerMemberId)
  // A hold runs out while the dialog is open, as the typing row does.
  const working = useWorkingMembers(turns)
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-md">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Thread Info</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="pt-0 pb-2">
          <ul className="flex flex-col">
            {others.map((member) => {
              const place = places.find(
                (candidate) => candidate.memberId === member.id
              )
              const failed =
                !working.has(member.id) &&
                activities.some(
                  (activity) =>
                    activity.participantId === member.id &&
                    failureCounts(activity, waiting)
                )
              return (
                <li
                  key={member.id}
                  className="flex min-h-12 items-center gap-3 py-1.5"
                >
                  <ThreadParticipantAvatar
                    participant={member}
                    className="size-8"
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium text-foreground">
                      {member.name}
                    </span>
                    {place ? (
                      <span className="truncate text-xs text-muted-foreground">
                        {seenLabel(place, latestSequence, messages)}
                      </span>
                    ) : null}
                  </span>
                  {working.has(member.id) ? (
                    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <span
                        className="typing-dots flex items-center gap-0.5"
                        aria-hidden="true"
                      >
                        <span className="size-1 rounded-full bg-current" />
                        <span className="size-1 rounded-full bg-current" />
                        <span className="size-1 rounded-full bg-current" />
                      </span>
                      Working
                    </span>
                  ) : failed ? (
                    <span
                      className={cn(
                        "flex shrink-0 items-center gap-1 text-xs text-destructive"
                      )}
                    >
                      <CircleAlertIcon
                        className="size-3.5"
                        aria-hidden="true"
                      />
                      Didn't finish
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </ResponsiveDialogBody>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

// A member with no place yet shows no line: places are kept only from the
// preview on, so an old thread's readers have none.
function seenLabel(
  place: ThreadPlace,
  latestSequence: number,
  messages: ThreadMessage[]
): string {
  if (place.sequence >= latestSequence) return "Seen latest"
  let read: ThreadMessage | undefined
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]!.sequence <= place.sequence) {
      read = messages[index]
      break
    }
  }
  return read ? `Seen ${formatSeen(read.createdAt)}` : "Seen earlier"
}

function formatSeen(iso: string): string {
  const date = new Date(iso)
  const time = date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  })
  const today = new Date()
  return date.toDateString() === today.toDateString()
    ? time
    : `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`
}
