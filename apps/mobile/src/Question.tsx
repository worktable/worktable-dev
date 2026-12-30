import { useContext, useRef, useState } from "react"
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
import {
  choiceOf,
  type ThreadQuestionLink,
} from "../../../packages/types/src/thread-questions"
import { answerPlaceholder } from "../../web/src/lib/question-words"
import { ViewerBar, ViewerFoot } from "./FilePreview"
import { AnswerTile, ItemPlace } from "./ItemFrame"
import { QuestionFiles } from "./QuestionFiles"
import type { Questions } from "./questions"
import { base } from "./routes"
import {
  Action,
  layout as s,
  PressTile,
  radius,
  SendKey,
  sheetGone,
  TextField,
  useColors,
  useFit,
  useGrown,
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
  const fit = useFit()
  const { set, step, question, given } = questions
  const { over } = useContext(ItemPlace)
  const choices = question.choices ?? []
  const [chosen, choose] = useState<number>()
  const chosenAt = useRef(0)
  const tap = (choice: number) => {
    // The second of two quick taps isn't for the next question.
    if (Date.now() - chosenAt.current < 400) return
    chosenAt.current = Date.now()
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
            { gap: 6, marginTop: compact ? 0 : -12 },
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
              onPress={() => questions.goTo(index)}
              style={[
                s.fill,
                { height: compact ? 32 : 44, justifyContent: "center" },
              ]}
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
      {question.link && question.link.href !== over && (
        <QuestionLink
          link={question.link}
          prominent={question.kind === "review"}
          follow={follow}
        />
      )}
      <ViewerFoot
        value={(file, close) => (
          <Answers
            questions={questions}
            file={file}
            choose={(choice) => {
              close()
              void sheetGone().then(() => tap(choice))
            }}
            // In a thread, the box to write in is the thread's own.
            send={
              compact
                ? undefined
                : () => {
                    close()
                    const text = questions.text.trim()
                    void sheetGone().then(() => questions.answer({ text }))
                  }
            }
          />
        )}
      >
        <QuestionFiles
          question={question}
          path={base(questions.space) + "/" + questions.thread}
          asked={questions.message}
          follow={follow}
          compact={compact}
        />
      </ViewerFoot>
      {/* The choices sit at the bottom, by the thumb. */}
      {!compact && <View style={{ flexGrow: 1, minHeight: 20 }} />}
      {only ? (
        <View style={{ marginTop: compact ? 12 : 0, marginBottom: 4 }}>
          <Action primary label={only.label} onPress={() => tap(0)} />
        </View>
      ) : (
        !!choices.length && (
          <View style={{ gap: compact ? 6 : 8, marginTop: compact ? 12 : 0 }}>
            {choices.map((choice, index) => (
              <AnswerTile
                key={index}
                compact={compact}
                label={choice.label}
                note={choice.note}
                badge={
                  question.recommended === index
                    ? `${questions.asker}’s pick`
                    : undefined
                }
                on={(chosen ?? given?.choice) === index}
                onPress={() => tap(index)}
              />
            ))}
          </View>
        )
      )}
    </View>
  )
}

/** The answers under an open file: its own one, when it stands for one. */
function Answers({
  questions: { question, asker, text, setText },
  file,
  choose,
  send,
}: {
  questions: Questions
  file: string
  choose: (choice: number) => void
  send?: () => void
}) {
  const c = useColors()
  const fit = useFit()
  const choices = question.choices ?? []
  const own = choiceOf(question, { href: file })
  const pick = (index: number) =>
    question.recommended === index ? `${asker}’s pick` : undefined
  const stands = own === undefined ? undefined : choices[own]
  if (!choices.length && !send) return null
  return (
    <ViewerBar>
      {stands ? (
        <View style={[s.row, { gap: 12, minHeight: 48, paddingLeft: 4 }]}>
          <View style={s.fill}>
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={fit(stands.label, 16, 180)}
              style={[s.label, { color: c.ink }]}
            >
              {stands.label}
            </Text>
            {[stands.note, pick(own!)].map(
              (line) =>
                line && (
                  <Text
                    key={line}
                    numberOfLines={2}
                    maxFontSizeMultiplier={fit(line, 14, 180)}
                    style={[s.detail, { color: c.muted }]}
                  >
                    {line}
                  </Text>
                )
            )}
          </View>
          <Action primary label="Choose" onPress={() => choose(own!)} />
        </View>
      ) : choices.length === 1 ? (
        <Action primary label={choices[0]!.label} onPress={() => choose(0)} />
      ) : (
        choices.map(({ label }, index) => (
          <AnswerTile
            key={index}
            compact
            label={label}
            badge={pick(index)}
            onPress={() => choose(index)}
          />
        ))
      )}
      {send && (
        <AnswerBox
          value={text}
          change={setText}
          send={send}
          placeholder={answerPlaceholder(question)}
        />
      )}
    </ViewerBar>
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
      onPress={open}
      style={({ pressed }) => [
        s.row,
        {
          alignSelf: "flex-start",
          maxWidth: "100%",
          gap: 6,
          minHeight: 44,
          paddingRight: 12,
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
  maxLength = 10000,
}: {
  value: string
  change: (text: string) => void
  send: () => void
  placeholder: string
  maxLength?: number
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
        maxLength={maxLength}
        value={value}
        onChangeText={change}
        style={[
          s.fill,
          s.writing,
          {
            color: c.ink,
            minHeight: 44,
            maxHeight: most,
            paddingLeft: 18,
            paddingRight: 10,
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
