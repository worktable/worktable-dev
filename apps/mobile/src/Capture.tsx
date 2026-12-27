import { useEffect, useState } from "react"
import {
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native"
import { Alert } from "./alert"
import ImagePlus from "lucide-react-native/icons/image-plus"
import StickyNote from "lucide-react-native/icons/sticky-note"
import Trash2 from "lucide-react-native/icons/trash-2"
import X from "lucide-react-native/icons/x"
import { launchImageLibraryAsync } from "expo-image-picker"
import type { Note } from "./model.ts"
import { photoUri, removeNote, saveNote, updateNote } from "./device"
import { font } from "./theme"
import { Photo, Action, Top, layout as s, RowLink, useColors } from "./ui"

export function NoteLink({ item, open }: { item: Note; open: () => void }) {
  const [title, ...body] = item.body.split("\n")
  return (
    <RowLink
      title={title || "Photo"}
      detail={body.join(" ").trim()}
      at={item.at}
      icon={StickyNote}
      photo={item.photo ? photoUri(item.id) : undefined}
      onPress={open}
    />
  )
}

export function Capture({
  item,
  close,
  finish,
  useInThread,
}: {
  item: Note | null
  close: () => void
  finish: () => void
  useInThread?: () => void
}) {
  const c = useColors()
  const [preview, show] = useState(false)
  const [text, setText] = useState(item?.body || "")
  const [photo, setPhoto] = useState(
    item?.photo ? photoUri(item.id) : undefined
  )
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState("")
  const dirty = item ? text.trim() !== item.body : !!(text.trim() || photo)
  function cancel() {
    if (busy) return
    if (!dirty) return close()
    Alert.alert("Discard this note?", undefined, [
      { text: "Keep writing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: close },
    ])
  }
  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      cancel()
      return true
    })
    return () => listener.remove()
  })
  function remove() {
    if (!item) return
    Alert.alert("Delete note?", "This removes the only copy in Worktable.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          try {
            removeNote(item.id)
            finish()
          } catch {
            setProblem("Couldn’t delete this note. Try again.")
          }
        },
      },
    ])
  }
  async function pick() {
    try {
      setProblem("")
      const result = await launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 1,
      })
      if (!result.canceled && result.assets[0]) setPhoto(result.assets[0].uri)
    } catch {
      setProblem("Couldn’t open the photo library. Try again.")
    }
  }
  async function save() {
    if (!dirty || busy) return
    setBusy(true)
    try {
      if (item) await updateNote(item, text)
      else await saveNote(text, photo)
      finish()
    } catch (error) {
      setBusy(false)
      setProblem(
        error instanceof Error && error.message === "photo"
          ? "Choose a photo up to 32 MB."
          : "Couldn’t save. Check free space and try again."
      )
    }
  }
  return (
    <View style={s.fill}>
      <Top
        title={item ? "Private note" : "New note"}
        sub="On this phone"
        back={cancel}
        right={
          item && !dirty ? (
            <Action
              icon={Trash2}
              compact
              label="Delete note"
              onPress={remove}
            />
          ) : (
            <Action
              label={busy ? "Saving…" : "Save"}
              disabled={!dirty || busy || (!text.trim() && !photo)}
              onPress={save}
            />
          )
        }
      />
      <ScrollView
        contentContainerStyle={[
          s.inset,
          { flexGrow: 1, gap: 16, paddingTop: 10 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {photo && (
          <View>
            <Pressable
              onPress={() => show(true)}
              accessibilityRole="button"
              accessibilityLabel="Preview photo"
            >
              <Image
                source={{ uri: photo }}
                accessibilityLabel="Attached photo"
                resizeMode="contain"
                style={{
                  backgroundColor: c.field,
                  height: 230,
                  borderRadius: 15,
                }}
                onError={() => setProblem("Couldn’t display this photo.")}
              />
            </Pressable>
            {preview && <Photo uri={photo} close={() => show(false)} />}
            {!item && (
              <View
                style={{
                  position: "absolute",
                  right: 8,
                  top: 8,
                  borderRadius: 24,
                  backgroundColor: c.paper,
                }}
              >
                <Action
                  icon={X}
                  compact
                  label="Remove photo"
                  onPress={() => {
                    setPhoto(undefined)
                    setProblem("")
                  }}
                />
              </View>
            )}
          </View>
        )}
        <TextInput
          multiline
          selectionColor={c.focus}
          autoFocus={!item}
          editable={!busy}
          value={text}
          onChangeText={setText}
          textAlignVertical="top"
          style={{
            fontFamily: font.book,
            fontSize: 17,
            letterSpacing: 0.3,
            lineHeight: 27,
            color: c.ink,
            minHeight: 164,
            flexGrow: 1,
          }}
          accessibilityLabel="Private note"
          placeholder="What’s on your mind?"
          placeholderTextColor={c.muted}
        />
      </ScrollView>
      {!!problem && (
        <Text
          accessibilityRole="alert"
          style={[s.inset, s.detail, { color: c.warning }]}
        >
          {problem}
        </Text>
      )}
      {!!useInThread && !dirty && (
        <View style={[s.inset, { paddingVertical: 12 }]}>
          <Action label="Use in a thread" onPress={useInThread} primary />
        </View>
      )}
      {!item && !photo && (
        <View style={s.bar}>
          <Action
            label="Add photo"
            icon={ImagePlus}
            onPress={pick}
            disabled={busy}
          />
        </View>
      )}
    </View>
  )
}
