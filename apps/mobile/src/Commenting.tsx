import { useEffect, useRef, useState, type ComponentRef } from "react"
import {
  BackHandler,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native"
import { randomUUID } from "expo-crypto"
import X from "lucide-react-native/icons/x"
import type { DraftComment } from "../../../packages/types/src/thread-compose"
import { useKeepComment } from "./drafts"
import { QuoteSource } from "./RichMessage"
import { inPlace } from "./SelectWords"
import {
  Action,
  FullScreen,
  layout as s,
  radius,
  Top,
  useColors,
  useKeyboard,
} from "./ui"

/** A comment being written, and what it is about. */
export type Commenting = Pick<
  DraftComment,
  "messageId" | "author" | "quote"
> & {
  /** One that already waits in the message box. */
  key?: string
  text?: string
}

/**
 * Stands where the message box does. What it says goes into the draft of the
 * next message, however someone leaves: only its own X lets it go.
 */
export function CommentBox({
  about,
  path,
  close,
}: {
  about: Commenting
  /** The thread whose next message it goes with. */
  path: string
  close: () => void
}) {
  const [text, set] = useState(about.text ?? "")
  const c = useColors()
  const keep = useKeepComment(path)
  // With its words already chosen, what's left is to write.
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  useKeyboard(field, inPlace || !!about.key)
  const leaving = useRef<(() => void) | undefined>(undefined)
  leaving.current = () => {
    if (text.trim() && about.quote)
      keep({
        key: about.key ?? randomUUID(),
        messageId: about.messageId,
        author: about.author,
        quote: about.quote,
        text: text.trim(),
      })
  }
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      close()
      return true
    })
    return () => {
      back.remove()
      leaving.current?.()
    }
  }, [])
  return (
    <View
      style={{
        marginHorizontal: 12,
        marginBottom: 10,
        borderRadius: radius.sheet,
        padding: 10,
        backgroundColor: c.raised,
        borderColor: c.edge,
        borderWidth: 1,
      }}
    >
      <View style={s.row}>
        <View
          style={[
            s.fill,
            { paddingLeft: 10, borderLeftWidth: 2, borderColor: c.focus },
          ]}
        >
          <QuoteSource name={about.author} />
          <Text numberOfLines={2} style={[s.detail, { color: c.reading }]}>
            {about.quote}
          </Text>
        </View>
        <Action
          compact
          icon={X}
          label="Cancel Comment"
          onPress={() => {
            leaving.current = undefined
            close()
          }}
        />
      </View>
      <View style={s.row}>
        <TextInput
          ref={field}
          multiline
          selectionColor={c.focus}
          value={text}
          onChangeText={set}
          placeholder="Add a comment…"
          placeholderTextColor={c.muted}
          accessibilityLabel="Comment"
          style={[
            s.fill,
            s.body,
            {
              color: c.ink,
              paddingHorizontal: 8,
              minHeight: 44,
              maxHeight: 140,
            },
          ]}
        />
        <Action
          label={about.key ? "Save" : "Add"}
          disabled={!text.trim() || !about.quote}
          onPress={close}
        />
      </View>
    </View>
  )
}

export function SelectText({
  text,
  close,
}: {
  text: string
  close: () => void
}) {
  const c = useColors()
  return (
    <FullScreen close={close}>
      <Top title="Select Text" back={close} />
      <ScrollView contentContainerStyle={{ padding: 18 }}>
        {Platform.OS === "ios" ? (
          // An iPhone copies all of a Text or none. A field gives part of it.
          <TextInput
            multiline
            editable={false}
            scrollEnabled={false}
            value={text}
            selectionColor={c.focus}
            style={[
              s.label,
              { lineHeight: 25, color: c.reading, padding: 0, paddingTop: 0 },
            ]}
          />
        ) : (
          <Text
            selectable
            selectionColor={c.focus + "55"}
            style={[s.label, { lineHeight: 25, color: c.reading }]}
          >
            {text}
          </Text>
        )}
      </ScrollView>
    </FullScreen>
  )
}
