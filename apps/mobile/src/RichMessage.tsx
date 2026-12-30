import { memo, useMemo, useState, type ReactNode } from "react"
import {
  Image,
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type TextStyle,
} from "react-native"
import { Alert } from "./alert"
import MarkdownIt from "markdown-it"
import type Token from "markdown-it/lib/token.mjs"
import CornerUpLeft from "lucide-react-native/icons/corner-up-left"
import FileText from "lucide-react-native/icons/file-text"
import Check from "lucide-react-native/icons/check"
import { Diagram } from "./Diagram"
import { CodeBlock } from "./CodeBlock"
import { codeOf, lengthOf, wordOf } from "./letters"
import { useMarks } from "./marks"
import { MessageTable } from "./MessageTable"
import { FilePreviews } from "./FilePreview"
import { renderThreadLinkHref } from "../../web/src/lib/thread-links"
import { threadMentionSegments } from "../../../packages/types/src/thread-chat"
import {
  threadDocFromHref,
  threadFileFromHref,
  type ThreadFile,
} from "../../../packages/types/src/thread-files"
import {
  radius,
  isPhoto,
  Photo,
  layout as s,
  useColors,
  useFit,
  useLarge,
} from "./ui"
import { font } from "./theme"
import { useQueries, useQuery } from "@tanstack/react-query"
import { useSession } from "./session"
import { download } from "./device"
import { within } from "./model"

// Whole addresses only: "README.md" is a file, not a site.
const md = new MarkdownIt({ html: false, linkify: true })
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false })
type Props = {
  /** Once it is sent, its words can be selected by this. */
  id?: string
  body: string
  path: string
  web: (path: string, title?: string) => void
  jump: (id: string) => void
  /** Whose names stand out after an @. */
  names?: string[]
  /** The message asked this person something, and whether it still does. */
  asks?: "open" | "answered"
  /** What they answered with. */
  selected?: string
  answer?: (answer: string) => void
  menu: () => void
}
/** The words a message is written in, and what a quote is. */
export const reading = {
  fontSize: 15,
  lineHeight: 24.75,
  letterSpacing: 0.3,
  includeFontPadding: false,
} as const
export const quoted = {
  fontFamily: font.medium,
  fontSize: 14,
  lineHeight: 20,
  letterSpacing: 0.28,
  includeFontPadding: false,
} as const
/** Who said what a comment quotes. */
export function QuoteSource({ name }: { name: string }) {
  const c = useColors()
  return (
    <View style={[s.row, { gap: 6 }]}>
      <CornerUpLeft size={14} color={c.focus} />
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={2}
        style={[quoted, { flexShrink: 1, color: c.focus }]}
      >
        {name}
      </Text>
    </View>
  )
}
const copyOf = (origin: string, route: string, name: string) => ({
  queryKey: [route, "file"],
  queryFn: () => download(origin, route, name),
  staleTime: Infinity,
})
/** A file of the server's, copied to this phone once. */
export function useCopy(route: string, name: string, wanted: boolean) {
  const { origin } = useSession()
  return useQuery({ ...copyOf(origin, route, name), enabled: wanted })
}
/** A thread's file. */
export const useFile = (
  path: string,
  file: ThreadFile | undefined,
  wanted: boolean
) => useCopy(path + "/files/" + (file?.id ?? ""), file?.name ?? "", wanted)

/** More than this waits until it is asked for, to spare someone's data. */
export const light = 12 * 1024 * 1024
export type FileAt = {
  key: string
  name: string
  route: string
  size?: number
  /** What was sent in a thread can be saved to a Space. */
  sent: boolean
}
export const sentAt = (path: string, file: ThreadFile): FileAt => ({
  key: file.id,
  name: file.name,
  route: path + "/files/" + file.id,
  size: file.size,
  sent: true,
})
/** Files that came together, with one of them open. */
export function OpenFiles({
  files,
  first,
  close,
}: {
  files: FileAt[]
  first: string
  close: () => void
}) {
  const { origin } = useSession()
  const [at, go] = useState(() =>
    Math.max(
      0,
      files.findIndex((file) => file.key === first)
    )
  )
  const copies = useQueries({
    queries: files.map(({ route, name, size = 0 }, index) => ({
      ...copyOf(origin, route, name),
      enabled:
        index === at ||
        // What a swipe brings in next is there already.
        (Math.abs(index - at) === 1 && isPhoto(name) && size <= light),
    })),
  })
  return (
    <FilePreviews
      files={files.map(({ key, name, route, sent }, index) => {
        const copy = copies[index]!
        return {
          key,
          name,
          path: sent ? route : undefined,
          uri: copy.data,
          loading: !copy.data && copy.isFetching,
          retry: copy.isError ? () => void copy.refetch() : undefined,
        }
      })}
      at={at}
      go={go}
      close={close}
    />
  )
}
// A picture keeps the room it needed, so coming back to it moves nothing.
const shapes = new Map<string, number>()
export function Picture({
  id,
  uri,
  failed,
}: {
  id: string
  uri?: string
  failed?: () => void
}) {
  const c = useColors()
  const [shape, setShape] = useState(shapes.get(id) ?? 1.25)
  const width = Math.min(240, 300 * shape)
  return (
    <Image
      source={{ uri }}
      resizeMode="cover"
      onError={failed}
      onLoad={({ nativeEvent: { source } }) => {
        if (!source.width || !source.height) return
        const next = Math.max(0.4, Math.min(3, source.width / source.height))
        shapes.set(id, next)
        setShape(next)
      }}
      style={{
        width,
        height: width / shape,
        borderRadius: 14,
        backgroundColor: c.press,
      }}
    />
  )
}
const weight = (size: number) =>
  size < 1024
    ? size + " B"
    : size < 1048576
      ? Math.ceil(size / 1024) + " KB"
      : (size / 1048576).toFixed(1) + " MB"
export function FileChip({ name, size }: { name: string; size?: number }) {
  const c = useColors()
  const fit = useFit()
  return (
    <View
      style={[
        s.row,
        {
          alignSelf: "flex-start",
          gap: 8,
          minHeight: 44,
          borderRadius: radius.control,
          paddingHorizontal: 10,
          paddingVertical: 6,
          backgroundColor: c.inset,
        },
      ]}
    >
      <FileText color={c.muted} size={16} />
      <View style={{ flexShrink: 1 }}>
        <Text
          numberOfLines={2}
          maxFontSizeMultiplier={fit(name, 14, beside + 80)}
          style={[quoted, { fontFamily: font.medium, color: c.ink }]}
        >
          {name}
        </Text>
        {!!size && (
          <Text style={[s.detail, { fontSize: 12, color: c.muted }]}>
            {weight(size)}
          </Text>
        )}
      </View>
    </View>
  )
}
function Attachment({
  file,
  path,
  open,
  menu,
}: {
  file: ThreadFile
  path: string
  open: () => void
  menu: () => void
}) {
  const image = isPhoto(file.name)
  // A larger picture waits for a tap, so a scroll never spends someone's data.
  const q = useFile(path, file, image && file.size <= light)
  return (
    <Pressable
      accessibilityLabel={file.name}
      accessibilityRole="button"
      onPress={open}
      onLongPress={menu}
    >
      {image && !q.isError && file.size <= light ? (
        <Picture id={file.id} uri={q.data} />
      ) : (
        <FileChip name={file.name} size={file.size} />
      )}
    </Pressable>
  )
}
/** A picture from the web. One that doesn't load stays a link to it. */
function WebPicture({
  uri,
  name,
  menu,
  visit,
  leads,
}: {
  uri: string
  name: string
  menu: () => void
  visit: () => void
  /** It is a link itself, so pressing it goes there. */
  leads?: boolean
}) {
  const c = useColors()
  const [full, show] = useState(false)
  const [failed, fail] = useState(false)
  return (
    <>
      <Pressable
        accessibilityLabel={name}
        accessibilityRole={failed || leads ? "link" : "imagebutton"}
        onPress={failed || leads ? visit : () => show(true)}
        onLongPress={menu}
        style={{ alignSelf: "flex-start" }}
      >
        {failed ? (
          <Text
            style={[
              reading,
              {
                fontFamily: font.medium,
                color: c.focus,
                textDecorationLine: "underline",
              },
            ]}
          >
            {name}
          </Text>
        ) : (
          <Picture id={uri} uri={uri} failed={() => fail(true)} />
        )}
      </Pressable>
      {full && <Photo uri={uri} close={() => show(false)} />}
    </>
  )
}
/** What a bubble and the page's margins take from the width of its words. */
const beside = 62
/** How the text of one kind of block looks. */
type Face = {
  /** How far it grows with the phone's text size, so that no word breaks. */
  most?: number
  size: number
  leading: number
  color: string
  heavy?: boolean
  family?: string
  tracking?: number
  italic?: boolean
  upper?: boolean
  /** Names stand out in paragraphs and lists, not in headings or tables. */
  names?: boolean
}
/** A block, and the space it wants above it when something is there. */
type Block = { above: number; node: ReactNode }

/** Where a Worktable comment's quote is from. */
type Source = { href: string; name: string }
/**
 * What a message says beyond its Markdown, noted once on its tokens: the
 * message a quote is from, and whether a list item is a task.
 */
function parse(body: string) {
  const tokens = md.parse(body, {})
  tokens.forEach((token, index) => {
    const first = tokens[index + 2]
    const children = first?.type === "inline" ? first.children : null
    if (!children?.length) return
    if (token.type === "blockquote_open") {
      const href =
        children[0]!.type === "link_open" &&
        children[1]?.type === "text" &&
        children[2]?.type === "link_close" &&
        (!children[3] || children[3].type === "softbreak")
          ? children[0]!.attrGet("href")
          : null
      if (!href || !/^#msg_[a-zA-Z0-9_-]+$/.test(href)) return
      token.meta = { href, name: children[1]!.content } satisfies Source
      children.splice(0, 4)
    } else if (token.type === "list_item_open") {
      const task =
        children[0]!.type === "text" &&
        /^\[([ xX])\]\s+/.exec(children[0]!.content)
      if (!task) return
      token.meta = { done: task[1] !== " " }
      children[0]!.content = children[0]!.content.slice(task[0].length)
    }
  })
  return tokens
}
/** How far in a list's words are, and at most, where text is large. */
const listed = 30
const words = (node: Token) =>
  node.content || (/break$/.test(node.type) ? " " : "")
/** The most a message's text grows: all of it as far as its longest word. */
function growth(tokens: Token[], fit: ReturnType<typeof useFit>) {
  let least: number | undefined
  let inside = 0
  let apart = 0
  for (const t of tokens) {
    const way = t.nesting
    if (/^(bullet_list|ordered_list|blockquote)_/.test(t.type)) inside += way
    // These are sized by themselves.
    if (/^(heading|table)_/.test(t.type)) apart += way
    if (t.type !== "inline" || apart) continue
    const own = fit(
      (t.children ?? []).map(words).join(""),
      15,
      beside + inside * listed
    )
    if (own) least = Math.min(least ?? own, own)
  }
  return least
}
/** How wide a table's cell and its longest word are, at a text size of 1. */
function spread(nodes: Token[]) {
  let line = 0,
    word = 0,
    strong = 1,
    icon = 0
  for (const node of nodes) {
    if (node.type === "strong_open") strong = 1.06
    else if (node.type === "strong_close") strong = 1
    else if (node.type === "link_open")
      icon = threadDocFromHref(node.attrGet("href") || "") ? 1.7 : 0
    else if (node.type === "link_close") icon = 0
    // What a mark and a Doc's icon add stays on the line of the word beside it.
    const code = node.type === "code_inline"
    const more = code ? 1.1 : node.content ? icon : 0
    const width = code ? codeOf : lengthOf
    line += width(words(node)) * strong + more
    word = Math.max(word, wordOf(words(node), width) * strong + more)
  }
  return { line, word }
}
const bullet = { width: 22.5, alignItems: "flex-end" } as const

function Bullet({ depth, grown }: { depth: number; grown: number }) {
  const c = useColors()
  const size = 5 * grown
  return (
    <View
      style={[
        bullet,
        {
          minWidth: 10 + size,
          paddingRight: 8,
          paddingTop: 10 * grown,
        },
      ]}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: depth > 1 ? 0 : size / 2,
          borderWidth: depth === 1 ? 1 : 0,
          borderColor: c.muted,
          backgroundColor: depth === 1 ? undefined : c.muted,
        }}
      />
    </View>
  )
}
function Checkbox({ done, grown }: { done: boolean; grown: number }) {
  const c = useColors()
  return (
    <View
      accessibilityRole="checkbox"
      accessibilityState={{ checked: done, disabled: true }}
      style={{
        width: 12 * grown,
        height: 12 * grown,
        marginTop: 6 * grown,
        marginLeft: 13 / grown,
        marginRight: 9,
        borderRadius: 3 * grown,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
        borderColor: done ? c.primary : c.ink + "66",
        backgroundColor: done ? c.primary : undefined,
      }}
    >
      {done && <Check size={10 * grown} color="#ffffff" strokeWidth={3.5} />}
    </View>
  )
}

/** What a message carries, in order. `also` was named another way. */
function filesIn(tokens: Token[], also: ThreadFile) {
  const files = tokens
    .flatMap((token) => token.children ?? [])
    .flatMap(
      (node) =>
        threadFileFromHref(node.attrGet("href") ?? node.attrGet("src") ?? "") ??
        []
    )
  return [...new Map([...files, also].map((file) => [file.id, file])).values()]
}

export const RichMessage = memo(function RichMessage({
  id,
  body,
  path,
  web,
  jump,
  names,
  answer,
  asks,
  selected,
  menu,
}: Props) {
  const c = useColors(),
    marks = useMarks(),
    { origin } = useSession()
  const [opened, open] = useState<ThreadFile>()
  const tokens = useMemo(() => parse(body), [body])
  const fit = useFit()
  const large = useLarge()
  const { fontScale } = useWindowDimensions()
  const most = large ? growth(tokens, fit) : undefined
  const grown = Math.max(1, Math.min(fontScale, most ?? fontScale))
  function link(href: string, title?: string) {
    const file = threadFileFromHref(href)
    if (file) return open(file)
    if (/^#msg_[a-zA-Z0-9_-]+$/.test(href)) return jump(href.slice(1))
    try {
      const space = path.match(/^spaces[/]([^/]+)[/]/)?.[1]
      const portable = renderThreadLinkHref(
        space
          ? { kind: "space", spaceId: decodeURIComponent(space) }
          : { kind: "worktable" },
        href,
        [origin]
      )
      if (!portable) return
      const url = new URL(portable, origin)
      if (within(origin, url.href))
        return web(url.pathname + url.search + url.hash, title)
      if (url.protocol === "https:" && !url.username && !url.password) {
        return web(url.href, title)
      }
    } catch {}
    Alert.alert("This link can’t open here.")
  }

  const plain: Face = {
    most,
    size: reading.fontSize,
    leading: reading.lineHeight,
    color: c.reading,
    names: true,
  }
  const quoteFace: Face = { ...plain, size: 14, leading: 23.1 }
  const passage: Face = {
    ...plain,
    size: 14,
    leading: 20,
    color: c.muted,
    italic: true,
  }
  const cellFace: Face = {
    ...plain,
    most: undefined,
    leading: 22.5,
    names: false,
  }
  const headings: Face[] = [
    { size: 26.25, leading: 34, color: c.ink, heavy: true },
    { size: 18.75, leading: 26.25, color: c.ink, heavy: true },
    { size: 16.875, leading: 24.5, color: c.ink, heavy: true },
    { size: 15, leading: 22.5, color: c.ink, heavy: true },
    { size: 13.125, leading: 19.7, color: c.muted, family: font.medium },
    {
      size: 12.2,
      leading: 18.3,
      color: c.muted,
      family: font.medium,
      tracking: 0.98,
      upper: true,
    },
  ]
  /** The space above each heading: its own size, and more above a second one. */
  const gaps = [26.25, 26.25, 16.875, 15, 15, 15]

  function text(children: Token[], key: number, face: Face) {
    let strong = !!face.heavy,
      italic = !!face.italic,
      strike = false,
      destination = "",
      marked = false
    const family = face.family ?? font.medium
    const parts: ReactNode[] = []
    const say = (
      content: string,
      extra: TextStyle,
      target?: string,
      before?: ReactNode
    ) => {
      parts.push(
        <Text
          key={parts.length}
          accessibilityRole={target ? "link" : undefined}
          onPress={
            target ? () => link(target, content.trim() || undefined) : undefined
          }
          style={{
            ...(strong && !face.heavy ? { fontFamily: font.strong } : {}),
            ...(italic && !face.italic ? { fontStyle: "italic" } : {}),
            ...(strike
              ? { textDecorationLine: "line-through", color: c.muted }
              : {}),
            ...extra,
          }}
        >
          {before}
          {content}
        </Text>
      )
    }
    for (const node of children) {
      switch (node.type) {
        case "strong_open":
          strong = true
          break
        case "strong_close":
          strong = !!face.heavy
          break
        case "em_open":
          italic = true
          break
        case "em_close":
          italic = !!face.italic
          break
        case "s_open":
          strike = true
          break
        case "s_close":
          strike = false
          break
        // The writer's line width isn't the phone's.
        case "softbreak":
          parts.push(" ")
          break
        case "hardbreak":
          parts.push("\n")
          break
        case "link_open":
          destination = node.attrGet("href") || ""
          break
        case "link_close":
          destination = ""
          break
        default: {
          const target =
            node.type === "image" ? node.attrGet("src") || "" : destination
          const content = node.content || (node.type === "image" ? "Image" : "")
          if (!content) break
          if (node.type === "code_inline") {
            marked = true
            // The narrow spaces are the padding the fill reaches over.
            say(
              "\u202f" + content + "\u202f",
              {
                fontFamily: font.mono,
                fontSize: face.size * (face.heavy ? 0.9 : 0.85),
                letterSpacing: 0,
                color: c.focus,
                backgroundColor: marks.code,
              },
              target
            )
          } else if (target && threadDocFromHref(target)) {
            marked = true
            const icon = marks.icon(face.size, face.leading, face.most)
            say(
              "\u202f" + content + "\u202f",
              {
                fontFamily: font.medium,
                color: c.focus,
                backgroundColor: marks.doc,
              },
              target,
              <View
                style={{
                  width: 19 * icon.scale,
                  height: 13 * icon.scale,
                  paddingLeft: 3 * icon.scale,
                  transform: [{ translateY: -icon.rise }],
                }}
              >
                <FileText size={14 * icon.scale} color={c.focus} />
              </View>
            )
          } else if (target) {
            say(
              content,
              {
                fontFamily: strong ? font.strong : font.medium,
                color: c.focus,
                textDecorationLine: "underline",
                textDecorationColor: c.focus + "4d",
              },
              target
            )
          } else if (face.names && names?.length) {
            for (const part of threadMentionSegments(content, names)) {
              marked ||= part.mention
              say(
                part.text,
                part.mention
                  ? { color: c.focus, backgroundColor: marks.mention }
                  : {}
              )
            }
          } else say(content, {})
        }
      }
    }
    const content = (
      <Text
        key={key}
        nativeID="words"
        maxFontSizeMultiplier={face.most}
        // Being held for its menu doesn't make a paragraph a link.
        accessibilityRole="text"
        // iOS would fill it with gray under every finger.
        suppressHighlighting
        onLongPress={menu}
        style={{
          fontFamily: face.heavy ? font.strong : family,
          fontSize: face.size,
          lineHeight: face.leading,
          letterSpacing:
            face.tracking ?? (face.heavy ? -0.08 : 0.02 * face.size),
          includeFontPadding: false,
          color: face.color,
          ...(face.italic ? { fontStyle: "italic" } : {}),
          ...(face.upper ? { textTransform: "uppercase" } : {}),
        }}
      >
        {parts}
      </Text>
    )
    return marked ? (
      <View key={key}>{marks.around(body, content, face.most)}</View>
    ) : (
      content
    )
  }

  /** A paragraph's words, or the files or Doc it is made of. */
  function line(t: Token, key: number, face: Face) {
    const children = t.children ?? []
    // Files on their own show as files. One named in a sentence stays there.
    let shows = false
    /** The link the next piece is part of. */
    let leads: string | undefined
    const files = children.flatMap((node, index) => {
      if (node.type === "link_close") leads = undefined
      const at =
        node.type === "link_open"
          ? node.attrGet("href")
          : node.type === "image"
            ? node.attrGet("src")
            : null
      if (!at) return []
      const file = threadFileFromHref(at)
      if (file) {
        shows = true
        return (
          <Attachment
            key={index}
            file={file}
            path={path}
            open={() => open(file)}
            menu={menu}
          />
        )
      }
      if (node.type === "link_open") {
        leads = at
        const end = children.findIndex(
          (other, n) => n > index && other.type === "link_close"
        )
        const words = children.slice(index, end + 1)
        // A picture in a link is drawn below, and leads there.
        return words.some((word) => word.type === "image")
          ? []
          : text(words, index, face)
      }
      if (!/^https:\/\//i.test(at)) return []
      shows = true
      const to = leads
      return (
        <WebPicture
          key={index}
          uri={at}
          name={node.content || "Picture"}
          menu={menu}
          visit={() => link(to ?? at)}
          leads={!!to}
        />
      )
    })
    let within = 0
    const alone = children.every((node) => {
      if (node.type === "link_open") within++
      else if (node.type === "link_close") within--
      return (
        within > 0 ||
        node.type === "link_close" ||
        node.type === "image" ||
        node.type === "softbreak" ||
        !node.content.trim()
      )
    })
    if (shows && alone)
      return (
        <View key={key} style={{ gap: 6 }}>
          {files}
        </View>
      )
    const href =
      children.length === 3 && children[0]?.type === "link_open"
        ? children[0].attrGet("href")
        : undefined
    // Alone, a Doc looks as it does in a sentence with more room to press.
    if (href && /^\/spaces\/[^/]+\/documents\//.test(href))
      return (
        <Pressable
          key={key}
          onLongPress={menu}
          accessibilityRole="link"
          hitSlop={{ top: 10, bottom: 10, right: 24 }}
          onPress={() => link(href, children[1]?.content)}
          style={({ pressed }) => [
            s.row,
            {
              alignSelf: "flex-start",
              borderRadius: 9.6,
              backgroundColor: pressed ? c.press : c.inset,
              paddingHorizontal: 5,
              gap: 4,
            },
          ]}
        >
          <FileText size={14} color={c.focus} />
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={most}
            style={[
              reading,
              { fontFamily: font.medium, color: c.focus, flexShrink: 1 },
            ]}
          >
            {children[1]?.content || "Open Doc"}
          </Text>
        </Pressable>
      )
    return text(children, key, face)
  }

  let at = 0
  /** Everything up to the token that closes what these blocks are in. */
  function blocks(face: Face, depth: number, close?: string): Block[] {
    const found: Block[] = []
    // A heading keeps the same space below it as a paragraph does.
    const add = (node: ReactNode, above = 15) => found.push({ above, node })
    for (; at < tokens.length && tokens[at]!.type !== close; at++) {
      const t = tokens[at]!,
        key = at
      switch (t.type) {
        case "heading_open": {
          const level = Number(t.tag.slice(1)) - 1
          const heading = {
            ...headings[level]!,
            most: fit(
              (tokens[at + 1]!.children ?? []).map(words).join(""),
              headings[level]!.size * 1.06,
              beside
            ),
          }
          add(
            line(tokens[at + 1]!, key, heading),
            tokens[at - 1]?.type === "heading_close" ? 15 : gaps[level]
          )
          at += 2
          break
        }
        case "inline":
          add(line(t, key, face), depth ? 7.5 : 15)
          break
        case "hr":
          add(
            <View key={key} style={{ height: 1, backgroundColor: c.line }} />,
            36
          )
          break
        case "fence":
        case "code_block": {
          const language = t.info.trim().split(/\s+/)[0]?.toLowerCase()
          add(
            language === "mermaid" ||
              language === "mmd" ||
              language === "svg" ? (
              <Diagram key={key} code={t.content} svg={language === "svg"} />
            ) : (
              <CodeBlock
                key={key}
                code={t.content.trimEnd()}
                language={language}
              />
            )
          )
          break
        }
        case "blockquote_open": {
          const from = t.meta as Source | null
          at++
          const inside = blocks(
            from ? passage : quoteFace,
            0,
            "blockquote_close"
          )
          add(
            <View
              key={key}
              style={{
                borderLeftWidth: from ? 3 : 2,
                borderColor: c.quoteRule,
                paddingLeft: from ? 12 : 14,
              }}
            >
              {from && (
                <Pressable
                  accessibilityRole="link"
                  hitSlop={8}
                  onPress={() => link(from.href)}
                  onLongPress={menu}
                >
                  <QuoteSource name={from.name} />
                </Pressable>
              )}
              {stack(inside)}
            </View>
          )
          break
        }
        case "bullet_list_open":
        case "ordered_list_open":
          add(list(t, face, depth), depth ? 7.5 : 15)
          break
        case "table_open": {
          const rows: Token[][] = []
          const widths: ReturnType<typeof spread>[] = []
          while (++at < tokens.length && tokens[at]!.type !== "table_close") {
            const cell = tokens[at]!
            if (cell.type === "tr_open") rows.push([])
            if (cell.type !== "inline" || !rows.length) continue
            const row = rows.at(-1)!,
              column = row.length
            const { line, word } = spread(cell.children ?? [])
            const { line: longest, word: least } = widths[column] ?? {
              line: 1,
              word: 1,
            }
            widths[column] = {
              line: Math.max(longest, line),
              word: Math.max(least, word),
            }
            row.push(cell)
          }
          add(
            <MessageTable
              key={key}
              widths={widths}
              rows={rows.map((row, index) =>
                row.map((cell, column) =>
                  line(
                    cell,
                    column,
                    index ? cellFace : { ...cellFace, family: font.medium }
                  )
                )
              )}
            />
          )
        }
      }
    }
    return found
  }
  function stack(blocks: Block[]) {
    return blocks.map(({ above, node }, index) =>
      index ? (
        <View key={index} style={{ marginTop: above }}>
          {node}
        </View>
      ) : (
        node
      )
    )
  }

  // Only turn a complete, short list following a question into suggestions.
  // A checklist in an ordinary progress report stays a checklist.
  function suggestions(t: Token, depth: number) {
    const prompt = tokens[at - 2]
    const start = t.map?.[0],
      end = t.map?.[1]
    return (
      !!asks &&
      !depth &&
      t.type === "bullet_list_open" &&
      prompt?.type === "inline" &&
      /[?？]\s*$/.test(prompt.content) &&
      start != null &&
      end != null &&
      end - start >= 2 &&
      end - start <= 8 &&
      body
        .split(/\r?\n/)
        .slice(start, end)
        .every((line) => /^ {0,3}[-*+] \[ \] .{1,140}$/.test(line))
    )
  }
  function list(t: Token, face: Face, depth: number) {
    const key = at
    const choices = suggestions(t, depth)
    const close = t.type.replace("_open", "_close")
    let number = Number(t.attrGet("start") || 1)
    const items: ReactNode[] = []
    for (at++; at < tokens.length && tokens[at]!.type !== close; at++) {
      if (tokens[at]!.type !== "list_item_open") continue
      const task = tokens[at]!.meta as { done: boolean } | null
      const first = tokens[at + 2]
      const choice =
        choices &&
        first?.children?.length === 1 &&
        /^\[ \]\s+(.{1,140})$/.exec(first.content)?.[1]?.trim()
      at++
      const inside = blocks(face, depth + 1, "list_item_close")
      if (choice) {
        items.push(suggest(choice, items.length))
        continue
      }
      items.push(
        <View
          key={items.length}
          style={{ flexDirection: "row", marginTop: items.length ? 7.5 : 0 }}
        >
          {task ? (
            <Checkbox done={task.done} grown={grown} />
          ) : t.type === "bullet_list_open" ? (
            <Bullet depth={depth} grown={grown} />
          ) : (
            <View
              style={[
                bullet,
                { paddingRight: 3 },
                // Nothing beside the message to reach over into.
                large && { width: undefined },
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={most}
                style={[
                  reading,
                  {
                    fontFamily: font.medium,
                    color: c.muted,
                    minWidth: 40,
                    textAlign: "right",
                  },
                ]}
              >
                {number++}.
              </Text>
            </View>
          )}
          <View
            style={{ flexGrow: 1, flexShrink: 1, paddingLeft: task ? 0 : 6 }}
          >
            {stack(inside)}
          </View>
        </View>
      )
    }
    return (
      <View key={key} style={choices ? { gap: 9 } : undefined}>
        {items}
      </View>
    )
  }
  function suggest(choice: string, key: number) {
    const chosen = choice === selected
    return (
      <Pressable
        key={key}
        accessibilityRole="button"
        accessibilityState={{ selected: chosen, disabled: !answer }}
        disabled={!answer}
        onPress={() => answer?.(choice)}
        onLongPress={menu}
        style={({ pressed }) => ({
          alignSelf: "flex-start",
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          minHeight: 44,
          paddingHorizontal: 15,
          paddingVertical: 10,
          borderRadius: radius.card,
          borderWidth: 1,
          borderColor: chosen ? c.focus : answer ? c.edge : c.line,
          backgroundColor: pressed ? c.press : answer ? c.raised : undefined,
        })}
      >
        {chosen && <Check size={16} color={c.focus} strokeWidth={2.4} />}
        <Text
          maxFontSizeMultiplier={fit(choice, 16, beside + 55)}
          style={[
            s.label,
            { flexShrink: 1, color: chosen || answer ? c.focus : c.muted },
          ]}
        >
          {choice}
        </Text>
      </Pressable>
    )
  }
  return (
    <View nativeID={id && "words:" + id}>
      {stack(blocks(plain, 0))}
      {opened && (
        <OpenFiles
          files={filesIn(tokens, opened).map((file) => sentAt(path, file))}
          first={opened.id}
          close={() => open(undefined)}
        />
      )}
    </View>
  )
})
