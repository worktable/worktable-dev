import { useEffect, useState } from "react"
import {
  Image,
  PixelRatio,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import FileText from "lucide-react-native/icons/file-text"
import {
  choiceOf,
  questionFiles,
  type QuestionFile,
  type ThreadQuestion,
} from "../../../packages/types/src/thread-questions"
import { device } from "./device"
import { FileChip, light, OpenFiles, useCopy, useFile } from "./RichMessage"
import { spaceAt } from "./routes"
import { isPhoto, layout as s, radius, useColors } from "./ui"

/**
 * What an agent sent along to look at, under what it asks. All of it opens
 * together, one swipe apart.
 */
export function QuestionFiles({
  question,
  path,
  asked,
  follow,
  compact = false,
}: {
  question: ThreadQuestion
  /** The thread it was sent in. */
  path: string
  /** The message that asks. */
  asked: string
  follow: (path: string, title?: string) => void
  compact?: boolean
}) {
  const { pictures, others } = questionFiles(question, isPhoto)
  const [open, show] = useState<string>()
  if (!pictures.length && !others.length) return null
  const files = [...pictures, ...others.filter(({ file }) => file)].map(
    (file) => ({
      key: file.href,
      name: file.name,
      route: routeOf(file, path, asked),
      size: file.file?.size,
      sent: !!file.file,
    })
  )
  return (
    <View style={{ gap: 8, marginTop: compact ? 10 : 16 }}>
      {pictures.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {pictures.map((file) => (
            <Shown
              key={file.href}
              file={file}
              // What it stands for says more than what it is called.
              name={
                question.choices?.[choiceOf(question, file) ?? -1]?.label ??
                file.name
              }
              route={routeOf(file, path, asked)}
              across={Math.min(3, pictures.length)}
              compact={compact}
              open={() => show(file.href)}
            />
          ))}
        </View>
      )}
      {others.map((file) => (
        <Other
          key={file.href}
          file={file}
          path={path}
          compact={compact}
          open={() =>
            file.file ? show(file.href) : follow(file.href, file.name)
          }
        />
      ))}
      {open && (
        <OpenFiles files={files} first={open} close={() => show(undefined)} />
      )}
    </View>
  )
}

// A file in a Space can change, so each question reads it as it is then.
const routeOf = (file: QuestionFile, path: string, asked: string) =>
  file.file
    ? `${path}/files/${file.file.id}`
    : file.space
      ? `${spaceAt(file.space)}/documents/file?path=${encodeURIComponent(file.path)}&asked=${asked}`
      : ""

// A picture keeps the room it needed, so coming back to it moves nothing.
const shapes = new Map<string, number>()

/** A picture, whole: alone as wide as it can be, or two beside each other. */
function Shown({
  file,
  name,
  route,
  across,
  compact,
  open,
}: {
  file: QuestionFile
  name: string
  route: string
  /** How many share its row. Three at most, so the choices stay in sight. */
  across: number
  compact: boolean
  open: () => void
}) {
  const c = useColors()
  // A large one waits for a tap, as it does in a message.
  const size = file.file?.size ?? 0
  const copy = useCopy(route, file.name, size <= light)
  const [shape, setShape] = useState(shapes.get(route) ?? 1.4)
  const [broken, setBroken] = useState(false)
  const failed = copy.isError || broken || (size > light && !copy.data)
  const alone = across === 1
  return (
    <View
      style={{
        width: across === 1 ? "100%" : across === 2 ? "48.5%" : "31.5%",
      }}
    >
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={name}
        onPress={open}
        style={({ pressed }) => ({
          overflow: "hidden",
          borderRadius: radius.card,
          backgroundColor: c.inset,
          opacity: pressed ? 0.8 : 1,
        })}
      >
        {failed ? (
          <FileChip name={file.name} size={size} />
        ) : (
          <Image
            source={{ uri: copy.data }}
            resizeMode="contain"
            onError={() => copy.data && setBroken(true)}
            onLoad={({ nativeEvent: { source } }) => {
              if (!source?.width || !source.height) return
              const next = source.width / source.height
              shapes.set(route, next)
              setShape(next)
            }}
            style={
              alone
                ? {
                    width: "100%",
                    // A tall one is narrower than the card it is in.
                    alignSelf: "center",
                    aspectRatio: Math.max(shape, 0.6),
                    maxHeight: compact ? 170 : 380,
                  }
                : { width: "100%", aspectRatio: compact ? 1.4 : 1 }
            }
          />
        )}
      </Pressable>
      {!alone && !failed && (
        <Text
          numberOfLines={1}
          style={[s.small, { color: c.muted, marginTop: 5, marginLeft: 4 }]}
        >
          {name}
        </Text>
      )}
    </View>
  )
}

/** How a PDF starts, drawn once it is on the phone. */
function useCover({ file }: QuestionFile, path: string, wanted: boolean) {
  const pdf =
    wanted && !!file && /\.pdf$/i.test(file.name) && file.size <= light
  const { data: uri } = useFile(path, file, pdf)
  const width = useWindowDimensions().width
  const [cover, set] = useState<{ uri: string; shape: number }>()
  useEffect(() => {
    if (!uri || !pdf) return
    let current = true
    const pixels = Math.min(1600, Math.round(PixelRatio.get() * width))
    // One it can't draw, such as one with a password, stays a name.
    void Promise.all([
      device.pdfPages(uri),
      device.pdfPage(uri, 0, pixels),
    ]).then(
      ([[shape], page]) =>
        current && shape && page && set({ uri: page, shape }),
      () => {}
    )
    return () => {
      current = false
    }
  }, [uri, pdf, width])
  return cover
}

/** Anything else. What is in a Space opens there. */
function Other({
  file,
  path,
  compact,
  open,
}: {
  file: QuestionFile
  path: string
  compact: boolean
  open: () => void
}) {
  const c = useColors()
  const cover = useCover(file, path, !compact)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={file.name}
      onPress={open}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      {cover ? (
        <View
          style={{
            overflow: "hidden",
            borderRadius: radius.card,
            borderWidth: 1,
            borderColor: c.panelEdge,
            backgroundColor: c.panel,
          }}
        >
          <View
            style={{ height: 208, overflow: "hidden", backgroundColor: "#fff" }}
          >
            <Image
              source={{ uri: cover.uri }}
              style={{ width: "100%", aspectRatio: cover.shape }}
            />
          </View>
          <View
            style={[
              s.row,
              {
                gap: 10,
                minHeight: 48,
                paddingHorizontal: 14,
                borderTopWidth: StyleSheet.hairlineWidth,
                borderColor: c.line,
              },
            ]}
          >
            <FileText size={18} color={c.muted} />
            <Text numberOfLines={1} style={[s.label, s.fill, { color: c.ink }]}>
              {file.name}
            </Text>
            <ChevronRight size={16} color={c.muted} />
          </View>
        </View>
      ) : (
        <FileChip name={file.name} size={file.file?.size} />
      )}
    </Pressable>
  )
}
