import { useEffect, useRef, useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import ChevronUp from "lucide-react-native/icons/chevron-up"
import { itemVerb } from "../../web/src/lib/inbox-words"
import { carrying, Opened, type ItemNav } from "./Item"
import { ItemPlace } from "./ItemFrame"
import { useTyping } from "./KeyboardRoom"
import type { Waiting } from "./model"
import { useClosed, useQuestions } from "./questions"
import { usePending } from "./session"
import { Action, layout as s, useColors } from "./ui"

/**
 * Under a Doc that was opened from the Inbox: what is asked about it, the
 * answer in one press where there is only one, and the way to the next thing.
 */
export function InboxBar({
  id,
  path,
  nav,
}: {
  id: string
  /** The page it is under. */
  path: string
  nav: ItemNav
}) {
  const c = useColors()
  const { rows } = usePending()
  const closed = useClosed()
  const [open, show] = useState(false)
  const typing = useTyping()
  const at = rows.findIndex((row) => row.id === id)
  const row = rows[at]
  const last = useRef<{ row: Waiting; at: number }>(undefined)
  if (row) last.current = { row, at }
  const go = (to?: Waiting) =>
    nav.popTo("Item", { id: to?.id ?? id, jump: Date.now() })
  // Finished from here, so on to the next. Finished somewhere else, the Doc
  // someone is reading stays.
  const was = last.current
  const done =
    !row &&
    !!was &&
    (closed.has(was.row.id) || closed.has(was.row.messageId ?? ""))
  useEffect(() => {
    if (done) go(rows[was!.at] ?? rows[was!.at - 1])
  }, [done])
  const questions = useQuestions(
    row?.question && {
      space: row.spaceId,
      thread: row.threadId ?? "",
      title: row.title,
      message: row.messageId ?? "",
      asker: row.who,
      set: row.question,
      undone: () => go(row),
    }
  )
  // Out of the way of someone writing in the Doc.
  if (!row || (typing && !open)) return null
  const choices = questions?.question.choices
  const only =
    questions?.set.questions.length === 1 && choices?.length === 1
      ? choices[0]
      : undefined
  const next = rows[at + 1] ?? rows[at - 1]
  return (
    <>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingLeft: 16,
          paddingRight: 8,
          paddingVertical: 8,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
          backgroundColor: c.raised,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Show " + row.asks}
          onPress={() => show(true)}
          style={({ pressed }) => [
            s.row,
            s.fill,
            { gap: 6, minHeight: 48, opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <View style={{ flexShrink: 1 }}>
            <Text numberOfLines={1} style={[s.small, { color: c.muted }]}>
              {row.who}
            </Text>
            <Text
              numberOfLines={2}
              style={[s.detail, { color: c.ink, lineHeight: 18 }]}
            >
              {row.asks}
            </Text>
          </View>
          <ChevronUp size={18} color={c.muted} />
        </Pressable>
        {only ? (
          <Action
            primary
            label={only.label}
            onPress={() => questions!.answer({ choice: 0 })}
          />
        ) : (
          <Action
            primary
            label={itemVerb({ kind: row.item?.kind, question: row.question })}
            onPress={() => show(true)}
          />
        )}
        {next && (
          <Action
            compact
            icon={ChevronRight}
            label="Next in Inbox"
            onPress={() => go(next)}
          />
        )}
      </View>
      {open && (
        <ItemPlace value={{ close: () => show(false), over: path }}>
          <Opened
            key={row.messageId || row.id}
            row={row}
            visit={() => show(false)}
            undone={() => go(row)}
            nav={carrying(nav, row.id)}
            writing={() => {}}
          />
        </ItemPlace>
      )}
    </>
  )
}
