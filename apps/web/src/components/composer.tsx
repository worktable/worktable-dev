import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react"
import {
  ArrowUpIcon,
  CornerUpLeftIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "@worktable/ui/components/input-group"
import { Popover, PopoverContent } from "@worktable/ui/components/popover"
import { Separator } from "@worktable/ui/components/separator"
import { Spinner } from "@worktable/ui/components/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@worktable/ui/components/tooltip"
import { cn } from "@worktable/ui/lib/utils"

import { ParticipantRow } from "@/components/participant-select"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { useScrollFadeX } from "@/hooks/use-scroll-fade-x"
import {
  insertThreadMention,
  retainedThreadMentionIds,
  threadMentionSegments,
  threadMentionQuery,
  type ThreadMentionQuery,
  type ThreadMentionTarget,
} from "@/lib/thread-mentions"

interface ComposerProps {
  ref: Ref<HTMLTextAreaElement>
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  pending: boolean
  error?: string
  disabled?: boolean
  placeholder: string
  textareaId?: string
  descriptionId?: string
  maxLength?: number
  submitOnEnter?: boolean
  /** Names the box for assistive tech. */
  label?: string
  /** What the send button does. */
  sendLabel?: string
  /** Sending waits, the text stays editable; e.g. while a recipient settles. */
  canSubmit?: boolean
  /** Compact fits a comment panel or popover. */
  size?: "regular" | "compact"
  replyContext?: {
    authorName: string
    excerpt: string
  }
  onClearReply?: () => void
  toolbarActions?: ReactNode
  mentionTargets?: ThreadMentionTarget[]
  mentionIdentityIds?: string[]
  onMentionIdentityIdsChange?: (identityIds: string[]) => void
  onMentionSelect?: (identityId: string) => void
  placement?: "docked" | "inline"
  /**
   * Chat: a conversation's composer. Several lines with a row of tools and
   * send under them on a wide screen; one line that grows with the text on a
   * phone. Stacked: the text above a row of tools and send, everywhere.
   */
  layout?: "stacked" | "chat"
  /** How a chat composer is framed: a soft card, or a box with a tool bar. */
  chatStyle?: "card" | "bar"
}

const SIZES = {
  card: {
    box: "rounded-[1.375rem] sm:rounded-2xl",
    text: "px-4 py-2.5 text-base leading-6 sm:pt-3 sm:pb-1 md:text-[0.9375rem]",
    toolbar: "",
  },
  bar: {
    box: "rounded-[1.375rem] sm:rounded-xl",
    text: "px-4 py-2.5 text-base leading-6 sm:px-3.5 sm:pt-3 sm:pb-2 md:text-[0.9375rem]",
    toolbar: "",
  },
  regular: {
    box: "rounded-[1.5rem]",
    text: "px-4 pt-3 pb-1 text-base leading-6 md:text-[0.9375rem]",
    toolbar: "px-3 pb-2.5",
  },
  compact: {
    box: "rounded-2xl",
    text: "px-3 pt-3 pb-1 text-base leading-5 md:text-sm",
    toolbar: "px-2 pb-2",
  },
} as const

/**
 * The one box for writing to people and agents: Thread messages, comments
 * and replies to them. By default, Enter sends and Shift+Enter adds a line.
 */
export function Composer({
  ref,
  value,
  onChange,
  onSubmit,
  pending,
  error,
  disabled = false,
  placeholder,
  textareaId,
  descriptionId,
  maxLength = 100_000,
  submitOnEnter = true,
  label: boxLabel = "Write a message",
  sendLabel = "Send message",
  canSubmit = true,
  size = "regular",
  replyContext,
  onClearReply,
  toolbarActions,
  mentionTargets = [],
  mentionIdentityIds = [],
  onMentionIdentityIdsChange,
  onMentionSelect,
  placement = "docked",
  layout = "stacked",
  chatStyle = "card",
}: ComposerProps) {
  const line = layout === "chat"
  const sizing = SIZES[line ? chatStyle : size]
  const errorId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mentionAnchorRef = useRef<HTMLSpanElement>(null)
  const mentionMirrorRef = useRef<HTMLDivElement>(null)
  const [mention, setMention] = useState<ThreadMentionQuery>()
  const [activeMentionIndex, setActiveMentionIndex] = useState(0)
  const textareaFadeRef = useScrollFade<HTMLTextAreaElement>()
  const toolbarRef = useScrollFadeX<HTMLDivElement>()

  // The visible text is drawn in a mirror under the transparent textarea, so
  // it must wrap at the textarea's text width, which narrows when its
  // scrollbar appears. The mirror shares the textarea's padding.
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    const mirror = mentionMirrorRef.current
    if (!textarea || !mirror) return
    const observer = new ResizeObserver(([entry]) => {
      const width = `${entry.contentBoxSize[0].inlineSize}px`
      if (mirror.style.width !== width) mirror.style.width = width
    })
    observer.observe(textarea)
    return () => observer.disconnect()
  }, [])
  const composerTextareaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      textareaRef.current = node
      textareaFadeRef(node)
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref, textareaFadeRef]
  )
  const label = pending ? "Sending" : error ? "Try sending again" : sendLabel
  const mentionOptions = mention
    ? mentionTargets
        .filter((target) =>
          target.name
            .toLocaleLowerCase()
            .includes(mention.query.toLocaleLowerCase())
        )
        .slice(0, 6)
    : []
  const activeMentionOption =
    mentionOptions[
      Math.min(activeMentionIndex, Math.max(mentionOptions.length - 1, 0))
    ]
  const mentionListId = useId()
  const mentionedNames = mentionTargets
    .filter((target) => mentionIdentityIds.includes(target.id))
    .map((target) => target.name)

  const sendButtonWith = (className?: string) => (
    <TooltipProvider delay={500}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              className={cn("shrink-0 rounded-full", className)}
              aria-label={label}
              disabled={pending || disabled || !canSubmit || !value.trim()}
              onClick={onSubmit}
            />
          }
        >
          {pending ? (
            <Spinner decorative />
          ) : error ? (
            <RotateCwIcon aria-hidden="true" />
          ) : (
            <ArrowUpIcon aria-hidden="true" />
          )}
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
  const sendButton = sendButtonWith("max-sm:size-11")

  const updateMentionQuery = (nextValue: string, cursor: number) => {
    const nextMention = threadMentionQuery(nextValue, cursor)
    setMention(nextMention)
    setActiveMentionIndex(0)
  }

  const selectMention = (target: ThreadMentionTarget) => {
    if (!mention) return
    const inserted = insertThreadMention(value, mention, target)
    onChange(inserted.value)
    onMentionIdentityIdsChange?.([
      ...new Set([...mentionIdentityIds, target.id]),
    ])
    onMentionSelect?.(target.id)
    setMention(undefined)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(inserted.cursor, inserted.cursor)
    })
  }

  const textField = (
    <div className="relative w-full min-w-0 flex-1">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div
          ref={mentionMirrorRef}
          className={cn(
            sizing.text,
            // Spans would otherwise take the global span letter
            // spacing, wider than the textarea's.
            "box-content break-words whitespace-pre-wrap text-foreground [&_span]:tracking-[inherit]"
          )}
        >
          <MentionOverlayText
            value={value.slice(0, mention?.end ?? value.length)}
            names={mentionedNames}
          />
          {mention ? (
            <span
              ref={mentionAnchorRef}
              className="inline-block h-5 w-0 align-text-bottom"
            />
          ) : null}
          {mention ? (
            <MentionOverlayText
              value={value.slice(mention.end)}
              names={mentionedNames}
            />
          ) : null}
          {"\u200b"}
        </div>
      </div>
      <InputGroupTextarea
        ref={composerTextareaRef}
        id={textareaId}
        value={value}
        onChange={(event) => {
          const nextValue = event.target.value
          onChange(nextValue)
          onMentionIdentityIdsChange?.(
            retainedThreadMentionIds(
              nextValue,
              mentionIdentityIds,
              mentionTargets
            )
          )
          updateMentionQuery(
            nextValue,
            event.target.selectionStart ?? nextValue.length
          )
        }}
        onClick={(event) =>
          updateMentionQuery(
            event.currentTarget.value,
            event.currentTarget.selectionStart ?? value.length
          )
        }
        onScroll={(event) => {
          if (!mentionMirrorRef.current) return
          mentionMirrorRef.current.style.transform = `translate(${-event.currentTarget.scrollLeft}px, ${-event.currentTarget.scrollTop}px)`
        }}
        onKeyDown={(event) => {
          if (mention && mentionOptions.length > 0) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault()
              setActiveMentionIndex((current) =>
                event.key === "ArrowDown"
                  ? (current + 1) % mentionOptions.length
                  : (current - 1 + mentionOptions.length) %
                    mentionOptions.length
              )
              return
            }
            if (event.key === "Enter" && activeMentionOption) {
              event.preventDefault()
              selectMention(activeMentionOption)
              return
            }
          }
          if (event.key === "Escape" && mention) {
            event.preventDefault()
            setMention(undefined)
            return
          }
          if (
            submitOnEnter &&
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault()
            if (!pending && !disabled && canSubmit && value.trim())
              onSubmit()
          }
        }}
        rows={line ? 1 : 2}
        maxLength={maxLength}
        disabled={disabled}
        aria-invalid={Boolean(error)}
        aria-describedby={
          error ? [descriptionId, errorId].filter(Boolean).join(" ") : descriptionId
        }
        // A list of people to mention opens only where there are any.
        {...(mentionTargets.length > 0
          ? {
              role: "combobox",
              "aria-autocomplete": "list" as const,
              "aria-expanded": mentionOptions.length > 0,
              "aria-controls":
                mentionOptions.length > 0 ? mentionListId : undefined,
              "aria-activedescendant": activeMentionOption
                ? `${mentionListId}-${activeMentionOption.id}`
                : undefined,
            }
          : {})}
        placeholder={placeholder}
        className={cn(
          sizing.text,
          "scroll-fade relative z-1 max-h-40 w-full overflow-y-auto text-transparent caret-foreground selection:bg-primary/20 selection:text-foreground placeholder:text-muted-foreground",
          // A chat composer is one line on a phone, two on a wider screen.
          line ? "min-h-11 sm:min-h-[calc(2lh+1rem)]" : "min-h-[calc(2lh+1rem)]"
        )}
      />
      <Popover
        open={mentionOptions.length > 0}
        onOpenChange={(open) => {
          if (!open) setMention(undefined)
        }}
      >
        {mentionOptions.length > 0 ? (
          <PopoverContent
            anchor={mentionAnchorRef}
            align="start"
            side={line ? "top" : "bottom"}
            sideOffset={4}
            initialFocus={false}
            finalFocus={false}
            className="max-h-48 w-64 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-1"
          >
            <div
              id={mentionListId}
              role="listbox"
              aria-label="Mention someone"
            >
              {mentionOptions.map((target) => (
                <button
                  key={target.id}
                  id={`${mentionListId}-${target.id}`}
                  type="button"
                  role="option"
                  aria-selected={target.id === activeMentionOption?.id}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-accent aria-selected:bg-accent"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectMention(target)}
                >
                  <ParticipantRow
                    participant={target.participant}
                    name={target.name}
                    hint={target.description}
                  />
                </button>
              ))}
            </div>
          </PopoverContent>
        ) : null}
      </Popover>
    </div>
  )

  return (
    <div
      data-composer-layout={layout}
      className={cn(
        placement !== "docked"
          ? "w-full"
          : line
            ? // Clear of the home indicator, which the keyboard covers.
              "shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] in-[[data-keyboard-open]]:pb-2 sm:px-6 sm:pb-4"
            : "shrink-0 px-4 pb-4 sm:px-6 sm:pb-6"
      )}
    >
      <div className={cn(placement === "docked" && "mx-auto max-w-3xl")}>
        <div className="flex items-end gap-2">
          <InputGroup
            aria-label={boxLabel}
            className={cn(
              "well well-interactive overflow-hidden",
              // An empty box disables only its send button; the box itself
              // looks disabled only when it is.
              "has-disabled:bg-(--well-bg) has-disabled:opacity-100 dark:has-disabled:bg-(--well-bg) data-disabled:opacity-50",
              line && "h-auto flex-1 flex-col items-stretch",
              sizing.box
            )}
            data-disabled={disabled || undefined}
          >
            {replyContext ? (
              <InputGroupAddon
                align="block-start"
                className="items-start gap-2.5 px-4 pt-3.5 pb-0 text-sm font-normal"
              >
                <CornerUpLeftIcon
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 leading-5">
                  <span className="block truncate font-medium text-foreground/80">
                    Replying to {replyContext.authorName}
                  </span>
                  <span className="block truncate text-muted-foreground">
                    {replyContext.excerpt}
                  </span>
                </span>
                {onClearReply ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="-my-1 shrink-0 rounded-full"
                    aria-label="Remove reply"
                    onClick={onClearReply}
                  >
                    <XIcon />
                  </Button>
                ) : null}
              </InputGroupAddon>
            ) : null}
            {!line ? (
              <>
                {textField}
                <InputGroupAddon
                  align="block-end"
                  className={cn("justify-end gap-2 pt-0", sizing.toolbar)}
                >
                  {toolbarActions && (
                    <div
                      ref={toolbarRef}
                      className="scroll-fade-x no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
                    >
                      {toolbarActions}
                    </div>
                  )}
                  {sendButton}
                </InputGroupAddon>
              </>
            ) : chatStyle === "card" ? (
              <>
                <div className="flex w-full min-w-0 items-end">
                  {textField}
                  {/* A phone keeps send on the text's line. */}
                  <div className="shrink-0 p-1 sm:hidden">
                    {sendButtonWith("size-9")}
                  </div>
                </div>
                {/* Tools on the left, a place for what's to come; send on the right. */}
                <div
                  className={cn(
                    "flex w-full items-center gap-1 px-2 pb-2",
                    !toolbarActions && "max-sm:hidden"
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    {toolbarActions}
                  </div>
                  <div className="max-sm:hidden">{sendButtonWith("size-8")}</div>
                </div>
              </>
            ) : (
              <>
                {textField}
                <div
                  className={cn(
                    "flex w-full items-center gap-1 border-t border-border/60 px-2 py-1.5",
                    !toolbarActions && "max-sm:hidden"
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    {toolbarActions}
                  </div>
                  <div className="max-sm:hidden">
                    {sendButtonWith("size-8 rounded-lg")}
                  </div>
                </div>
              </>
            )}
          </InputGroup>
          {line && chatStyle === "bar" ? (
            // A phone's send sits beside the box.
            <div className="shrink-0 pb-0.5 sm:hidden">
              {sendButtonWith("size-10")}
            </div>
          ) : null}
        </div>
        {error ? (
          <p
            id={errorId}
            role="alert"
            className="mt-2 px-1 text-xs leading-5 text-destructive"
          >
            {error}
          </p>
        ) : null}
      </div>
    </div>
  )
}

function MentionOverlayText({
  value,
  names,
}: {
  value: string
  names: string[]
}) {
  return threadMentionSegments(value, names).map((segment, index) => (
    <span
      key={`${index}:${segment.text}`}
      className={
        segment.mention
          ? "rounded-sm bg-primary/10 text-primary-text"
          : undefined
      }
    >
      {segment.text}
    </span>
  ))
}

export function ComposerSeparator() {
  return (
    <span className="mx-1 flex h-4 shrink-0 items-stretch" aria-hidden="true">
      <Separator orientation="vertical" />
    </span>
  )
}
