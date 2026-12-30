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
    <Button
      variant="ghost"
      aria-label={label}
      disabled={!go}
      onClick={go}
      className="h-12 w-18 rounded-2xl bg-surface-inset"
    >
      <Icon className="size-6" />
    </Button>
  )
}

/** An open item: who it is from, what it says, and what stays in reach. */
export function ItemFrame({
  item,
  aside,
  children,
  footer,
}: {
  item: PendingItem
  /** Lets it go without answering. */
  aside?: { label: string; run: () => void }
  children?: ReactNode
  /** Stays in place while the rest scrolls, at the bottom on a phone. */
  footer?: ReactNode
}) {
  const { steps, over } = useContext(ItemPlace)
  const letGo = aside && (
    <Button variant="ghost" size="sm" onClick={aside.run}>
      {aside.label}
    </Button>
  )
  return (
    <>
      {/* A swipe goes to the item beside it, which what scrolls has to allow. */}
      <Pane className="touch-pan-y touch-pinch-zoom">
        <div
          className={cn(
            "mx-auto flex w-full max-w-2xl flex-col px-5",
            over
              ? "py-5"
              : "min-h-full pt-2 pb-4 md:min-h-0 md:px-7 md:pt-8 md:pb-10"
          )}
        >
          <From item={item}>
            {letGo && <span className="hidden md:contents">{letGo}</span>}
          </From>
          {children}
        </div>
      </Pane>
      {footer && (
        <div
          className={cn(
            "mx-auto w-full max-w-2xl shrink-0 px-5 pt-2 pb-2",
            !over && "md:px-7 md:pb-6"
          )}
        >
          {footer}
        </div>
      )}
      {/* On a phone, in the same place whatever is open, so a thumb can stay. */}
      {(steps || aside) && (
        <div
          className={cn(
            "flex min-h-14 shrink-0 items-center px-3 pb-2 md:hidden [body[data-keyboard-open]_&]:hidden",
            steps ? "justify-between" : "justify-center"
          )}
        >
          {steps && (
            <Step icon={ChevronLeft} label="Previous" go={steps.previous} />
          )}
          {aside && (
            <Button
              variant="ghost"
              className="h-12 px-5 text-muted-foreground"
              onClick={aside.run}
            >
              {aside.label}
            </Button>
          )}
          {steps && <Step icon={ChevronRight} label="Next" go={steps.next} />}
        </div>
      )}
    </>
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
