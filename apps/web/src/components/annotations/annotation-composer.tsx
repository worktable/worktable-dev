import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ActivityActor } from "@worktable/types";
import { MessageSquareText, X } from "lucide-react";
import { Button } from "@worktable/ui/components/button";
import { Popover, PopoverContent, PopoverTitle } from "@worktable/ui/components/popover";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog";
import { createClientId } from "@/lib/client-id";
import { clearNote, noteFor } from "@/lib/help/note-draft";
import {
  commentPlaceholder,
  NO_RECIPIENT,
  useCommentRecipients,
} from "@/lib/comment-recipients";
import { setHighlight } from "./passage-text";
import { PassageQuote } from "./passage-quote";
import { useIsMobile } from "@/hooks/use-mobile";
import { ContextPanelHeader, contextPanelDrawerHeader } from "@/components/desktop-context-panel";

const Composer = lazy(() =>
  import("@/components/composer").then((module) => ({ default: module.Composer }))
);

// Only loads where comments can be sent to someone (Preview agent tools).
const CommentRecipientSelect = lazy(() =>
  import("./comment-recipient").then((module) => ({
    default: module.CommentRecipientSelect,
  }))
);

/** Somewhere on screen that isn't an element here, such as one inside a frame. */
export interface CommentAnchor {
  getBoundingClientRect: () => DOMRect;
  contextElement?: Element;
}

export interface AnnotationDraft {
  blockId: string;
  blockType?: string;
  quote?: string;
  /** The text either side of the quote, to find it again. */
  prefix?: string;
  suffix?: string;
  /** What the comment box opens next to: the selection, or what was pressed. */
  anchor?: Range | Element | CommentAnchor;
}

const DRAFT_HIGHLIGHT = "worktable-comment-draft";

/** Floating UI's view of a range, which keeps up as the page scrolls. */
function anchorFor(anchor: Range | Element | CommentAnchor | undefined) {
  if (!anchor || !(anchor instanceof Range)) return anchor ?? null;
  const context =
    anchor.startContainer instanceof Element
      ? anchor.startContainer
      : anchor.startContainer.parentElement;
  return {
    getBoundingClientRect: () => anchor.getBoundingClientRect(),
    getClientRects: () => anchor.getClientRects(),
    ...(context ? { contextElement: context } : {}),
  };
}

/** Where a comment is written, so it can be sent to whoever changed the Doc. */
export interface CommentContext {
  spaceId: string;
  /** The Doc, for finding who wrote selected text. */
  docPath?: string;
  contributors?: readonly ActivityActor[];
}

/**
 * Writes a comment, sent to the agent that last changed the Doc unless the
 * writer picks someone else. On a wide screen it opens beside what it's about
 * and leaves the Doc in view; on a phone it's a sheet from the bottom.
 */
export function AnnotationComposer({
  draft,
  open,
  onOpenChange,
  onSubmit,
  context,
  contextAction,
  blocked = false,
  label = "Add Comment",
}: {
  draft:
    | (Pick<AnnotationDraft, "quote" | "anchor"> & {
        prefix?: string;
        suffix?: string;
      })
    | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Sends the comment; the box stays open until it's saved. `to` holds the
   * participant it is sent to, or is empty. `key` is the same for every try
   * at sending one draft, so a repeat makes no second comment.
   */
  onSubmit: (body: string, to: string[], key: string) => Promise<unknown>;
  context?: CommentContext;
  contextAction?: React.ReactNode;
  blocked?: boolean;
  /** Names the box for assistive technology, and on a phone, its sheet. */
  label?: string;
}) {
  const [body, setBody] = useState(() =>
    open ? (noteFor(context?.spaceId, context?.docPath) ?? "") : ""
  );
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  // One key per draft, kept current for a send that finishes late.
  const draftKey = useRef("");
  // The text as it is now, for a send that finishes after more typing.
  const latestBody = useRef(body);
  useEffect(() => {
    latestBody.current = body;
  }, [body]);
  const inFlight = useRef(false);
  // Which send may unlock the box: the latest, until the box opens again.
  const sendCount = useRef(0);
  const recipients = useCommentRecipients(
    context?.spaceId,
    context?.contributors,
    open,
    context?.docPath && draft?.quote
      ? { docPath: context.docPath, quote: draft.quote, prefix: draft.prefix, suffix: draft.suffix }
      : undefined
  );
  // Until the writer picks, the comment goes to whoever is suggested.
  const [picked, setPicked] = useState<string | null>(null);
  const recipient = picked ?? recipients?.suggested ?? NO_RECIPIENT;
  const placeholder = commentPlaceholder(
    recipients?.options.find((option) => option.id === recipient)
  );
  // A suggestion waits for who wrote the selection; a choice doesn't.
  const awaitingRecipient = picked === null && Boolean(recipients?.settling);
  const [wasOpen, setWasOpen] = useState(open);
  const isMobile = useIsMobile();
  const anchor = useMemo(() => anchorFor(draft?.anchor), [draft?.anchor]);
  // Opened from a drawer, the box goes inside it: the drawer keeps focus
  // within itself and would take it back from a box outside.
  // Undefined, not null, otherwise: a null container renders nothing.
  const container =
    (draft?.anchor instanceof Element
      ? draft.anchor.closest<HTMLElement>("[data-vaul-drawer]")
      : null) ?? undefined;
  const noteRef = useRef<HTMLTextAreaElement>(null);

  // Reset each time the composer opens so a prior draft never lingers.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      // A note started from Home's Try Next fills the first box on its Doc.
      setBody(noteFor(context?.spaceId, context?.docPath) ?? "");
      setPicked(null);
      setFailed(false);
      setSending(false);
    }
  }
  useEffect(() => {
    if (!open) return;
    clearNote(context?.spaceId, context?.docPath);
    draftKey.current = createClientId("comment");
    inFlight.current = false;
    sendCount.current += 1;
  }, [open]);

  // Writing moves focus away from the page, which hides the selection; keep
  // the text in view as the thing being commented on.
  const range = draft?.anchor instanceof Range ? draft.anchor : null;
  useEffect(() => {
    if (!open || !range) return;
    setHighlight(DRAFT_HIGHLIGHT, [range]);
    return () => setHighlight(DRAFT_HIGHLIGHT, []);
  }, [open, range]);

  const submit = () => {
    const trimmed = body.trim();
    // A second press can arrive before the first one renders.
    if (!trimmed || blocked || awaitingRecipient || inFlight.current) return;
    const key = draftKey.current;
    inFlight.current = true;
    const send = ++sendCount.current;
    setSending(true);
    setFailed(false);
    let closing = false;
    onSubmit(trimmed, recipients && recipient !== NO_RECIPIENT ? [recipient] : [], key)
      .then(
        () => {
          // Closed and opened again meanwhile: that's a new draft.
          if (draftKey.current !== key) return;
          if (latestBody.current.trim() === trimmed) {
            closing = true;
            onOpenChange(false);
          }
          // Written on while it sent: what was sent is saved, and the rest
          // stays as a new comment to send.
          else draftKey.current = createClientId("comment");
        },
        () => {
          if (draftKey.current === key) setFailed(true);
        }
      )
      .finally(() => {
        // A sent comment's box stays shut to Send while it slides away; a
        // tap then would send it again. Opening the box again lets go, and
        // an earlier send settling late leaves the newer one locked.
        if (closing || sendCount.current !== send) return;
        inFlight.current = false;
        setSending(false);
      });
  };
  // The box loads when it first opens; it takes focus as it arrives.
  const focusOnArrival = useCallback((node: HTMLTextAreaElement | null) => {
    noteRef.current = node;
    node?.focus();
  }, []);
  const composer = (
    <Suspense fallback={<div className="well min-h-24 rounded-2xl" />}>
      {contextAction}
      <Composer
        ref={focusOnArrival}
        value={body}
        onChange={setBody}
        onSubmit={submit}
        pending={sending}
        error={failed ? "Couldn't send the comment." : undefined}
        disabled={!draft}
        canSubmit={!blocked && !awaitingRecipient}
        placeholder={placeholder}
        label={label}
        sendLabel="Send comment"
        size={isMobile ? "regular" : "compact"}
        placement="inline"
        toolbarActions={
          recipients && (
            <Suspense fallback={null}>
              <CommentRecipientSelect recipients={recipients} value={recipient} onChange={setPicked} />
            </Suspense>
          )
        }
      />
    </Suspense>
  );

  if (isMobile || !anchor) {
    return (
      <ResponsiveDialog open={open} onOpenChange={onOpenChange} keyboardFriendly>
        <ResponsiveDialogContent mobileBodyClassName="px-0 pt-0">
          <ResponsiveDialogHeader className={isMobile ? "pb-0" : "sr-only"}>
            {isMobile ? (
              <ContextPanelHeader
                title={label}
                titleAs={ResponsiveDialogTitle}
                icon={<MessageSquareText className="size-4 shrink-0 text-primary" />}
                className={contextPanelDrawerHeader}
                actions={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Close comment composer"
                    onClick={() => onOpenChange(false)}
                  >
                    <X />
                  </Button>
                }
              />
            ) : (
              <ResponsiveDialogTitle>{label}</ResponsiveDialogTitle>
            )}
            <ResponsiveDialogDescription className="sr-only">
              {draft?.quote ? "About the selected text." : "About this part of the Doc."}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className={isMobile ? "mx-0 px-4 pt-3 [scrollbar-gutter:auto]" : undefined}>
            {draft?.quote && (
              <PassageQuote className="line-clamp-3">{draft.quote}</PassageQuote>
            )}
            {composer}
          </ResponsiveDialogBody>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        // A stray click elsewhere mustn't throw away what's been written.
        if (
          !next &&
          (details.reason === "outside-press" || details.reason === "focus-out") &&
          body.trim()
        )
          return;
        onOpenChange(next);
      }}
    >
      <PopoverContent
        anchor={anchor}
        container={container}
        side="bottom"
        align="start"
        sideOffset={8}
        initialFocus={noteRef}
        // The box's corners follow the field's, a padding's width out.
        className="w-80 rounded-[1.5rem] p-2"
      >
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        {composer}
      </PopoverContent>
    </Popover>
  );
}
