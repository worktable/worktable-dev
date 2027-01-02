import { useState } from "react"
import { Text, View } from "react-native"
import { Alert } from "./alert"
import Clock from "lucide-react-native/icons/clock-3"
import Pencil from "lucide-react-native/icons/pencil"
import Send from "lucide-react-native/icons/send"
import Trash from "lucide-react-native/icons/trash-2"
import { Actions, acts } from "./actions"
import { useRestoreDraft } from "./drafts"
import { readable } from "./message"
import { notice } from "./Notice"
import { held, useSending, type Job } from "./sending"
import { layout as s, PressRow, radius, Sheet, useColors } from "./ui"

/** What a message says in one line, files and links included. */
export function summary({ draft }: Job) {
  return (
    readable(draft.text).trim() ||
    draft.comments[0]?.text ||
    (draft.files[0]?.image ? "Photo" : draft.files[0]?.name) ||
    "Message"
  )
}
/** Take a message back into the composer it was written in. */
function useEditJob() {
  const { outbox } = useSending()
  const restore = useRestoreDraft()
  return (job: Job, path: string) => {
    if (!restore(path, job.draft)) {
      Alert.alert("Finish the current draft first")
      return false
    }
    outbox.remove(job.key)
    return true
  }
}

/** What can be done with a message that hasn't gone, wherever it is shown. */
export function UnsentSheet({
  job,
  path,
  edited,
  gone,
  close,
}: {
  job: Job
  /** Where its words go to be changed. */
  path: string
  edited: () => void
  gone?: () => void
  close: () => void
}) {
  const c = useColors()
  const { outbox } = useSending()
  const edit = useEditJob()
  const waits = held(job)
  const failed = job.state === "failed"
  const still = job.state !== "sending"
  return (
    <Sheet
      title={summary(job)}
      sub={
        failed
          ? "Not Sent"
          : !still
            ? "Sending"
            : waits
              ? "After Reply"
              : "Waiting to Send"
      }
      close={close}
    >
      {!!job.error && (
        <Text style={[s.body, s.inset, { color: c.muted, marginBottom: 6 }]}>
          {job.error}
        </Text>
      )}
      <Actions
        close={close}
        of={acts(
          still && {
            icon: Send,
            label: waits ? "Send Now" : failed ? "Send Again" : "Try Now",
            run: () =>
              waits ? outbox.release(job.key) : outbox.retry(job.key),
          },
          // One that may have reached the server can't be changed any more.
          still &&
            !job.tried &&
            !job.answers && {
              icon: Pencil,
              label: "Edit",
              run: () => {
                if (edit(job, path)) edited()
              },
            },
          still && {
            icon: Trash,
            label: "Delete",
            danger: true,
            run: () => {
              const taken = outbox.remove(job.key)
              if (!taken) return
              // Its files stay until the next tidy, so it can come back whole.
              notice("Deleted", () => outbox.restore(taken))
              gone?.()
            },
          }
        )}
      />
    </Sheet>
  )
}

/** Messages waiting for the reply before them. */
export function Queued({
  jobs,
  path,
  edited,
}: {
  jobs: Job[]
  path: string
  edited: () => void
}) {
  const c = useColors()
  const [selected, select] = useState<string>()
  const waiting = jobs.filter(held)
  const job = waiting.find((item) => item.key === selected)
  if (!waiting.length) return null
  return (
    <View
      style={{
        marginBottom: 6,
        borderRadius: radius.card,
        borderWidth: 1,
        borderColor: c.edge,
        backgroundColor: c.raised,
      }}
    >
      {waiting.map((item) => (
        <PressRow
          key={item.key}
          onPress={() => select(item.key)}
          disabled={item.state === "sending"}
          style={[
            s.row,
            {
              minHeight: 44,
              paddingHorizontal: 8,
              borderRadius: radius.control,
            },
          ]}
        >
          <Clock
            color={item.state === "failed" ? c.warning : c.muted}
            size={16}
          />
          <Text numberOfLines={1} style={[s.detail, s.fill, { color: c.ink }]}>
            {summary(item)}
          </Text>
          <Text
            maxFontSizeMultiplier={1.4}
            style={[
              s.detail,
              { color: item.state === "failed" ? c.warning : c.muted },
            ]}
          >
            {item.state === "failed" ? "Not Sent" : "After Reply"}
          </Text>
        </PressRow>
      ))}
      {job && (
        <UnsentSheet
          job={job}
          path={path}
          edited={edited}
          close={() => select(undefined)}
        />
      )}
    </View>
  )
}
