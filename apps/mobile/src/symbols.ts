import type { LucideIcon } from "lucide-react-native"
import AppWindow from "lucide-react-native/icons/app-window"
import Archive from "lucide-react-native/icons/archive"
import ArchiveRestore from "lucide-react-native/icons/archive-restore"
import ArrowRightLeft from "lucide-react-native/icons/arrow-right-left"
import ArrowUpDown from "lucide-react-native/icons/arrow-up-down"
import AtSign from "lucide-react-native/icons/at-sign"
import Bell from "lucide-react-native/icons/bell"
import Bot from "lucide-react-native/icons/bot"
import Camera from "lucide-react-native/icons/camera"
import Check from "lucide-react-native/icons/check"
import Clock from "lucide-react-native/icons/clock-3"
import Code from "lucide-react-native/icons/code"
import Copy from "lucide-react-native/icons/copy"
import Database from "lucide-react-native/icons/database"
import Download from "lucide-react-native/icons/download"
import ExternalLink from "lucide-react-native/icons/external-link"
import Eye from "lucide-react-native/icons/eye"
import FileText from "lucide-react-native/icons/file-text"
import Folder from "lucide-react-native/icons/folder"
import FolderInput from "lucide-react-native/icons/folder-input"
import FolderOpen from "lucide-react-native/icons/folder-open"
import FolderPlus from "lucide-react-native/icons/folder-plus"
import History from "lucide-react-native/icons/history"
import House from "lucide-react-native/icons/house"
import Image from "lucide-react-native/icons/image"
import ImagePlus from "lucide-react-native/icons/image-plus"
import Infinite from "lucide-react-native/icons/infinity"
import Info from "lucide-react-native/icons/info"
import Library from "lucide-react-native/icons/library"
import Link from "lucide-react-native/icons/link"
import ListChecks from "lucide-react-native/icons/list-checks"
import Maximize from "lucide-react-native/icons/maximize"
import MessageSquarePlus from "lucide-react-native/icons/message-square-plus"
import MessageSquareText from "lucide-react-native/icons/message-square-text"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Paperclip from "lucide-react-native/icons/paperclip"
import Pencil from "lucide-react-native/icons/pencil"
import Pin from "lucide-react-native/icons/pin"
import PinOff from "lucide-react-native/icons/pin-off"
import Plus from "lucide-react-native/icons/plus"
import Presentation from "lucide-react-native/icons/presentation"
import Printer from "lucide-react-native/icons/printer"
import Reply from "lucide-react-native/icons/reply"
import RotateCcw from "lucide-react-native/icons/rotate-ccw"
import RotateCw from "lucide-react-native/icons/rotate-cw"
import Search from "lucide-react-native/icons/search"
import Send from "lucide-react-native/icons/send"
import Settings from "lucide-react-native/icons/settings"
import ShareOut from "lucide-react-native/icons/share"
import Share from "lucide-react-native/icons/share-2"
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal"
import Smile from "lucide-react-native/icons/smile"
import SquarePen from "lucide-react-native/icons/square-pen"
import StickyNote from "lucide-react-native/icons/sticky-note"
import TextSelect from "lucide-react-native/icons/text-select"
import TrashCan from "lucide-react-native/icons/trash"
import Trash from "lucide-react-native/icons/trash-2"
import Undo from "lucide-react-native/icons/undo-2"
import Upload from "lucide-react-native/icons/upload"
import Users from "lucide-react-native/icons/users"
import X from "lucide-react-native/icons/x"
import type { NativeStackNavigationOptions } from "@react-navigation/native-stack"

type HeaderItem = ReturnType<
  NonNullable<NativeStackNavigationOptions["unstable_headerRightItems"]>
>[number]
export type HeaderButton = Extract<HeaderItem, { type: "button" }>
/** An icon by the name Apple gives it. */
export type SFSymbol = Extract<
  NonNullable<HeaderButton["icon"]>,
  { type: "sfSymbol" }
>["name"]

/** The iPhone's own icon for each of ours, in its menus and its bars. */
const symbols = new Map<LucideIcon, SFSymbol>([
  [AppWindow, "macwindow"],
  [Archive, "archivebox"],
  [ArchiveRestore, "tray.and.arrow.up"],
  [ArrowRightLeft, "arrow.left.arrow.right"],
  [ArrowUpDown, "arrow.up.arrow.down"],
  [AtSign, "at"],
  [Bell, "bell"],
  [Bot, "sparkles"],
  [Camera, "camera"],
  [Check, "checkmark"],
  [Clock, "clock"],
  [Code, "chevron.left.forwardslash.chevron.right"],
  [Copy, "doc.on.doc"],
  [Database, "tablecells"],
  [Download, "arrow.down.to.line"],
  [ExternalLink, "arrow.up.right.square"],
  [Eye, "eye"],
  [FileText, "doc.text"],
  [Folder, "folder"],
  [FolderInput, "folder"],
  [FolderOpen, "folder"],
  [FolderPlus, "folder.badge.plus"],
  [History, "clock.arrow.circlepath"],
  [House, "house"],
  [Image, "photo"],
  [ImagePlus, "photo.on.rectangle"],
  [Infinite, "infinity"],
  [Info, "info.circle"],
  [Library, "books.vertical"],
  [Link, "link"],
  [ListChecks, "checklist"],
  [Maximize, "arrow.up.left.and.arrow.down.right"],
  [MessageSquarePlus, "plus.bubble"],
  [MessageSquareText, "text.bubble"],
  [MessagesSquare, "bubble.left.and.bubble.right"],
  [Paperclip, "paperclip"],
  [Pencil, "pencil"],
  [Pin, "pin"],
  [PinOff, "pin.slash"],
  [Plus, "plus"],
  [Presentation, "play.rectangle"],
  [Printer, "printer"],
  [Reply, "arrowshape.turn.up.left"],
  [RotateCcw, "arrow.counterclockwise"],
  [RotateCw, "arrow.clockwise"],
  [Search, "magnifyingglass"],
  [Send, "paperplane"],
  [Settings, "gearshape"],
  [Share, "square.and.arrow.up"],
  [ShareOut, "square.and.arrow.up"],
  [SlidersHorizontal, "slider.horizontal.3"],
  [Smile, "face.smiling"],
  [SquarePen, "square.and.pencil"],
  [StickyNote, "note.text"],
  [TextSelect, "selection.pin.in.out"],
  [Trash, "trash"],
  [TrashCan, "trash"],
  [Undo, "arrow.uturn.backward"],
  [Upload, "square.and.arrow.up.on.square"],
  [Users, "person.2"],
  [X, "xmark"],
])
export const symbolOf = (icon?: LucideIcon) => icon && symbols.get(icon)
