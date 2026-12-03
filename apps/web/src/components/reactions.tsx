import { useState } from "react"
import { SmilePlusIcon } from "lucide-react"
import type { Reaction } from "@worktable/types"
import { groupReactions } from "@/lib/reactions"
import { Button } from "@worktable/ui/components/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@worktable/ui/components/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@worktable/ui/components/tooltip"
import { cn } from "@worktable/ui/lib/utils"

/** The quick picks React offers, with their names. Any other emoji an agent sends shows as it is. */
const QUICK_REACTIONS = [
  { emoji: "👍", name: "Thumbs Up" },
  { emoji: "❤️", name: "Heart" },
  { emoji: "😂", name: "Laughing" },
  { emoji: "🎉", name: "Celebrate" },
  { emoji: "👀", name: "Looking" },
  { emoji: "✅", name: "Done" },
] as const

/** Who reacted with one emoji: "You", "You and Finn", "Sam, Finn and Ada". */
function namesLine(names: string[]): string {
  const ordered = [
    ...names.filter((name) => name === "You"),
    ...names.filter((name) => name !== "You"),
  ]
  return new Intl.ListFormat(undefined, {
    style: "long",
    type: "conjunction",
  }).format(ordered)
}

/**
 * The reactions under a message. Each emoji shows once with its count and,
 * on hover, who reacted. Tapping one adds or takes away your own.
 */
export function MessageReactions({
  reactions,
  selfId,
  onReact,
  className,
}: {
  reactions: readonly Reaction[] | undefined
  selfId: string | undefined
  /** Absent when the viewer can't react here. */
  onReact?: (emoji: string, remove: boolean) => void
  className?: string
}) {
  const groups = groupReactions(reactions, selfId)
  if (groups.length === 0) return null
  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {groups.map((group) => {
        const who = namesLine(group.names)
        return (
          <Tooltip key={group.emoji}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-disabled={onReact ? undefined : true}
                  aria-pressed={onReact ? group.mine : undefined}
                  aria-label={`${group.emoji} ${who}`}
                  onClick={() => onReact?.(group.emoji, group.mine)}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground tabular-nums ring-1 ring-transparent transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    group.mine
                      ? "bg-surface-selected text-foreground ring-primary/40"
                      : "bg-surface-inset",
                    onReact
                      ? "cursor-pointer hover:bg-surface-hover hover:text-foreground"
                      : "cursor-default"
                  )}
                />
              }
            >
              <span aria-hidden className="text-sm leading-none">
                {group.emoji}
              </span>
              <span aria-hidden>{group.names.length}</span>
            </TooltipTrigger>
            <TooltipContent>{who}</TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}

/**
 * React: the six quick picks. Picking one you already put on the message
 * takes it away.
 */
export function ReactButton({
  reactions,
  selfId,
  onReact,
  className,
}: {
  reactions: readonly Reaction[] | undefined
  selfId: string | undefined
  onReact: (emoji: string, remove: boolean) => void
  className?: string
}) {
  const [open, setOpen] = useState(false)
  // Inside a drawer, such as comments on a phone, the picker opens in the
  // drawer: a modal drawer takes every tap outside it.
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const mine = new Set(
    (reactions ?? [])
      .filter((reaction) => reaction.by === selfId)
      .map((reaction) => reaction.emoji)
  )
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        if (next) {
          const target = details.event?.target
          setContainer(
            target instanceof Element
              ? target.closest<HTMLElement>('[data-slot="drawer-content"]')
              : null
          )
        }
        setOpen(next)
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="React"
                  className={cn("rounded-full transition-opacity", className)}
                />
              }
            />
          }
        >
          <SmilePlusIcon />
        </TooltipTrigger>
        <TooltipContent>React</TooltipContent>
      </Tooltip>
      <PopoverContent
        container={container ?? undefined}
        side="top"
        className="w-auto flex-row gap-0.5 rounded-full p-1"
      >
        {QUICK_REACTIONS.map(({ emoji, name }) => (
          <button
            key={emoji}
            type="button"
            aria-label={name}
            aria-pressed={mine.has(emoji)}
            onClick={() => {
              onReact(emoji, mine.has(emoji))
              setOpen(false)
            }}
            className={cn(
              "flex size-9 items-center justify-center rounded-full text-lg leading-none outline-none transition-transform hover:scale-110 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring",
              mine.has(emoji) && "bg-surface-selected"
            )}
          >
            {emoji}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
