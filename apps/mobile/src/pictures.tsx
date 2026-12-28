import { useState, type ReactNode } from "react"
import { Image, StyleSheet, Text, View } from "react-native"
import { SvgXml } from "react-native-svg"
import type { LucideIcon } from "lucide-react-native"
import AppWindow from "lucide-react-native/icons/app-window"
import File from "lucide-react-native/icons/file"
import FileArchive from "lucide-react-native/icons/file-archive"
import FileAudio from "lucide-react-native/icons/file-audio"
import FileCode from "lucide-react-native/icons/file-code"
import FileImage from "lucide-react-native/icons/file-image"
import FileSpreadsheet from "lucide-react-native/icons/file-spreadsheet"
import FileText from "lucide-react-native/icons/file-text"
import FileVideo from "lucide-react-native/icons/file-video"
import Folder from "lucide-react-native/icons/folder"
import Paperclip from "lucide-react-native/icons/paperclip"
import Pencil from "lucide-react-native/icons/pencil"
import Presentation from "lucide-react-native/icons/presentation"
import {
  AGENT_PLATFORMS,
  isAgentPlatformId,
  platformForName,
} from "../../../packages/types/src/agent-platforms"
import { filePolicy } from "../../../packages/types/src/file-types"
import { participantInitials } from "../../../packages/types/src/recognition"
import {
  agentLogoFileForIcon,
  agentLogoFit,
} from "../../web/src/lib/agent-logos"
import type { Row } from "./model.ts"
import { useKnown } from "./session"
import { font, useColors } from "./theme"

const fileIcons = {
  image: FileImage,
  spreadsheet: FileSpreadsheet,
  document: FileText,
  presentation: Presentation,
  audio: FileAudio,
  video: FileVideo,
  code: FileCode,
  archive: FileArchive,
  file: Paperclip,
}
/** The icon the web app's sidebar gives the same Doc. */
export function docIcon(format?: string, path?: string): LucideIcon {
  if (format === "worktable.html") return AppWindow
  if (format === "worktable.quickdraw") return Pencil
  if (format === "worktable.markdown") return File
  if (format === "worktable.file")
    return fileIcons[filePolicy(path ?? "", "icon")]
  return FileText
}
export function Brand({ size = 30 }: { size?: number }) {
  return (
    <Image
      source={require("../../web/public/pwa-192x192.png") as number}
      style={{ width: size, height: size }}
    />
  )
}

declare const require: {
  (path: string): unknown
  context(
    dir: string,
    recursive: boolean,
    match: RegExp
  ): { (name: string): number; keys(): string[] }
}
// metro.config.js writes both: every Lucide icon by name, including the names
// older releases used, and the packaged product marks.
const icons = require("../.expo/icons") as Record<string, () => LucideIcon>
/** Every name a Space's icon can have, to search. */
export const iconNames = require("../.expo/icon-names") as string[]
const logos = require("../.expo/agent-logos") as Record<string, string>
/** A Lucide icon by the name the web app gives it. */
export function symbol(key?: string) {
  const name = key?.replaceAll("-", "").toLowerCase()
  return name && Object.hasOwn(icons, name) ? icons[name]!() : undefined
}
export function SpaceIcon({
  row,
  size = 36,
  bare = false,
}: {
  row: Row
  size?: number
  bare?: boolean
}) {
  const c = useColors().recognition(row.spaceId || row.title, row.color)
  const Icon = symbol(row.symbol) ?? Folder
  return (
    <View
      style={[
        {
          alignItems: "center",
          justifyContent: "center",
          height: size,
          width: size,
          borderRadius: size * 0.275,
          backgroundColor: bare ? "transparent" : c.soft,
        },
      ]}
    >
      <Icon
        color={c.ink}
        size={bare ? size : Math.round(size * 0.62)}
        strokeWidth={1.8}
      />
    </View>
  )
}

const pictures = require.context(
  "../../web/public/agent-logos",
  false,
  /\.png$/
)
const pictureNames = new Set(pictures.keys())
/** A picture kept by this Worktable. It loads with the phone's own session. */
function Picture({
  path,
  size,
  radius,
  children,
}: {
  path?: string
  size: number
  radius: number
  children: ReactNode
}) {
  const { origin } = useKnown()
  const [failed, fail] = useState<string>()
  if (!path || failed === path) return children
  return (
    <Image
      source={{ uri: origin + path }}
      onError={() => fail(path)}
      style={{ width: size, height: size, borderRadius: radius }}
    />
  )
}

/** This Worktable's mark: its logo, else its initial on its color. */
export function WorktableTile({ size = 30 }: { size?: number }) {
  const { origin, workspace } = useKnown()
  const c = useColors()
  const { name, color, logo } = workspace
  if (!origin) return <Brand />
  const tint = c.recognition(workspace.id || name, color ?? undefined)
  const Icon = logo?.kind === "icon" ? symbol(logo.icon) : undefined
  return (
    <Picture
      path={
        logo?.kind === "image" ? "/api/workspace/logo/" + logo.hash : undefined
      }
      size={size}
      radius={size / 4}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 4,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: tint.solid,
        }}
      >
        {Icon ? (
          <Icon size={size * 0.6} color="white" />
        ) : (
          <Text
            maxFontSizeMultiplier={1.2}
            style={{
              color: "white",
              includeFontPadding: false,
              fontFamily: font.strong,
              fontSize: size * 0.5,
            }}
          >
            {name.trim().charAt(0).toUpperCase() || "W"}
          </Text>
        )}
      </View>
    </Picture>
  )
}

/** Someone's picture, the same one the web app shows them with. */
export function Avatar({
  name,
  id,
  platform: given,
  icon: chosen,
  size = 36,
}: {
  name: string
  id?: string
  platform?: string
  icon?: string | null
  size?: number
}) {
  const c = useColors()
  const known = useKnown().workspace.presentations?.[id ?? ""]
  const person = !!known && !known.platform && !given
  const icon = chosen ?? known?.icon ?? undefined
  const platform = given ?? known?.platform ?? platformForName(name)
  // People keep their color when they change their name.
  const who = (person && (known.id ?? id)) || name || "?"
  const tint = c.recognition(who)
  const initials = person ? name.trim().charAt(0) : participantInitials(name)
  const file = icon
    ? agentLogoFileForIcon(icon)
    : isAgentPlatformId(platform)
      ? AGENT_PLATFORMS[platform].logo
      : null
  const png =
    file && pictureNames.has("./" + file) ? pictures("./" + file) : undefined
  const xml = file && Object.hasOwn(logos, file) ? logos[file] : undefined
  const Icon = symbol(icon)
  const fit = file && agentLogoFit(file)
  const width = size * (fit === "fill" ? 1 : fit === "inset" ? 0.88 : 0.66)
  return (
    <Picture
      path={
        person && known.photo
          ? `/api/profile/photos/${encodeURIComponent(who)}/${known.photo}`
          : undefined
      }
      size={size}
      radius={size / 2}
    >
      <View
        style={{
          height: size,
          width: size,
          borderRadius: size / 2,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          backgroundColor:
            xml || png ? c.contrast : Icon ? tint.soft : tint.solid,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.edge,
        }}
      >
        {png ? (
          <Image
            source={png}
            style={{ width, height: width }}
            resizeMode="contain"
          />
        ) : xml ? (
          <SvgXml xml={xml} width={width} height={width} />
        ) : Icon ? (
          <Icon size={size * 0.57} color={tint.ink} />
        ) : (
          <Text
            maxFontSizeMultiplier={1.35}
            style={{
              color: "white",
              includeFontPadding: false,
              fontFamily: font.strong,
              fontSize: size * (initials.length > 1 ? 0.36 : 0.43),
            }}
          >
            {initials.toUpperCase() || "?"}
          </Text>
        )}
      </View>
    </Picture>
  )
}
