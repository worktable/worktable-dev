import { useId } from "react"
import { useDrawerPortal } from "@/hooks/use-drawer-portal"
import { ChevronDown } from "lucide-react"
import {
  ACCESS_LEVELS,
  isAccessLevel,
  type AccessLevel,
  type AgentAccess,
} from "@worktable/types"
import { accessLabel, LEVELS } from "@/lib/access-levels"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"

/**
 * What an agent may do, as one of three levels. Access that is none of them
 * shows as Custom until a level is picked. An always-on agent can't be Read
 * Only: replying is how it answers. In a settings row, which names it, the
 * menu goes without its own Access label.
 */
export function AccessMenu({
  value,
  onChange,
  alwaysOn,
  max,
  disabled,
  "aria-labelledby": labelledBy,
}: {
  value: AgentAccess
  onChange: (level: AccessLevel) => void
  alwaysOn?: boolean
  /** The most a member may give their own agent, as an owner or admin chose. */
  max?: AccessLevel
  disabled?: boolean
  /** The settings row's label, which then names the menu. */
  "aria-labelledby"?: string
}) {
  const ownId = useId()
  const id = labelledBy ?? ownId
  const [ref, container] = useDrawerPortal<HTMLDivElement>()
  return (
    <div ref={ref} className="flex flex-col gap-1.5">
      {labelledBy ? null : (
        <span id={id} className="text-sm font-medium text-foreground">
          Access
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              disabled={disabled}
              aria-labelledby={`${id} ${ownId}-value`}
              className={
                labelledBy
                  ? "w-44 justify-between font-normal"
                  : "w-full justify-between font-normal sm:w-64"
              }
            />
          }
        >
          <span id={`${ownId}-value`}>{accessLabel(value)}</span>
          <ChevronDown className="size-4 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align={labelledBy ? "end" : "start"}
          className="w-72"
          container={container}
        >
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next) => {
              if (isAccessLevel(next) && next !== value) onChange(next)
            }}
          >
            {LEVELS.map((level) => {
              const aboveMax =
                max !== undefined &&
                ACCESS_LEVELS.indexOf(level.value) < ACCESS_LEVELS.indexOf(max)
              const locked =
                aboveMax || (alwaysOn && level.value === "read-only")
              return (
                <DropdownMenuRadioItem
                  key={level.value}
                  value={level.value}
                  disabled={locked}
                  className="items-start py-2"
                >
                  <span className="flex flex-col gap-0.5">
                    <span className="text-sm text-foreground">
                      {level.label}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {aboveMax
                        ? "Only an owner or admin can choose this"
                        : locked
                          ? "Always-on agents need to reply"
                          : level.detail}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
