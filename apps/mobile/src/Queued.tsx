import { useState } from "react"
import { Pressable, Text, View } from "react-native"
import { Alert } from "./alert"
import Clock from "lucide-react-native/icons/clock"
import Pencil from "lucide-react-native/icons/pencil"
import Send from "lucide-react-native/icons/send"
import Trash from "lucide-react-native/icons/trash-2"
import { useRestoreDraft } from "./drafts"
import { dropFiles, held, useSending, type Job } from "./sending"
import { Choice, Sheet, layout as s, useColors } from "./ui"

/** What a message says in one line, files and links included. */
export function summary({ draft }: Job) {
  return (
    draft.text.trim() ||
    draft.comments[0]?.text ||
    draft.docs[0]?.title ||
    (draft.files[0]?.image ? "Photo" : draft.files[0]?.name) ||
    "Message"
  )
}
/** Take a message back into the composer it was written in. */
export function useEditJob() {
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
  const { outbox } = useSending()
  const edit = useEditJob()
  const [selected, select] = useState<string>()
  const waiting = jobs.filter(held)
  const job = waiting.find((item) => item.key === selected)
  if (!waiting.length) return null
  return (
    <View style={{ marginHorizontal: 4 }}>
      {waiting.map((item) => (
        <Pressable
          key={item.key}
          accessibilityRole="button"
          onPress={() => select(item.key)}
          disabled={item.state === "sending"}
          style={[s.row, { minHeight: 42, paddingHorizontal: 8 }]}
        >
          <Clock
            color={item.state === "failed" ? c.warning : c.muted}
            size={16}
          />
          <Text numberOfLines={1} style={[s.caption, s.fill, { color: c.ink }]}>
            {summary(item)}
          </Text>
          <Text
            style={[
              s.caption,
              { color: item.state === "failed" ? c.warning : c.muted },
            ]}
          >
            {item.state === "failed" ? "Not sent" : "After reply"}
          </Text>
        </Pressable>
      ))}
      {job && (
        <Sheet title={summary(job)} close={() => select(undefined)}>
          {!!job.error && (
            <Text
              style={[s.detail, s.inset, { color: c.muted, marginBottom: 6 }]}
            >
              {job.error}
            </Text>
          )}
          <Choice
            icon={Send}
            label="Send Now"
            onPress={() => {
              select(undefined)
              outbox.release(job.key)
            }}
          />
          {!job.tried && (
            <Choice
              icon={Pencil}
              label="Edit"
              onPress={() => {
                select(undefined)
                if (edit(job, path)) edited()
              }}
            />
          )}
          <Choice
            icon={Trash}
            danger
            label="Delete"
            onPress={() => {
              select(undefined)
              outbox.remove(job.key)
              dropFiles(job.draft.files)
            }}
          />
        </Sheet>
      )}
    </View>
  )
}
