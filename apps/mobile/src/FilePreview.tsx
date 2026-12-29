import {
  parseDelimitedText,
  delimiterForFilename,
} from "../../../packages/types/src/delimited-text"
import { MessageTable } from "./MessageTable"
import { useEffect, useState, type ReactNode } from "react"
import {
  ActivityIndicator,
  FlatList,
  Image,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
} from "react-native"
import { Alert } from "./alert"
import { File } from "expo-file-system"
import { shareAsync } from "expo-sharing"
import { useQueryClient } from "@tanstack/react-query"
import FileText from "lucide-react-native/icons/file-text"
import Download from "lucide-react-native/icons/download"
import Share from "lucide-react-native/icons/share"
import FolderPlus from "lucide-react-native/icons/folder-plus"
import {
  radius,
  Action,
  Empty,
  FullScreen,
  isPhoto,
  Photo,
  PhotoView,
  Top,
  layout as s,
  useColors,
  useTap,
} from "./ui"
import { notice } from "./Notice"
import { Failure } from "./states"
import { SpaceChoices } from "./SpaceChoices"
import { lengthOf, wordOf } from "./letters"
import { refreshWork, useSession, useSpaces } from "./session"
import { device, request } from "./device"
import { font } from "./theme"

const maxPreview = 128 * 1024
function TextFile({ name, uri }: { name: string; uri: string }) {
  const c = useColors()
  const [text, set] = useState<string | null>()
  useEffect(() => {
    try {
      // Only the part that's shown is read, however long the file is.
      const file = new File(uri).open()
      try {
        const bytes = file.readBytesSync(maxPreview + 1)
        const value = new TextDecoder().decode(bytes.subarray(0, maxPreview))
        set(
          value + (bytes.length > maxPreview ? "\n\n… Preview truncated" : "")
        )
      } finally {
        file.close()
      }
    } catch {
      set(null)
    }
  }, [uri])
  if (text === undefined) return <ActivityIndicator />
  if (text === null)
    return <Empty title="Couldn’t read this file" icon={FileText} />
  if (/\.(csv|tsv)$/i.test(name) && text) {
    const { header, rows, rowCount } = parseDelimitedText(
      text,
      delimiterForFilename(name),
      { maxRows: 100 }
    )
    const data = [header, ...rows],
      count = Math.max(...data.map((row) => row.length))
    // Limit mounted native cells even for a file of only separators.
    const columns = Math.min(20, count),
      visible = data.slice(0, Math.floor(480 / Math.max(1, columns)))
    const widths = Array.from({ length: columns }, (_, i) => ({
      line: Math.max(3, ...visible.map((r) => lengthOf(r[i] ?? ""))),
      word: Math.max(1, ...visible.map((r) => wordOf(r[i] ?? ""))),
    }))
    return (
      <ScrollView
        style={s.fill}
        contentContainerStyle={{ padding: 16, gap: 14 }}
      >
        <MessageTable
          widths={widths}
          rows={visible.map((row, index) =>
            widths.map((_, i) => (
              <Text
                selectable
                key={i}
                style={[
                  s.detail,
                  !index && { fontFamily: font.strong },
                  { color: c.reading },
                ]}
              >
                {row[i]}
              </Text>
            ))
          )}
        />
        {(columns < count || visible.length <= rowCount) && (
          <Text style={[s.detail, { color: c.muted }]}>
            Showing the first {visible.length - 1} rows and {columns} columns
          </Text>
        )}
      </ScrollView>
    )
  }
  return (
    <ScrollView style={s.fill} contentContainerStyle={{ padding: 18 }}>
      <Text selectable style={[s.body, { color: c.reading }]}>
        {text || "Empty file"}
      </Text>
    </ScrollView>
  )
}

function PdfPage({
  uri,
  index,
  shape,
  width,
  open,
}: {
  uri: string
  index: number
  shape: number
  width: number
  open: (page: string) => void
}) {
  const c = useColors()
  const [page, set] = useState<string>()
  const tap = useTap({ onPress: () => page && open(page) })
  useEffect(() => {
    let current = true
    // Sharp enough to read when it is opened and zoomed.
    const pixels = Math.min(2400, Math.round(PixelRatio.get() * width * 2))
    void device.pdfPage(uri, index, pixels).then(
      (drawn) => current && set(drawn),
      () => {}
    )
    return () => {
      current = false
    }
  }, [uri, index, width])
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={`Page ${index + 1}`}
      disabled={!page}
      {...tap}
      style={{
        width,
        height: width / shape,
        borderRadius: radius.small,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: c.line,
        backgroundColor: "#fff",
        overflow: "hidden",
      }}
    >
      {page && <Image source={{ uri: page }} style={s.fill} />}
    </Pressable>
  )
}
function PdfFile({ uri, fallback }: { uri: string; fallback: ReactNode }) {
  const width = Math.min(useWindowDimensions().width - 24, 800)
  const [pages, set] = useState<number[] | null>()
  const [zoomed, zoom] = useState<string>()
  useEffect(() => {
    let current = true
    device.pdfPages(uri).then(
      (found) => current && set(found.length ? found : null),
      // One with a password, for example. Another app may ask for it.
      () => current && set(null)
    )
    return () => {
      current = false
    }
  }, [uri])
  if (pages === undefined) return <ActivityIndicator style={s.fill} />
  if (pages === null) return fallback
  return (
    <>
      <FlatList
        data={pages}
        keyExtractor={(_, index) => String(index)}
        contentContainerStyle={{
          padding: 12,
          paddingBottom: 40,
          gap: 12,
          alignItems: "center",
        }}
        initialNumToRender={2}
        windowSize={5}
        renderItem={({ item, index }) => (
          <PdfPage
            uri={uri}
            index={index}
            shape={item}
            width={width}
            open={zoom}
          />
        )}
      />
      {zoomed && <Photo uri={zoomed} close={() => zoom(undefined)} />}
    </>
  )
}

function SaveToSpace({ path, done }: { path: string; done: () => void }) {
  const { origin, workspace } = useSession()
  const cache = useQueryClient(),
    spaces = useSpaces()
  const [saving, set] = useState(false)
  async function save(spaceId: string, space: string) {
    if (saving) return
    set(true)
    try {
      await request(
        origin,
        path + "/save",
        "POST",
        { spaceId },
        workspace.contentEpoch
      )
      refreshWork(cache, spaceId)
      done()
      notice(`Saved to ${space}`)
    } catch {
      Alert.alert("Couldn’t save the file")
    } finally {
      set(false)
    }
  }
  if (saving || spaces.isPending) return <ActivityIndicator />
  if (spaces.isError)
    return <Action label="Try Again" onPress={() => void spaces.refetch()} />
  return (
    <ScrollView>
      {spaces.rows.some((row) => !row.readOnly) ? (
        <SpaceChoices
          editable
          pick={(row) => void save(row.spaceId!, row.title)}
        />
      ) : (
        <Empty title="No Spaces available" icon={FolderPlus} />
      )}
    </ScrollView>
  )
}
/** Copies a file to where the phone keeps downloads. */
async function keepCopy(uri: string, name: string) {
  try {
    await device.saveFile(uri, name)
    notice("Saved to Downloads")
  } catch {
    Alert.alert("Couldn’t download this file")
  }
}
// An iPhone's own share sheet has this in it, and so do older Androids'.
const downloads = Platform.OS === "android" && Number(Platform.Version) >= 29

export function FilePreview({
  name,
  uri,
  path,
  loading,
  retry,
  close,
}: {
  name: string
  uri?: string
  /** Where the server has it, for saving it to a Space. */
  path?: string
  loading?: boolean
  retry?: () => void
  close: () => void
}) {
  const [choose, setChoose] = useState(false)
  const [sharing, setSharing] = useState(false)
  const c = useColors()
  async function share(from: GestureResponderEvent) {
    const { pageX: x, pageY: y } = from.nativeEvent
    setSharing(true)
    try {
      // An iPad points at what was pressed.
      if (uri) await shareAsync(uri, { anchor: { x, y, width: 1, height: 1 } })
    } catch {
      Alert.alert("Couldn’t share this file")
    } finally {
      setSharing(false)
    }
  }
  async function open(from: GestureResponderEvent) {
    if (!uri) return
    if (Platform.OS !== "android") return share(from)
    try {
      await device.openFile(uri)
    } catch {
      Alert.alert("No app on this phone opens this file")
    }
  }
  const actions = (tone?: string) => (
    <View style={s.row}>
      {uri && downloads && (
        <Action
          compact
          icon={Download}
          tone={tone}
          label="Download"
          onPress={() => void keepCopy(uri, name)}
        />
      )}
      {path && (
        <Action
          compact
          icon={FolderPlus}
          tone={tone}
          label="Save to Space"
          onPress={() => setChoose(true)}
        />
      )}
      {uri && (
        <Action
          compact
          icon={Share}
          tone={tone}
          label="Share"
          onPress={(event) => void share(event)}
        />
      )}
    </View>
  )
  const other = (
    <View style={s.center}>
      <FileText size={28} strokeWidth={1.6} color={c.muted} />
      <Text style={[s.title, { color: c.ink }]}>{name}</Text>
      {uri && (
        <Action primary label="Open" onPress={(event) => void open(event)} />
      )}
    </View>
  )
  const page = () =>
    loading ? (
      <ActivityIndicator style={s.fill} />
    ) : retry ? (
      <Failure title="Couldn’t open this file" retry={retry} />
    ) : uri &&
      /\.(txt|csv|tsv|md|json|log|xml|yaml|yml|toml|js|ts|py|css|html)$/i.test(
        name
      ) ? (
      <TextFile name={name} uri={uri} />
    ) : uri && /\.pdf$/i.test(name) ? (
      <PdfFile uri={uri} fallback={other} />
    ) : (
      other
    )
  const back = () => setChoose(false)
  const saving = choose && path
  const photo = isPhoto(name) && !retry && !saving
  // One screen throughout. An iPhone can't close one and open the next at once.
  return (
    <FullScreen dark={photo} close={saving ? back : close}>
      {saving ? (
        <>
          <Top title="Save to Space" sub={name} back={back} />
          <SaveToSpace path={path} done={back} />
        </>
      ) : photo ? (
        <PhotoView uri={uri} close={close} actions={actions("#fff")} />
      ) : (
        <>
          <Top title={name} back={close} right={actions()} />
          {/* On an iPad, the tap that puts Share away also lands here. */}
          <View style={s.fill} pointerEvents={sharing ? "none" : "auto"}>
            {page()}
          </View>
        </>
      )}
    </FullScreen>
  )
}
