import { threadMentionSegments } from "../../../packages/types/src/thread-chat"
import { Floating } from "./Glass"
import { useRoom } from "./KeyboardRoom"
import { useMarks } from "./marks"
import { PasteArea } from "./PasteArea"
import { useEffect, useRef, useState } from "react"
import {
  Image,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native"
import { randomUUID } from "expo-crypto"
import { File } from "expo-file-system"
import { impactAsync, ImpactFeedbackStyle } from "expo-haptics"
import {
  launchCameraAsync,
  launchImageLibraryAsync,
  requestCameraPermissionsAsync,
} from "expo-image-picker"
import { getDocumentAsync } from "expo-document-picker"
import X from "lucide-react-native/icons/x"
import Plus from "lucide-react-native/icons/plus"
import Camera from "lucide-react-native/icons/camera"
import ImagePlus from "lucide-react-native/icons/image-plus"
import Paperclip from "lucide-react-native/icons/paperclip"
import FileText from "lucide-react-native/icons/file-text"
import Clock from "lucide-react-native/icons/clock"
import Send from "lucide-react-native/icons/send"
import AtSign from "lucide-react-native/icons/at-sign"
import Reply from "lucide-react-native/icons/reply"
import {
  prospectiveDefaultConversationIdentities,
  threadBodyMentionsIdentity,
  type ThreadReadResult,
} from "../../../packages/types/src/threads"
import { FileChip } from "./RichMessage"
import { THREAD_FILE_LIMIT } from "../../../packages/types/src/thread-files"
import { DOCUMENT_GENERATION_MAX_ENTRY_BYTES } from "../../../packages/types/src/constants"
import {
  replaceThreadMention,
  threadMentionQuery,
  type DraftComment,
} from "../../../packages/types/src/thread-compose"
import type { Note, Row } from "./model"
import {
  Action,
  Avatar,
  Choice,
  Sheet,
  SheetField,
  useKeyboard,
  useLarge,
  Photo,
  docIcon,
  radius,
  RowLink,
  SendKey,
  TextField,
  layout as s,
  useColors,
} from "./ui"
import { base, usePeople, useSpaces, type Participant } from "./session"
import {
  answering,
  empty,
  docLink,
  docsIn,
  withoutBroken,
  tooLong,
  type Attachment,
  type Draft,
} from "./message"
import { hasContent, useDraft } from "./drafts"
import { dropFiles, keepFile, useOutgoing, useSending } from "./sending"
import { Queued } from "./Queued"
import { sheetGone } from "./Sheet"
import { FilePreview } from "./FilePreview"
import { answersInWords, takeWords } from "./Docked"
import type { Questions } from "./questions"
import { answerPlaceholder } from "../../web/src/lib/question-words"
import { useRecentDocs, useSearch } from "./search"
import { docRow } from "./work"

type Intent =
  | { reply: NonNullable<Draft["reply"]>; answer?: string }
  /** Something came back into it, or went in, from somewhere else. */
  | { edit: Partial<Draft> }
type Props = {
  space?: string
  /** Where the draft is kept: the thread, or the thread to be. */
  path: string
  /** Someone to start a thread with. Null starts one with no one. */
  recipient?: Participant | null
  /** Who a thread just started is with, until it has loaded. */
  startedWith?: string
  read?: ThreadReadResult
  /** The one agent here, whom a message asks without saying so. */
  agent?: { id: string; name: string }
  /** What sending depends on isn't known yet. Writing never waits for it. */
  waiting?: boolean
  autoFocus?: boolean
  /** What stands above it, waiting for an answer. */
  asked?: Questions
  seed?: Note
  intent?: Intent
  clearIntent?: () => void
  /** Opens a comment that waits here, to be changed. */
  comment?: (comment: DraftComment) => void
  sent: (key: string) => void
}

/** Docs to link: the last ones that changed, or what the words find. */
function useDocChoices(query: string | undefined, space?: string): Row[] {
  const recent = useRecentDocs(space)
  const spaces = useSpaces().rows
  const found = useSearch(query ?? "", { kind: "linkable" })
  if (query === undefined) return []
  if (!query.trim()) return recent
  return (found.data?.results ?? [])
    .flatMap((hit) =>
      hit.path && hit.spaceId
        ? docRow(
            hit.spaceId,
            {
              path: hit.path,
              title: hit.title,
              formatId: hit.format?.id ?? "",
            },
            spaces.find((row) => row.spaceId === hit.spaceId)?.title ?? ""
          )
        : []
    )
    .sort((a, b) => Number(b.spaceId === space) - Number(a.spaceId === space))
}
function LinkDoc({
  space,
  close,
  pick,
}: {
  space?: string
  close: () => void
  pick: (doc: { title: string; path: string; spaceId: string }) => void
}) {
  const [query, search] = useState("")
  const docs = useDocChoices(query, space)
  return (
    <Sheet title="Link a Doc" close={close}>
      <SheetField
        value={query}
        onChangeText={search}
        placeholder="Search Docs"
        style={{ marginHorizontal: 18, marginBottom: 6 }}
      />
      {docs.map((doc) => (
        <RowLink
          key={doc.path}
          title={doc.title}
          detail={doc.detail}
          highlight={query}
          icon={docIcon(doc.format, doc.pathInSpace)}
          onPress={() => {
            close()
            pick({
              title: doc.title,
              path: doc.pathInSpace!,
              spaceId: doc.spaceId!,
            })
          }}
        />
      ))}
    </Sheet>
  )
}

export function Composer({
  read,
  space,
  path,
  recipient,
  startedWith,
  agent,
  waiting = false,
  autoFocus = false,
  asked: questions,
  seed,
  intent,
  clearIntent,
  comment: editComment,
  sent,
}: Props) {
  const c = useColors(),
    root = base(space),
    thread = read?.thread
  const { outbox } = useSending()
  const outgoing = useOutgoing(thread?.id ?? "-")
  const people = usePeople(space)
  const { draft, loading, busy, error, store } = useDraft(path, seed)
  const room = useRoom()
  const large = useLarge()
  const { fontScale } = useWindowDimensions()
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const [menu, show] = useState<"tools" | "docs" | "ask" | "schedule">()
  const [previewFile, viewFile] = useState<Attachment>()
  const [photo, preview] = useState<string>()
  const [tall, expand] = useState(false)
  // Where writing goes on, which is not always the end.
  const cursor = useRef(0)
  const [at, setCursor] = useState(0)
  const place = (next: number) => {
    cursor.current = next
    setCursor(next)
  }
  /** Puts words in and leaves the cursor after them. */
  function put(value: string, next: number, patch: Partial<Draft> = {}) {
    store.change({ ...patch, text: value })
    place(next)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelection?.(next, next)
    })
  }
  useEffect(() => {
    if (!intent || loading) return
    const current = store.snapshot().draft
    if ("reply" in intent)
      store.change({
        reply: intent.reply,
        ...(intent.answer
          ? { text: [current.text, intent.answer].filter(Boolean).join("\n") }
          : {}),
      })
    else store.change(intent.edit)
    clearIntent?.()
    requestAnimationFrame(() => input.current?.focus())
  }, [intent, loading, store])
  // A new thread gets its address moments after it opens. It keeps its focus.
  const [eager] = useState(autoFocus)
  useKeyboard(input, !!eager && !loading)

  // Anyone here, and any agent who could be brought in by asking them.
  const active = thread?.identities.filter((i) => i.status === "active") ?? []
  const choices = thread
    ? [
        ...active.filter(
          (i) => i.default && i.memberId !== read?.viewerMemberId
        ),
        ...prospectiveDefaultConversationIdentities(
          active,
          people.data?.participants ?? []
        ),
      ].filter((i) => i.id !== agent?.id)
    : []
  const asked = choices.find((i) => i.id === draft.ask)
  const typed = threadMentionQuery(draft.text, Math.min(at, draft.text.length))
  // Someone already chosen, with the rest of the sentence after the name.
  const mention =
    typed && !(draft.mention && typed.query.startsWith(draft.mention))
      ? typed
      : undefined
  // Who and what the message names stands out as it is written.
  const names = threadMentionSegments(
    draft.text,
    choices.map((i) => i.name)
  ).flatMap((part) => (part.mention ? part.text : []))
  const tokens = docsIn(draft).map((doc) => doc.token)
  const marks = useMarks().writing
  const matches = mention
    ? choices
        .filter((i) =>
          i.name.toLowerCase().includes(mention.query.toLowerCase())
        )
        .slice(0, 6)
    : []
  // Six in all, the people here first, as on the web.
  const docs = useDocChoices(mention?.query, space).slice(0, 6 - matches.length)
  const ready = hasContent(draft) && !loading && !busy && !waiting
  const carries =
    !!draft.reply ||
    !!draft.ask ||
    !!draft.comments.length ||
    !!draft.files.length
  const expanded = tall || carries || large
  // The box stays above the keyboard with its buttons, some of the thread over
  // it, and room for what goes along with the words.
  const grown = Math.max(1, fontScale)
  const tallest = room
    ? Math.min(room - 60, Math.max(360, room * 0.65))
    : Infinity
  const free = tallest - 65
  const most = Math.max(
    23 * grown + 18,
    Math.min(140 * grown, free, carries ? Math.max(140, free * 0.42) : Infinity)
  )
  const pending =
    agent &&
    read?.messages.findLast(
      (m) =>
        m.responseRequest?.identityId === agent.id &&
        m.responseRequest.status === "open" &&
        m.authorMemberId === read.viewerMemberId
    )
  // The last thing on its way, which a queued message comes after.
  const last = outgoing.findLast((job) => job.state !== "failed")
  const canHold = !!(
    agent &&
    !draft.ask &&
    !draft.reply &&
    ready &&
    (pending || last) &&
    outgoing.length < 6
  )
  function send(hold = false) {
    const { draft } = store.snapshot()
    if (!ready || (hold && !canHold)) return
    if (tooLong(draft))
      return store.set({ error: "Shorten your message before sending." })
    if (draft.ask && !asked)
      return store.set({ error: "Choose who should reply again." })
    const key = randomUUID()
    void impactAsync(ImpactFeedbackStyle.Light).catch(() => {})
    // Words alone answer the question above. A message that carries more is an
    // ordinary reply, which answers everything that waits.
    if (questions && !hold && answersInWords(draft)) {
      questions.answer({ text: draft.text.trim() }, takeWords(store))
      sent(key)
      return
    }
    outbox.add({
      key,
      at: Date.now(),
      root,
      thread: thread?.id,
      title: thread?.title,
      to: recipient ? { id: recipient.id, name: recipient.name } : undefined,
      responder: recipient?.defaultIdentityId || asked?.id || agent?.id,
      answering: answering(read),
      draft: { ...draft, text: draft.text.trim() },
      closes: hold ? undefined : questions?.message,
      ...(hold
        ? {
            apart: true,
            ...(last ? { behind: last.key } : { after: pending!.id }),
          }
        : {}),
    })
    store.set({ draft: { ...empty(), seedId: draft.seedId }, error: "" })
    store.persist()
    expand(false)
    // An iPhone's box keeps its height unless it is told to empty itself.
    if (Platform.OS === "ios") input.current?.clear()
    show(undefined)
    sent(key)
  }
  async function attach(items: Attachment[]) {
    const room = THREAD_FILE_LIMIT - store.snapshot().draft.files.length
    let problem = items.length > room ? "Attach up to 10 files." : ""
    store.set({ busy: true, error: "" })
    for (const item of items.slice(0, room))
      try {
        if (new File(item.uri).size > DOCUMENT_GENERATION_MAX_ENTRY_BYTES) {
          problem = "Choose files under 64 MB."
          continue
        }
        const kept = await keepFile(item)
        store.change({ files: [...store.snapshot().draft.files, kept] })
      } catch {
        problem = "Couldn’t open the selected file."
      }
    store.persist()
    store.set({ busy: false, error: problem })
  }
  async function pick(from: "camera" | "photos" | "files") {
    show(undefined)
    await sheetGone()
    try {
      if (from === "files") {
        const { assets } = await getDocumentAsync({
          copyToCacheDirectory: true,
          multiple: true,
        })
        if (assets)
          await attach(
            assets.map((item) => ({
              uri: item.uri,
              name: item.name,
              image: item.mimeType?.startsWith("image/"),
            }))
          )
        return
      }
      // Android's own camera app takes the picture there, so nothing to ask.
      if (
        from === "camera" &&
        Platform.OS === "ios" &&
        !(await requestCameraPermissionsAsync()).granted
      )
        return store.set({
          error: "Allow the camera for Worktable in Settings to take a photo.",
        })
      const { assets } =
        from === "camera"
          ? await launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 })
          : await launchImageLibraryAsync({
              mediaTypes: ["images"],
              quality: 1,
              allowsMultipleSelection: true,
              selectionLimit: THREAD_FILE_LIMIT,
            })
      if (assets)
        await attach(
          assets.map((item) => ({
            uri: item.uri,
            name: item.fileName || item.uri.split("/").pop() || "Photo.jpg",
            image: true,
          }))
        )
    } catch {
      store.set({
        busy: false,
        error:
          from === "camera"
            ? "Couldn’t open the camera."
            : "Couldn’t open the selected file.",
      })
    }
  }
  function link(
    doc: { title: string; path: string; spaceId: string },
    where: { start: number; end: number }
  ) {
    const { draft } = store.snapshot()
    const made = docLink(draft.text, doc)
    const next = replaceThreadMention(draft.text, where, made.token)
    put(next.value, next.cursor, { docs: [...docsIn(draft), made] })
  }
  const add = (
    <Action
      icon={Plus}
      compact
      label="Attach"
      disabled={busy || loading}
      onPress={() => {
        Keyboard.dismiss()
        show("tools")
      }}
    />
  )
  const submit = (
    <SendKey
      disabled={!ready}
      busy={busy}
      onLongPress={
        canHold
          ? () => {
              Keyboard.dismiss()
              show("schedule")
            }
          : undefined
      }
      onPress={() => send()}
    />
  )
  return (
    <View
      pointerEvents="box-none"
      style={{ paddingHorizontal: 12, paddingBottom: 9, paddingTop: 6 }}
    >
      <Queued
        jobs={outgoing}
        path={path}
        edited={() => requestAnimationFrame(() => input.current?.focus())}
      />
      {mention && !!(matches.length + docs.length) && (
        <ScrollView
          keyboardShouldPersistTaps="always"
          style={{
            maxHeight: 232,
            flexGrow: 0,
            marginBottom: 8,
            borderRadius: radius.card,
            borderWidth: 1,
            borderColor: c.edge,
            backgroundColor: c.raised,
          }}
        >
          {matches.map((entry) => (
            <RowLink
              key={entry.id}
              title={entry.name}
              leading={
                <Avatar
                  name={entry.name}
                  id={entry.memberId}
                  {...people.data?.participants.find(
                    (p) => p.id === entry.memberId
                  )}
                />
              }
              onPress={() => {
                const next = replaceThreadMention(
                  draft.text,
                  mention,
                  "@" + entry.name
                )
                put(next.value, next.cursor, {
                  ask: entry.id,
                  mention: entry.name,
                })
              }}
            />
          ))}
          {docs.map((doc) => (
            <RowLink
              key={doc.path}
              title={doc.title}
              detail={doc.detail}
              icon={docIcon(doc.format, doc.pathInSpace)}
              onPress={() =>
                link(
                  {
                    title: doc.title,
                    path: doc.pathInSpace!,
                    spaceId: doc.spaceId!,
                  },
                  mention
                )
              }
            />
          ))}
        </ScrollView>
      )}
      {!!error && (
        <Text
          accessibilityRole="alert"
          style={[
            s.detail,
            {
              marginBottom: 6,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: radius.card,
              overflow: "hidden",
              color: c.warning,
              backgroundColor: c.raised,
            },
          ]}
        >
          {error}
        </Text>
      )}
      <Floating
        style={{
          borderRadius: expanded ? 23 : 26,
          padding: 3,
          ...(room ? { maxHeight: tallest } : {}),
        }}
      >
        {carries && (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={{ maxHeight: 142 * grown, flexGrow: 0, flexShrink: 1 }}
          >
            {draft.ask && (
              <View style={[s.row, { paddingLeft: 12 }]}>
                <AtSign size={17} color={c.focus} />
                <Text style={[s.fill, s.body, { color: c.focus }]}>
                  {asked
                    ? "Ask " + asked.name + " to reply"
                    : "Recipient unavailable"}
                </Text>
                <Action
                  compact
                  label="Clear Recipient"
                  icon={X}
                  onPress={() =>
                    store.change({ ask: undefined, mention: undefined })
                  }
                />
              </View>
            )}
            {draft.reply && (
              <View style={[s.row, { paddingLeft: 13 }]}>
                <Reply size={17} color={c.focus} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={2}
                  style={[s.detail, s.fill, { color: c.muted }]}
                >
                  {draft.reply.name} · {draft.reply.body}
                </Text>
                <Action
                  icon={X}
                  label="Cancel Reply"
                  compact
                  onPress={() => store.change({ reply: undefined })}
                />
              </View>
            )}
            {draft.comments.map((comment) => (
              <View key={comment.key} style={[s.row, { paddingLeft: 13 }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityHint="Edit"
                  onPress={() => editComment?.(comment)}
                  style={({ pressed }) => [
                    s.fill,
                    { paddingVertical: 4, opacity: pressed ? 0.6 : 1 },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={2}
                    style={[s.detail, { color: c.focus }]}
                  >
                    {comment.author} · {comment.quote}
                  </Text>
                  <Text
                    style={[s.detail, { color: c.ink }]}
                    numberOfLines={large ? 2 : 1}
                  >
                    {comment.text}
                  </Text>
                </Pressable>
                <Action
                  compact
                  icon={X}
                  label="Remove comment"
                  onPress={() =>
                    store.change({
                      comments: draft.comments.filter((v) => v !== comment),
                    })
                  }
                />
              </View>
            ))}
            {draft.files.map((f, i) => (
              <View
                key={i}
                style={[s.row, { paddingLeft: 10, paddingVertical: 3 }]}
              >
                {f.image && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Preview photo"
                    onPress={() => preview(f.uri)}
                  >
                    <Image
                      source={{ uri: f.uri }}
                      style={{
                        width: 54,
                        height: 54,
                        borderRadius: radius.tile,
                      }}
                    />
                  </Pressable>
                )}
                {f.image ? (
                  <Text
                    onPress={() => preview(f.uri)}
                    style={[s.fill, s.body, { color: c.muted }]}
                  >
                    Photo
                  </Text>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => viewFile(f)}
                    style={s.fill}
                  >
                    <FileChip name={f.name} />
                  </Pressable>
                )}
                <Action
                  compact
                  icon={X}
                  label="Remove file"
                  onPress={() => {
                    store.change({ files: draft.files.filter((v) => v !== f) })
                    store.persist()
                    dropFiles([f])
                  }}
                />
              </View>
            ))}
          </ScrollView>
        )}
        {/* Measure at the collapsed width even when the action buttons move down. */}
        <Text
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          numberOfLines={2}
          onTextLayout={(e) =>
            expand(e.nativeEvent.lines.length > 1 || draft.text.includes("\n"))
          }
          style={{
            position: "absolute",
            top: 0,
            left: 49,
            right: 49,
            opacity: 0,
            ...s.writing,
          }}
          pointerEvents="none"
        >
          {draft.text || " "}
        </Text>
        <View style={[s.row, { gap: 0 }]}>
          {!expanded && add}
          <PasteArea
            style={s.fill}
            words={[...names, ...tokens]}
            marks={[
              ...names.map(() => marks.mention),
              ...tokens.map(() => marks.doc),
            ]}
            onFiles={({ files, missed }) =>
              void attach(files).then(() => {
                if (missed)
                  store.set({ error: "Couldn’t open what was pasted." })
              })
            }
          >
            <TextField
              selectionColor={c.focus}
              ref={input}
              multiline
              accessibilityLabel="Message"
              value={draft.text}
              // An iPhone keeps its keyboard up only for a field that asks as it
              // comes on screen, which is before the draft has been read.
              autoFocus={eager && Platform.OS === "ios"}
              editable={!loading || (eager && Platform.OS === "ios")}
              placeholder={
                questions
                  ? answerPlaceholder(questions.question)
                  : agent || recipient || startedWith
                    ? "Message " +
                      (agent?.name ?? recipient?.name ?? startedWith) +
                      "…"
                    : recipient === null
                      ? "Start a thread…"
                      : choices.length > 1
                        ? "Message or @ an agent"
                        : "Reply in this thread…"
              }
              placeholderTextColor={c.muted}
              style={[
                s.writing,
                {
                  color: c.ink,
                  paddingHorizontal: expanded ? 12 : 2,
                  paddingVertical: 9,
                  minHeight: 44,
                  // The hint and what is typed sit on the same line.
                  textAlignVertical: "center",
                  maxHeight: most,
                },
              ]}
              onSelectionChange={({ nativeEvent }) =>
                place(nativeEvent.selection.end)
              }
              onChangeText={(value) => {
                const text = withoutBroken(value, draft.docs)
                // The cursor is told a moment later, and the @ is looked for now.
                place(
                  Math.max(0, cursor.current + text.length - draft.text.length)
                )
                store.change({
                  text,
                  docs: docsIn({ text, docs: draft.docs }),
                  // Taking the name out of the message takes back the request.
                  ...(draft.mention &&
                  !threadBodyMentionsIdentity(text, draft.mention)
                    ? { ask: undefined, mention: undefined }
                    : {}),
                })
                if (!text) expand(false)
              }}
            />
          </PasteArea>
          {!expanded && submit}
        </View>
        {expanded && (
          <View style={[s.row, { justifyContent: "space-between" }]}>
            {add}
            {submit}
          </View>
        )}
      </Floating>
      {menu === "schedule" && (
        <Sheet close={() => show(undefined)}>
          <Choice icon={Send} label="Send Now" onPress={() => send()} />
          <Choice
            icon={Clock}
            label="Queue After Reply"
            onPress={() => send(true)}
          />
        </Sheet>
      )}
      {menu === "ask" && (
        <Sheet close={() => show(undefined)} title="Ask for a Reply">
          {choices.map((entry) => (
            <RowLink
              key={entry.id}
              title={entry.name}
              icon={AtSign}
              onPress={() => {
                store.change({ ask: entry.id, mention: undefined })
                show(undefined)
              }}
            />
          ))}
        </Sheet>
      )}
      {menu === "tools" && (
        <Sheet close={() => show(undefined)}>
          {canHold && (
            <Choice
              icon={Clock}
              label="Queue After Reply"
              onPress={() => send(true)}
            />
          )}
          {!!choices.length && (
            <Choice
              icon={AtSign}
              label="Ask for a Reply"
              onPress={() => show("ask")}
            />
          )}
          <Choice
            icon={Camera}
            label="Camera"
            onPress={() => void pick("camera")}
          />
          <Choice
            icon={ImagePlus}
            label="Photos"
            onPress={() => void pick("photos")}
          />
          <Choice
            icon={Paperclip}
            label="Files"
            onPress={() => void pick("files")}
          />
          <Choice
            icon={FileText}
            label="Link a Doc"
            onPress={() => show("docs")}
          />
        </Sheet>
      )}
      {menu === "docs" && (
        <LinkDoc
          space={space}
          close={() => show(undefined)}
          pick={(doc) => {
            const where = Math.min(cursor.current, draft.text.length)
            link(doc, { start: where, end: where })
          }}
        />
      )}
      {previewFile && (
        <FilePreview
          name={previewFile.name}
          uri={previewFile.uri}
          close={() => viewFile(undefined)}
        />
      )}
      {photo && <Photo uri={photo} close={() => preview(undefined)} />}
    </View>
  )
}
