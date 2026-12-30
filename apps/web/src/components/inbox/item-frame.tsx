import { useContext, type ReactNode } from "react"
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react"
import type { PendingItem } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { cn } from "@worktable/ui/lib/utils"
import { ItemAvatar, ItemLink } from "@/components/inbox/inbox-item"
import { ItemPlace } from "@/components/inbox/item-place"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { itemWords } from "@/lib/inbox-words"
import { useActorName } from "@/lib/queries"

export function Pane({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  const fade = useScrollFade<HTMLDivElement>()
  return (
    <div
      ref={fade}
      className={cn(
        "scroll-fade min-h-0 flex-1 overflow-y-auto overscroll-contain",
        className
      )}
    >
      {children}
    </div>
  )
}

/** To the one before or after, at either end of the last row on a phone. */
function Step({
  icon: Icon,
  label,
  go,
}: {
  icon: LucideIcon
  label: string
  go?: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={!go}
      onClick={go}
      className="mb-1 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full press-row text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30 md:hidden [body[data-keyboard-open]_&]:hidden"
    >
      <Icon className="size-6" />
    </button>
  )
}

/** An open item: who it is from, what it says, and what stays in reach. */
export function ItemFrame({
  item,
  aside,
  children,
  footer,
  pinned = false,
}: {
  item: PendingItem
  /** Lets it go without answering. */
  aside?: { label: string; run: () => void }
  children?: ReactNode
  /** The last thing to press or write in. On a phone it stays in reach. */
  footer?: ReactNode
  /** The footer stays in reach on a large screen too. */
  pinned?: boolean
}) {
  const { steps, over } = useContext(ItemPlace)
  const fade = useScrollFade<HTMLDivElement>()
  const flows = !pinned && !over
  return (
    <div
      ref={flows ? fade : undefined}
      className={cn(
        "flex min-h-0 flex-1 flex-col",
        flows &&
          "scroll-fade touch-pan-y touch-pinch-zoom md:block md:overflow-y-auto"
      )}
    >
      {/* A swipe goes to the item beside it, which what scrolls has to allow. */}
      <Pane
        className={cn(
          "touch-pan-y touch-pinch-zoom",
          flows && "md:overflow-visible"
        )}
      >
        <div
          className={cn(
            "mx-auto flex w-full max-w-2xl flex-col px-5",
            over
              ? "pt-4 pb-2"
              : "min-h-full pt-2 pb-2 md:min-h-0 md:px-7 md:pt-8"
          )}
        >
          <From item={item}>
            {aside && (
              <Button
                variant="ghost"
                size="sm"
                className="-mr-3 text-muted-foreground max-md:h-11"
                onClick={aside.run}
              >
                {aside.label}
              </Button>
            )}
          </From>
          {children}
        </div>
      </Pane>
      {(footer || steps) && (
        <div
          className={cn(
            "mx-auto flex w-full max-w-2xl shrink-0 items-end gap-1 pt-1",
            over
              ? "px-5 pb-[max(1rem,env(safe-area-inset-bottom))]"
              : "pb-[max(1rem,env(safe-area-inset-bottom))] md:px-7 md:pb-7",
            !over && (steps ? "px-1.5" : "px-4"),
            // Room for the writing once the arrows are gone.
            "in-[[data-keyboard-open]]:px-4 in-[[data-keyboard-open]]:pb-2",
            pinned && "md:pt-2"
          )}
        >
          {steps && (
            <Step icon={ChevronLeft} label="Previous" go={steps.previous} />
          )}
          <div className="min-w-0 flex-1">{footer}</div>
          {steps && <Step icon={ChevronRight} label="Next" go={steps.next} />}
        </div>
      )}
    </div>
  )
}

/** Who it is from and where, with what lets it go at the end. */
function From({ item, children }: { item: PendingItem; children?: ReactNode }) {
  const nameOf = useActorName()
  const { actor, who, place } = itemWords(item, nameOf)
  return (
    <div className="flex items-center gap-2.5">
      <ItemAvatar item={item} actor={actor} />
      <div className="min-w-0 flex-1 text-sm leading-[1.125rem]">
        <p className="truncate font-semibold text-foreground">{who}</p>
        {place && (
          <ItemLink
            item={item}
            // The name above is part of it, to be big enough to press.
            className="-mt-5 -mb-2 block max-w-full truncate pt-5 pb-2 text-[0.8125rem] text-muted-foreground outline-none hover:text-primary-text focus-visible:ring-2 focus-visible:ring-ring"
          >
            {place}
          </ItemLink>
        )}
      </div>
      {children}
    </div>
  )
}

export function Asks({ children }: { children: ReactNode }) {
  return (
    <h2 className="mt-5 font-display text-[1.625rem] leading-[1.2] font-semibold tracking-tight text-balance break-words">
      {children}
    </h2>
  )
}

/** A line or two under what is asked. */
export function Context({ children }: { children: ReactNode }) {
  return (
    <p className="mt-2.5 text-[0.9375rem] leading-[1.45rem] break-words whitespace-pre-line text-reading-foreground">
      {children}
    </p>
  )
}
