import { guestSpace } from "@/lib/guest-space"
import { useThreadGuests } from "./use-thread-guests"
import { ThreadFeedback, type AddComment } from "./thread-feedback"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { useJumpToMessage } from "@/lib/message-openings"
import { useThreadComposerTools } from "./use-thread-composer-tools"
import { threadDraftBody } from "@/lib/thread-content"
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { useLocation, useNavigate } from "@tanstack/react-router"
import {
  PauseIcon,
  PlayIcon,
  Share2Icon,
  ListChecksIcon,
  ArchiveIcon,
  CircleAlertIcon,
  Clock3Icon,
  InfinityIcon,
  InfoIcon,
  MessageCircleIcon,
  PlusIcon,
  PencilIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react"
import {
  threadAgentReplies,
  threadBodyMentionsIdentity,
  threadLocationKey,
  type ThreadLifetimeState,
  type ParticipantRef,
  type ThreadListItem,
  type ThreadLocation,
  type ThreadMember,
} from "@worktable/types"
import { ConfirmDialog } from "@worktable/ui/components/confirm-dialog"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@worktable/ui/components/empty"
import { Spinner } from "@worktable/ui/components/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@worktable/ui/components/tooltip"
import { ResizeHandle } from "@worktable/ui/components/resize-handle"
import { useIsMobile } from "@/hooks/use-mobile"
import { threadListSize, conversationMin } from "@/hooks/use-overlay-sidebar"
import { useResizable } from "@worktable/ui/hooks/use-resizable"
import { toast } from "@worktable/ui/components/sonner"

import { useSetPageMeta, type PageOverflowAction } from "@/hooks/use-page-meta"
import { setThreadAgentsStopped, type ThreadListScope, type ThreadParticipant } from "@/lib/threads-api"
import { markThreadPlace, settleFailedThreadAsk } from "@/lib/thread-chat-api"
import { watchPlaceMark } from "@/lib/thread-place-mark"
import { withLiveChat } from "@worktable/types"
import { applyThreadChatEvent } from "@/lib/thread-chat-events"

// Thread Info opens rarely: it loads when first opened.
const ThreadInfoDialog = lazy(() => import("./thread-info-dialog"))
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { applyThreadPayload, subscribeToWorktableThreadEvents } from "@/lib/ws"
import {
  threadQueryKeys,
  useThread,
  useThreadParticipants,
  useThreads,
} from "@/lib/threads-queries"
import { useThreadMutations } from "@/lib/use-thread-mutations"
import { useWorkspace } from "@/lib/queries"
import { withOwnReaction } from "@/lib/reactions"
import { createClientId } from "@/lib/client-id"
import {
  loadThreadDrafts,
  normalizeThreadDraftIdentities,
  onThreadDraftsCleared,
  persistThreadDrafts,
  removeThreadDraft,
  setThreadDraft,
  type ThreadDraftCollection,
} from "@/lib/thread-drafts"
import { NO_RECIPIENT } from "@/lib/comment-recipients"
import {
  availableParticipantSelection,
  sharedSpacePerson,
} from "@/lib/thread-replies"
import {
  availableConversationIdentities,
  conversationIdentityDescription,
  directAgentIdentity,
  resolveReplyTarget,
  threadExcerpt,
  threadMentionRequestsResponse,
  threadPlaceholder,
  type ConversationIdentityOption,
} from "@/lib/thread-presentation"
import {
  clearCompletedThreadDraft,
  threadDraftKey,
  type ThreadDraftState,
} from "@/lib/thread-submission"
import { retainThreadSend } from "@/lib/thread-send-retry"
import { THREAD_TITLE_MAX_LENGTH } from "@worktable/types/constants"
import {
  threadLifetime,
  threadsInView,
  useThreadLifetime,
} from "@/lib/thread-lifetime"
import type { ThreadListView } from "@/lib/thread-list-view"
import { useThreadRename } from "@/lib/thread-naming"
import { RenameDialog } from "@/components/docs/rename-dialog"
import { NewThreadPanel } from "./new-thread-panel"
import { Composer } from "@/components/composer"
import { answerPlaceholder } from "@/lib/question-words"
import { DockedQuestion } from "./docked-question"
import { useDockedQuestion } from "./use-docked-question"
import { TipCard } from "@/components/help/help"
import { ParticipantRow } from "@/components/participant-select"
import { ThreadList, type ThreadLink } from "./thread-list"
import { ThreadParticipantAvatar } from "./thread-participant-avatar"
import { ThreadTimeline } from "./thread-timeline"

const NO_THREADS: ThreadListItem[] = []
const NO_PARTICIPANTS: ThreadParticipant[] = []
const NO_MEMBERS: ThreadMember[] = []

export interface ThreadsViewProps {
  listScope: ThreadListScope
  /** The remembered filter, or the archive when the URL names it. */
  view: ThreadListView
  onViewChange: (view: ThreadListView) => void
  threadId: string
  /** A message to open the thread at, as a search found it. */
  openAt?: string
  /** Names the navigation that asked, so asking again shows it again. */
  openKey?: string
  selectedLocation: ThreadLocation
  createLocation: ThreadLocation
  showLocations?: boolean
  headerControl?: ReactNode
  locationControl?: ReactNode
  locationLabel: (location: ThreadLocation) => string
  /** Where each thread opens; rows link there, so hovering preloads it. */
  threadLink: ThreadLink
  onNavigateNew: () => void
}

interface SendFailure {
  draftKey: string
  fingerprint: string
  message: string
}

type ThreadDraftIntent = Pick<
  ThreadDraftState,
  | "audience"
  | "notifyIdentityIds"
  | "responseIdentityId"
  | "replyTo"
  | "responseTo"
  | "comments"
>

export function ThreadsView({ ...props }: ThreadsViewProps) {
  const workspaceQuery = useWorkspace()
  // A link that asks for a new thread opens on it, not on the list.
  const asksForNew = useLocation({
    select: (at) => at.state.newThread === true,
  })
  const [mobileNewOpen, setMobileNewOpen] = useState(asksForNew)

  if (!workspaceQuery.data) {
    return (
      <main className="flex h-full min-h-0 items-center justify-center bg-background">
        <Spinner />
      </main>
    )
  }

  return (
    <ThreadsLayout
      key={workspaceQuery.data.id}
      {...props}
      workspaceId={workspaceQuery.data.id}
      mobileNewOpen={mobileNewOpen}
      setMobileNewOpen={setMobileNewOpen}
    />
  )
}

/**
 * The list stays mounted while threads open, keeping its scroll position and
 * focus; each opened thread gets a fresh detail with its own draft.
 */
function ThreadsLayout({
  listScope,
  view,
  onViewChange,
  threadId,
  openAt,
  openKey,
  selectedLocation,
  createLocation,
  showLocations = false,
  headerControl,
  locationControl,
  locationLabel,
  threadLink,
  onNavigateNew,
  workspaceId,
  mobileNewOpen,
  setMobileNewOpen,
}: ThreadsViewProps & {
  workspaceId: string
  mobileNewOpen: boolean
  setMobileNewOpen: (open: boolean) => void
}) {
  // Completions from a previous detail must edit the latest workspace drafts.
  const [drafts, setDrafts] = useState<ThreadDraftCollection>(() =>
    loadThreadDrafts(workspaceId)
  )
  const draftsRef = useRef(drafts)
  const mounted = useRef(true)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(
    () =>
      onThreadDraftsCleared(workspaceId, () => {
        draftsRef.current = {}
        setDrafts({})
      }),
    [workspaceId]
  )

  const commitDrafts = useCallback(
    (
      update: (current: ThreadDraftCollection) => ThreadDraftCollection
    ): void => {
      if (!mounted.current) return
      const next = update(draftsRef.current)
      if (next === draftsRef.current) return
      draftsRef.current = next
      setDrafts(next)
      persistThreadDrafts(workspaceId, next)
    },
    [workspaceId]
  )

  const threadsQuery = useThreads(listScope, view === "archived")
  const threads = useMemo(
    () =>
      threadsQuery.data
        ? threadsInView(threadsQuery.data.threads, view)
        : NO_THREADS,
    [threadsQuery.data, view]
  )
  const onNavigateNewRef = useRef(onNavigateNew)
  const threadListResize = useResizable({
    edge: "right",
    ...threadListSize,
  })
  const phone = useIsMobile()
  const panes = useRef<HTMLElement>(null)
  const [split, setSplit] = useState(false)
  useLayoutEffect(() => {
    const node = panes.current!
    const update = () =>
      setSplit(
        !phone && node.clientWidth >= threadListResize.size + conversationMin
      )
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [phone, threadListResize.size])

  useEffect(() => {
    onNavigateNewRef.current = onNavigateNew
  }, [onNavigateNew])

  const navigateNew = useCallback(
    (showComposer: boolean) => {
      setMobileNewOpen(showComposer)
      onNavigateNewRef.current()
    },
    [setMobileNewOpen]
  )
  const showMobileDetail = Boolean(threadId) || mobileNewOpen

  return (
    <main ref={panes} className="flex h-full min-h-0 bg-background">
      <aside
        className={`relative min-h-0 shrink-0 bg-background ${split ? "w-[var(--thread-list-width)] border-r border-border/60" : "w-full"} ${
          showMobileDetail && !split ? "hidden" : "flex"
        } flex-col`}
        style={
          {
            "--thread-list-width": `${threadListResize.size}px`,
          } as CSSProperties
        }
      >
        {headerControl ? (
          <div className="shrink-0 px-3 pt-3 pb-2">{headerControl}</div>
        ) : (
          <div className="h-3 shrink-0" />
        )}

        <ThreadList
          threads={threads}
          view={view}
          onShowAgents={
            view === "people" &&
            threads.length === 0 &&
            (threadsQuery.data?.threads.length ?? 0) > 0
              ? () => onViewChange("agents")
              : undefined
          }
          activeThreadId={threadId}
          activeLocation={selectedLocation}
          loading={threadsQuery.isLoading}
          error={threadsQuery.isError}
          showLocations={showLocations}
          locationLabel={locationLabel}
          threadLink={threadLink}
          onNew={() => navigateNew(true)}
          onRetry={() => void threadsQuery.refetch()}
        />

        <ResizeHandle
          {...threadListResize.handleProps}
          aria-label="Resize thread list"
          className={split ? "-right-1" : "hidden"}
        />
      </aside>

      <section
        data-surface="conversation"
        className={`min-h-0 min-w-0 flex-1 bg-background ${
          showMobileDetail || split ? "flex" : "hidden"
        } flex-col`}
      >
        {!phone && !split && showMobileDetail && (
          <Button
            variant="ghost"
            className="h-11 shrink-0 self-start"
            onClick={() => navigateNew(false)}
          >
            Back to threads
          </Button>
        )}
        <ThreadDetail
          key={`${threadLocationKey(selectedLocation)}:${threadId}`}
          threadId={threadId}
          {...(openAt ? { openAt } : {})}
          {...(openKey ? { openKey } : {})}
          selectedLocation={selectedLocation}
          createLocation={createLocation}
          locationControl={locationControl}
          locationLabel={locationLabel}
          threadLink={threadLink}
          drafts={drafts}
          commitDrafts={commitDrafts}
          navigateNew={navigateNew}
          showBack={phone && showMobileDetail}
        />
      </section>
    </main>
  )
}

function ThreadDetail({
  threadId,
  openAt,
  openKey,
  selectedLocation,
  createLocation,
  locationControl,
  locationLabel,
  threadLink,
  drafts,
  commitDrafts,
  navigateNew,
  showBack,
}: Pick<
  ThreadsViewProps,
  | "threadId"
  | "openAt"
  | "openKey"
  | "selectedLocation"
  | "createLocation"
  | "locationControl"
  | "locationLabel"
  | "threadLink"
> & {
  drafts: ThreadDraftCollection
  commitDrafts: (
    update: (current: ThreadDraftCollection) => ThreadDraftCollection
  ) => void
  showBack: boolean
  navigateNew: (showComposer: boolean) => void
}) {
  const threadQuery = useThread(selectedLocation, threadId)
  const guests = useThreadGuests(selectedLocation, threadId, threadQuery.data)
  const canShare = useDeploymentInfo().data?.capabilities.sharedThreads === true
  const participantsQuery = useThreadParticipants(
    threadId ? selectedLocation : createLocation
  )
  const createMutations = useThreadMutations(createLocation)
  const replyMutations = useThreadMutations(selectedLocation)
  const renameMutation = useThreadRename(selectedLocation)
  const lifetimeMutation = useThreadLifetime(selectedLocation)
  const draftLocation = threadId ? selectedLocation : createLocation
  const activeDraftKey = threadDraftKey(draftLocation, threadId)
  const [sendFailure, setSendFailure] = useState<SendFailure>()
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const addComment = useRef<AddComment>(null)
  const setPageMeta = useSetPageMeta()
  const [renameTitle, setRenameTitle] = useState<string | null>(null)
  // Thread Info mounts on its first opening and stays, so it can close softly.
  const [infoOpen, setInfoOpen] = useState(false)
  const [infoMounted, setInfoMounted] = useState(false)
  const openInfo = useCallback(() => {
    setInfoMounted(true)
    setInfoOpen(true)
  }, [])
  const navigate = useNavigate()

  const jumpToMessage = useJumpToMessage()

  const [leavePrivate, setLeavePrivate] = useState(false)
  const emptyActiveDraft = useMemo<ThreadDraftState>(
    () => ({ key: activeDraftKey, value: "", updatedAt: 0 }),
    [activeDraftKey]
  )
  const activeDraft = drafts[activeDraftKey] ?? emptyActiveDraft
  const draft = activeDraft.value
  const outgoing = threadDraftBody(activeDraft)
  const tools = useThreadComposerTools(activeDraft, draftLocation, (update) => {
    commitDrafts((current) => {
      const latest = current[activeDraftKey] ?? emptyActiveDraft
      const next = update(latest)
      if (next === latest) return current
      return setThreadDraft(current, {
        ...next,
        submission: undefined,
        updatedAt: Date.now(),
      })
    })
  })
  const replyTo = activeDraft.replyTo
  const responseTo = activeDraft.responseTo
  const participants = participantsQuery.data?.participants ?? NO_PARTICIPANTS
  const workspace = useWorkspace().data
  const otherPerson = threadId
    ? ""
    : sharedSpacePerson(participants, workspace, draftLocation)
  const chosenRecipient =
    activeDraft.recipientId === NO_RECIPIENT
      ? ""
      : (activeDraft.recipientId ?? otherPerson)
  const selectedRecipient = availableParticipantSelection(
    participants,
    chosenRecipient
  )
  const thread = threadQuery.data?.thread
  const agentsStopped = thread && threadAgentReplies(thread)?.stopped === true
  const stoppedBy = thread && threadAgentReplies(thread)?.by
  const canStopAgents = threadQuery.data?.canStopAgents === true
  const {
    questions: asked,
    messages: messagesAbove,
    undocked,
    askedIn,
  } = useDockedQuestion(selectedLocation, threadQuery.data)
  const viewerMemberId = threadQuery.data?.viewerMemberId
  // The chat look (preview): mentions decide who's asked, and the thread
  // shows who read, who's working and what failed.
  const chat = threadQuery.data?.places !== undefined
  // Also without it, a person's phone clears what they have read here.
  const tellsPlace = chat || threadQuery.data?.tellRead === true
  const placeLocationKey = threadLocationKey(selectedLocation)
  // Places, held turns and open asks, never behind what the socket already
  // showed, whichever read last reached the cache.
  const liveChat = useMemo(
    () =>
      threadQuery.data
        ? withLiveChat(selectedLocation, threadQuery.data)
        : undefined,
    // The location is named by its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [threadQuery.data, placeLocationKey]
  )
  // A person with the thread open reads what arrives in it: their place
  // follows, once its newest message is in view and the tab is.
  const newestSequence = thread?.messages.at(-1)?.sequence
  const newestId = thread?.messages.at(-1)?.id
  const ownPlace = liveChat?.places?.find(
    (place) => place.memberId === viewerMemberId
  )?.sequence
  // Places and held turns arrive on the shared thread stream; the open chat
  // listens for its own, so none of this loads with the app.
  const queryClient = useQueryClient()
  const agentRepliesMutation = useMutation({
    mutationFn: (stopped: boolean) => setThreadAgentsStopped(selectedLocation, threadId!, stopped),
    onSuccess: ({ thread }) => applyThreadPayload(queryClient, selectedLocation, thread),
    onError: (error) => toast.error(error instanceof Error ? error.message : "Couldn’t change agent replies."),
  })
  const changeAgentReplies = agentRepliesMutation.mutate

  useEffect(() => {
    if (!chat || !threadId) return
    return subscribeToWorktableThreadEvents((message) => {
      if (message.threadId === threadId)
        applyThreadChatEvent(queryClient, selectedLocation, message)
    }, undefined, queryClient)
    // The location is named by its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, threadId, placeLocationKey, queryClient])
  // The timeline is drawn: its rows are the ones a watcher must follow, and
  // drawn again after an error screen, they are new.
  const timelineShown =
    Boolean(threadQuery.data) && !threadQuery.isLoading && !threadQuery.isError
  useEffect(() => {
    if (
      !tellsPlace ||
      !threadId ||
      newestSequence === undefined ||
      !timelineShown
    )
      return
    if (ownPlace !== undefined && ownPlace >= newestSequence) return
    // The newest message's row, as the timeline draws it.
    const row = document.getElementById(`thread-message-${newestId}`)
    if (!row) return
    return watchPlaceMark(
      {
        visible: () => document.visibilityState === "visible",
        onVisibilityChange: (listener) => {
          document.addEventListener("visibilitychange", listener)
          return () =>
            document.removeEventListener("visibilitychange", listener)
        },
        observeNewest: (listener) => {
          const observer = new IntersectionObserver(([entry]) =>
            listener(entry?.isIntersecting === true)
          )
          observer.observe(row)
          return () => observer.disconnect()
        },
        onOnline: (listener) => {
          window.addEventListener("online", listener)
          return () => window.removeEventListener("online", listener)
        },
      },
      () => markThreadPlace(selectedLocation, threadId, newestSequence)
    )
    // The location is named by its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tellsPlace,
    threadId,
    newestId,
    newestSequence,
    ownPlace,
    placeLocationKey,
    timelineShown,
  ])
  const threadMembers = thread?.members ?? NO_MEMBERS
  const targetMembers = useMemo<ParticipantRef[]>(
    () => [
      ...new Map(
        [...threadMembers, ...participants].map((member) => [member.id, member])
      ).values(),
    ],
    [participants, threadMembers]
  )
  const targetIdentities = useMemo<ConversationIdentityOption[]>(
    () =>
      availableConversationIdentities(thread?.identities ?? [], participants),
    [participants, thread?.identities]
  )
  const targetIdentityIds = new Set(
    targetIdentities.map((identity) => identity.id)
  )
  const normalizedActiveDraft = threadQuery.data
    ? normalizeThreadDraftIdentities(activeDraft, targetIdentityIds)
    : activeDraft
  const notifyIdentityIds = normalizedActiveDraft.notifyIdentityIds ?? []
  // A chat has no response picker: a choice a draft kept from before counts
  // for nothing.
  const responseIdentityId = chat || agentsStopped
    ? undefined
    : normalizedActiveDraft.responseIdentityId
  const activeIdentityKey = [...targetIdentityIds].sort().join("\0")
  // Past members still sign their messages. Only people and agents who
  // can take part in this Space now belong in the mention picker.
  const recipients = new Set(participants.map(({ id }) => id))
  const otherIdentities = targetIdentities.filter(
    (identity) =>
      (!agentsStopped || !targetMembers.some((member) => member.id === identity.memberId && member.kind === "agent")) &&
      identity.memberId !== viewerMemberId &&
      (selectedLocation.kind !== "space" || recipients.has(identity.memberId))
  )
  const selectedResponseMention =
    typeof responseIdentityId === "string"
      ? targetIdentities.find(
          (identity) =>
            identity.id === responseIdentityId &&
            threadBodyMentionsIdentity(draft, identity.name)
        )
      : undefined
  const draftMentionIdentityIds = [
    ...new Set([
      ...notifyIdentityIds,
      ...(selectedResponseMention ? [selectedResponseMention.id] : []),
    ]),
  ]
  const directAgentResponseFor = (
    availableParticipants: typeof participants
  ) => {
    const identity = agentsStopped ? undefined : directAgentIdentity(
      threadMembers,
      targetIdentities,
      availableParticipants,
      viewerMemberId
    )
    const implicit = Boolean(
      identity &&
      !draftMentionIdentityIds.some(
        (identityId) => identityId !== identity.id
      ) &&
      (responseIdentityId === undefined ||
        responseIdentityId === null ||
        responseIdentityId === identity.id)
    )
    return {
      identity,
      implicit,
      responseIdentityId:
        implicit && identity
          ? identity.id
          : responseIdentityId === null
            ? undefined
            : responseIdentityId,
    }
  }
  const directAgentResponse = directAgentResponseFor(participants)
  const directAgent = directAgentResponse.identity
  // A message is for the thread and the guests it is shared with, or private
  // to its one agent, whose identity the draft pins.
  const privateAudience = directAgent
    ? { id: "private", agent: directAgent.id }
    : undefined
  const isPrivate = activeDraft.audience?.id === "private"
  const audience = activeDraft.audience
  // A message the guest won't see doesn't answer what they did.
  const docked = isPrivate ? undefined : asked
  // A question asked in private is answered in private.
  const answersPrivately =
    !!docked && !!askedIn && thread?.guestAudience?.[askedIn] === "private"
  const shownMessages = docked ? messagesAbove : undocked
  // A draft an earlier version kept for one guest is confirmed before it goes
  // to the thread.
  const audienceChanged =
    !!audience && (!isPrivate || audience.agent !== directAgent?.id)
  const directAgentResponseIsImplicit = directAgentResponse.implicit
  const effectiveResponseIdentityId = threadId
    ? directAgentResponse.responseIdentityId
    : targetIdentities.find(
        (identity) => identity.memberId === selectedRecipient
      )?.id
  const fingerprint = buildSubmissionFingerprint({
    location: draftLocation,
    threadId,
    body: outgoing,
    audience,
    recipientId: threadId ? undefined : selectedRecipient,
    notifyIdentityIds,
    // New threads already fingerprint the selected responder as recipientId.
    // Keep the key compatible with drafts saved before explicit response IDs.
    responseIdentityId: threadId ? effectiveResponseIdentityId : undefined,
    inReplyTo: replyTo,
    responseTo,
  })
  const activeSendError =
    sendFailure?.draftKey === activeDraftKey &&
    sendFailure.fingerprint === fingerprint
      ? sendFailure.message
      : undefined

  useEffect(() => {
    if (!threadId || !threadQuery.data) return
    commitDrafts((current) => {
      const latest = current[activeDraftKey]
      if (!latest) return current
      const normalized = normalizeThreadDraftIdentities(
        latest,
        new Set(activeIdentityKey ? activeIdentityKey.split("\0") : [])
      )
      if (normalized === latest) return current
      return setThreadDraft(current, {
        ...normalized,
        updatedAt: Date.now(),
      })
    })
  }, [
    activeDraftKey,
    activeIdentityKey,
    commitDrafts,
    threadId,
    threadQuery.data,
  ])

  const setDraft = (next: string | ((current: string) => string)) => {
    setSendFailure(undefined)
    commitDrafts((current) => {
      const currentDraft = current[activeDraftKey] ?? emptyActiveDraft
      const value = typeof next === "string" ? next : next(currentDraft.value)
      return setThreadDraft(current, {
        ...currentDraft,
        audience,
        value,
        docs: currentDraft.docs?.filter((doc) => value.includes(doc.token)),
        recipientId:
          currentDraft.recipientId ??
          (!threadId && value.trim() ? selectedRecipient : undefined),
        submission: undefined,
        updatedAt: Date.now(),
      })
    })
  }

  const setRecipient = (recipientId: string) => {
    setSendFailure(undefined)
    commitDrafts((current) =>
      setThreadDraft(current, {
        ...(current[activeDraftKey] ?? {
          key: activeDraftKey,
          value: "",
          updatedAt: 0,
        }),
        // Kept apart from a draft nobody chose for, which starts with the other person.
        recipientId: recipientId || (otherPerson && NO_RECIPIENT),
        submission: undefined,
        updatedAt: Date.now(),
      })
    )
  }

  const updateDraftIntent = useCallback(
    (patch: Partial<ThreadDraftIntent>) => {
      setSendFailure(undefined)
      commitDrafts((current) =>
        setThreadDraft(current, {
          ...(current[activeDraftKey] ?? emptyActiveDraft),
          ...patch,
          submission: undefined,
          updatedAt: Date.now(),
        })
      )
    },
    [activeDraftKey, commitDrafts, emptyActiveDraft]
  )

  const resetAudience = () => {
    updateDraftIntent({
      audience: undefined,
      replyTo: undefined,
      responseTo: undefined,
      responseIdentityId: undefined,
      notifyIdentityIds: undefined,
    })
    setLeavePrivate(false)
    requestAnimationFrame(() => composerRef.current?.focus())
  }
  // Words alone answer the question above the box. A message that carries
  // more is an ordinary reply, which answers everything that waits.
  const answersInWords =
    docked !== undefined &&
    !replyTo &&
    !activeDraft.docs?.length &&
    !activeDraft.uploads?.length &&
    !activeDraft.comments?.length &&
    !draftMentionIdentityIds.length &&
    draft.trim().length <= 10_000
  const takeDraft = () => {
    const text = draft
    setDraft("")
    // Something written since stays, after it.
    return () =>
      setDraft((since) => (since.trim() ? `${text}\n\n${since}` : text))
  }
  const submit = async () => {
    const body = outgoing
    if (docked && answersInWords) {
      if (draft.trim()) docked.answer({ text: draft.trim() }, takeDraft())
      return
    }
    if (
      !body ||
      tools.busy ||
      guests.loading ||
      audienceChanged
    )
      return
    const attachmentIds = activeDraft.uploads?.flatMap((item) =>
      item.file ? [item.file.id] : []
    )

    setSendFailure(undefined)
    let submissionResponseIdentityId = effectiveResponseIdentityId
    let submissionFingerprint = fingerprint

    try {
      if (body.length > 100_000) {
        throw new Error(
          "This reply is too long. Shorten the message or split the comments into separate replies."
        )
      }
      if (!threadId && chosenRecipient && !selectedRecipient) {
        throw new Error(
          "That participant is unavailable. Choose another participant or No one."
        )
      }
      if (
        threadId &&
        (!participantsQuery.data ||
          participantsQuery.isError ||
          participantsQuery.isFetching)
      ) {
        const refreshed = await participantsQuery.refetch({
          cancelRefetch: false,
        })
        const refreshedParticipants = refreshed.isError
          ? undefined
          : refreshed.data?.participants
        if (!refreshedParticipants) {
          throw new Error("Could not load participants")
        }
        submissionResponseIdentityId = directAgentResponseFor(
          refreshedParticipants
        ).responseIdentityId
        submissionFingerprint = buildSubmissionFingerprint({
          location: draftLocation,
          threadId,
          body,
          audience,
          notifyIdentityIds,
          responseIdentityId: submissionResponseIdentityId,
          inReplyTo: replyTo,
          responseTo,
        })
      }
      // Sent before, unchanged, it is the same message: same key, and the
      // responder it went with.
      const send = retainThreadSend(
        activeDraft.submission,
        submissionFingerprint,
        () => createClientId(threadId ? "thread-reply" : "thread-post")
      )
      const submission = send.submission
      if (send.responseIdentityId !== undefined) {
        submissionResponseIdentityId = send.responseIdentityId ?? undefined
      }
      const requestDraft: ThreadDraftState = {
        ...activeDraft,
        key: activeDraftKey,
        value: draft,
        recipientId: threadId
          ? activeDraft.recipientId
          : selectedRecipient || activeDraft.recipientId,
        submission,
      }

      commitDrafts((current) =>
        current[activeDraftKey] === activeDraft
          ? setThreadDraft(current, requestDraft)
          : current
      )

      if (threadId) {
        if (isPrivate && submissionResponseIdentityId !== audience?.agent)
          throw new Error(
            "The agent changed. Check your message before sending."
          )
        await replyMutations.reply.mutateAsync({
          privateToAgent:
            isPrivate || answersPrivately
              ? true
              : guests.audience
                ? false
                : undefined,
          threadId,
          body,
          attachmentIds,
          idempotencyKey: submission.idempotencyKey,
          notifyIdentityIds,
          responseIdentityId: submissionResponseIdentityId ?? null,
          inReplyTo: replyTo,
          responseTo,
          // The message above the box from someone else is what this answers,
          // even if another arrives while it sends.
          answering: [...(threadQuery.data?.messages ?? [])]
            .reverse()
            .find(
              (message) =>
                message.authorMemberId !== threadQuery.data?.viewerMemberId
            )?.id,
        })
      } else {
        const result = await createMutations.create.mutateAsync({
          ...(selectedRecipient ? { to: selectedRecipient } : {}),
          notifyIdentityIds,
          responseIdentityId: submissionResponseIdentityId ?? null,
          body,
          attachmentIds,
          idempotencyKey: submission.idempotencyKey,
        })
        const target = threadLink(result.location, result.threadId)
        // A thread just started is not in the archive, so leave that view.
        void (target.to === "/threads/$"
          ? navigate({
              to: target.to,
              params: target.params,
              search: { ...target.search, view: undefined },
            })
          : navigate({ to: target.to, params: target.params, search: {} }))
      }

      commitDrafts((current) => {
        const latest = current[activeDraftKey]
        if (!latest) return current
        const cleared = clearCompletedThreadDraft(latest, {
          key: activeDraftKey,
          body: draft.trim(),
          submission,
        })
        if (cleared === latest) {
          // Edits made while sending are the next draft. Only remove the
          // files and unchanged comments consumed by this successful send.
          const sent = new Set(activeDraft.uploads?.map((item) => item.key))
          const comments = latest.comments?.filter(
            (item) =>
              !activeDraft.comments?.some(
                (previous) =>
                  previous.key === item.key && previous.text === item.text
              )
          )
          if (
            !latest.uploads?.some((item) => sent.has(item.key)) &&
            latest.comments?.length === comments?.length
          )
            return current
          return setThreadDraft(current, {
            ...latest,
            comments,
            uploads: latest.uploads?.filter((item) => !sent.has(item.key)),
          })
        }
        return removeThreadDraft(current, activeDraftKey)
      })
      // Focus comes back only if something took it: refocusing a box that
      // still has it would bounce a phone's keyboard.
      requestAnimationFrame(() => {
        const box = composerRef.current
        if (box && document.activeElement !== box) box.focus()
      })
    } catch (error) {
      if (tools.recoverUploads(error)) return
      setSendFailure({
        draftKey: activeDraftKey,
        fingerprint: submissionFingerprint,
        message:
          error instanceof Error ? error.message : "Could not send message",
      })
    }
  }

  const pending =
    createMutations.create.isPending ||
    replyMutations.reply.isPending
  const selectedLocationLabel = locationLabel(selectedLocation)
  const pageTitle = threadId
    ? thread?.title
    : guestSpace
      ? showBack
        ? "New Thread"
        : "Threads"
      : "New thread"
  const canRename = threadQuery.data?.canRename === true
  const chooseLifetime = lifetimeMutation.mutateAsync

  useEffect(() => {
    const lifetimeActions = (): PageOverflowAction[] => {
      if (!thread) return []
      const choose = (
        state: ThreadLifetimeState,
        failure: string,
        done?: string
      ) =>
        void chooseLifetime({ threadId: thread.id, state }).then(
          () => {
            if (done) toast.success(done)
          },
          () => toast.error(failure)
        )
      const { choice, archived } = threadLifetime(thread, Date.now())
      if (archived) {
        return [
          {
            id: "restore-thread",
            label: "Restore",
            icon: RotateCcwIcon,
            onSelect: () =>
              choose("temporary", "Couldn’t restore this thread.", "Restored"),
          },
        ]
      }
      return [
        choice?.state === "kept"
          ? {
              id: "make-thread-temporary",
              label: "Make Temporary",
              icon: Clock3Icon,
              onSelect: () =>
                choose("temporary", "Couldn’t change this thread."),
            }
          : {
              id: "keep-thread",
              label: "Keep",
              icon: InfinityIcon,
              onSelect: () =>
                choose(
                  "kept",
                  "Couldn’t keep this thread.",
                  "Kept. It won't archive."
                ),
            },
        {
          id: "archive-thread",
          label: "Archive",
          icon: ArchiveIcon,
          onSelect: () =>
            choose("archived", "Couldn’t archive this thread.", "Archived"),
        },
      ]
    }
    const info: PageOverflowAction[] = threadId
      ? [
          ...(canShare
            ? [
                {
                  id: "share-thread",
                  label: "Share",
                  icon: Share2Icon,
                  onSelect: () => guests.show(),
                },
              ]
            : []),
          {
            id: "thread-info",
            label: "Thread Info",
            icon: InfoIcon,
            onSelect: openInfo,
          },
        ]
      : []
    if (canStopAgents) info.push({
      id: "stop-agents",
      label: agentsStopped ? "Let Agents Reply" : "Stop Agents",
      icon: agentsStopped ? PlayIcon : PauseIcon,
      onSelect: () => changeAgentReplies(!agentsStopped),
      disabled: agentRepliesMutation.isPending,
    })
    if (guests.nextReview) {
      const target = guests.nextReview
      info.unshift({
        id: "review-guest",
        label: "Review guest messages",
        icon: ListChecksIcon,
        onSelect: () => {
          const first = document.querySelector("[data-guest-review]")
          if (first) first.scrollIntoView({ block: "center" })
          else jumpToMessage(target)
        },
      })
    }
    setPageMeta({
      ...(showBack && {
        backToList: {
          label: "Back to threads",
          onClick: () => navigateNew(false),
        },
      }),
      titleOverride: pageTitle,
      parentTitleOverride: selectedLocationLabel,
      overflowActions:
        canRename && pageTitle
          ? [
              ...info,
              {
                id: "rename-thread",
                label: "Rename",
                icon: PencilIcon,
                onSelect: () => setRenameTitle(pageTitle),
                separatorBefore: info.length > 0,
              },
              ...lifetimeActions(),
            ]
          : info,
      primaryAction:
        guestSpace && showBack && !threadId
          ? undefined
          : {
              label: guestSpace ? "New Thread" : "New thread",
              displayLabel: "Thread",
              icon: PlusIcon,
              onClick: () => navigateNew(true),
            },
    })
    return () => setPageMeta(null)
  }, [
    canStopAgents,
    agentsStopped,
    changeAgentReplies,
    agentRepliesMutation.isPending,
    canRename,
    canShare,
    guests.nextReview,
    threadId,
    openInfo,
    chooseLifetime,
    navigateNew,
    showBack,
    pageTitle,
    selectedLocationLabel,
    setPageMeta,
    thread,
  ])

  const replyTarget = threadQuery.data
    ? resolveReplyTarget(threadQuery.data.thread.messages, replyTo)
    : undefined
  const replyAuthor =
    replyTarget && threadQuery.data
      ? threadQuery.data.thread.identities.find(
          (identity) => identity.id === replyTarget.authorIdentityId
        )
      : undefined
  const composerReplyContext = replyTarget
    ? {
        authorName:
          replyTarget.authorMemberId === threadQuery.data?.viewerMemberId
            ? replyAuthor?.default
              ? "You"
              : (replyAuthor?.name ?? "an earlier identity")
            : (replyAuthor?.name ?? "an earlier participant"),
        excerpt: threadExcerpt(replyTarget.body, 120),
      }
    : undefined
  const clearReplyTarget = () => {
    updateDraftIntent({ replyTo: undefined, responseTo: undefined })
  }
  const changeMentionIdentityIds = (identityIds: string[]) => {
    const nextNotifyIdentityIds = identityIds.filter(
      (identityId) => identityId !== responseIdentityId
    )
    updateDraftIntent({
      notifyIdentityIds: nextNotifyIdentityIds.length
        ? nextNotifyIdentityIds
        : undefined,
    })
  }
  const changeResponseIdentityId = (identityId: string | null) => {
    const nextNotifyIdentityIds = draftMentionIdentityIds.filter(
      (mentionedIdentityId) => mentionedIdentityId !== identityId
    )
    updateDraftIntent({
      notifyIdentityIds: nextNotifyIdentityIds.length
        ? nextNotifyIdentityIds
        : undefined,
      responseIdentityId: identityId,
    })
  }
  const selectReplyTarget = async (messageId: string, responds: boolean) => {
    updateDraftIntent({
      ...(thread?.guestAudience?.[messageId] === "private" && privateAudience
        ? { audience: privateAudience }
        : {}),
      replyTo: messageId,
      responseTo: responds ? messageId : null,
      ...(responds
        ? {
            notifyIdentityIds: draftMentionIdentityIds.length
              ? draftMentionIdentityIds
              : undefined,
            responseIdentityId: null,
          }
        : {}),
    })
    requestAnimationFrame(() => composerRef.current?.focus())
  }
  const threadAction = async (
    operation: () => Promise<unknown>,
    fallback: string
  ): Promise<boolean> => {
    try {
      await operation()
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : fallback)
      return false
    }
  }

  return threadId ? (
    threadQuery.isLoading ? (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    ) : threadQuery.isError ? (
      <ThreadDetailError
        onRetry={() => void threadQuery.refetch()}
        onBack={() => navigateNew(false)}
      />
    ) : threadQuery.data ? (
      <>
        <RenameDialog
          open={renameTitle !== null}
          onClose={() => setRenameTitle(null)}
          currentPath={threadId}
          title={renameTitle ?? threadQuery.data.thread.title}
          itemType="Thread"
          maxLength={THREAD_TITLE_MAX_LENGTH}
          onRename={async (title) => {
            try {
              await renameMutation.mutateAsync({
                threadId,
                title,
                expectedTitle: renameTitle ?? threadQuery.data.thread.title,
              })
            } catch (error) {
              void threadQuery.refetch()
              return error instanceof Error
                ? error.message
                : "Could not rename thread"
            }
          }}
        />

        {guests.header}
        <div className="min-h-0 flex-1">
          <ThreadTimeline
            composerDisabled={!!guests.privateComposer}
            guestRows={guests.rows.length ? guests.rows : undefined}
            guestFooters={guests.footers.size ? guests.footers : undefined}
            threadId={threadId}
            key={`${threadLocationKey(selectedLocation)}:${threadId}`}
            location={selectedLocation}
            {...(openAt &&
            !openAt.startsWith("guest_") &&
            openAt !== docked?.messageId
              ? { openAt }
              : {})}
            {...(openKey ? { openKey } : {})}
            messages={shownMessages}
            members={threadQuery.data.thread.members}
            identities={threadQuery.data.thread.identities}
            targetIdentities={targetIdentities}
            targetMembers={targetMembers}
            activities={agentsStopped ? [] : threadQuery.data.activities}
            viewerMemberId={threadQuery.data.viewerMemberId}
            viewerIdentityId={threadQuery.data.viewerIdentityId}
            implicitResponseIdentityId={directAgent?.id}
            onComment={(message, quote) => addComment.current?.(message, quote)}
            onReply={(messageId) => void selectReplyTarget(messageId, false)}
            onRespond={(messageId) => void selectReplyTarget(messageId, true)}
            onAssign={(messageId, identityId) =>
              void threadAction(
                () =>
                  replyMutations.assignMessage.mutateAsync({
                    threadId,
                    messageId,
                    identityId,
                  }),
                "Could not update assignment"
              )
            }
            onReact={(messageId, emoji, remove) => {
              const data = threadQuery.data
              const viewer = data.thread.members.find(
                (member) => member.id === data.viewerMemberId
              )
              const message = data.messages.find(
                (candidate) => candidate.id === messageId
              )
              void threadAction(
                () =>
                  replyMutations.react.mutateAsync({
                    threadId,
                    messageId,
                    emoji,
                    remove,
                    reactions: withOwnReaction(
                      message?.reactions,
                      {
                        id: data.viewerMemberId,
                        name: viewer?.name ?? "You",
                        kind: "human",
                      },
                      emoji,
                      remove
                    ),
                  }),
                "Could not react"
              )
            }}
            hasOlder={threadQuery.data.hasOlder}
            loadingOlder={replyMutations.loadOlder.isPending}
            onLoadOlder={() =>
              void threadAction(
                () =>
                  replyMutations.loadOlder.mutateAsync({
                    threadId,
                    before: threadQuery.data.oldestCursor,
                  }),
                "Could not load earlier messages"
              )
            }
            onLoadReplyTarget={async (messageId) => {
              await threadAction(
                () =>
                  replyMutations.loadReplyTarget.mutateAsync({
                    threadId,
                    messageId,
                  }),
                "Could not load the replied-to message"
              )
            }}
            {...(chat && liveChat
              ? {
                  places: liveChat.places,
                  turns: agentsStopped ? [] : liveChat.turns ?? [],
                  openAsks: liveChat.openAsks,
                  onOpenInfo: openInfo,
                }
              : {})}
            {...(chat && canRename
              ? {
                  // Only who can manage the thread settles its failed asks.
                  onSettleFailed: async (messageId, identityId, action) => {
                    const settled = await threadAction(
                      () =>
                        settleFailedThreadAsk(
                          selectedLocation,
                          threadId,
                          messageId,
                          identityId,
                          action
                        ),
                      action === "retry"
                        ? "Could not retry"
                        : "Could not withdraw"
                    )
                    // Read the thread again, so it is right even when its
                    // socket is down and no event brings the change.
                    if (settled)
                      void queryClient.invalidateQueries({
                        queryKey: threadQueryKeys.detail(
                          selectedLocation,
                          threadId
                        ),
                        exact: true,
                      })
                    return settled
                  },
                }
              : {})}
          />
        </div>

        {infoMounted ? (
          <Suspense fallback={null}>
            <ThreadInfoDialog
              open={infoOpen}
              onShare={
                canShare
                  ? () => {
                      setInfoOpen(false)
                      guests.show()
                    }
                  : undefined
              }
              location={selectedLocation}
              threadId={threadId}
              newestId={newestId}
              onJump={(messageId) => {
                setInfoOpen(false)
                jumpToMessage(messageId)
              }}
              onOpenChange={setInfoOpen}
              members={threadQuery.data.thread.members}
              viewerMemberId={threadQuery.data.viewerMemberId}
              messages={threadQuery.data.thread.messages}
              latestSequence={
                threadQuery.data.thread.messages.at(-1)?.sequence ?? 0
              }
              places={liveChat?.places ?? []}
              turns={agentsStopped ? [] : liveChat?.turns ?? []}
              activities={agentsStopped ? [] : threadQuery.data.activities}
              openAsks={liveChat?.openAsks}
            />
          </Suspense>
        ) : null}

        <div className="shrink-0 px-4 sm:px-6">
          <TipCard
            tip="threadsMeet"
            className="mx-auto mb-3 max-h-[30dvh] max-w-3xl overflow-y-auto"
          />
        </div>
        {guests.privateComposer ?? (
          <>
            {agentsStopped && (
              <div role="status" className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 pb-2 text-sm text-muted-foreground sm:px-6">
                <span className="truncate">Agents stopped by {thread?.members.find((member) => member.id === stoppedBy)?.name ?? "someone"}</span>
                <Button variant="ghost" size="sm" className="-mr-3 shrink-0" disabled={agentRepliesMutation.isPending} onClick={() => changeAgentReplies(false)}>Let Agents Reply</Button>
              </div>
            )}
            <ThreadFeedback
              onShare={canShare ? guests.show : undefined}
              ref={addComment}
              pending={pending}
              comments={activeDraft.comments}
              identities={threadQuery.data.thread.identities}
              messages={threadQuery.data.thread.messages}
              onChange={(comments) => updateDraftIntent({ comments })}
              onJump={jumpToMessage}
            />
            {guests.retry && (
              <div className="mx-auto flex w-full max-w-3xl items-center justify-between px-4 text-sm">
                Couldn’t load recipients
                <Button variant="outline" size="sm" onClick={guests.retry}>
                  Try again
                </Button>
              </div>
            )}
            {audienceChanged && !guests.loading && (
              <div className="mx-auto flex w-full max-w-3xl items-center justify-between px-4 text-sm">
                Recipients changed
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLeavePrivate(true)}
                >
                  Change recipient
                </Button>
              </div>
            )}
            <ConfirmDialog
              open={leavePrivate}
              onOpenChange={setLeavePrivate}
              title={
                "Move this draft to " +
                [directAgent?.name ?? "the thread", guests.audience]
                  .filter(Boolean)
                  .join(" and ") +
                "?"
              }
              description="The text and attachments will stay in the composer until you send."
              confirmLabel="Move draft"
              onConfirm={resetAudience}
            />
            {docked && (
              <DockedQuestion
                questions={docked}
                note={answersInWords ? draft : ""}
                onChosen={takeDraft}
              />
            )}
            <Composer
              tools={tools}
              ref={composerRef}
              layout="chat"
              value={draft}
              onChange={setDraft}
              onSubmit={() => void submit()}
              pending={pending}
              privateAgent={
                directAgent && guests.audience && !isPrivate
                  ? {
                      name: directAgent.name,
                      select: () => {
                        updateDraftIntent({
                          audience: privateAudience,
                          responseIdentityId: undefined,
                          notifyIdentityIds: undefined,
                        })
                        requestAnimationFrame(() =>
                          composerRef.current?.focus()
                        )
                      },
                    }
                  : undefined
              }
              audience={
                guests.audience && !isPrivate && !answersPrivately
                  ? { names: guests.audience, open: () => guests.show() }
                  : undefined
              }
              disabled={guests.loading}
              canSubmit={
                !audienceChanged && !(threadId && participantsQuery.isFetching)
              }
              error={activeSendError}
              placeholder={
                docked
                  ? answerPlaceholder(docked.question)
                  : agentsStopped ? "Message" : threadPlaceholder(threadMembers.length, directAgent?.name)
              }
              sendLabel={
                isPrivate
                  ? "Send privately to " + directAgent?.name
                  : "Send message"
              }
              replyContext={
                isPrivate || answersPrivately
                  ? {
                      authorName: directAgent?.name ?? "agent",
                      private: true,
                      privateMessage: true,
                      excerpt: composerReplyContext?.excerpt,
                    }
                  : composerReplyContext
              }
              onClearReply={
                answersPrivately
                  ? undefined
                  : isPrivate
                  ? () => {
                      if (
                        draft ||
                        activeDraft.uploads?.length ||
                        activeDraft.comments?.length
                      )
                        setLeavePrivate(true)
                      else resetAudience()
                    }
                  : clearReplyTarget
              }
              mentionTargets={otherIdentities.map((identity) => ({
                id: identity.id,
                name: identity.name,
                participant: identityParticipant(identity, targetMembers),
                description: conversationIdentityDescription(
                  identity,
                  targetMembers,
                  targetIdentities
                ),
              }))}
              mentionIdentityIds={draftMentionIdentityIds}
              onMentionIdentityIdsChange={changeMentionIdentityIds}
              onMentionSelect={(identityId) => {
                const identity = targetIdentities.find(
                  (candidate) => candidate.id === identityId
                )
                // In a chat, the mention is the ask.
                if (
                  !chat &&
                  identity &&
                  threadMentionRequestsResponse(threadMembers, identity) &&
                  (responseIdentityId === undefined ||
                    responseIdentityId === null)
                ) {
                  changeResponseIdentityId(identityId)
                }
              }}
              toolbarActions={
                chat || isPrivate || agentsStopped ? undefined : (
                  <ThreadIntentToolbar
                    identities={targetIdentities.filter(
                      (identity) =>
                        identity.id !== threadQuery.data.viewerIdentityId
                    )}
                    members={targetMembers}
                    responseIdentityId={
                      directAgentResponseIsImplicit
                        ? undefined
                        : effectiveResponseIdentityId
                    }
                    onResponseIdentityIdChange={changeResponseIdentityId}
                  />
                )
              }
            />
          </>
        )}
      </>
    ) : (
      <Empty className="min-h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessageCircleIcon />
          </EmptyMedia>
          <EmptyTitle>Thread not found</EmptyTitle>
          <EmptyDescription>
            It may have moved or no longer be available.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigateNew(false)}
          >
            Back to threads
          </Button>
        </EmptyContent>
      </Empty>
    )
  ) : (
    <NewThreadPanel
      tools={tools}
      mentionTargets={otherIdentities.map((identity) => ({
        id: identity.id,
        name: identity.name,
        participant: identityParticipant(identity, targetMembers),
        description: conversationIdentityDescription(
          identity,
          targetMembers,
          targetIdentities
        ),
      }))}
      mentionIdentityIds={draftMentionIdentityIds}
      onMentionIdentityIdsChange={changeMentionIdentityIds}
      participants={participants}
      participantsError={participantsQuery.isError}
      recipient={chosenRecipient}
      onRecipientChange={setRecipient}
      draft={draft}
      onDraftChange={setDraft}
      onSubmit={() => void submit()}
      pending={pending}
      error={activeSendError}
      composerRef={composerRef}
      locationControl={locationControl}
      locationLabel={locationLabel(createLocation)}
      onRetryParticipants={() => void participantsQuery.refetch()}
      onBack={() => navigateNew(false)}
    />
  )
}

function ThreadIntentToolbar({
  identities,
  members,
  responseIdentityId,
  onResponseIdentityIdChange,
}: {
  identities: ConversationIdentityOption[]
  members: ParticipantRef[]
  responseIdentityId?: string
  onResponseIdentityIdChange: (identityId: string | null) => void
}) {
  return responseIdentityId ? (
    <ThreadResponseIdentityMenu
      identities={identities}
      members={members}
      value={responseIdentityId}
      onChange={(identityId) => onResponseIdentityIdChange(identityId)}
      onClear={() => onResponseIdentityIdChange(null)}
    />
  ) : null
}

/** An identity, drawn with the picture of the member it speaks for. */
function identityParticipant(
  identity: ConversationIdentityOption,
  members: ParticipantRef[]
): ParticipantRef | undefined {
  const member = members.find((candidate) => candidate.id === identity.memberId)
  return member ? { ...member, name: identity.name } : undefined
}

function ThreadResponseIdentityMenu({
  identities,
  members,
  value,
  onChange,
  onClear,
}: {
  identities: ConversationIdentityOption[]
  members: ParticipantRef[]
  value: string
  onChange: (identityId: string) => void
  onClear: () => void
}) {
  const selected = identities.find((identity) => identity.id === value)
  const selectedParticipant = selected
    ? identityParticipant(selected, members)
    : undefined
  const [open, setOpen] = useState(false)
  if (!selected) return null

  return (
    <div className="flex h-8 shrink-0 items-center rounded-full bg-surface-selected text-primary-text max-sm:h-11">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <TooltipProvider delay={500}>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="max-w-48 min-w-0 rounded-s-full rounded-e-none px-2 text-primary-text hover:text-primary-text max-sm:h-11 max-sm:max-w-[28vw]"
                      aria-label={`Change ${selected.name}`}
                    />
                  }
                />
              }
            >
              <span aria-hidden="true">
                <ThreadParticipantAvatar
                  participant={selectedParticipant}
                  className="size-5"
                />
              </span>
              <span className="truncate">{selected.name}</span>
            </TooltipTrigger>
            <TooltipContent>
              Requests a reply from {selected.name}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <DropdownMenuContent className="min-w-56">
          <DropdownMenuRadioGroup
            aria-label="Reply from"
            value={value}
            onValueChange={(identityId) => {
              onChange(identityId)
              setOpen(false)
            }}
          >
            {identities.map((identity) => {
              const description = conversationIdentityDescription(
                identity,
                members,
                identities
              )
              return (
                <DropdownMenuRadioItem key={identity.id} value={identity.id}>
                  <ParticipantRow
                    participant={identityParticipant(identity, members)}
                    name={identity.name}
                    hint={description}
                  />
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="me-0.5 shrink-0 rounded-full text-muted-foreground hover:text-foreground max-sm:size-10"
        aria-label={`Clear ${selected.name}`}
        onClick={onClear}
      >
        <XIcon />
      </Button>
    </div>
  )
}

function ThreadDetailError({
  onRetry,
  onBack,
}: {
  onRetry: () => void
  onBack: () => void
}) {
  return (
    <Empty className="min-h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlertIcon />
        </EmptyMedia>
        <EmptyTitle>Could not load this thread</EmptyTitle>
        <EmptyDescription>
          Check the connection, retry, or return to the thread list.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
        <Button variant="outline" size="sm" onClick={onBack}>
          Back
        </Button>
      </EmptyContent>
    </Empty>
  )
}

function buildSubmissionFingerprint(input: {
  audience?: ThreadDraftState["audience"]
  location: ThreadLocation
  threadId: string
  body: string
  recipientId?: string
  notifyIdentityIds?: string[]
  responseIdentityId?: string
  inReplyTo?: string
  responseTo?: string | null
}): string {
  return JSON.stringify({
    kind: input.threadId ? "reply" : "create",
    audience: input.audience,
    location: input.location,
    threadId: input.threadId || null,
    body: input.body,
    recipientId: input.recipientId ?? null,
    notifyIdentityIds: [...(input.notifyIdentityIds ?? [])].sort(),
    responseIdentityId: input.responseIdentityId ?? null,
    inReplyTo: input.inReplyTo ?? null,
    responseTo: input.responseTo ?? null,
  })
}
