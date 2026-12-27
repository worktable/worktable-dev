import { useEffect, useRef, useState } from "react"
import {
  ActivityIndicator,
  Image,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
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
import ArrowUp from "lucide-react-native/icons/arrow-up"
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
import type { DraftComment } from "../../../packages/types/src/thread-compose"
import type { Note } from "./model"
import {
  Action,
  Avatar,
  Choice,
  Sheet,
  SheetField,
  useKeyboard,
  Photo,
  RowLink,
  layout as s,
  useColors,
} from "./ui"
import { font } from "./theme"
import { request } from "./device"
import { base, usePeople, useSession, type Participant } from "./session"
import {
  answering,
  empty,
  mentionAt,
  type Attachment,
  type Draft,
} from "./message"
import { hasContent, useDraft } from "./drafts"
import { dropFiles, keepFile, useOutgoing, useSending } from "./sending"
import { Queued } from "./Queued"
import { FilePreview } from "./FilePreview"
import { useSearch, type Hit } from "./search"

type Intent =
  | { reply: NonNullable<Draft["reply"]>; answer?: string }
  | { comment: DraftComment }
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
  seed?: Note
  intent?: Intent
  clearIntent?: () => void
  sent: (key: string) => void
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
  seed,
  intent,
  clearIntent,
  sent,
}: Props) {
  const c = useColors(),
    { origin, workspace } = useSession(),
    root = base(space),
    thread = read?.thread
  const { outbox } = useSending()
  const outgoing = useOutgoing(thread?.id ?? "-")
  const people = usePeople(space)
  const { draft, loading, busy, error, store } = useDraft(path, seed)
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const [menu, show] = useState<"tools" | "docs" | "ask" | "schedule">()
  const [previewFile, viewFile] = useState<Attachment>()
  const [photo, preview] = useState<string>()
  const [tall, expand] = useState(false)
  const [docQuery, search] = useState("")
  const docs = useSearch(docQuery, { docs: true })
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
    else if ("comment" in intent)
      store.change({ comments: [...current.comments, intent.comment] })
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
  const mention = choices.length ? mentionAt(draft.text) : undefined
  const matches =
    mention && !(draft.mention && draft.text.endsWith("@" + draft.mention))
      ? choices
          .filter((i) =>
            i.name.toLowerCase().includes(mention.query.toLowerCase())
          )
          .slice(0, 4)
      : []
  const ready = hasContent(draft) && !loading && !busy && !waiting
  const expanded =
    tall ||
    !!draft.reply ||
    !!draft.ask ||
    !!draft.comments.length ||
    !!draft.files.length ||
    !!draft.docs.length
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
    if (draft.text.length > 100000)
      return store.set({ error: "Shorten your message before sending." })
    if (draft.ask && !asked)
      return store.set({ error: "Choose who should reply again." })
    const key = randomUUID()
    void impactAsync(ImpactFeedbackStyle.Light).catch(() => {})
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
  async function reference(hit: Hit) {
    if (!hit.path || !hit.spaceId) return
    show(undefined)
    search("")
    store.set({ busy: true })
    try {
      const result = await request<{ documentId: string }>(
        origin,
        "spaces/" +
          encodeURIComponent(hit.spaceId) +
          "/documents/reference?path=" +
          encodeURIComponent(hit.path),
        "POST",
        {},
        workspace.contentEpoch
      )
      store.change({
        docs: [
          ...draft.docs,
          {
            title: hit.title,
            path: hit.path,
            spaceId: hit.spaceId,
            documentId: result.documentId,
          },
        ],
      })
    } catch {
      store.set({ error: "Couldn’t link this Doc. Try again." })
    } finally {
      store.set({ busy: false })
    }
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
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Send"
      disabled={!ready}
      accessibilityState={{ disabled: !ready }}
      onLongPress={
        canHold
          ? () => {
              Keyboard.dismiss()
              show("schedule")
            }
          : undefined
      }
      onPress={() => send()}
      style={({ pressed }) => [s.button, { opacity: pressed ? 0.65 : 1 }]}
    >
      <View
        style={{
          width: 38,
          height: 38,
          borderRadius: 19,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: c.key,
          opacity: ready ? 1 : 0.5,
        }}
      >
        {busy ? (
          <ActivityIndicator color={c.contrast} />
        ) : (
          <ArrowUp size={21} color={c.contrast} />
        )}
      </View>
    </Pressable>
  )
  return (
    <View style={{ paddingHorizontal: 12, paddingBottom: 9, paddingTop: 6 }}>
      <Queued
        jobs={outgoing}
        path={path}
        edited={() => requestAnimationFrame(() => input.current?.focus())}
      />
      {matches.map((entry) => {
        const person = people.data?.participants.find(
          (p) => p.id === entry.memberId
        )
        return (
          <RowLink
            key={entry.id}
            title={entry.name}
            trailing={false}
            leading={
              <Avatar
                size={32}
                name={entry.name}
                id={entry.memberId}
                platform={person?.platform}
                icon={person?.icon}
              />
            }
            onPress={() =>
              store.change({
                ask: entry.id,
                mention: entry.name,
                text:
                  draft.text.slice(0, mention!.start) + "@" + entry.name + " ",
              })
            }
          />
        )
      })}
      {!!error && (
        <Text
          accessibilityRole="alert"
          style={[s.caption, { padding: 8, color: c.warning }]}
        >
          {error}
        </Text>
      )}
      <View
        style={{
          borderRadius: expanded ? 23 : 26,
          borderColor: c.edge,
          borderWidth: 1,
          backgroundColor: c.raised,
          padding: 3,
        }}
      >
        {expanded && (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={{ maxHeight: 142 }}
          >
            {draft.ask && (
              <View style={[s.row, { paddingLeft: 12 }]}>
                <AtSign size={17} color={c.focus} />
                <Text style={[s.fill, s.detail, { color: c.focus }]}>
                  {asked
                    ? "Ask " + asked.name + " to reply"
                    : "Recipient unavailable"}
                </Text>
                <Action
                  compact
                  label="Clear recipient"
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
                  style={[s.caption, s.fill, { color: c.muted }]}
                >
                  {draft.reply.name} · {draft.reply.body}
                </Text>
                <Action
                  icon={X}
                  label="Cancel reply"
                  compact
                  onPress={() => store.change({ reply: undefined })}
                />
              </View>
            )}
            {draft.comments.map((comment) => (
              <View key={comment.key} style={[s.row, { paddingLeft: 13 }]}>
                <View style={s.fill}>
                  <Text
                    numberOfLines={1}
                    style={[s.caption, { color: c.focus }]}
                  >
                    {comment.author} · {comment.quote}
                  </Text>
                  <Text style={[s.caption, { color: c.ink }]} numberOfLines={1}>
                    {comment.text}
                  </Text>
                </View>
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
            {draft.docs.map((d, i) => (
              <View key={i} style={[s.row, { paddingLeft: 13 }]}>
                <FileText size={16} color={c.focus} />
                <Text
                  numberOfLines={1}
                  style={[s.fill, s.detail, { color: c.focus }]}
                >
                  {d.title}
                </Text>
                <Action
                  compact
                  icon={X}
                  label="Remove Doc"
                  onPress={() =>
                    store.change({ docs: draft.docs.filter((v) => v !== d) })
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
                      style={{ width: 54, height: 54, borderRadius: 10 }}
                    />
                  </Pressable>
                )}
                {f.image ? (
                  <Text
                    onPress={() => preview(f.uri)}
                    style={[s.fill, s.detail, { color: c.muted }]}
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
            fontFamily: font.book,
            letterSpacing: 0.28,
            includeFontPadding: false,
            fontSize: 16,
            lineHeight: 23,
          }}
          pointerEvents="none"
        >
          {draft.text || " "}
        </Text>
        <View style={[s.row, { gap: 0 }]}>
          {!expanded && add}
          <TextInput
            selectionColor={c.focus}
            ref={input}
            multiline
            accessibilityLabel="Message"
            value={draft.text}
            editable={!loading}
            placeholder={
              agent || recipient || startedWith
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
              s.fill,
              {
                color: c.ink,
                fontFamily: font.book,
                letterSpacing: 0.28,
                includeFontPadding: false,
                fontSize: 16,
                lineHeight: 23,
                paddingHorizontal: expanded ? 12 : 2,
                paddingVertical: 9,
                minHeight: 44,
                maxHeight: 140,
              },
            ]}
            onChangeText={(text) => {
              store.change({
                text,
                // Taking the name out of the message takes back the request.
                ...(draft.mention &&
                !threadBodyMentionsIdentity(text, draft.mention)
                  ? { ask: undefined, mention: undefined }
                  : {}),
              })
              if (!text) expand(false)
            }}
          />
          {!expanded && submit}
        </View>
        {expanded && (
          <View style={[s.row, { justifyContent: "space-between" }]}>
            {add}
            {submit}
          </View>
        )}
      </View>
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
              trailing={false}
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
        <Sheet title="Link a Doc" close={() => show(undefined)}>
          <SheetField
            value={docQuery}
            onChangeText={search}
            placeholder="Search Docs"
            style={{ marginHorizontal: 18 }}
          />
          {!!docQuery.trim() &&
            (docs.waiting ? (
              <ActivityIndicator />
            ) : docs.data?.results.length ? (
              docs.data.results.map((r, i) => (
                <RowLink
                  key={i}
                  title={r.title}
                  detail={r.path}
                  onPress={() => reference(r)}
                />
              ))
            ) : (
              <Action
                label={
                  docs.data?.indexing || docs.isError
                    ? "Search Again"
                    : "No Results"
                }
                onPress={docs.refetch}
              />
            ))}
        </Sheet>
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
