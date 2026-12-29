import { useEffect, useRef, useState, type ComponentRef } from "react"
import { BackHandler, Text, TextInput, View } from "react-native"
import { randomUUID } from "expo-crypto"
import X from "lucide-react-native/icons/x"
import type { DraftComment } from "../../../packages/types/src/thread-compose"
import { useKeepComment } from "./drafts"
import { useRoom } from "./KeyboardRoom"
import { QuoteSource } from "./RichMessage"
import {
  Action,
  layout as s,
  radius,
  TextField,
  useColors,
  useGrown,
  useKeyboard,
  useLarge,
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
  const large = useLarge()
  const room = useRoom()
  const grown = useGrown(140)
  const most = large && room ? Math.max(100, room - 250) : 140
  const keep = useKeepComment(path)
  // With its words already chosen, what's left is to write.
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  useKeyboard(field, true)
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
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={2}
            style={[s.detail, { color: c.reading }]}
          >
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
      <View style={large ? { alignItems: "flex-end" } : s.row}>
        <TextField
          ref={field}
          multiline
          selectionColor={c.focus}
          value={text}
          onChangeText={set}
          placeholder="Add a comment…"
          placeholderTextColor={c.muted}
          accessibilityLabel="Comment"
          style={[
            large ? { alignSelf: "stretch" } : s.fill,
            s.body,
            {
              color: c.ink,
              paddingHorizontal: 8,
              minHeight: 44,
              maxHeight: Math.min(grown, most),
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
