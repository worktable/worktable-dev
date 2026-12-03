import type { ReactNode } from "react"
import { ChevronDown, Trash2 } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import { useDrawerPortal } from "@/hooks/use-drawer-portal"

/**
 * One person or invitation. Role or status and the remove button sit in
 * fixed columns, so they line up down the list.
 */
export function PersonRow({
  avatar,
  name,
  detail,
  status,
  action,
}: {
  avatar: ReactNode
  name: ReactNode
  detail: string
  status: ReactNode
  action: ReactNode
}) {
  return (
    <li className="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_7rem_2rem] items-center gap-3 px-1 py-2">
      {avatar}
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">{name}</p>
        <p className="truncate text-xs text-muted-foreground">{detail}</p>
      </div>
      <div className="flex">{status}</div>
      <div className="flex justify-end">{action}</div>
    </li>
  )
}

/** A role or status that opens choices; its text starts where a plain label's does. */
export function RowSelect({
  label,
  aria,
  disabled,
  children,
}: {
  label: string
  aria: string
  disabled?: boolean
  children: ReactNode
}) {
  const [ref, container] = useDrawerPortal<HTMLSpanElement>()
  return (
    // The wrapper only finds the drawer; the menu keeps its trigger's ref.
    <span ref={ref} className="contents">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              aria-label={aria}
              className="w-full justify-between px-2 font-normal text-muted-foreground"
            />
          }
        >
          {label}
          <ChevronDown className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72" container={container}>
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}

export function RowLabel({ children }: { children: ReactNode }) {
  return <span className="px-2 text-sm text-muted-foreground">{children}</span>
}

export function RemoveButton({
  label,
  disabled,
  onClick,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      disabled={disabled}
      className="text-muted-foreground hover:text-destructive"
      onClick={onClick}
    >
      <Trash2 className="size-4" />
    </Button>
  )
}
