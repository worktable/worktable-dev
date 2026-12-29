"use client"

import * as React from "react"

import { cn } from "@worktable/ui/lib/utils"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@worktable/ui/components/dialog"
import {
  aboveKeyboard,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHandle,
  DrawerTitle,
} from "@worktable/ui/components/drawer"

// ── Mobile detection ─────────────────────────────────────────

const MOBILE_BREAKPOINT = 768

// One media query for every dialog. Its `matches` is kept current by the
// browser, unlike `window.innerWidth`, which can force a restyle and layout
// of the whole page when read during render.
let mobileQuery: MediaQueryList | undefined
const mobileList = () =>
  (mobileQuery ??= window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`))

function subscribeMobile(onChange: () => void): () => void {
  const list = mobileList()
  list.addEventListener("change", onChange)
  return () => list.removeEventListener("change", onChange)
}

function useIsMobile() {
  return React.useSyncExternalStore(
    subscribeMobile,
    () => mobileList().matches,
    () => false
  )
}

// ── Context ──────────────────────────────────────────────────

const ResponsiveDialogContext = React.createContext<{
  isMobile: boolean
  handleOnly: boolean
  keyboardFriendly: boolean
}>({
  isMobile: false,
  handleOnly: false,
  keyboardFriendly: false,
})

/**
 * Returns `{ isMobile }` so children can adapt their rendering.
 * For example, disable `autoFocus` on inputs when isMobile
 * to prevent the virtual keyboard from covering the drawer.
 */
function useResponsiveDialog() {
  return React.useContext(ResponsiveDialogContext)
}

// ── Root ─────────────────────────────────────────────────────

interface ResponsiveDialogProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  handleOnly?: boolean
  keyboardFriendly?: boolean
  children: React.ReactNode
}

function ResponsiveDialog({
  open,
  onOpenChange,
  handleOnly = false,
  keyboardFriendly = false,
  children,
}: ResponsiveDialogProps) {
  const isMobile = useIsMobile()

  return (
    <ResponsiveDialogContext.Provider
      value={{ isMobile, handleOnly, keyboardFriendly }}
    >
      {isMobile ? (
        <Drawer
          open={open}
          onOpenChange={onOpenChange}
          handleOnly={handleOnly}
          repositionInputs={!keyboardFriendly}
          fixed={keyboardFriendly}
        >
          {children}
        </Drawer>
      ) : (
        <Dialog open={open} onOpenChange={onOpenChange}>
          {children}
        </Dialog>
      )}
    </ResponsiveDialogContext.Provider>
  )
}

const PAGE = { isMobile: true, handleOnly: false, keyboardFriendly: false }

/** What a dialog usually holds, as a page: laid out as a phone's drawer. */
function ResponsiveDialogPage({ children }: { children: React.ReactNode }) {
  return (
    <ResponsiveDialogContext.Provider value={PAGE}>
      {children}
    </ResponsiveDialogContext.Provider>
  )
}

// ── Content ──────────────────────────────────────────────────

function ResponsiveDialogContent({
  className,
  children,
  mobileBodyClassName,
  showCloseButton,
  onEscapeKeyDown,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
  mobileBodyClassName?: string
  onEscapeKeyDown?: (event: KeyboardEvent) => void
}) {
  const { isMobile, keyboardFriendly } = useResponsiveDialog()

  if (isMobile) {
    return (
      <DrawerContent
        onEscapeKeyDown={onEscapeKeyDown}
        className={cn(
          "data-[vaul-drawer-direction=bottom]:max-h-[90dvh]",
          className
        )}
        {...props}
        style={
          keyboardFriendly ? { ...aboveKeyboard(), ...props.style } : props.style
        }
      >
        {/* A phone on its side has no height to spare, so there it all scrolls. */}
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col px-5 pt-7 pb-0 [@media(max-height:480px)_and_(min-width:600px)]:overflow-y-auto",
            mobileBodyClassName
          )}
        >
          {children}
        </div>
      </DrawerContent>
    )
  }

  return (
    <DialogContent
      className={cn("gap-0 p-5 sm:max-w-sm", className)}
      showCloseButton={showCloseButton}
      {...props}
    >
      {children}
    </DialogContent>
  )
}

// ── Header ───────────────────────────────────────────────────

function ResponsiveDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  const { isMobile, handleOnly } = useResponsiveDialog()

  if (isMobile) {
    // Render a plain div instead of DrawerHeader to avoid its
    // built-in text-center for bottom drawers
    return (
      <div
        data-slot="responsive-dialog-header"
        className={cn(
          "relative flex shrink-0 flex-col gap-1.5 pb-4",
          className
        )}
        {...props}
      >
        {handleOnly && (
          <DrawerHandle
            preventCycle
            className="!absolute inset-0 z-20 !mt-0 !block !h-full !w-full rounded-none !bg-transparent opacity-0"
          />
        )}
        <div className={cn(handleOnly && "pointer-events-none relative z-10")}>
          {props.children}
        </div>
      </div>
    )
  }

  return (
    <DialogHeader className={cn("shrink-0 p-0 pb-4", className)} {...props} />
  )
}

// ── Title ────────────────────────────────────────────────────

function ResponsiveDialogTitle({
  className,
  ...props
}: React.ComponentProps<"h2">) {
  const { isMobile } = useResponsiveDialog()

  if (isMobile) {
    return (
      <DrawerTitle
        className={cn("text-lg leading-tight font-semibold", className)}
        {...props}
      />
    )
  }

  return (
    <DialogTitle
      className={cn("text-lg leading-tight font-semibold", className)}
      {...props}
    />
  )
}

// ── Description ──────────────────────────────────────────────

function ResponsiveDialogDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  const { isMobile } = useResponsiveDialog()

  if (isMobile) {
    return (
      <DrawerDescription
        className={cn("text-sm text-muted-foreground", className)}
        {...props}
      />
    )
  }

  return (
    <DialogDescription
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

// ── Body ─────────────────────────────────────────────────────

function ResponsiveDialogBody({
  className,
  ref: given,
  ...props
}: React.ComponentProps<"div">) {
  const { isMobile, keyboardFriendly } = useResponsiveDialog()
  const own = React.useRef<HTMLDivElement>(null)
  const ref = React.useCallback(
    (body: HTMLDivElement | null) => {
      own.current = body
      if (typeof given === "function") given(body)
      else if (given) given.current = body
    },
    [given]
  )

  // The keyboard makes this shorter after the field was scrolled to.
  React.useEffect(() => {
    const body = own.current
    if (!body || !keyboardFriendly) return
    const observer = new ResizeObserver(() => {
      if (body.contains(document.activeElement))
        document.activeElement?.scrollIntoView({ block: "nearest" })
    })
    observer.observe(body)
    return () => observer.disconnect()
  }, [keyboardFriendly])

  return (
    <div
      ref={ref}
      data-slot="responsive-dialog-body"
      className={cn(
        "-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-1 py-4 [scrollbar-gutter:stable]",
        isMobile &&
          "[@media(max-height:480px)_and_(min-width:600px)]:flex-none",
        className
      )}
      {...props}
    />
  )
}

// ── Footer ───────────────────────────────────────────────────

function ResponsiveDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  const { isMobile } = useResponsiveDialog()
  const footerClassName = cn(
    isMobile
      ? "shrink-0 flex-col-reverse gap-2 border-t border-border/60 bg-background/95 p-0 pt-4 pb-[max(calc(env(safe-area-inset-bottom)+1rem),1rem)]"
      : "m-0 shrink-0 flex-row justify-end gap-2 border-0 bg-transparent p-0 pt-4",
    className
  )

  if (isMobile) {
    return <DrawerFooter className={footerClassName} {...props} />
  }

  return <DialogFooter className={footerClassName} {...props} />
}

// ── Close ────────────────────────────────────────────────────

function ResponsiveDialogClose(props: React.ComponentProps<"button">) {
  const { isMobile } = useResponsiveDialog()
  return isMobile ? <DrawerClose {...props} /> : <DialogClose {...props} />
}

// The plain dialog, for one that stays a dialog on a phone too. Importing it
// from here keeps it in the file pages already load with this one.
export { Dialog, DialogContent, DialogDescription, DialogTitle }

export {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  ResponsiveDialogBody,
  ResponsiveDialogFooter,
  ResponsiveDialogClose,
  ResponsiveDialogPage,
  useResponsiveDialog,
}
