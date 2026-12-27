import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { Animated, PanResponder, Pressable, Text, View } from "react-native"
import { Alert } from "./alert"
import { selectionAsync } from "expo-haptics"
import CircleAlert from "lucide-react-native/icons/circle-alert"
import type {
  ThreadActivity,
  ThreadMember,
  ThreadMessage,
} from "../../../packages/types/src/threads"
import { markdownPlainText } from "../../../packages/types/src/markdown"
import { preview } from "./model"
import { messageBody } from "./message"
import { Passage } from "./Passage"
import { FadeIn, Presence, TypingDots } from "./motion"
import { font } from "./theme"
import { FileChip, Picture, quoted, RichMessage } from "./RichMessage"
import type { Job } from "./sending"
import { Avatar, layout as s, useColors } from "./ui"

export type Look = { platform?: string; icon?: string | null }
/** What a row can ask of its thread. One object that never changes. */
export type MessageActions = {
  menu: (message: ThreadMessage) => void
  reply: (message: ThreadMessage, answer?: string) => void
  react: (message: ThreadMessage, emoji: string) => void
  jump: (id: string) => void
  follow: (path: string, title?: string) => void
  failure: (message: ThreadMessage, activity: ThreadActivity) => void
  quote: (text: string) => void
  unsent: (job: Job) => void
  details: () => void
}

export const clock = (iso: string | number) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  })

export function dayLabel(iso: string | number) {
  const date = new Date(iso),
    today = new Date(),
    yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return "Today"
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday"
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  })
}
export function Day({ label, first }: { label: string; first?: boolean }) {
  const c = useColors()
  const rule = <View style={{ flex: 1, height: 1, backgroundColor: c.line }} />
  return (
    <View
      accessibilityRole="header"
      accessibilityLabel={label}
      style={[s.row, { gap: 12, paddingTop: first ? 0 : 16 }]}
    >
      {rule}
      <Text style={[small, { color: c.muted }]}>{label}</Text>
      {rule}
    </View>
  )
}
const small = {
  fontFamily: font.book,
  fontSize: 12,
  lineHeight: 16,
  letterSpacing: 0.24,
  includeFontPadding: false,
} as const
/** The space above a message: close to one sent with it, apart from others. */
const gap = (grouped: boolean, first: boolean) => (first ? 0 : grouped ? 4 : 16)

function Swipe({
  disabled,
  children,
  reply,
}: {
  disabled: boolean
  children: ReactNode
  reply: () => void
}) {
  const offset = useRef(new Animated.Value(0)).current
  const action = useRef(reply)
  action.current = reply
  const pan = useMemo(() => {
    const reset = () =>
      Animated.spring(offset, {
        toValue: 0,
        useNativeDriver: true,
        overshootClamping: true,
      }).start()
    let armed = false
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        g.dx > 16 && g.dx > Math.abs(g.dy) * 2,
      onPanResponderMove: (_, g) => {
        offset.setValue(Math.max(0, Math.min(66, g.dx * 0.75)))
        // Felt where letting go starts to count, not after.
        if (g.dx > 65 !== armed) {
          armed = !armed
          if (armed) void selectionAsync().catch(() => {})
        }
      },
      onPanResponderRelease: (_, g) => {
        reset()
        armed = false
        if (g.dx > 65) action.current()
      },
      onPanResponderTerminate: () => {
        armed = false
        reset()
      },
    })
  }, [offset])
  return (
    <Animated.View
      {...(disabled ? {} : pan.panHandlers)}
      style={{ transform: [{ translateX: offset }] }}
    >
      {children}
    </Animated.View>
  )
}

function Bubble({ children }: { children: ReactNode }) {
  const c = useColors()
  return (
    <View
      style={{
        paddingVertical: 9,
        paddingHorizontal: 15,
        backgroundColor: c.bubble,
        borderRadius: 16.8,
      }}
    >
      {children}
    </View>
  )
}
function Quoted({
  name,
  text,
  onPress,
}: {
  name: string
  text?: string
  onPress?: () => void
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={"Replying to " + name + (text ? ": " + text : "")}
      disabled={!onPress}
      style={{
        borderLeftWidth: 3,
        borderColor: c.quoteRule,
        paddingLeft: 12,
        marginBottom: 8,
      }}
      onPress={onPress}
    >
      <Text
        numberOfLines={1}
        style={[quoted, { fontFamily: font.medium, color: c.ink + "bf" }]}
      >
        {name}
      </Text>
      {!!text && (
        <Text
          numberOfLines={1}
          style={[quoted, { fontStyle: "italic", color: c.muted }]}
        >
          {text}
        </Text>
      )}
    </Pressable>
  )
}

const readersShown = 4
/** Who has read up to a message. Thread Info says how far each has read. */
function ReadAvatars({
  readers,
  look,
  onPress,
}: {
  readers: ThreadMember[]
  look: (id: string) => Look | undefined
  onPress: () => void
}) {
  const c = useColors()
  const more = readers.length - readersShown
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        "Read by " + readers.map((reader) => reader.name).join(", ")
      }
      hitSlop={10}
      onPress={onPress}
      style={{ flexDirection: "row", alignItems: "center" }}
    >
      {readers.slice(0, readersShown).map((reader, index) => (
        <FadeIn key={reader.id}>
          <View
            style={{
              margin: -2,
              marginLeft: index ? -6 : -2,
              borderWidth: 2,
              borderColor: c.chat,
              borderRadius: 12,
            }}
          >
            <Avatar
              size={20}
              name={reader.name}
              id={reader.id}
              {...look(reader.id)}
            />
          </View>
        </FadeIn>
      ))}
      {more > 0 && (
        <Text style={[small, { color: c.muted, paddingLeft: 6 }]}>+{more}</Text>
      )}
    </Pressable>
  )
}
const nobody: ThreadMember[] = []

export const MessageRow = memo(function MessageRow({
  message: m,
  who,
  look,
  mine,
  day,
  first,
  grouped,
  arrives,
  follows,
  replyTo,
  replyName,
  asks,
  selected,
  failed,
  failedName,
  readers = nobody,
  readerLook,
  names,
  highlighted,
  commenting,
  selecting,
  path,
  viewer,
  actions,
}: {
  message: ThreadMessage
  who: string
  look?: Look
  mine: boolean
  day?: string
  /** Nothing is above it. */
  first: boolean
  /** Sent with the one above it, so it needs no name. */
  grouped: boolean
  /** It came while the thread was open, so it grows in. */
  arrives: boolean
  /** What it replies to is right above it, so quoting that adds nothing. */
  follows: boolean
  replyTo?: ThreadMessage
  replyName?: string
  asks?: "open" | "answered"
  selected?: string
  failed?: ThreadActivity
  failedName?: string
  /** Who has read this far and no further. */
  readers?: ThreadMember[]
  readerLook: (id: string) => Look | undefined
  /** Whose names stand out after an @. */
  names?: string[]
  highlighted: boolean
  /** Someone is commenting, on this message if `selecting`. */
  commenting: boolean
  selecting: boolean
  path: string
  viewer?: string
  actions: MessageActions
}) {
  const c = useColors()
  const menu = () => {
    if (!commenting) actions.menu(m)
  }
  // A header has the time already. Elsewhere it's a tap away.
  const headed = !mine && !grouped
  const [timed, showTime] = useState(false)
  const emoji = [...new Set(m.reactions?.map((r) => r.emoji))]
  return (
    <Presence open enter={arrives}>
      {!!day && <Day label={day} first={first} />}
      <Swipe disabled={commenting} reply={() => actions.reply(m)}>
        <Pressable
          accessible={false}
          disabled={commenting}
          onPress={headed ? undefined : () => showTime((shown) => !shown)}
          onLongPress={menu}
          style={[
            s.row,
            {
              alignItems: "flex-start",
              justifyContent: mine ? "flex-end" : "flex-start",
              marginTop: gap(grouped, first && !day),
              gap: 10,
              borderRadius: 12,
              backgroundColor: highlighted ? c.focus + "16" : undefined,
            },
          ]}
        >
          {!mine &&
            (grouped ? (
              <View style={{ width: 28 }} />
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={who + ", message options"}
                onPress={menu}
                hitSlop={6}
              >
                <Avatar size={28} name={who} id={m.authorMemberId} {...look} />
              </Pressable>
            ))}
          <View
            style={
              mine
                ? { maxWidth: "85%", flexShrink: 1, alignItems: "flex-end" }
                : {
                    flex: 1,
                    minHeight: 28,
                    paddingTop: grouped ? 1 : 0,
                    paddingBottom: 1,
                  }
            }
          >
            {!mine && !grouped && (
              <View
                style={[
                  s.row,
                  { gap: 8, alignItems: "baseline", marginBottom: 1 },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    s.label,
                    { lineHeight: 28, color: c.ink, flexShrink: 1 },
                  ]}
                >
                  {who}
                </Text>
                <Text style={[small, { color: c.muted + "bf" }]}>
                  {clock(m.createdAt)}
                </Text>
              </View>
            )}
            <Content mine={mine}>
              {m.inReplyTo && !follows && (
                <Quoted
                  name={replyName || "Load the earlier message"}
                  text={replyTo && preview(replyTo.body)}
                  onPress={() => actions.jump(m.inReplyTo!)}
                />
              )}
              {selecting ? (
                <View
                  style={{
                    borderLeftWidth: 2,
                    borderColor: c.focus,
                    paddingLeft: 10,
                  }}
                >
                  <Text
                    style={[s.caption, { color: c.focus, marginBottom: 4 }]}
                  >
                    Select a passage
                  </Text>
                  <Passage
                    text={markdownPlainText(m.body)}
                    select={actions.quote}
                  />
                </View>
              ) : (
                <RichMessage
                  menu={menu}
                  names={names}
                  body={m.body}
                  path={path}
                  web={actions.follow}
                  asks={asks}
                  selected={selected}
                  answer={
                    asks === "open" && !commenting
                      ? (answer) => actions.reply(m, answer)
                      : undefined
                  }
                  jump={actions.jump}
                />
              )}
            </Content>
            {!!emoji.length && (
              <View style={[s.row, { flexWrap: "wrap", gap: 4, marginTop: 5 }]}>
                {emoji.map((item) => {
                  const by = m.reactions!.filter((r) => r.emoji === item)
                  const own = by.some((r) => r.by === viewer)
                  return (
                    <Pressable
                      key={item}
                      hitSlop={5}
                      accessibilityRole="button"
                      accessibilityLabel={
                        item + ", " + by.map((r) => r.name).join(", ")
                      }
                      accessibilityState={{ selected: own }}
                      onPress={() => actions.react(m, item)}
                      onLongPress={() =>
                        Alert.alert(item, by.map((r) => r.name).join(", "))
                      }
                      style={[
                        s.row,
                        {
                          height: 26,
                          gap: 4,
                          backgroundColor: own ? c.selected : c.inset,
                          borderWidth: 1,
                          borderColor: own ? c.quoteRule : "transparent",
                          borderRadius: 13,
                          paddingHorizontal: 8,
                        },
                      ]}
                    >
                      <Text style={{ fontSize: 14 }}>{item}</Text>
                      <Text style={[small, { color: own ? c.ink : c.muted }]}>
                        {by.length}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
            )}
            <Presence open={timed}>
              <Text style={[small, { color: c.muted + "bf", paddingTop: 4 }]}>
                {clock(m.createdAt)}
              </Text>
            </Presence>
            <Presence open={!!failed || readers.length > 0}>
              <View style={[s.row, { gap: 6, height: 28, paddingTop: 4 }]}>
                {failed && (
                  <FadeIn>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        (failedName || "The agent") + " didn’t finish"
                      }
                      hitSlop={12}
                      onPress={() => actions.failure(m, failed)}
                    >
                      <CircleAlert size={16} color={c.warning} />
                    </Pressable>
                  </FadeIn>
                )}
                {readers.length > 0 && (
                  <ReadAvatars
                    readers={readers}
                    look={readerLook}
                    onPress={actions.details}
                  />
                )}
              </View>
            </Presence>
          </View>
        </Pressable>
      </Swipe>
    </Presence>
  )
})
function Content({ mine, children }: { mine: boolean; children: ReactNode }) {
  return mine ? <Bubble>{children}</Bubble> : <View>{children}</View>
}

/** A message the server hasn't answered for, where it will be. */
export const OutgoingRow = memo(function OutgoingRow({
  job,
  day,
  first,
  grouped,
  arrives,
  offline,
  path,
  names,
  actions,
}: {
  job: Job
  day?: string
  first: boolean
  grouped: boolean
  arrives: boolean
  offline: boolean
  path: string
  names?: string[]
  actions: MessageActions
}) {
  const c = useColors()
  // A send that takes a moment needs no comment.
  const [slow, setSlow] = useState(() => Date.now() - job.at > 2500)
  useEffect(() => {
    if (slow) return
    const timer = setTimeout(() => setSlow(true), 2500)
    return () => clearTimeout(timer)
  }, [slow])
  const body = useMemo(
    () => messageBody({ ...job.draft, files: [] }),
    [job.draft]
  )
  const failed = job.state === "failed"
  const { reply, files } = job.draft
  const press = () => actions.unsent(job)
  return (
    <Presence open enter={arrives}>
      {!!day && <Day label={day} first={first} />}
      <View
        style={{
          alignSelf: "flex-end",
          alignItems: "flex-end",
          maxWidth: "85%",
          paddingTop: gap(grouped, first && !day),
        }}
      >
        <Pressable
          accessible={false}
          onPress={failed || slow ? press : undefined}
          onLongPress={press}
        >
          <Bubble>
            {reply && <Quoted name={reply.name} text={reply.body} />}
            {!!body && (
              <RichMessage
                menu={press}
                names={names}
                body={body}
                path={path}
                web={actions.follow}
                jump={actions.jump}
              />
            )}
            {!!files.length && (
              <View style={{ gap: 6, marginTop: body ? 9 : 0 }}>
                {files.map((file) =>
                  file.image ? (
                    <Picture
                      key={file.uri}
                      id={file.file?.id ?? file.uri}
                      uri={file.uri}
                    />
                  ) : (
                    <FileChip key={file.uri} name={file.name} />
                  )
                )}
              </View>
            )}
          </Bubble>
        </Pressable>
        {(failed || slow) && (
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={press}
            style={[s.row, { gap: 5, marginTop: 4 }]}
          >
            {failed && <CircleAlert size={14} color={c.warning} />}
            <Text
              style={[
                s.caption,
                { fontSize: 12, color: failed ? c.warning : c.muted },
              ]}
            >
              {failed
                ? "Not sent"
                : offline
                  ? "Waiting for connection"
                  : "Sending…"}
            </Text>
          </Pressable>
        )}
      </View>
    </Presence>
  )
})

/**
 * An agent holding its turn: its picture and three dots, for as long as it
 * does. The row waits a moment before it closes, for a message on its way,
 * and gives way at once to one that has come.
 */
export function Working({
  member,
  look,
  open,
  answered,
  first,
  onPress,
}: {
  member: ThreadMember
  look?: Look
  open: boolean
  answered: boolean
  first: boolean
  onPress: () => void
}) {
  const c = useColors()
  return (
    <Presence open={open} hold={answered ? 0 : 250}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={member.name + " is working"}
        disabled={!open}
        hitSlop={8}
        onPress={onPress}
        style={[
          s.row,
          { alignSelf: "flex-start", gap: 10, paddingTop: first ? 0 : 16 },
        ]}
      >
        <Avatar size={28} name={member.name} id={member.id} {...look} />
        <TypingDots color={c.muted} />
      </Pressable>
    </Presence>
  )
}
