import {
  parseDelimitedText,
  delimiterForFilename,
} from "../../../packages/types/src/delimited-text"
import { MessageTable } from "./MessageTable"
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react"
import {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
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
  PhotoZoom,
  ViewerTop,
  layout as s,
  useColors,
  useTap,
} from "./ui"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useTyping } from "./KeyboardRoom"
import { notice } from "./Notice"
import { Swipe, takesTouch } from "./Swipe"
import { Failure } from "./states"
import { SpaceChoices } from "./SpaceChoices"
import { lengthOf, wordOf } from "./letters"
import { refreshWork, useSession, useSpaces } from "./session"
import { device, request } from "./device"
import { font } from "./theme"

const Opening = () => (
  <View {...takesTouch} style={s.fill}>
    <ActivityIndicator style={s.fill} />
  </View>
)

const maxPreview = 128 * 1024
function TextFile({ name, uri }: { name: string; uri: string }) {
  const c = useColors()
  const covered = useContext(Covered)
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
  if (text === undefined) return <Opening />
  if (text === null)
    return (
      <View {...takesTouch} style={s.fill}>
        <Empty title="Couldn’t read this file" icon={FileText} />
      </View>
    )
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
        contentContainerStyle={{ flexGrow: 1, paddingBottom: covered }}
      >
        <View {...takesTouch} style={{ flexGrow: 1, padding: 16, gap: 14 }}>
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
        </View>
      </ScrollView>
    )
  }
  return (
    <ScrollView
      style={s.fill}
      contentContainerStyle={{ flexGrow: 1, paddingBottom: covered }}
    >
      <View {...takesTouch} style={{ flexGrow: 1, padding: 18 }}>
        <Text selectable style={[s.body, { color: c.reading }]}>
          {text || "Empty file"}
        </Text>
      </View>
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
  const covered = useContext(Covered)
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
  if (pages === undefined) return <Opening />
  if (pages === null) return fallback
  return (
    <>
      <FlatList
        data={pages}
        keyExtractor={(_, index) => String(index)}
        contentContainerStyle={{
          flexGrow: 1,
          padding: 12,
          paddingBottom: 12 + covered,
          gap: 12,
          alignItems: "center",
        }}
        ListFooterComponent={<View {...takesTouch} style={s.fill} />}
        ListFooterComponentStyle={{
          flexGrow: 1,
          minHeight: 16,
          alignSelf: "stretch",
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

/** Under an open file, by the thumb: the answer to what it was sent with. */
export const ViewerFoot = createContext<
  ((key: string, close: () => void) => ReactNode) | undefined
>(undefined)
export function ViewerBar({ children }: { children: ReactNode }) {
  const c = useColors()
  const { bottom } = useSafeAreaInsets()
  return (
    <View
      style={{
        gap: 8,
        paddingHorizontal: 12,
        paddingTop: 10,
        // Down to the edge of the phone, as the file above it is.
        marginBottom: -bottom,
        paddingBottom: bottom + 9,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderColor: c.line,
        backgroundColor: c.paper,
      }}
    >
      {children}
    </View>
  )
}

/** What the phone covers at the end of a file, which goes down to its edge. */
const Covered = createContext(0)
function Whole({ on, children }: { on: boolean; children: ReactNode }) {
  const insets = useSafeAreaInsets()
  const bottom = on ? insets.bottom : 0
  return (
    <Covered value={bottom}>
      <View style={[s.fill, { marginBottom: -bottom }]}>{children}</View>
    </Covered>
  )
}

type Preview = {
  name: string
  uri?: string
  /** Where the server has it, for saving it to a Space. */
  path?: string
  loading?: boolean
  retry?: () => void
}
export type Previewed = Preview & { key: string }

/** One file, whole. */
export function FilePreview({
  close,
  ...file
}: Preview & { close: () => void }) {
  return (
    <FilePreviews
      files={[{ ...file, key: file.name }]}
      at={0}
      go={() => {}}
      close={close}
    />
  )
}

/** Files that belong together: a swipe goes from one to the next. */
export function FilePreviews({
  files,
  at,
  go,
  close,
}: {
  files: Previewed[]
  at: number
  go: (at: number) => void
  close: () => void
}) {
  const { name, uri, path, retry, key } = files[at]!
  const several = files.length > 1
  const foot = useContext(ViewerFoot)?.(key, close)
  const [choose, setChoose] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [zoomed, zoom] = useState(false)
  const typing = useTyping()
  const c = useColors()
  async function share(from: GestureResponderEvent, uri: string) {
    const { pageX: x, pageY: y } = from.nativeEvent
    setSharing(true)
    try {
      // An iPad points at what was pressed.
      await shareAsync(uri, { anchor: { x, y, width: 1, height: 1 } })
    } catch {
      Alert.alert("Couldn’t share this file")
    } finally {
      setSharing(false)
    }
  }
  async function open(from: GestureResponderEvent, uri: string) {
    if (Platform.OS !== "android") return share(from, uri)
    try {
      await device.openFile(uri)
    } catch {
      Alert.alert("No app on this phone opens this file")
    }
  }
  const actions = (tone?: string) => (
    <View style={[s.row, { gap: 0 }]}>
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
          onPress={(event) => void share(event, uri)}
        />
      )}
    </View>
  )
  const page = ({ name, uri, loading, retry }: Preview) => {
    if (isPhoto(name) && !retry)
      return (
        <View style={[s.fill, { backgroundColor: "#000" }]}>
          <PhotoZoom uri={uri} close={close} zoomed={zoom} />
        </View>
      )
    const other = (
      <View {...takesTouch} style={[s.fill, s.center]}>
        <FileText size={28} strokeWidth={1.6} color={c.muted} />
        <Text style={[s.title, { color: c.ink, textAlign: "center" }]}>
          {name}
        </Text>
        {uri && (
          <Action
            // What answers the question is the one thing to press.
            primary={!foot}
            outline={!!foot}
            label="Open"
            onPress={(event) => void open(event, uri)}
          />
        )}
      </View>
    )
    return (
      // On an iPad, the tap that puts Share away also lands here.
      <View
        style={[s.fill, { backgroundColor: c.paper }]}
        pointerEvents={sharing ? "none" : "auto"}
      >
        {loading ? (
          <Opening />
        ) : retry ? (
          <View {...takesTouch} style={s.fill}>
            <Failure title="Couldn’t open this file" retry={retry} />
          </View>
        ) : uri &&
          /\.(txt|csv|tsv|md|json|log|xml|yaml|yml|toml|js|ts|py|css|html)$/i.test(
            name
          ) ? (
          <TextFile name={name} uri={uri} />
        ) : uri && /\.pdf$/i.test(name) ? (
          <PdfFile uri={uri} fallback={other} />
        ) : (
          other
        )}
      </View>
    )
  }
  const back = () => setChoose(false)
  const saving = choose && path
  const photo = isPhoto(name) && !retry && !saving
  // One screen throughout. An iPhone can't close one and open the next at once.
  return (
    <FullScreen dark={photo} close={saving ? back : close}>
      {saving ? (
        <>
          <ViewerTop inner title="Save to Space" close={back} />
          <Text
            style={[s.inset, s.detail, { color: c.muted, paddingVertical: 8 }]}
            numberOfLines={2}
          >
            {name}
          </Text>
          <SaveToSpace path={path} done={back} />
        </>
      ) : (
        <KeyboardAvoidingView behavior="padding" style={s.fill}>
          <ViewerTop
            title={several || !photo ? name : undefined}
            sub={several ? `${at + 1} of ${files.length}` : undefined}
            dark={photo}
            close={close}
            right={(uri || path) && actions(photo ? "#fff" : undefined)}
          />
          <Whole on={!foot}>
            {several ? (
              <Swipe
                at={key}
                previous={files[at - 1]?.key}
                next={files[at + 1]?.key}
                go={(key) => go(files.findIndex((file) => file.key === key))}
                locked={zoomed || typing}
                gap={16}
                page={(key) => {
                  const file = files.find((file) => file.key === key)
                  return file && page(file)
                }}
              />
            ) : (
              page(files[at]!)
            )}
          </Whole>
          {foot}
        </KeyboardAvoidingView>
      )}
    </FullScreen>
  )
}
