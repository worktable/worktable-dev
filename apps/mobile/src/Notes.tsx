import { useEffect, useState } from "react"
import { AppState, FlatList, Text } from "react-native"
import { renderPageScroll } from "./PageScroll"
import { useQuery } from "@tanstack/react-query"
import SquarePen from "lucide-react-native/icons/square-pen"
import StickyNote from "lucide-react-native/icons/sticky-note"
import { NoteLink } from "./Capture"
import { loadNotes } from "./device"
import { Between } from "./edges"
import type { Nav, Screen } from "./navigation"
import { usePull } from "./session"
import { Busy, Failure, listStyle, Refresh } from "./states"
import { Bar, Empty, Find, IconDivider, layout as s, useColors } from "./ui"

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
  if (q.isError && !q.data)
    return (
      <Between>
        <Failure retry={() => void q.refetch()} />
      </Between>
    )
  return (
    <FlatList
      renderScrollComponent={renderPageScroll}
      data={q.data?.items.filter((n) =>
        n.body.toLowerCase().includes(filter.toLowerCase())
      )}
      keyExtractor={(n) => n.id}
      refreshControl={<Refresh {...pull} />}
      contentContainerStyle={listStyle}
      keyboardShouldPersistTaps="handled"
      ItemSeparatorComponent={IconDivider}
      ListHeaderComponent={
        <>
          <Text
            style={[s.small, s.inset, { color: c.muted, paddingVertical: 10 }]}
          >
            On this phone
          </Text>
          {!!q.data?.damaged && (
            <Text style={[s.body, s.inset, { color: c.warning }]}>
              Some notes couldn’t be opened. Their files are still on this
              phone.
            </Text>
          )}
          {((q.data?.items.length ?? 0) >= 8 || !!filter) && (
            <Find label="Find in Private Notes" value={filter} onChange={set} />
          )}
        </>
      }
      ListEmptyComponent={
        q.isPending ? (
          <Busy />
        ) : (
          <Empty
            icon={StickyNote}
            title={filter ? "Nothing found" : "No notes yet"}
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
      <Bar
        title="Private Notes"
        acts={[
          {
            label: "New Private Note",
            icon: SquarePen,
            symbol: "square.and.pencil",
            onPress: () => nav.push("Capture", { item: null }),
          },
        ]}
      />
      <Notes nav={nav} />
    </>
  )
}
