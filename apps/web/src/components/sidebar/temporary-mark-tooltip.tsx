import {
  Tooltip,
  TooltipContent,
} from "@worktable/ui/components/tooltip"

export default function TemporaryMarkTooltip({
  anchor,
  label,
  onClose,
}: {
  anchor: HTMLSpanElement
  label: string
  onClose: () => void
}) {
  return (
    <Tooltip open disableHoverablePopup onOpenChange={(open) => !open && onClose()}>
      <TooltipContent anchor={anchor} role="tooltip" align="end">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
