import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  Check,
  ChevronLeft,
  MessageSquareText,
  RotateCcw,
  X,
} from "lucide-react"
import { EmptyPlace } from "@worktable/ui/components/empty-place"
import { htmlElementName, type Annotation } from "@worktable/types"
import { Badge } from "@worktable/ui/components/badge"
import { Button } from "@worktable/ui/components/button"
import { InfoTip } from "@worktable/ui/components/info-tip"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@worktable/ui/components/tooltip"
import { cn } from "@worktable/ui/lib/utils"
import { Composer } from "@/components/composer"
import { ContextPanelHeader, contextPanelDrawerHeader } from "@/components/desktop-context-panel"
import { PassageQuote } from "./passage-quote"
import { RelativeTime } from "@/lib/time"
import { authorName } from "./comment-author"
import { CommentAvatar, CommentMessage } from "./comment-message"
import { ThreadMarkdownProvider } from "@/components/threads/thread-markdown"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { useWorkspace } from "@/lib/queries"
import { useCommentReaction } from "@/lib/annotations-queries"
import { withOwnReaction } from "@/lib/reactions"

type CommentRequest = NonNullable<Annotation["requests"]>[number];

type RequestState = "sent" | "delivered" | "read" | "replied";

/**
 * Where each recipient is with the comment, as far as Worktable knows. Every
 * kind of agent shows the same states.
 */
function requestState(request: CommentRequest): RequestState {
  if (request.status === "replied") return "replied";
  if (request.readAt) return "read";
  return request.deliveredAt ? "delivered" : "sent";
}

const STATE_LABEL: Record<RequestState, (names: string) => string> = {
  sent: (names) => `To ${names}`,
  delivered: (names) => `Delivered to ${names}`,
  read: (names) => `Read by ${names}`,
  replied: (names) => `Replied by ${names}`,
};

function openRequests(annotation: Annotation): CommentRequest[] {
  const latest = new Map<string, CommentRequest>();
  for (const request of annotation.requests ?? []) latest.set(request.to.id, request);
  return [...latest.values()].filter((request) => request.status !== "withdrawn");
}

/**
 * Agents that haven't been shown the comment yet. One that answers on its own
 * is shown it at once, so these see it when they next work in its Space.
 */
function agentsNotShown(annotation: Annotation): string[] {
  return openRequests(annotation)
    .filter((request) => request.to.kind === "agent" && requestState(request) === "sent")
    .map((request) => request.to.name);
}

/** Who the comment went to, and how far each of them has got with it. */
function recipientsLine(annotation: Annotation, selfId?: string): string | null {
  const requests = openRequests(annotation);
  if (requests.length === 0) return null;
  return (["sent", "delivered", "read", "replied"] as const)
    .map((state) => {
      const names = requests
        .filter((request) => requestState(request) === state)
        .map((request) => (request.to.id === selfId ? "you" : request.to.name));
      return names.length ? STATE_LABEL[state](names.join(", ")) : null;
    })
    .filter(Boolean)
    .join(" · ");
}

export interface AnnotationPanelContentProps {
  /** Replaces the list heading; false lets a surrounding panel own it. */
  header?: ReactNode
  /** Whether one comment is open in full, in place of the list. */
  onThreadOpenChange?: (open: boolean) => void
  /** Can't resolve, reopen or add comments from the panel. */
  readOnly?: boolean
  /** May reply; with Teams a viewer may. Defaults to not readOnly. */
  canReply?: boolean
  annotations: Annotation[]
  momentLabel?: (annotation: Annotation) => string | undefined
  onMoment?: (annotation: Annotation) => void
  activeAnnotationId?: string | null
  onSelectAnnotation: (annotation: Annotation) => void
  /** Back from a comment to the list: lets go of the one chosen. */
  onDeselectAnnotation?: () => void
  onResolve: (annotationId: string) => void
  onReopen: (annotationId: string) => void
  /** Sends a reply; the box keeps the text until it's saved. */
  onReply: (annotationId: string, body: string) => Promise<unknown>
  onClose?: () => void
  /** When provided, renders a compose button in the header (used where there
   *  is no editor to attach annotations from — e.g. the HTML doc route). */
  onCompose?: (trigger: HTMLElement) => void;
  composeLabel?: string;
  /** Overrides the empty-state hint for surfaces without a block editor. */
  emptyHint?: string;
  /** Comments whose passage is no longer in the Doc. */
  detachedIds?: ReadonlySet<string>;
  /** Names that group where it isn't text that changed. */
  detachedLabel?: string;
  /** Shows the version of the Doc that still has a comment's passage. */
  onOriginal?: (annotation: Annotation) => void;
  className?: string;
}

export function AnnotationPanelContent({
  header,
  onThreadOpenChange,
  readOnly = false,
  canReply = !readOnly,
  annotations,
  activeAnnotationId,
  momentLabel,
  onMoment,
  onSelectAnnotation,
  onDeselectAnnotation,
  onResolve,
  onReopen,
  onReply,
  onClose,
  onCompose,
  composeLabel,
  emptyHint,
  detachedIds,
  detachedLabel = "Text Changed",
  onOriginal,
  className,
}: AnnotationPanelContentProps) {
  const [showResolved, setShowResolved] = useState(false);
  const scrollRef = useScrollFade<HTMLDivElement>();
  // The comment shown in full. Choosing a comment's passage in the Doc opens
  // it; Back returns to the list.
  const active = activeAnnotationId ?? null;
  const [openId, setOpenId] = useState<string | null>(active);
  const [seenActive, setSeenActive] = useState<string | null>(active);
  if (active !== seenActive) {
    setSeenActive(active);
    if (active) setOpenId(active);
  }
  const thread = openId
    ? annotations.find((annotation) => annotation.id === openId)
    : undefined;
  const threadOpen = thread !== undefined
  useLayoutEffect(() => onThreadOpenChange?.(threadOpen), [onThreadOpenChange, threadOpen])
  const changedHeading = useId();
  // Open comments whose text is gone wait in their own group: often the
  // change was the answer, and they can be cleared together.
  const { visible, changed } = useMemo(() => {
    const visible: Annotation[] = [];
    const changed: Annotation[] = [];
    for (const annotation of annotations) {
      const open = annotation.status !== "resolved";
      if (open && detachedIds?.has(annotation.id)) changed.push(annotation);
      else if (open || showResolved) visible.push(annotation);
    }
    return { visible, changed };
  }, [annotations, detachedIds, showResolved]);
  const row = (annotation: Annotation) => (
    <li key={annotation.id}>
      <ThreadRow
        annotation={annotation}
        moment={momentLabel?.(annotation)}
        detached={detachedIds?.has(annotation.id) ?? false}
        onOpen={() => {
          setOpenId(annotation.id);
          onSelectAnnotation(annotation);
        }}
      />
    </li>
  );
  const openCount = annotations.filter(
    (annotation) => annotation.status !== "resolved"
  ).length

  const closeAction = onClose && (
    <Button size="icon-sm" variant="ghost" onClick={onClose} aria-label="Close comments">
      <X className="size-4" />
    </Button>
  );
  const backToComments = () => {
    setOpenId(null)
    onDeselectAnnotation?.()
  }
  const listActions = (
    <>
      {onCompose && !readOnly && (
        <CommentComposeButton onCompose={onCompose} label={composeLabel} />
      )}
      {closeAction}
    </>
  )

  return (
    <aside
      className={cn(
        "flex h-full min-h-0 w-full flex-col bg-transparent",
        className
      )}
    >
      {thread ? (
        <ContextPanelHeader
          className={contextPanelDrawerHeader}
          icon={
            <Button
              size="icon-sm"
              variant="ghost"
              className="-ms-2 hidden in-data-[slot=drawer-content]:inline-flex"
              aria-label="All Comments"
              onClick={backToComments}
            >
              <ChevronLeft className="size-4" />
            </Button>
          }
          title={
            <>
              <span className="hidden in-data-[slot=drawer-content]:inline">Comment</span>
              <Button
                size="sm"
                variant="ghost"
                className="-ms-2 in-data-[slot=drawer-content]:hidden"
                onClick={backToComments}
              >
                <ChevronLeft className="size-4" />
                All Comments
              </Button>
            </>
          }
          actions={
            <>
              {!readOnly &&
                (thread.status === "resolved" ? (
                  <IconAction
                    label="Reopen"
                    onClick={() => onReopen(thread.id)}
                  >
                    <RotateCcw />
                  </IconAction>
                ) : (
                  <IconAction
                    label="Resolve"
                    onClick={() => onResolve(thread.id)}
                  >
                    <Check />
                  </IconAction>
                ))}
              {closeAction}
            </>
          }
        />
      ) : header !== undefined ? (
        header
      ) : (
        <ContextPanelHeader
          className={contextPanelDrawerHeader}
          title="Comments"
          icon={<MessageSquareText className="size-4 shrink-0 text-primary" />}
          meta={
            <Badge
              variant="secondary"
              aria-label={`${openCount} open comments`}
            >
              {openCount}
            </Badge>
          }
          actions={listActions}
        />
      )}
      {thread && momentLabel?.(thread) && (
        <Button size="sm" variant="secondary" className="mx-4 mt-1 self-start tabular-nums"
          disabled={!onMoment} onClick={() => onMoment?.(thread)}>
          {momentLabel(thread)}
        </Button>
      )}
      {thread ? (
        <CommentThread
          key={thread.id}
          annotation={thread}
          readOnly={readOnly}
          canReply={canReply}
          detached={detachedIds?.has(thread.id) ?? false}
          onSelect={() => onSelectAnnotation(thread)}
          onReopen={() => onReopen(thread.id)}
          onReply={(body) => onReply(thread.id, body)}
          onOriginal={onOriginal && (() => onOriginal(thread))}
        />
      ) : (
        <>
          <div
            ref={scrollRef}
            className="scroll-fade min-h-0 flex-1 overflow-auto px-2 pb-3 in-data-[slot=drawer-content]:pt-1"
          >
            {visible.length === 0 && changed.length === 0 ? (
              <EmptyPlace
                icon={MessageSquareText}
                title="No open comments"
                description={emptyHint ?? "Use /comment in the editor to attach context to a block."}
              />
            ) : (
              <>
                {visible.length > 0 && <ul className="space-y-0.5">{visible.map(row)}</ul>}
                {changed.length > 0 && (
                  <section aria-labelledby={changedHeading} className="mt-3 border-t border-border pt-2">
                    <div className="flex min-h-8 items-center justify-between gap-2 px-3">
                      <h3 id={changedHeading} className="text-xs font-medium text-muted-foreground">
                        {detachedLabel} <span className="tabular-nums">{changed.length}</span>
                      </h3>
                      {!readOnly && changed.length > 1 && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => changed.forEach((annotation) => onResolve(annotation.id))}
                        >
                          Resolve All
                        </Button>
                      )}
                    </div>
                    <ul className="space-y-0.5">{changed.map(row)}</ul>
                  </section>
                )}
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center border-t border-border px-3 py-2">
            <Button
              size="xs"
              variant="ghost"
              aria-pressed={showResolved}
              onClick={() => setShowResolved((value) => !value)}
            >
              {showResolved ? "Hide Resolved" : "Show Resolved"}
            </Button>
          </div>
        </>
      )}
    </aside>
  );
}

export function CommentComposeButton({
  onCompose,
  label = "Add Comment",
  iconOnly = false,
}: {
  onCompose: (trigger: HTMLElement) => void
  label?: string
  iconOnly?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={
        <Button
          size={iconOnly ? "icon-sm" : "xs"}
          variant="outline"
          aria-label={label}
          onClick={(event) => onCompose(event.currentTarget)}
        />
      }>
        <MessageSquareText className="size-3.5" />
        {!iconOnly && label}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

interface ThreadMessageLike {
  id: string
  author: Annotation["author"]
  body: string
  createdAt: string
}

/** The comment and its replies, in order. */
function messagesOf(annotation: Annotation): ThreadMessageLike[] {
  return [
    {
      id: annotation.id,
      author: annotation.author,
      body: annotation.body,
      createdAt: annotation.createdAt,
    },
    ...annotation.thread,
  ];
}

/**
 * What a comment is about, in the page's own words: the passage, or the
 * element's text, or the element's name when it has no words.
 */
function quoteOf(annotation: Annotation): string | undefined {
  const target = annotation.target;
  const element = target.type === "widget" ? target.element : undefined;
  if ("quote" in target && target.quote) {
    // A word or a number alone says little: show what it is under too.
    return element?.heading && target.quote.length < 8
      ? `${target.quote} · ${element.heading}`
      : target.quote;
  }
  return element ? htmlElementName(element) : undefined;
}

/** A message as one line of plain text, for the list. */
function previewText(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|_|`|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Where the first agent still waited on is with the comment, in the same
 * words the open comment uses.
 */
function agentStatus(annotation: Annotation): string | null {
  if (annotation.status === "resolved") return null;
  const waiting = openRequests(annotation).find(
    (request) => request.to.kind === "agent" && requestState(request) !== "replied"
  );
  return waiting ? STATE_LABEL[requestState(waiting)](waiting.to.name) : null;
}

/**
 * One comment in the list: its passage, the latest message and who is in
 * it. Opening it shows the whole conversation.
 */
function ThreadRow({
  moment,
  annotation,
  detached,
  onOpen,
}: {
  moment?: string
  annotation: Annotation
  detached: boolean
  onOpen: () => void
}) {
  const quote = quoteOf(annotation);
  const messages = messagesOf(annotation);
  const latest = messages[messages.length - 1]!;
  const people = [
    ...new Map(messages.map((message) => [message.author.id, message.author])).values(),
  ].slice(0, 3);
  const replies = annotation.thread.length;
  const status = agentStatus(annotation);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "grid w-full grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 rounded-lg px-3 py-2.5 text-left outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring",
        annotation.status === "resolved" && "opacity-70"
      )}
    >
      <CommentAvatar author={latest.author} />
      <span className="grid min-w-0 gap-1">
        <span className="flex min-h-6 items-center text-sm/6 font-medium text-foreground">
          <span className="truncate">{authorName(latest.author)}</span>
          {moment && <span className="ml-2 text-xs text-muted-foreground tabular-nums">{moment}</span>}
        </span>
        {quote ? (
          <PassageQuote as="span" presentation="inline" removed={detached} className="line-clamp-2">
            {quote}
          </PassageQuote>
        ) : (
          annotation.title && (
            <span className="truncate text-sm font-medium text-foreground">
              {annotation.title}
            </span>
          )
        )}
        <span className="line-clamp-2 text-[0.84375rem] leading-5 text-foreground/85">
          {previewText(latest.body)}
        </span>
      </span>
      <span className="col-start-2 mt-1 flex min-h-5 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {status ? (
          <>
            <span className="size-1.5 shrink-0 rounded-full bg-accent-bronze" aria-hidden />
            {status}
          </>
        ) : (
          <>
            {people.length > 1 && (
              <span className="flex" aria-hidden>
                {people.map((author) => (
                  <CommentAvatar
                    key={author.id}
                    author={author}
                    className="-ms-1 size-[1.125rem] text-[0.5rem] outline-2 outline-card first:ms-0"
                  />
                ))}
              </span>
            )}
            {annotation.status === "resolved" && <span>Resolved ·</span>}
            {replies > 0 && <span>{replies === 1 ? "1 reply" : `${replies} replies`} ·</span>}
            <RelativeTime iso={latest.createdAt} />
          </>
        )}
      </span>
    </button>
  );
}

/** A comment in full, with every reply and the box to answer it. */
function CommentThread({
  annotation,
  readOnly,
  canReply,
  detached,
  onSelect,
  onReopen,
  onReply,
  onOriginal,
}: {
  annotation: Annotation
  readOnly: boolean
  canReply: boolean
  detached: boolean
  onOriginal?: () => void
  onSelect: () => void
  onReopen: () => void
  onReply: (body: string) => Promise<unknown>
}) {
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [allReplies, setAllReplies] = useState(false);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useScrollFade<HTMLDivElement>();
  const isResolved = annotation.status === "resolved";
  const person = useWorkspace().data?.person;
  const selfId = person?.id;
  const edited = "original" in annotation.target && Boolean(annotation.target.original);
  const recipients = recipientsLine(annotation, selfId);
  const reaction = useCommentReaction(annotation.spaceId);
  // People who may reply may react; a reaction never reopens a comment.
  const reactTo = (messageId?: string) =>
    canReply && person
      ? (emoji: string, remove: boolean) => {
          const self = { id: person.id, name: person.name, kind: "human" as const };
          const previous = messageId
            ? annotation.thread.find((message) => message.id === messageId)?.reactions
            : annotation.reactions;
          reaction.mutate({
            annotationId: annotation.id,
            messageId,
            emoji,
            remove,
            previous,
            optimistic: withOwnReaction(previous, self, emoji, remove),
          });
        }
      : undefined;
  const notShown = isResolved ? [] : agentsNotShown(annotation);
  // Replying to a resolved comment opens it again, which needs the right to.
  const mayReply = canReply && (!isResolved || !readOnly);
  const quote = quoteOf(annotation);
  const replies = annotation.thread;
  // Links in messages resolve in the comment's Space, as in a Thread there.
  const location = useMemo(
    () => ({ kind: "space" as const, spaceId: annotation.spaceId }),
    [annotation.spaceId]
  );
  // A long conversation opens on its latest replies.
  const hidden = allReplies || replies.length <= 6 ? 0 : replies.length - 3;

  const send = () => {
    const trimmed = reply.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setFailed(false);
    onReply(trimmed)
      .then(
        () => {
          // Text written while it sent stays to send next.
          setReply((current) => (current.trim() === trimmed ? "" : current));
          if (isResolved) onReopen();
        },
        () => setFailed(true)
      )
      .finally(() => setSending(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ThreadMarkdownProvider location={location} mentionNames={NO_MENTIONS}>
      <article
        ref={scrollRef}
        aria-label={`Comment by ${authorName(annotation.author)}`}
        className="scroll-fade min-h-0 flex-1 space-y-4 overflow-auto px-4 pt-1 pb-4 in-data-[slot=drawer-content]:pt-3"
      >
        <CommentMessage
          id={annotation.id}
          author={annotation.author}
          body={annotation.body}
          createdAt={annotation.createdAt}
          title={annotation.title}
          reactions={annotation.reactions}
          selfId={selfId}
          onReact={reactTo()}
          onSelectPassage={quote && !detached ? onSelect : undefined}
          passage={quote && (
            <div className="flex items-start gap-2">
              {detached ? (
                <PassageQuote presentation="inline" removed className="min-w-0 flex-1">
                  {quote}
                </PassageQuote>
              ) : (
                <button
                  type="button"
                  data-select-passage
                  onClick={onSelect}
                  className="min-w-0 flex-1 text-left outline-none"
                >
                  <PassageQuote as="span" presentation="inline" className="line-clamp-4">
                    {quote}
                  </PassageQuote>
                </button>
              )}
              {onOriginal && (detached || edited) && (
                // Reserve the button's width without letting its hit area
                // determine the spacing below a one-line quote.
                <div className="flex h-0 shrink-0 items-start">
                  <Button
                    size="xs"
                    variant="ghost"
                    className="relative -top-1.5 text-primary-text"
                    onClick={onOriginal}
                  >
                    Original
                  </Button>
                </div>
              )}
            </div>
          )}
        >
          {(recipients || isResolved) && (
            <p className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
              {[isResolved ? "Resolved" : null, recipients].filter(Boolean).join(" · ")}
              {notShown.length > 0 && (
                <InfoTip label="When they see it" className="size-6">
                  <p>
                    {notShown.length === 1
                      ? `${notShown[0]} sees this when it next works in this Space.`
                      : `${notShown.join(", ")} see this when they next work in this Space.`}
                  </p>
                </InfoTip>
              )}
            </p>
          )}
        </CommentMessage>
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setAllReplies(true)}
            className="ms-8 rounded-sm text-xs font-medium text-primary-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {hidden === 1 ? "1 Earlier Reply" : `${hidden} Earlier Replies`}
          </button>
        )}
        {replies.slice(hidden).map((message) => (
          <CommentMessage
            key={message.id}
            id={message.id}
            author={message.author}
            body={message.body}
            createdAt={message.createdAt}
            reactions={message.reactions}
            selfId={selfId}
            onReact={reactTo(message.id)}
          />
        ))}
      </article>
      </ThreadMarkdownProvider>
      {mayReply && (
        <div className="shrink-0 border-t border-border px-3 pt-2.5 pb-3 in-data-[slot=drawer-content]:border-t-0">
          <Composer
            ref={replyRef}
            value={reply}
            onChange={setReply}
            onSubmit={send}
            pending={sending}
            error={failed ? "Couldn't send the reply." : undefined}
            placeholder={replyPlaceholder(annotation, selfId)}
            label="Reply"
            sendLabel="Send reply"
            size="compact"
            placement="inline"
          />
        </div>
      )}
    </div>
  );
}

const NO_MENTIONS: string[] = [];

/** Names who a reply goes to when it goes to an agent that answered. */
function replyPlaceholder(annotation: Annotation, selfId?: string): string {
  const agents = openRequests(annotation)
    .filter((request) => request.to.kind === "agent" && request.to.id !== selfId)
    .map((request) => request.to.name);
  return agents.length === 1 ? `Reply to ${agents[0]}…` : "Reply…";
}

function IconAction({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            onClick={onClick}
            className="text-muted-foreground hover:text-foreground"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
