import { CornerUpLeft } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@worktable/ui/components/tooltip"
import { cn } from "@worktable/ui/lib/utils"

export function ThreadReplyButton({
  label,
  onClick,
  disabled,
  respond,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  respond?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className={cn(
              "rounded-full",
              respond
                ? "text-primary-text hover:text-primary-text"
                : "message-reveal"
            )}
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <CornerUpLeft />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
