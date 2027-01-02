import { useEffect, useState } from "react"
import { BackHandler, Image, Pressable, Text, View } from "react-native"
import { PageScroll } from "./PageScroll"
import { Alert } from "./alert"
import { useIsFocused } from "@react-navigation/native"
import ImagePlus from "lucide-react-native/icons/image-plus"
import StickyNote from "lucide-react-native/icons/sticky-note"
import Trash2 from "lucide-react-native/icons/trash-2"
import X from "lucide-react-native/icons/x"
import { launchImageLibraryAsync } from "expo-image-picker"
import { Pinned } from "./edges"
import type { Note } from "./model.ts"
import { photoUri, removeNote, saveNote, updateNote } from "./device"
import {
  Action,
  Bar,
  layout as s,
  TextField,
  Photo,
  radius,
  RowLink,
  useColors,
} from "./ui"

export function NoteLink({ item, open }: { item: Note; open: () => void }) {
  const [title, ...body] = item.body.split("\n")
  return (
    <RowLink
      title={title || "Photo"}
      detail={body.join(" ").trim()}
      at={item.at}
      icon={StickyNote}
      leading={
        item.photo ? (
          <Image
            source={{ uri: photoUri(item.id) }}
            style={{ width: 36, height: 36, borderRadius: radius.tile }}
          />
        ) : undefined
      }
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
      { text: "Keep Writing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: close },
    ])
  }
  const focused = useIsFocused()
  useEffect(() => {
    if (!focused) return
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
      <Bar
        title={item ? "Private Note" : "New Note"}
        back={cancel}
        acts={[
          item && !dirty
            ? {
                label: "Delete Note",
                icon: Trash2,
                symbol: "trash",
                onPress: remove,
              }
            : {
                label: busy ? "Saving…" : "Save",
                main: true,
                disabled: !dirty || busy || (!text.trim() && !photo),
                onPress: () => void save(),
              },
        ]}
      />
      <Pinned
        foot={
          (!!problem || (!!useInThread && !dirty) || (!item && !photo)) && (
            <>
              {!!problem && (
                <Text
                  accessibilityRole="alert"
                  style={[
                    s.inset,
                    s.body,
                    { color: c.warning, paddingVertical: 8 },
                  ]}
                >
                  {problem}
                </Text>
              )}
              {!!useInThread && !dirty && (
                <View style={[s.inset, { paddingVertical: 12 }]}>
                  <Action
                    label="Use in a Thread"
                    onPress={useInThread}
                    primary
                  />
                </View>
              )}
              {!item && !photo && (
                <View style={{ paddingHorizontal: 6, paddingVertical: 4 }}>
                  <Action
                    label="Add Photo"
                    icon={ImagePlus}
                    onPress={pick}
                    disabled={busy}
                  />
                </View>
              )}
            </>
          )
        }
      >
        <PageScroll
          contentContainerStyle={[
            s.inset,
            { flexGrow: 1, gap: 16, paddingTop: 10 },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={[s.small, { color: c.muted }]}>On this phone</Text>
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
                    backgroundColor: c.press,
                    height: 230,
                    borderRadius: radius.control,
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
                    borderRadius: radius.sheet,
                    backgroundColor: c.paper,
                  }}
                >
                  <Action
                    icon={X}
                    compact
                    label="Remove Photo"
                    onPress={() => {
                      setPhoto(undefined)
                      setProblem("")
                    }}
                  />
                </View>
              )}
            </View>
          )}
          <TextField
            multiline
            selectionColor={c.focus}
            autoFocus={!item}
            editable={!busy}
            value={text}
            onChangeText={setText}
            textAlignVertical="top"
            style={[
              s.label,
              { lineHeight: 25, color: c.ink, minHeight: 164, flexGrow: 1 },
            ]}
            accessibilityLabel="Private note"
            placeholder="What’s on your mind?"
            placeholderTextColor={c.muted}
          />
        </PageScroll>
      </Pinned>
    </View>
  )
}
