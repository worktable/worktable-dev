import { useId } from "react"
import { useDrawerPortal } from "@/hooks/use-drawer-portal"
import { ChevronDown } from "lucide-react"
import {
  isAccessLevel,
  type AccessLevel,
  type AgentAccess,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"

const LEVELS: ReadonlyArray<{
  value: AccessLevel
  label: string
  detail: string
}> = [
  { value: "edit", label: "Edit", detail: "Read, change and reply" },
  {
    value: "read-reply",
    label: "Read and Reply",
    detail: "Read, and answer what’s sent to it",
  },
  { value: "read-only", label: "Read Only", detail: "Read without replying" },
]

/** What an agent's access is called. */
export function accessLabel(access: AgentAccess): string {
  return LEVELS.find((level) => level.value === access)?.label ?? "Custom"
}

/**
 * The three levels as radio items, for any menu that sets an agent's access.
 * Custom checks none of them until a level is picked. An always-on agent
 * can't be Read Only: replying is how it answers.
 */
export function AccessLevelItems({
  value,
  onChange,
  alwaysOn,
}: {
  value: AgentAccess
  onChange: (level: AccessLevel) => void
  alwaysOn?: boolean
}) {
  return (
    <DropdownMenuRadioGroup
      value={value}
      onValueChange={(next) => {
        if (isAccessLevel(next) && next !== value) onChange(next)
      }}
    >
      {LEVELS.map((level) => {
        const locked = alwaysOn && level.value === "read-only"
        return (
          <DropdownMenuRadioItem
            key={level.value}
            value={level.value}
            disabled={locked}
            className="items-start py-2"
          >
            <span className="flex flex-col gap-0.5">
              <span className="text-sm text-foreground">{level.label}</span>
              <span className="text-xs text-muted-foreground">
                {locked ? "Always-on agents need to reply" : level.detail}
              </span>
            </span>
          </DropdownMenuRadioItem>
        )
      })}
    </DropdownMenuRadioGroup>
  )
}

/** What an agent may do, as one of three levels, with its own label. */
export function AccessMenu({
  value,
  onChange,
  alwaysOn,
  disabled,
}: {
  value: AgentAccess
  onChange: (level: AccessLevel) => void
  alwaysOn?: boolean
  disabled?: boolean
}) {
  const id = useId()
  const [ref, container] = useDrawerPortal<HTMLButtonElement>()
  return (
    <div className="flex flex-col gap-1.5">
      <span id={id} className="text-sm font-medium text-foreground">
        Access
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={ref}
              variant="outline"
              disabled={disabled}
              aria-labelledby={`${id} ${id}-value`}
              className="w-full justify-between font-normal sm:w-64"
            />
          }
        >
          <span id={`${id}-value`}>{accessLabel(value)}</span>
          <ChevronDown className="size-4 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-72"
          container={container}
        >
          <AccessLevelItems
            value={value}
            onChange={onChange}
            alwaysOn={alwaysOn}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
