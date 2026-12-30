import {
  useContext,
  useLayoutEffect,
  type ComponentType,
  type ReactNode,
} from "react"
import { SidebarContext } from "@/hooks/use-sidebar"
import { ChevronsLeft } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { cn } from "@worktable/ui/lib/utils"
import { DeferredMount } from "@worktable/ui/components/deferred-mount"

const PANEL_GUTTER = 12

/** Width of a context panel collapsed to its rail. */
export const CONTEXT_PANEL_RAIL_WIDTH = 48

export const contextPanelDrawerHeader =
  "in-data-[slot=drawer-content]:border-b in-data-[slot=drawer-content]:border-border/50 in-data-[slot=drawer-content]:py-3 in-data-[slot=drawer-content]:[&_:is(h2,[role=tab])]:text-base"

export function ContextPanelHeader({
  title,
  icon,
  meta,
  actions,
  titleAs: Title = "h2",
  className,
}: {
  title: ReactNode
  icon?: ReactNode
  meta?: ReactNode
  actions: ReactNode
  titleAs?: "h2" | ComponentType<{ className?: string; children?: ReactNode }>
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-between gap-3 p-4 pb-2",
        className
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {icon}
        <Title className="text-sm leading-5 font-medium text-foreground">
          {title}
        </Title>
        {meta}
      </div>
      <div className="flex shrink-0 items-center gap-1">{actions}</div>
    </div>
  )
}

/** A collapsed context panel: expand, its name, and any quick actions. */
export function ContextPanelRail({
  label,
  onExpand,
  children,
}: {
  label: string
  onExpand: () => void
  children?: ReactNode
}) {
  return (
    <aside
      aria-label={label}
      className="flex h-full flex-col items-center gap-2 py-4"
    >
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`Expand ${label.toLowerCase()}`}
        onClick={onExpand}
      >
        <ChevronsLeft className="size-4" />
      </Button>
      <div className="flex flex-1 items-center [writing-mode:vertical-rl]">
        <span className="text-xs text-muted-foreground">{label}</span>
      </div>
      {children}
    </aside>
  )
}

export function DesktopContextPanel({
  open,
  width,
  children,
  resizeHandle,
  resizing = false,
  className,
  surfaceClassName,
}: {
  open: boolean
  width: number
  children: ReactNode
  resizeHandle?: ReactNode
  resizing?: boolean
  className?: string
  surfaceClassName?: string
}) {
  const setTotalPanelWidth = useContext(SidebarContext)?.setTotalPanelWidth
  const panelWidth = width + PANEL_GUTTER * 2
  useLayoutEffect(() => {
    // On resize or close, subtract only the width this panel contributed.
    if (!open || !setTotalPanelWidth) return
    setTotalPanelWidth((total) => total + panelWidth)
    return () => setTotalPanelWidth((total) => total - panelWidth)
  }, [open, panelWidth, setTotalPanelWidth])

  return (
    <div
      className={cn(
        "relative hidden h-full shrink-0 xl:block print:hidden",
        open ? "overflow-visible" : "overflow-hidden",
        className
      )}
      style={{
        width: open ? panelWidth : 0,
        transition: resizing ? "none" : "width 300ms ease-out",
      }}
      aria-hidden={!open}
      inert={!open}
    >
      <div
        className={cn(
          "absolute inset-y-3 left-3 transition-[transform,opacity] duration-300 ease-out",
          open ? "translate-x-0 opacity-100" : "translate-x-4 opacity-0"
        )}
        style={{ width }}
      >
        {resizeHandle}
        <div
          className={cn(
            "overlay-floating h-full w-full overflow-hidden rounded-2xl bg-card",
            surfaceClassName
          )}
          data-worktable-context-panel
        >
          <DeferredMount active={open}>{children}</DeferredMount>
        </div>
      </div>
    </div>
  )
}
