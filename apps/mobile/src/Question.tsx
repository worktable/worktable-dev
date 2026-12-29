import { useState } from "react"
import {
  Keyboard,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import ExternalLink from "lucide-react-native/icons/external-link"
import FileText from "lucide-react-native/icons/file-text"
import type { ThreadQuestionLink } from "../../../packages/types/src/thread-questions"
import type { Questions } from "./questions"
import {
  Action,
  layout as s,
  PressTile,
  radius,
  SendKey,
  TextField,
  Under,
  useColors,
  useFit,
  useGrown,
  useLarge,
} from "./ui"

/** How long a chosen answer shows as chosen before the next thing comes. */
const chosenFor = 130

/**
 * One question with its choices, the same above a thread's message box and in
 * the Inbox. The box to write in belongs to the screen around it; `note` is
 * what it holds, which goes along with a tapped choice.
 */
export function QuestionCard({
  questions,
  note,
  took,
  follow,
  compact = false,
}: {
  questions: Questions
  note: string
  /** The note went along. Clears its box, and says how to put it back. */
  took?: () => () => void
  follow: (path: string, title?: string) => void
  compact?: boolean
}) {
  const c = useColors()
  const large = useLarge()
  const fit = useFit()
  const { set, step, question, given } = questions
  const choices = question.choices ?? []
  const [chosen, choose] = useState<number>()
  const tap = (choice: number) => {
    if (chosen !== undefined) return
    choose(choice)
    Keyboard.dismiss()
    setTimeout(() => {
      choose(undefined)
      const text = note.trim()
      questions.answer(
        { choice, ...(text ? { text } : {}) },
        text ? took?.() : undefined
      )
    }, chosenFor)
  }
  // A review that only asks for a look has one thing to press.
  const only = choices.length === 1 ? choices[0] : undefined
  return (
    <View style={!compact && { flexGrow: 1 }}>
      {set.questions.length > 1 && (
        <View
          style={[
            s.row,
            { gap: 6, marginBottom: 6 },
            // Clear of the button that folds it.
            compact && { marginRight: 36 },
          ]}
        >
          {set.questions.map((_, index) => (
            <Pressable
              key={index}
              accessibilityRole="button"
              accessibilityLabel={"Question " + (index + 1)}
              accessibilityState={{ selected: index === step }}
              hitSlop={{ top: 10, bottom: 10 }}
              onPress={() => questions.goTo(index)}
              style={[s.fill, { height: 24, justifyContent: "center" }]}
            >
              <View
                style={{
                  height: 4,
                  borderRadius: 2,
                  backgroundColor:
                    index === step
                      ? c.focus
                      : questions.answered(index)
                        ? c.focus + "73"
                        : c.press,
                }}
              />
            </Pressable>
          ))}
          <Text style={[s.small, { color: c.muted, marginLeft: 4 }]}>
            {step + 1} of {set.questions.length}
          </Text>
        </View>
      )}
      <Text
        accessibilityRole="header"
        maxFontSizeMultiplier={
          compact
            ? fit(question.question, 16, 90)
            : fit(question.question, 26, 40)
        }
        style={[
          compact ? s.title : s.display,
          { color: c.ink },
          compact && set.questions.length < 2 && { paddingRight: 36 },
        ]}
      >
        {question.question}
      </Text>
      {!!question.context && (
        <Text
          maxFontSizeMultiplier={fit(question.context, 15, 56)}
          style={[s.body, { color: c.reading, marginTop: compact ? 4 : 10 }]}
        >
          {question.context}
        </Text>
      )}
      {question.link && (
        <QuestionLink
          link={question.link}
          prominent={question.kind === "review"}
          follow={follow}
        />
      )}
      {/* The choices sit at the bottom, by the thumb. */}
      {!compact && <View style={{ flexGrow: 1, minHeight: 20 }} />}
      {only ? (
        <View style={{ marginTop: compact ? 12 : 0, marginBottom: 4 }}>
          <Action primary label={only.label} onPress={() => tap(0)} />
        </View>
      ) : (
        !!choices.length && (
          <View style={{ gap: compact ? 6 : 8, marginTop: compact ? 12 : 0 }}>
            {choices.map((choice, index) => {
              const on = (chosen ?? given?.choice) === index
              const pick = question.recommended === index && (
                <View
                  style={{
                    maxWidth: large ? "100%" : "40%",
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 11,
                    backgroundColor: c.press,
                  }}
                >
                  <Text style={[s.small, { color: c.muted }]}>
                    {questions.asker}’s pick
                  </Text>
                </View>
              )
              return (
                <PressTile
                  key={index}
                  accessibilityState={{ selected: on }}
                  onPress={() => tap(index)}
                  style={[
                    s.row,
                    {
                      gap: 12,
                      minHeight: compact ? 48 : 56,
                      paddingHorizontal: 14,
                      paddingVertical: compact ? 9 : 11,
                      borderRadius: compact ? radius.control : radius.card,
                      borderWidth: 1,
                      borderColor: on ? c.focus : c.panelEdge,
                      backgroundColor: on ? c.focus + "18" : c.panel,
                    },
                  ]}
                >
                  <View style={s.fill}>
                    <Text
                      maxFontSizeMultiplier={fit(choice.label, 16, 86)}
                      style={[s.label, { color: c.ink }]}
                    >
                      {choice.label}
                    </Text>
                    {!!choice.note && (
                      <Text
                        maxFontSizeMultiplier={fit(choice.note, 14, 86)}
                        style={[s.detail, { color: c.muted }]}
                      >
                        {choice.note}
                      </Text>
                    )}
                    {large && pick && <Under>{pick}</Under>}
                  </View>
                  {!large && pick}
                </PressTile>
              )
            })}
          </View>
        )
      )}
    </View>
  )
}

function QuestionLink({
  link,
  prominent,
  follow,
}: {
  link: ThreadQuestionLink
  /** The thing to look at, rather than something to check. */
  prominent: boolean
  follow: (path: string, title?: string) => void
}) {
  const c = useColors()
  const Icon = link.href.startsWith("/") ? FileText : ExternalLink
  const open = () => follow(link.href, link.title)
  if (prominent)
    return (
      <PressTile
        accessibilityRole="link"
        onPress={open}
        style={[
          s.row,
          {
            gap: 12,
            marginTop: 14,
            minHeight: 56,
            paddingHorizontal: 14,
            borderRadius: radius.card,
            borderWidth: 1,
            borderColor: c.panelEdge,
            backgroundColor: c.panel,
          },
        ]}
      >
        <Icon size={20} color={c.muted} />
        <Text numberOfLines={2} style={[s.label, s.fill, { color: c.ink }]}>
          {link.title}
        </Text>
        <ChevronRight size={16} color={c.muted} />
      </PressTile>
    )
  return (
    <Pressable
      accessibilityRole="link"
      hitSlop={6}
      onPress={open}
      style={({ pressed }) => [
        s.row,
        {
          alignSelf: "flex-start",
          gap: 6,
          minHeight: 32,
          marginTop: 4,
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      <Icon size={15} color={c.focus} />
      <Text
        numberOfLines={1}
        style={[s.detail, { flexShrink: 1, color: c.focus }]}
      >
        {link.title}
      </Text>
    </Pressable>
  )
}

/** Where someone writes an answer or a reply outside a thread. */
export function AnswerBox({
  value,
  change,
  send,
  placeholder,
}: {
  value: string
  change: (text: string) => void
  send: () => void
  placeholder: string
}) {
  const c = useColors()
  // Never so tall that Send is out of reach.
  const most = Math.min(useGrown(140), useWindowDimensions().height * 0.3)
  return (
    <View
      style={[
        s.row,
        {
          gap: 0,
          alignItems: "flex-end",
          padding: 3,
          borderRadius: 26,
          borderWidth: 1,
          borderColor: c.edge,
          backgroundColor: c.raised,
        },
      ]}
    >
      <TextField
        multiline
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={c.muted}
        selectionColor={c.focus}
        maxLength={10000}
        value={value}
        onChangeText={change}
        style={[
          s.fill,
          s.writing,
          {
            color: c.ink,
            minHeight: 44,
            maxHeight: most,
            paddingHorizontal: 15,
            paddingVertical: 9,
          },
        ]}
      />
      <SendKey
        disabled={!value.trim()}
        onPress={() => {
          Keyboard.dismiss()
          send()
        }}
      />
    </View>
  )
}
