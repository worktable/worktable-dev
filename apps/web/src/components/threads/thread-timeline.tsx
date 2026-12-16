import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react"
import {
  MessageSquarePlus,
  ArrowDownIcon,
  CircleAlertIcon,
  CornerUpLeftIcon,
  RotateCwIcon,
  UserRoundIcon,
  UserRoundPlusIcon,
} from "lucide-react"
import type {
  ConversationIdentity,
  ParticipantRef,
  ThreadActivity,
  ThreadHeldTurn,
  ThreadLocation,
  ThreadMember,
  ThreadMessage,
  ThreadOpenAsk,
  ThreadPlace,
} from "@worktable/types"
import { markdownPlainText } from "@worktable/types"
import { Bubble, BubbleContent } from "@worktable/ui/components/bubble"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from "@worktable/ui/components/marker"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@worktable/ui/components/popover"
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from "@worktable/ui/components/message"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@worktable/ui/components/message-scroller"
import { Spinner } from "@worktable/ui/components/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@worktable/ui/components/tooltip"
import { cn } from "@worktable/ui/lib/utils"

import { useStableCallback } from "@/hooks/use-stable-callback"
import {
  beginsLocalCalendarDate,
  conversationIdentityDescription,
  deliveryPresentation,
  isCurrentAssignmentActivity,
  resolveMessageAuthor,
  threadExcerpt,
  visibleNonterminalActivityKeys,
  type ConversationIdentityOption,
} from "@/lib/thread-presentation"
import { MessageReactions, ReactButton } from "@/components/reactions"
import { useLoadedThreadBlocks } from "@/lib/thread-blocks"
import type { AddComment } from "./thread-feedback"
import { ThreadMarkdown, ThreadMarkdownProvider } from "./thread-markdown"
import chatStyles from "./thread-chat.css?inline"
import { ThreadParticipantAvatar } from "./thread-participant-avatar"
import { failureCounts, useWorkingMembers, waitingAsks } from "./chat-state"

// The chat look's styles come with this code rather than as a stylesheet of
// their own, which every page's entry would have to list. The app renders
// only in the browser, so they're in place before a thread first draws.
const chatStyleSheet =
  document.getElementById("thread-chat-styles") ??
  document.head.appendChild(
    Object.assign(document.createElement("style"), { id: "thread-chat-styles" })
  )
chatStyleSheet.textContent = chatStyles

const NO_ACTIVITIES: ThreadActivity[] = []

/**
 * The conversation's rhythm, one gap for each relation: messages a sender
 * sends together sit close, a new sender or a pause starts a group, and a
 * day starts with its date between two group gaps.
 */
const GROUPED_GAP = "mt-1"
const GROUP_GAP = "mt-4"
const NO_READERS: ThreadMember[] = []

type ScrollToMessageOptions = Parameters<
  ReturnType<typeof useMessageScroller>["scrollToMessage"]
>[1]

/** Scrolls to a message, rendering it first when it is not rendered yet. */
const JumpToMessageContext = createContext<
  (messageId: string, options?: ScrollToMessageOptions) => void
>(() => {})

interface ThreadTimelineProps {
  guestRows?: { id: string; at: number; node: ReactNode }[]
  threadId?: string
  location: ThreadLocation
  /** A message to open at instead of the newest, loading earlier ones if needed. */
  openAt?: string
  /** Names each opening, so the same message opened again is shown again. */
  openKey?: string
  messages: ThreadMessage[]
  members: ThreadMember[]
  identities: ConversationIdentity[]
  targetMembers: ParticipantRef[]
  targetIdentities: ConversationIdentityOption[]
  activities: ThreadActivity[]
  viewerMemberId: string
  viewerIdentityId?: string
  implicitResponseIdentityId?: string
  onReply: (messageId: string) => void
  onRespond: (messageId: string) => void
  onAssign: (messageId: string, identityId: string | null) => void
  /** Adds or takes away the viewer's emoji; absent when they can't react. */
  onReact?: (messageId: string, emoji: string, remove: boolean) => void
  hasOlder?: boolean
  loadingOlder?: boolean
  onLoadOlder?: () => void
  onLoadReplyTarget?: (messageId: string) => Promise<void>
  /**
   * Each member's place (preview). When present the thread reads as a chat:
   * read avatars, typing dots and a red ! on a failed ask, and no assignment
   * controls.
   */
  places?: ThreadPlace[]
  /** Who holds a turn in the thread now (preview). */
  turns?: ThreadHeldTurn[]
  /** The asks the thread still waits on: only their failures show (preview). */
  openAsks?: ThreadOpenAsk[]
  /**
   * Retries or withdraws a failed ask, resolving whether it did; absent for
   * a viewer who can't manage the thread, who sees only what happened.
   */
  onSettleFailed?: (
    messageId: string,
    identityId: string,
    action: "retry" | "withdraw"
  ) => Promise<boolean>
  onComment?: AddComment
  /** Opens Thread Info to see shared files, readers, and active agents. */
  onOpenInfo?: () => void
}

export type SettleFailedAsk = NonNullable<ThreadTimelineProps["onSettleFailed"]>

export function ThreadTimeline(props: ThreadTimelineProps) {
  // Links in messages resolve against the thread's location and mentions of
  // these names are highlighted; stable values keep them from re-rendering.
  const spaceId =
    props.location.kind === "space" ? props.location.spaceId : undefined
  const markdownLocation = useMemo<ThreadLocation>(
    () =>
      spaceId === undefined
        ? { kind: "worktable" }
        : { kind: "space", spaceId },
    [spaceId]
  )
  const mentionNames = useMemo(
    () => [...new Set(props.identities.map((identity) => identity.name))],
    [props.identities]
  )

  return (
    <TooltipProvider delay={600}>
      <ThreadMarkdownProvider
        threadId={props.threadId}
        location={markdownLocation}
        mentionNames={mentionNames}
      >
        <MessageScrollerProvider
          autoScroll
          // A chat opens at its newest message and stays there as messages
          // arrive; otherwise a thread opens at the last message that asks.
          defaultScrollPosition={props.places ? "end" : "last-anchor"}
          scrollPreviousItemPeek={0}
        >
          <ThreadConversation {...props} />
        </MessageScrollerProvider>
      </ThreadMarkdownProvider>
    </TooltipProvider>
  )
}

/**
 * A thread opens at its newest messages, so it renders only enough of them
 * to fill about two screens. Earlier messages render as the reader scrolls
 * toward them or jumps to one, and then stay rendered.
 */
const OPENING_SCREENS = 2
const OPENING_MESSAGES = 10
const EARLIER_SCREENS = 1.5
const EARLIER_MESSAGES = 5
/**
 * Messages rendered above one the thread opens at or the reader jumps to,
 * so there is always something to scroll up into.
 */
const CONTEXT_MESSAGES = 5

/**
 * A low estimate of a message's rendered height, so a range of messages
 * fills at least the screens it is meant to.
 */
function estimatedMessageHeight(message: ThreadMessage): number {
  let lines = 0
  for (const line of message.body.split("\n")) {
    lines += Math.max(1, Math.ceil(line.length / 100))
  }
  return 56 + 22 * lines
}

/** The first of the messages before `end` that fill `screens`. */
function startFilling(
  messages: ThreadMessage[],
  end: number,
  screens: number,
  minimum: number
): number {
  const height =
    (typeof window === "undefined" ? 900 : window.innerHeight) * screens
  let start = end
  let total = 0
  while (start > 0 && (total < height || end - start < minimum)) {
    start -= 1
    total += estimatedMessageHeight(messages[start]!)
  }
  return start
}

function openingStart(messages: ThreadMessage[]): number {
  let start = startFilling(
    messages,
    messages.length,
    OPENING_SCREENS,
    OPENING_MESSAGES
  )
  // The thread opens at its last message that asks for a reply when the
  // messages after it fill more than the screen, so render it and some
  // context above it.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]!.responseRequest !== undefined) {
      start = Math.min(start, Math.max(0, index - CONTEXT_MESSAGES))
      break
    }
  }
  return start
}

/**
 * Tooltips and image Full screen for a conversation, once a message with
 * code, a table or an image has brought them in.
 */
function ThreadReadingControls({
  frameRef,
}: {
  frameRef: RefObject<HTMLElement | null>
}) {
  const blocks = useLoadedThreadBlocks()
  if (!blocks) return null
  return (
    <>
      <blocks.DataTooltips rootRef={frameRef} />
      <blocks.ImageViewControl frameRef={frameRef} openOnClick />
    </>
  )
}

function ThreadConversation({
  guestRows,
  messages,
  members,
  identities,
  targetMembers,
  targetIdentities,
  activities,
  viewerMemberId,
  viewerIdentityId,
  implicitResponseIdentityId,
  onReply,
  onRespond,
  onAssign,
  onReact,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  onLoadReplyTarget,
  openAt,
  openKey,
  places,
  turns,
  openAsks,
  onSettleFailed,
  onComment,
  onOpenInfo,
}: ThreadTimelineProps) {
  const { scrollToMessage, scrollToEnd } = useMessageScroller()
  const chat = places !== undefined
  // Messages newer than these arrived while the thread was open: they grow in.
  const [newestAtOpen] = useState(() => messages.at(-1)?.sequence ?? 0)
  // The first rendered message, by id so loading earlier pages or receiving
  // new messages keeps it; null renders every message.
  const [renderFrom, setRenderFrom] = useState<string | null>(() => {
    const start = openingStart(messages)
    return start > 0 ? messages[start]!.id : null
  })
  // The messages the thread opens with lay out at their real size before the
  // first paint, so the opening position is right the first time. With
  // estimated sizes the scroller placed the thread, the real sizes arrived a
  // frame later, and it had to place it again, two or three times over.
  const [openedWith] = useState(
    () => new Set(messages.slice(openingStart(messages)).map(({ id }) => id))
  )
  const firstRendered =
    renderFrom === null
      ? 0
      : Math.max(
          0,
          messages.findIndex((message) => message.id === renderFrom)
        )
  const renderFromIndex = (index: number) =>
    setRenderFrom(index > 0 ? messages[index]!.id : null)

  const viewportRef = useRef<HTMLDivElement>(null)
  const showingEarlier = useRef(false)
  const pendingJump = useRef<{
    messageId: string
    options?: ScrollToMessageOptions
  } | null>(null)

  const showEarlierNearTop = useStableCallback(() => {
    const viewport = viewportRef.current
    if (!viewport || firstRendered === 0 || showingEarlier.current) return
    if (viewport.scrollTop > viewport.clientHeight) return
    showingEarlier.current = true
    renderFromIndex(
      startFilling(messages, firstRendered, EARLIER_SCREENS, EARLIER_MESSAGES)
    )
  })

  const jumpToMessage = useStableCallback(
    (messageId: string, options?: ScrollToMessageOptions) => {
      if (scrollToMessage(messageId, options)) return
      const index = messages.findIndex((message) => message.id === messageId)
      if (index < 0 || index >= firstRendered) return
      pendingJump.current = { messageId, options }
      renderFromIndex(Math.max(0, index - CONTEXT_MESSAGES))
    }
  )

  useLayoutEffect(() => {
    showingEarlier.current = false
    const viewport = viewportRef.current
    // Messages that do not fill the screen cannot be scrolled toward the
    // earlier ones, so render those too, before this paints. The estimates
    // make this rare.
    if (
      viewport &&
      firstRendered > 0 &&
      viewport.clientHeight > 0 &&
      viewport.scrollHeight <= viewport.clientHeight
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- measured layout
      setRenderFrom(null)
      return
    }
    const jump = pendingJump.current
    if (!jump) return
    pendingJump.current = null
    // After the scroller keeps the reading position for the added messages.
    requestAnimationFrame(() => scrollToMessage(jump.messageId, jump.options))
  }, [firstRendered, scrollToMessage])

  const activityByMessage = useMemo(() => {
    const grouped = new Map<string, ThreadActivity[]>()
    for (const activity of activities) {
      grouped.set(activity.messageId, [
        ...(grouped.get(activity.messageId) ?? []),
        activity,
      ])
    }
    return grouped
  }, [activities])
  const visibleNonterminalKeys = useMemo(
    () => visibleNonterminalActivityKeys(activities),
    [activities]
  )
  const messagesById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages]
  )
  // Each member shows under the newest message they have read, unless they
  // wrote it; the viewer never sees their own.
  const readersByMessage = useMemo(() => {
    const readers = new Map<string, ThreadMember[]>()
    if (!places) return readers
    for (const place of places) {
      if (place.memberId === viewerMemberId) continue
      const member = members.find(
        (candidate) => candidate.id === place.memberId
      )
      if (!member) continue
      let read: ThreadMessage | undefined
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index]!.sequence <= place.sequence) {
          read = messages[index]
          break
        }
      }
      if (!read || read.authorMemberId === member.id) continue
      readers.set(read.id, [...(readers.get(read.id) ?? []), member])
    }
    return readers
  }, [members, messages, places, viewerMemberId])
  const canSettle = Boolean(onSettleFailed)
  const settleFailed = useStableCallback(
    (messageId: string, identityId: string, action: "retry" | "withdraw") =>
      onSettleFailed?.(messageId, identityId, action) ?? Promise.resolve(false)
  )
  // A failure counts while its ask still waits; one reassigned, answered or
  // withdrawn since is over.
  const waiting = useMemo(() => waitingAsks(openAsks), [openAsks])
  const comment = useStableCallback((message: ThreadMessage, quote: string) =>
    onComment?.(message, quote)
  )
  const canComment = Boolean(onComment)
  const canOpenInfo = Boolean(onOpenInfo)
  const openInfo = useStableCallback(() => onOpenInfo?.())

  // When the conversation's viewport shrinks, as when a phone's keyboard
  // opens, or its content changes, a reader at the newest message stays there.
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || !chat) return
    let atEnd = true
    const measure = () => {
      atEnd =
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24
    }
    // Content that grows or shrinks at the end, as rows open and close,
    // keeps a reader there: this runs after layout and before paint, so the
    // conversation never shows a frame off its end.
    const observer = new ResizeObserver(() => {
      if (atEnd) viewport.scrollTop = viewport.scrollHeight
      measure()
    })
    viewport.addEventListener("scroll", measure, { passive: true })
    observer.observe(viewport)
    const content = viewport.querySelector(
      '[data-slot="message-scroller-content"]'
    )
    if (content) observer.observe(content)
    measure()
    return () => {
      observer.disconnect()
      viewport.removeEventListener("scroll", measure)
    }
  }, [chat])

  // In a chat, what the reader sends scrolls into view, wherever they were.
  const newest = messages.at(-1)
  const newestOwn = newest?.authorMemberId === viewerMemberId
  const seenNewest = useRef(newest?.id)
  useEffect(() => {
    if (!newest || seenNewest.current === newest.id) return
    seenNewest.current = newest.id
    if (!chat || !newestOwn) return
    // A native smooth scroll: the reader sees the way down, not a cut.
    requestAnimationFrame(() => {
      const viewport = viewportRef.current
      if (!viewport) return scrollToEnd()
      viewport.scrollTo({
        top: viewport.scrollHeight,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      })
    })
  }, [chat, newest, newestOwn, scrollToEnd])
  // Rows are memoized and the rendered list is too: the view re-renders on
  // every keystroke in the composer. Give them stable props.
  const reply = useStableCallback(onReply)
  const respond = useStableCallback(onRespond)
  const assign = useStableCallback(onAssign)
  const canReact = Boolean(onReact)
  const react = useStableCallback(
    (messageId: string, emoji: string, remove: boolean) =>
      onReact?.(messageId, emoji, remove)
  )
  const loadOlder = useStableCallback(() => onLoadOlder?.())
  const canLoadOlder = Boolean(onLoadOlder)
  const canLoadReplyTarget = Boolean(onLoadReplyTarget)
  const loadReplyTarget = useStableCallback((messageId: string) =>
    onLoadReplyTarget ? onLoadReplyTarget(messageId) : Promise.resolve()
  )

  // A thread a search opened at one of its messages shows that message, as
  // a reply's quote does when it is followed. Messages away from the screen
  // take an estimated height until they are drawn, so the first scroll lands
  // near it; it is centred again until it stays.
  const openedAt = useRef<string | null>(null)
  const centreOn = useStableCallback((messageId: string, opening: string) => {
    const attempt = (tries: number) => {
      jumpToMessage(messageId, { align: "center" })
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          // A later opening, or leaving the thread, ends this one.
          if (openedAt.current !== opening) return
          const viewport = viewportRef.current
          const target = viewport?.querySelector(
            `[data-message-id="${CSS.escape(messageId)}"]`
          )
          if (!viewport || tries <= 1) return
          if (target) {
            const shown = viewport.getBoundingClientRect()
            const at = target.getBoundingClientRect()
            const off = at.top + at.height / 2 - (shown.top + shown.height / 2)
            if (Math.abs(off) <= 8) return
          }
          attempt(tries - 1)
        })
      )
    }
    attempt(10)
  })
  useEffect(() => {
    if (!openAt) {
      // The thread was opened again without a message: nothing pending
      // jumps, and the same message can be opened once more.
      openedAt.current = null
      return
    }
    const opening = `${openAt}\0${openKey ?? ""}`
    if (openedAt.current === opening) return
    openedAt.current = opening
    const loaded = messages.some((message) => message.id === openAt)
    void (loaded ? Promise.resolve() : loadReplyTarget(openAt)).then(() =>
      requestAnimationFrame(() => {
        if (openedAt.current === opening) centreOn(openAt, opening)
      })
    )
  }, [openAt, openKey, messages, loadReplyTarget, centreOn])
  useEffect(
    () => () => {
      openedAt.current = null
    },
    []
  )

  const items = useMemo(() => {
    const rows: ReactNode[] = []
    if (firstRendered === 0 && hasOlder && canLoadOlder) {
      rows.push(
        <MessageScrollerItem key="load-older" eager className="text-center">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loadingOlder}
            onClick={loadOlder}
          >
            {loadingOlder ? <Spinner decorative /> : null}
            Load earlier messages
          </Button>
        </MessageScrollerItem>
      )
    }
    let guestIndex = 0
    const insertGuests = (until: number) => {
      while (guestRows?.[guestIndex] && guestRows[guestIndex]!.at < until) {
        const row = guestRows[guestIndex++]!
        rows.push(
          <MessageScrollerItem key={"guest:" + row.id} eager>
            {row.node}
          </MessageScrollerItem>
        )
      }
    }
    for (let index = firstRendered; index < messages.length; index += 1) {
      insertGuests(Date.parse(messages[index]!.createdAt))
      const message = messages[index]!
      const previous = messages[index - 1]
      const startsDate = beginsLocalCalendarDate(
        message.createdAt,
        previous?.createdAt
      )
      const groupedWithPrevious = canGroupMessages(
        previous,
        message,
        startsDate,
        chat
      )
      const messageActivities = activityByMessage.get(message.id) ?? []
      const visibleActivities = messageActivities.filter((activity) => {
        const recipient = members.find(
          (member) => member.id === activity.participantId
        )
        if (recipient?.kind !== "agent") return false
        // A chat shows only a failure, of any ask the message made; the
        // typing row shows the rest.
        if (chat) {
          return failureCounts(activity, waiting)
        }
        return (
          isCurrentAssignmentActivity(message, activity) &&
          (activity.state === "failed" ||
            visibleNonterminalKeys.has(
              `${activity.messageId}:${activity.identityId ?? activity.participantId}`
            ))
        )
      })
      if (startsDate) {
        rows.push(
          <MessageScrollerItem
            key={`date:${message.id}`}
            eager
            className={rows.length === 0 ? undefined : GROUP_GAP}
          >
            <Marker variant="separator" className="text-xs font-normal">
              <MarkerContent>
                {formatThreadDate(message.createdAt)}
              </MarkerContent>
            </Marker>
          </MessageScrollerItem>
        )
      }
      rows.push(
        <MessageScrollerItem
          key={message.id}
          id={`thread-message-${message.id}`}
          messageId={message.id}
          // A chat stays at its newest message; a thread scrolls each new
          // ask to the top.
          scrollAnchor={!chat && message.responseRequest !== undefined}
          // An arrival lays out at its real size at once: a placeholder size
          // that corrects itself a frame later is a jump.
          eager={
            openedWith.has(message.id) ||
            (chat && message.sequence > newestAtOpen)
          }
          className={
            rows.length === 0
              ? undefined
              : groupedWithPrevious
                ? GROUPED_GAP
                : GROUP_GAP
          }
        >
          <Arrival live={chat && message.sequence > newestAtOpen}>
            <ThreadMessageRow
              message={message}
              replyTarget={
                message.inReplyTo
                  ? messagesById.get(message.inReplyTo)
                  : undefined
              }
              members={members}
              identities={identities}
              targetMembers={targetMembers}
              targetIdentities={targetIdentities}
              viewerMemberId={viewerMemberId}
              viewerIdentityId={viewerIdentityId}
              implicitResponseIdentityId={implicitResponseIdentityId}
              activities={
                visibleActivities.length > 0 ? visibleActivities : NO_ACTIVITIES
              }
              groupedWithPrevious={groupedWithPrevious}
              followsReplyTarget={
                message.inReplyTo !== undefined &&
                message.inReplyTo === previous?.id
              }
              onReply={reply}
              onRespond={respond}
              onAssign={assign}
              onReact={canReact ? react : undefined}
              onLoadReplyTarget={
                canLoadReplyTarget ? loadReplyTarget : undefined
              }
              chat={chat}
              readers={readersByMessage.get(message.id) ?? NO_READERS}
              onSettleFailed={canSettle ? settleFailed : undefined}
              onComment={canComment ? comment : undefined}
              onOpenInfo={canOpenInfo ? openInfo : undefined}
            />
          </Arrival>
        </MessageScrollerItem>
      )
    }
    insertGuests(Infinity)
    return rows
  }, [
    guestRows,
    activityByMessage,
    canComment,
    comment,
    chat,
    newestAtOpen,
    readersByMessage,
    settleFailed,
    canSettle,
    waiting,
    canOpenInfo,
    openInfo,
    assign,
    canReact,
    react,
    canLoadOlder,
    canLoadReplyTarget,
    firstRendered,
    hasOlder,
    identities,
    implicitResponseIdentityId,
    loadOlder,
    loadReplyTarget,
    loadingOlder,
    members,
    messages,
    messagesById,
    openedWith,
    reply,
    respond,
    targetIdentities,
    targetMembers,
    viewerIdentityId,
    viewerMemberId,
    visibleNonterminalKeys,
  ])

  return (
    <JumpToMessageContext.Provider value={jumpToMessage}>
      <MessageScroller>
        <MessageScrollerViewport
          ref={viewportRef}
          aria-label="Thread conversation"
          data-perf="thread-conversation"
          fade="bottom"
          className="focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none focus-visible:ring-inset"
          onScroll={showEarlierNearTop}
        >
          <ThreadReadingControls frameRef={viewportRef} />
          <MessageScrollerContent
            className={cn(
              "mx-auto w-full max-w-3xl gap-0 px-4 py-4 sm:px-6 sm:py-6",
              // A short chat sits on its composer, as chat apps do.
              chat && "justify-end"
            )}
          >
            {items}
            {chat && turns ? (
              <TypingRows
                onOpenInfo={openInfo}
                turns={turns}
                members={members}
                viewerMemberId={viewerMemberId}
                first={items.length === 0}
                answeredBy={
                  newest && newest.sequence > newestAtOpen
                    ? newest.authorMemberId
                    : undefined
                }
              />
            ) : null}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <Tooltip>
          <TooltipTrigger
            render={
              <MessageScrollerButton
                direction="end"
                size="icon-lg"
                variant="ghost"
                className="size-11 rounded-full bg-popover p-0 shadow-[var(--overlay-floating-shadow)]"
                aria-label="Jump to latest"
              />
            }
          >
            <ArrowDownIcon />
          </TooltipTrigger>
          <TooltipContent>Jump to latest</TooltipContent>
        </Tooltip>
      </MessageScroller>
    </JumpToMessageContext.Provider>
  )
}

const ThreadMessageRow = memo(function ThreadMessageRow({
  message,
  replyTarget,
  members,
  identities,
  targetMembers,
  targetIdentities,
  viewerMemberId,
  viewerIdentityId,
  implicitResponseIdentityId,
  activities,
  groupedWithPrevious,
  followsReplyTarget,
  onReply,
  onRespond,
  onAssign,
  onReact,
  onLoadReplyTarget,
  chat,
  readers,
  onSettleFailed,
  onComment,
  onOpenInfo,
}: {
  message: ThreadMessage
  replyTarget: ThreadMessage | undefined
  members: ThreadMember[]
  identities: ConversationIdentity[]
  targetMembers: ParticipantRef[]
  targetIdentities: ConversationIdentityOption[]
  viewerMemberId: string
  viewerIdentityId?: string
  implicitResponseIdentityId?: string
  activities: ThreadActivity[]
  groupedWithPrevious: boolean
  /** The message it replies to is the one right above, so quoting it adds nothing. */
  followsReplyTarget: boolean
  onReply: (messageId: string) => void
  onRespond: (messageId: string) => void
  onAssign: (messageId: string, identityId: string | null) => void
  onReact?: (messageId: string, emoji: string, remove: boolean) => void
  onLoadReplyTarget?: (messageId: string) => Promise<void>
  /** The chat look (preview): no assignment controls or labels. */
  chat: boolean
  /** Members whose place is this message. */
  readers: ThreadMember[]
  onSettleFailed?: SettleFailedAsk
  onComment?: AddComment
  /** Opens Thread Info from the read avatars. */
  onOpenInfo?: () => void
}) {
  const own =
    !message.guestDelivery && message.authorMemberId === viewerMemberId
  const react = onReact
    ? (emoji: string, remove: boolean) => onReact(message.id, emoji, remove)
    : undefined
  const reactButton = react ? (
    <ReactButton
      reactions={message.reactions}
      selfId={viewerMemberId}
      onReact={react}
      className={REVEAL}
    />
  ) : null
  const author = resolveMessageAuthor(members, identities, message)
  const authorIdentity = identities.find(
    (identity) => identity.id === message.authorIdentityId
  )
  const authorLabel = message.guestDelivery
    ? message.guestDelivery.name + " · Guest"
    : own && authorIdentity?.default
      ? "You"
      : (author?.name ?? "Unknown participant")
  const hideOwnDefaultAuthorLabel = own && authorIdentity?.default === true
  const replyAuthor = replyTarget
    ? identities.find(
        (identity) => identity.id === replyTarget.authorIdentityId
      )
    : undefined
  const replyAuthorName =
    replyTarget?.authorMemberId === viewerMemberId
      ? replyAuthor?.default
        ? "You"
        : replyAuthor?.name
      : replyAuthor?.name
  const responseIdentityId =
    message.responseRequest?.status === "open" &&
    message.responseRequest.identityId === viewerIdentityId
      ? message.responseRequest.identityId
      : undefined
  const canRespond = responseIdentityId !== undefined
  const requestedNames = (() => {
    const request = message.responseRequest
    if (request?.status !== "open") return []
    const identity = identities.find(
      (candidate) => candidate.id === request.identityId
    )
    return identity ? [identity.name] : []
  })()
  const directAgentAssignmentIsImplicit =
    implicitResponseIdentityId !== undefined &&
    message.responseRequest?.status === "open" &&
    message.responseRequest.identityId === implicitResponseIdentityId
  const visibleActivities = activities.filter(
    (activity) =>
      !(
        directAgentAssignmentIsImplicit &&
        activity.state === "queued" &&
        activity.attempts === 0
      )
  )
  const showNamedAssignment =
    !chat &&
    !directAgentAssignmentIsImplicit &&
    requestedNames.length > 0 &&
    visibleActivities.length === 0
  const hasStatus = chat
    ? visibleActivities.length > 0 || readers.length > 0
    : canRespond || showNamedAssignment || visibleActivities.length > 0
  const assignableIdentities = targetIdentities.filter(
    (identity) => identity.id !== message.authorIdentityId
  )
  const hasOpenAssignment = message.responseRequest?.status === "open"

  // On a touch screen a tap on the message shows its time and actions, which
  // a pointer gets by hovering; a tap anywhere else hides them again.
  const [active, setActive] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLSpanElement>(null)
  // A tap shows your own message's actions where they cover no other text.
  useLayoutEffect(() => {
    const pill = actionsRef.current
    if (!own || !active || !pill) return
    placeOwnActions(pill)
    return () => {
      for (const side of [
        "top",
        "right",
        "left",
        "bottom",
        "margin",
        "transform",
      ])
        pill.style.removeProperty(side)
    }
  }, [own, active])
  useEffect(() => {
    if (!active) return
    const hide = (event: PointerEvent) => {
      if (!rowRef.current?.contains(event.target as Node)) setActive(false)
    }
    document.addEventListener("pointerdown", hide)
    return () => document.removeEventListener("pointerdown", hide)
  }, [active])
  const toggleOnTap = (event: { target: EventTarget }) => {
    if (!window.matchMedia("(hover: none)").matches) return
    const target = event.target as HTMLElement
    if (
      target.closest("a,button,input,textarea,[role=button],[data-popup-open]")
    )
      return
    setActive((current) => !current)
  }
  const showsHeader = !own && !groupedWithPrevious
  const actions = (
    <MessageActions
      ref={actionsRef}
      // Your own: beside the bubble; a phone has no room there, so above it,
      // over the bubble's top padding and clear of its text.
      className={
        own
          ? "max-sm:top-auto max-sm:bottom-full max-sm:-mb-2 sm:end-full sm:top-0.5 sm:me-1"
          : undefined
      }
    >
      {own ? (
        <MessageTime iso={message.createdAt} className={cn(REVEAL, "ps-2")} />
      ) : null}
      {reactButton}
      {onComment && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Comment on message"
                className={cn("rounded-full", REVEAL)}
                onClick={() =>
                  onComment(
                    message,
                    markdownPlainText(message.body).trim() || message.body
                  )
                }
              />
            }
          >
            <MessageSquarePlus />
          </TooltipTrigger>
          <TooltipContent>Comment on message</TooltipContent>
        </Tooltip>
      )}
      <ThreadMessageAction
        canRespond={canRespond}
        responseIdentityId={responseIdentityId}
        messageId={message.id}
        onReply={onReply}
        onRespond={onRespond}
      />
      {own && !chat ? (
        <ThreadMessageAssignment
          messageId={message.id}
          identities={assignableIdentities}
          members={targetMembers}
          value={message.responseRequest?.identityId}
          disabled={message.responseRequest?.status === "responded"}
          revealOnMessageHover={!hasOpenAssignment}
          onAssign={onAssign}
        />
      ) : null}
    </MessageActions>
  )

  return (
    <Message
      ref={rowRef}
      align={own ? "end" : "start"}
      data-active={active || undefined}
      className="gap-2.5"
      onClick={toggleOnTap}
    >
      {!own ? (
        <MessageAvatar className="size-7 min-w-7 self-start overflow-visible bg-transparent group-has-data-[slot=message-footer]/message:translate-y-0">
          {showsHeader ? (
            <ThreadParticipantAvatar participant={author} className="size-7" />
          ) : (
            // A grouped message keeps its time in the avatar's place.
            <MessageTime
              iso={message.createdAt}
              className={cn(REVEAL, "text-[0.6875rem]")}
            />
          )}
        </MessageAvatar>
      ) : null}
      <MessageContent
        className={cn(
          "relative gap-0",
          own ? "max-w-[85%] sm:max-w-[75%]" : "w-full"
        )}
      >
        {own ? null : actions}
        {showsHeader ? (
          // Name and time share a baseline, on a line as tall as the avatar.
          <MessageHeader className="items-baseline gap-2 px-0">
            <span className="truncate text-[0.9375rem] leading-7 font-medium text-foreground">
              {authorLabel}
            </span>
            <MessageTime iso={message.createdAt} />
          </MessageHeader>
        ) : own ? (
          hideOwnDefaultAuthorLabel ? (
            <span className="sr-only">You</span>
          ) : (
            // Speaking as another of the viewer's identities: say which.
            <MessageHeader className="h-6 justify-end px-0">
              <span className="truncate text-xs font-medium text-foreground">
                {authorLabel}
              </span>
            </MessageHeader>
          )
        ) : null}
        <div
          className={cn(
            "relative flex max-w-full min-w-0 flex-col",
            own && "self-end"
          )}
        >
          {own ? actions : null}
          <Bubble
            align={own ? "end" : "start"}
            variant={own ? "secondary" : "ghost"}
            className={own ? "max-w-full" : "w-full max-w-full"}
          >
            <BubbleContent className={own ? "px-3.5 py-2" : "w-full"}>
              {message.inReplyTo && !followsReplyTarget ? (
                <ReplyContext
                  targetId={message.inReplyTo}
                  target={replyTarget}
                  authorName={replyAuthorName}
                  own={own}
                  onLoadTarget={onLoadReplyTarget}
                />
              ) : null}
              {message.guestDelivery ? (
                <details className="text-sm">
                  <summary className="cursor-pointer text-muted-foreground">
                    {message.guestDelivery.reviewer
                      ? "Sent by " + message.guestDelivery.reviewer
                      : "Sent directly to agent"}
                  </summary>
                  <ThreadMarkdown messageId={message.id} body={message.body} />
                </details>
              ) : (
                <ThreadMarkdown messageId={message.id} body={message.body} />
              )}
            </BubbleContent>
          </Bubble>
        </div>
        <MessageReactions
          reactions={message.reactions}
          selfId={viewerMemberId}
          onReact={react}
          className={cn("mt-1", own && "justify-end")}
        />
        {chat ? (
          // The row of read avatars and failures opens and closes in place,
          // so lines don't shift when an avatar moves on or a ! appears.
          <div
            className="thread-presence"
            data-closed={hasStatus ? undefined : ""}
          >
            <div>
              <div className={cn("flex pt-1", own && "justify-end")}>
                <MessageFooter className="h-6 w-fit items-center gap-1 px-0 py-0.5">
                  {visibleActivities.map((activity) => (
                    <FailedAskMark
                      key={`${activity.messageId}:${activity.identityId ?? activity.participantId}`}
                      activity={activity}
                      participantName={
                        identities.find(
                          (identity) => identity.id === activity.identityId
                        )?.name ??
                        members.find(
                          (member) => member.id === activity.participantId
                        )?.name ??
                        "The agent"
                      }
                      onSettle={onSettleFailed}
                    />
                  ))}
                  {readers.length > 0 ? (
                    <ReadAvatars readers={readers} onOpen={onOpenInfo} />
                  ) : null}
                </MessageFooter>
              </div>
            </div>
          </div>
        ) : hasStatus ? (
          <MessageFooter
            className={cn(
              "mt-1.5 w-fit flex-col items-start gap-1 px-0",
              own && "items-end text-end"
            )}
          >
            <div
              className={cn(
                "flex min-w-0 flex-col gap-1 text-xs text-muted-foreground",
                own && "items-end"
              )}
            >
              {canRespond ? (
                <ThreadMessageStatus
                  kind="assigned"
                  label="Assigned to you"
                  emphasized
                />
              ) : showNamedAssignment ? (
                <ThreadMessageStatus
                  kind="assigned"
                  label={`Assigned to ${formatNames(requestedNames)}`}
                />
              ) : null}
              {visibleActivities.map((activity) => (
                <ThreadActivityMarker
                  key={`${activity.messageId}:${activity.identityId ?? activity.participantId}`}
                  activity={activity}
                  participantName={
                    identities.find(
                      (identity) => identity.id === activity.identityId
                    )?.name ??
                    members.find(
                      (member) => member.id === activity.participantId
                    )?.name ??
                    "The recipient"
                  }
                />
              ))}
            </div>
          </MessageFooter>
        ) : null}
      </MessageContent>
    </Message>
  )
})

/**
 * What a pointer finds by hovering a message, and a tap shows on a touch
 * screen: hidden until then, and kept while one of its menus is open.
 */
const REVEAL = "message-reveal"

/**
 * A message that arrived while the thread was open grows in, so what is
 * below it, or the conversation pinned to its end, moves smoothly.
 */
function Arrival({ live, children }: { live: boolean; children: ReactNode }) {
  const [entering, setEntering] = useState(live)
  return (
    <div
      className={entering ? "thread-enter" : undefined}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setEntering(false)
      }}
    >
      <div className={entering ? "min-h-0 overflow-hidden" : undefined}>
        {children}
      </div>
    </div>
  )
}

/**
 * A message's actions float at its top end, on a pill while the message is
 * hovered or tapped, so they take no room from its name line or text.
 */
function MessageActions({
  ref,
  className,
  children,
}: {
  ref?: Ref<HTMLSpanElement>
  className?: string
  children: ReactNode
}) {
  return (
    <span
      ref={ref}
      className={cn(
        "message-floating absolute end-0 top-0 z-10 flex w-max items-center gap-0.5 whitespace-nowrap",
        className
      )}
    >
      {children}
    </span>
  )
}

/**
 * Places a tapped message's actions, on a phone, against its bubble: beside
 * it when they fit, as on a wide screen; otherwise above it, or below it,
 * 8px clear of the text around it, at its right or left edge; failing all
 * of those, over the bubble's top corner, low enough to stay clear of the
 * row above.
 */
function placeOwnActions(pill: HTMLElement) {
  const bubble = pill.parentElement
  const item = pill.closest('[data-slot="message-scroller-item"]')
  const content = pill.closest('[data-slot="message-scroller-content"]')
  if (!bubble || !item || !content) return
  const gap = 8
  const box = bubble.getBoundingClientRect()
  const { width, height } = pill.getBoundingClientRect()
  const start =
    content.getBoundingClientRect().left +
    parseFloat(getComputedStyle(content).paddingLeft)
  const place = (top: number, right: number | null) =>
    Object.assign(pill.style, {
      top: `${top}px`,
      right: right === null ? "auto" : `${right}px`,
      left: right === null ? "0" : "auto",
      bottom: "auto",
      margin: "0",
      transform: "none",
    })
  if (box.left - width - gap >= start) {
    // Centred on the first line, as on a wide screen.
    place((Math.min(box.height, 40) - height) / 2, box.width + 4)
    return
  }
  // The text the pill could cover: the rows above and below, and what sits
  // around the bubble in its own row.
  const text: DOMRect[] = []
  for (const root of [
    item.previousElementSibling,
    item,
    item.nextElementSibling,
  ]) {
    if (!root) continue
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (
        bubble.contains(node) ||
        // Actions, times that show only on hover or tap, and labels only a
        // screen reader reads.
        node.parentElement?.closest(
          ".message-reveal, .message-floating, .sr-only"
        ) ||
        !node.textContent?.trim()
      )
        continue
      const range = document.createRange()
      range.selectNodeContents(node)
      text.push(...range.getClientRects())
    }
  }
  const clear = (left: number) => {
    let above = -Infinity
    let below = Infinity
    for (const rect of text) {
      if (rect.right <= left || rect.left >= left + width) continue
      if (rect.bottom <= box.top) above = Math.max(above, rect.bottom)
      else if (rect.top >= box.bottom) below = Math.min(below, rect.top)
    }
    return { above, below }
  }
  const atRight = clear(box.right - width)
  const atLeft = clear(box.left)
  const fitsAbove = (edge: { above: number }) =>
    box.top + gap - height >= edge.above + gap
  const fitsBelow = (edge: { below: number }) =>
    box.bottom - gap + height <= edge.below - gap
  if (fitsAbove(atRight)) place(gap - height, 0)
  else if (fitsAbove(atLeft)) place(gap - height, null)
  else if (fitsBelow(atRight)) place(box.height - gap, 0)
  else if (fitsBelow(atLeft)) place(box.height - gap, null)
  else place(atRight.above + gap - box.top, 0)
}

/**
 * A small red ! on a message an agent took and didn't finish. It opens one
 * line on what happened, with Retry and Withdraw.
 */
function FailedAskMark({
  activity,
  participantName,
  onSettle,
}: {
  activity: ThreadActivity
  participantName: string
  /** Absent for a viewer who can't manage the thread. */
  onSettle?: SettleFailedAsk
}) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<"retry" | "withdraw" | null>(null)
  const identityId = activity.identityId
  // It closes once Retry or Withdraw went through; one that didn't stays
  // open to try again.
  const settle = (action: "retry" | "withdraw") => {
    if (!identityId || !onSettle) return
    setPending(action)
    void onSettle(activity.messageId, identityId, action)
      .then((settled) => {
        if (settled) setOpen(false)
      })
      .finally(() => setPending(null))
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            // As tall as a read avatar, so the row keeps its height; the tap
            // area reaches past it.
            className="thread-fade-in relative size-5 rounded-full text-destructive after:absolute after:-inset-2.5 hover:text-destructive aria-expanded:text-destructive [&_svg]:size-4"
            aria-label={`${participantName} didn't finish`}
          />
        }
      >
        <CircleAlertIcon />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64">
        <p className="leading-5">
          {deliveryPresentation(activity, participantName).label}
        </p>
        {onSettle ? (
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending !== null || !identityId}
              onClick={() => settle("withdraw")}
            >
              {pending === "withdraw" ? <Spinner decorative /> : null}
              Withdraw
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending !== null || !identityId}
              onClick={() => settle("retry")}
            >
              {pending === "retry" ? <Spinner decorative /> : null}
              Retry
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

const READERS_SHOWN = 4

/**
 * The members who have read up to a message, as small avatars. A tap opens
 * Thread Info, where each member's place is spelled out.
 */
function ReadAvatars({
  readers,
  onOpen,
}: {
  readers: ThreadMember[]
  onOpen?: () => void
}) {
  const names = formatNames(readers.map((reader) => reader.name))
  const more = readers.length - READERS_SHOWN
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          onOpen ? (
            <button
              type="button"
              aria-label={`Read by ${names}`}
              onClick={onOpen}
              className="flex h-5 items-center -space-x-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          ) : (
            <span
              role="img"
              aria-label={`Read by ${names}`}
              className="flex h-5 items-center -space-x-1"
            />
          )
        }
      >
        {readers.slice(0, READERS_SHOWN).map((reader) => (
          // A reader who moves on fades in under the next message.
          <span key={reader.id} className="thread-fade-in inline-flex">
            <ThreadParticipantAvatar
              participant={reader}
              className="size-5 rounded-full text-[9px] leading-none ring-2 ring-background"
            />
          </span>
        ))}
        {more > 0 ? (
          <span className="ps-1.5 text-xs text-muted-foreground tabular-nums">
            +{more}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipContent>Read by {names}</TooltipContent>
    </Tooltip>
  )
}

/**
 * One row per agent holding its turn in the thread: its avatar and three
 * dots. A hold that runs out without word disappears when it does.
 */
function TypingRows({
  onOpenInfo,
  turns,
  members,
  viewerMemberId,
  first,
  answeredBy,
}: {
  turns: ThreadHeldTurn[]
  members: ThreadMember[]
  viewerMemberId: string
  onOpenInfo: () => void
  /** Nothing above it in the conversation. */
  first: boolean
  /** Who wrote the message that arrived last, if one arrived while open. */
  answeredBy?: string
}) {
  const working = useWorkingMembers(turns)
  // Every agent keeps its row, open while it holds a turn: a row that opens
  // grows in, and one that closes collapses, so nothing below it jumps.
  const agents = members.filter(
    (member) => member.kind === "agent" && member.id !== viewerMemberId
  )
  return agents.map((member, index) => {
    const open = working.has(member.id)
    // Each row is its own sender: the group gap, kept while it closes.
    const gap = index === 0 && first ? "" : "pt-4"
    return (
      <MessageScrollerItem
        key={`typing:${member.id}`}
        eager
        className="thread-presence"
        data-closed={open ? undefined : ""}
        // A row whose agent just answered gives way to its message at once;
        // one that ended quietly waits a moment for a message on its way.
        data-answered={!open && answeredBy === member.id ? "" : undefined}
        aria-hidden={open ? undefined : true}
      >
        <div>
          <div className={gap}>
            <Message align="start" className="gap-2.5">
              <button
                type="button"
                aria-label={`Show ${member.name}’s progress`}
                disabled={!open}
                onClick={onOpenInfo}
                className="relative flex items-center gap-2.5 rounded-full after:absolute after:-inset-2 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ThreadParticipantAvatar
                  participant={member}
                  className="size-7"
                />
                <span
                  role={open ? "status" : undefined}
                  aria-label={open ? `${member.name} is working` : undefined}
                  className="typing-dots flex h-7 items-center gap-1 text-muted-foreground"
                >
                  <span className="size-1.5 rounded-full bg-current" />
                  <span className="size-1.5 rounded-full bg-current" />
                  <span className="size-1.5 rounded-full bg-current" />
                </span>
              </button>
            </Message>
          </div>
        </div>
      </MessageScrollerItem>
    )
  })
}

function ThreadMessageAssignment({
  messageId,
  identities,
  members,
  value,
  disabled,
  revealOnMessageHover = true,
  onAssign,
}: {
  messageId: string
  identities: ConversationIdentityOption[]
  members: ParticipantRef[]
  value?: string
  disabled: boolean
  revealOnMessageHover?: boolean
  onAssign: (messageId: string, identityId: string | null) => void
}) {
  const selected = identities.find((identity) => identity.id === value)
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className={cn(
              "rounded-full transition-opacity",
              selected
                ? "text-primary-text"
                : revealOnMessageHover
                  ? REVEAL
                  : "opacity-100"
            )}
            aria-label={selected ? `Assigned to ${selected.name}` : "Assign"}
          />
        }
      >
        <UserRoundPlusIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Assign</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value ?? "none"}
            onValueChange={(identityId) => {
              onAssign(messageId, identityId === "none" ? null : identityId)
              setOpen(false)
            }}
          >
            <DropdownMenuRadioItem value="none">No one</DropdownMenuRadioItem>
            {identities.map((identity) => {
              const description = conversationIdentityDescription(
                identity,
                members,
                identities
              )
              return (
                <DropdownMenuRadioItem key={identity.id} value={identity.id}>
                  <span className="min-w-0">
                    <span className="block truncate">{identity.name}</span>
                    {description ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {description}
                      </span>
                    ) : null}
                  </span>
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ThreadMessageAction({
  canRespond,
  responseIdentityId,
  messageId,
  onReply,
  onRespond,
}: {
  canRespond: boolean
  responseIdentityId?: string
  messageId: string
  onReply: (messageId: string) => void
  onRespond: (messageId: string) => void
}) {
  const label = canRespond ? "Respond" : "Reply"
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className={cn(
              "rounded-full",
              // Asked of the viewer, it stays in view and in cobalt.
              canRespond ? "text-primary-text hover:text-primary-text" : REVEAL
            )}
            aria-label={label}
            onClick={() => {
              if (canRespond && responseIdentityId) {
                onRespond(messageId)
              } else {
                onReply(messageId)
              }
            }}
          />
        }
      >
        <CornerUpLeftIcon />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function canGroupMessages(
  previous: ThreadMessage | undefined,
  current: ThreadMessage,
  startsDate: boolean,
  chat: boolean
): boolean {
  if (!previous || startsDate) return false
  if (!chat && current.inReplyTo) return false
  if (previous.authorIdentityId !== current.authorIdentityId) return false
  if (
    new Date(current.createdAt).getTime() -
      new Date(previous.createdAt).getTime() >
    5 * 60_000
  ) {
    return false
  }
  // In a chat, whom a message asks is in its words, so it never splits a group.
  return chat || messageAttentionKey(previous) === messageAttentionKey(current)
}

function messageAttentionKey(message: ThreadMessage): string {
  return [
    ...message.notifyIdentityIds.map((identityId) => `notify:${identityId}`),
    ...(message.responseRequest
      ? [`reply:${message.responseRequest.identityId}`]
      : []),
  ]
    .sort()
    .join("|")
}

function formatNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ""
  return new Intl.ListFormat(undefined, {
    style: "short",
    type: "conjunction",
  }).format(names)
}

function MessageTime({ iso, className }: { iso: string; className?: string }) {
  const date = new Date(iso)
  const short = date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  })
  const complete = date.toLocaleString([], {
    dateStyle: "full",
    timeStyle: "long",
  })
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={iso}
            className={cn(
              "shrink-0 text-xs font-normal text-muted-foreground/75 tabular-nums",
              className
            )}
          />
        }
      >
        {short}
      </TooltipTrigger>
      <TooltipContent>{complete}</TooltipContent>
    </Tooltip>
  )
}

function ReplyContext({
  targetId,
  target,
  authorName,
  own,
  onLoadTarget,
}: {
  targetId: string
  target?: ThreadMessage
  authorName?: string
  own: boolean
  onLoadTarget?: (messageId: string) => Promise<void>
}) {
  const jumpToMessage = useContext(JumpToMessageContext)
  if (!target) {
    return (
      <button
        type="button"
        disabled={!onLoadTarget}
        className={
          own
            ? "quoted mb-2 block w-full text-left text-sm transition-colors enabled:hover:text-foreground"
            : "mb-1.5 flex items-center gap-1.5 text-left text-sm text-muted-foreground/80 transition-colors enabled:hover:text-foreground"
        }
        onClick={() =>
          void onLoadTarget?.(targetId).then(() =>
            requestAnimationFrame(() =>
              jumpToMessage(targetId, {
                align: "center",
                behavior: "smooth",
              })
            )
          )
        }
      >
        {!own ? (
          <CornerUpLeftIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : null}
        <span>Load the earlier message</span>
      </button>
    )
  }
  return (
    <ReplyContextButton
      targetId={target.id}
      fullMessage={markdownPlainText(target.body).trim() || target.body}
      authorName={authorName ?? "Earlier participant"}
      excerpt={threadExcerpt(target.body, 120)}
      own={own}
    />
  )
}

function ReplyContextButton({
  targetId,
  fullMessage,
  authorName,
  excerpt,
  own,
}: {
  targetId: string
  fullMessage: string
  authorName: string
  excerpt: string
  own: boolean
}) {
  const jumpToMessage = useContext(JumpToMessageContext)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={`Replying to ${authorName}: ${excerpt}`}
            className={
              own
                ? "quoted mb-2 block w-full text-left text-sm leading-5 transition-colors outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                : "quoted mb-2 block max-w-full text-left text-sm leading-5 transition-colors outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            }
            onClick={() =>
              jumpToMessage(targetId, {
                align: "center",
                behavior: "smooth",
              })
            }
          />
        }
      >
        <span className="block truncate font-medium text-foreground/75 not-italic">
          {authorName}
        </span>
        <span className="block truncate">{excerpt}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm text-left leading-5 whitespace-pre-wrap">
        {fullMessage}
      </TooltipContent>
    </Tooltip>
  )
}

type ThreadMessageStatusKind = "assigned" | "active" | "retrying" | "failed"

function ThreadMessageStatus({
  kind,
  label,
  live = false,
  emphasized = false,
  announce = false,
}: {
  kind: ThreadMessageStatusKind
  label: string
  live?: boolean
  emphasized?: boolean
  announce?: boolean
}) {
  return (
    <Marker
      role={announce ? "status" : undefined}
      aria-live={announce ? "polite" : undefined}
      className={cn(
        "w-fit max-w-full gap-1.5 text-xs",
        emphasized && "text-primary-text",
        kind === "failed" && "text-destructive"
      )}
    >
      <MarkerIcon className="size-3.5">
        {kind === "failed" ? (
          <CircleAlertIcon className="size-3.5" />
        ) : kind === "retrying" ? (
          <RotateCwIcon className="size-3.5" />
        ) : kind === "assigned" ? (
          <UserRoundIcon className="size-3.5" />
        ) : (
          <Spinner decorative className="size-3.5" />
        )}
      </MarkerIcon>
      <MarkerContent className={live ? "shimmer" : undefined}>
        {label}
      </MarkerContent>
    </Marker>
  )
}

function ThreadActivityMarker({
  activity,
  participantName,
}: {
  activity: ThreadActivity
  participantName: string
}) {
  const presentation = deliveryPresentation(activity, participantName)
  if (!presentation.visible) return null

  const kind: ThreadMessageStatusKind = presentation.failed
    ? "failed"
    : activity.state !== "queued"
      ? "active"
      : activity.attempts > 0
        ? "retrying"
        : "assigned"

  return (
    <ThreadMessageStatus
      kind={kind}
      label={presentation.label}
      live={presentation.live}
      announce
    />
  )
}

function formatThreadDate(iso: string): string {
  const date = new Date(iso)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  const key = (value: Date) =>
    `${value.getFullYear()}-${value.getMonth()}-${value.getDate()}`
  if (key(date) === key(today)) return "Today"
  if (key(date) === key(yesterday)) return "Yesterday"
  return date.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  })
}
