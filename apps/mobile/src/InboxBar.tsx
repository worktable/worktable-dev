import { useEffect, useRef, useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { useIsFocused } from "@react-navigation/native"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import { itemVerb } from "../../web/src/lib/inbox-words"
import { carrying, Opened, type ItemNav } from "./Item"
import { ItemPlace } from "./ItemFrame"
import { useTyping } from "./KeyboardRoom"
import type { Waiting } from "./model"
import { useFoot } from "./Notice"
import { useClosed, useQuestions } from "./questions"
import { usePending } from "./session"
import { Action, layout as s, radius, useColors } from "./ui"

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
  /** Where a finger came down. */
  const from = useRef(0)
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
    // Answered in a thread over the Doc: that is where they are now.
    if (done && nav.isFocused()) go(rows[was!.at] ?? rows[was!.at - 1])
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
  const away = !row || (typing && !open)
  const here = useIsFocused()
  useFoot(here && !away && c.card)
  if (away) return null
  const choices = questions?.question.choices
  const only =
    questions?.set.questions.length === 1 && choices?.length === 1
      ? choices[0]
      : undefined
  const next = rows[at + 1] ?? rows[at - 1]
  const choose = () => {
    const text = questions!.text.trim()
    questions!.answer({ choice: 0, ...(text ? { text } : {}) })
  }
  return (
    <>
      <View
        onStartShouldSetResponderCapture={({ nativeEvent }) => {
          from.current = nativeEvent.pageY
          return false
        }}
        // The sheet it opens can be pulled up from here too.
        onMoveShouldSetResponderCapture={({ nativeEvent }) =>
          from.current - nativeEvent.pageY > 12
        }
        onResponderGrant={() => show(true)}
        style={{
          paddingHorizontal: 16,
          paddingBottom: 12,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
          borderTopLeftRadius: radius.card,
          borderTopRightRadius: radius.card,
          backgroundColor: c.card,
        }}
      >
        <View
          style={{
            width: 38,
            height: 4,
            alignSelf: "center",
            marginTop: 8,
            marginBottom: 8,
            borderRadius: 5,
            backgroundColor: c.edge,
          }}
        />
        <View style={[s.row, { gap: 10 }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={"Show " + row.asks}
            onPress={() => show(true)}
            style={({ pressed }) => [
              s.fill,
              {
                minHeight: 48,
                justifyContent: "center",
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <Text numberOfLines={2} style={[s.label, { color: c.ink }]}>
              {row.asks}
            </Text>
          </Pressable>
          {only ? (
            <Action primary label={only.label} onPress={choose} />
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
