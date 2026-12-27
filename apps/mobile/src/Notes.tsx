import { useEffect, useState } from "react"
import { AppState, FlatList, Text, TextInput } from "react-native"
import { useQuery } from "@tanstack/react-query"
import SquarePen from "lucide-react-native/icons/square-pen"
import StickyNote from "lucide-react-native/icons/sticky-note"
import { NoteLink } from "./Capture"
import { loadNotes } from "./device"
import type { Nav, Screen } from "./navigation"
import { usePull } from "./session"
import { Busy, Failure, listStyle } from "./states"
import { Action, Empty, Top, layout as s, useColors } from "./ui"

/** Notes that never leave this phone. */
export function Notes({ nav }: { nav: Pick<Nav, "push"> }) {
  const q = useQuery({
    queryKey: ["notes"],
    queryFn: loadNotes,
    refetchOnMount: "always",
  })
  const pull = usePull(q)
  const [filter, set] = useState("")
  const c = useColors()
  useEffect(() => {
    const l = AppState.addEventListener("change", (state) => {
      if (state === "active") void q.refetch()
    })
    return () => l.remove()
  }, [q.refetch])
  if (q.isError) return <Failure retry={() => void q.refetch()} />
  return (
    <FlatList
      data={q.data?.items.filter((n) =>
        n.body.toLowerCase().includes(filter.toLowerCase())
      )}
      keyExtractor={(n) => n.id}
      {...pull}
      contentContainerStyle={listStyle}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <>
          {!!q.data?.damaged && (
            <Text style={[s.detail, s.inset, { color: c.warning }]}>
              Some notes couldn’t be opened. Their files are still on this
              phone.
            </Text>
          )}
          {((q.data?.items.length ?? 0) >= 8 || !!filter) && (
            <TextInput
              value={filter}
              onChangeText={set}
              selectionColor={c.focus}
              placeholder="Search notes"
              accessibilityLabel="Search notes"
              placeholderTextColor={c.muted}
              style={[
                s.field,
                {
                  backgroundColor: c.field,
                  color: c.ink,
                  borderWidth: 0,
                  margin: 18,
                  marginBottom: 4,
                },
              ]}
            />
          )}
        </>
      }
      ListEmptyComponent={
        q.isPending ? (
          <Busy />
        ) : (
          <Empty
            icon={StickyNote}
            title={filter ? "No matching notes" : "No notes yet"}
            body={
              filter
                ? undefined
                : "Write a thought or share a photo to Worktable."
            }
          />
        )
      }
      renderItem={({ item }) => (
        <NoteLink item={item} open={() => nav.push("Capture", { item })} />
      )}
    />
  )
}
export function NotesScreen({ navigation: nav }: Screen<"Notes">) {
  return (
    <>
      <Top
        title="Private Notes"
        sub="On this phone"
        back={() => nav.goBack()}
        right={
          <Action
            label="New Private Note"
            icon={SquarePen}
            compact
            onPress={() => nav.push("Capture", { item: null })}
          />
        }
      />
      <Notes nav={nav} />
    </>
  )
}
