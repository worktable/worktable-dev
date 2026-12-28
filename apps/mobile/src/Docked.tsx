import { useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import ChevronUp from "lucide-react-native/icons/chevron-up"
import { noteHint } from "../../web/src/lib/question-words"
import { useDraft } from "./drafts"
import { docsIn, type Draft } from "./message"
import { useRoom } from "./KeyboardRoom"
import { FadeIn } from "./motion"
import { QuestionCard } from "./Question"
import type { Questions } from "./questions"
import { layout as s, radius, useColors } from "./ui"

/** Nothing but words, so they can answer or go along with a choice. */
export const answersInWords = (draft: Draft) =>
  !!draft.text.trim() &&
  draft.text.trim().length <= 10000 &&
  !draft.reply &&
  !draft.ask &&
  !draft.comments.length &&
  !draft.files.length &&
  !docsIn(draft).length

/** Empties the message box, and gives back how to fill it again. */
export function takeWords(store: ReturnType<typeof useDraft>["store"]) {
  const { text } = store.snapshot().draft
  store.change({ text: "" })
  return () => {
    // Something written since stays, after it.
    const since = store.snapshot().draft.text
    store.change({ text: since.trim() ? text + "\n\n" + since : text })
  }
}

/** The question a thread waits on, above the message box that answers it. */
export function Docked({
  questions,
  path,
  follow,
}: {
  questions: Questions
  /** Where the message box keeps its draft. */
  path: string
  follow: (path: string, title?: string) => void
}) {
  // How tall the thread is, which the question never fills.
  const room = useRoom()
  const c = useColors()
  const { draft, store } = useDraft(path)
  const { step, question } = questions
  // The next one is shown whole.
  const [folded, fold] = useState<number>()
  const note = answersInWords(draft) ? draft.text : ""
  const hint = note && noteHint(question)
  return (
    <FadeIn>
      <View
        style={{
          marginHorizontal: 12,
          marginTop: 6,
          borderRadius: radius.card,
          borderWidth: 1,
          borderColor: c.edge,
          backgroundColor: c.raised,
          overflow: "hidden",
        }}
      >
        {folded === step ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={"Show question, " + question.question}
            onPress={() => fold(undefined)}
            style={({ pressed }) => [
              s.row,
              {
                minHeight: 48,
                paddingHorizontal: 14,
                backgroundColor: pressed ? c.press : undefined,
              },
            ]}
          >
            <Text numberOfLines={1} style={[s.title, s.fill, { color: c.ink }]}>
              {question.question}
            </Text>
            <ChevronUp size={18} color={c.muted} />
          </Pressable>
        ) : (
          <>
            <ScrollView
              key={step}
              keyboardShouldPersistTaps="handled"
              style={{ flexGrow: 0, maxHeight: Math.max(170, room * 0.6) }}
              contentContainerStyle={{ padding: 14 }}
            >
              <QuestionCard
                compact
                questions={questions}
                note={note}
                took={() => takeWords(store)}
                follow={follow}
              />
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Hide question"
              onPress={() => fold(step)}
              style={[s.target, { position: "absolute", top: 2, right: 2 }]}
            >
              <ChevronDown size={18} color={c.muted} />
            </Pressable>
          </>
        )}
      </View>
      {folded !== step && !!hint && (
        <Text
          style={[
            s.detail,
            { color: c.muted, paddingHorizontal: 20, paddingTop: 8 },
          ]}
        >
          {hint}
        </Text>
      )}
    </FadeIn>
  )
}
