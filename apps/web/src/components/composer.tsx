import {
  chatSizing,
  ChatComposerLayout,
} from "@worktable/ui/components/conversation"
import {
  ThreadAddMenu,
  DocOption,
  DraftTray,
} from "./threads/thread-composer-tools"
import type {
  ThreadDocOption,
  useThreadComposerTools,
} from "./threads/use-thread-composer-tools"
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
  LockKeyholeIcon,
  RotateCwIcon,
  UsersIcon,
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
import { threadMentionSegments } from "@worktable/types"
import {
  insertThreadMention,
  retainedThreadMentionIds,
  threadMentionQuery,
  type ThreadMentionQuery,
  type ThreadMentionTarget,
} from "@/lib/thread-mentions"

interface ComposerProps {
  tools?: ReturnType<typeof useThreadComposerTools>
  privateAgent?: { name: string; select: () => void }
  /** Guests who will see the message, said for as long as it is written. */
  audience?: { names: string; open: () => void }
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
    excerpt?: string
    private?: boolean
    privateMessage?: boolean
  }
  onClearReply?: () => void
  toolbarActions?: ReactNode
  mentionTargets?: ThreadMentionTarget[]
  mentionIdentityIds?: string[]
  onMentionIdentityIdsChange?: (identityIds: string[]) => void
  onMentionSelect?: (identityId: string) => void
  placement?: "docked" | "inline"
  /** Chat keeps the controls inline until the message wraps. */
  layout?: "stacked" | "chat"
}

// Pressing send or a mention keeps focus in the text box, so a phone's
// keyboard stays up instead of dropping and coming back.
const keepFocus = (event: { preventDefault(): void }) => event.preventDefault()

const SIZES = {
  chat: chatSizing,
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
  tools,
  privateAgent,
  audience,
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
}: ComposerProps) {
  const line = layout === "chat"
  const sizing = SIZES[line ? "chat" : size]
  const compactMeasure = useRef<HTMLDivElement>(null)
  const [wrapped, setWrapped] = useState(false)
  const expanded = line && value.length > 0 && (wrapped || value.includes("\n"))
  const textStyle = cn(sizing.text, expanded && "px-2.5 pb-1")
  // Measure at the compact width even when the field spans the whole row.
  // Otherwise moving the buttons down can make the text fit and flip it back.
  useLayoutEffect(() => {
    const measure = compactMeasure.current
    if (!measure) return
    const observer = new ResizeObserver(([entry]) => {
      setWrapped(
        entry.contentRect.height >
          parseFloat(getComputedStyle(measure).lineHeight) + 1
      )
    })
    observer.observe(measure)
    return () => observer.disconnect()
  }, [line])
  const errorId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mentionAnchorRef = useRef<HTMLSpanElement>(null)
  const mentionMirrorRef = useRef<HTMLDivElement>(null)
  const [mention, setMention] = useState<ThreadMentionQuery>()
  const [activeId, setActiveId] = useState<string>()
  const [docsOnly, setDocsOnly] = useState(false)
  const docTrigger = useRef<{ original: string; inserted: string } | undefined>(
    undefined
  )
  const ready =
    !pending &&
    !disabled &&
    canSubmit &&
    !tools?.busy &&
    Boolean(value.trim() || tools?.hasContent)
  const closePicker = (cancel = false) => {
    if (cancel && docsOnly && docTrigger.current?.inserted === value) {
      onChange(docTrigger.current.original)
    }
    docTrigger.current = undefined
    setMention(undefined)
    tools?.query(undefined)
    setDocsOnly(false)
    setActiveId(undefined)
  }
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
  const people =
    mention && !docsOnly
      ? mentionTargets
          .filter((target) =>
            target.name
              .toLocaleLowerCase()
              .includes(mention.query.toLocaleLowerCase())
          )
          .slice(0, 6)
      : []
  const mentionOptions: (ThreadMentionTarget | ThreadDocOption)[] = mention
    ? [...people, ...(tools?.options ?? [])]
    : []
  const showPicker =
    mentionOptions.length > 0 ||
    Boolean(mention && (docsOnly || tools?.retrySearch))
  const activeMentionIndex = Math.max(
    0,
    mentionOptions.findIndex((item) => item.id === activeId)
  )
  const activeMentionOption = mentionOptions[activeMentionIndex]
  const mentionListId = useId()
  const mentionedNames = mentionTargets
    .filter((target) => mentionIdentityIds.includes(target.id))
    .map((target) => target.name)

  const sendButton = (
    <TooltipProvider delay={500}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              className="shrink-0 rounded-full max-sm:size-11"
              aria-label={label}
              disabled={!ready}
              onMouseDown={keepFocus}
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

  const updateMentionQuery = (nextValue: string, cursor: number) => {
    const nextMention = threadMentionQuery(nextValue, cursor)
    setMention(nextMention)
    tools?.query(nextMention?.query)
    if (!nextMention) setDocsOnly(false)
    setActiveId(undefined)
  }

  const addMenu = tools ? (
    <ThreadAddMenu
      privateAgent={privateAgent}
      disabled={pending || disabled}
      add={tools.add}
      docs={() => {
        const cursor = textareaRef.current?.selectionStart ?? value.length
        const prefix = value.slice(0, cursor)
        const next = prefix + (prefix && !/\s$/.test(prefix) ? " " : "") + "@"
        const inserted = next + value.slice(cursor)
        docTrigger.current = { original: value, inserted }
        onChange(inserted)
        setDocsOnly(true)
        updateMentionQuery(next, next.length)
        requestAnimationFrame(() => {
          textareaRef.current?.focus()
          textareaRef.current?.setSelectionRange(next.length, next.length)
        })
      }}
    />
  ) : null

  const selectMention = (target: ThreadMentionTarget | ThreadDocOption) => {
    if (!mention) return
    if ("doc" in target) {
      void tools?.link(target, mention)
      closePicker()
      requestAnimationFrame(() => {
        const box = textareaRef.current
        if (!box) return
        const end = mention.end + box.value.length - value.length
        box.focus()
        box.setSelectionRange(end, end)
      })
      return
    }
    const inserted = insertThreadMention(value, mention, target)
    onChange(inserted.value)
    onMentionIdentityIdsChange?.([
      ...new Set([...mentionIdentityIds, target.id]),
    ])
    onMentionSelect?.(target.id)
    closePicker()
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(inserted.cursor, inserted.cursor)
    })
  }

  const textField = (
    <div
      className={cn(
        "relative w-full min-w-0 flex-1",
        line &&
          (expanded ? "col-span-full row-start-1" : "col-start-2 row-start-2")
      )}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div
          ref={mentionMirrorRef}
          className={cn(
            textStyle,
            // Spans would otherwise take the global span letter
            // spacing, wider than the textarea's.
            "box-content break-words whitespace-pre-wrap text-foreground [&_span]:tracking-[inherit]"
          )}
        >
          <MentionOverlayText
            value={value.slice(0, mention?.end ?? value.length)}
            names={mentionedNames}
            docTokens={tools?.docTokens}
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
              docTokens={tools?.docTokens}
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
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (mention && mentionOptions.length > 0) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault()
              const next =
                (activeMentionIndex +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  mentionOptions.length) %
                mentionOptions.length
              const id = mentionOptions[next]!.id
              setActiveId(id)
              document
                .getElementById(mentionListId + "-" + id)
                ?.scrollIntoView({ block: "nearest" })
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
            closePicker(true)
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
            if (mention && (docsOnly || tools?.searching)) return
            if (ready) onSubmit()
          }
        }}
        rows={line ? 1 : 2}
        maxLength={maxLength}
        disabled={disabled}
        aria-invalid={Boolean(error)}
        aria-describedby={
          error
            ? [descriptionId, errorId].filter(Boolean).join(" ")
            : descriptionId
        }
        {...(tools || mentionTargets.length > 0
          ? {
              role: "combobox",
              "aria-autocomplete": "list" as const,
              "aria-expanded": showPicker,
              "aria-controls": showPicker ? mentionListId : undefined,
              "aria-activedescendant": activeMentionOption
                ? `${mentionListId}-${activeMentionOption.id}`
                : undefined,
            }
          : {})}
        placeholder={placeholder}
        className={cn(
          textStyle,
          "scroll-fade relative z-1 max-h-40 w-full overflow-y-auto text-transparent caret-foreground selection:bg-primary/20 selection:text-foreground placeholder:font-normal placeholder:text-muted-foreground",
          line ? "min-h-11" : "min-h-[calc(2lh+1rem)]"
        )}
      />
      <Popover
        open={showPicker}
        onOpenChange={(open) => {
          if (!open) closePicker(true)
        }}
      >
        {showPicker ? (
          <PopoverContent
            anchor={mentionAnchorRef}
            align="start"
            side={line && placement === "docked" ? "top" : "bottom"}
            sideOffset={4}
            initialFocus={false}
            finalFocus={false}
            className="max-h-72 w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-1"
          >
            <div
              id={mentionListId}
              role="listbox"
              aria-label={tools ? "People, agents and Docs" : "Mention someone"}
            >
              {!mentionOptions.length && !tools?.retrySearch && (
                <div
                  role="status"
                  className="px-2 py-3 text-sm text-muted-foreground"
                >
                  {tools?.searching
                    ? "Searching…"
                    : mention?.query
                      ? "No matching Docs or files"
                      : "Type to search Docs and files"}
                </div>
              )}
              {mentionOptions.map((target, index) => (
                <div key={target.id}>
                  {tools && (index === 0 || index === people.length) && (
                    <div className="flex items-center justify-between px-2 py-1.5 text-xs font-medium text-muted-foreground">
                      {"doc" in target ? "Docs and files" : "People and agents"}
                    </div>
                  )}
                  <button
                    id={`${mentionListId}-${target.id}`}
                    type="button"
                    role="option"
                    aria-selected={target.id === activeMentionOption?.id}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-accent aria-selected:bg-accent max-sm:min-h-11"
                    onMouseDown={keepFocus}
                    onClick={() => selectMention(target)}
                  >
                    {"doc" in target ? (
                      <DocOption option={target} />
                    ) : (
                      <ParticipantRow
                        participant={target.participant}
                        name={target.name}
                        hint={target.description}
                      />
                    )}
                  </button>
                </div>
              ))}
            </div>
            {tools?.retrySearch && (
              <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
                Results may be incomplete
                <Button
                  size="xs"
                  variant="ghost"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={tools.retrySearch}
                >
                  Search again
                </Button>
              </div>
            )}
          </PopoverContent>
        ) : null}
      </Popover>
    </div>
  )

  return (
    <div
      onDragOver={(event) => {
        if (tools && event.dataTransfer.types.includes("Files"))
          event.preventDefault()
      }}
      onDrop={(event) => {
        if (tools && event.dataTransfer.files.length) {
          event.preventDefault()
          if (!pending && !disabled)
            tools.add(Array.from(event.dataTransfer.files))
        }
      }}
      onPaste={(event) => {
        if (tools && event.clipboardData.files.length) {
          event.preventDefault()
          if (!pending && !disabled)
            tools.add(Array.from(event.clipboardData.files))
        }
      }}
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
        <InputGroup
          aria-label={boxLabel}
          className={cn(
            "well well-interactive overflow-hidden",
            // An empty box disables only its send button; the box itself
            // looks disabled only when it is.
            "has-disabled:bg-(--well-bg) has-disabled:opacity-100 dark:has-disabled:bg-(--well-bg) data-disabled:opacity-50",
            line && "h-auto flex-col items-stretch",
            sizing.box
          )}
          data-disabled={disabled || undefined}
        >
          {audience && (
            <InputGroupAddon
              align="block-start"
              className="px-4 pt-3 pb-0 text-xs font-normal"
            >
              <button
                type="button"
                className="flex min-w-0 items-center gap-1.5 text-muted-foreground hover:text-foreground"
                onClick={audience.open}
              >
                <UsersIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">Shared with {audience.names}</span>
              </button>
            </InputGroupAddon>
          )}
          {tools?.tray && <DraftTray {...tools.tray} />}
          {replyContext ? (
            <InputGroupAddon
              align="block-start"
              className="items-start gap-2.5 px-4 pt-3.5 pb-0 text-sm font-normal"
            >
              {replyContext.private ? (
                <LockKeyholeIcon
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              ) : (
                <CornerUpLeftIcon
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 flex-1 leading-5">
                <span className="block truncate font-medium text-foreground/80">
                  {replyContext.privateMessage
                    ? "Private to "
                    : replyContext.private
                      ? "Private reply to "
                      : "Replying to "}
                  {replyContext.authorName}
                </span>
                {replyContext.excerpt && (
                  <span className="block truncate text-muted-foreground">
                    {replyContext.excerpt}
                  </span>
                )}
              </span>
              {onClearReply ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="-my-1 shrink-0 rounded-full"
                  aria-label={
                    replyContext.privateMessage
                      ? "Exit private message"
                      : "Remove reply"
                  }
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
          ) : (
            <ChatComposerLayout
              tools={
                <>
                  {addMenu}
                  {toolbarActions}
                </>
              }
              send={sendButton}
              measure={
                <div
                  ref={compactMeasure}
                  className={cn(sizing.text, "break-words whitespace-pre-wrap")}
                >
                  {value}
                  {"\u200b"}
                </div>
              }
            >
              {textField}
            </ChatComposerLayout>
          )}
        </InputGroup>
        {tools?.failedDoc && (
          <div
            role="alert"
            className="mt-2 flex items-center gap-2 px-1 text-xs text-destructive"
          >
            <span className="truncate">
              Couldn’t link {tools.failedDoc.title ?? tools.failedDoc.token}.
            </span>
            <Button size="xs" variant="outline" onClick={tools.retryDocs}>
              Retry link
            </Button>
          </div>
        )}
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
  docTokens,
}: {
  value: string
  names: string[]
  docTokens?: string[]
}) {
  const parts = docTokens?.length ? value.split(/(〔[^〔〕\n]+〕)/g) : [value]
  return parts
    .flatMap((part) =>
      docTokens?.includes(part)
        ? [{ text: part, mention: true }]
        : threadMentionSegments(part, names)
    )
    .map((segment, index) => (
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
